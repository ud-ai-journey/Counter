import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as b from '../billing.mjs';
import * as r from '../returns.mjs';
import { daySales } from '../reports.mjs';

const at = (d, t = '10:00') => new Date(`${d}T${t}:00+05:30`);
const table = (book, name) => book.sheets.find((s) => s.name === name).rows;
const asObjects = (rows) => rows.slice(1).map((r) => Object.fromEntries(rows[0].map((h, i) => [h, r[i]])));

test('day sales, worked by hand: items by barcode, a discount, a cancelled bill, a return, money and what is left', () => {
  const db = openDb(':memory:');
  const api = createApi(db);
  const [m, l] = api.createProduct({ name: 'Cotton kurti', category: 'Kurti', gst_rate: 5, low_at: 2, variants: [{ size: 'M', price: 1000, qty: 3 }, { size: 'L', price: 1200, qty: 10 }] });
  // 2 x M at 1000, discount 100, paid 900 cash + 500 UPI: 500 still to pay
  const one = b.createBill(db, { client_key: 'a', lines: [{ item_id: m.id, qty: 2 }], discount: 100, customer: { mobile: '9876543210', name: 'Asha' }, payments: [{ method: 'cash', amount: 900 }, { method: 'upi', amount: 500 }] }, at('2026-12-16'));
  const two = b.createBill(db, { client_key: 'b', lines: [{ item_id: l.id, qty: 1 }], payments: [{ method: 'card', amount: 1200 }] }, at('2026-12-16', '11:00'));
  const gone = b.createBill(db, { client_key: 'c', lines: [{ item_id: l.id, qty: 1 }], payments: [{ method: 'cash', amount: 1200 }] }, at('2026-12-16', '12:00'));
  b.cancelBill(db, gone.id, { reason: 'mistake' }, at('2026-12-16', '12:05'));
  r.createReturn(db, { client_key: 'd', bill_id: two.id, reason: 'fit', late_ok: true, lines: [{ bill_line_id: two.lines[0].id, qty: 1, condition: 'resalable' }], refunds: [{ method: 'cash', amount: 1200 }] }, at('2026-12-16', '13:00'));
  // just after midnight in India: the next day, although it is still the 16th in UTC
  b.createBill(db, { client_key: 'e', lines: [{ item_id: l.id, qty: 1 }], payments: [{ method: 'cash', amount: 1200 }] }, at('2026-12-17', '00:10'));

  const book = daySales(db, { from: '2026-12-16', to: '2026-12-16' });
  const rows = asObjects(table(book, 'Items sold'));
  assert.deepEqual(rows.map((x) => [x.Type.split(' ')[0], x.Barcode, x.Qty, x.Price, x.Discount, x.Amount]), [
    ['Sale', m.barcode, 2, 1000, 100, 1900], ['Sale', l.barcode, 1, 1200, 0, 1200], ['Cancelled', l.barcode, 0, 1200, 0, 0], ['Return', l.barcode, -1, 1200, 0, -1200]]);
  const bills = asObjects(table(book, 'Bills'));
  assert.deepEqual([bills[0].Total, bills[0].Cash, bills[0].UPI, bills[0]['Still to pay'], bills[0].Customer], [1900, 900, 500, 500, 'Asha']);
  assert.deepEqual([bills[2].Status, bills[2].Total], ['Cancelled', 0]);
  const sum = table(book, 'Summary'), row = (k) => sum.find((x) => x[0] === k);
  assert.equal(row('Sales, after returns')[1], 1900);                     // 1900 + 1200 - 1200
  assert.equal(row('Pieces sold, after returns')[1], 2);
  assert.equal(row('Bills')[1], 2);
  assert.deepEqual(row('UPI').slice(1), [500, 0, 500]);
  assert.equal(row('Card')[1], 1200);
  assert.equal(row('Cash')[2], 1200);                                     // the refund
  const stock = asObjects(table(book, 'Stock position'));
  assert.deepEqual(stock.map((x) => [x.Size, x['Sold in this period'], x['Left now'], x.Status]), [['M', 2, 1, 'Low'], ['L', 0, 9, 'OK']]);
  assert.ok(table(book, 'Items sold').slice(1).every((x) => typeof x[15] === 'number'), 'money is a number in the cell');
  assert.equal(asObjects(table(daySales(db, { from: '2026-12-17', to: '2026-12-17' }), 'Items sold')).length, 1);
  assert.equal(table(daySales(db, { from: '2026-12-01', to: '2026-12-01' }), 'Items sold').length, 1, 'an empty day is just the headings');
});

import * as fflate from 'fflate';
import { skip, boot, openApp } from './helpers/browser.mjs';
globalThis.fflate = fflate;
await import('../public/xlsx.js');

test('the Reports button makes a real Excel file; a biller cannot fetch the data', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`window.__file = null; let blob; URL.createObjectURL = (b) => { blob = b; return 'blob:x'; }; HTMLAnchorElement.prototype.click = function () { const name = this.download; blob.arrayBuffer().then((a) => { window.__file = { name, bytes: Array.from(new Uint8Array(a)) }; }); }; show('reports')`);
  await page.waitFor(`document.getElementById('rpDaySales')`, 'the button');
  await page.eval(`document.getElementById('rpDaySales').click()`);
  await page.waitFor(`window.__file`, 'the download');
  const file = await page.eval(`window.__file`);
  assert.match(file.name, /^tillo-sales-\d{4}-\d{2}-\d{2}.*\.xlsx$/);
  const read = globalThis.TilloXlsx.read(new Uint8Array(file.bytes));
  assert.deepEqual(read.names, ['Items sold', 'Bills', 'Summary', 'Stock position']);
  assert.ok(read.sheets['Items sold'].some((row) => row.includes(s.item.barcode) && row.includes('Silk saree')), 'the sold item is listed with its barcode');
  const res = await fetch(`${s.base}/api/reports/day-sales?from=2026-12-01&to=2026-12-31`, { headers: { cookie: s.billerCookie } });
  assert.equal(res.status, 403);
  assert.deepEqual(page.logs, []);
  await page.close();
});
