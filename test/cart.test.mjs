import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/cart.js';
const C = globalThis.TilloCart;
const kurti = { id: 1, kind: 'variant', name: 'Cotton kurti', size: 'M', colour: 'Blue', price_paise: 99900, qty: 2 };
const saree = { id: 2, kind: 'piece', name: 'Silk saree', size: '', colour: 'Red', price_paise: 1200000, qty: 1 };
const goneSaree = { ...saree, id: 3, qty: 0 };

test('scanning adds a line with a message that says what was added', () => {
  const r = C.addItem([], kurti);
  assert.equal(r.kind, 'added'); assert.equal(r.text, 'Added: Cotton kurti M Blue ₹999 (×1)'); assert.deepEqual(r.cart, [{ item: kurti, qty: 1 }]);
  assert.equal(C.summary(r.cart), '1 item, ₹999');
});

test('scanning the same item again makes it ×2 (a many-of-the-same item), and warns when stock is lower than that', () => {
  let r = C.addItem([], kurti); r = C.addItem(r.cart, kurti);
  assert.equal(r.text, 'Added: Cotton kurti M Blue ₹999 (×2)'); assert.equal(r.cart.length, 1); assert.equal(r.cart[0].qty, 2); assert.equal(r.warn, '');
  r = C.addItem(r.cart, kurti);
  assert.equal(r.cart[0].qty, 3); assert.equal(r.warn, 'Only 2 in stock');
  assert.equal(C.summary(r.cart), '3 items, ₹2,997');
});

test('a one-of-a-kind piece can be added once; a second scan says it is already on the bill; a sold one is refused', () => {
  const r = C.addItem([], saree);
  const again = C.addItem(r.cart, saree);
  assert.equal(again.kind, 'already'); assert.equal(again.text, 'Already on this bill: Silk saree Red'); assert.equal(again.cart, r.cart);
  assert.equal(C.addItem([], goneSaree).kind, 'sold'); assert.deepEqual(C.addItem([], goneSaree).cart, []);
});

test('plus, minus and remove: minus at 1 removes; a piece never goes above 1; the original list is never changed', () => {
  const start = C.addItem(C.addItem([], kurti).cart, saree).cart;
  const frozen = JSON.stringify(start);
  const up = C.changeQty(start, 0, +1); assert.equal(up[0].qty, 2);
  assert.equal(C.changeQty(up, 0, -1)[0].qty, 1);
  assert.equal(C.changeQty(start, 0, -1).length, 1, 'minus at 1 removes the line');
  assert.equal(C.changeQty(start, 1, +1)[0], start[0]); assert.equal(C.changeQty(start, 1, +1)[1].qty, 1, 'a piece stays at 1');
  assert.equal(C.remove(start, 0).length, 1); assert.equal(C.remove(start, 0)[0].item.id, 2);
  assert.equal(C.changeQty(start, 7, 1), start, 'an index that is not there changes nothing');
  assert.equal(JSON.stringify(start), frozen);
  assert.equal(C.subtotal(start), 99900 + 1200000); assert.equal(C.units(up), 3);
});

test('the camera gate: a label held steady counts once, and counts again only after it left the view', () => {
  const gate = C.scanGate(900);
  assert.equal(gate('A', 0), true);
  for (let t = 100; t <= 2000; t += 100) assert.equal(gate('A', t), false, `still in view at ${t}`);   // seen every 100 ms for two seconds: one scan
  assert.equal(gate('B', 2050), true, 'a different label is a new scan');
  assert.equal(gate('A', 3200), true, 'A was out of view for over 900 ms: a second one');
  assert.equal(gate('A', 3300), false);
});
