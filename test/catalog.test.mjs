import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { migrate } from '../dbcore.mjs';
import { createApi } from '../app.mjs';
import * as catalog from '../catalog.mjs';
import '../public/listparse.js';
import { oldShopDb, history } from './helpers/old-db.mjs';

const fresh = () => { const db = openDb(':memory:'); return { db, api: createApi(db) }; };

test('typing sizes with commas: spaces, repeats, empty items and very long lists are handled the same on the phone and the server', () => {
  const cases = ['S, M, L', ' s ,M,, ,m ,L ', 'S;M\nL', '', ',,,', 'Free', 'XL , xl', '  Extra   large , 42  ', 'A'.repeat(50),
    Array.from({ length: 60 }, (_, i) => 'S' + i).join(',')];
  for (const c of cases) assert.deepEqual(globalThis.TilloList.parseList(c), catalog.parseList(c), `phone and server differ on ${JSON.stringify(c).slice(0, 40)}`);
  assert.deepEqual(catalog.parseList('S, M, L'), ['S', 'M', 'L']);
  assert.deepEqual(catalog.parseList(' s ,M,, ,m ,L '), ['s', 'M', 'L']);                     // repeats ignore capitals; the first spelling stays
  assert.deepEqual(catalog.parseList('  Extra   large , 42  '), ['Extra large', '42']);
  assert.deepEqual(catalog.parseList(',,,'), []);
  assert.equal(catalog.parseList(Array.from({ length: 60 }, (_, i) => 'S' + i).join(',')).length, catalog.MAX_LIST);   // capped
  assert.equal(catalog.parseList('A'.repeat(50))[0].length, 30);
  for (const [style, size, colour] of [['KUR-0012', 'M', 'Blue'], ['KUR-0012', 'Free size', ''], ['', 'XL', 'Dark green'], ['SAR-0001', '', 'Red'], ['X', '36/38', 'Off-white']])
    assert.equal(globalThis.TilloList.skuBase(style, size, colour), catalog.skuBase(style, size, colour));
  assert.equal(catalog.skuBase('KUR-0012', 'M', 'Blue'), 'KUR-0012-M-BLU');
});

test('one row per size: each gets its own barcode, its own price, its own quantity and its own SKU', () => {
  const { api } = fresh();
  const made = api.createProduct({ name: 'Cotton kurti', category: 'Kurti', hsn: '6104', variants: [
    { size: 'M', colour: 'Blue', price: 999, qty: 3 }, { size: 'L', colour: 'Blue', price: 1199, qty: 5 }, { size: 'XL', colour: 'Blue', price: 1299, qty: 2 }] });
  assert.equal(made.length, 3);
  assert.equal(new Set(made.map((m) => m.barcode)).size, 3);
  assert.deepEqual(made.map((m) => m.price_paise), [99900, 119900, 129900]);
  assert.deepEqual(made.map((m) => m.qty), [3, 5, 2]);
  assert.deepEqual(made.map((m) => m.sku), ['KUR-0001-M-BLU', 'KUR-0001-L-BLU', 'KUR-0001-XL-BLU']);
  assert.equal(made[0].style_code, 'KUR-0001');
  // the second kurti product gets the next number
  assert.equal(api.createProduct({ name: 'Anarkali kurti', category: 'Kurti', variants: [{ price: 1, qty: 1 }] })[0].style_code, 'KUR-0002');
});

test('the old payload (one row, free-text category, no codes) still works, and gets a category, a style code and a SKU', () => {
  const { api, db } = fresh();
  const [m] = api.createProduct({ name: 'Hairband', category: 'Hair things', variants: [{ price: 50, qty: 4 }] });
  assert.equal(m.category, 'Hair things');
  assert.ok(m.category_id);
  assert.ok(db.prepare("select 1 from categories where name = 'Hair things'").get(), 'a new category named in an old-style call joins the list');
  assert.match(m.style_code, /^HAI-\d{4}$/);
  assert.equal(m.sku, m.style_code);                                                          // no size, no colour: the SKU is the style code
});

test('a row holding "M, L, Free" is refused with a plain message, not saved as one size called "M, L, Free"', () => {
  const { api, db } = fresh();
  assert.throws(() => api.createProduct({ name: 'Kurti', variants: [{ size: 'M, L, Free', price: 500, qty: 1 }] }), /one size .* in each row/i);
  assert.throws(() => api.createProduct({ name: 'Kurti', variants: [{ size: 'M', colour: 'Red, Blue', price: 500, qty: 1 }] }), /one size/i);
  assert.equal(db.prepare('select count(*) as n from items').get().n, 0);
  assert.equal(db.prepare('select count(*) as n from products').get().n, 0, 'nothing half-saved');
});

test('every row needs a price; the same size and colour twice is refused; SKUs and style codes are unique', () => {
  const { api } = fresh();
  assert.throws(() => api.createProduct({ name: 'Kurti', variants: [{ size: 'M', qty: 1 }] }), /price for M/i);
  assert.throws(() => api.createProduct({ name: 'Kurti', variants: [{ size: 'M', price: 1 }, { size: 'm', price: 2 }] }), /listed twice/);
  const [a] = api.createProduct({ name: 'A', category: 'Kurti', style_code: 'my-1', variants: [{ size: 'M', price: 10, qty: 1 }] });
  assert.equal(a.style_code, 'MY-1');
  assert.throws(() => api.createProduct({ name: 'B', style_code: 'MY-1', variants: [{ price: 1 }] }), /already used/);
  assert.throws(() => api.createProduct({ name: 'B', variants: [{ size: 'M', price: 1, sku: a.sku }] }), /already used/);
  // two colours that start with the same letters still get different SKUs
  const two = api.createProduct({ name: 'C', style_code: 'C-1', variants: [{ size: 'M', colour: 'Dark green', price: 1 }, { size: 'M', colour: 'Dark grey', price: 1 }] });
  assert.equal(new Set(two.map((x) => x.sku)).size, 2);
  assert.deepEqual(two.map((x) => x.sku), ['C-1-M-DAR', 'C-1-M-DAR-2']);
});

test('a piece (a designer saree) is one barcode with quantity 1, and "I will add the quantity later" leaves quantity 0', () => {
  const { api } = fresh();
  const [s] = api.createProduct({ name: 'Kanjivaram', category: 'Saree', kind: 'piece', variants: [{ colour: 'Red', price: 12000, qty: 9 }] });
  assert.equal(s.qty, 1); assert.equal(s.kind, 'piece');
  const [k] = api.createProduct({ name: 'Kurti', no_stock: true, variants: [{ size: 'M', price: 500, qty: 9 }] });
  assert.equal(k.qty, 0);
});

test('adding a size to a product that exists: new barcode and SKU, the same style code, and no repeats', () => {
  const { api } = fresh();
  const [m] = api.createProduct({ name: 'Cotton kurti', category: 'Kurti', variants: [{ size: 'M', colour: 'Blue', price: 999, qty: 3 }] });
  const [xl] = api.addItems(m.product_id, { variants: [{ size: 'XL', colour: 'Blue', price: 1299, qty: 2 }] });
  assert.equal(xl.product_id, m.product_id); assert.equal(xl.style_code, m.style_code); assert.equal(xl.sku, `${m.style_code}-XL-BLU`);
  assert.notEqual(xl.barcode, m.barcode); assert.equal(xl.kind, 'variant');
  assert.throws(() => api.addItems(m.product_id, { variants: [{ size: 'XL', colour: 'blue', price: 1 }] }), /listed twice/);
  assert.throws(() => api.addItems(9999, { variants: [{ price: 1 }] }), /not found/);
});

test('categories: rename follows the products, hide keeps them, order can change, duplicates are refused', () => {
  const { api, db } = fresh();
  assert.ok(catalog.listCategories(db).length >= 13, 'the starting list is there');
  assert.ok(['Saree', 'Kurti', 'Blouse', 'Lehenga', 'Salwar / Churidar', 'Dupatta', 'Dress', 'Western wear', 'Kids wear', "Men's wear", 'Fabric / Material', 'Accessories', 'Bottom wear'].every((n) => db.prepare('select 1 from categories where name = ?').get(n)));
  const [m] = api.createProduct({ name: 'Cotton kurti', category: 'Kurti', variants: [{ price: 1, qty: 1 }] });
  catalog.updateCategory(db, m.category_id, { name: 'Kurtis & tops' });
  assert.equal(db.prepare('select category from products where id = ?').get(m.product_id).category, 'Kurtis & tops');
  catalog.updateCategory(db, m.category_id, { active: false });
  assert.equal(catalog.listCategories(db).find((c) => c.id === m.category_id).active, 0);
  assert.equal(db.prepare('select category_id from products where id = ?').get(m.product_id).category_id, m.category_id, 'hiding does not move products');
  assert.throws(() => catalog.createCategory(db, { name: 'saree' }), /already exists/);
  assert.throws(() => catalog.updateCategory(db, m.category_id, { name: 'SAREE' }), /already exists/);
  const ids = catalog.listCategories(db).map((c) => c.id).reverse();
  assert.deepEqual(catalog.reorderCategories(db, ids).map((c) => c.id), ids);
  assert.throws(() => catalog.createCategory(db, { name: '  ' }), /required/);
  assert.throws(() => catalog.createCategory(db, { name: 'X', hsn: 'abc' }), /HSN/);
});

test('an old-shape database upgrades: categories made from what was typed, every product and item coded, and not one bill, order, report or price changes', () => {
  const db = oldShopDb();
  const before = history(db);
  assert.ok(!db.prepare("select name from pragma_table_info('items')").all().some((c) => c.name === 'sku'), 'the fixture really is the old shape');
  migrate(db);
  assert.deepEqual(history(db), before, 'bills, orders, payments, stock, prices and reports are exactly the same');
  // categories: what the shop had typed, then the starting list, with no repeats
  const names = catalog.listCategories(db).map((c) => c.name);
  assert.equal(names[0], 'Kurti'); assert.ok(names.includes('Blouse')); assert.ok(names.includes('Saree'));
  assert.equal(names.filter((n) => n.toLowerCase() === 'kurti').length, 1, '"Kurti" and "kurti " are one category');
  const prods = db.prepare('select id, category, category_id, style_code from products order by id').all();
  assert.equal(prods[0].category_id, prods[1].category_id);                                    // both spellings point at the one category
  assert.equal(prods[1].category, 'kurti ', 'the product keeps the text it had, so reports do not move');
  assert.equal(prods[2].category_id, null, 'no category stays no category');
  assert.deepEqual(prods.map((p) => p.style_code), ['KUR-0001', 'KUR-0002', 'ITM-0001', 'BLO-0001']);
  assert.deepEqual(db.prepare('select sku from items order by id').all().map((r) => r.sku), ['KUR-0001-M-BLU', 'KUR-0001-L-BLU', 'KUR-0002-RED', 'ITM-0001', 'BLO-0001-FREE-GRE']);
  // doing it again changes nothing
  migrate(db); migrate(db);
  assert.deepEqual(history(db), before);
  assert.deepEqual(db.prepare('select sku from items order by id').all().map((r) => r.sku).length, 5);
  assert.equal(db.prepare('select count(*) as n from categories').get().n, names.length);
  // and the upgraded shop can carry on: a new product gets the next number and a barcode that does not clash
  const api = createApi(db);
  const [n] = api.createProduct({ name: 'Another kurti', category: 'Kurti', variants: [{ size: 'S', price: 700, qty: 1 }] });
  assert.equal(n.style_code, 'KUR-0003'); assert.equal(n.barcode, '10000006');
});

test('every item and style code is unique after the upgrade, even if two old items would get the same SKU', () => {
  const db = oldShopDb();
  db.prepare("insert into items (product_id, kind, size, colour, price_paise, qty, barcode) values (1, 'variant', 'M', 'Blue', 99, 1, '10000099')").run(); // the same size and colour twice: allowed in old databases
  migrate(db);
  const skus = db.prepare('select sku from items').all().map((r) => r.sku);
  assert.equal(new Set(skus).size, skus.length);
  assert.ok(skus.includes('KUR-0001-M-BLU-2'));
});
