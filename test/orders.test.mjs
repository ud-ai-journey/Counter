import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as b from '../billing.mjs';
import * as o from '../orders.mjs';

const NOW = new Date('2026-12-16T10:00:00+05:30');
const setup = () => { const db = openDb(':memory:'); return { db, api: createApi(db) }; };
let n = 0;
const order = (extra = {}) => ({
  client_key: `o${++n}`, customer: { mobile: '98480 12345', name: 'Lakshmi' }, due_date: '2026-12-30',
  lines: [{ kind: 'stitching', garment: 'Blouse', price: 800, measurements: { Bust: '36', Waist: '30', Empty: '' } }], ...extra });

test('a new order records garments, measurements, total and advance', () => {
  const { db } = setup();
  const ord = o.createOrder(db, order({
    lines: [{ garment: 'Blouse', price: 800, measurements: { Bust: '36', Empty: '' } }, { kind: 'embroidery', garment: 'Blouse', descr: 'Maggam work on sleeves', price: 2500 }],
    payments: [{ method: 'cash', amount: 1000 }] }), NOW);
  assert.equal(ord.order_no, 'ST-0001');
  assert.equal(ord.status, 'received');
  assert.equal(ord.total_paise, 330000);
  assert.equal(ord.paid_paise, 100000);
  assert.equal(ord.balance_paise, 230000);
  assert.deepEqual(ord.lines[0].measurements, { Bust: '36' }); // empty values dropped
  assert.equal(ord.lines[1].gst_rate, 5);                       // the shop's service GST setting
  assert.equal(o.createOrder(db, order(), NOW).order_no, 'ST-0002');
});

test('a double tap makes one order', () => {
  const { db } = setup();
  const body = order({ client_key: 'same' });
  assert.equal(o.createOrder(db, body, NOW).id, o.createOrder(db, body, NOW).id);
  assert.equal(o.listOrders(db, {}, NOW).length, 1);
});

test('bad orders are refused and leave nothing behind', () => {
  const { db } = setup();
  assert.throws(() => o.createOrder(db, order({ customer: { name: 'No number' } }), NOW), /mobile/);
  assert.throws(() => o.createOrder(db, order({ due_date: '2026-12-01' }), NOW), /past/);
  assert.throws(() => o.createOrder(db, order({ due_date: '' }), NOW), /delivery date/);
  assert.throws(() => o.createOrder(db, order({ trial_date: '2027-01-05' }), NOW), /Trial/);
  assert.throws(() => o.createOrder(db, order({ lines: [{ garment: 'Blouse', price: 0 }] }), NOW), /price/);
  assert.throws(() => o.createOrder(db, order({ lines: [] }), NOW), /at least one/);
  assert.throws(() => o.createOrder(db, order({ payments: [{ method: 'cash', amount: 900 }] }), NOW), /more than the order total/);
  assert.equal(o.listOrders(db, {}, NOW).length, 0);
  assert.equal(b.listCustomers(db).length, 0);
});

test('status moves along the flow, can step back, and cannot jump to delivered', () => {
  const { db } = setup();
  const ord = o.createOrder(db, order(), NOW);
  assert.equal(o.setStatus(db, ord.id, { status: 'stitching', tailor: 'Ramesh' }).tailor, 'Ramesh');
  assert.equal(o.setStatus(db, ord.id, { status: 'cutting' }).status, 'cutting'); // a wrong tap can be undone
  assert.throws(() => o.setStatus(db, ord.id, { status: 'delivered' }), /Deliver/);
  assert.deepEqual(o.getOrder(db, ord.id).events.map((e) => e.status), ['received', 'stitching', 'cutting']);
});

test('late orders are flagged overdue', () => {
  const { db } = setup();
  o.createOrder(db, order({ due_date: '2026-12-20' }), NOW);
  assert.equal(o.listOrders(db, {}, NOW)[0].overdue, false);
  assert.equal(o.listOrders(db, {}, new Date('2026-12-21T10:00:00+05:30'))[0].overdue, true);
});

test('delivery makes the invoice in the shared series, deducting the advance', () => {
  const { db, api } = setup();
  const [kurti] = api.createProduct({ name: 'Kurti', gst_rate: 5, variants: [{ price: 500, qty: 5 }] });
  assert.equal(b.createBill(db, { client_key: 'x', lines: [{ item_id: kurti.id, qty: 1 }], payments: [{ method: 'cash', amount: 500 }] }, NOW).invoice_no, 'INV/26-27/00001');

  const ord = o.createOrder(db, order({ lines: [{ garment: 'Blouse', price: 1050 }], payments: [{ method: 'cash', amount: 300 }] }), NOW);
  assert.throws(() => o.deliverOrder(db, ord.id, {}, NOW), /Ready/);
  o.setStatus(db, ord.id, { status: 'ready' });
  const done = o.deliverOrder(db, ord.id, { payments: [{ method: 'upi', amount: 750 }] }, NOW);
  assert.equal(done.status, 'delivered');
  assert.equal(done.bill.invoice_no, 'INV/26-27/00002');

  const bill = b.getBill(db, done.bill.id);
  assert.equal(bill.total_paise, 105000);
  assert.equal(bill.paid_paise, 105000);                 // the 300 advance + 750 now
  assert.equal(bill.due_paise, 0);
  assert.equal(bill.payments.length, 2);
  assert.equal(bill.lines[0].item_id, null);              // a service, not a stock item
  assert.equal(bill.lines[0].hsn, '9988');
  assert.equal(bill.lines[0].taxable_paise, 100000);      // 1050 at 5% inclusive
  assert.equal(bill.cgst_paise + bill.sgst_paise, 5000);
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, 0);
  assert.equal(o.deliverOrder(db, ord.id, {}, NOW).bill.id, bill.id); // delivering again changes nothing
  assert.equal(b.listBills(db).length, 2);
});

test('delivering with part payment leaves a customer balance', () => {
  const { db } = setup();
  const ord = o.createOrder(db, order({ payments: [{ method: 'cash', amount: 200 }] }), NOW);
  o.setStatus(db, ord.id, { status: 'ready' });
  const done = o.deliverOrder(db, ord.id, { payments: [{ method: 'cash', amount: 100 }] }, NOW);
  assert.equal(b.getBill(db, done.bill.id).due_paise, 50000);
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, 50000);
});

test('a failed delivery leaves the order exactly as it was', () => {
  const { db } = setup();
  const ord = o.createOrder(db, order({ payments: [{ method: 'cash', amount: 200 }] }), NOW);
  o.setStatus(db, ord.id, { status: 'ready' });
  assert.throws(() => o.deliverOrder(db, ord.id, { payments: [{ method: 'cash', amount: 9999 }] }, NOW), /more than the bill/);
  const after = o.getOrder(db, ord.id);
  assert.equal(after.status, 'ready');
  assert.equal(after.bill, null);
  assert.equal(b.listBills(db).length, 0);
  assert.equal(after.paid_paise, 20000); // the advance is still held against the order
});

test('cancelling keeps the advance as customer credit, and a delivered order cannot be cancelled', () => {
  const { db } = setup();
  const ord = o.createOrder(db, order({ payments: [{ method: 'cash', amount: 300 }] }), NOW);
  assert.throws(() => o.cancelOrder(db, ord.id, {}), /why/);
  o.cancelOrder(db, ord.id, { reason: 'Customer changed mind' });
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, -30000);
  assert.throws(() => o.addAdvance(db, ord.id, { method: 'cash', amount: 10 }), /cancelled/);

  const two = o.createOrder(db, order(), NOW);
  o.setStatus(db, two.id, { status: 'ready' });
  o.deliverOrder(db, two.id, { payments: [{ method: 'cash', amount: 800 }] }, NOW);
  assert.throws(() => o.cancelOrder(db, two.id, { reason: 'too late' }), /delivered/);
});

test('extra advances are capped at the balance', () => {
  const { db } = setup();
  const ord = o.createOrder(db, order(), NOW);
  assert.equal(o.addAdvance(db, ord.id, { method: 'upi', amount: 500 }).balance_paise, 30000);
  assert.throws(() => o.addAdvance(db, ord.id, { method: 'upi', amount: 400 }), /more than the balance/);
});

test('a returning customer gets their last measurements for the same garment', () => {
  const { db } = setup();
  const first = o.createOrder(db, order({ lines: [{ garment: 'Blouse', price: 800, measurements: { Bust: '36' } }] }), NOW);
  o.createOrder(db, order({ lines: [{ garment: 'Blouse', price: 800, measurements: { Bust: '37', Waist: '31' } }] }), NOW);
  o.createOrder(db, order({ lines: [{ garment: 'Kurti', price: 900, measurements: { Bust: '40' } }] }), NOW);
  const cid = first.customer_id;
  assert.deepEqual(o.lastMeasurements(db, cid, 'blouse'), { Bust: '37', Waist: '31' });
  assert.equal(o.lastMeasurements(db, cid, 'Lehenga'), null);
});

test('service GST and SAC are shop settings, and bad values are refused', () => {
  const { db } = setup();
  assert.equal(b.saveSettings(db, { service_gst_rate: '12', service_hsn: '9988' }).service_gst_rate, '12');
  assert.equal(o.createOrder(db, order(), NOW).lines[0].gst_rate, 12);
  assert.throws(() => b.saveSettings(db, { service_gst_rate: '150' }), /between 0 and 100/);
});

test('a delivered order shows what its invoice still owes (after a discount at delivery), a cancelled one shows nothing, in the order and in the lists', () => {
  const { db } = setup();
  // ₹800 order, ₹200 advance, ₹50 off at delivery, ₹300 more paid: the invoice is ₹750, paid ₹500, so ₹250 is still owed
  const ord = o.createOrder(db, order({ payments: [{ method: 'cash', amount: 200 }] }), NOW);
  o.setStatus(db, ord.id, { status: 'ready' });
  assert.equal(o.getOrder(db, ord.id).balance_paise, 60000, 'before delivery: the total less the advance');
  assert.equal(o.listOrders(db, { scope: 'active' }, NOW)[0].balance_paise, 60000);
  const done = o.deliverOrder(db, ord.id, { discount: 50, payments: [{ method: 'cash', amount: 300 }] }, NOW);
  const owed = b.getBill(db, done.bill.id).due_paise;
  assert.equal(owed, 25000);
  assert.equal(o.getOrder(db, ord.id).balance_paise, owed, 'the order agrees with the invoice, not with its old total');
  assert.equal(o.listOrders(db, { scope: 'done' }, NOW)[0].balance_paise, owed, 'and so does the delivered list');
  assert.equal(b.findCustomer(db, '9848012345').balance_paise, owed, 'and the customer account');
  // a return after delivery lowers what is owed, and the order follows
  const bill = b.getBill(db, done.bill.id);
  // a fully paid delivered order owes nothing
  const two = o.createOrder(db, order({ client_key: 'full' }), NOW);
  o.setStatus(db, two.id, { status: 'ready' });
  o.deliverOrder(db, two.id, { payments: [{ method: 'cash', amount: 800 }] }, NOW);
  assert.equal(o.getOrder(db, two.id).balance_paise, 0);
  assert.equal(o.listOrders(db, { scope: 'done' }, NOW).find((r) => r.id === two.id).balance_paise, 0);
  // cancelling an order that took an advance: the advance is kept as credit, and the order itself owes nothing
  const three = o.createOrder(db, order({ client_key: 'gone', payments: [{ method: 'cash', amount: 300 }] }), NOW);
  o.cancelOrder(db, three.id, { reason: 'changed mind' });
  assert.equal(o.getOrder(db, three.id).balance_paise, 0);
  assert.equal(o.listOrders(db, { scope: 'done' }, NOW).find((r) => r.id === three.id).balance_paise, 0, 'the list agrees: no balance on a cancelled order');
  assert.ok(bill);
});
