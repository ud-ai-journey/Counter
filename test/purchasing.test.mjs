import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as p from '../purchasing.mjs';
import * as b from '../billing.mjs';

const setup = () => {
  const db = openDb(':memory:');
  const api = createApi(db);
  const [kurti] = api.createProduct({ name: 'Cotton kurti', gst_rate: 5, variants: [{ size: 'M', price: 899, qty: 2 }] });
  const [saree] = api.createProduct({ name: 'Silk saree', kind: 'piece', gst_rate: 5, no_stock: true, variants: [{ price: 12000 }] });
  const sup = p.createSupplier(db, { name: 'Surat Textiles', phone: '98765 43210', gstin: '24abcde1234f1z5' });
  return { db, api, kurti, saree, sup };
};
let n = 0;
const bill = (sup, extra) => ({ client_key: `k${++n}`, supplier_id: sup.id, bill_no: `B${n}`, ...extra });

test('receiving a bill raises stock, records cost and GST, and creates a payable', () => {
  const { db, kurti, sup } = setup();
  const pu = p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 10, cost: 500 }] }));
  assert.equal(pu.taxable_paise, 500000);
  assert.equal(pu.gst_paise, 25000);             // 5% from the product, added on top of cost
  assert.equal(pu.total_paise, 525000);
  assert.equal(db.prepare('select qty, last_cost_paise from items where id = ?').get(kurti.id).qty, 12); // 2 opening + 10
  assert.equal(db.prepare('select last_cost_paise from items where id = ?').get(kurti.id).last_cost_paise, 50000);
  assert.equal(p.getSupplier(db, sup.id).payable_paise, 525000);
  assert.equal(sup.gstin, '24ABCDE1234F1Z5');
  assert.equal(sup.phone, '9876543210');
});

test('the same supplier bill number cannot be entered twice, and a double tap saves once', () => {
  const { db, kurti, sup } = setup();
  const body = { client_key: 'same', supplier_id: sup.id, bill_no: 'INV-77', lines: [{ item_id: kurti.id, qty: 1, cost: 100 }] };
  const first = p.createPurchase(db, body);
  assert.equal(p.createPurchase(db, body).id, first.id);
  assert.throws(() => p.createPurchase(db, { ...body, client_key: 'other' }), /already entered/);
  assert.equal(db.prepare('select qty from items where id = ?').get(kurti.id).qty, 3);
});

test('a small difference from the printed total is an adjustment; a big one is refused', () => {
  const { db, kurti, sup } = setup();
  const ok = p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 10, cost: 500 }], bill_total: 5247 }));
  assert.equal(ok.adjustment_paise, -300);
  assert.equal(ok.total_paise, 524700);
  assert.equal(ok.warnings.length, 1);
  assert.throws(() => p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 10, cost: 500 }], bill_total: 5900 })), /add up to/);
  assert.equal(db.prepare('select qty from items where id = ?').get(kurti.id).qty, 12); // the refused one left no trace
});

test('a unique saree arrives once, and cannot be received twice', () => {
  const { db, saree, sup } = setup();
  assert.equal(saree.qty, 0);
  p.createPurchase(db, bill(sup, { lines: [{ item_id: saree.id, qty: 1, cost: 8000 }] }));
  assert.equal(db.prepare('select qty from items where id = ?').get(saree.id).qty, 1);
  assert.throws(() => p.createPurchase(db, bill(sup, { lines: [{ item_id: saree.id, qty: 1, cost: 8000 }] })), /already in stock/);
});

test('paying a supplier settles the oldest bills first and keeps extra as an advance', () => {
  const { db, kurti, sup } = setup();
  const a = p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 1, cost: 1000 }] }));   // 1050
  const c = p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 2, cost: 1000 }] }));   // 2100
  p.paySupplier(db, sup.id, { method: 'bank', amount: 1500 });
  assert.equal(p.getPurchase(db, a.id).due_paise, 0);
  assert.equal(p.getPurchase(db, c.id).due_paise, 165000); // 2100 bill minus the 450 left over from the 1500 payment
  assert.equal(p.paySupplier(db, sup.id, { method: 'cash', amount: 2000 }).payable_paise, -35000); // 1650 settles it, 350 advance
});

test('paying at purchase time, and paying too much', () => {
  const { db, kurti, sup } = setup();
  const pu = p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 1, cost: 1000 }], payments: [{ method: 'cash', amount: 500 }] }));
  assert.equal(pu.due_paise, 55000);
  assert.throws(() => p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 1, cost: 1000 }], payments: [{ method: 'cash', amount: 5000 }] })), /more than/);
  assert.equal(p.listPurchases(db).length, 1);
});

test('cancelling takes the stock back out, unless some was already sold', () => {
  const { db, kurti, sup } = setup();
  const pu = p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 5, cost: 500 }] }));
  assert.throws(() => p.cancelPurchase(db, pu.id, {}), /why/);
  b.createBill(db, { client_key: 'x', lines: [{ item_id: kurti.id, qty: 6 }], payments: [{ method: 'cash', amount: 5394 }] }); // 7 -> 1 left
  assert.throws(() => p.cancelPurchase(db, pu.id, { reason: 'wrong bill' }), /Some has been sold/);
  assert.equal(p.getPurchase(db, pu.id).status, 'active');
  const other = p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 3, cost: 500 }] })); // 1 -> 4
  p.cancelPurchase(db, other.id, { reason: 'duplicate entry' });
  assert.equal(db.prepare('select qty from items where id = ?').get(kurti.id).qty, 1);
  assert.equal(p.getSupplier(db, sup.id).payable_paise, 262500); // only the first, active bill remains
});

test('bad supplier and bad input are refused', () => {
  const { db, kurti, sup } = setup();
  assert.throws(() => p.createSupplier(db, { name: 'surat textiles' }), /already exists/);
  assert.throws(() => p.createPurchase(db, { client_key: 'z', supplier_id: 999, bill_no: '1', lines: [{ item_id: kurti.id, qty: 1, cost: 1 }] }), /supplier/i);
  assert.throws(() => p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 0, cost: 1 }] })), /Quantity/);
  assert.throws(() => p.createPurchase(db, bill(sup, { lines: [{ item_id: kurti.id, qty: 1, cost: -1 }] })), /Cost/);
  assert.throws(() => p.createPurchase(db, bill(sup, { lines: [] })), /at least one/);
});
