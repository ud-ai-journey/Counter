import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/barcode.js';
import '../public/labelengine.js';
import '../public/receipt.js';
import { validate, validateTspl, validateEscpos, kindOf } from '../tools/print-bridge/validate.mjs';
const L = globalThis.TilloLabels, R = globalThis.TilloReceipt;
const measure = (t, f) => Math.round([...String(t)].length * f * 0.55);
const bitmap = (it) => ({ widthBytes: Math.ceil(it.w / 8), height: it.h, bytes: new Uint8Array(Math.ceil(it.w / 8) * it.h).fill(0xff) });
const data = { shop: 'Shop', name: 'Cotton kurti', size: 'M', colour: 'Blue', sku: 'K-1', price: 999, barcode: '10000001', logo: null };

test('everything Tillo makes passes the bridge\'s check', () => {
  assert.equal(validateTspl(L.tspl(L.PROFILE, L.TEMPLATE, [{ data, copies: 3 }], measure, bitmap)), null);
  for (const r of L.READY) assert.equal(validateTspl(L.tspl(r.profile, r.template, [{ data, copies: 2 }], measure, bitmap)), null, r.template.name);
  assert.equal(validateTspl(L.tspl({ ...L.PROFILE, media: 'blackmark', rotation: 180 }, { ...L.TEMPLATE, price: { ...L.TEMPLATE.price, box: 'frame' } }, [{ data }], measure, bitmap)), null);
  assert.equal(validateEscpos(R.escposBytes(576, 700, (x, y) => (x + y) % 7 === 0, { cut: true, drawer: true })), null);
  assert.equal(validate('tillo-labels-part-3.prn', L.tspl(L.PROFILE, L.TEMPLATE, [{ data }], measure, bitmap)), null);
  assert.equal(validate('tillo-receipt-test.bin', R.escposBytes(576, 10, () => true)), null);
});

test('anything else is refused: other printer languages, unknown commands, pictures of the wrong size, bad names, huge files', () => {
  const enc = (s) => new TextEncoder().encode(s);
  assert.match(validateTspl(enc('^XA^FO50,50^A0N,50,50^FDHello^FS^XZ')), /ends in the middle|not a label command/);                  // ZPL
  assert.match(validateTspl(enc('SIZE 50 mm,30 mm\r\nDELETE FILE\r\n')), /not a label command Tillo makes \(DELETE\)/);
  assert.match(validateTspl(enc('\x1b%-12345X@PJL ENTER LANGUAGE=PCL\r\n')), /not a label command/);
  assert.match(validateTspl(enc('SIZE 50 mm,30 mm\r\nBITMAP 0,0,2,2,0,\xff\xff')), /not the size it says/);
  assert.match(validateTspl(enc('SIZE 50 mm,30 mm\r\nBITMAP 0,0,2,2,0,\xff\xff\xff\xff\xff\r\n')), /not the size it says/);
  assert.match(validateTspl(enc('SIZE 50 mm,30 mm\r\nPRINT 1,1')), /middle of a line/);
  assert.match(validateTspl(enc('SIZE 50 mm,30 mm; rm -rf\r\n')), /never writes/);
  assert.equal(validateTspl(enc('SIZE 50 mm,30 mm\r\nPRINT 1,1\r\n')), null);
  assert.match(validateTspl(new Uint8Array(0)), /empty/); assert.match(validateTspl(new Uint8Array(9_000_000)), /too big/);
  assert.match(validateEscpos(new Uint8Array([0x1b, 0x2a, 0, 1])), /must start with the printer reset/);
  assert.match(validateEscpos(new Uint8Array([0x1b, 0x40, 0x1b, 0x21, 0x10])), /not a receipt command/);
  assert.match(validateEscpos(new Uint8Array([0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 5, 0, 5, 0, 1, 2])), /not the size it says/);
  assert.match(validate('notes.txt', new Uint8Array([1])), /not one Tillo makes/);
  assert.equal(kindOf('tillo-labels-part-1.prn'), 'tspl'); assert.equal(kindOf('evil.prn'), null); assert.equal(kindOf('tillo-receipt-test.bin'), 'escpos');
});
