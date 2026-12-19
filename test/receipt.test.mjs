import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/barcode.js';
import '../public/receipt.js';
const R = globalThis.TilloReceipt;
const measure = (t, f, b) => Math.round([...String(t)].length * f * (b ? 0.58 : 0.52));
const invoice = { invoice_no: 'INV/26-27/00007', created_at: '2026-12-19 06:30:00', status: 'active', interstate: 0, gross_paise: 310000, discount_paise: 10000, total_paise: 300000,
  customer: { name: 'Lakshmi', mobile: '9848012345' }, shop: { shop_name: 'Tara By Triveni', address: 'Road 12, Hyderabad', phone: '98480 12345', gstin: '36ABCDE1234F1Z5' }, due_paise: 100000,
  lines: [{ name: 'Cotton kurti', descr: 'M · Blue', qty: 2, unit_paise: 105000, gross_paise: 200000, taxable_paise: 190476, cgst_paise: 4762, sgst_paise: 4762, igst_paise: 0, gst_rate: 5 },
    { name: 'తెలుగు చీర with a rather long name that must wrap onto more lines', descr: '', qty: 1, unit_paise: 100000, gross_paise: 100000, taxable_paise: 84746, cgst_paise: 7627, sgst_paise: 7627, igst_paise: 0, gst_rate: 18 }],
  payments: [{ method: 'cash', amount_paise: 200000 }], credits: [] };
const cfg = { width_mm: 72, dpi: 203, footer: 'Thank you! Visit again.', cut: true, logo: true, qr: true };
const qr = { n: 29, dark: () => false };

test('the receipt is 576 dots wide for a 72 mm print area; every line sits inside it; the cutter has paper below the last line', () => {
  const lay = R.layout(R.fromInvoice(invoice, 'https://x.example/invoice.html?t=abc'), cfg, measure, { logo: { w: 200, h: 100 }, qr });
  assert.equal(lay.w, 576);
  for (const it of lay.items) { assert.ok(Number.isInteger(it.x) && Number.isInteger(it.y), it.type); assert.ok(it.x >= 0 && it.x + (it.w ?? 0) <= 576 + 0, `${it.type} inside the width`); if (it.type === 'text') assert.ok(it.x + measure(it.text, it.font, it.bold) <= 577, `"${it.text}" fits`); }
  const texts = lay.items.filter((i) => i.type === 'text').map((i) => i.text);
  for (const w of ['Tara By Triveni', 'GSTIN 36ABCDE1234F1Z5', 'TAX INVOICE', 'INV/26-27/00007', '19/12/2026', 'Customer: Lakshmi · 9848012345', '2 x 1,050.00', '2,000.00', 'TOTAL', '₹3,000.00', 'CASH', 'BALANCE DUE', '₹1,000.00', 'GST 5% taxable', 'CGST + SGST', '47.62 + 47.62', 'Thank you! Visit again.']) assert.ok(texts.includes(w), `has ${w}`);
  assert.ok(texts.some((t) => t.includes('తెలుగు')), 'Telugu is kept as text for the browser to draw');
  assert.ok(lay.items.filter((i) => i.type === 'text' && /చీర|long name|wrap|lines/.test(i.text)).length >= 2, 'a long name wraps onto more lines');
  const qrItem = lay.items.find((i) => i.type === 'qr'); assert.ok(qrItem.w <= 232 && qrItem.w >= 150 && qrItem.w % 29 === 0, `QR about 28 mm, whole dots per module (${qrItem.w})`); assert.equal(qrItem.x, Math.round((576 - qrItem.w) / 2));
  const cut = lay.items.find((i) => i.type === 'cut'), last = lay.items.filter((i) => i.type === 'text').at(-1);
  assert.ok(cut.y - (last.y + last.font) >= 60, 'at least 7 mm of blank paper before the cut mark');
  assert.ok(lay.items.find((i) => i.type === 'logo').x > 0);
});

test('other widths and a credit note: 58 mm is narrower, the discount line appears only with a discount, IGST for out-of-state, refunds listed', () => {
  assert.equal(R.layout(R.fromInvoice(invoice, ''), { ...cfg, width_mm: 58 }, measure).w, 464);
  const noDisc = R.layout(R.fromInvoice({ ...invoice, discount_paise: 0, due_paise: 0 }, ''), cfg, measure).items.filter((i) => i.type === 'text').map((i) => i.text);
  assert.ok(!noDisc.includes('Discount') && !noDisc.includes('BALANCE DUE'));
  const inter = R.layout(R.fromInvoice({ ...invoice, interstate: 1, lines: invoice.lines.map((l) => ({ ...l, igst_paise: l.cgst_paise * 2, cgst_paise: 0, sgst_paise: 0 })) }, ''), cfg, measure).items.filter((i) => i.type === 'text').map((i) => i.text);
  assert.ok(inter.includes('IGST') && inter.includes('95.24'));
  const cn = R.fromCreditNote({ cn_no: 'CN/26-27/00001', invoice_no: 'INV/26-27/00007', created_at: '2026-12-20', total_paise: 105000, shop: invoice.shop, customer_name: 'Lakshmi', refunds: [{ method: 'cash', amount_paise: 50000 }],
    lines: [{ name: 'Cotton kurti', descr: 'M', qty: 1, amount_paise: 105000, taxable_paise: 100000, cgst_paise: 2500, sgst_paise: 2500, igst_paise: 0, gst_rate: 5 }] }, '');
  const t = R.layout(cn, cfg, measure).items.filter((i) => i.type === 'text').map((i) => i.text);
  for (const w of ['CREDIT NOTE', 'CN/26-27/00001', 'Against invoice INV/26-27/00007', 'Refunded CASH', '500.00']) assert.ok(t.includes(w), w);
  assert.equal(R.layout(R.fromInvoice({ ...invoice, status: 'cancelled' }, ''), cfg, measure).items.some((i) => i.text === 'CANCELLED'), true);
});

test('ESC/POS: reset, the picture as raster bands (GS v 0), feed, a partial cut, and optionally the cash drawer; the dots are in the right places', () => {
  const w = 16, h = 300, black = (x, y) => x === 0 && y === 0 || x === 15 && y === 299;
  const b = R.escposBytes(w, h, black, { cut: true, drawer: true });
  assert.deepEqual([...b.slice(0, 2)], [0x1b, 0x40]); assert.deepEqual([...b.slice(2, 7)], [0x1b, 0x70, 0, 25, 250]);
  assert.deepEqual([...b.slice(7, 15)], [0x1d, 0x76, 0x30, 0, 2, 0, 255, 0], 'first band: 2 bytes wide, 255 rows');
  assert.equal(b[15], 0x80, 'the top-left dot is the top bit of the first byte');
  const second = 15 + 2 * 255; assert.deepEqual([...b.slice(second, second + 8)], [0x1d, 0x76, 0x30, 0, 2, 0, 45, 0], 'second band: the other 45 rows');
  assert.equal(b[second + 8 + 2 * 44 + 1], 0x01, 'the last dot is the lowest bit of the last byte');
  assert.deepEqual([...b.slice(-7)], [0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0]);
  const plain = R.escposBytes(8, 1, () => false, { cut: false }); assert.deepEqual([...plain], [0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 1, 0, 1, 0, 0, 0x1b, 0x64, 4]);
});
