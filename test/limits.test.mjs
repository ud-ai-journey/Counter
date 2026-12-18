import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';
import * as b from '../billing.mjs';
import * as r from '../returns.mjs';
import * as orders from '../orders.mjs';
import { limitsOf, checkDiscount, checkRefund } from '../limits.mjs';
import { Denied } from '../denied.mjs';
import { Denied as AuthDenied } from '../auth.mjs';

const NOW = new Date('2026-12-16T10:00:00+05:30');
const biller = { id: 7, role: 'biller' }, admin = { id: 1, role: 'admin' };
let n = 0; const key = () => `k${++n}`;

test('the limits come with safe defaults, a damaged setting falls back to them, and nothing can make "no limit" by accident', () => {
  const db = openDb(':memory:');
  assert.deepEqual(limitsOf(db), { discount_pct: 10, refund_paise: 200000, refund_day_paise: 1000000 });
  for (const junk of ['abc', '', '-5']) { db.prepare("update settings set value = ? where key = 'biller_max_discount_pct'").run(junk); assert.equal(limitsOf(db).discount_pct, 10, `"${junk}" falls back`); }
  db.prepare("update settings set value = '500' where key = 'biller_max_discount_pct'").run();
  assert.equal(limitsOf(db).discount_pct, 100, 'never more than 100%');
  db.prepare("delete from settings where key like 'biller_max_%'").run();
  assert.equal(limitsOf(db).discount_pct, 10, 'a missing setting is the default, not unlimited');
});

test('Denied is one class everywhere (the server tells a refusal from a mistake by it)', () => { assert.equal(Denied, AuthDenied); });

test('checks: admins and the app itself are never limited; billers are, to the paise', () => {
  const db = openDb(':memory:');
  for (const who of [admin, undefined, null]) { checkDiscount(db, who, 99999999, 100); checkRefund(db, who, 99999999, NOW); }
  checkDiscount(db, biller, 10000, 100000);                                              // exactly 10%
  assert.throws(() => checkDiscount(db, biller, 10001, 100000), (e) => e instanceof Denied && e.code === 'limit' && e.status === 403);
  checkDiscount(db, biller, 0, 100000);                                                  // no discount: always fine
  checkRefund(db, biller, 200000, NOW);
  assert.throws(() => checkRefund(db, biller, 200001, NOW), (e) => e.code === 'limit');
});

test('the daily refund total is per person and starts again at midnight in India', () => {
  const { db } = (() => {
    const db = openDb(':memory:'); const api = createApi(db);
    const [kurti] = api.createProduct({ name: 'Kurti', gst_rate: 5, variants: [{ size: 'M', price: 1000, qty: 50 }] });
    return { db, kurti };
  })();
  db.exec('pragma foreign_keys = off'); // the test names makers (ids 7 and 8) without creating whole user accounts
  const sell = (q, extra = {}) => b.createBill(db, { client_key: key(), lines: [{ item_id: db.prepare('select id from items').get().id, qty: q }], ...extra }, NOW);
  db.prepare("update settings set value = '1500' where key = 'biller_max_refund_day'").run();
  const bill = sell(10, { payments: [{ method: 'cash', amount: 10000 }] });
  const back = (actor, amount, when) => r.createReturn(db, { client_key: key(), bill_id: bill.id, reason: 'x', late_ok: true,
    lines: [{ bill_line_id: bill.lines[0].id, qty: 1, condition: 'resalable' }], refunds: [{ method: 'cash', amount }] }, when, actor);
  const mine = back(biller, 1000, NOW);
  db.prepare('update credit_notes set created_by = ? where id = ?').run(biller.id, mine.id);   // the server records the maker after saving
  assert.throws(() => back(biller, 1000, NOW), (e) => e.code === 'limit', 'the same person is over the day total (1,000 + 1,000 > 1,500)');
  const other = { id: 8, role: 'biller' };
  assert.ok(back(other, 1000, NOW), 'someone else has their own total');
  // the refund rows carry the real clock, so test the boundary on the check itself
  db.prepare("update refunds set at = '2026-12-15 17:00:00'").run();                              // 22:30 on the 15th in India
  checkRefund(db, biller, 150000, NOW);                                                          // yesterday's refunds do not count today
  db.prepare("update refunds set at = '2026-12-15 19:00:00'").run();                              // 00:30 on the 16th in India
  assert.throws(() => checkRefund(db, biller, 150000, NOW), (e) => e.code === 'limit');
});

test('an order delivered by a biller is held to the discount limit as well, and nothing is saved when refused', () => {
  const db = openDb(':memory:');
  const o = orders.createOrder(db, { client_key: key(), customer: { mobile: '9848012345', name: 'Lakshmi' }, due_date: '2026-12-30',
    lines: [{ garment: 'Blouse', price: 1000 }] }, NOW);
  orders.setStatus(db, o.id, { status: 'ready' });
  assert.throws(() => orders.deliverOrder(db, o.id, { discount: 500, payments: [{ method: 'cash', amount: 500 }] }, NOW, biller), (e) => e.code === 'limit');
  assert.equal(db.prepare('select status from orders where id = ?').get(o.id).status, 'ready');
  assert.equal(db.prepare('select count(*) as n from bills').get().n, 0);
  const done = orders.deliverOrder(db, o.id, { discount: 100, payments: [{ method: 'cash', amount: 900 }] }, NOW, biller);
  assert.equal(done.status, 'delivered');
});
