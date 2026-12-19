import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/barcode.js';
import '../public/labelengine.js';
const L = globalThis.TilloLabels;
const measure = (text, f, bold) => Math.round([...String(text)].length * f * (bold ? 0.58 : 0.52)); // a stand-in for the browser's text measuring
const data = { shop: 'Tara By Triveni', name: 'Cotton kurti', size: 'M', colour: 'Blue', sku: 'KUR-0012-M-BLU', price: 999, barcode: '10000001', logo: null };

test('profiles and templates are cleaned: numbers kept inside sensible limits, unknown words replaced, nothing missing', () => {
  const p = L.cleanProfile({ dpi: 600, width_mm: 5000, across: 9, rotation: 45, media: 'laser', offset_x_mm: -99, name: 'x'.repeat(200) });
  assert.deepEqual([p.dpi, p.width_mm, p.across, p.rotation, p.media, p.offset_x_mm, p.name.length], [203, 118, 3, 0, 'gap', -10, 60]);
  assert.deepEqual(L.cleanProfile({ dpi: 300 }).dpi, 300);
  const t = L.cleanTemplate({ price: { size: 'XL', box: 'glitter' }, barcode: { module: 99, height_mm: 1 } });
  assert.deepEqual([t.price.size, t.price.box, t.barcode.module, t.barcode.height_mm], ['L', 'none', 6, 4]);
  const c = L.cleanConfig({}); assert.equal(c.profiles.length, 4); assert.equal(c.templates.length, 4); assert.equal(c.part_size, 250); assert.equal(c.receipt.width_mm, 72);
  assert.equal(L.cleanConfig({ part_size: 99999 }).part_size, 1000);
});

test('the ready-made 50 x 30 label: everything in whole dots, inside the label, the barcode on whole-dot bars and centred', () => {
  const lab = L.layoutLabel(L.PROFILE, L.TEMPLATE, data, measure);
  assert.deepEqual([lab.w, lab.h], [400, 240]);                         // 50 mm and 30 mm at 8 dots a millimetre
  assert.deepEqual(lab.warnings, []);
  for (const it of lab.items) { assert.ok(Number.isInteger(it.x) && Number.isInteger(it.y) && Number.isInteger(it.w) && Number.isInteger(it.h), it.type); assert.ok(it.x >= 0 && it.x + it.w <= lab.w, `${it.type} inside across`); assert.ok(it.y >= 0 && it.y + it.h <= lab.h, `${it.type} inside down`); }
  const bc = lab.items.find((i) => i.type === 'barcode');
  assert.ok(bc.bars.every((b) => b.w % 2 === 0 && b.x % 2 === 0), 'whole dots at 2 per bar');
  assert.ok(bc.h === 64 && bc.y + bc.h <= lab.h, '8 mm of bars = 64 dots');
  assert.equal(Math.abs(bc.x - (400 - bc.x - bc.w)) <= 1, true, 'centred');
  assert.ok(bc.bars[0].x >= 20 && bc.w - (bc.bars.at(-1).x + bc.bars.at(-1).w) >= 20, 'a quiet zone of 10 modules (20 dots) either side of the bars');
  const texts = lab.items.filter((i) => i.type === 'text').map((i) => i.text);
  assert.deepEqual(texts, ['Tara By Triveni', 'Cotton kurti', 'M · Blue', '₹999', '10000001']);
  assert.equal(L.layoutLabel({ ...L.PROFILE, dpi: 300 }, L.TEMPLATE, data, measure).w, Math.round((50 * 300) / 25.4));
});

test('turning things on and off, and every template gives a label inside its sheet', () => {
  const off = L.layoutLabel(L.PROFILE, { ...L.TEMPLATE, shop: { on: false }, barcode: { on: false }, price: { on: false }, variant: { on: false } }, data, measure);
  assert.deepEqual(off.items.filter((i) => i.type === 'text').map((i) => i.text), ['Cotton kurti']);
  for (const r of L.READY) { const lab = L.layoutLabel(r.profile, r.template, data, measure); assert.deepEqual(lab.warnings, [], r.template.name); assert.deepEqual(L.checkSetup(r.profile, r.template, lab), [], r.template.name); }
  assert.equal(L.READY[3].profile.across, 2);
});

test('warnings: text too long, a barcode that cannot fit, bars too thin, too many things for the height, too wide for the printer', () => {
  const long = L.layoutLabel(L.PROFILE, L.TEMPLATE, { ...data, name: 'An extremely long product name that goes on and on and on forever and ever and ever and ever', shop: 'S'.repeat(80) }, measure);
  assert.ok(long.warnings.some((w) => /too long/.test(w)));
  const thin = L.layoutLabel(L.PROFILE, { ...L.TEMPLATE, barcode: { on: true, height_mm: 8, module: 1, text: true } }, data, measure);
  assert.ok(thin.warnings.some((w) => /1 dot wide/.test(w)));
  const narrow = L.layoutLabel({ ...L.PROFILE, width_mm: 25 }, { ...L.TEMPLATE, barcode: { on: true, height_mm: 8, module: 3, text: true } }, { ...data, barcode: 'KUR-0012-M-BLUE-LONG' }, measure);
  assert.ok(narrow.warnings.some((w) => /narrower|wider than the label/.test(w)));
  const tall = L.layoutLabel({ ...L.PROFILE, height_mm: 12 }, { ...L.TEMPLATE, sku: { on: true, size: 'L' } }, data, measure);
  assert.ok(tall.warnings.some((w) => /does not fit in the label height/.test(w)));
  assert.ok(L.checkSetup({ ...L.PROFILE, width_mm: 50, across: 3, hgap_mm: 5 }, L.TEMPLATE, null).some((w) => /160\.0 mm wide.*at most 108 mm/.test(w)));
  assert.ok(L.checkSetup(L.PROFILE, { ...L.TEMPLATE, barcode: { on: true, height_mm: 8, module: 1, text: true } }, null).some((w) => /at least 2 dots/.test(w)));
});

test('the logo sits at the top left and pushes the shop name to its right', () => {
  const lab = L.layoutLabel(L.PROFILE, { ...L.TEMPLATE, logo: { on: true, mm: 6, mode: 'threshold' } }, { ...data, logo: { w: 200, h: 100 } }, measure);
  const logo = lab.items.find((i) => i.type === 'logo'), shop = lab.items.find((i) => i.text === 'Tara By Triveni');
  assert.deepEqual([logo.h, logo.w], [48, 96]); assert.ok(shop.x >= logo.x + logo.w);
});

test('TSPL: the commands, in the order the printer expects, with the label size, gap, darkness, the barcode and the number of copies', () => {
  const bitmap = (it) => ({ widthBytes: Math.ceil(it.w / 8), height: it.h, bytes: new Uint8Array(Math.ceil(it.w / 8) * it.h).fill(0xff) });
  const out = new TextDecoder('latin1').decode(L.tspl(L.PROFILE, L.TEMPLATE, [{ data, copies: 2 }], measure, bitmap));
  const lines = out.split('\r\n').filter((l) => /^[A-Z]/.test(l) && !l.startsWith('BITMAP') || false).map((l) => l.replace(/[^\x20-\x7e]/g, ''));
  assert.deepEqual(lines.slice(0, 7), ['SIZE 50 mm,30 mm', 'GAP 3 mm,0 mm', 'DIRECTION 0', 'REFERENCE 0,0', 'DENSITY 8', 'SPEED 4', 'CLS']);
  assert.ok(/BARCODE \d+,\d+,"128",64,0,0,2,4,"10000001"/.test(out), 'native Code 128 with the bar width in dots');
  assert.equal((out.match(/PRINT 1,1/g) || []).length, 2, 'one row per label');
  assert.ok(/BITMAP \d+,\d+,\d+,\d+,0,/.test(out), 'text goes as a picture, so Telugu prints');
  assert.equal((out.match(/CLS/g) || []).length, 2);
  // black marks, continuous, upside-down, EAN-13
  assert.match(new TextDecoder('latin1').decode(L.tspl({ ...L.PROFILE, media: 'blackmark', gap_mm: 2 }, L.TEMPLATE, [{ data }], measure, bitmap)), /BLINE 2 mm,0 mm/);
  assert.match(new TextDecoder('latin1').decode(L.tspl({ ...L.PROFILE, media: 'continuous' }, L.TEMPLATE, [{ data }], measure, bitmap)), /GAP 0 mm,0 mm/);
  assert.match(new TextDecoder('latin1').decode(L.tspl({ ...L.PROFILE, rotation: 180, offset_x_mm: 1, offset_y_mm: -0.5 }, L.TEMPLATE, [{ data }], measure, bitmap)), /DIRECTION 1\r\nREFERENCE 8,-4/);
  assert.match(new TextDecoder('latin1').decode(L.tspl(L.PROFILE, L.TEMPLATE, [{ data: { ...data, barcode: '4006381333931' } }], measure, bitmap)), /"EAN13"/);
});

test('TSPL two across: the sheet is the width of both labels and their gap, two labels share one PRINT, and the second is placed to the right', () => {
  const two = L.READY[3];
  const bitmap = (it) => ({ widthBytes: 1, height: 1, bytes: new Uint8Array([0xff]) });
  const out = new TextDecoder('latin1').decode(L.tspl(two.profile, two.template, [{ data, copies: 3 }], measure, bitmap));
  assert.match(out, /^SIZE 79 mm,25 mm/); assert.equal((out.match(/PRINT 1,1/g) || []).length, 2, 'three labels in rows of two: two rows');
  const xs = [...out.matchAll(/BARCODE (\d+),/g)].map((m) => Number(m[1]));
  assert.ok(xs[1] > xs[0] + 300 - 20 && xs[1] - xs[0] === 38 * 8 + 3 * 8, 'the second label is one label plus the gap to the right');
});
