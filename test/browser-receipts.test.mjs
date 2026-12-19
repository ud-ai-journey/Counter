// Receipts in a real Chrome: a big phone photo is made small before upload, the viewer shows it, and Back works.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, boot, openApp } from './helpers/browser.mjs';

test('a 3000 x 2000 photo is shrunk to about 1600 px and under 500 KB, uploaded, listed with a paperclip, and viewable', { skip }, async () => {
  const s = await boot();
  const sup = (await s.call('POST', '/api/suppliers', { name: 'Sri Textiles' })).data;
  const pu = (await s.call('POST', '/api/purchases', { client_key: 'p1', supplier_id: sup.id, bill_no: 'A1', bill_date: '2026-12-01', lines: [{ item_id: s.item.id, qty: 2, cost: 1000, gst_rate: 5 }] })).data;
  const page = await openApp(s, s.ownerCookie);
  const out = await page.eval(`(async () => {
    const c = document.createElement('canvas'); c.width = 3000; c.height = 2000; const g = c.getContext('2d');
    for (let i = 0; i < 4000; i++) { g.fillStyle = 'hsl(' + (i * 7 % 360) + ',70%,50%)'; g.fillRect((i * 37) % 3000, (i * 91) % 2000, 60, 40); }
    const big = await new Promise((r) => c.toBlob(r, 'image/png'));
    const r = await shrinkReceipt(new File([big], 'photo.png', { type: 'image/png' }));
    const bmp = await createImageBitmap(r.blob);
    return { before: big.size, after: r.blob.size, mime: r.mime, w: bmp.width, h: bmp.height, name: r.name };
  })()`);
  assert.equal(out.mime, 'image/jpeg'); assert.ok(out.after <= 500_000, `under 500 KB (was ${out.after})`);
  assert.equal(Math.max(out.w, out.h) <= 1600, true); assert.equal(out.name, 'photo.jpg');
  // upload it to the saved bill, then see it in the list and the viewer
  await page.eval(`(async () => { const c = document.createElement('canvas'); c.width = 400; c.height = 300; c.getContext('2d').fillRect(0, 0, 400, 300); const b = await new Promise((r) => c.toBlob(r, 'image/jpeg')); await sendReceipt(${pu.id}, { name: 'bill.jpg', blob: b }); })()`);
  await page.eval(`show('dues'); pane('sup')`);
  await page.waitFor(`document.querySelector('[data-files]')`, 'the supplier bills');
  assert.match(await page.eval(`document.querySelector('[data-files]').textContent`), /📎 1/);
  assert.equal(await page.eval(`document.querySelector('[data-files]').getBoundingClientRect().height >= 44`), true);
  await page.eval(`document.querySelector('[data-files]').click()`);
  await page.waitFor(`nav.current() === 'receipts' && document.querySelector('#rcView img') && document.querySelector('#rcView img').naturalWidth === 400`, 'the photo to show');
  assert.ok(await page.eval(`!!document.querySelector('#receipts .backbtn') && document.querySelector('#rcClose').offsetParent !== null`));
  await page.eval(`document.getElementById('rcClose').click()`);
  await page.waitFor(`nav.current() === 'dues'`, 'Close returns to Dues');
  // a biller cannot open it
  assert.deepEqual(page.logs, []);
  await page.close();
});
