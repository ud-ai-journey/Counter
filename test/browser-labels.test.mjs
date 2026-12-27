// The print center in a real Chrome: the label is drawn in whole dots, only black and white, and its barcode is readable by the camera's reader;
// printing goes a part at a time and remembers which labels were printed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, boot, openApp } from './helpers/browser.mjs';
import { createApi } from '../app.mjs';

test('a label is exactly 400 x 240 dots, pure black and white, and its barcode reads back (with Telugu on it)', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  const out = await page.eval(`(async () => {
    const p = TilloLabels.cleanProfile({}), t = TilloLabels.cleanTemplate({ ...TilloLabels.TEMPLATE, sku: { on: true, size: 'S' } });
    const data = { shop: 'Tara By Triveni', name: 'తెలుగు కుర్తీ cotton', size: 'M', colour: 'Blue', sku: 'KUR-0012-M-BLU', price: 1299, barcode: '10000001', logo: null };
    const lab = TilloLabels.layoutLabel(p, t, data, TilloLabelRender.measure);
    const r = TilloLabelRender.draw(lab, data, {});
    const px = r.canvas.getContext('2d').getImageData(0, 0, r.canvas.width, r.canvas.height).data; let grey = 0, black = 0;
    for (let i = 0; i < px.length; i += 4) { if (px[i] !== 0 && px[i] !== 255) grey++; if (px[i] === 0) black++; }
    const Z = window.ZXing || ZXingBrowser, hints = new Map(); hints.set(Z.DecodeHintType.TRY_HARDER, true);
    let decoded = null; try { decoded = (await new ZXingBrowser.BrowserMultiFormatReader(hints).decodeFromImageUrl(r.canvas.toDataURL())).getText(); } catch (e) { decoded = 'ERR ' + e.message; }
    return { w: r.canvas.width, h: r.canvas.height, grey, black, decoded, warnings: lab.warnings, texts: lab.items.filter((i) => i.type === 'text').map((i) => i.text) };
  })()`);
  assert.deepEqual([out.w, out.h, out.grey], [400, 240, 0]); assert.ok(out.black > 500, 'something is drawn');
  assert.equal(out.decoded, '10000001'); assert.deepEqual(out.warnings, []); assert.ok(out.texts.includes('తెలుగు కుర్తీ cotton'));
  await page.close();
});

test('print center: parts of the chosen size, one at a time; printed labels are remembered; "no label yet" then finds none', { skip }, async () => {
  const s = await boot();
  const api = createApi(s.db);
  for (let p = 0; p < 12; p++) api.createProduct({ name: `Kurti ${p}`, category: 'Kurti', variants: ['S', 'M', 'L'].map((z) => ({ size: z, price: 500, qty: 2 })) });
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`window.__prints = 0; window.print = () => { window.__prints++; window.dispatchEvent(new Event('afterprint')); }; window.confirm = () => true;`);
  await page.eval(`show('labels')`);
  await page.waitFor(`document.querySelectorAll('#lbTemplate option').length === 4`, 'the ready-made designs');
  await page.eval(`(() => { const e = document.getElementById('lbPart'); e.value = '20'; const s = document.getElementById('lbSource'); s.value = 'unprinted'; s.dispatchEvent(new Event('change')); const q = document.getElementById('lbQty'); q.value = 'stock'; q.dispatchEvent(new Event('change')); document.getElementById('lbPrepare').click(); })()`);
  await page.waitFor(`document.querySelector('[data-lbprint="1"]')`, 'part 1');
  // 37 sizes, 2 each: parts of about 20 labels
  assert.match(await page.eval(`document.getElementById('lbParts').innerText`), /Part 1[\s\S]*20 labels|Part 1[\s\S]*2\d labels/);
  // one tap printed it; nothing is marked until the owner says it came out
  await page.waitFor(`document.querySelector('[data-lbok="1"]')`, 'sent to the printer');
  assert.equal(s.db.prepare('select count(*) as n from items where labels_printed_at is not null').get().n, 0);
  await page.eval(`document.querySelector('[data-lbok="1"]').click()`);
  await page.waitFor(`/printed ✓/.test(document.getElementById('lbParts').innerText)`, 'part 1 printed');
  assert.equal(await page.eval(`window.__prints`), 1);
  const marked = s.db.prepare('select count(*) as n from items where labels_printed_at is not null').get().n; assert.ok(marked >= 9 && marked < 37, `only part 1 is marked (${marked})`);
  await page.eval(`document.getElementById('lbNextPart').click()`);
  await page.waitFor(`document.querySelector('[data-lbprint="2"]')`, 'part 2');
  assert.deepEqual(page.logs, []);
  await page.close();
});

test('the Stock screen print button goes to the print center with the ticks carried over', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`picked.set(${s.item.id}, 3); show('stock')`);
  await page.waitFor(`document.getElementById('printSel')`, 'stock');
  await page.eval(`drawPickBar(); document.getElementById('printSel').click()`);
  await page.waitFor(`nav.current() === 'labels'`, 'the print center');
  await page.waitFor(`/3 labels for the 1 size you chose/.test(document.getElementById('lbSummary').textContent)`, 'the ticks to show');
  await page.close();
});
