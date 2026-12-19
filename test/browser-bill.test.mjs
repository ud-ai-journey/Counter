// The two-part Bill screen in a real Chrome (with a pretend camera): scan many items without the camera closing, see each one confirmed,
// press Done to review one list, add more, then one customer, one payment, one Save. The camera cannot read a barcode here, so each
// "detection" is handed to the same function the camera calls; whether a real phone camera reads a real label is checked on a phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, boot, openApp } from './helpers/browser.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const type = (page, id, value) => page.eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);

test('scan several items in one session, review them as one list, add more, then save one bill with one customer and one payment', { skip }, async () => {
  const s = await boot();
  const [m, l] = (await s.call('POST', '/api/products', { name: 'Cotton kurti', category: 'Kurti', variants: [{ size: 'M', colour: 'Blue', price: 999, qty: 5 }, { size: 'L', colour: 'Blue', price: 1199, qty: 5 }] })).data;
  const [saree] = (await s.call('POST', '/api/products', { name: 'Designer saree', kind: 'piece', variants: [{ colour: 'Maroon', price: 12000 }] })).data;
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('bill')`);
  // ---- the scanning state
  await page.eval(`document.getElementById('camBtn').click()`);
  await page.waitFor(`nav.current() === 'scan' && controls !== null`, 'the camera to open');
  assert.equal(await page.eval(`document.getElementById('scan').getBoundingClientRect().width === innerWidth && getComputedStyle(document.getElementById('scan')).position === 'fixed'`), true, 'the camera fills the screen');
  const detect = (code) => page.eval(`onDetect(${JSON.stringify(code)})`);
  await detect(m.barcode);
  await page.waitFor(`/Added: Cotton kurti M Blue ₹999 \\(×1\\)/.test(document.getElementById('scanToast').textContent)`, 'the message for the first item');
  assert.equal(await page.eval(`document.getElementById('scanFrame').classList.contains('hit')`), true, 'the frame flashes');
  assert.equal(await page.eval(`document.getElementById('scanCount').textContent`), '1 item, ₹999');
  assert.equal(await page.eval(`controls !== null && document.getElementById('video').srcObject !== null`), true, 'the camera is still running');
  await detect(m.barcode);                                    // the same label still in view: not a second item
  assert.equal(await page.eval(`document.getElementById('scanCount').textContent`), '1 item, ₹999');
  await sleep(1000); await detect(m.barcode);                 // it left the view and came back: a second one
  await page.waitFor(`/\\(×2\\)/.test(document.getElementById('scanToast').textContent)`, '×2');
  await detect(l.barcode); await detect(saree.barcode);
  await sleep(1000); await detect(saree.barcode);             // the one-of-a-kind saree again
  await page.waitFor(`/Already on this bill/.test(document.getElementById('scanToast').textContent)`, 'the saree warning');
  await detect('99999999');                                   // a barcode nobody has
  await page.waitFor(`document.getElementById('scanToast').textContent === 'No item has this barcode'`, 'the unknown barcode message');
  assert.equal(await page.eval(`nav.current() === 'scan' && controls !== null`), true, 'an unknown barcode does not stop the camera');
  assert.equal(await page.eval(`document.getElementById('scanCount').textContent`), '4 items, ₹15,197');   // 2 x 999 + 1199 + 12000
  assert.equal(await page.eval(`document.getElementById('scanDone').textContent`), 'Done');
  // ---- Done: the camera is gone and one clean list shows
  await page.eval(`document.getElementById('scanDone').click()`);
  await page.waitFor(`nav.current() === 'bill' && controls === null`, 'review, with the camera off');
  assert.equal(await page.eval(`document.getElementById('scan').hidden`), true);
  assert.equal(await page.eval(`document.querySelectorAll('#cart > .card').length`), 3);
  const text = await page.eval(`document.getElementById('cart').innerText`);
  for (const w of ['Cotton kurti', 'M · Blue', 'L · Blue', 'Designer saree', 'Maroon', '₹1,998', '₹1,199', '₹12,000']) assert.ok(text.includes(w), `the list shows ${w}`);
  assert.ok(await page.eval(`document.getElementById('checkout').hidden === false && document.querySelectorAll('#checkout #mobile').length === 1`), 'one customer box for the whole bill');
  // minus, plus and remove
  await page.eval(`document.querySelector('[data-dec="0"]').click()`);
  assert.match(await page.eval(`document.getElementById('cart').innerText`), /₹999/);
  await page.eval(`document.querySelector('[data-inc="0"]').click()`);
  assert.equal(await page.eval(`document.querySelectorAll('[data-inc]').length`), 2, 'a one-of-a-kind piece has no plus');
  // ---- add more items: back to the camera, nothing lost
  await page.eval(`document.getElementById('camBtn').click()`);
  await page.waitFor(`nav.current() === 'scan' && controls !== null`, 'the camera again');
  assert.equal(await page.eval(`document.getElementById('scanCount').textContent`), '4 items, ₹15,197');
  await page.eval(`document.getElementById('scanClose').click()`);
  await page.waitFor(`nav.current() === 'bill'`, 'Close');
  // ---- add by typing a name
  await type(page, 'nameQ', 'cotton kurti l');
  await page.waitFor(`document.querySelector('[data-nadd]')`, 'name results');
  await page.eval(`document.querySelector('[data-nadd]').click()`);
  assert.equal(await page.eval(`document.querySelector('#cart .muted').textContent`), '5 items, ₹16,396');
  // ---- one customer, one payment, one save
  await type(page, 'mobile', '9848012345'); await type(page, 'cname', 'Lakshmi'); await type(page, 'payCash', '5000');
  await page.eval(`document.getElementById('saveBill').click()`);
  await page.waitFor(`nav.current() === 'done'`, 'the bill to save');
  const bills = s.db.prepare("select * from bills where client_key != 'k1'").all();
  assert.equal(bills.length, 1, 'one bill for the whole group');
  assert.equal(bills[0].total_paise, 1639600);
  const lines = s.db.prepare('select item_id, qty from bill_lines where bill_id = ? order by id').all(bills[0].id);
  assert.equal(lines.find((x) => x.item_id === m.id).qty, 2); assert.equal(lines.find((x) => x.item_id === l.id).qty, 2); assert.equal(lines.find((x) => x.item_id === saree.id).qty, 1);
  assert.equal(s.db.prepare('select count(*) as n from customers').get().n, 1);
  assert.equal(s.db.prepare("select sum(amount_paise) as n from payments where bill_id = ?").get(bills[0].id).n, 500000);
  // the list is empty for the next customer
  assert.equal(await page.eval(`cart.length`), 0);
  assert.deepEqual(page.logs, []);
  await page.close();
});

test('back from the camera goes to the list; the camera is off whenever the scan screen is not showing', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('bill')`);
  await page.eval(`document.getElementById('camBtn').click()`);
  await page.waitFor(`nav.current() === 'scan' && controls !== null`, 'the camera');
  await page.eval(`history.back()`);                                    // the phone's own Back
  await page.waitFor(`nav.current() === 'bill' && controls === null`, 'Back from the camera');
  await page.eval(`document.getElementById('camBtn').click()`);
  await page.waitFor(`nav.current() === 'scan' && controls !== null`, 'the camera again');
  await page.eval(`show('stock')`);                                     // leaving some other way
  await page.waitFor(`controls === null`, 'the camera to stop');
  await page.close();
});
