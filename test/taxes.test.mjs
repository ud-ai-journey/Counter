import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { migrate } from '../dbcore.mjs';
import { createApi } from '../app.mjs';
import { createBill, getBill, saveSettings } from '../billing.mjs';
import { createOrder, deliverOrder, setStatus } from '../orders.mjs';
import * as taxes from '../taxes.mjs';
import { oldShopDb, history } from './helpers/old-db.mjs';

const shop = () => { const db = openDb(':memory:'); return { db, api: createApi(db) }; };
const CLOTHES = { name: 'Clothes by price', slabs: [{ up_to: 2500, rate: 5 }, { up_to: null, rate: 18 }] };
const bill = (db, key, lines, extra = {}) => createBill(db, { client_key: key, lines, payments: [], customer: { mobile: '9848012345' }, ...extra });

test('a shop that touches nothing: products keep their fixed rate and old rates', () => {
  const { db, api } = shop();
  const [k] = api.createProduct({ name: 'Kurti', gst_rate: 12, variants: [{ size: 'M', price: 3000, qty: 5 }] });
  assert.equal(k.gst_mode, 'fixed');
  assert.equal(bill(db, 'a', [{ item_id: k.id, qty: 1 }]).lines[0].gst_rate, 12);
  assert.equal(taxes.getServiceRates(db).every((r) => r.gst_rate === 5 && r.sac === '9988'), true);
});

test('slab edges, worked by hand: exactly at the limit is the lower rate, one paisa over is the higher', () => {
  assert.equal(taxes.rateForPrice([{ up_to_paise: 250000, rate: 5 }, { up_to_paise: null, rate: 18 }], 250000), 5);
  assert.equal(taxes.rateForPrice([{ up_to_paise: 250000, rate: 5 }, { up_to_paise: null, rate: 18 }], 250001), 18);
  assert.equal(taxes.rateForPrice([{ up_to_paise: 250000, rate: 5 }, { up_to_paise: null, rate: 18 }], 1), 5);
  const { db, api } = shop();
  const rule = taxes.saveRule(db, null, CLOTHES); taxes.setDefaultRule(db, rule.id);
  const made = api.createProduct({ name: 'Kurti', category: 'Kurti', variants: [{ size: 'M', price: 2500, qty: 3 }, { size: 'L', price: 2500.01, qty: 3 }, { size: 'S', price: 999, qty: 3 }] });
  assert.ok(made.every((m) => m.gst_mode === 'rule'), 'with steps set up and no fixed rate typed, new products follow the steps');
  const [m, l, s] = made;
  // different sizes of one product fall in different steps
  const b = bill(db, 'x', [{ item_id: m.id, qty: 1 }, { item_id: l.id, qty: 1 }, { item_id: s.id, qty: 1 }]);
  assert.deepEqual(b.lines.map((x) => x.gst_rate), [5, 18, 5]);
});

test('a bill discount is shared first, the slab comes from the shelf price, and the tax comes out as worked by hand', () => {
  const { db, api } = shop();
  taxes.setDefaultRule(db, taxes.saveRule(db, null, CLOTHES).id);
  const [a, b] = api.createProduct({ name: 'K', category: 'Kurti', variants: [{ size: 'M', price: 2500, qty: 3 }, { size: 'L', price: 2500.01, qty: 3 }] });
  const r = bill(db, 'd', [{ item_id: a.id, qty: 1 }, { item_id: b.id, qty: 1 }], { discount: 100 });
  // gross 500001; discount 10000 shared 5000 + 5000; nets 245000 (5%) and 245001 (18%) even though the discount takes the second under 2,500
  assert.deepEqual(r.lines.map((x) => [x.gross_paise, x.gst_rate, x.taxable_paise, x.cgst_paise, x.sgst_paise]), [[245000, 5, 233333, 5833, 5834], [245001, 18, 207628, 18686, 18687]]);
  assert.equal(r.total_paise, 490001);
  assert.equal(r.taxable_paise + r.cgst_paise + r.sgst_paise, 490001);
  // out of state: all IGST, same rates
  const i = bill(db, 'e', [{ item_id: a.id, qty: 1 }, { item_id: b.id, qty: 1 }], { discount: 100, interstate: true });
  assert.deepEqual(i.lines.map((x) => [x.igst_paise, x.cgst_paise]), [[11667, 0], [37373, 0]]);
});

test('a category can have its own steps; a product can keep a fixed rate; the shop default is the fallback', () => {
  const { db, api } = shop();
  const clothes = taxes.saveRule(db, null, CLOTHES);
  const acc = taxes.saveRule(db, null, { name: 'Accessories', slabs: [{ up_to: null, rate: 12 }] });
  taxes.setDefaultRule(db, clothes.id);
  const cat = api.createProduct({ name: 'Bangle', category: 'Accessories', variants: [{ price: 100, qty: 1 }] })[0];
  taxes.setCategoryRule(db, cat.category_id, acc.id);
  const bangle2 = api.createProduct({ name: 'Bangle 2', category: 'Accessories', variants: [{ size: 'a', price: 100, qty: 1 }] })[0];
  const fixed = api.createProduct({ name: 'Fixed', category: 'Kurti', gst_rate: 12, variants: [{ price: 5000, qty: 1 }] })[0];
  const dress = api.createProduct({ name: 'Dress', category: 'Dress', variants: [{ price: 5000, qty: 1 }] })[0];
  const rates = (it) => bill(db, 'k' + it.id, [{ item_id: it.id, qty: 1 }]).lines[0].gst_rate;
  assert.deepEqual([rates(bangle2), rates(fixed), rates(dress)], [12, 12, 18]);
  assert.equal(fixed.gst_mode, 'fixed');
  // flip a product to follow the steps, then back
  api.updateProduct(fixed.product_id, { gst_mode: 'rule' });
  assert.equal(bill(db, 'again', [{ item_id: fixed.id, qty: 1 }]).lines[0].gst_rate, 18);
  assert.throws(() => api.updateProduct(fixed.product_id, { gst_mode: 'maybe' }), /fixed or by price/);
  assert.ok(cat);
});

test('changing the rules later never changes an invoice already made, a credit note, or the totals', () => {
  const { db, api } = shop();
  const rule = taxes.saveRule(db, null, CLOTHES); taxes.setDefaultRule(db, rule.id);
  const [k] = api.createProduct({ name: 'K', category: 'Kurti', variants: [{ size: 'M', price: 2600, qty: 5 }] });
  const before = bill(db, 'old', [{ item_id: k.id, qty: 1 }]);
  taxes.saveRule(db, rule.id, { name: 'Clothes by price', slabs: [{ up_to: 1000, rate: 0 }, { up_to: null, rate: 28 }] });
  api.setPrice(k.id, { price: 100 });
  const { warnings, ...saved } = before; assert.deepEqual(getBill(db, before.id), saved);
  assert.equal(before.lines[0].gst_rate, 18);
  assert.equal(bill(db, 'new', [{ item_id: k.id, qty: 1 }]).lines[0].gst_rate, 0);
});

test('rules are checked: steps in order, the last one open, rates 0 to 100; and no rule means no steps', () => {
  const { db } = shop();
  const bad = (slabs, re) => assert.throws(() => taxes.saveRule(db, null, { name: 'x', slabs }), re);
  bad([], /1 to 8/); bad([{ up_to: 100, rate: 5 }], /last step/); bad([{ up_to: null, rate: 5 }, { up_to: null, rate: 6 }], /last step|limit/);
  bad([{ up_to: 500, rate: 5 }, { up_to: 400, rate: 12 }, { up_to: null, rate: 18 }], /higher than the one before/);
  bad([{ up_to: 500, rate: 101 }, { up_to: null, rate: 18 }], /0 and 100/);
  assert.throws(() => taxes.saveRule(db, null, { name: '', slabs: CLOTHES.slabs }), /name/);
  assert.throws(() => taxes.setDefaultRule(db, 999), /not found/);
  const r = taxes.saveRule(db, null, CLOTHES);
  assert.throws(() => taxes.saveRule(db, null, CLOTHES), /already used/);
  taxes.setDefaultRule(db, r.id); taxes.setDefaultRule(db, null);
  assert.equal(taxes.ruleFor(db, null), null);
});

test('stitching, embroidery, alteration and other work each have their own GST and SAC code, and an order uses the rate for each line', () => {
  const { db } = shop();
  taxes.saveServiceRates(db, { stitching: { gst_rate: 5, sac: '998821' }, embroidery: { gst_rate: 12, sac: '9988' }, alteration: { gst_rate: 18, sac: '999799' } });
  const o = createOrder(db, { client_key: 'o1', customer: { mobile: '9848012345', name: 'L' }, due_date: '2099-01-01', lines: [
    { kind: 'stitching', garment: 'Blouse', price: 1050 }, { kind: 'embroidery', garment: 'Blouse', price: 1120 }, { kind: 'alteration', garment: 'Kurti', price: 118 }, { kind: 'other', garment: 'Saree fall', price: 105 }] });
  assert.deepEqual(o.lines.map((l) => l.gst_rate), [5, 12, 18, 5]);
  setStatus(db, o.id, { status: 'ready' });
  const done = deliverOrder(db, o.id, { payments: [{ method: 'cash', amount: 2393 }] });
  const b = getBill(db, done.bill.id);
  assert.deepEqual(b.lines.map((l) => [l.gst_rate, l.hsn, l.taxable_paise]), [[5, '998821', 100000], [12, '9988', 100000], [18, '999799', 10000], [5, '9988', 10000]]);
  // the old single box still sets every kind at once
  saveSettings(db, { service_gst_rate: 18, service_hsn: '9954' });
  assert.ok(taxes.getServiceRates(db).every((r) => r.gst_rate === 18 && r.sac === '9954'));
  assert.throws(() => taxes.saveServiceRates(db, { stitching: { gst_rate: 200, sac: '' } }), /0 and 100/);
  assert.throws(() => taxes.saveServiceRates(db, { stitching: { gst_rate: 5, sac: 'abc' } }), /SAC/);
});

test('bulk prices: every size of a product at once; a category up or down by a percentage', () => {
  const { db, api } = shop();
  const [a, b] = api.createProduct({ name: 'K', category: 'Kurti', variants: [{ size: 'M', price: 999, qty: 1 }, { size: 'L', price: 1199, qty: 1 }] });
  const [d] = api.createProduct({ name: 'D', category: 'Dress', variants: [{ price: 2000, qty: 1 }] });
  assert.equal(taxes.raiseCategoryPrices(db, a.category_id, 10).changed, 2);
  assert.deepEqual([a, b, d].map((x) => db.prepare('select price_paise from items where id = ?').get(x.id).price_paise), [109900, 131900, 200000]);
  taxes.raiseCategoryPrices(db, a.category_id, -10);
  assert.equal(db.prepare('select price_paise from items where id = ?').get(a.id).price_paise, 98900);
  assert.throws(() => taxes.raiseCategoryPrices(db, a.category_id, 0), /percentage/); assert.throws(() => taxes.raiseCategoryPrices(db, a.category_id, 500), /percentage/);
  assert.equal(taxes.setProductPrices(db, a.product_id, { price: 1500 }).changed, 2);
  assert.deepEqual([a, b].map((x) => db.prepare('select price_paise from items where id = ?').get(x.id).price_paise), [150000, 150000]);
  assert.throws(() => taxes.setProductPrices(db, a.product_id, { price: '' }), /price/); assert.throws(() => taxes.setProductPrices(db, 999, { price: 5 }), /not found/);
});

test('an old database upgrades with every product fixed, every kind of work at the old rate, no rule set, and no invoice changed', () => {
  const db = oldShopDb(); db.prepare("update settings set value = '12' where key = 'service_gst_rate'").run();
  const before = history(db); migrate(db);
  assert.deepEqual(history(db), before);
  assert.ok(db.prepare('select gst_mode from products').all().every((p) => p.gst_mode === 'fixed'));
  assert.ok(taxes.getServiceRates(db).every((r) => r.gst_rate === 12));
  assert.equal(taxes.getTax(db).default_rule_id, null); assert.equal(taxes.listRules(db).length, 0);
  const api = createApi(db);
  const [n] = api.createProduct({ name: 'New', variants: [{ price: 5000, qty: 1 }] });
  assert.equal(n.gst_mode, 'fixed');
});
