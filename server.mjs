import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, tx, nextBarcode } from './db.mjs';
import { toPaise } from './money.mjs';
import * as billing from './billing.mjs';
import * as buying from './purchasing.mjs';
import * as orders from './orders.mjs';
import * as returns from './returns.mjs';
import * as reports from './reports.mjs';
import * as auth from './auth.mjs';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const { Bad } = billing;

const itemSelect = `select i.id, i.kind, i.size, i.colour, i.price_paise, i.price_paise / 100.0 as price, i.qty, i.barcode, i.last_cost_paise, i.active,
  p.id as product_id, p.name, p.category, p.hsn, p.gst_rate
  from items i join products p on p.id = i.product_id`;

export function createApi(db) {
  const num = (v, what) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Bad(`${what} must be a number, zero or more`);
    return n;
  };
  const int = (v, what) => {
    const n = num(v, what);
    if (!Number.isInteger(n)) throw new Bad(`${what} must be a whole number`);
    return n;
  };

  return {
    listItems(q = '') {
      const like = `%${q.trim()}%`;
      return db.prepare(`${itemSelect} where i.active = 1 and (p.name like ? or p.category like ? or i.colour like ? or i.size like ? or i.barcode like ?) order by p.name, i.size, i.colour limit 300`)
        .all(like, like, like, like, like);
    },

    lookup(code) {
      const row = db.prepare(`${itemSelect} where i.barcode = ?`).get(String(code).trim());
      if (!row) throw new Bad('No item has this barcode');
      return row;
    },

    createProduct(body) {
      const name = String(body.name ?? '').trim();
      if (!name) throw new Bad('Product name is required');
      const kind = body.kind === 'piece' ? 'piece' : 'variant';
      const variants = Array.isArray(body.variants) ? body.variants : [];
      if (!variants.length) throw new Bad('Add at least one size or colour');
      const gst = num(body.gst_rate ?? 5, 'GST rate');
      return tx(db, () => {
        const pid = Number(db.prepare('insert into products (name, category, hsn, gst_rate) values (?,?,?,?)')
          .run(name, String(body.category ?? '').trim(), String(body.hsn ?? '').trim(), gst).lastInsertRowid);
        const made = [];
        for (const v of variants) {
          const price = toPaise(num(v.price, 'Price'));
          // A unique piece is always exactly one; a variant takes the quantity received.
          const qty = body.no_stock === true ? 0 : kind === 'piece' ? 1 : int(v.qty ?? 0, 'Quantity');
          const barcode = nextBarcode(db);
          const id = Number(db.prepare('insert into items (product_id, kind, size, colour, price_paise, qty, barcode) values (?,?,?,?,?,?,?)')
            .run(pid, kind, String(v.size ?? '').trim(), String(v.colour ?? '').trim(), price, qty, barcode).lastInsertRowid);
          if (qty) db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(id, qty, 'Opening stock');
          made.push(id);
        }
        return made.map((id) => db.prepare(`${itemSelect} where i.id = ?`).get(id));
      });
    },

    adjustStock(id, body) {
      const delta = Number(body.delta);
      if (!Number.isInteger(delta) || delta === 0) throw new Bad('Change must be a whole number, not zero');
      const reason = String(body.reason ?? '').trim();
      if (!reason) throw new Bad('Say why the stock is changing');
      return tx(db, () => {
        const item = db.prepare('select kind, qty from items where id = ?').get(id);
        if (!item) throw new Bad('Item not found');
        if (item.qty + delta < 0) throw new Bad('Stock cannot go below zero');
        if (item.kind === 'piece' && item.qty + delta > 1) throw new Bad('A unique piece can only be 0 or 1');
        db.prepare('update items set qty = qty + ? where id = ?').run(delta, id);
        db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(id, delta, reason);
        return db.prepare(`${itemSelect} where i.id = ?`).get(id);
      });
    },

    setPrice(id, body) {
      const price = toPaise(num(body.price, 'Price'));
      const r = db.prepare('update items set price_paise = ? where id = ?').run(price, id);
      if (!r.changes) throw new Bad('Item not found');
      return db.prepare(`${itemSelect} where i.id = ?`).get(id);
    },

    labels(spec) {
      // spec: "12:2,15:1" = item 12 twice, item 15 once
      const out = [];
      for (const part of String(spec).split(',').filter(Boolean)) {
        const [id, copies] = part.split(':').map(Number);
        const row = db.prepare(`${itemSelect} where i.id = ?`).get(id);
        if (row) for (let i = 0; i < Math.min(copies || 1, 200); i++) out.push(row);
      }
      return out;
    },
  };
}

// Each route says who may use it: 'public' (no sign-in), 'user' (anyone signed in) or 'admin'.
// A route that is not in this table does not exist, so a new feature is closed to everyone until someone opens it on purpose.
const MAX_BODY = 1_000_000;
const COOKIE = 'tillo_sid'; // its own name, so it cannot clash with another app on the same domain
const PRODUCT = 'Tillo';

// Where the app lives, e.g. '/tillo' for fawlabs.in/tillo. '' means the root of the domain.
export function cleanBase(v) {
  let b = String(v ?? '').trim().replace(/\/+$/, '');
  if (b && !b.startsWith('/')) b = '/' + b;
  if (b && !/^(\/[A-Za-z0-9._~-]+)+$/.test(b)) throw new Error(`BASE_PATH "${v}" is not a plain path like /tillo`);
  if (b.split('/').some((p) => p === '.' || p === '..')) throw new Error('BASE_PATH cannot contain . or ..');
  return b;
}

export function createServer(db, options = {}) {
  const api = createApi(db);
  const base = cleanBase(options.basePath ?? process.env.BASE_PATH);
  const secureCookie = options.secureCookie ?? process.env.COOKIE_SECURE === '1';
  const setupCode = options.setupCode ?? process.env.SETUP_CODE ?? '';
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === '1';
  const now = options.now ?? (() => Date.now());

  const tries = new Map(); // per address: sign-in attempts in the last 10 minutes (a slow guesser across many usernames still gets stopped)
  const tooMany = (ip) => {
    const t = now(), list = (tries.get(ip) ?? []).filter((x) => t - x < 600_000);
    list.push(t); tries.set(ip, list);
    if (tries.size > 5000) for (const [k, v] of tries) if (!v.some((x) => t - x < 600_000)) tries.delete(k);
    return list.length > 30;
  };

  const readBody = async (req) => {
    let s = '', size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw new Bad('That request is too large');
      s += c;
    }
    if (!s) return {};
    try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : {}; } catch { throw new Bad('Request was not valid JSON'); }
  };
  const cookies = (req) => Object.fromEntries(String(req.headers.cookie ?? '').split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
  const isHttps = (req) => secureCookie || (trustProxy && req.headers['x-forwarded-proto'] === 'https');
  const sessionCookie = (req, token, maxAge) => `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=${base || '/'}; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
  const clientIp = (req) => (trustProxy && String(req.headers['cf-connecting-ip'] ?? req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()) || req.socket.remoteAddress || '';

  const SECURITY = {
    'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  };
  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { ...SECURITY, 'content-type': 'application/json', 'cache-control': 'no-store', ...extra });
    res.end(JSON.stringify(data));
  };
  // Remember who made a record. Only fills a blank, so replaying a saved request cannot change the author.
  const madeBy = (table, id, user) => { if (id) db.prepare(`update ${table} set created_by = ? where id = ? and created_by is null`).run(user.id, id); };
  const admin = (u) => u?.role === 'admin';
  const hideCost = (u, rows) => (admin(u) ? rows : Array.isArray(rows) ? rows.map(({ last_cost_paise, ...r }) => r) : (({ last_cost_paise, ...r }) => r)(rows));
  const needAdminForLate = (u, body) => { if (body.late_ok && !admin(u)) throw new auth.Denied('Only an admin can approve a return after the return period'); };
  const id = (m) => Number(m[1]);

  // [method, path pattern, who, handler(ctx) -> data | [status, data], audit(ctx, result) -> text or nothing]
  const ROUTES = [
    // ---- public: sign in, first-time setup, and the pages a customer opens from a WhatsApp link
    ['GET', /^\/api\/brand$/, 'public', () => { const s = billing.getSettings(db); return { shop_name: s.shop_name, tagline: s.tagline, theme: s.theme, brand_color: s.brand_color }; }],
    ['GET', /^\/api\/invoice\/([\w-]+)$/, 'public', (c) => billing.getBillByToken(db, c.m[1])],
    ['GET', /^\/api\/credit-note\/([\w-]+)$/, 'public', (c) => returns.getCreditNoteByToken(db, c.m[1])],
    ['GET', /^\/api\/auth\/me$/, 'public', (c) => ({ user: c.user, needs_setup: auth.needsSetup(db) })],

    // ---- anyone signed in
    ['GET', /^\/api\/items$/, 'user', (c) => hideCost(c.user, api.listItems(c.url.searchParams.get('q') ?? ''))],
    ['GET', /^\/api\/lookup$/, 'user', (c) => hideCost(c.user, api.lookup(c.url.searchParams.get('code') ?? ''))],
    ['GET', /^\/api\/settings$/, 'user', () => billing.getSettings(db)],
    ['POST', /^\/api\/bills$/, 'user', async (c) => { const b = billing.createBill(db, await c.body()); madeBy('bills', b.id, c.user); return [201, b]; }],
    ['GET', /^\/api\/bills$/, 'user', (c) => billing.listBills(db, c.url.searchParams.get('q') ?? '')],
    ['GET', /^\/api\/bills\/(\d+)$/, 'user', (c) => billing.getBill(db, id(c.m))],
    ['GET', /^\/api\/customers$/, 'user', (c) => billing.listCustomers(db, c.url.searchParams.get('q') ?? '')],
    ['GET', /^\/api\/customer$/, 'user', (c) => billing.findCustomer(db, c.url.searchParams.get('mobile') ?? '')],
    ['POST', /^\/api\/customers\/(\d+)\/payments$/, 'user', async (c) => [201, billing.receivePayment(db, id(c.m), await c.body())],
      (c) => `Payment from customer #${id(c.m)}: ${c.bodyText}`],
    ['POST', /^\/api\/orders$/, 'user', async (c) => { const o = orders.createOrder(db, await c.body()); madeBy('orders', o.id, c.user); return [201, o]; }],
    ['GET', /^\/api\/orders$/, 'user', (c) => orders.listOrders(db, { scope: c.url.searchParams.get('scope') ?? 'active', q: c.url.searchParams.get('q') ?? '' })],
    ['GET', /^\/api\/orders\/(\d+)$/, 'user', (c) => orders.getOrder(db, id(c.m))],
    ['PUT', /^\/api\/orders\/(\d+)$/, 'user', async (c) => orders.updateOrder(db, id(c.m), await c.body())],
    ['POST', /^\/api\/orders\/(\d+)\/status$/, 'user', async (c) => orders.setStatus(db, id(c.m), await c.body())],
    ['POST', /^\/api\/orders\/(\d+)\/advance$/, 'user', async (c) => orders.addAdvance(db, id(c.m), await c.body()), (c) => `Advance taken on order #${id(c.m)}`],
    ['POST', /^\/api\/orders\/(\d+)\/deliver$/, 'user', async (c) => orders.deliverOrder(db, id(c.m), await c.body()), (c) => `Delivered order #${id(c.m)}`],
    ['GET', /^\/api\/customers\/(\d+)\/measurements$/, 'user', (c) => orders.lastMeasurements(db, id(c.m), c.url.searchParams.get('garment') ?? '')],
    ['POST', /^\/api\/returns$/, 'user', async (c) => { const b = await c.body(); needAdminForLate(c.user, b); const cn = returns.createReturn(db, b); madeBy('credit_notes', cn.id, c.user); return [201, cn]; },
      (c, r) => `Return ${r.cn_no}${c.lateOk ? ' (after the return period)' : ''}`],
    ['POST', /^\/api\/exchanges$/, 'user', async (c) => { const b = await c.body(); needAdminForLate(c.user, b); const x = returns.createExchange(db, b); madeBy('credit_notes', x.credit_note.id, c.user); if (x.bill) madeBy('bills', x.bill.id, c.user); return [201, x]; },
      (c, r) => `Exchange ${r.credit_note.cn_no}${c.lateOk ? ' (after the return period)' : ''}`],
    ['GET', /^\/api\/credit-notes$/, 'user', () => returns.listCreditNotes(db)],

    // ---- admin only
    ['POST', /^\/api\/products$/, 'admin', async (c) => [201, api.createProduct(await c.body())], (c, r) => `Added product "${r[0]?.name}" (${r.length} item${r.length === 1 ? '' : 's'})`],
    ['GET', /^\/api\/labels$/, 'admin', (c) => api.labels(c.url.searchParams.get('items') ?? '')],
    ['POST', /^\/api\/items\/(\d+)\/stock$/, 'admin', async (c) => api.adjustStock(id(c.m), await c.body()), (c) => `Stock changed on item #${id(c.m)}: ${c.bodyText}`],
    ['PUT', /^\/api\/items\/(\d+)\/price$/, 'admin', async (c) => api.setPrice(id(c.m), await c.body()), (c) => `Price changed on item #${id(c.m)}: ${c.bodyText}`],
    ['PUT', /^\/api\/settings$/, 'admin', async (c) => billing.saveSettings(db, await c.body()), () => 'Shop settings saved'],
    ['POST', /^\/api\/bills\/(\d+)\/cancel$/, 'admin', async (c) => billing.cancelBill(db, id(c.m), await c.body()), (c) => `Cancelled bill #${id(c.m)}: ${c.bodyText}`],
    ['GET', /^\/api\/suppliers$/, 'admin', (c) => buying.listSuppliers(db, c.url.searchParams.get('q') ?? '')],
    ['POST', /^\/api\/suppliers$/, 'admin', async (c) => [201, buying.createSupplier(db, await c.body())], (c, r) => `Added supplier ${r.name}`],
    ['POST', /^\/api\/suppliers\/(\d+)\/payments$/, 'admin', async (c) => [201, buying.paySupplier(db, id(c.m), await c.body())], (c) => `Paid supplier #${id(c.m)}: ${c.bodyText}`],
    ['POST', /^\/api\/purchases$/, 'admin', async (c) => { const p = buying.createPurchase(db, await c.body()); madeBy('purchases', p.id, c.user); return [201, p]; }, (c, r) => `Supplier bill ${r.bill_no ?? ''} saved`],
    ['GET', /^\/api\/purchases$/, 'admin', () => buying.listPurchases(db)],
    ['GET', /^\/api\/purchases\/(\d+)$/, 'admin', (c) => buying.getPurchase(db, id(c.m))],
    ['POST', /^\/api\/purchases\/(\d+)\/cancel$/, 'admin', async (c) => buying.cancelPurchase(db, id(c.m), await c.body()), (c) => `Cancelled supplier bill #${id(c.m)}: ${c.bodyText}`],
    ['POST', /^\/api\/orders\/(\d+)\/cancel$/, 'admin', async (c) => orders.cancelOrder(db, id(c.m), await c.body()), (c) => `Cancelled order #${id(c.m)}: ${c.bodyText}`],
    ['GET', /^\/api\/reports$/, 'admin', (c) => reports.getReport(db, reports.parseRange(c.url.searchParams.get('from'), c.url.searchParams.get('to')))],
    ['GET', /^\/api\/reports\/(sales-register|purchase-register|gst-summary)\.csv$/, 'admin', (c) => {
      const range = reports.parseRange(c.url.searchParams.get('from'), c.url.searchParams.get('to'));
      const body = c.m[1] === 'sales-register' ? reports.salesRegisterCsv(db, range) : c.m[1] === 'purchase-register' ? reports.purchaseRegisterCsv(db, range) : reports.gstSummaryCsv(db, range);
      return { csv: '﻿' + body, name: `${c.m[1]}-${range.from}-to-${range.to}.csv` }; // the BOM makes Excel read ₹ and Indian names correctly
    }, (c) => `Downloaded ${c.m[1]}`],
    ['GET', /^\/api\/users$/, 'admin', () => auth.listUsers(db)],
    ['POST', /^\/api\/users$/, 'admin', async (c) => [201, await auth.createUser(db, await c.body(), c.user, now())]],
    ['PUT', /^\/api\/users\/(\d+)$/, 'admin', async (c) => auth.updateUser(db, id(c.m), await c.body(), c.user, now())],
    ['POST', /^\/api\/users\/(\d+)\/password$/, 'admin', async (c) => auth.resetPassword(db, id(c.m), (await c.body()).password, c.user, now())],
    ['GET', /^\/api\/audit$/, 'admin', (c) => auth.listAudit(db, { limit: c.url.searchParams.get('limit'), before: c.url.searchParams.get('before') })],
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let path = url.pathname;
    try {
      // Served from a sub-path: /tillo goes to /tillo/, and /tillo/x is handled as /x. A proxy that already
      // removes the prefix before forwarding also works, because a path without the prefix is taken as it is.
      if (base) {
        if (path === base) { res.writeHead(301, { ...SECURITY, location: base + '/' + url.search }); return res.end(); }
        if (path.startsWith(base + '/')) path = path.slice(base.length);
      }
      if (path.startsWith('/api/')) {
        const token = cookies(req)[COOKIE] ?? '';
        const user = auth.authenticate(db, token, now());
        // A browser on another site could try to act as a signed-in user. Refuse writes that did not come from this site.
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const origin = req.headers.origin;
          let originHost = null;
          try { originHost = origin ? new URL(origin).host : req.headers.host; } catch { /* "null" origin: treated as another site */ }
          if (originHost !== req.headers.host) throw new auth.Denied('Request came from another site', 403, 'origin');
          if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw new auth.Denied('Requests must be JSON', 415, 'type');
        }
        // sign in / out / setup / change own password are handled first: they need their own cookie handling
        if (req.method === 'POST' && path === '/api/auth/login') {
          if (tooMany(clientIp(req))) throw new auth.Denied('Too many attempts from this device. Wait ten minutes.', 429, 'locked');
          const r = await auth.login(db, await readBody(req), now());
          return send(res, 200, { user: r.user }, { 'set-cookie': sessionCookie(req, r.token, auth.SESSION_MS / 1000) });
        }
        if (req.method === 'POST' && path === '/api/auth/setup') {
          if (tooMany(clientIp(req))) throw new auth.Denied('Too many attempts from this device. Wait ten minutes.', 429, 'locked');
          const body = await readBody(req);
          if (setupCode && body.setup_code !== setupCode) throw new auth.Denied('The setup code is not right', 403, 'setup_code');
          const u = await auth.setupAdmin(db, body, now());
          if (body.shop_name) billing.saveSettings(db, { shop_name: String(body.shop_name).slice(0, 80) });
          const r = await auth.login(db, { username: body.username, password: body.password }, now());
          return send(res, 201, { user: u }, { 'set-cookie': sessionCookie(req, r.token, auth.SESSION_MS / 1000) });
        }
        if (req.method === 'POST' && path === '/api/auth/logout') {
          auth.logout(db, token, user, now());
          return send(res, 200, { ok: true }, { 'set-cookie': sessionCookie(req, '', 0) });
        }
        if (req.method === 'POST' && path === '/api/auth/password') {
          if (!user) throw new auth.Denied('Please sign in', 401, 'auth');
          const b = await readBody(req);
          return send(res, 200, await auth.changeOwnPassword(db, user, { current: b.current, next: b.next }, token, now()));
        }

        for (const [method, re, who, handler, note] of ROUTES) {
          if (method !== req.method) continue;
          const m = path.match(re);
          if (!m) continue;
          if (who !== 'public' && !user) throw new auth.Denied('Please sign in', 401, 'auth');
          if (who === 'admin' && !admin(user)) throw new auth.Denied('Only an admin can do this', 403, 'admin_only');
          let parsed; // handlers read the body through this, and the audit note can quote it
          const ctx = { m, url, user, bodyText: '', lateOk: false,
            body: async () => { parsed ??= await readBody(req); ctx.bodyText = brief(parsed); ctx.lateOk = parsed.late_ok === true; return parsed; } };
          const out = await handler(ctx);
          if (out && out.csv !== undefined) {
            res.writeHead(200, { ...SECURITY, 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${out.name}"`, 'cache-control': 'no-store' });
            res.end(out.csv);
            if (note) auth.audit(db, user, 'export', note(ctx, out), now());
            return;
          }
          const [status, data] = Array.isArray(out) && typeof out[0] === 'number' ? out : [200, out];
          if (note) auth.audit(db, user, 'change', note(ctx, data), now());
          return send(res, status, data);
        }
        return send(res, 404, { error: 'Not found' });
      }
      // The home-screen icon and name follow the shop: each shop installs its own app, in its own colour.
      if (path === '/manifest.webmanifest') {
        const b = billing.getSettings(db);
        const color = /^#[0-9a-f]{6}$/i.test(b.brand_color) ? b.brand_color : (billing.THEME_COLORS[b.theme] ?? billing.THEME_COLORS.tillo);
        return send(res, 200, { name: b.shop_name || PRODUCT, short_name: (b.shop_name || PRODUCT).slice(0, 12), start_url: base + '/', scope: base + '/', display: 'standalone',
          background_color: '#f5f9f8', theme_color: color,
          icons: [{ src: `${base}/icon-192.png`, sizes: '192x192', type: 'image/png' }, { src: `${base}/icon-512.png`, sizes: '512x512', type: 'image/png' }] }, { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' });
      }
      // ---- the app's own files
      const rel = normalize(path === '/' ? '/index.html' : path);
      if (rel.includes('..') || rel.split('/').some((p) => p.startsWith('.'))) return send(res, 400, { error: 'Bad path' });
      const data = await readFile(join(root, rel));
      // Every page learns where it lives from a <base> tag, so all its relative addresses (api/..., invoice.html) resolve under the sub-path.
      const body = extname(rel) === '.html' ? data.toString('utf8').replace('<head>', `<head>\n<base href="${base}/">`) : data;
      res.writeHead(200, { ...SECURITY, 'content-type': types[extname(rel)] ?? 'application/octet-stream',
        'cache-control': rel.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache' });
      res.end(body);
    } catch (e) {
      if (e instanceof auth.Denied) return send(res, e.status, { error: e.message, code: e.code });
      if (e instanceof Bad) return send(res, 400, { error: e.message });
      if (e.code === 'ENOENT' || e.code === 'EISDIR') return send(res, 404, { error: 'Not found' });
      if (String(e.message).includes('UNIQUE')) return send(res, 400, { error: 'That already exists' });
      console.error(e);
      send(res, 500, { error: 'Something went wrong on the server' });
    }
  });
  server.routes = ROUTES.map(([method, re, who]) => ({ method, pattern: re.source, who })); // lets the tests check every route's lock
  return server;
}

// A short, safe summary of a request body for the activity log (never contains a password: none of these routes take one).
const brief = (b) => Object.entries(b).filter(([k, v]) => k !== 'client_key' && v !== '' && v != null && typeof v !== 'object').map(([k, v]) => `${k}=${String(v).slice(0, 80)}`).join(', ');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  const base = cleanBase(process.env.BASE_PATH);
  createServer(openDb()).listen(port, '0.0.0.0', () => console.log(`Tillo on http://localhost:${port}${base}/`));
}
