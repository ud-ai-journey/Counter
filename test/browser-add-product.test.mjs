// The add-product screen in a real Chrome: type sizes with commas, get one row per size, set prices, save, and read the success screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, boot, visible, openApp } from './helpers/browser.mjs';

const type = (page, id, value) => page.eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);

test('typing S, M, L makes three rows, each asking for its own price; saving gives three barcodes and a success screen', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`openAdd()`);
  await page.waitFor(`nav.current() === 'add' && document.querySelectorAll('#pCat option').length > 5`, 'the add screen and its categories');
  assert.equal(await page.eval(`[...document.querySelectorAll('#pCat option')].at(-1).textContent`), '+ Add new category');
  assert.equal(await page.eval(`document.querySelectorAll('#vars .var').length`), 1, 'before any size is typed there is one plain row');
  await type(page, 'pName', 'Cotton kurti');
  await page.eval(`(() => { const c = document.getElementById('pCat'); c.value = [...c.options].find((o) => o.textContent === 'Kurti').value; c.dispatchEvent(new Event('change')); })()`);
  await page.waitFor(`document.getElementById('pStyle').value.startsWith('KUR-')`, 'the style code to be suggested');
  await type(page, 'pSizes', 'S, M ,, L, m');
  assert.equal(await page.eval(`document.querySelectorAll('#vars .var').length`), 3, 'three sizes, three rows (the repeated m is ignored)');
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#vars .var strong')].map((e) => e.textContent)`), ['S', 'M', 'L']);
  // a colour doubles the rows
  await type(page, 'pColours', 'Blue, Red');
  assert.equal(await page.eval(`document.querySelectorAll('#vars .var').length`), 6);
  await type(page, 'pColours', '');
  // SKU preview follows the style code
  assert.match(await page.eval(`document.querySelector('#vars [data-f=sku]').value`), /^KUR-\d{4}-S$/);
  // saving with a price missing says which one
  await page.eval(`document.getElementById('save').click()`);
  await page.waitFor(`document.querySelector('#addMsg .msg')`, 'a message');
  assert.match(await page.eval(`document.querySelector('#addMsg').textContent`), /Enter a price for S/);
  // different prices per size; "same price" fills the rest
  await type(page, 'samePrice', '999'); await page.eval(`document.getElementById('samePriceBtn').click()`);
  await page.eval(`(() => { const e = document.querySelectorAll('#vars [data-f=price]')[2]; e.value = '1199'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  // removing a row keeps it removed while more sizes are typed
  await page.eval(`document.querySelectorAll('#vars [data-rm]')[1].click()`);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#vars .var strong')].map((e) => e.textContent)`), ['S', 'L']);
  await page.eval(`document.getElementById('save').click()`);
  await page.waitFor(`nav.current() === 'done'`, 'the success screen');
  const text = await page.eval(`document.getElementById('doneBody').innerText`);
  assert.match(text, /Cotton kurti saved/); assert.match(text, /2 items/);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#doneBody a, #doneBody button')].map((x) => x.textContent.trim())`), ['Print labels', 'Add another product', 'Back to stock']);
  const rows = s.db.prepare("select i.size, i.price_paise, i.qty, i.barcode, i.sku from items i join products p on p.id = i.product_id where p.name = 'Cotton kurti' order by i.id").all();
  assert.deepEqual(rows.map((r) => [r.size, r.price_paise, r.qty]), [['S', 99900, 1], ['L', 119900, 1]]);
  assert.equal(new Set(rows.map((r) => r.barcode)).size, 2);
  assert.match(rows[0].sku, /^KUR-\d{4}-S$/);
  assert.deepEqual(page.logs, []);
  await page.close();
});

test('a new category is added without leaving the screen, and "Only one piece" hides the quantity', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`openAdd()`);
  await page.waitFor(`document.querySelectorAll('#pCat option').length > 5`, 'categories');
  await page.eval(`(() => { const c = document.getElementById('pCat'); c.value = '__new'; c.dispatchEvent(new Event('change')); })()`);
  assert.equal(await page.eval(`document.getElementById('newCatBox').hidden`), false);
  await type(page, 'pCatNew', 'Pattu lehenga');
  await page.eval(`document.getElementById('pCatAdd').click()`);
  await page.waitFor(`document.getElementById('pCat').selectedOptions[0].textContent === 'Pattu lehenga'`, 'the new category to be chosen');
  assert.equal(await visible(page), 'add');
  await page.waitFor(`document.getElementById('pStyle').value.startsWith('PAT-')`, 'a style code from the new category');
  assert.equal(await page.eval(`document.querySelector('#vars [data-f=qty]').closest('div').hidden`), false);
  await page.eval(`document.querySelector('[data-kind=piece]').click()`);
  assert.equal(await page.eval(`document.querySelector('#vars [data-f=qty]').closest('div').hidden`), true);
  await page.close();
});

// The screen the owner actually sees. The price and quantity boxes must be there, visible and typeable: an earlier version hid the whole grid
// (`<div id="gridBox" hidden>`) and every other test passed, because they called the server and never looked at the screen.
const shown = (page, sel) => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 'missing'; const r = e.getBoundingClientRect(); return (r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.disabled) ? 'yes' : 'no'; })()`);
const fill = (page, sel, n, value) => page.eval(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${n}]; e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);

test('Add product shows the price and quantity boxes at once, and a product saved from it has the right prices, quantities and low-stock number', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie, { width: 320, height: 640 });
  await page.eval(`openAdd()`);
  await page.waitFor(`nav.current() === 'add' && document.querySelectorAll('#pCat option').length > 5`, 'the add screen');
  // before anything is typed: one row, with a price and a quantity box you can see
  assert.equal(await shown(page, '#gridBox'), 'yes', 'the price grid is on the screen');
  assert.equal(await shown(page, '#vars [data-f=price]'), 'yes', 'a price box');
  assert.equal(await shown(page, '#vars [data-f=qty]'), 'yes', 'a quantity box');
  assert.equal(await page.eval(`document.getElementById('pLow').value`), '3', 'the low-stock number starts at 3');
  assert.ok((await page.eval(`document.getElementById('pLow').getBoundingClientRect().height`)) >= 44, 'a finger-sized box');
  assert.equal(await page.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true, 'no sideways scroll at 320 px');
  // the same after sizes are typed
  await type(page, 'pName', 'Cotton top');
  await type(page, 'pSizes', 'S, M');
  assert.equal(await page.eval(`document.querySelectorAll('#vars [data-f=price]').length`), 2);
  assert.equal(await shown(page, '#vars .var:nth-child(2) [data-f=qty]'), 'yes');
  await fill(page, '#vars [data-f=price]', 0, '450'); await fill(page, '#vars [data-f=qty]', 0, '6');
  await fill(page, '#vars [data-f=price]', 1, '475'); await fill(page, '#vars [data-f=qty]', 1, '4');
  await type(page, 'pLow', '5');
  await page.eval(`document.getElementById('save').click()`);
  await page.waitFor(`nav.current() === 'done'`, 'the success screen');
  const rows = s.db.prepare("select i.size, i.price_paise, i.qty, p.low_at from items i join products p on p.id = i.product_id where p.name = 'Cotton top' order by i.id").all();
  assert.deepEqual(rows.map((r) => [r.size, r.price_paise, r.qty, r.low_at]), [['S', 45000, 6, 5], ['M', 47500, 4, 5]]);
  await page.close();
});

test('Add product: a one-size product still gets a price and a quantity box; "Only one piece" and "add the quantity later" hide the quantity but never the price', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`openAdd()`);
  await page.waitFor(`nav.current() === 'add'`, 'the add screen');
  assert.equal(await shown(page, '#vars [data-f=price]'), 'yes'); assert.equal(await shown(page, '#vars [data-f=qty]'), 'yes');
  await page.eval(`document.querySelector('[data-kind=piece]').click()`);
  assert.equal(await shown(page, '#vars [data-f=price]'), 'yes'); assert.equal(await shown(page, '#vars [data-f=qty]'), 'no');
  await page.eval(`document.querySelector('[data-kind=variant]').click()`);
  assert.equal(await shown(page, '#vars [data-f=qty]'), 'yes');
  await page.eval(`(() => { const c = document.getElementById('pNoStock'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
  assert.equal(await shown(page, '#vars [data-f=price]'), 'yes'); assert.equal(await shown(page, '#vars [data-f=qty]'), 'no');
  // a bad low-stock number gets a friendly message and saves nothing
  await type(page, 'pName', 'Odd'); await fill(page, '#vars [data-f=price]', 0, '100'); await type(page, 'pLow', '2.5');
  await page.eval(`document.getElementById('save').click()`);
  await page.waitFor(`document.querySelector('#addMsg .msg')`, 'a message');
  assert.match(await page.eval(`document.querySelector('#addMsg').textContent`), /low-stock number must be a whole number/);
  assert.equal(s.db.prepare("select count(*) as n from products where name = 'Odd'").get().n, 0);
  await page.close();
});
