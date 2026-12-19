import test from 'node:test';
import assert from 'node:assert/strict';
import { Code128Reader, MultiFormatReader, BarcodeFormat, DecodeHintType, RGBLuminanceSource, BinaryBitmap, HybridBinarizer } from '@zxing/library';
import '../public/barcode.js';
const B = globalThis.TilloBarcode;

// draw bars into a grey picture and let ZXing (the same reader the camera uses) read it back
function read(text, moduleDots = 3, height = 40) {
  const lay = B.layout(text, moduleDots), W = lay.dots, pix = new Uint8ClampedArray(W * height).fill(255);
  for (const bar of lay.bars) for (let y = 0; y < height; y++) for (let x = bar.x; x < bar.x + bar.w; x++) pix[y * W + x] = 0;
  const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.CODE_128, BarcodeFormat.EAN_13]]]);
  const r = new MultiFormatReader(); r.setHints(hints);
  const res = r.decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pix, W, height))));
  return { text: res.getText(), format: BarcodeFormat[res.getBarcodeFormat()] };
}

test('the Code 128 pattern table agrees, entry by entry, with the one inside the ZXing reader the camera uses; every pattern is 11 modules (the stop is 13)', () => {
  const z = Code128Reader.CODE_PATTERNS;
  assert.equal(B.PATTERNS.length, 107);
  B.PATTERNS.forEach((p, i) => { assert.deepEqual(p, [...z[i]], `pattern ${i}`); assert.equal(p.reduce((a, b) => a + b, 0), i === 106 ? 13 : 11); });
});

test('known Code 128 vectors: start code, data, checksum, stop', () => {
  // Wikipedia "PJJ123C" is subset A; ours uses B for letters, so the vectors below are worked by hand from the rules
  assert.deepEqual(B.code128Values('Hi'), [104, 40, 73, (104 + 40 * 1 + 73 * 2) % 103, 106]);               // start B, 'H'=40, 'i'=73
  assert.deepEqual(B.code128Values('1234'), [105, 12, 34, (105 + 12 + 34 * 2) % 103, 106]);                   // start C, pairs 12 34
  assert.deepEqual(B.code128Values('10000001'), [105, 10, 0, 0, 1, (105 + 10 + 0 + 0 + 4) % 103, 106]);      // Tillo's own 8-digit numbers: four pairs
  assert.deepEqual(B.code128Values('12345'), [104, 17, 99, 23, 45, (104 + 17 + 99 * 2 + 23 * 3 + 45 * 4) % 103, 106]); // odd length: first digit in B, then C
  assert.deepEqual(B.code128Values('AB12'), [104, 33, 34, 99, 12, (104 + 33 + 68 + 99 * 3 + 12 * 4) % 103, 106]);               // two digits at the end go in C
  assert.deepEqual(B.code128Values('A1B'), [104, 33, 17, 34, (104 + 33 + 34 + 34 * 3) % 103, 106]);                              // one digit between letters stays in B
  assert.deepEqual(B.code128Values('AB1234'), [104, 33, 34, 99, 12, 34, (104 + 33 + 68 + 99 * 3 + 12 * 4 + 34 * 5) % 103, 106]); // a long run switches to C
  assert.deepEqual(B.code128Values('1234AB'), [105, 12, 34, 100, 33, 34, (105 + 12 + 68 + 100 * 3 + 33 * 4 + 34 * 5) % 103, 106]);
  assert.deepEqual(B.code128Values('7'), [104, 23, (104 + 23) % 103, 106]);
  assert.throws(() => B.code128Values(''), /some text/); assert.throws(() => B.code128Values('tab\there'), /letters, digits/); assert.throws(() => B.code128Values('తెలుగు'), /letters, digits/);
  // the bar pattern ends with the 13-module stop and starts with the start code
  const w = B.code128('10000001'); assert.deepEqual(w.slice(0, 6), [2, 1, 1, 2, 3, 2]); assert.deepEqual(w.slice(-7), [2, 3, 3, 1, 1, 1, 2]);
  assert.equal(w.reduce((a, b) => a + b, 0), 11 * 6 + 13);
});

test('every kind of code reads back with the camera\'s own reader: our 8-digit numbers, odd lengths, letters, mixed, the longest sensible', () => {
  for (const t of ['10000001', '99999999', '12345', '1', '0000', 'SILK0001', 'KUR-0012-M-BLU', 'a1b2c3', '12AB3456CD', '123456789012345678', 'Hello, World!']) assert.deepEqual(read(t), { text: t, format: 'CODE_128' }, t);
  for (const n of [2, 3, 4]) assert.equal(read('10000345', n).text, '10000345');
});

test('EAN-13: check digits, the pattern, and reading back; a number with a wrong last digit is not EAN-13 and is printed as Code 128', () => {
  for (const [d12, c] of [['400638133393', 1], ['590123412345', 7], ['978020137962', 4], ['890123456789', 0], ['000000000000', 0]]) assert.equal(B.eanCheckDigit(d12), c, d12);
  assert.equal(B.ean13Valid('4006381333931'), true); assert.equal(B.ean13Valid('4006381333932'), false); assert.equal(B.ean13Valid('400638133393'), false);
  const w = B.ean13('4006381333931'); assert.equal(w.reduce((a, b) => a + b, 0), 95); assert.equal(w.length, 59);
  assert.deepEqual(w.slice(0, 3), [1, 1, 1]); assert.deepEqual(w.slice(-3), [1, 1, 1]);
  assert.deepEqual(read('4006381333931'), { text: '4006381333931', format: 'EAN_13' });
  for (const t of ['5901234123457', '9780201379624', '8901234567890']) assert.deepEqual(read(t), { text: t, format: 'EAN_13' }, t);
  assert.equal(B.kindOf('4006381333932'), 'code128'); assert.deepEqual(read('4006381333932'), { text: '4006381333932', format: 'CODE_128' });
  assert.throws(() => B.ean13('4006381333932'), /not a valid EAN-13/);
});

test('bars land on whole dots with a quiet zone of at least 10 modules each side, and nothing is scaled', () => {
  for (const text of ['10000001', 'SILK0001', '4006381333931']) for (const m of [2, 3, 4]) {
    const lay = B.layout(text, m);
    assert.ok(lay.bars.every((b) => Number.isInteger(b.x) && Number.isInteger(b.w) && b.w % m === 0 && b.x % m === 0), `${text} at ${m} dots`);
    assert.ok(lay.bars[0].x >= 10 * m, 'left quiet zone'); const last = lay.bars.at(-1); assert.ok(lay.dots - (last.x + last.w) >= 10 * m, 'right quiet zone');
    assert.equal(lay.dots, (lay.modules + 20) * m);
  }
  assert.equal(B.layout('10000001', 2, 3).bars[0].x, 20, 'asking for less than 10 modules of margin still gives 10');
  assert.throws(() => B.layout('10000001', 2.4), /whole number/);
  // 8-digit number at 2 dots: 6 symbols x 11 + 13 = 79 modules = 158 dots = 19.75 mm at 203 DPI, plus margins
  assert.equal(B.layout('10000001', 2).dots, (79 + 20) * 2);
});
