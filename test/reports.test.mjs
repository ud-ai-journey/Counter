import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as b from '../billing.mjs';
import * as p from '../purchasing.mjs';
import * as r from '../returns.mjs';
import * as o from '../orders.mjs';
import * as rep from '../reports.mjs';

const at = (s) => new Date(s + '+05:30');
let n = 0;
const key = () => `k${++n}`;

// A small shop's December, with every figure worked out by hand (all money in paise).
function december() {
  const db = openDb(':memory:');
  const api = createApi(db);
  b.saveSettings(db, { shop_name: 'Sri Lakshmi Boutique', gstin: '36ABCDE1234F1Z5' });
  const mk = (name, category, hsn, rate, price, kind) => api.createProduct({ name, category, hsn, gst_rate: rate, kind, no_stock: true, variants: [{ size: kind === 'piece' ? '' : 'M', price }] })[0];
  const kurti = mk('Cotton kurti', 'Kurti', '6104', 5, 1050, 'variant');
  const lehenga = mk('Bridal lehenga', 'Lehenga', '6204', 12, 3000, 'variant');
  const saree = mk('Silk saree', 'Saree', '5007', 5, 12000, 'piece');

  const sup = p.createSupplier(db, { name: 'Surat Textiles', gstin: '24ABCDE1234F1Z5' });
  p.createPurchase(db, { client_key: key(), supplier_id: sup.id, bill_no: 'S-1', bill_date: '2026-12-05', lines: [
    { item_id: kurti.id, qty: 20, cost: 500 }, { item_id: lehenga.id, qty: 5, cost: 2000 }, { item_id: saree.id, qty: 1, cost: 8000 }] }, at('2026-12-05T11:00:00'));
  p.paySupplier(db, sup.id, { method: 'bank', amount: 5000 }, at('2026-12-06T11:00:00'));

  const sell = (when, item, qty, extra) => b.createBill(db, { client_key: key(), lines: [{ item_id: item.id, qty }], ...extra }, at(when));
  const A = { mobile: '9848012345', name: 'Lakshmi' }, B = { mobile: '9000000001', name: 'Priya' };
  const b1 = sell('2026-12-10T10:00:00', kurti, 2, { customer: A, payments: [{ method: 'cash', amount: 2100 }] });
  sell('2026-12-10T15:00:00', lehenga, 1, { payments: [{ method: 'upi', amount: 3000 }] });
  sell('2026-12-11T00:30:00', kurti, 1, { customer: B, payments: [{ method: 'cash', amount: 500 }] });     // 12:30 am IST, still 10 Dec in UTC
  sell('2026-12-12T11:00:00', saree, 1, { discount: 1000, payments: [{ method: 'upi', amount: 11000 }] });
  const b5 = sell('2026-12-12T16:00:00', kurti, 1, { customer: A });
  b.cancelBill(db, b5.id, { reason: 'Changed mind' });
  r.createReturn(db, { client_key: key(), bill_id: b1.id, reason: 'Size', lines: [{ bill_line_id: b1.lines[0].id, qty: 1, condition: 'resalable' }],
    refunds: [{ method: 'cash', amount: 1050 }] }, at('2026-12-13T12:00:00'));
  return { db, api, kurti, lehenga, saree, b1 };
}
const RANGE = { from: '2026-12-01', to: '2026-12-15' };
const NOW = at('2026-12-21T10:00:00');

test('sales: bills, discounts, cancelled bills and returns', () => {
  const { db } = december();
  const s = rep.getReport(db, RANGE, NOW).sales;
  assert.equal(s.bills, 4);
  assert.equal(s.cancelled_bills, 1);
  assert.equal(s.gross_paise, 1815000);
  assert.equal(s.discount_paise, 100000);
  assert.equal(s.sales_paise, 1715000);
  assert.equal(s.returns, 1);
  assert.equal(s.returns_paise, 105000);
  assert.equal(s.net_sales_paise, 1610000);
});

test('GST by rate: sales less credit notes, split into CGST and SGST', () => {
  const { db } = december();
  const g = rep.getReport(db, RANGE, NOW).gst;
  const five = g.output_by_rate.find((x) => x.rate === 5), twelve = g.output_by_rate.find((x) => x.rate === 12);
  assert.deepEqual(five, { rate: 5, taxable_paise: 1247619, cgst_paise: 31190, sgst_paise: 31191, igst_paise: 0, amount_paise: 1310000 });
  assert.deepEqual(twelve, { rate: 12, taxable_paise: 267857, cgst_paise: 16071, sgst_paise: 16072, igst_paise: 0, amount_paise: 300000 });
  assert.equal(g.output_total.taxable_paise, 1515476);
  assert.equal(g.output_tax_paise, 94524);
  // the invariant that matters: taxable + tax must equal what was actually sold
  assert.equal(g.output_total.taxable_paise + g.output_tax_paise, g.output_total.amount_paise);
  assert.equal(g.output_total.amount_paise, rep.getReport(db, RANGE, NOW).sales.net_sales_paise);
});

test('GST on purchases (input tax) and the net position', () => {
  const { db } = december();
  const g = rep.getReport(db, RANGE, NOW).gst;
  assert.deepEqual(g.purchases, { bills: 1, taxable_paise: 2800000, gst_paise: 210000, adjustment_paise: 0, total_paise: 3010000 });
  assert.deepEqual(g.input_by_rate, [{ rate: 5, taxable_paise: 1800000, gst_paise: 90000 }, { rate: 12, taxable_paise: 1000000, gst_paise: 120000 }]);
  assert.equal(g.input_tax_paise, 210000);
  assert.equal(g.net_payable_paise, 94524 - 210000); // input tax is bigger: a credit, shown as negative
});

test('HSN summary nets returns off quantity and value', () => {
  const { db } = december();
  const h = Object.fromEntries(rep.getReport(db, RANGE, NOW).gst.hsn.map((x) => [x.hsn, x]));
  assert.equal(h['6104'].qty, 2);                 // 3 sold, 1 returned
  assert.equal(h['6104'].taxable_paise, 200000);
  assert.equal(h['5007'].taxable_paise, 1047619); // the discounted saree: 11000 inclusive at 5%
  assert.equal(h['6204'].rate, 12);
});

test('a sale at 12:30 am Indian time belongs to that day, not the day before', () => {
  const { db } = december();
  const only11 = rep.getReport(db, { from: '2026-12-11', to: '2026-12-11' }, NOW).sales;
  assert.equal(only11.bills, 1);
  assert.equal(only11.sales_paise, 105000);
  assert.equal(rep.getReport(db, { from: '2026-12-10', to: '2026-12-10' }, NOW).sales.bills, 2);
});

test('daily totals add up to net sales, with the return on its own day', () => {
  const { db } = december();
  const rp = rep.getReport(db, RANGE, NOW);
  assert.deepEqual(rp.daily, [
    { date: '2026-12-10', net_sales_paise: 510000, bills: 2 }, { date: '2026-12-11', net_sales_paise: 105000, bills: 1 },
    { date: '2026-12-12', net_sales_paise: 1100000, bills: 1 }, { date: '2026-12-13', net_sales_paise: -105000, bills: 0 }]);
  assert.equal(rp.daily.reduce((a, d) => a + d.net_sales_paise, 0), rp.sales.net_sales_paise);
});

test('money in and out, by method', () => {
  const { db } = december();
  const m = Object.fromEntries(rep.getReport(db, RANGE, NOW).money.map((x) => [x.method, x]));
  assert.equal(m.cash.received_paise, 260000);          // 2100 + 500
  assert.equal(m.cash.refunded_paise, 105000);
  assert.equal(m.upi.received_paise, 1400000);          // 3000 + 11000
  assert.equal(m.bank.paid_to_suppliers_paise, 500000);
});

test('best sellers and categories are net of returns', () => {
  const { db } = december();
  const rp = rep.getReport(db, RANGE, NOW);
  assert.deepEqual(rp.top.map((t) => [t.name, t.qty, t.amount_paise]), [['Silk saree', 1, 1100000], ['Bridal lehenga', 1, 300000], ['Cotton kurti', 2, 210000]]);
  assert.deepEqual(rp.categories.map((c) => c.category), ['Saree', 'Lehenga', 'Kurti']);
});

test('stock value, and what is owed to and by the shop', () => {
  const { db } = december();
  const rp = rep.getReport(db, RANGE, NOW);
  assert.equal(rp.stock.units, 22);                      // 18 kurtis + 4 lehengas; the sold saree is not stock
  assert.equal(rp.stock.retail_paise, 3090000);
  assert.equal(rp.stock.cost_paise, 1700000);
  assert.equal(rp.dues.customers_owe_paise, 55000);      // Priya paid 500 of 1050
  assert.equal(rp.dues.customers_owing, 1);
  assert.equal(rp.dues.owed_to_suppliers_paise, 2510000); // 30100 bill less 5000 paid
});

test('damaged returns are listed, and stock needing attention is flagged', () => {
  const { db, kurti } = december();
  const bill = b.createBill(db, { client_key: key(), customer: { mobile: '9111111111' }, lines: [{ item_id: kurti.id, qty: 1 }], payments: [{ method: 'cash', amount: 1050 }] }, at('2026-12-14T10:00:00'));
  r.createReturn(db, { client_key: key(), bill_id: bill.id, reason: 'Torn', lines: [{ bill_line_id: bill.lines[0].id, qty: 1, condition: 'damaged' }] }, at('2026-12-14T11:00:00'));
  db.prepare('update items set qty = -2 where id = ?').run(kurti.id);
  const rp = rep.getReport(db, RANGE, NOW);
  assert.deepEqual(rp.damaged.map((d) => [d.name, d.qty, d.amount_paise]), [['Cotton kurti', 1, 105000]]);
  assert.equal(rp.stock.attention[0].qty, -2);
});

test('open stitching orders, overdue ones, and advances held', () => {
  const { db } = december();
  o.createOrder(db, { client_key: key(), customer: { mobile: '9222222222', name: 'Sita' }, due_date: '2026-12-20',
    lines: [{ garment: 'Blouse', price: 800 }], payments: [{ method: 'cash', amount: 500 }] }, at('2026-12-16T10:00:00'));
  const s = rep.getReport(db, RANGE, NOW).stitching;
  assert.deepEqual(s.open, [{ status: 'received', orders: 1, value_paise: 80000 }]);
  assert.equal(s.overdue, 1);                  // due 20 Dec, today is 21 Dec in this test
  assert.equal(s.advances_held_paise, 50000);
  assert.equal(rep.getReport(db, RANGE, at('2026-12-18T10:00:00')).stitching.overdue, 0);
});

test('a bad period is refused', () => {
  assert.throws(() => rep.parseRange('2026-12-10', '2026-12-01'), /after the end/);
  assert.throws(() => rep.parseRange('', '2026-12-01'), /Choose a start/);
  assert.throws(() => rep.parseRange('2026-02-30', '2026-03-01'), /Choose a start/);
  assert.throws(() => rep.parseRange('2020-01-01', '2026-01-01'), /up to about a year/);
});

test('sales register lists invoices, cancelled ones at zero, and credit notes as negatives', () => {
  const { db } = december();
  const lines = rep.salesRegisterCsv(db, RANGE).trim().split('\r\n');
  assert.equal(lines[0], '"Date","Type","Number","Against invoice","Customer","Mobile","Status","Taxable value","CGST","SGST","IGST","Total"');
  assert.equal(lines.length, 1 + 5 + 1);        // 5 invoices (one cancelled) + 1 credit note
  assert.ok(lines.some((l) => l.includes('"Cancelled",0.00,0.00,0.00,0.00,0.00')));
  const cn = lines.find((l) => l.includes('"Credit note"'));
  assert.ok(cn.endsWith(',-1000.00,-25.00,-25.00,0.00,-1050.00'));
});

test('a name that looks like a spreadsheet formula is defused in the CSV', () => {
  const { db, kurti } = december();
  b.createBill(db, { client_key: key(), customer: { mobile: '9333333333', name: '=HYPERLINK("http://evil")' }, lines: [{ item_id: kurti.id, qty: 1 }],
    payments: [{ method: 'cash', amount: 1050 }] }, at('2026-12-14T10:00:00'));
  const csv = rep.salesRegisterCsv(db, RANGE);
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`));
  assert.ok(!csv.includes(',"=HYPERLINK'));
});

test('purchase register and GST summary downloads', () => {
  const { db } = december();
  const pr = rep.purchaseRegisterCsv(db, RANGE).trim().split('\r\n');
  assert.equal(pr[1], '"2026-12-05","Surat Textiles","24ABCDE1234F1Z5","S-1","Active",28000.00,2100.00,0.00,30100.00');
  const gst = rep.gstSummaryCsv(db, RANGE, NOW);
  assert.ok(gst.includes('"Sri Lakshmi Boutique"'));
  assert.ok(gst.includes('Not a GST return'));
  assert.ok(gst.includes('"Input tax exceeds output tax by",1154.76'));
});
