import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { migrate } from '../dbcore.mjs';
import { createApi } from '../app.mjs';
import { createBill } from '../billing.mjs';
import * as imp from '../import.mjs';
import * as taxes from '../taxes.mjs';
import '../public/importcheck.js';
import { oldShopDb, history } from './helpers/old-db.mjs';

const I = globalThis.TilloImport;
const cats = new Map([['kurti', 'Kurti'], ['saree', 'Saree'], ['blouse', 'Blouse']]);
const sheet = (...rows) => [I.HEADERS, ...rows];
// style, name, category, type, size, colour, price, price excl, gst, hsn, cost, qty, barcode, sku
const R = (o) => I.KEYS.map((k) => o[k] ?? '');
const shop = () => { const db = openDb(':memory:'); return { db, api: createApi(db) }; };
const run = (db, rows, chunk = 250) => {
  const check = I.checkAll(sheet(...rows), { categories: cats });
  const b = imp.startBatch(db, { file_name: 'stock.xlsx', rows_total: check.valid.length, chunks_total: Math.max(1, I.chunkRows(check.valid, chunk).length) }, null);
  const results = I.chunkRows(check.valid, chunk).map((c, i) => imp.importChunk(db, b.id, { chunk_no: i + 1, rows: c }, null));
  return { check, b, results };
};
const why = (check, n) => check.problems.filter((p) => p.row === n).map((p) => `${p.level}:${p.col}:${p.why}`);

test('the checker understands messy sheets: rupee signs, Indian commas, numbers kept as text, any case in Stock type', () => {
  assert.deepEqual([' ₹1,299 ', '1299.00', 'Rs. 1,29,900', '999', ''].map((t) => I.parseMoney(t).paise), [129900, 129900, 12990000, 99900, null]);
  assert.match(I.parseMoney('about 500').error, /not a number/);
  const c = I.checkAll(sheet(
    R({ name: ' Cotton  kurti ', category: 'KURTI', type: 'MANY', size: ' m ', colour: 'Blue', price: '₹1,299', qty: '12.0' }),
    R({ name: 'Silk saree', category: 'saree', type: 'one piece', price: '12000', qty: '9' }),
    R({ name: 'Blouse', category: 'Blouse', type: 'Piece', price: '500', barcode: '10000345.0' })), { categories: cats });
  assert.equal(c.problems.length, 0); assert.equal(c.valid.length, 3);
  assert.deepEqual([c.valid[0].name, c.valid[0].category, c.valid[0].kind, c.valid[0].size, c.valid[0].price_paise, c.valid[0].qty], ['Cotton kurti', 'Kurti', 'variant', 'm', 129900, 12]);
  assert.deepEqual([c.valid[1].kind, c.valid[1].qty], ['piece', 1], 'one piece is always 1, whatever is typed');
  assert.equal(c.valid[2].barcode, '10000345');
  assert.deepEqual(c.stats, { products: 3, variants: 3, pieces: 14, value_paise: 129900 * 12 + 1200000 + 50000 });
});

test('every problem says the row, the column and a plain reason', () => {
  const c = I.checkAll(sheet(
    R({ name: 'A', category: 'Kurti', price: '100', qty: '1' }),                                  // row 2: fine
    R({ name: '', category: 'Kurti', price: '100' }),                                             // 3
    R({ name: 'B', category: 'Kurtis', price: '100' }),                                           // 4
    R({ name: 'C', category: 'Kurti' }),                                                          // 5
    R({ name: 'D', category: 'Kurti', price: '100', price_excl: '90' }),                          // 6
    R({ name: 'E', category: 'Kurti', price: 'abc' }),                                            // 7
    R({ name: 'F', category: 'Kurti', price: '100', size: 'M, L' }),                              // 8
    R({ name: 'G', category: 'Kurti', price: '100', barcode: '1.0000345E7' }),                    // 9
    R({ name: 'H', category: 'Kurti', price: '100', barcode: 'AB 12' }),                          // 10
    R({ name: 'I', category: 'Kurti', price: '100', type: 'Sometimes' }),                         // 11
    R({ name: 'J', category: 'Kurti', price: '100', qty: '2.5' }),                                // 12
    R({ name: 'K', category: 'Kurti', price: '100', gst: '250' }),                                // 13
    R({ name: 'L', category: 'Kurti', price: '0' }),                                              // 14 warning only
    R({ name: 'M', category: 'Kurti', price: '2000000' }),                                        // 15 warning only
    R({ name: 'Example: Cotton kurti', category: 'Kurti', price: '999' }),                        // 16 example row
    R({ name: 'N', category: 'Kurti', price: '100', hsn: '12' }),                                 // 17
  ), { categories: cats });
  const got = (n) => why(c, n).join(' | ');
  assert.match(got(3), /error:Product name:Product name is missing/);
  assert.match(got(4), /error:Category:Category "Kurtis" is not in your list: did you mean Kurti\?/);
  assert.match(got(5), /error:Price with GST:Price is missing/);
  assert.match(got(6), /Fill in only one of the two price columns/);
  assert.match(got(7), /"abc" is not a number/);
  assert.match(got(8), /error:Size:Size "M, L" has a comma.*M, then L/);
  assert.match(got(9), /looks like Excel turned it into a short form/);
  assert.match(got(10), /Barcode must be 4 to 20 letters or digits/);
  assert.match(got(11), /not Many or One piece/);
  assert.match(got(12), /not a whole number/);
  assert.match(got(13), /from 0 to 100/);
  assert.match(got(14), /warn:Price with GST:Price is 0/); assert.match(got(15), /warn:.*very high/);
  assert.match(got(16), /example row/); assert.match(got(17), /HSN code is 4 to 8 digits/);
  assert.equal(c.valid.length, 3, 'only A, L and M can be imported (the last two with a warning)');
  assert.equal(c.skipped_examples, 1);
  assert.deepEqual(c.unknown_categories, { Kurtis: 1 });
});

test('duplicates inside the file are found: barcodes, SKUs, the same size twice; mixed style codes warn', () => {
  const c = I.checkAll(sheet(
    R({ style: 'K-1', name: 'Kurti', category: 'Kurti', size: 'M', price: '1', barcode: 'BCODE1', sku: 'S1' }),   // 2
    R({ style: 'K-1', name: 'Kurti', category: 'Kurti', size: 'm', price: '1' }),                              // 3 same size again
    R({ style: 'K-1', name: 'Kurti', category: 'Kurti', size: 'L', price: '1', barcode: 'BCODE1' }),              // 4 barcode twice
    R({ style: 'K-1', name: 'Kurti', category: 'Kurti', size: 'XL', price: '1', sku: 's1' }),                  // 5 SKU twice (any case)
    R({ style: 'K-1', name: 'Other name', category: 'Saree', size: 'S', price: '1' }),                         // 6 different product, same style code
  ), { categories: cats });
  assert.match(why(c, 3).join(), /listed twice.*row 2/); assert.match(why(c, 4).join(), /Barcode BCODE1 is used twice in this file \(also row 2\)/);
  assert.match(why(c, 5).join(), /SKU S1 is used twice/); assert.match(why(c, 6).join(), /warn:Product name.*"Kurti" in row 2/); assert.match(why(c, 6).join(), /warn:Category/);
  assert.deepEqual(c.valid.map((r) => r.n), [2, 6]);
  const none = I.checkAll([['Foo', 'Bar']], { categories: cats }); assert.ok(none.problems.some((p) => /Product name/.test(p.why)));
});

test('rows with the same style code, or the same name and category, become one product with several sizes; chunks never split a product', () => {
  const rows = [];
  for (let p = 0; p < 30; p++) for (const z of ['S', 'M', 'L']) rows.push(R({ name: `Kurti ${p}`, category: 'Kurti', size: z, price: '500', qty: '2' }));
  const c = I.checkAll(sheet(...rows), { categories: cats });
  assert.equal(c.stats.products, 30);
  const chunks = I.chunkRows(c.valid, 10);
  assert.ok(chunks.every((ch) => ch.length % 3 === 0), 'each chunk holds whole products');
  assert.equal(chunks.flat().length, 90);
});

test('importing: products, sizes, barcodes, SKUs, cost, stock; no stock-movement row per item; a record of the import', () => {
  const { db } = shop();
  const rows = [
    R({ style: 'KUR-100', name: 'Cotton kurti', category: 'Kurti', size: 'M', colour: 'Blue', price: '999', cost: '600', qty: '5' }),
    R({ style: 'KUR-100', name: 'Cotton kurti', category: 'Kurti', size: 'L', colour: 'Blue', price: '1199', cost: '600', qty: '3' }),
    R({ name: 'Silk saree', category: 'Saree', type: 'One piece', colour: 'Red', price: '12000', barcode: 'SILK0001' }),
    R({ name: 'Plain blouse', category: 'Blouse', size: 'Free', price_excl: '476.19', gst: '5', qty: '4' }),
  ];
  const { results, b } = run(db, rows);
  assert.equal(results.length, 1); assert.deepEqual([results[0].products, results[0].items, results[0].units, results[0].skipped_count], [3, 4, 5 + 3 + 1 + 4, 0]);
  const items = db.prepare('select i.*, p.name, p.style_code from items i join products p on p.id = i.product_id order by i.id').all();
  assert.deepEqual(items.map((i) => [i.size, i.colour, i.price_paise, i.qty, i.kind, i.last_cost_paise]), [['M', 'Blue', 99900, 5, 'variant', 60000], ['L', 'Blue', 119900, 3, 'variant', 60000], ['', 'Red', 1200000, 1, 'piece', 0], ['Free', '', 50000, 4, 'variant', 0]]);
  assert.deepEqual(items.map((i) => i.barcode), ['10000001', '10000002', 'SILK0001', '10000003'], 'generated numbers are consecutive; the shop\'s own barcode is kept and does not use up a number');
  assert.deepEqual(items.map((i) => i.sku), ['KUR-100-M-BLU', 'KUR-100-L-BLU', 'SAR-0001-RED', 'BLO-0001-FREE']);
  assert.equal(db.prepare('select count(*) as n from stock_moves').get().n, 0, 'no stock-movement row per imported item');
  const batch = imp.getBatch(db, b.id);
  assert.deepEqual([batch.products, batch.items, batch.opening_units, batch.rows_done, batch.chunks], [3, 4, 13, 4, [1]]);
  assert.ok(items.every((i) => i.import_batch_id === b.id));
  assert.equal(db.prepare("select value from settings where key = 'next_barcode'").get().value, '10000004');
  // search and stock list see them at once
  assert.equal(createApi(db).listItems({ q: 'cotton kurti blue' }).items.length, 2);
  db.exec("insert into items_fts(items_fts, rank) values ('integrity-check', 1)");
});

test('sending a chunk twice changes nothing; chunks may arrive in any order and numbers never collide', () => {
  const { db } = shop();
  const rows = []; for (let p = 0; p < 40; p++) rows.push(R({ name: `K ${p}`, category: 'Kurti', size: 'M', price: '100', qty: '1' }));
  const c = I.checkAll(sheet(...rows), { categories: cats }), chunks = I.chunkRows(c.valid, 10);
  const b = imp.startBatch(db, { file_name: 'a.xlsx', rows_total: 40, chunks_total: 4 }, null);
  const first = imp.importChunk(db, b.id, { chunk_no: 3, rows: chunks[2] }, null);
  assert.equal(first.repeat, undefined);
  const again = imp.importChunk(db, b.id, { chunk_no: 3, rows: chunks[2] }, null);
  assert.equal(again.repeat, true); assert.equal(db.prepare('select count(*) as n from items').get().n, 10);
  for (const n of [1, 4, 2]) imp.importChunk(db, b.id, { chunk_no: n, rows: chunks[n - 1] }, null);
  imp.importChunk(db, b.id, { chunk_no: 1, rows: chunks[0] }, null);
  assert.equal(db.prepare('select count(*) as n from items').get().n, 40);
  const bcs = db.prepare('select barcode from items').all().map((r) => r.barcode); assert.equal(new Set(bcs).size, 40);
  assert.deepEqual(imp.getBatch(db, b.id).chunks, [1, 2, 3, 4]); assert.equal(imp.getBatch(db, b.id).rows_done, 40);
});

test('an interrupted import resumes: the paused batch knows which chunks are done, and carrying on finishes with no repeats', () => {
  const { db } = shop();
  const rows = []; for (let p = 0; p < 30; p++) rows.push(R({ name: `K ${p}`, category: 'Kurti', size: 'M', price: '100', qty: '1' }));
  const c = I.checkAll(sheet(...rows), { categories: cats }), chunks = I.chunkRows(c.valid, 10);
  const b = imp.startBatch(db, { file_name: 'a.xlsx', rows_total: 30, chunks_total: 3, fingerprint: 'abc' }, null);
  imp.importChunk(db, b.id, { chunk_no: 1, rows: chunks[0] }, null);
  imp.finishBatch(db, b.id, 'paused');                                                        // the phone went to sleep
  const found = imp.listBatches(db).find((x) => x.status === 'paused' && x.fingerprint === 'abc');
  assert.deepEqual([found.rows_done, found.chunks_total, found.chunks], [10, 3, [1]]);
  assert.equal(imp.resumeBatch(db, b.id).status, 'running');
  for (const n of [1, 2, 3]) imp.importChunk(db, b.id, { chunk_no: n, rows: chunks[n - 1] }, null);   // the app sends everything again; the first is ignored
  assert.equal(db.prepare('select count(*) as n from items').get().n, 30);
  assert.equal(imp.finishBatch(db, b.id, 'done').status, 'done');
  assert.throws(() => imp.importChunk(db, b.id, { chunk_no: 9, rows: [] }, null), /finished/);
});

test('the server checks every row again, and says why a row was skipped; the good rows still go in', () => {
  const { db, api } = shop();
  api.createProduct({ name: 'Old', category: 'Kurti', variants: [{ size: 'M', price: 1, qty: 1, sku: 'TAKEN-1' }] });
  const used = db.prepare('select barcode from items').get().barcode;
  const b = imp.startBatch(db, { file_name: 'a.xlsx', rows_total: 6, chunks_total: 1 }, null);
  const mk = (o) => ({ n: 0, group: o.name, kind: 'variant', category: 'Kurti', size: '', colour: '', price_paise: 100, price_excl_paise: null, gst: null, hsn: '', cost_paise: null, qty: 1, barcode: '', sku: '', style: '', ...o });
  const r = imp.importChunk(db, b.id, { chunk_no: 1, rows: [
    mk({ n: 2, name: 'Good' }), mk({ n: 3, name: 'Bad category', category: 'Nope' }), mk({ n: 4, name: 'Used barcode', barcode: used }), mk({ n: 5, name: 'Used SKU', sku: 'taken-1' }),
    mk({ n: 6, name: 'Negative', price_paise: -5 }), mk({ n: 7, name: 'Comma', size: 'M,L' })] }, null);
  assert.equal(r.items, 1);
  assert.deepEqual(r.skipped.map((s) => [s.row, s.col]), [[3, 'Category'], [4, 'Barcode'], [5, 'SKU'], [6, 'Price with GST'], [7, 'Size']]);
  assert.match(r.skipped[1].why, /already used by another item/); assert.match(r.skipped[0].why, /not in your list/);
  assert.throws(() => imp.importChunk(db, b.id, { chunk_no: 2, rows: Array(501).fill(mk({ name: 'x' })) }, null), /at most 500/);
  assert.deepEqual(imp.existing(db, { barcodes: [used, 'zzz'], skus: ['TAKEN-1'], styles: ['NOPE'] }), { barcodes: [used], skus: ['TAKEN-1'], styles: [] });
});

test('a generated barcode never lands on a number a shop brought of its own', () => {
  const { db } = shop();
  const c = I.checkAll(sheet(R({ name: 'A', category: 'Kurti', price: '1', barcode: '10000001' }), R({ name: 'B', category: 'Kurti', price: '1' }), R({ name: 'C', category: 'Kurti', price: '1' })), { categories: cats });
  const b = imp.startBatch(db, { file_name: 'a.xlsx', rows_total: 3, chunks_total: 1 }, null);
  imp.importChunk(db, b.id, { chunk_no: 1, rows: c.valid }, null);
  assert.deepEqual(db.prepare('select barcode from items order by id').all().map((r) => r.barcode), ['10000001', '10000002', '10000003']);
});

test('GST: price steps decide when the sheet gives no GST %; a GST % in the sheet fixes it; a price before GST works out the price with GST', () => {
  const { db } = shop();
  taxes.setDefaultRule(db, taxes.saveRule(db, null, { name: 'Clothes', slabs: [{ up_to: 2500, rate: 5 }, { up_to: null, rate: 18 }] }).id);
  const { results } = run(db, [R({ name: 'Steps', category: 'Kurti', price: '2600' }), R({ name: 'Fixed', category: 'Kurti', price: '2600', gst: '12' }), R({ name: 'Excl small', category: 'Kurti', price_excl: '1000' }), R({ name: 'Excl big', category: 'Kurti', price_excl: '3000' })]);
  const q = db.prepare('select p.name, p.gst_mode, p.gst_rate, i.price_paise from items i join products p on p.id = i.product_id order by i.id').all();
  assert.deepEqual(q.map((r) => [r.gst_mode, r.price_paise]), [['rule', 260000], ['fixed', 260000], ['rule', 105000], ['rule', 354000]]);
  assert.equal(q[1].gst_rate, 12); assert.equal(results[0].skipped_count, 0);
});

test('undo removes the whole import, but refuses (and removes nothing) once something was sold, returned, bought or changed by hand', () => {
  const { db, api } = shop();
  const rows = []; for (let p = 0; p < 30; p++) rows.push(R({ name: `K ${p}`, category: 'Kurti', size: 'M', price: '100', qty: '5' }));
  const { b } = run(db, rows, 10); imp.finishBatch(db, b.id, 'done');
  const before = db.prepare('select count(*) as n from items').get().n;
  const id = db.prepare('select id from items limit 1').get().id;
  createBill(db, { client_key: 'k', lines: [{ item_id: id, qty: 1 }], payments: [{ method: 'cash', amount: 1 }], customer: { mobile: '9848012345' } });
  assert.throws(() => imp.undoStep(db, b.id), /cannot be undone: some of the items have been sold. Nothing was removed/);
  assert.equal(db.prepare('select count(*) as n from items').get().n, before); assert.equal(imp.getBatch(db, b.id).status, 'done');
  // a hand-made stock change also blocks it
  const { db: db2, api: api2 } = shop(); const r2 = run(db2, rows.slice(0, 5)); imp.finishBatch(db2, r2.b.id, 'done');
  api2.adjustStock(db2.prepare('select id from items limit 1').get().id, { delta: 1, reason: 'counted' });
  assert.throws(() => imp.undoStep(db2, r2.b.id), /changed by hand/);
  // untouched: gone, in steps, products too, and the shop's other products stay
  const { db: db3, api: api3 } = shop(); api3.createProduct({ name: 'Mine', variants: [{ price: 1, qty: 1 }] });
  const r3 = run(db3, rows); assert.throws(() => imp.undoStep(db3, r3.b.id), /Stop the import first/); imp.finishBatch(db3, r3.b.id, 'done');
  let step = imp.undoStep(db3, r3.b.id, 12); assert.equal(step.done, false); assert.equal(step.remaining, 18);
  step = imp.undoStep(db3, r3.b.id, 12); step = imp.undoStep(db3, r3.b.id, 12);
  assert.equal(step.done, true);
  assert.deepEqual(db3.prepare('select name from products').all().map((p) => p.name), ['Mine']); assert.equal(db3.prepare('select count(*) as n from items').get().n, 1);
  assert.equal(imp.getBatch(db3, r3.b.id).status, 'undone'); db3.exec("insert into items_fts(items_fts, rank) values ('integrity-check', 1)");
  assert.ok(api);
});

test('the budget: Free plan shows a daily allowance that imports use up; Paid has none', () => {
  const { db } = shop();
  const t = Date.UTC(2026, 11, 20, 6);
  assert.deepEqual([imp.limits(db, t).plan, imp.limits(db, t).left_today, imp.limits(db, t).writes_per_item], ['free', 90000, imp.WRITES_PER_ITEM]);
  run(db, Array.from({ length: 20 }, (_, i) => R({ name: `K ${i}`, category: 'Kurti', price: '1' })));
  assert.equal(imp.limits(db, Date.now()).used_today, 20 * imp.WRITES_PER_ITEM);
  assert.equal(imp.limits(db, Date.now() + 86400000 * 2).used_today, 0, 'a new day starts again');
  db.prepare("update settings set value = 'paid' where key = 'cf_plan' ").run(); db.prepare("insert or ignore into settings values ('cf_plan', 'paid')").run();
  assert.equal(imp.limits(db, t).left_today, null);
});

test('an old-shape database upgrades with the import tables and nothing about the past changes', () => {
  const db = oldShopDb(); const before = history(db); migrate(db);
  assert.deepEqual(history(db), before);
  assert.equal(db.prepare('select count(*) as n from import_batches').get().n, 0);
  const r = run(db, [R({ name: 'New', category: 'Kurti', price: '10' })]);
  assert.equal(r.results[0].items, 1); assert.equal(db.prepare('select barcode from items order by id desc limit 1').get().barcode, '10000006');
});

test('the barcode list for an import or for any stock filter: the same columns, paged, with the shop\'s own barcodes as they are', () => {
  const { db } = shop();
  const { b } = run(db, [R({ style: 'K-1', name: 'Cotton kurti', category: 'Kurti', size: 'M', colour: 'Blue', price: '999', barcode: 'OWN00001' }), R({ style: 'K-1', name: 'Cotton kurti', category: 'Kurti', size: 'L', colour: 'Blue', price: '1199' }), R({ name: 'Silk saree', category: 'Saree', price: '9000' })]);
  const all = imp.exportPage(db, { batch: b.id });
  assert.deepEqual(all.rows.map((r) => [r.style_code, r.name, r.size, r.barcode, r.price_paise]), [['K-1', 'Cotton kurti', 'M', 'OWN00001', 99900], ['K-1', 'Cotton kurti', 'L', '10000001', 119900], ['SAR-0001', 'Silk saree', '', '10000002', 900000]]);
  assert.deepEqual(imp.exportPage(db, { limit: 2 }).next, all.rows[1].id);
  assert.deepEqual(imp.exportPage(db, { q: 'kurti blue' }).rows.length, 2); assert.deepEqual(imp.exportPage(db, { q: 'saree' }).rows.length, 1);
  assert.deepEqual(imp.exportPage(db, { barcode_from: '10000001', barcode_to: '10000009' }).rows.length, 2);
  assert.equal(imp.exportPage(db, { unprinted: '1' }).rows.length, 3);
  db.prepare("update items set labels_printed_at = datetime('now') where size = 'M'").run();
  assert.equal(imp.exportPage(db, { unprinted: '1' }).rows.length, 2);
});

import * as upd from '../update.mjs';
test('updating by Excel: matched by barcode, then SKU; the preview says what changes; nothing is created; sending twice changes nothing more; stock changes are movements', () => {
  const { db } = shop();
  run(db, [R({ name: 'Cotton kurti', category: 'Kurti', size: 'M', price: '999', qty: '12', sku: 'KUR-M' }), R({ name: 'Cotton kurti', category: 'Kurti', size: 'L', price: '1199', qty: '3', barcode: 'OWN00002' }), R({ name: 'Saree', category: 'Saree', type: 'One piece', price: '5000' })]);
  const items = db.prepare('select id, barcode, sku from items order by id').all();
  const rows = [{ n: 2, barcode: items[0].barcode, price_paise: 104900, qty: 15 },                 // price and stock both change
    { n: 3, sku: items[1].sku.toLowerCase(), price_paise: 119900, qty: null },                    // SKU match (any case), nothing different
    { n: 4, barcode: 'OWN00002', price_paise: null, qty: 0 },                                      // stock only
    { n: 5, barcode: 'NOPE0001', price_paise: 1, qty: 1 },                                         // matches nothing
    { n: 6, barcode: items[2].barcode, qty: 2 },                                                   // a one-piece item cannot hold 2
    { n: 7, barcode: items[0].barcode, price_paise: 0 },                                           // price zero
    { n: 8, price_paise: 5 }];                                                                     // no way to match
  const p = upd.previewRows(db, rows);
  assert.deepEqual(p.map((r) => r.status), ['change', 'same', 'change', 'unmatched', 'error', 'error', 'unmatched']);
  assert.deepEqual(p[0].changes, [{ field: 'price', from: 99900, to: 104900 }, { field: 'stock', from: 12, to: 15 }]);
  assert.match(p[3].why, /never added here/); assert.match(p[4].why, /only be 0 or 1/); assert.match(p[6].why, /no barcode or SKU/);
  assert.equal(db.prepare('select price_paise from items where id = ?').get(items[0].id).price_paise, 99900, 'a preview changes nothing');
  const a = upd.applyRows(db, rows);
  assert.deepEqual([a.prices, a.stock, a.unmatched, a.errors], [1, 2, 2, 2]);
  assert.deepEqual(db.prepare('select price_paise, qty from items where id in (?, ?) order by id').all(items[0].id, items[1].id).map((r) => [r.price_paise, r.qty]), [[104900, 15], [119900, 0]]);
  assert.deepEqual(db.prepare('select delta, reason from stock_moves order by id').all().map((m) => [m.delta, m.reason]), [[3, 'Excel update'], [-3, 'Excel update']]);
  const again = upd.applyRows(db, rows); assert.deepEqual([again.prices, again.stock], [0, 0]); assert.equal(db.prepare('select count(*) as n from stock_moves').get().n, 2);
  assert.equal(db.prepare('select count(*) as n from items').get().n, 3, 'no items were created');
  assert.throws(() => upd.previewRows(db, Array(501).fill({})), /at most 500/);
});
