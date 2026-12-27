// A keyboard-style scanner in a real Chrome: real key presses, fast like a scanner (a few ms apart) or slow like a person.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, boot, openApp } from './helpers/browser.mjs';

test('a fast burst with Enter adds the item on the Bill screen with no box tapped; a text box it landed in gets its text back; a person typing is left alone', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('bill')`);
  await page.waitFor(`document.getElementById('nameQ')`, 'bill');
  await page.keys(s.item.barcode, { gap: 4, end: 'Enter' });                 // nothing focused
  await page.waitFor(`cart.length === 1 && /Added: Silk saree/.test(document.getElementById('flash').textContent)`, 'the scan');
  assert.equal(await page.eval(`cart[0].qty`), 1);
  await page.eval(`document.getElementById('nameQ').focus()`);
  await new Promise((r) => setTimeout(r, 150));                              // the label left the view: a second one
  await page.keys(s.item.barcode, { gap: 4, end: 'Enter' });                 // the name box is focused: its text must stay as it was
  await page.waitFor(`cart[0].qty === 2`, 'a second scan');
  assert.equal(await page.eval(`document.getElementById('nameQ').value`), '', 'the scanned digits are not left in the box');
  // a person typing the same digits: nothing is scanned, the text is theirs
  await page.eval(`document.getElementById('nameQ').focus()`);
  await page.keys('1000', { gap: 120 });
  assert.equal(await page.eval(`document.getElementById('nameQ').value`), '1000'); assert.equal(await page.eval(`cart[0].qty`), 2);
  // no Enter at all: the pause ends the code
  await page.eval(`document.getElementById('nameQ').value = ''; document.activeElement.blur()`);
  await page.keys(s.item.barcode, { gap: 4 });
  await page.waitFor(`cart[0].qty === 3`, 'a scan ended by a pause');
  // an unknown code says so and the screen is unharmed
  await page.keys('99999999', { gap: 4, end: 'Enter' });
  await page.waitFor(`/No item has this barcode: 99999999/.test(document.getElementById('flash').textContent)`, 'the unknown code message');
  assert.equal(await page.eval(`cart.length`), 1);
  assert.deepEqual(page.logs, []);
  await page.close();
});

test('on Stock the scan fills the search; on other screens (Home) a scan does nothing; the scanner test page shows what arrived', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('stock')`); await page.waitFor(`document.querySelector('#list [data-prod]')`, 'stock');
  await page.keys(s.item.barcode, { gap: 4, end: 'Enter' });
  await page.waitFor(`document.getElementById('q').value === '${s.item.barcode}' && document.querySelectorAll('#list [data-prod]').length === 1`, 'the search');
  await page.eval(`show('home')`); await page.keys('12345678', { gap: 4, end: 'Enter' });
  assert.equal(await page.eval(`document.getElementById('flash').className.includes('on')`) && /12345678/.test(await page.eval(`document.getElementById('flash').textContent`)), false);
  await page.eval(`show('shop'); show('scantest')`);
  await page.keys('4006381333931', { gap: 6, end: 'Enter' });
  await page.waitFor(`/takes this as a scan/.test(document.getElementById('stResult').innerText)`, 'the test result');
  const t = await page.eval(`document.getElementById('stResult').innerText`);
  assert.match(t, /4006381333931/); assert.match(t, /Ends with\s*Enter/); assert.match(t, /Characters\s*13/);
  await page.keys('1234567', { gap: 150, end: 'Enter' });
  await page.waitFor(`/takes this as typing/.test(document.getElementById('stResult').innerText)`, 'a slow typing result');
  assert.match(await page.eval(`document.getElementById('stResult').innerText`), /takes this for typing/);
  await page.close();
});

test('Bill asks for a scan on a computer or after a scanner was used; the camera is then the second choice, and a scan works with the camera screen open', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`localStorage.removeItem('tillo_scanner'); show('bill')`);
  // the rule: a mouse or trackpad means a computer
  const computer = await page.eval(`matchMedia('(hover: hover) and (pointer: fine)').matches`);
  await page.eval(`drawScanMode()`);
  assert.equal(await page.eval(`!document.getElementById('scanReady').hidden`), computer);
  assert.equal(await page.eval(`document.getElementById('camBtn').classList.contains('primary')`), !computer);
  // one scan, and from then on this device is a scanner device
  await page.keys(s.item.barcode, { gap: 4, end: 'Enter' });
  await page.waitFor(`cart.length === 1`, 'the scan');
  assert.equal(await page.eval(`document.getElementById('scanReady').hidden`), false);
  assert.equal(await page.eval(`document.getElementById('camBtn').classList.contains('ghost')`), true);
  // the camera screen is open and the scanner is used anyway
  await page.eval(`show('scan')`);
  await page.keys(s.item.barcode, { gap: 4, end: 'Enter' });
  await page.waitFor(`cart[0].qty === 2`, 'a scan while the camera screen is open');
  await page.close();
});
