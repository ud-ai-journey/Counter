// "Tell me when the quantity is down to N": each product has its own number (default 3), the server uses it everywhere, and the owner can change it later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../app.mjs';
import { createApp } from '../app.mjs';
import * as stock from '../stock.mjs';
import * as reports from '../reports.mjs';
import { oldShopDb, history } from './helpers/old-db.mjs';
import { migrate } from '../dbcore.mjs';

const shop = () => { const db = openDb(':memory:'); return { db, api: createApi(db) }; };
const lowAt = (db, id) => db.prepare('select low_at from products where id = ?').get(id).low_at;
const make = (api, name, qtys, extra = {}) => api.createProduct({ name, ...extra, variants: qtys.map((q, n) => ({ size: `S${n}`, price: 100, qty: q })) })[0].product_id;

test('low_at: 3 when nothing is typed, any whole number from 0 to 10,000 when it is, and a friendly refusal for anything else', () => {
  const { db, api } = shop();
  assert.equal(lowAt(db, make(api, 'Plain', [5])), 3);
  assert.equal(lowAt(db, make(api, 'Five', [5], { low_at: 5 })), 5);
  assert.equal(lowAt(db, make(api, 'Typed text number', [5], { low_at: '7' })), 7, 'a number typed in a box arrives as text');
  assert.equal(lowAt(db, make(api, 'Zero', [5], { low_at: 0 })), 0);
  assert.equal(lowAt(db, make(api, 'Blank box', [5], { low_at: '' })), 3, 'an empty box means the usual 3');
  assert.equal(lowAt(db, make(api, 'Top', [5], { low_at: 10000 })), 10000);
  for (const bad of [-1, 'abc', 2.5, '2.5', 10001, 1e9, NaN, {}, [], true, '1e2x']) {
    assert.throws(() => make(api, 'Bad ' + String(bad), [5], { low_at: bad }), /low-stock number must be a whole number/, `refused: ${JSON.stringify(bad)}`);
  }
  assert.equal(db.prepare("select count(*) as n from products where name like 'Bad %'").get().n, 0, 'a refused product leaves nothing behind');
});

test('low_at can be changed later, and a refused change keeps the old number', () => {
  const { db, api } = shop();
  const id = make(api, 'Kurti', [2]);
  assert.equal(api.updateProduct(id, { low_at: 8 }).low_at, 8);
  assert.equal(lowAt(db, id), 8);
  assert.equal(api.updateProduct(id, { name: 'Kurti 2' }).low_at, 8, 'changing only the name leaves the number');
  assert.throws(() => api.updateProduct(id, { low_at: -2 }), /whole number/);
  assert.throws(() => api.updateProduct(id, { low_at: 'many' }), /whole number/);
  assert.equal(lowAt(db, id), 8);
  assert.equal(api.updateProduct(id, { low_at: 0 }).low_at, 0);
});

test('"running low" uses each product\'s own number: two products, two numbers, and the counts agree everywhere', () => {
  const { db, api } = shop();
  make(api, 'Few', [1, 2, 3, 4, 0], { low_at: 2 });      // low: the 1 and the 2. Sold out: the 0.
  make(api, 'Many', [1, 5, 6, 7, 0], { low_at: 6 });     // low: 1, 5, 6. Sold out: the 0.
  make(api, 'Usual', [3, 4]);                           // the old default: only the 3 is low
  make(api, 'Never', [1, 9], { low_at: 0 });             // 0 means: never "low", only sold out
  const list = stock.listStock(db, { status: 'low' });
  assert.deepEqual(list.products.map((p) => [p.name, p.low_sizes]).sort(), [['Few', 2], ['Many', 3], ['Usual', 1]]);
  const all = Object.fromEntries(stock.listStock(db).products.map((p) => [p.name, p]));
  assert.equal(all.Few.low_sizes, 2); assert.equal(all.Few.sold_out_sizes, 1); assert.equal(all.Never.low_sizes, 0);
  assert.equal(all.Few.low_at, 2); assert.equal(all.Many.low_at, 6);
  // the item list (Bill, Buy, Returns) filters the same way and carries the number
  const items = stock.listItems(db, { status: 'low', limit: 100 }).items;
  assert.equal(items.length, 6); assert.ok(items.every((i) => i.kind === 'variant' && i.qty >= 1 && i.qty <= i.low_at));
  assert.equal(stock.listItems(db, { status: 'out', limit: 100 }).items.length, 2);
  assert.equal(stock.pickForLabels(db, { status: 'low' }).items.length, 6);
  assert.equal(stock.productItems(db, items[0].product_id).product.low_at, items[0].low_at);
  assert.ok(stock.productItems(db, items[0].product_id).items.every((i) => i.low_at === items[0].low_at));
  // the home screen: the same six, and the sold out ones are not counted as low
  assert.equal(reports.getDashboard(db).attention.low_stock.count, 6);
  assert.equal(reports.getDashboard(db).attention.out_of_stock.count, 2);
  // changing the number moves the sizes between the groups straight away
  api.updateProduct(items.find((i) => i.name === 'Few').product_id, { low_at: 4 });
  assert.equal(stock.listStock(db, { status: 'low' }).products.find((p) => p.name === 'Few').low_sizes, 4);
  assert.equal(reports.getDashboard(db).attention.low_stock.count, 8);
});

test('one-of-a-kind pieces are never "low", only sold out, whatever the number', () => {
  const { db, api } = shop();
  api.createProduct({ name: 'Silk saree', kind: 'piece', low_at: 10, variants: [{ colour: 'Red', price: 9000 }] });
  assert.equal(stock.listStock(db, { status: 'low' }).products.length, 0);
  assert.equal(reports.getDashboard(db).attention.low_stock.count, 0);
  const item = db.prepare('select id from items').get();
  db.prepare('update items set qty = 0 where id = ?').run(item.id);
  assert.equal(stock.listStock(db, { status: 'out' }).products.length, 1);
  assert.equal(stock.listItems(db, { status: 'low' }).items.length, 0);
});

test('a shop made before this change gets low_at = 3 on every product, and every bill, balance and report is byte-for-byte unchanged', () => {
  const db = oldShopDb();
  const before = history(db);
  assert.equal(db.prepare("select count(*) as n from pragma_table_info('products') where name = 'low_at'").get().n, 0, 'the old shop has no such column');
  migrate(db);
  const rows = db.prepare('select low_at from products').all();
  assert.equal(rows.length, 4); assert.ok(rows.every((r) => r.low_at === 3));
  assert.equal(JSON.stringify(history(db)), JSON.stringify(before));
  // and the old rule is the new rule: with the number 3 everywhere the low list is what "1 to 3 left" gave before
  const old = db.prepare("select id from items where kind = 'variant' and active = 1 and qty between 1 and 3 order by id").all().map((r) => r.id);
  assert.deepEqual(stock.listItems(db, { status: 'low', limit: 100 }).items.map((i) => i.id).sort(), old.sort());
  migrate(db); // a second time changes nothing
  assert.ok(db.prepare('select low_at from products').all().every((r) => r.low_at === 3));
});

test('the route: saving needs the admin; a biller cannot change the number', async () => {
  const db = openDb(':memory:');
  const app = createApp(db, { env: {} });
  const call = (path, init = {}) => app.handle(new Request('http://localhost' + path, { ...init, headers: { 'content-type': 'application/json', origin: 'http://localhost', ...(init.headers ?? {}) } }));
  const setup = await call('/api/auth/setup', { method: 'POST', body: JSON.stringify({ name: 'O', username: 'owner', password: 'correct horse', shop_name: 'S' }) });
  const ck = setup.headers.get('set-cookie').split(';')[0];
  await call('/api/users', { method: 'POST', headers: { cookie: ck }, body: JSON.stringify({ name: 'P', username: 'priya', password: 'blouse-2026', role: 'biller' }) });
  const login = await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'priya', password: 'blouse-2026' }) });
  const bk = login.headers.get('set-cookie').split(';')[0];
  const made = await (await call('/api/products', { method: 'POST', headers: { cookie: ck }, body: JSON.stringify({ name: 'K', low_at: 4, variants: [{ price: 100, qty: 9 }] }) })).json();
  assert.equal(made[0].low_at, 4);
  const id = made[0].product_id;
  assert.equal((await call(`/api/products/${id}`, { method: 'PUT', headers: { cookie: bk }, body: JSON.stringify({ low_at: 1 }) })).status, 403);
  assert.equal((await call(`/api/products/${id}`, { method: 'PUT', headers: { cookie: ck }, body: JSON.stringify({ low_at: 'x' }) })).status, 400);
  const ok = await call(`/api/products/${id}`, { method: 'PUT', headers: { cookie: ck }, body: JSON.stringify({ low_at: 1 }) });
  assert.equal((await ok.json()).low_at, 1);
});
