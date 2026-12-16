import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as b from '../billing.mjs';
import * as r from '../returns.mjs';

const NOW = new Date('2026-12-16T10:00:00+05:30');
const MOB = { mobile: '9848012345', name: 'Lakshmi' };
let n = 0;
const key = () => `k${++n}`;
const qtyOf = (db, id) => db.prepare('select qty from items where id = ?').get(id).qty;

const setup = () => {
  const db = openDb(':memory:');
  const api = createApi(db);
  const [kurti] = api.createProduct({ name: 'Cotton kurti', gst_rate: 5, variants: [{ size: 'M', price: 1050, qty: 10 }] });
  const [saree] = api.createProduct({ name: 'Silk saree', kind: 'piece', gst_rate: 5, variants: [{ price: 12000 }] });
  const sell = (item, qty, extra = {}) => b.createBill(db, { client_key: key(), lines: [{ item_id: item.id, qty }], ...extra }, extra.now ?? NOW);
  return { db, kurti, saree, sell };
};
const ret = (bill, qty = 1, extra = {}) => ({ client_key: key(), bill_id: bill.id, reason: 'Does not fit',
  lines: [{ bill_line_id: bill.lines[0].id, qty, condition: 'resalable' }], ...extra });

test('a return restocks, reverses the GST, gets its own number, and a refund clears the account', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 2, { customer: MOB, payments: [{ method: 'cash', amount: 2100 }] });
  const cn = r.createReturn(db, ret(bill, 1, { refunds: [{ method: 'cash', amount: 1050 }] }), NOW);
  assert.equal(cn.cn_no, 'CN/26-27/00001');
  assert.equal(cn.total_paise, 105000);
  assert.equal(cn.taxable_paise, 100000);               // 1050 at 5% inclusive: 1000 + 50
  assert.equal(cn.cgst_paise + cn.sgst_paise, 5000);
  assert.equal(qtyOf(db, kurti.id), 9);                  // 10 - 2 sold + 1 back
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, 0);
  assert.equal(cn.store_credit_paise, 0);
  assert.equal(r.createReturn(db, ret(bill, 1, { refunds: [{ method: 'cash', amount: 1050 }] }), NOW).cn_no, 'CN/26-27/00002');
});

test('cannot return more than was sold, across several returns', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 2, { customer: MOB, payments: [{ method: 'cash', amount: 2100 }] });
  r.createReturn(db, ret(bill, 1), NOW);
  assert.throws(() => r.createReturn(db, ret(bill, 2), NOW), /Only 1 of Cotton kurti/);
  r.createReturn(db, ret(bill, 1), NOW);
  assert.throws(() => r.createReturn(db, ret(bill, 1), NOW), /fully returned/);
  assert.equal(b.getBill(db, bill.id).lines[0].returned_qty, 2);
});

test('discounted sales are credited at what was paid, and odd paise are never lost', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 3, { customer: MOB, discount: 100, payments: [{ method: 'cash', amount: 3050 }] }); // 3150 - 100
  const a = r.createReturn(db, ret(bill, 1), NOW), c = r.createReturn(db, ret(bill, 1), NOW), d = r.createReturn(db, ret(bill, 1), NOW);
  assert.deepEqual([a, c, d].map((x) => x.total_paise), [101667, 101667, 101666]);
  assert.equal(a.total_paise + c.total_paise + d.total_paise, 305000);
  for (const x of [a, c, d]) assert.equal(x.taxable_paise + x.cgst_paise + x.sgst_paise, x.total_paise);
});

test('damaged goods are credited but not put back on the shelf', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 1, { customer: MOB, payments: [{ method: 'cash', amount: 1050 }] });
  r.createReturn(db, ret(bill, 1, { lines: [{ bill_line_id: bill.lines[0].id, qty: 1, condition: 'damaged' }] }), NOW);
  assert.equal(qtyOf(db, kurti.id), 9);
});

test('a unique saree goes back to 1, and cannot be returned twice', () => {
  const { db, saree, sell } = setup();
  const bill = sell(saree, 1, { customer: MOB, payments: [{ method: 'cash', amount: 12000 }] });
  assert.equal(qtyOf(db, saree.id), 0);
  r.createReturn(db, ret(bill), NOW);
  assert.equal(qtyOf(db, saree.id), 1);
  assert.throws(() => r.createReturn(db, ret(bill), NOW), /fully returned/);
});

test('stitching and embroidery cannot be returned', () => {
  const { db } = setup();
  const bill = b.createBill(db, { client_key: key(), customer: MOB, service_lines: [{ name: 'Blouse stitching', price: 800, gst_rate: 5, hsn: '9988' }],
    payments: [{ method: 'cash', amount: 800 }] }, NOW);
  assert.throws(() => r.createReturn(db, ret(bill), NOW), /cannot be returned/);
});

test('the return period is enforced unless someone allows a late one', () => {
  const { db, kurti, sell } = setup();
  const old = sell(kurti, 1, { customer: MOB, payments: [{ method: 'cash', amount: 1050 }], now: new Date('2026-11-26T10:00:00+05:30') });
  assert.throws(() => r.createReturn(db, ret(old), NOW), /return period is 7 days/);
  assert.equal(r.createReturn(db, ret(old, 1, { late_ok: true }), NOW).cn_no, 'CN/26-27/00001');
  assert.equal(b.saveSettings(db, { return_days: '30' }).return_days, '30');
  assert.throws(() => b.saveSettings(db, { return_days: '-1' }), /Return period/);
});

test('a reason is required, and so is choosing something to return', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 1, { customer: MOB, payments: [{ method: 'cash', amount: 1050 }] });
  assert.throws(() => r.createReturn(db, ret(bill, 1, { reason: ' ' }), NOW), /why/);
  assert.throws(() => r.createReturn(db, ret(bill, 1, { lines: [] }), NOW), /Choose what/);
  assert.equal(qtyOf(db, kurti.id), 9);
});

test('credit first clears what the customer still owes on that bill', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 2, { customer: MOB, payments: [{ method: 'cash', amount: 500 }] }); // owes 1600
  assert.equal(bill.due_paise, 160000);
  // returning one 1050 kurti settles 1050 of that debt; nothing is owed back in cash
  assert.throws(() => r.createReturn(db, ret(bill, 1, { refunds: [{ method: 'cash', amount: 100 }] }), NOW), /At most ₹0.00/);
  r.createReturn(db, ret(bill, 1), NOW);
  assert.equal(b.getBill(db, bill.id).due_paise, 55000);
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, 55000);
});

test('only the surplus above what is owed can be refunded', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 2, { customer: MOB, payments: [{ method: 'cash', amount: 500 }] }); // owes 1600, paid 500
  const body = (refund) => ret(bill, 2, { refunds: [{ method: 'upi', amount: refund }] }); // credit 2100: 1600 clears the debt, 500 left
  assert.throws(() => r.createReturn(db, body(600), NOW), /At most ₹500.00/);
  const cn = r.createReturn(db, body(500), NOW);
  assert.equal(cn.applied[0].amount_paise, 160000);
  assert.equal(b.getBill(db, bill.id).due_paise, 0);
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, 0);
});

test('credit left unrefunded stays as store credit on the account', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 1, { customer: MOB, payments: [{ method: 'cash', amount: 1050 }] });
  const cn = r.createReturn(db, ret(bill), NOW);
  assert.equal(cn.store_credit_paise, 105000);
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, -105000);
});

test('a walk-in sale has no account, so the whole amount is refunded on the spot', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 1, { payments: [{ method: 'cash', amount: 1050 }] }); // no customer
  assert.throws(() => r.createReturn(db, ret(bill), NOW), /must be refunded now/);
  assert.throws(() => r.createReturn(db, ret(bill, 1, { refunds: [{ method: 'cash', amount: 500 }] }), NOW), /must be refunded now/);
  assert.equal(qtyOf(db, kurti.id), 9);  // the failed attempts left no trace
  assert.equal(r.createReturn(db, ret(bill, 1, { refunds: [{ method: 'cash', amount: 1050 }] }), NOW).store_credit_paise, 0);
});

test('a double tap returns the goods once', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 2, { customer: MOB, payments: [{ method: 'cash', amount: 2100 }] });
  const body = ret(bill, 1);
  assert.equal(r.createReturn(db, body, NOW).id, r.createReturn(db, body, NOW).id);
  assert.equal(qtyOf(db, kurti.id), 9);
});

test('an exchange for a dearer item: credit pays part, the customer pays the difference', () => {
  const { db, kurti, saree, sell } = setup();
  const bill = sell(kurti, 1, { customer: MOB, payments: [{ method: 'cash', amount: 1050 }] });
  const ex = r.createExchange(db, { ...ret(bill), new_bill: { lines: [{ item_id: saree.id, qty: 1 }], payments: [{ method: 'upi', amount: 10950 }] } }, NOW);
  assert.equal(ex.bill.total_paise, 1200000);
  assert.equal(ex.bill.credit_paise, 105000);
  assert.equal(ex.bill.due_paise, 0);
  assert.equal(ex.bill.credits[0].cn_no, ex.credit_note.cn_no);
  assert.equal(qtyOf(db, kurti.id), 10);   // back on the shelf
  assert.equal(qtyOf(db, saree.id), 0);    // and the saree is sold
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, 0);
});

test('an exchange for a cheaper item: the leftover is refunded or kept as credit', () => {
  const { db, kurti, saree, sell } = setup();
  const bill = sell(saree, 1, { customer: MOB, payments: [{ method: 'cash', amount: 12000 }] });
  const ex = r.createExchange(db, { ...ret(bill), refunds: [{ method: 'cash', amount: 10950 }],
    new_bill: { lines: [{ item_id: kurti.id, qty: 1 }] } }, NOW);
  assert.equal(ex.bill.due_paise, 0);
  assert.equal(ex.credit_note.store_credit_paise, 0);
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, 0);
});

test('a walk-in exchange must settle the leftover in cash', () => {
  const { db, kurti, saree, sell } = setup();
  const bill = sell(saree, 1, { payments: [{ method: 'cash', amount: 12000 }] });
  const body = { ...ret(bill), new_bill: { lines: [{ item_id: kurti.id, qty: 1 }] } };
  assert.throws(() => r.createExchange(db, body, NOW), /must be refunded now/);
  assert.equal(qtyOf(db, saree.id), 0);
  assert.equal(r.createExchange(db, { ...body, client_key: key(), refunds: [{ method: 'cash', amount: 10950 }] }, NOW).bill.due_paise, 0);
});

test('an exchange that fails halfway changes nothing', () => {
  const { db, kurti, saree, sell } = setup();
  sell(saree, 1, { payments: [{ method: 'cash', amount: 12000 }] });                       // the only saree is now sold
  const bill = sell(kurti, 1, { customer: MOB, payments: [{ method: 'cash', amount: 1050 }] });
  const before = { kurti: qtyOf(db, kurti.id), bills: b.listBills(db).length };
  assert.throws(() => r.createExchange(db, { ...ret(bill), new_bill: { lines: [{ item_id: saree.id, qty: 1 }] } }, NOW), /already sold/);
  assert.equal(qtyOf(db, kurti.id), before.kurti);                                          // return was rolled back
  assert.equal(b.listBills(db).length, before.bills);
  assert.equal(r.listCreditNotes(db).length, 0);
});

test('bills can be found by invoice number, name or mobile', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 1, { customer: MOB, payments: [{ method: 'cash', amount: 1050 }] });
  assert.equal(b.listBills(db, bill.invoice_no)[0].id, bill.id);
  assert.equal(b.listBills(db, 'Lakshmi').length, 1);
  assert.equal(b.listBills(db, '98480').length, 1);
  assert.equal(b.listBills(db, 'zzz').length, 0);
});

test('a bill that already has returns cannot also be cancelled (goods would be restocked twice)', () => {
  const { db, kurti, sell } = setup();
  const bill = sell(kurti, 2, { customer: MOB, payments: [{ method: 'cash', amount: 2100 }] });
  r.createReturn(db, ret(bill, 1, { refunds: [{ method: 'cash', amount: 1050 }] }), NOW);
  assert.throws(() => b.cancelBill(db, bill.id, { reason: 'mistake' }), /returns against it/);
  assert.equal(qtyOf(db, kurti.id), 9);
  const other = sell(kurti, 1, { customer: MOB, payments: [{ method: 'cash', amount: 1050 }] });
  assert.equal(b.cancelBill(db, other.id, { reason: 'mistake' }).status, 'cancelled'); // a bill with no returns still can be
});
