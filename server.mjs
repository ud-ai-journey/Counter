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

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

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

export function createServer(db) {
  const api = createApi(db);
  const json = (res, status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  const readBody = async (req) => {
    let s = '';
    for await (const c of req) s += c;
    if (!s) return {};
    try { return JSON.parse(s); } catch { throw new Bad('Request was not valid JSON'); }
  };

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    try {
      if (path.startsWith('/api/')) {
        let m;
        if (req.method === 'GET' && path === '/api/items') return json(res, 200, api.listItems(url.searchParams.get('q') ?? ''));
        if (req.method === 'GET' && path === '/api/lookup') return json(res, 200, api.lookup(url.searchParams.get('code') ?? ''));
        if (req.method === 'GET' && path === '/api/labels') return json(res, 200, api.labels(url.searchParams.get('items') ?? ''));
        if (req.method === 'POST' && path === '/api/products') return json(res, 201, api.createProduct(await readBody(req)));
        if (req.method === 'POST' && (m = path.match(/^\/api\/items\/(\d+)\/stock$/))) return json(res, 200, api.adjustStock(Number(m[1]), await readBody(req)));
        if (req.method === 'PUT' && (m = path.match(/^\/api\/items\/(\d+)\/price$/))) return json(res, 200, api.setPrice(Number(m[1]), await readBody(req)));
        if (req.method === 'GET' && path === '/api/settings') return json(res, 200, billing.getSettings(db));
        if (req.method === 'PUT' && path === '/api/settings') return json(res, 200, billing.saveSettings(db, await readBody(req)));
        if (req.method === 'POST' && path === '/api/bills') return json(res, 201, billing.createBill(db, await readBody(req)));
        if (req.method === 'GET' && path === '/api/bills') return json(res, 200, billing.listBills(db, url.searchParams.get('q') ?? ''));
        if (req.method === 'GET' && (m = path.match(/^\/api\/bills\/(\d+)$/))) return json(res, 200, billing.getBill(db, Number(m[1])));
        if (req.method === 'POST' && (m = path.match(/^\/api\/bills\/(\d+)\/cancel$/))) return json(res, 200, billing.cancelBill(db, Number(m[1]), await readBody(req)));
        if (req.method === 'GET' && (m = path.match(/^\/api\/invoice\/([\w-]+)$/))) return json(res, 200, billing.getBillByToken(db, m[1]));
        if (req.method === 'GET' && path === '/api/customers') return json(res, 200, billing.listCustomers(db, url.searchParams.get('q') ?? ''));
        if (req.method === 'GET' && path === '/api/customer') return json(res, 200, billing.findCustomer(db, url.searchParams.get('mobile') ?? ''));
        if (req.method === 'POST' && (m = path.match(/^\/api\/customers\/(\d+)\/payments$/))) return json(res, 201, billing.receivePayment(db, Number(m[1]), await readBody(req)));
        if (req.method === 'GET' && path === '/api/suppliers') return json(res, 200, buying.listSuppliers(db, url.searchParams.get('q') ?? ''));
        if (req.method === 'POST' && path === '/api/suppliers') return json(res, 201, buying.createSupplier(db, await readBody(req)));
        if (req.method === 'POST' && (m = path.match(/^\/api\/suppliers\/(\d+)\/payments$/))) return json(res, 201, buying.paySupplier(db, Number(m[1]), await readBody(req)));
        if (req.method === 'POST' && path === '/api/purchases') return json(res, 201, buying.createPurchase(db, await readBody(req)));
        if (req.method === 'GET' && path === '/api/purchases') return json(res, 200, buying.listPurchases(db));
        if (req.method === 'GET' && (m = path.match(/^\/api\/purchases\/(\d+)$/))) return json(res, 200, buying.getPurchase(db, Number(m[1])));
        if (req.method === 'POST' && (m = path.match(/^\/api\/purchases\/(\d+)\/cancel$/))) return json(res, 200, buying.cancelPurchase(db, Number(m[1]), await readBody(req)));
        if (req.method === 'POST' && path === '/api/orders') return json(res, 201, orders.createOrder(db, await readBody(req)));
        if (req.method === 'GET' && path === '/api/orders') return json(res, 200, orders.listOrders(db, { scope: url.searchParams.get('scope') ?? 'active', q: url.searchParams.get('q') ?? '' }));
        if (req.method === 'GET' && (m = path.match(/^\/api\/orders\/(\d+)$/))) return json(res, 200, orders.getOrder(db, Number(m[1])));
        if (req.method === 'PUT' && (m = path.match(/^\/api\/orders\/(\d+)$/))) return json(res, 200, orders.updateOrder(db, Number(m[1]), await readBody(req)));
        if (req.method === 'POST' && (m = path.match(/^\/api\/orders\/(\d+)\/status$/))) return json(res, 200, orders.setStatus(db, Number(m[1]), await readBody(req)));
        if (req.method === 'POST' && (m = path.match(/^\/api\/orders\/(\d+)\/advance$/))) return json(res, 200, orders.addAdvance(db, Number(m[1]), await readBody(req)));
        if (req.method === 'POST' && (m = path.match(/^\/api\/orders\/(\d+)\/deliver$/))) return json(res, 200, orders.deliverOrder(db, Number(m[1]), await readBody(req)));
        if (req.method === 'POST' && (m = path.match(/^\/api\/orders\/(\d+)\/cancel$/))) return json(res, 200, orders.cancelOrder(db, Number(m[1]), await readBody(req)));
        if (req.method === 'GET' && (m = path.match(/^\/api\/customers\/(\d+)\/measurements$/))) return json(res, 200, orders.lastMeasurements(db, Number(m[1]), url.searchParams.get('garment') ?? ''));
        if (req.method === 'POST' && path === '/api/returns') return json(res, 201, returns.createReturn(db, await readBody(req)));
        if (req.method === 'POST' && path === '/api/exchanges') return json(res, 201, returns.createExchange(db, await readBody(req)));
        if (req.method === 'GET' && path === '/api/credit-notes') return json(res, 200, returns.listCreditNotes(db));
        if (req.method === 'GET' && (m = path.match(/^\/api\/credit-note\/([\w-]+)$/))) return json(res, 200, returns.getCreditNoteByToken(db, m[1]));
        if (req.method === 'GET' && path === '/api/reports') return json(res, 200, reports.getReport(db, reports.parseRange(url.searchParams.get('from'), url.searchParams.get('to'))));
        if (req.method === 'GET' && (m = path.match(/^\/api\/reports\/(sales-register|purchase-register|gst-summary)\.csv$/))) {
          const range = reports.parseRange(url.searchParams.get('from'), url.searchParams.get('to'));
          const body = m[1] === 'sales-register' ? reports.salesRegisterCsv(db, range) : m[1] === 'purchase-register' ? reports.purchaseRegisterCsv(db, range) : reports.gstSummaryCsv(db, range);
          res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${m[1]}-${range.from}-to-${range.to}.csv"` });
          return res.end('\ufeff' + body); // the BOM makes Excel read ₹ and Indian names correctly
        }
        return json(res, 404, { error: 'Not found' });
      }
      const rel = normalize(path === '/' ? '/index.html' : path);
      if (rel.includes('..')) return json(res, 400, { error: 'Bad path' });
      const data = await readFile(join(root, rel));
      res.writeHead(200, { 'content-type': types[extname(rel)] ?? 'application/octet-stream' });
      res.end(data);
    } catch (e) {
      if (e instanceof Bad) return json(res, 400, { error: e.message });
      if (e.code === 'ENOENT') return json(res, 404, { error: 'Not found' });
      if (String(e.message).includes('UNIQUE')) return json(res, 400, { error: 'That already exists' });
      console.error(e);
      json(res, 500, { error: 'Something went wrong on the server' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  createServer(openDb()).listen(port, '0.0.0.0', () => console.log(`Boutique billing on http://localhost:${port}`));
}
