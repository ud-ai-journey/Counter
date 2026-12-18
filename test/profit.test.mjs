import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as b from '../billing.mjs';
import * as r from '../returns.mjs';
import { getProfit, getReport, profitCsv } from '../reports.mjs';

const D1 = new Date('2026-12-16T10:00:00+05:30'), D2 = new Date('2026-12-17T10:00:00+05:30'), D3 = new Date('2026-12-20T10:00:00+05:30');
const day = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const RANGE = { from: '2026-12-01', to: '2026-12-31' };
let n = 0; const key = () => `k${++n}`;
const rupees = (p) => p / 100;

// A kurti that costs ₹600 and sells for ₹1,050 including 5% GST, so ₹1,000 before GST. A saree that costs ₹5,000 and sells for ₹8,400 (₹8,000 before GST).
const setup = () => {
  const db = openDb(':memory:');
  const api = createApi(db);
  const [kurti] = api.createProduct({ name: 'Cotton kurti', gst_rate: 5, variants: [{ size: 'M', price: 1050, qty: 50 }] });
  const [saree] = api.createProduct({ name: 'Silk saree', kind: 'piece', gst_rate: 5, variants: [{ price: 8400 }] });
  const cost = (item, rupee) => db.prepare('update items set last_cost_paise = ? where id = ?').run(rupee * 100, item.id);
  const sell = (item, qty, when = D1, extra = {}) => b.createBill(db, { client_key: key(), lines: [{ item_id: item.id, qty }], payments: [{ method: 'cash', amount: item.price * qty * 1 }], ...extra }, when);
  const back = (bill, qty, condition, when = D1) => r.createReturn(db, { client_key: key(), bill_id: bill.id, reason: 'x', late_ok: true,
    lines: [{ bill_line_id: bill.lines[0].id, qty, condition }], refunds: [{ method: 'cash', amount: (bill.lines[0].unit_paise * qty) / 100 }] }, when);
  return { db, kurti, saree, cost, sell, back };
};
const itemPrice = (i) => i.price_paise / 100;

test('profit on goods, worked by hand: sales before GST minus what the goods cost', () => {
  const { db, kurti, cost, sell } = setup(); kurti.price = 1050; cost(kurti, 600);
  sell(kurti, 2);                                       // revenue 2 × ₹1,000 = ₹2,000; cost 2 × ₹600 = ₹1,200
  const p = getProfit(db, RANGE);
  assert.equal(rupees(p.goods.revenue_paise), 2000);
  assert.equal(rupees(p.goods.cost_paise), 1200);
  assert.equal(rupees(p.goods.profit_paise), 800);
  assert.equal(p.goods.margin_pct, 40);
  assert.equal(p.goods.units, 2);
  assert.deepEqual(p.by_product.map((x) => [x.name, x.units, rupees(x.profit_paise), x.margin_pct]), [['Cotton kurti', 2, 800, 40]]);
});

test('a return that goes back on the shelf takes its cost back; a damaged one keeps the cost, which is the loss', () => {
  const { db, kurti, cost, sell, back } = setup(); kurti.price = 1050; cost(kurti, 600);
  const bill = sell(kurti, 3);                          // revenue 3,000, cost 1,800
  back(bill, 1, 'resalable');                           // revenue −1,000, cost −600
  let p = getProfit(db, RANGE);
  assert.deepEqual([rupees(p.goods.revenue_paise), rupees(p.goods.cost_paise), rupees(p.goods.profit_paise), p.goods.units], [2000, 1200, 800, 2]);
  back(bill, 1, 'damaged');                             // revenue −1,000, cost stays: ₹600 written off
  p = getProfit(db, RANGE);
  assert.deepEqual([rupees(p.goods.revenue_paise), rupees(p.goods.cost_paise), rupees(p.goods.profit_paise), p.goods.units], [1000, 1200, -200, 1]);
  assert.equal(p.goods.margin_pct, -20);
  assert.equal(rupees(p.written_off_paise), 600);
});

test('the cost is kept on the bill: a later supplier price changes new sales, never old ones', () => {
  const { db, kurti, cost, sell } = setup(); kurti.price = 1050; cost(kurti, 600);
  sell(kurti, 1);
  cost(kurti, 700);                                     // the next supplier bill is dearer
  sell(kurti, 1, D2);
  const p = getProfit(db, RANGE);
  assert.equal(rupees(p.goods.cost_paise), 600 + 700, 'the first sale still cost 600');
  assert.equal(rupees(p.goods.profit_paise), 2000 - 1300);
  assert.equal(getProfit(db, { from: '2026-12-16', to: '2026-12-16' }).goods.profit_paise, 40000, 'one day on its own: 1,000 − 600');
  assert.equal(getProfit(db, { from: '2026-12-17', to: '2026-12-17' }).goods.profit_paise, 30000, 'the next day: 1,000 − 700');
  assert.equal(p.attention.estimated_lines, 0);
});

test('a return is counted on the day it is made, so a later return lowers that day\'s profit, not the day of the sale', () => {
  const { db, kurti, cost, sell, back } = setup(); kurti.price = 1050; cost(kurti, 600);
  const bill = sell(kurti, 1);
  back(bill, 1, 'resalable', D3);
  assert.equal(getProfit(db, { from: '2026-12-16', to: '2026-12-16' }).goods.profit_paise, 40000);
  assert.equal(getProfit(db, { from: '2026-12-20', to: '2026-12-20' }).goods.profit_paise, -40000);
  assert.equal(getProfit(db, RANGE).goods.profit_paise, 0, 'over the whole month it nets to nothing');
});

test('stitching and embroidery are income, never profit; they do not touch the goods figures', () => {
  const { db, kurti, cost, sell } = setup(); kurti.price = 1050; cost(kurti, 600);
  sell(kurti, 1, D1, { service_lines: [{ name: 'Blouse stitching', price: 800, gst_rate: 5, hsn: '9988' }], payments: [{ method: 'cash', amount: 1850 }] });
  const bill = db.prepare('select id from bills').get();
  const svcTaxable = db.prepare('select taxable_paise as t from bill_lines where item_id is null and bill_id = ?').get(bill.id).t;
  const p = getProfit(db, RANGE);
  assert.equal(p.work_income_paise, svcTaxable);
  assert.ok(svcTaxable > 70000 && svcTaxable < 80000, 'about ₹761.90 before GST');
  assert.equal(rupees(p.goods.profit_paise), 400);
});

test('goods sold with no cost recorded are kept out of the profit and reported on their own, so a missing cost never flatters profit', () => {
  const { db, kurti, saree, cost, sell, back } = setup(); kurti.price = 1050; saree.price = 8400; cost(kurti, 600);   // the saree has no cost yet
  sell(kurti, 1);
  const bill = sell(saree, 1);
  let p = getProfit(db, RANGE);
  assert.deepEqual([rupees(p.goods.revenue_paise), rupees(p.goods.cost_paise), rupees(p.goods.profit_paise), p.goods.units], [1000, 600, 400, 1], 'only the kurti counts');
  assert.equal(p.goods.margin_pct, 40, 'not 90%, which the saree would have made it');
  assert.equal(rupees(p.attention.revenue_without_cost_paise), 8000);
  assert.deepEqual(p.attention.products_without_cost, ['Silk saree']);
  assert.equal(p.attention.units_without_cost, 1);
  assert.equal(p.by_product.some((x) => x.name === 'Silk saree'), false);
  back(bill, 1, 'resalable');
  p = getProfit(db, RANGE);
  assert.equal(p.attention.revenue_without_cost_paise, 0, 'returned, so nothing is left unproven');
  assert.equal(rupees(p.goods.profit_paise), 400);
  // once its cost is known, the next sale counts
  cost(saree, 5000); sell(saree, 1);
  p = getProfit(db, RANGE);
  assert.equal(rupees(p.goods.profit_paise), 400 + 3000);
});

test('a bill from before costs were kept uses the cost today, and says it is an estimate', () => {
  const { db, kurti, cost, sell } = setup(); kurti.price = 1050; cost(kurti, 600);
  sell(kurti, 2);
  db.prepare('update bill_lines set unit_cost_paise = null').run();                  // as bills made before this feature
  cost(kurti, 650);
  const p = getProfit(db, RANGE);
  assert.equal(rupees(p.goods.cost_paise), 1300);
  assert.equal(p.attention.estimated_lines, 1);
});

test('cancelled bills are left out, other periods are left out, and the rows add up to the totals', () => {
  const { db, kurti, saree, cost, sell } = setup(); kurti.price = 1050; saree.price = 8400; cost(kurti, 600); cost(saree, 5000);
  const gone = sell(kurti, 5);
  b.cancelBill(db, gone.id, { reason: 'mistake' });
  sell(kurti, 1); sell(saree, 1);
  sell(kurti, 4, new Date('2026-11-10T10:00:00+05:30'));                              // another month
  const p = getProfit(db, RANGE);
  assert.equal(rupees(p.goods.revenue_paise), 1000 + 8000);
  assert.equal(rupees(p.goods.cost_paise), 600 + 5000);
  assert.equal(p.by_product.reduce((a, x) => a + x.profit_paise, 0), p.goods.profit_paise);
  assert.equal(p.by_product.reduce((a, x) => a + x.revenue_paise, 0), p.goods.revenue_paise);
  assert.deepEqual(p.by_product.map((x) => x.name), ['Silk saree', 'Cotton kurti'], 'biggest profit first');
  assert.equal(p.by_product[0].margin_pct, 37.5);
});

test('a discount lowers profit, and the full report carries the profit section; an empty period is all zeros', () => {
  const { db, kurti, cost, sell } = setup(); kurti.price = 1050; cost(kurti, 600);
  b.createBill(db, { client_key: key(), lines: [{ item_id: kurti.id, qty: 1 }], discount: 105, payments: [{ method: 'cash', amount: 945 }] }, D1);   // ₹105 off → ₹900 before GST
  const p = getReport(db, RANGE, D1).profit;
  assert.equal(rupees(p.goods.revenue_paise), 900); assert.equal(rupees(p.goods.profit_paise), 300);
  const none = getProfit(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual([none.goods.revenue_paise, none.goods.cost_paise, none.goods.profit_paise, none.goods.margin_pct, none.by_product.length], [0, 0, 0, null, 0]);
});

test('the profit CSV carries every costed product, the totals and the warnings, and says what it leaves out', () => {
  const { db, kurti, saree, cost, sell } = setup(); kurti.price = 1050; saree.price = 8400; cost(kurti, 600);
  sell(kurti, 2); sell(saree, 1);
  const csv = profitCsv(db, RANGE);
  assert.match(csv, /"Cotton kurti",2,2000\.00,1200\.00,800\.00,40,/);
  assert.doesNotMatch(csv, /"Silk saree",1/, 'a product with no cost is not in the profit table');
  assert.match(csv, /"Total",2,2000\.00,1200\.00,800\.00,40,/);
  assert.match(csv, /before rent, salaries, tailor and material costs/);
  assert.match(csv, /Sales with no cost recorded \(NOT counted.*8000\.00/);
});
