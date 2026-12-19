import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createApi } from '../server.mjs';

const fresh = () => createApi(openDb(':memory:'));

test('a product with two variants gets two unique barcodes and opening stock', () => {
  const api = fresh();
  const made = api.createProduct({ name: 'Cotton kurti', kind: 'variant', variants: [
    { size: 'M', colour: 'Blue', price: 899, qty: 5 }, { size: 'L', colour: 'Blue', price: 899, qty: 3 }] });
  assert.equal(made.length, 2);
  assert.notEqual(made[0].barcode, made[1].barcode);
  assert.equal(api.lookup(made[0].barcode).qty, 5);
});

test('a unique piece is always quantity 1, whatever is typed', () => {
  const api = fresh();
  const [saree] = api.createProduct({ name: 'Kanjivaram saree', kind: 'piece', variants: [{ colour: 'Red', price: 12000, qty: 9 }] });
  assert.equal(saree.qty, 1);
  assert.throws(() => api.adjustStock(saree.id, { delta: 1, reason: 'oops' }), /0 or 1/);
});

test('stock cannot go negative and needs a reason', () => {
  const api = fresh();
  const [k] = api.createProduct({ name: 'Kurti', variants: [{ price: 500, qty: 2 }] });
  assert.throws(() => api.adjustStock(k.id, { delta: -3, reason: 'miscount' }), /below zero/);
  assert.throws(() => api.adjustStock(k.id, { delta: -1, reason: '' }), /why/);
  assert.equal(api.adjustStock(k.id, { delta: -1, reason: 'damaged' }).qty, 1);
});

test('bad input is refused and nothing is half-saved', () => {
  const api = fresh();
  assert.throws(() => api.createProduct({ name: '', variants: [{ price: 1 }] }), /name/);
  assert.throws(() => api.createProduct({ name: 'X', variants: [{ price: 100 }, { price: -5 }] }), /Price/);
  assert.equal(api.listItems().items.length, 0);
});

test('unknown barcode is an error, not a guess', () => {
  assert.throws(() => fresh().lookup('99999999'), /No item/);
});
