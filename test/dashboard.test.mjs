import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../app.mjs';
import * as billing from '../billing.mjs';
import * as returns from '../returns.mjs';
import * as orders from '../orders.mjs';
import * as auth from '../auth.mjs';
import { getDashboard, getReport } from '../reports.mjs';

const at = (iso) => new Date(iso + '+05:30');
const NOW = at('2026-12-18T14:00:00');

// A small shop over three weeks, two people billing. Prices include 5% GST.
//   A = kurti 1050, B = saree blouse piece 2100, C = scarf 500 (none in stock)
async function shop() {
  const db = openDb(':memory:');
  const api = createApi(db);
  const owner = await auth.setupAdmin(db, { name: 'Owner', username: 'owner', password: 'correct horse' }, NOW.getTime());
  const priya = await auth.createUser(db, { name: 'Priya', username: 'priya', password: 'blouse-2026' }, owner, NOW.getTime());
  const [A] = api.createProduct({ name: 'Cotton kurti', gst_rate: 5, variants: [{ size: 'M', price: 1050, qty: 50 }] });
  const [B] = api.createProduct({ name: 'Blouse piece', gst_rate: 5, variants: [{ price: 2100, qty: 50 }] });
  const [C] = api.createProduct({ name: 'Scarf', gst_rate: 5, variants: [{ colour: 'Red', price: 500, qty: 0 }] });
  let n = 0;
  const bill = (who, when, lines, payments, customer, extra = {}) => {
    const b = billing.createBill(db, { client_key: `b${++n}`, customer, lines, payments, ...extra }, at(when));
    db.prepare('update bills set created_by = ? where id = ?').run(who.id, b.id);
    return b;
  };
  const lakshmi = { mobile: '9822222222', name: 'Lakshmi' }, meena = { mobile: '9811111111', name: 'Meena' };
  const b0 = bill(priya, '2026-11-30T10:00:00', [{ item_id: A.id, qty: 1 }], [{ method: 'cash', amount: 1050 }]);       // last month
  const b1 = bill(priya, '2026-12-12T11:00:00', [{ item_id: A.id, qty: 2 }], [{ method: 'cash', amount: 2100 }]);
  const b2 = bill(owner, '2026-12-15T11:00:00', [{ item_id: B.id, qty: 1 }], [{ method: 'cash', amount: 1000 }], meena);  // Meena owes 1100
  const b3 = bill(priya, '2026-12-17T15:00:00', [{ item_id: A.id, qty: 1 }], [{ method: 'cash', amount: 1050 }], lakshmi);
  const b4 = bill(priya, '2026-12-18T10:00:00', [{ item_id: A.id, qty: 3 }], [{ method: 'cash', amount: 1000 }, { method: 'upi', amount: 2150 }], lakshmi);
  const b5 = bill(owner, '2026-12-18T11:00:00', [{ item_id: B.id, qty: 2 }], [{ method: 'cash', amount: 4200 }]);
  const b6 = bill(priya, '2026-12-18T11:30:00', [{ item_id: A.id, qty: 1 }], [], lakshmi);
  billing.cancelBill(db, b6.id, { reason: 'customer left' });
  const cn = returns.createReturn(db, { client_key: 'r1', bill_id: b3.id, reason: 'Does not fit', lines: [{ bill_line_id: billing.getBill(db, b3.id).lines[0].id, qty: 1, condition: 'resalable' }], refunds: [{ method: 'cash', amount: 1050 }] }, at('2026-12-18T12:00:00'));
  db.prepare('update credit_notes set created_by = ? where id = ?').run(priya.id, cn.id);
  const ord = (key, due, status) => { const o = orders.createOrder(db, { client_key: key, customer: lakshmi, due_date: due, lines: [{ garment: 'Blouse', price: 800 }] }, at('2026-12-10T10:00:00')); if (status !== 'received') orders.setStatus(db, o.id, { status }); return o; };
  ord('o1', '2026-12-15', 'received');   // 3 days late
  ord('o2', '2026-12-25', 'ready');      // ready, waiting for the customer
  ord('o3', '2026-12-16', 'cutting');    // 2 days late
  return { db, owner, priya, A, B, C };
}

test('today: bills, sales, returns and net, with the cancelled bill left out', async () => {
  const { db } = await shop();
  const d = getDashboard(db, NOW);
  assert.equal(d.today, '2026-12-18');
  // 3150 + 4200 = 7350 sold in 2 bills; the 1050 bill was cancelled. One 1050 return today. Net 6300.
  assert.deepEqual(d.sales.today, { bills: 2, sales_paise: 735000, returns: 1, returns_paise: 105000, net_sales_paise: 630000 });
  // yesterday: one 1050 bill (the return that reversed it was issued today, so it counts today)
  assert.deepEqual(d.sales.yesterday, { bills: 1, net_sales_paise: 105000 });
});

test('the week and the month add up, and the seven bars add up to the week', async () => {
  const { db } = await shop();
  const d = getDashboard(db, NOW);
  // week 12 to 18 Dec: 2100 + 2100 + 1050 + 3150 + 4200 = 12600 in 5 bills, less the 1050 return = 11550
  assert.deepEqual([d.sales.week.bills, d.sales.week.net_sales_paise], [5, 1155000]);
  assert.deepEqual(d.sales.week.days, [
    { date: '2026-12-12', net_sales_paise: 210000 }, { date: '2026-12-13', net_sales_paise: 0 }, { date: '2026-12-14', net_sales_paise: 0 },
    { date: '2026-12-15', net_sales_paise: 210000 }, { date: '2026-12-16', net_sales_paise: 0 }, { date: '2026-12-17', net_sales_paise: 105000 },
    { date: '2026-12-18', net_sales_paise: 630000 }]);
  assert.equal(d.sales.week.days.reduce((a, x) => a + x.net_sales_paise, 0), d.sales.week.net_sales_paise);
  // the 30 November bill belongs to last month: the month starts on 1 December
  assert.deepEqual(d.sales.month, { bills: 5, net_sales_paise: 1155000 });
});

test('money collected today, by method: what came in and what was refunded', async () => {
  const { db } = await shop();
  assert.deepEqual(getDashboard(db, NOW).collected_today, [
    { method: 'cash', received_paise: 520000, refunded_paise: 105000, paid_to_suppliers_paise: 0 },   // 1000 + 4200 in, 1050 back to a customer
    { method: 'upi', received_paise: 215000, refunded_paise: 0, paid_to_suppliers_paise: 0 }]);
});

test('sales by person: bills, returns handled, and net; best first; cancelled bills not counted', async () => {
  const { db, owner, priya } = await shop();
  const d = getDashboard(db, NOW);
  assert.deepEqual(d.staff.today, [
    { user_id: owner.id, name: 'Owner', bills: 1, sales_paise: 420000, returns: 0, returns_paise: 0, net_paise: 420000 },
    { user_id: priya.id, name: 'Priya', bills: 1, sales_paise: 315000, returns: 1, returns_paise: 105000, net_paise: 210000 }]);
  // month: Priya 1050? no: Priya has 12 Dec 2100 + 17 Dec 1050 + 18 Dec 3150 = 6300 in 3 bills, less 1050 = 5250; Owner 2100 + 4200 = 6300 in 2 bills
  assert.deepEqual(d.staff.month.map((s) => [s.name, s.bills, s.sales_paise, s.returns_paise, s.net_paise]),
    [['Owner', 2, 630000, 0, 630000], ['Priya', 3, 630000, 105000, 525000]]);
  // the same figures appear in the full report for any period
  assert.deepEqual(getReport(db, { from: '2026-12-01', to: '2026-12-18' }, NOW).staff, d.staff.month);
  assert.deepEqual(getReport(db, { from: '2026-11-30', to: '2026-11-30' }, NOW).staff.map((s) => [s.name, s.net_paise]), [['Priya', 105000]]);
});

test('records with no person (made before sign-in existed) are shown as not recorded, not hidden', async () => {
  const { db } = await shop();
  db.prepare("update bills set created_by = null where created_at < '2026-12-13'").run();
  const rows = getDashboard(db, NOW).staff.month;
  assert.deepEqual(rows.find((r) => r.user_id === null), { user_id: null, name: 'Not recorded', bills: 1, sales_paise: 210000, returns: 0, returns_paise: 0, net_paise: 210000 });
  assert.equal(rows.reduce((a, r) => a + r.net_paise, 0), 1155000); // everything is still counted
});

test('needs attention: out of stock, late orders, orders ready for pickup, and who owes the most', async () => {
  const { db } = await shop();
  const a = getDashboard(db, NOW).attention;
  assert.deepEqual(a.out_of_stock, { count: 1, items: [{ name: 'Scarf', descr: 'Red', qty: 0 }] });
  assert.equal(a.overdue_orders.count, 2);
  assert.deepEqual(a.overdue_orders.orders.map((o) => [o.order_no, o.due_date, o.status]), [['ST-0001', '2026-12-15', 'received'], ['ST-0003', '2026-12-16', 'cutting']]); // most late first
  assert.deepEqual(a.ready_orders.orders.map((o) => [o.order_no, o.customer_name]), [['ST-0002', 'Lakshmi']]);
  assert.deepEqual(a.customers_owing, { count: 1, top: [{ id: a.customers_owing.top[0].id, name: 'Meena', mobile: '9811111111', balance_paise: 110000 }] });
});

test('stock value and dues are as of now', async () => {
  const { db } = await shop();
  const d = getDashboard(db, NOW);
  // kurti 50 - (1+2+1+3+1) sold + 1 cancelled back + 1 returned = 44; blouse piece 50 - (1+2) = 47; scarf 0
  assert.deepEqual([d.stock.units, d.stock.retail_paise, d.stock.cost_paise, d.stock.items_without_cost], [91, 44 * 105000 + 47 * 210000, 0, 2]);
  assert.deepEqual(d.dues, { customers_owe_paise: 110000, customers_owing: 1, held_for_customers_paise: 0, customers_holding: 0, owed_to_suppliers_paise: 0, suppliers_owed: 0 });
});

test('a quiet shop shows zeros, not errors', async () => {
  const db = openDb(':memory:');
  const d = getDashboard(db, NOW);
  assert.deepEqual(d.sales.today, { bills: 0, sales_paise: 0, returns: 0, returns_paise: 0, net_sales_paise: 0 });
  assert.equal(d.sales.week.days.length, 7);
  assert.deepEqual([d.staff.today, d.staff.month, d.collected_today], [[], [], []]);
  assert.deepEqual([d.attention.out_of_stock.count, d.attention.overdue_orders.count, d.attention.customers_owing.count], [0, 0, 0]);
});

test('the week window follows the Indian date: a bill at 12:30 am belongs to that day', async () => {
  const { db, priya, A } = await shop();
  const b = billing.createBill(db, { client_key: 'late', lines: [{ item_id: A.id, qty: 1 }], payments: [{ method: 'cash', amount: 1050 }] }, at('2026-12-19T00:30:00'));
  db.prepare('update bills set created_by = ? where id = ?').run(priya.id, b.id);
  const d = getDashboard(db, at('2026-12-19T09:00:00'));
  assert.equal(d.today, '2026-12-19');
  assert.deepEqual(d.sales.today, { bills: 1, sales_paise: 105000, returns: 0, returns_paise: 0, net_sales_paise: 105000 });
  assert.equal(d.sales.week.days[0].date, '2026-12-13'); // the window moved a day
  // the bar for 19 December holds that bill (it is 7 pm on the 18th in UTC, but already the 19th in India)
  assert.deepEqual(d.sales.week.days.at(-1), { date: '2026-12-19', net_sales_paise: 105000 });
  assert.equal(d.sales.week.days.find((x) => x.date === '2026-12-18').net_sales_paise, 630000);
  assert.equal(d.sales.week.days.reduce((a, x) => a + x.net_sales_paise, 0), d.sales.week.net_sales_paise);
});
