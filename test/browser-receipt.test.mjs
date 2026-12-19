// The receipt in a real Chrome: 576 dots wide, only black and white, the QR and the barcode read back, and "Print receipt" opens the print box with a page the size of the roll.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, boot, openApp } from './helpers/browser.mjs';

test('a receipt is drawn at 576 dots, black and white only; its QR reads back as the invoice link; the test page has a readable barcode', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  const out = await page.eval(`(async () => {
    const b = await api('api/bills/${s.bill.id}'); const link = abs('invoice.html?t=' + b.share_token);
    const cfg = { ...TilloReceiptPrint.DEFAULT, qr: true };
    const { canvas, lay } = await TilloReceiptPrint.build(TilloReceipt.fromInvoice({ ...b, shop: { ...settings, shop_name: 'తార బై త్రివేణి' } }, link), cfg);
    const px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data; let grey = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] !== 0 && px[i] !== 255) grey++;
    const Z = window.ZXing || ZXingBrowser, hints = new Map(); hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const qr = lay.items.find((i) => i.type === 'qr'); const crop = document.createElement('canvas'); crop.width = qr.w + 40; crop.height = qr.h + 40; const cx = crop.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, crop.width, crop.height); cx.drawImage(canvas, qr.x, qr.y, qr.w, qr.h, 20, 20, qr.w, qr.h);
    // ZXing's JavaScript reader misses about 1 in 10 perfectly good QR codes at some sizes (it does the same to the sign-in QR); a phone's reader does not. So: try the picture at a few sizes.
    let decoded = 'ERR';
    for (const k of [1, 0.8, 0.6, 1.5]) { const sc = document.createElement('canvas'); sc.width = Math.round(crop.width * k); sc.height = Math.round(crop.height * k); const sx = sc.getContext('2d'); sx.imageSmoothingEnabled = false; sx.drawImage(crop, 0, 0, sc.width, sc.height);
      try { decoded = (await new ZXingBrowser.BrowserMultiFormatReader(hints).decodeFromImageUrl(sc.toDataURL())).getText(); break; } catch (e) { decoded = 'ERR ' + e.message; } }
    return { w: canvas.width, h: canvas.height, grey, decoded, link, qrW: qr.w, shop: lay.items.some((i) => i.text === 'తార బై త్రివేణి') };
  })()`);
  assert.equal(out.w, 576); assert.equal(out.grey, 0); assert.equal(out.decoded, out.link); assert.ok(out.shop); assert.ok(out.qrW >= 180 && out.qrW <= 232);
  // the test page: ruler, Telugu, barcode, QR, cut mark
  const t = await page.eval(`(async () => { const q = (() => { const x = qrcode(0, 'M'); x.addData('https://fawlabs.in/tillo'); x.make(); return { n: x.getModuleCount(), dark: (r, c) => x.isDark(r, c) }; })(); const lay = TilloReceipt.layoutTest(TilloReceiptPrint.DEFAULT, TilloLabelRender.measure, { qr: q }); return { types: lay.items.map((i) => i.type), w: lay.w }; })()`);
  assert.deepEqual([...new Set(t.types)].sort(), ['barcode', 'cut', 'qr', 'ruler', 'text']); assert.equal(t.w, 576);
  await page.close();
});

test('"Print receipt" on a saved bill opens the print box with a page of the roll\'s width, and the invoice page has the same button', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`window.__style = ''; window.print = () => { window.__style = document.getElementById('printStyle').textContent; window.__imgs = document.querySelectorAll('#printSheet img').length; window.dispatchEvent(new Event('afterprint')); };`);
  await page.eval(`(async () => { show('bill'); const item = await api('api/lookup?code=${s.item.barcode}'); cart = TilloCart.addItem(cart, item).cart; renderCart(); document.getElementById('payCash').value = '2000'; document.getElementById('saveBill').click(); })()`);
  await page.waitFor(`nav.current() === 'done'`, 'the bill');
  await page.eval(`document.querySelector('[data-act=receipt]').click()`);
  await page.waitFor(`window.__style.includes('@page')`, 'the print box');
  assert.match(await page.eval(`window.__style`), /@page \{ size: 80mm \d+mm; margin: 0 \}/); assert.equal(await page.eval(`window.__imgs`), 1);
  await page.goto(`${s.base}/invoice.html?t=${s.bill.share_token}`);
  await page.waitFor(`document.getElementById('rcpBtn')`, 'the invoice and its receipt button');
  assert.equal(await page.eval(`document.querySelector('.pagebar')`), null, 'a customer still sees no app bar');
  await page.close();
});
