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
