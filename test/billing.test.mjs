import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as b from '../billing.mjs';
import { splitInclusive, splitTax, allocate, financialYear } from '../money.mjs';

const setup = () => {
  const db = openDb(':memory:');
  const api = createApi(db);
  const [m, l] = api.createProduct({ name: 'Cotton kurti', hsn: '6104', gst_rate: 5, variants: [
    { size: 'M', price: 899, qty: 5 }, { size: 'L', price: 1050, qty: 5 }] });
  const [saree] = api.createProduct({ name: 'Silk saree', kind: 'piece', gst_rate: 5, variants: [{ price: 12000 }] });
  return { db, api, m, l, saree };
};
const key = () => Math.random().toString(36).slice(2);

test('GST inside a shelf price: 1050 at 5% is 1000 taxable + 50 tax', () => {
  assert.deepEqual(splitInclusive(105000, 5), { taxable: 100000, tax: 5000 });
  assert.deepEqual(splitTax(5000, false), { cgst: 2500, sgst: 2500, igst: 0 });
  assert.deepEqual(splitTax(5000, true), { cgst: 0, sgst: 0, igst: 5000 });
  assert.deepEqual(splitTax(4281, false), { cgst: 2140, sgst: 2141, igst: 0 }); // odd paise never lost
});

test('allocating a discount never loses or invents a paise', () => {
  const s = allocate(100, [1, 1, 1]);
  assert.equal(s.reduce((a, c) => a + c, 0), 100);
  assert.deepEqual(allocate(0, [5, 5]), [0, 0]);
});

test('financial year runs April to March in Indian time', () => {
  assert.equal(financialYear(new Date('2026-12-16T10:00:00+05:30')), '26-27');
  assert.equal(financialYear(new Date('2027-03-31T23:30:00+05:30')), '26-27');
  assert.equal(financialYear(new Date('2027-04-01T00:30:00+05:30')), '27-28');
});

test('a paid bill: totals, tax parts, stock and invoice number all agree', () => {
  const { db, m, l } = setup();
  const bill = b.createBill(db, { client_key: key(), customer: { mobile: '98480 12345', name: 'Lakshmi' },
    lines: [{ item_id: m.id, qty: 2 }, { item_id: l.id, qty: 1 }], discount: 100, payments: [{ method: 'upi', amount: 2748 }] },
    new Date('2026-12-16T10:00:00+05:30'));
  assert.equal(bill.invoice_no, 'INV/26-27/00001');
  assert.equal(bill.gross_paise, 284800);
  assert.equal(bill.total_paise, 274800);
  assert.equal(bill.due_paise, 0);
  // taxable + tax must rebuild the total exactly
  assert.equal(bill.taxable_paise + bill.cgst_paise + bill.sgst_paise + bill.igst_paise, bill.total_paise);
  assert.equal(bill.lines.reduce((a, x) => a + x.gross_paise, 0), bill.total_paise);
  assert.equal(db.prepare('select qty from items where id = ?').get(m.id).qty, 3);
  assert.equal(b.createBill(db, { client_key: key(), lines: [{ item_id: m.id, qty: 1 }], payments: [{ method: 'cash', amount: 899 }] },
    new Date('2026-12-17T10:00:00+05:30')).invoice_no, 'INV/26-27/00002');
});

test('pressing Save twice makes one bill', () => {
  const { db, m } = setup();
  const body = { client_key: 'same', lines: [{ item_id: m.id, qty: 1 }], payments: [{ method: 'cash', amount: 899 }] };
  const a = b.createBill(db, body), c = b.createBill(db, body);
  assert.equal(a.id, c.id);
  assert.equal(db.prepare('select qty from items where id = ?').get(m.id).qty, 4);
});

test('a unique saree cannot be sold twice', () => {
  const { db, saree } = setup();
  const sale = () => b.createBill(db, { client_key: key(), lines: [{ item_id: saree.id, qty: 1 }], payments: [{ method: 'cash', amount: 12000 }] });
  sale();
  assert.throws(sale, /already sold/);
});

test('part payment needs a customer, keeps a balance, and later payments clear it', () => {
  const { db, saree } = setup();
  const lines = [{ item_id: saree.id, qty: 1 }];
  assert.throws(() => b.createBill(db, { client_key: key(), lines, payments: [{ method: 'cash', amount: 5000 }] }), /mobile/);
  const bill = b.createBill(db, { client_key: key(), customer: { mobile: '9848012345', name: 'Lakshmi' }, lines,
    payments: [{ method: 'cash', amount: 5000 }] });
  assert.equal(bill.due_paise, 700000);
  const c = b.findCustomer(db, '9848012345');
  assert.equal(c.balance_paise, 700000);
  assert.equal(b.receivePayment(db, c.id, { method: 'upi', amount: 7000 }).balance_paise, 0);
  assert.equal(b.getBill(db, bill.id).due_paise, 0); // the payment settled the bill itself, not just the customer total
});

test('paying more than the bill is refused and nothing is saved', () => {
  const { db, m } = setup();
  assert.throws(() => b.createBill(db, { client_key: key(), lines: [{ item_id: m.id, qty: 1 }], payments: [{ method: 'cash', amount: 5000 }] }), /more than the bill/);
  assert.equal(b.listBills(db).length, 0);
  assert.equal(db.prepare('select qty from items where id = ?').get(m.id).qty, 5);
});

test('selling past the recorded stock is allowed but warned about', () => {
  const { db, m } = setup();
  const bill = b.createBill(db, { client_key: key(), lines: [{ item_id: m.id, qty: 7 }], payments: [{ method: 'cash', amount: 6293 }] });
  assert.equal(bill.warnings.length, 1);
});

test('cancelling restocks the goods and leaves the money as customer credit', () => {
  const { db, saree } = setup();
  const bill = b.createBill(db, { client_key: key(), customer: { mobile: '9848012345' }, lines: [{ item_id: saree.id, qty: 1 }],
    payments: [{ method: 'cash', amount: 12000 }] });
  assert.throws(() => b.cancelBill(db, bill.id, {}), /why/);
  b.cancelBill(db, bill.id, { reason: 'Customer changed mind' });
  assert.equal(db.prepare('select qty from items where id = ?').get(saree.id).qty, 1);
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, -1200000);
  assert.throws(() => b.cancelBill(db, bill.id, { reason: 'again' }), /already/);
});

test('discount above the bill is refused', () => {
  const { db, m } = setup();
  assert.throws(() => b.createBill(db, { client_key: key(), lines: [{ item_id: m.id, qty: 1 }], discount: 5000 }), /Discount/);
});

test('a payment settles oldest bills first and keeps any extra as an advance', () => {
  const { db, m } = setup();
  const sale = (k) => b.createBill(db, { client_key: k, customer: { mobile: '9848012345' }, lines: [{ item_id: m.id, qty: 1 }] });
  const first = sale('a'), second = sale('b');
  const c = b.findCustomer(db, '9848012345');
  assert.equal(c.balance_paise, 179800);
  b.receivePayment(db, c.id, { method: 'cash', amount: 1000 });
  assert.equal(b.getBill(db, first.id).due_paise, 0);
  assert.equal(b.getBill(db, second.id).due_paise, 79800);
  assert.equal(b.receivePayment(db, c.id, { method: 'cash', amount: 1000 }).balance_paise, -20200); // 798 settles it, 202 stays as advance
  assert.equal(b.getBill(db, second.id).due_paise, 0);
});
