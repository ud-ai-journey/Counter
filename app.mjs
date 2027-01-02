import { tx, nextBarcode, dumpAll, dumpTableNames, dumpPart } from './dbcore.mjs';
import { toPaise } from './money.mjs';
import * as billing from './billing.mjs';
import * as buying from './purchasing.mjs';
import * as orders from './orders.mjs';
import * as returns from './returns.mjs';
import * as reports from './reports.mjs';
import * as logo from './logo.mjs';
import * as catalog from './catalog.mjs';
import * as stock from './stock.mjs';
import * as remove from './remove.mjs';
import * as taxes from './taxes.mjs';
import * as receipts from './receipts.mjs';
import * as imports from './import.mjs';
import * as updates from './update.mjs';
import './public/barcode.js';
import './public/labelengine.js';
import { PREVIEW_PAGES, NOINDEX, previewTags } from './preview.mjs';
import * as auth from './auth.mjs';

// This file speaks only standard web Request/Response, so the same code runs in Node (local use and tests, see server.mjs)
// and inside a Cloudflare Durable Object (see worker.mjs).

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain', '.pdf': 'application/pdf', '.webmanifest': 'application/manifest+json' };

const { Bad } = billing;

// "Tell me when it is down to ...": a whole number from 0 to 10,000; empty means 3, as before.
const cleanLow = (v) => { if (v === undefined || v === null || v === '') return 3; if (typeof v !== 'number' && !(typeof v === 'string' && /^\s*\d{1,6}\s*$/.test(v))) throw new Bad('The low-stock number must be a whole number, 0 to 10,000'); const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 10000) throw new Bad('The low-stock number must be a whole number, 0 to 10,000'); return n; };
const itemSelect = `select i.id, i.kind, i.size, i.colour, i.price_paise, i.price_paise / 100.0 as price, i.qty, i.barcode, i.sku, i.last_cost_paise, i.active,
  p.id as product_id, p.name, p.category, p.category_id, p.style_code, p.hsn, p.gst_rate, p.gst_mode, p.low_at
  from items i join products p on p.id = i.product_id`;

export const LABEL_MAX = 1000;
// the shop's printer profiles, label designs and receipt settings (always cleaned, so a bad value in storage cannot reach a printer)
function printConfig(db) {
  let stored = {}; try { stored = JSON.parse(db.prepare("select value from settings where key = 'print_config'").get()?.value ?? '{}'); } catch { /* start from the ready-made ones */ }
  return globalThis.TilloLabels.cleanConfig(stored);
}
export const BACKUP_ONE_FILE_MAX = 20000;   // items + bill lines; above this the one-file download is refused and the app uses slices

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
    // One page of items (never everything). `opts`: q, category, status, limit, offset. Returns { items, next }.
    listItems(opts = {}) { return stock.listItems(db, typeof opts === 'string' ? { q: opts } : opts); },

    lookup(code) {
      const row = db.prepare(`${itemSelect} where i.barcode = ? and i.active = 1`).get(String(code).trim());
      if (!row) throw new Bad('No item has this barcode');
      return row;
    },

    // Items for a product, one per size-and-colour row. Each row has its own price, quantity, barcode and SKU.
    makeItems(pid, style, kind, variants, noStock) {
      if (!variants.length) throw new Bad('Add at least one size or colour');
      if (variants.length > 100) throw new Bad('That is too many sizes and colours at once (most is 100). Add the rest as a second step.');
      const seen = new Set(db.prepare('select size, colour from items where product_id = ? and active = 1').all(pid).map((r) => `${r.size.toLowerCase()}|${r.colour.toLowerCase()}`));
      const takenSku = new Set(), made = [];
      const prod = db.prepare('select name, category, style_code from products where id = ?').get(pid);
      for (const v of variants) {
        const size = String(v.size ?? '').replace(/\s+/g, ' ').trim(), colour = String(v.colour ?? '').replace(/\s+/g, ' ').trim();
        if (/[,;]/.test(size) || /[,;]/.test(colour)) throw new Bad('Put one size (and one colour) in each row. Type sizes like S, M, L in the sizes box and each one gets its own row, barcode and price.');
        if (size.length > 30 || colour.length > 30) throw new Bad('A size or colour name is too long (30 letters at most)');
        const key = `${size.toLowerCase()}|${colour.toLowerCase()}`;
        if ((size || colour) && seen.has(key)) throw new Bad(`${[size, colour].filter(Boolean).join(' ') || 'This item'} is listed twice for this product`);
        seen.add(key);
        if (v.price === undefined || v.price === null || String(v.price).trim() === '') throw new Bad(`Enter a price for ${[size, colour].filter(Boolean).join(' ') || 'every item'}`);
        const price = toPaise(num(v.price, 'Price'));
        // A unique piece is always exactly one; a variant takes the quantity received.
        const qty = noStock ? 0 : kind === 'piece' ? 1 : int(v.qty ?? 0, 'Quantity');
        let sku;
        if (v.sku !== undefined && String(v.sku).trim() !== '') {
          sku = catalog.cleanSku(v.sku);
          if (takenSku.has(sku) || db.prepare('select 1 from items where sku = ?').get(sku)) throw new Bad(`The SKU ${sku} is already used`);
        } else sku = catalog.uniqueSku(db, catalog.skuBase(style, size, colour), takenSku);
        takenSku.add(sku);
        const barcode = nextBarcode(db);
        const id = Number(db.prepare('insert into items (product_id, kind, size, colour, price_paise, qty, barcode, sku, search) values (?,?,?,?,?,?,?,?,?)')
          .run(pid, kind, size, colour, price, qty, barcode, sku, catalog.searchText(prod, { size, colour, barcode, sku })).lastInsertRowid);
        if (qty) db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(id, qty, 'Opening stock');
        made.push(id);
      }
      return made;
    },

    createProduct(body) {
      const name = String(body.name ?? '').trim();
      if (!name) throw new Bad('Product name is required');
      const kind = body.kind === 'piece' ? 'piece' : 'variant';
      const variants = Array.isArray(body.variants) ? body.variants : [];
      if (!variants.length) throw new Bad('Add at least one size or colour');
      const gst = num(body.gst_rate ?? (taxes.ruleFor(db, body.category_id ? Number(body.category_id) : null)?.slabs[0]?.rate ?? 5), 'GST rate');
      return tx(db, () => {
        const cat = catalog.resolveCategory(db, body);
        const hsn = String(body.hsn ?? '').trim() || cat?.hsn || '';
        let style = catalog.cleanStyleCode(body.style_code);
        if (style && db.prepare('select 1 from products where style_code = ?').get(style)) throw new Bad(`The style code ${style} is already used`);
        if (!style) style = catalog.suggestStyleCode(db, cat?.prefix || 'ITM');
        // With no fixed rate typed, and price steps set up for this category (or the shop), the steps decide; otherwise the product keeps one fixed rate, as before.
        const useRule = body.gst_mode === 'rule' || (body.gst_mode === undefined && body.gst_rate === undefined && !!taxes.ruleFor(db, cat?.id));
        const pid = Number(db.prepare('insert into products (name, category, category_id, hsn, gst_rate, style_code, gst_mode, low_at) values (?,?,?,?,?,?,?,?)')
          .run(name, cat?.name ?? '', cat?.id ?? null, hsn, gst, style, useRule ? 'rule' : 'fixed', cleanLow(body.low_at)).lastInsertRowid);
        return this.makeItems(pid, style, kind, variants, body.no_stock === true).map((id) => db.prepare(`${itemSelect} where i.id = ?`).get(id));
      });
    },

    // Add more sizes or colours to a product that already exists.
    addItems(productId, body) {
      const p = db.prepare('select * from products where id = ?').get(productId);
      if (!p) throw new Bad('Product not found');
      const kind = body.kind ? (body.kind === 'piece' ? 'piece' : 'variant') : (db.prepare('select kind from items where product_id = ? limit 1').get(productId)?.kind ?? 'variant');
      return tx(db, () => this.makeItems(productId, p.style_code || catalog.suggestStyleCode(db, 'ITM'), kind, Array.isArray(body.variants) ? body.variants : [], body.no_stock === true)
        .map((id) => db.prepare(`${itemSelect} where i.id = ?`).get(id)));
    },

    updateProduct(id, body) {
      const p = db.prepare('select * from products where id = ?').get(id);
      if (!p) throw new Bad('Product not found');
      return tx(db, () => {
        let { name, category, category_id, hsn, style_code, gst_rate, gst_mode, low_at } = p;
        if (body.low_at !== undefined) low_at = cleanLow(body.low_at);
        if (body.gst_mode !== undefined) { if (!['fixed', 'rule'].includes(body.gst_mode)) throw new Bad('GST can be fixed or by price steps'); gst_mode = body.gst_mode; }
        if (body.gst_rate !== undefined) gst_rate = num(body.gst_rate, 'GST rate');
        if (body.name !== undefined) { name = String(body.name).trim(); if (!name) throw new Bad('Product name is required'); }
        if (body.category_id !== undefined || body.category !== undefined) { const c = catalog.resolveCategory(db, body); category = c?.name ?? ''; category_id = c?.id ?? null; }
        if (body.hsn !== undefined) hsn = String(body.hsn).trim();
        if (body.style_code !== undefined) {
          style_code = catalog.cleanStyleCode(body.style_code) || p.style_code;
          if (style_code !== p.style_code && db.prepare('select 1 from products where style_code = ? and id != ?').get(style_code, id)) throw new Bad(`The style code ${style_code} is already used`);
        }
        db.prepare('update products set name = ?, category = ?, category_id = ?, hsn = ?, style_code = ?, gst_rate = ?, gst_mode = ?, low_at = ? where id = ?').run(name, category, category_id, hsn, style_code, gst_rate, gst_mode, low_at, id);
        catalog.refreshSearch(db, 'product_id = ?', id);
        return db.prepare('select id, name, category, category_id, hsn, gst_rate, gst_mode, style_code, low_at from products where id = ?').get(id);
      });
    },

    setSku(id, body) {
      const sku = catalog.cleanSku(body.sku);
      if (db.prepare('select 1 from items where sku = ? and id != ?').get(sku, id)) throw new Bad(`The SKU ${sku} is already used`);
      const r = db.prepare('update items set sku = ? where id = ?').run(sku, id);
      if (!r.changes) throw new Bad('Item not found');
      catalog.refreshSearch(db, 'id = ?', id);
      return db.prepare(`${itemSelect} where i.id = ?`).get(id);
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
      // spec: "12:2,15:1" = item 12 twice, item 15 once. At most 1,000 labels in one go, so the page stays light.
      const out = [];
      for (const part of String(spec).split(',').filter(Boolean).slice(0, 400)) {
        const [id, copies] = part.split(':').map(Number);
        const row = db.prepare(`${itemSelect} where i.id = ?`).get(id);
        if (row) for (let i = 0; i < Math.min(copies || 1, 200) && out.length < LABEL_MAX; i++) out.push(row);
      }
      return out;
    },
  };
}

// Each route says who may use it: 'public' (no sign-in), 'user' (anyone signed in) or 'admin'.
// A route that is not in this table does not exist, so a new feature is closed to everyone until someone opens it on purpose.
export const MAX_BODY = 1_000_000;          // every request, except the receipt upload below
export const MAX_UPLOAD = receipts.MAX_UPLOAD_BODY;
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

const SECURITY = {
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
const reply = (status, data, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...SECURITY, 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });

// Served from a sub-path: /tillo and /tillo/ both show the app, and /tillo/x is handled as /x. There is deliberately no redirect
// between /tillo and /tillo/: a site in front (Vercel, for example) may strip trailing slashes, and two redirects would loop.
// Pages still find their files because every page carries a <base> tag. A proxy that already removes the prefix before
// forwarding also works, because a path without the prefix is taken as it is.
export function stripBase(url, base) {
  const path = url.pathname;
  if (!base) return { path };
  if (path === base) return { path: '/' };
  return { path: path.startsWith(base + '/') ? path.slice(base.length) : path };
}

const ext = (p) => { const i = p.lastIndexOf('.'); return i > p.lastIndexOf('/') ? p.slice(i) : ''; };

// The app's own files (pages, scripts, images). `readAsset(path)` returns the file's bytes, or null if there is none.
export async function serveStatic(url, { base = '', readAsset, previewFor }) {
  const s = stripBase(url, base);
  if (s.redirect) return s.redirect;
  return staticFile(s.path, base, readAsset, { token: url.searchParams.get('t') ?? '', previewFor });
}
// A mistyped address shows a small page with a way back, not raw code. (Addresses under /api keep their plain JSON answers.)
function notFoundPage(base) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not found</title>
<style>body{margin:0;font:16px/1.5 -apple-system,system-ui,sans-serif;color:#1a2b2a;background:#f5f9f8;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px}
a{display:inline-block;margin-top:14px;padding:12px 22px;border-radius:12px;background:#004441;color:#fff;text-decoration:none;font-weight:600}</style></head>
<body><div><h1 style="margin:0 0 6px;font-size:22px">That page was not found</h1><p style="margin:0;color:#595c5b">The address may have been typed wrongly.</p><a href="${base}/">Go to the app</a></div></body></html>`;
  return new Response(html, { status: 404, headers: { ...SECURITY, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

async function staticFile(path, base, readAsset, { token = '', previewFor } = {}) {
  let rel = path === '/' ? '/index.html' : path;
  let parts;
  try { parts = rel.split('/').map(decodeURIComponent); } catch { return reply(400, { error: 'Bad path' }); }
  if (parts.some((p, i) => i > 0 && (p === '..' || p.startsWith('.') || p.includes('\\') || p.includes('\0')))) return reply(400, { error: 'Bad path' });
  let bytes = await readAsset(rel);
  if (!bytes && !ext(rel)) { bytes = await readAsset(rel + '.html'); if (bytes) rel += '.html'; } // clean addresses: /welcome shows welcome.html
  if (!bytes) return notFoundPage(base);
  // Every page learns where it lives from a <base> tag, so all its relative addresses (api/..., invoice.html) resolve under the sub-path.
  let body = ext(rel) === '.html' ? new TextDecoder().decode(bytes).replace('<head>', `<head>\n<base href="${base}/">`) : bytes;
  const headers = { ...SECURITY, 'content-type': types[ext(rel)] ?? 'application/octet-stream', 'cache-control': rel.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache' };
  const kind = PREVIEW_PAGES[rel.slice(1)];
  if (kind) { // an invoice or credit note: never listed by search engines; and the tags that make a pasted link show the shop's name and logo
    let tags = '';
    if (token && previewFor) { try { tags = (await previewFor(kind, token)) || ''; } catch { tags = ''; } }
    body = body.replace('</head>', `${NOINDEX}\n${tags}\n</head>`);
    headers['x-robots-tag'] = 'noindex, nofollow';
    headers['cache-control'] = 'no-store';
  }
  return new Response(body, { status: 200, headers });
}

// `options.env` holds the settings (BASE_PATH, SETUP_CODE, COOKIE_SECURE, TRUST_PROXY); `options.readAsset` serves the app's files
// (left out on Cloudflare, where the Worker serves them before the database is involved).
export function createApp(db, options = {}) {
  const env = options.env ?? {};
  const api = createApi(db);
  const base = cleanBase(options.basePath ?? env.BASE_PATH);
  const secureCookie = options.secureCookie ?? env.COOKIE_SECURE === '1';
  const setupCode = options.setupCode ?? env.SETUP_CODE ?? '';
  // AUTH_SECRET encrypts authenticator secrets; RECOVERY_KEY (optional) lets the person running the server rescue a locked-out admin.
  const authSecret = options.authSecret ?? env.AUTH_SECRET ?? '';
  const recoveryKey = String(options.recoveryKey ?? env.RECOVERY_KEY ?? '');
  if (authSecret) auth.configureAuth({ authSecret });
  let recoverTries = [];
  const trustProxy = options.trustProxy ?? env.TRUST_PROXY === '1';
  const now = options.now ?? (() => Date.now());
  // When another site fronts this app (fawlabs.in on Vercel passing /tillo through), the request arrives from that site's servers.
  // It says which address the visitor really used in x-forwarded-host. We believe that only when it names exactly PUBLIC_HOST.
  const publicHost = String(options.publicHost ?? env.PUBLIC_HOST ?? '').trim().toLowerCase();
  const firstOf = (request, name) => String(request.headers.get(name) ?? '').split(',')[0].trim();
  const viaProxy = (request) => !!publicHost && firstOf(request, 'x-forwarded-host').toLowerCase() === publicHost;

  const tries = new Map(); // per address: sign-in attempts in the last 10 minutes (a slow guesser across many usernames still gets stopped)
  const tooMany = (ip) => {
    if (!ip) return false; // no visitor address to count (see clientIp): the per-person lockout still applies
    const t = now(), list = (tries.get(ip) ?? []).filter((x) => t - x < 600_000);
    list.push(t); tries.set(ip, list);
    if (tries.size > 5000) for (const [k, v] of tries) if (!v.some((x) => t - x < 600_000)) tries.delete(k);
    return list.length > 30;
  };

  const readBody = async (request, max = MAX_BODY) => { // `max` is only raised for the receipt upload route
    if (Number(request.headers.get('content-length') ?? 0) > max) throw new Bad('That request is too large');
    const s = await request.text();
    if (s.length > max) throw new Bad('That request is too large');
    if (!s) return {};
    try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : {}; } catch { throw new Bad('Request was not valid JSON'); }
  };
  const cookies = (request) => Object.fromEntries(String(request.headers.get('cookie') ?? '').split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
  const isHttps = (request) => secureCookie || (trustProxy && request.headers.get('x-forwarded-proto') === 'https');
  const sessionCookie = (request, token, maxAge) => `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=${base || '/'}; Max-Age=${maxAge}${isHttps(request) ? '; Secure' : ''}`;
  // The visitor's address, for the sign-in rate limit. Through the fronting site, the connection comes from its servers, so
  // counting that address would put every visitor in one bucket: use the forwarded visitor address, or count none at all.
  const clientIp = (request, extra) => {
    if (!trustProxy) return extra.ip || '';
    if (viaProxy(request)) return firstOf(request, 'x-forwarded-for') || firstOf(request, 'x-real-ip');
    return firstOf(request, 'cf-connecting-ip') || firstOf(request, 'x-forwarded-for') || extra.ip || '';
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
    ['GET', /^\/api\/brand$/, 'public', () => { const s = billing.getSettings(db); return { shop_name: s.shop_name, tagline: s.tagline, theme: s.theme, brand_color: s.brand_color, logo_v: s.logo_v || '' }; }],
    ['GET', /^\/api\/logo$/, 'public', () => { const l = logo.getLogo(db); return l ? { image: l.bytes, type: l.type } : [404, { error: 'No logo' }]; }], // the invoice and sign-in pages are opened without signing in
    ['GET', /^\/api\/invoice\/([\w-]+)$/, 'public', (c) => billing.getBillByToken(db, c.m[1])],
    ['GET', /^\/api\/credit-note\/([\w-]+)$/, 'public', (c) => returns.getCreditNoteByToken(db, c.m[1])],
    ['GET', /^\/api\/auth\/me$/, 'public', (c) => ({ user: c.user, needs_setup: auth.needsSetup(db), ...(c.user ? { two_factor: auth.twoFactorStatus(db, c.user) } : {}) })],

    // ---- anyone signed in
    ['GET', /^\/api\/items$/, 'user', (c) => { const r = api.listItems(Object.fromEntries(c.url.searchParams)); return { ...r, items: hideCost(c.user, r.items) }; }],
    ['GET', /^\/api\/stock$/, 'user', (c) => stock.listStock(db, Object.fromEntries(c.url.searchParams))],
    ['GET', /^\/api\/stock\/(\d+)$/, 'user', (c) => { const r = stock.productItems(db, id(c.m), c.url.searchParams.get('q') ?? ''); return { ...r, items: hideCost(c.user, r.items) }; }],
    ['GET', /^\/api\/lookup$/, 'user', (c) => hideCost(c.user, api.lookup(c.url.searchParams.get('code') ?? ''))],
    ['GET', /^\/api\/settings$/, 'user', () => billing.getSettings(db)],
    ['GET', /^\/api\/categories$/, 'user', () => catalog.listCategories(db)],
    ['POST', /^\/api\/bills$/, 'user', async (c) => { const body = await c.body();
      // Work lines and order advances belong to delivering an order. Accepting them here would let a hand-made request bill any price, or use another order's advance.
      if (body.service_lines !== undefined || body.order_id !== undefined) throw new Bad('Bill work through its order: open the order and press Deliver');
      const b = billing.createBill(db, body); madeBy('bills', b.id, c.user); return [201, b]; }],
    ['GET', /^\/api\/bills$/, 'user', (c) => billing.listBills(db, c.url.searchParams.get('q') ?? '')],
    ['GET', /^\/api\/bills\/(\d+)$/, 'user', (c) => billing.getBill(db, id(c.m))],
    ['GET', /^\/api\/customers$/, 'user', (c) => billing.listCustomers(db, c.url.searchParams.get('q') ?? '')],
    ['GET', /^\/api\/customer$/, 'user', (c) => billing.findCustomer(db, c.url.searchParams.get('mobile') ?? '')],
    ['POST', /^\/api\/customers\/(\d+)\/payments$/, 'user', async (c) => [201, billing.receivePayment(db, id(c.m), await c.body())],
      (c) => `Payment from customer #${id(c.m)}: ${c.bodyText}`],
    ['POST', /^\/api\/orders$/, 'user', async (c) => { const body = await c.body(); const o = orders.createOrder(db, body, undefined, c.user); madeBy('orders', o.id, c.user); return [201, o]; }],
    ['GET', /^\/api\/orders$/, 'user', (c) => orders.listOrders(db, { scope: c.url.searchParams.get('scope') ?? 'active', q: c.url.searchParams.get('q') ?? '' })],
    ['GET', /^\/api\/orders\/(\d+)$/, 'user', (c) => orders.getOrder(db, id(c.m))],
    ['PUT', /^\/api\/orders\/(\d+)$/, 'user', async (c) => orders.updateOrder(db, id(c.m), await c.body())],
    ['POST', /^\/api\/orders\/(\d+)\/status$/, 'user', async (c) => orders.setStatus(db, id(c.m), await c.body())],
    ['POST', /^\/api\/orders\/(\d+)\/advance$/, 'user', async (c) => orders.addAdvance(db, id(c.m), await c.body()), (c) => `Advance taken on order #${id(c.m)}`],
    ['POST', /^\/api\/orders\/(\d+)\/deliver$/, 'user', async (c) => { const body = await c.body(); const o = orders.deliverOrder(db, id(c.m), body); madeBy('bills', o.bill?.id, c.user); return o; }, (c) => `Delivered order #${id(c.m)}`],
    ['GET', /^\/api\/customers\/(\d+)\/measurements$/, 'user', (c) => orders.lastMeasurements(db, id(c.m), c.url.searchParams.get('garment') ?? '')],
    ['POST', /^\/api\/returns$/, 'user', async (c) => { const b = await c.body(); needAdminForLate(c.user, b); const cn = returns.createReturn(db, b); madeBy('credit_notes', cn.id, c.user); return [201, cn]; },
      (c, r) => `Return ${r.cn_no}${c.lateOk ? ' (after the return period)' : ''}`],
    ['POST', /^\/api\/exchanges$/, 'user', async (c) => { const b = await c.body(); needAdminForLate(c.user, b); const x = returns.createExchange(db, b); madeBy('credit_notes', x.credit_note.id, c.user); if (x.bill) madeBy('bills', x.bill.id, c.user); return [201, x]; },
      (c, r) => `Exchange ${r.credit_note.cn_no}${c.lateOk ? ' (after the return period)' : ''}`],
    ['GET', /^\/api\/credit-notes$/, 'user', () => returns.listCreditNotes(db)],

    // ---- admin only
    ['POST', /^\/api\/products$/, 'admin', async (c) => [201, api.createProduct(await c.body())], (c, r) => `Added product "${r[0]?.name}" (${r.length} item${r.length === 1 ? '' : 's'})`],
    ['GET', /^\/api\/import\/limits$/, 'admin', () => imports.limits(db, now())],
    ['GET', /^\/api\/import\/batches$/, 'admin', () => imports.listBatches(db)],
    ['POST', /^\/api\/import\/check$/, 'admin', async (c) => imports.existing(db, await c.body())],
    ['POST', /^\/api\/import\/start$/, 'admin', async (c) => [201, imports.startBatch(db, await c.body(), c.user, now())], (c, r) => `Started importing "${r.file_name}" (${r.rows_total} rows)`],
    ['GET', /^\/api\/import\/(\d+)$/, 'admin', (c) => imports.getBatch(db, id(c.m))],
    ['POST', /^\/api\/import\/(\d+)\/chunk$/, 'admin', async (c) => imports.importChunk(db, id(c.m), await c.body(), c.user, now())],
    ['POST', /^\/api\/import\/(\d+)\/finish$/, 'admin', async (c) => imports.finishBatch(db, id(c.m), (await c.body()).status), (c, r) => `Import #${r.id} ${r.status}: ${r.products} products, ${r.items} items, ${r.skipped} skipped`],
    ['POST', /^\/api\/import\/(\d+)\/resume$/, 'admin', (c) => imports.resumeBatch(db, id(c.m)), (c, r) => `Resumed import #${r.id} at ${r.rows_done} of ${r.rows_total}`],
    ['POST', /^\/api\/import\/(\d+)\/undo$/, 'admin', async (c) => imports.undoStep(db, id(c.m)), (c, r) => (r.done ? `Undid import #${id(c.m)}` : '')],
    ['POST', /^\/api\/update\/preview$/, 'admin', async (c) => updates.previewRows(db, (await c.body()).rows)],
    ['POST', /^\/api\/update\/apply$/, 'admin', async (c) => updates.applyRows(db, (await c.body()).rows), (c, r) => (r.prices || r.stock ? `Excel update: ${r.prices} price${r.prices === 1 ? '' : 's'} and ${r.stock} stock count${r.stock === 1 ? '' : 's'} changed` : '')],
    ['GET', /^\/api\/print\/config$/, 'user', () => printConfig(db)],
    ['PUT', /^\/api\/print\/config$/, 'admin', async (c) => { const clean = globalThis.TilloLabels.cleanConfig(await c.body()); db.prepare("insert into settings (key, value) values ('print_config', ?) on conflict(key) do update set value = excluded.value").run(JSON.stringify(clean)); return clean; }, () => 'Printer and label settings saved'],
    ['POST', /^\/api\/labels\/printed$/, 'admin', async (c) => { const ids = ((await c.body()).ids ?? []).map(Number).filter(Number.isInteger).slice(0, 1000); db.prepare("update items set labels_printed_at = datetime('now') where id in (select value from json_each(?))").run(JSON.stringify(ids)); return { marked: ids.length }; }],
    ['GET', /^\/api\/export\/items$/, 'admin', (c) => imports.exportPage(db, Object.fromEntries(c.url.searchParams))],
    ['GET', /^\/api\/tax$/, 'admin', () => taxes.getTax(db)],
    ['POST', /^\/api\/tax\/rules$/, 'admin', async (c) => [201, taxes.saveRule(db, null, await c.body())], (c, r) => `Added price rule "${r.name}"`],
    ['PUT', /^\/api\/tax\/rules\/(\d+)$/, 'admin', async (c) => taxes.saveRule(db, id(c.m), await c.body()), (c, r) => `Price rule "${r.name}" changed: ${r.slabs.map((s) => `${s.up_to_paise === null ? 'above' : 'up to ' + s.up_to_paise / 100}: ${s.rate}%`).join(', ')}`],
    ['PUT', /^\/api\/tax\/default$/, 'admin', async (c) => { taxes.setDefaultRule(db, (await c.body()).rule_id ?? null); return taxes.getTax(db); }, (c) => `Shop-wide goods GST rule set: ${c.bodyText}`],
    ['PUT', /^\/api\/tax\/category\/(\d+)$/, 'admin', async (c) => { taxes.setCategoryRule(db, id(c.m), (await c.body()).rule_id ?? null); return taxes.getTax(db); }, (c) => `Category #${id(c.m)} GST rule set: ${c.bodyText}`],
    ['PUT', /^\/api\/tax\/services$/, 'admin', async (c) => taxes.saveServiceRates(db, await c.body()), () => 'GST and SAC code for work changed'],
    ['POST', /^\/api\/products\/(\d+)\/prices$/, 'admin', async (c) => taxes.setProductPrices(db, id(c.m), await c.body()), (c) => `All sizes of product #${id(c.m)} priced: ${c.bodyText}`],
    ['POST', /^\/api\/categories\/(\d+)\/raise-prices$/, 'admin', async (c) => taxes.raiseCategoryPrices(db, id(c.m), (await c.body()).percent), (c) => `Prices in category #${id(c.m)} changed: ${c.bodyText}`],
    ['GET', /^\/api\/style-code$/, 'admin', (c) => { const cat = catalog.resolveCategory(db, { category_id: c.url.searchParams.get('category_id') || undefined }); return { style_code: catalog.suggestStyleCode(db, cat?.prefix || 'ITM') }; }],
    ['PUT', /^\/api\/products\/(\d+)$/, 'admin', async (c) => api.updateProduct(id(c.m), await c.body()), (c) => `Product #${id(c.m)} changed: ${c.bodyText}`],
    ['POST', /^\/api\/items\/(\d+)\/delete$/, 'admin', (c) => remove.removeItem(db, id(c.m)), (c, r) => `Deleted "${r.name}" (barcode ${r.barcode})${r.hidden ? ', kept on its old bills' : ''}`],
    ['POST', /^\/api\/products\/(\d+)\/delete$/, 'admin', (c) => remove.removeProduct(db, id(c.m)), (c, r) => `Deleted product "${r.name}": ${r.deleted + r.hidden} size(s)${r.hidden ? `, ${r.hidden} kept on old bills` : ''}`],
    ['POST', /^\/api\/products\/(\d+)\/items$/, 'admin', async (c) => [201, api.addItems(id(c.m), await c.body())], (c, r) => `Added ${r.length} size${r.length === 1 ? '' : 's'} to "${r[0]?.name}"`],
    ['PUT', /^\/api\/items\/(\d+)\/sku$/, 'admin', async (c) => api.setSku(id(c.m), await c.body()), (c) => `SKU changed on item #${id(c.m)}: ${c.bodyText}`],
    ['POST', /^\/api\/categories$/, 'admin', async (c) => [201, catalog.createCategory(db, await c.body())], (c, r) => `Added category ${r.name}`],
    ['POST', /^\/api\/categories\/reorder$/, 'admin', async (c) => catalog.reorderCategories(db, (await c.body()).ids), () => 'Categories reordered'],
    ['PUT', /^\/api\/categories\/(\d+)$/, 'admin', async (c) => catalog.updateCategory(db, id(c.m), await c.body()), (c) => `Category #${id(c.m)} changed: ${c.bodyText}`],
    ['GET', /^\/api\/labels\/select$/, 'admin', (c) => stock.pickForLabels(db, Object.fromEntries(c.url.searchParams))],
    ['GET', /^\/api\/labels$/, 'admin', (c) => api.labels(c.url.searchParams.get('items') ?? '')],
    ['POST', /^\/api\/items\/(\d+)\/stock$/, 'admin', async (c) => api.adjustStock(id(c.m), await c.body()), (c) => `Stock changed on item #${id(c.m)}: ${c.bodyText}`],
    ['PUT', /^\/api\/items\/(\d+)\/price$/, 'admin', async (c) => api.setPrice(id(c.m), await c.body()), (c) => `Price changed on item #${id(c.m)}: ${c.bodyText}`],
    ['PUT', /^\/api\/logo$/, 'admin', async (c) => logo.saveLogo(db, (await c.body()).image), () => 'Shop logo changed'],
    ['POST', /^\/api\/logo\/remove$/, 'admin', async () => logo.removeLogo(db), () => 'Shop logo removed'],
    ['PUT', /^\/api\/settings$/, 'admin', async (c) => billing.saveSettings(db, await c.body()), () => 'Shop settings saved'],
    ['POST', /^\/api\/bills\/(\d+)\/cancel$/, 'admin', async (c) => billing.cancelBill(db, id(c.m), await c.body()), (c) => `Cancelled bill #${id(c.m)}: ${c.bodyText}`],
    ['GET', /^\/api\/suppliers$/, 'admin', (c) => buying.listSuppliers(db, c.url.searchParams.get('q') ?? '')],
    ['POST', /^\/api\/suppliers$/, 'admin', async (c) => [201, buying.createSupplier(db, await c.body())], (c, r) => `Added supplier ${r.name}`],
    ['POST', /^\/api\/suppliers\/(\d+)\/payments$/, 'admin', async (c) => [201, buying.paySupplier(db, id(c.m), await c.body())], (c) => `Paid supplier #${id(c.m)}: ${c.bodyText}`],
    ['POST', /^\/api\/purchases$/, 'admin', async (c) => { const p = buying.createPurchase(db, await c.body()); madeBy('purchases', p.id, c.user); return [201, p]; }, (c, r) => `Supplier bill ${r.bill_no ?? ''} saved`],
    ['GET', /^\/api\/purchases$/, 'admin', () => buying.listPurchases(db)],
    ['GET', /^\/api\/purchases\/(\d+)$/, 'admin', (c) => buying.getPurchase(db, id(c.m))],
    ['POST', /^\/api\/purchases\/(\d+)\/files$/, 'admin', async (c) => [201, receipts.addFile(db, id(c.m), await c.body(), c.user)], (c, r) => `Added a ${r.mime === 'application/pdf' ? 'PDF' : 'photo'} to supplier bill #${id(c.m)} (${Math.round(r.size / 1024)} KB)`, receipts.MAX_UPLOAD_BODY],
    ['GET', /^\/api\/purchases\/(\d+)\/files\/(\d+)$/, 'admin', (c) => ({ private_file: receipts.getFile(db, id(c.m), Number(c.m[2])) })],
    ['POST', /^\/api\/purchases\/(\d+)\/files\/(\d+)\/remove$/, 'admin', async (c) => receipts.removeFile(db, id(c.m), Number(c.m[2])), (c, r) => `Removed "${r.name}" from supplier bill #${id(c.m)}`],
    ['GET', /^\/api\/receipts\/usage$/, 'admin', () => receipts.usage(db)],
    ['POST', /^\/api\/purchases\/(\d+)\/cancel$/, 'admin', async (c) => buying.cancelPurchase(db, id(c.m), await c.body()), (c) => `Cancelled supplier bill #${id(c.m)}: ${c.bodyText}`],
    ['POST', /^\/api\/orders\/(\d+)\/cancel$/, 'admin', async (c) => orders.cancelOrder(db, id(c.m), await c.body()), (c) => `Cancelled order #${id(c.m)}: ${c.bodyText}`],
    ['GET', /^\/api\/dashboard$/, 'admin', () => reports.getDashboard(db, new Date(now()))],
    ['GET', /^\/api\/reports$/, 'admin', (c) => reports.getReport(db, reports.parseRange(c.url.searchParams.get('from'), c.url.searchParams.get('to')))],
    ['GET', /^\/api\/reports\/day-sales$/, 'admin', (c) => reports.daySales(db, reports.parseRange(c.url.searchParams.get('from'), c.url.searchParams.get('to')))],
    ['GET', /^\/api\/reports\/(sales-register|purchase-register|gst-summary|profit)\.csv$/, 'admin', (c) => {
      const range = reports.parseRange(c.url.searchParams.get('from'), c.url.searchParams.get('to'));
      const body = c.m[1] === 'sales-register' ? reports.salesRegisterCsv(db, range) : c.m[1] === 'purchase-register' ? reports.purchaseRegisterCsv(db, range) : c.m[1] === 'profit' ? reports.profitCsv(db, range) : reports.gstSummaryCsv(db, range);
      return { file: '﻿' + body, type: 'text/csv; charset=utf-8', name: `${c.m[1]}-${range.from}-to-${range.to}.csv` }; // the BOM makes Excel read ₹ and Indian names correctly
    }, (c) => `Downloaded ${c.m[1]}`],
    ['GET', /^\/api\/backup\.json$/, 'admin', () => {
      // One file, for shops small enough to build it in one go. A big shop's backup comes in slices (below), so no single request has to hold everything.
      if (db.prepare('select count(*) as n from items').get().n + db.prepare('select count(*) as n from bill_lines').get().n > BACKUP_ONE_FILE_MAX) throw new Bad('Your shop is too big to download in one go. Use the Download a full backup button in the app: it fetches the data in parts and puts them together.');
      return { file: JSON.stringify({ app: 'tillo', made_at: new Date(now()).toISOString(), tables: dumpAll(db) }, null, 1), name: `tillo-backup-${new Date(now()).toISOString().slice(0, 10)}.json`, type: 'application/json' };
    }, () => 'Downloaded a full backup'],
    ['GET', /^\/api\/backup-parts$/, 'admin', () => ({ made_at: new Date(now()).toISOString(), tables: dumpTableNames(db).map((name) => ({ name, rows: db.prepare(`select count(*) as n from ${name}`).get().n })) }), () => 'Started a full backup download'],
    ['GET', /^\/api\/backup-part$/, 'admin', (c) => {
      const table = c.url.searchParams.get('table') ?? '';
      if (!dumpTableNames(db).includes(table)) throw new Bad('Unknown table');
      return dumpPart(db, table, c.url.searchParams.get('after'));
    }],
    ['GET', /^\/api\/users$/, 'admin', () => auth.listUsers(db)],
    ['POST', /^\/api\/users$/, 'admin', async (c) => [201, await auth.createUser(db, await c.body(), c.user, now())]],
    ['PUT', /^\/api\/users\/(\d+)$/, 'admin', async (c) => auth.updateUser(db, id(c.m), await c.body(), c.user, now())],
    ['POST', /^\/api\/users\/(\d+)\/2fa\/reset$/, 'admin', async (c) => auth.resetTwoFactor(db, id(c.m), c.user, now()), (c) => `Cleared two-factor for person #${id(c.m)}`],
    ['POST', /^\/api\/users\/(\d+)\/password$/, 'admin', async (c) => auth.resetPassword(db, id(c.m), (await c.body()).password, c.user, now())],
    ['GET', /^\/api\/audit$/, 'admin', (c) => auth.listAudit(db, { limit: c.url.searchParams.get('limit'), before: c.url.searchParams.get('before') })],
  ];

  async function handle(request, extra = {}) {
    const url = new URL(request.url);
    try {
      const s = stripBase(url, base);
      if (s.redirect) return s.redirect;
      const path = s.path, method = request.method;
      if (path.startsWith('/api/')) {
        const token = cookies(request)[COOKIE] ?? '';
        const user = auth.authenticate(db, token, now());
        // A browser on another site could try to act as a signed-in user. Refuse writes that did not come from this site.
        if (method !== 'GET' && method !== 'HEAD') {
          const origin = request.headers.get('origin');
          let originHost = null;
          const host = viaProxy(request) ? publicHost : url.host; // the address the visitor's browser used
          try { originHost = origin ? new URL(origin).host : host; } catch { /* "null" origin: treated as another site */ }
          if (originHost !== host) throw new auth.Denied('Request came from another site', 403, 'origin');
          if (!String(request.headers.get('content-type') ?? '').startsWith('application/json')) throw new auth.Denied('Requests must be JSON', 415, 'type');
        }
        // sign in / out / setup / change own password are handled first: they need their own cookie handling
        if (method === 'POST' && path === '/api/auth/login') {
          if (tooMany(clientIp(request, extra))) throw new auth.Denied('Too many attempts from this device. Wait ten minutes.', 429, 'locked');
          const r = await auth.login(db, await readBody(request), now());
          return reply(200, { user: r.user, ...(r.recovery_left !== undefined ? { recovery_left: r.recovery_left } : {}) }, { 'set-cookie': sessionCookie(request, r.token, auth.SESSION_MS / 1000) });
        }
        if (method === 'POST' && path === '/api/auth/setup') {
          if (tooMany(clientIp(request, extra))) throw new auth.Denied('Too many attempts from this device. Wait ten minutes.', 429, 'locked');
          const body = await readBody(request);
          if (setupCode && body.setup_code !== setupCode) throw new auth.Denied('The setup code is not right', 403, 'setup_code');
          const u = await auth.setupAdmin(db, body, now());
          if (body.shop_name) billing.saveSettings(db, { shop_name: String(body.shop_name).slice(0, 80) });
          const r = await auth.login(db, { username: body.username, password: body.password }, now());
          return reply(201, { user: u }, { 'set-cookie': sessionCookie(request, r.token, auth.SESSION_MS / 1000) });
        }
        if (method === 'POST' && path === '/api/auth/logout') {
          auth.logout(db, token, user, now());
          return reply(200, { ok: true }, { 'set-cookie': sessionCookie(request, '', 0) });
        }
        if (method === 'POST' && path === '/api/auth/password') {
          if (!user) throw new auth.Denied('Please sign in', 401, 'auth');
          const b = await readBody(request);
          return reply(200, await auth.changeOwnPassword(db, user, { current: b.current, next: b.next }, token, now()));
        }

        // two-factor set-up for the signed-in person
        if (method === 'POST' && path.startsWith('/api/auth/2fa/')) {
          if (!user) throw new auth.Denied('Please sign in', 401, 'auth');
          const b = await readBody(request), sub = path.slice('/api/auth/2fa/'.length);
          if (sub === 'start') return reply(200, await auth.startTwoFactor(db, user, b, billing.getSettings(db).shop_name || 'Tillo', now()));
          if (sub === 'enable') return reply(200, await auth.enableTwoFactor(db, user, b, now()));
          if (sub === 'disable') return reply(200, await auth.disableTwoFactor(db, user, b, now()));
          if (sub === 'recovery-codes') return reply(200, await auth.newRecoveryCodesFor(db, user, b, now()));
          return reply(404, { error: 'Not found' });
        }
        // The way back in for a locked-out admin. It does not exist at all unless the person running the server set a RECOVERY_KEY.
        if (method === 'POST' && path === '/api/auth/recover') {
          if (recoveryKey.length < 24) return reply(404, { error: 'Not found' });
          const t = now();
          recoverTries = recoverTries.filter((x) => t - x < 600_000);
          if (recoverTries.length >= 5) throw new auth.Denied('Too many attempts. Wait ten minutes.', 429, 'locked');
          recoverTries.push(t);
          const b = await readBody(request);
          if (!auth.safeEqual(b.key, recoveryKey)) { auth.audit(db, null, 'recovery_failed', 'Wrong recovery key', t); throw new auth.Denied('Not allowed', 403, 'recovery_denied'); }
          return reply(200, await auth.recoverAccount(db, { username: b.username, newPassword: b.new_password }, t));
        }

        for (const [rmethod, re, who, handler, note, maxBody] of ROUTES) {
          if (rmethod !== method) continue;
          const m = path.match(re);
          if (!m) continue;
          if (who !== 'public' && !user) throw new auth.Denied('Please sign in', 401, 'auth');
          if (who !== 'public') { // until these are done, nothing else works, however the page behaves: the server enforces it
            if (user.must_change_password) throw new auth.Denied('Choose a new password to continue', 403, 'must_change_password');
            if (auth.requiresTwoFactor(db, user) && !user.twofa) throw new auth.Denied('Set up two-factor sign-in to continue', 403, 'needs_2fa');
          }
          if (who === 'admin' && !admin(user)) throw new auth.Denied('Only an admin can do this', 403, 'admin_only');
          let parsed; // handlers read the body through this, and the audit note can quote it
          const ctx = { m, url, user, bodyText: '', lateOk: false,
            body: async () => { parsed ??= await readBody(request, maxBody); ctx.bodyText = brief(parsed); ctx.lateOk = parsed.late_ok === true; return parsed; } };
          const out = await handler(ctx);
          if (out && out.file !== undefined) { // a download: a spreadsheet or the backup
            if (note) auth.audit(db, user, 'export', note(ctx, out), now());
            return new Response(out.file, { status: 200, headers: { ...SECURITY, 'content-type': out.type, 'content-disposition': `attachment; filename="${out.name}"`, 'cache-control': 'no-store' } });
          }
          if (out && out.private_file !== undefined) { // a receipt: only for a signed-in admin, never stored by the browser or a proxy, and never able to run as a page
            const f = out.private_file;
            return new Response(f.bytes, { status: 200, headers: { ...SECURITY, 'content-type': f.type, 'cache-control': 'private, no-store', 'content-disposition': `${f.type === 'application/pdf' ? 'attachment' : 'inline'}; filename="${f.name.replace(/"/g, '')}"` } });
          }
          if (out && out.image !== undefined) { // the logo: a fixed picture type, never anything the uploader chose, so it cannot run as a page
            return new Response(out.image, { status: 200, headers: { ...SECURITY, 'content-type': out.type, 'cache-control': 'public, max-age=31536000, immutable', 'content-disposition': 'inline' } });
          }
          const [status, data] = Array.isArray(out) && typeof out[0] === 'number' ? out : [200, out];
          if (note) { const text = note(ctx, data); if (text) auth.audit(db, user, 'change', text, now()); }
          return reply(status, data);
        }
        return reply(404, { error: 'Not found' });
      }
      // The home-screen icon and name follow the shop: each shop installs its own app, in its own colour.
      if (path === '/manifest.webmanifest') {
        const b = billing.getSettings(db);
        const color = /^#[0-9a-f]{6}$/i.test(b.brand_color) ? b.brand_color : (billing.THEME_COLORS[b.theme] ?? billing.THEME_COLORS.tillo);
        return reply(200, { name: b.shop_name || PRODUCT, short_name: (b.shop_name || PRODUCT).slice(0, 12), start_url: base + '/', scope: base + '/', display: 'standalone',
          background_color: '#f5f9f8', theme_color: color,
          icons: [{ src: `${base}/icon-192.png`, sizes: '192x192', type: 'image/png' }, { src: `${base}/icon-512.png`, sizes: '512x512', type: 'image/png' }] }, { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' });
      }
      if (!options.readAsset) return notFoundPage(base);
      // The address visitors really used: fawlabs.in when it passes /tillo through, otherwise this server's own address.
      const origin = viaProxy(request) ? `https://${publicHost}` : url.origin;
      const previewFor = (kind, token) => {
        try { return previewTags(kind, kind === 'invoice' ? billing.getBillByToken(db, token) : returns.getCreditNoteByToken(db, token), { origin, base, token }); } catch { return ''; }
      };
      return await staticFile(path, base, options.readAsset, { token: url.searchParams.get('t') ?? '', previewFor });
    } catch (e) {
      if (e instanceof auth.Denied) return reply(e.status, { error: e.message, code: e.code });
      if (e instanceof Bad) return reply(400, { error: e.message });
      if (String(e.message).includes('UNIQUE')) return reply(400, { error: 'That already exists' });
      console.error(e);
      return reply(500, { error: 'Something went wrong on the server' });
    }
  }

  return { handle, routes: ROUTES.map(([method, re, who]) => ({ method, pattern: re.source, who })) }; // routes lets the tests check every route's lock
}

// A short, safe summary of a request body for the activity log (never contains a password: none of these routes take one).
const brief = (b) => Object.entries(b).filter(([k, v]) => k !== 'client_key' && v !== '' && v != null && typeof v !== 'object').map(([k, v]) => `${k}=${String(v).slice(0, 80)}`).join(', ');
