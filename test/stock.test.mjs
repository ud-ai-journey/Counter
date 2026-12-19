import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { migrate, dumpAll, dumpPart, dumpTableNames } from '../dbcore.mjs';
import { createApi, LABEL_MAX } from '../app.mjs';
import * as stock from '../stock.mjs';
import * as catalog from '../catalog.mjs';
import { oldShopDb } from './helpers/old-db.mjs';

const shop = () => { const db = openDb(':memory:'); return { db, api: createApi(db) }; };
// a small boutique: 3 kurtis in 2 colours and 3 sizes, a saree, a hairband
function stocked() {
  const s = shop();
  const k = s.api.createProduct({ name: 'Cotton kurti', category: 'Kurti', variants: ['S', 'M', 'L'].flatMap((z, n) => ['Blue', 'Red'].map((c) => ({ size: z, colour: c, price: 900 + n * 100, qty: n === 0 && c === 'Red' ? 0 : 5 }))) });
  const a = s.api.createProduct({ name: 'Anarkali kurti', category: 'Kurti', variants: [{ size: 'M', colour: 'Green', price: 1500, qty: 2 }, { size: 'L', colour: 'Green', price: 1500, qty: 0 }] });
  const sa = s.api.createProduct({ name: 'Kanjivaram silk saree', category: 'Saree', kind: 'piece', variants: [{ colour: 'Maroon', price: 12000 }] });
  const h = s.api.createProduct({ name: 'Hairband', variants: [{ price: 50, qty: 20 }] });
  return { ...s, k, a, sa, h };
}
const names = (r) => r.products.map((p) => p.name);

test('a list is a page at a time and never silently stops: 350 items come out in pages of 40, then there is no next page', () => {
  const { db, api } = shop();
  for (let p = 0; p < 35; p++) api.createProduct({ name: `Kurti ${String(p).padStart(2, '0')}`, category: 'Kurti', variants: Array.from({ length: 10 }, (_, i) => ({ size: `S${i}`, price: 100, qty: 1 })) });
  assert.equal(db.prepare('select count(*) as n from items').get().n, 350);
  let seen = 0, offset = 0, pages = 0;
  for (;;) {
    const r = api.listItems({ offset });
    assert.ok(r.items.length <= stock.PAGE); seen += r.items.length; pages++;
    if (r.next === null) break;
    offset = r.next;
  }
  assert.equal(seen, 350); assert.equal(pages, 9);
  assert.equal(api.listItems({ limit: 5000 }).items.length, stock.MAX_PAGE, 'a caller cannot ask for everything at once');
  // products: 35 of them, 40 per page
  assert.equal(stock.listStock(db).products.length, 35); assert.equal(stock.listStock(db).next, null);
  assert.equal(stock.listStock(db, { limit: 10 }).next, 10);
});

test('search is forgiving: several words, any order, middle of a word, a barcode, a SKU, a size, capital letters', () => {
  const { db, k, a } = stocked();
  const find = (q) => stock.listItems(db, { q }).items.map((i) => `${i.name}|${i.size}|${i.colour}`);
  assert.deepEqual(find('blue kurti M'), ['Cotton kurti|M|Blue']);
  assert.deepEqual(find('M blue'), ['Cotton kurti|M|Blue']);
  assert.deepEqual(find('KURTI blue').length, 3);
  assert.equal(find('anarkali').length, 2);
  assert.equal(find('arkal').length, 2, 'the middle of a word');
  assert.deepEqual(find('green l'), ['Anarkali kurti|L|Green']);
  assert.equal(find(k[0].barcode).length, 1, 'a whole barcode');
  assert.equal(find(k[0].barcode.slice(-4)).length >= 1, true, 'the end of a barcode');
  assert.deepEqual(find(k[0].sku.toLowerCase()), [`Cotton kurti|S|Blue`]);
  assert.equal(find('xl').length, 0); assert.equal(find('purple').length, 0); assert.equal(find('blue zzzz').length, 0);
  assert.equal(find('  ').length, 10, 'an empty search is everything (paged)');
  // nothing in what a person types can break the query
  for (const q of ['"', '" OR 1=1 --', "'; drop table items; --", 'blue*', 'a b c d e f g h i j k l m n o p', '(((', 'NEAR(', '\\']) assert.doesNotThrow(() => stock.listItems(db, { q }), q);
  assert.equal(db.prepare('select count(*) as n from items').get().n, 10);
  assert.equal(a.length, 2);
});

test('search stays right after a name, category, SKU or style code changes, and the search index never drifts from the items', () => {
  const { db, api, k } = stocked();
  const hits = (q) => stock.listItems(db, { q }).items.length;
  api.updateProduct(k[0].product_id, { name: 'Chikankari tunic' });
  assert.equal(hits('chikankari'), 6); assert.equal(hits('cotton'), 0);
  catalog.updateCategory(db, k[0].category_id, { name: 'Tunics' });
  assert.equal(hits('tunics'), 8, 'every product in the renamed category: 6 + the anarkali two');
  api.setSku(k[0].id, { sku: 'special-1' });
  assert.equal(hits('special-1'), 1);
  assert.equal(hits(k[0].sku.toLowerCase()), 0, 'the old SKU no longer finds it');
  api.addItems(k[0].product_id, { variants: [{ size: 'XL', colour: 'Blue', price: 1, qty: 1 }] });
  assert.equal(hits('chikankari'), 7);
  // a sale changes quantity only: the search words are untouched, and the index agrees with the table
  db.prepare('update items set qty = qty - 1 where id = ?').run(k[1].id);
  db.exec("insert into items_fts(items_fts, rank) values ('integrity-check', 1)"); // throws if the index and the table disagree
});

test('an old database gets working search the moment it is upgraded', () => {
  const db = oldShopDb(); migrate(db);
  assert.deepEqual(stock.listItems(db, { q: 'blue kurti' }).items.map((i) => i.id), [1, 2]);
  assert.deepEqual(stock.listItems(db, { q: 'saree' }).items.map((i) => i.id), [3]);
  assert.deepEqual(stock.listItems(db, { q: '10000004' }).items.map((i) => i.id), [4]);
  db.exec("insert into items_fts(items_fts, rank) values ('integrity-check', 1)");
  migrate(db); migrate(db); // upgrading again must not double the index
  assert.equal(stock.listItems(db, { q: 'blue kurti' }).items.length, 2);
  db.exec("insert into items_fts(items_fts, rank) values ('integrity-check', 1)");
});

test('the stock list: one card per product with price range, total stock and number of sizes; header totals; sizes open on demand', () => {
  const { db, k } = stocked();
  const r = stock.listStock(db);
  assert.deepEqual(names(r), ['Anarkali kurti', 'Cotton kurti', 'Hairband', 'Kanjivaram silk saree']);
  const cotton = r.products.find((p) => p.name === 'Cotton kurti');
  assert.deepEqual([cotton.sizes, cotton.qty, cotton.price_lo_paise, cotton.price_hi_paise, cotton.sold_out_sizes, cotton.sold_out], [6, 25, 90000, 110000, 1, false]);
  assert.deepEqual(r.totals, { products: 4, pieces: 25 + 2 + 1 + 20, sold_out: 0 });
  const anar = r.products[0]; assert.deepEqual([anar.qty, anar.sold_out_sizes], [2, 1]);
  const detail = stock.productItems(db, k[0].product_id, 'blue');
  assert.equal(detail.items.length, 6); assert.equal(detail.items.filter((i) => i.match).length, 3); assert.ok(detail.items[0].match, 'matching sizes come first');
  assert.throws(() => stock.productItems(db, 9999), /not found/);
});

test('filters: category, in stock / running low / sold out, and the four orders', () => {
  const { db, api, k } = stocked();
  const sold = api.createProduct({ name: 'Gone kurti', category: 'Kurti', variants: [{ size: 'M', price: 1, qty: 3 }] })[0];
  db.prepare('update items set qty = 0 where id = ?').run(sold.id);
  assert.deepEqual(names(stock.listStock(db, { category: String(k[0].category_id) })), ['Anarkali kurti', 'Cotton kurti', 'Gone kurti']);
  assert.deepEqual(names(stock.listStock(db, { category: 'none' })), ['Hairband']);
  assert.deepEqual(names(stock.listStock(db, { status: 'out' })), ['Gone kurti']);
  assert.deepEqual(stock.listStock(db).totals.sold_out, 1);
  assert.ok(!names(stock.listStock(db, { status: 'in' })).includes('Gone kurti'));
  // low: a size with 1 to 3 left (a one-of-a-kind saree is never "low")
  db.prepare('update items set qty = 2 where id = ?').run(k[1].id);
  assert.deepEqual(names(stock.listStock(db, { status: 'low' })), ['Anarkali kurti', 'Cotton kurti'], 'the anarkali M has 2 left too');
  db.prepare('update items set qty = 9 where id = ?').run(db.prepare("select id from items where size = 'M' and colour = 'Green'").get().id);
  assert.deepEqual(names(stock.listStock(db, { status: 'low' })), ['Cotton kurti']);
  assert.deepEqual(names(stock.listStock(db, { sort: 'newest' })).slice(0, 2), ['Gone kurti', 'Hairband']);
  assert.equal(names(stock.listStock(db, { sort: 'cheapest' }))[0], 'Gone kurti');
  assert.equal(names(stock.listStock(db, { sort: 'lowest' }))[0], 'Gone kurti');
  assert.deepEqual(names(stock.listStock(db, { q: 'kurti', status: 'in', category: String(k[0].category_id) })), ['Anarkali kurti', 'Cotton kurti']);
  // item-level status
  assert.ok(stock.listItems(db, { status: 'out' }).items.every((i) => i.qty <= 0));
  assert.ok(stock.listItems(db, { status: 'low' }).items.every((i) => i.kind === 'variant' && i.qty >= 1 && i.qty <= 3));
});

test('"select all in this filter" for labels stops at a sensible cap and says so', () => {
  const { db, api } = shop();
  for (let p = 0; p < 4; p++) api.createProduct({ name: `Kurti ${p}`, variants: Array.from({ length: 100 }, (_, i) => ({ size: `S${i}`, price: 1, qty: 2 })) });
  const r = stock.pickForLabels(db, { q: 'kurti' });
  assert.equal(r.items.length, stock.LABEL_PICK_CAP); assert.equal(r.capped, true);
  assert.equal(stock.pickForLabels(db, { q: 'kurti s1' }).capped, false);
  // and one print job never asks the page to draw more than LABEL_MAX labels
  const ids = db.prepare('select id from items limit 300').all().map((i) => `${i.id}:200`).join(',');
  assert.equal(api.labels(ids).length, LABEL_MAX);
});

test('the backup comes in slices that add up to exactly the whole backup, with no passwords, sign-in tokens or search index', () => {
  const { db, api } = stocked();
  api.setSku(1, { sku: 'ZZ-1' });
  db.prepare("insert into users (username, name, role, pw_hash, created_at) values ('o', 'Owner', 'admin', 'secret-hash', 1)").run();
  db.prepare("insert into sessions (token_hash, user_id, created_at, last_seen, expires_at) values ('t', 1, 1, 1, 2)").run();
  const whole = dumpAll(db);
  assert.deepEqual(Object.keys(whole), dumpTableNames(db));
  assert.ok(!('sessions' in whole) && !('recovery_codes' in whole) && !Object.keys(whole).some((t) => t.startsWith('items_fts')));
  assert.ok(!JSON.stringify(whole).includes('secret-hash')); assert.ok(whole.items.every((i) => !('search' in i)));
  for (const t of dumpTableNames(db)) {
    const rows = []; let after = 0;
    for (;;) { const p = dumpPart(db, t, after, 3); rows.push(...p.rows); if (p.next === null) break; after = p.next; }
    assert.deepEqual(rows, whole[t], `${t}: slices of 3 rows add up to the whole table`);
  }
});
