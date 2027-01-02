import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as b from '../billing.mjs';
import { removeItem, removeProduct } from '../remove.mjs';
import { listStock } from '../stock.mjs';
import { daySales } from '../reports.mjs';
import { skip, boot, openApp } from './helpers/browser.mjs';

const count = (db, t) => db.prepare(`select count(*) as n from ${t}`).get().n;

test('a wrong entry that was never used is removed completely, and its product with the last size', () => {
  const db = openDb(':memory:'), api = createApi(db);
  const [m, l] = api.createProduct({ name: 'Wrong kurti', variants: [{ size: 'M', price: 500, qty: 3 }, { size: 'L', price: 500, qty: 2 }] });
  assert.deepEqual(removeItem(db, m.id), { name: 'Wrong kurti M', barcode: m.barcode, deleted: 1, hidden: 0 });
  assert.equal(count(db, 'items'), 1); assert.equal(count(db, 'products'), 1); assert.equal(count(db, 'stock_moves'), 1);
  assert.throws(() => removeItem(db, m.id), /already gone/);
  removeProduct(db, l.product_id);
  assert.equal(count(db, 'items') + count(db, 'products') + count(db, 'stock_moves'), 0);
  assert.throws(() => removeProduct(db, l.product_id), /already gone/);
});

test('an item on a bill is only taken out of stock: the bill and report stay, scanning and selling it stop, the size can be added again', () => {
  const db = openDb(':memory:'), api = createApi(db);
  const [m, l] = api.createProduct({ name: 'Sold kurti', variants: [{ size: 'M', price: 500, qty: 3 }, { size: 'L', price: 600, qty: 2 }] });
  const at = new Date('2026-12-16T10:00:00+05:30');
  const bill = b.createBill(db, { client_key: 'a', lines: [{ item_id: m.id, qty: 1 }], payments: [{ method: 'cash', amount: 500 }] }, at);
  const out = removeProduct(db, m.product_id);
  assert.deepEqual([out.deleted, out.hidden], [1, 1]);
  assert.deepEqual(listStock(db).products, []); assert.deepEqual(listStock(db).totals, { products: 0, pieces: 0, sold_out: 0 });
  assert.throws(() => api.lookup(m.barcode));
  assert.throws(() => b.createBill(db, { client_key: 'b', lines: [{ item_id: m.id, qty: 1 }], payments: [{ method: 'cash', amount: 500 }] }, at), /no longer exists/);
  assert.equal(b.getBill(db, bill.id).lines[0].name, 'Sold kurti');
  const rows = daySales(db, { from: '2026-12-16', to: '2026-12-16' }).sheets[0].rows;
  assert.ok(rows.some((r) => r.includes(m.barcode)), 'the sale still shows its barcode');
  assert.equal(api.addItems(m.product_id, { kind: 'variant', variants: [{ size: 'M', price: 550, qty: 1 }] }).length, 1);
  assert.equal(listStock(db).products.length, 1);
});

test('on the Stock screen the owner deletes a size and then the product; a biller cannot', { skip }, async () => {
  const s = await boot();
  const [m, l] = createApi(s.db).createProduct({ name: 'Typo kurti', variants: [{ size: 'M', price: 500, qty: 3 }, { size: 'L', price: 500, qty: 2 }] });
  const res = await fetch(`${s.base}/api/products/${m.product_id}/delete`, { method: 'POST', headers: { cookie: s.billerCookie, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 403);
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`window.confirm = () => true; window.alert = () => {}; show('stock')`);
  const card = `document.querySelector('[data-prod="${m.product_id}"]')`;
  await page.waitFor(card, 'the product');
  await page.eval(`${card}.querySelector('[data-open]').click()`);
  await page.waitFor(`document.querySelector('[data-delitem="${l.id}"]')`, 'the sizes');
  await page.eval(`document.querySelector('[data-delitem="${l.id}"]').click()`);
  await page.waitFor(`/1 size(?!s)/.test(${card}?.textContent ?? '')`, 'one size left');
  await page.eval(`${card}.querySelector('[data-open]').click()`);
  await page.waitFor(`document.querySelector('[data-delprod="${m.product_id}"]')`, 'the delete product button');
  await page.eval(`document.querySelector('[data-delprod="${m.product_id}"]').click()`);
  await page.waitFor(`!${card}`, 'the product to go');
  assert.equal(s.db.prepare('select count(*) as n from items where product_id = ?').get(m.product_id).n, 0);
  assert.deepEqual(page.logs.filter((x) => !/403/.test(x)), []);
  await page.close();
});
