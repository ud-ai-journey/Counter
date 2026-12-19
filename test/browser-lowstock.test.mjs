// Red and orange on the real screens: the Stock list, a product's size rows, the Bill search results and the home screen. Words always come with the colour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, boot, openApp } from './helpers/browser.mjs';
import { createApi } from '../app.mjs';

const type = (page, id, value) => page.eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const make = (api, name, qtys, extra = {}) => api.createProduct({ name, ...extra, variants: qtys.map((q, n) => ({ size: `S${n}`, price: 100, qty: q })) });

test('the colour rules: red at 0 or below, orange from 1 up to the number, nothing above it, a one-of-a-kind piece never orange', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  const lv = (kind, qty, low_at) => page.eval(`stockLevel({ kind: ${JSON.stringify(kind)}, qty: ${qty}, low_at: ${low_at} })`);
  assert.equal(await lv('variant', 0, 3), 'out'); assert.equal(await lv('variant', -2, 3), 'out');
  assert.equal(await lv('variant', 1, 3), 'run'); assert.equal(await lv('variant', 3, 3), 'run');
  assert.equal(await lv('variant', 4, 3), 'ok');
  assert.equal(await lv('variant', 10, 10), 'run'); assert.equal(await lv('variant', 11, 10), 'ok');
  assert.equal(await lv('variant', 1, 0), 'ok', 'a number of 0 means never "running low"'); assert.equal(await lv('variant', 0, 0), 'out');
  assert.equal(await lv('piece', 1, 3), 'ok'); assert.equal(await lv('piece', 1, 10000), 'ok'); assert.equal(await lv('piece', 0, 3), 'out');
  assert.equal(await page.eval(`stockLevel({ kind: 'variant', qty: 2 })`), 'run', 'without the number, the old 3 applies');
  await page.close();
});

test('Stock list: red and orange card edges with the words "Sold out" and "Running low", both pills when a product has both, and 320 px still fits', { skip }, async () => {
  const s = await boot();
  const api = createApi(s.db);
  make(api, 'Aaa fine', [9, 9]);
  make(api, 'Bbb low', [9, 2]);                     // orange
  make(api, 'Ccc gone', [0, 0]);                    // red: nothing left
  make(api, 'Ddd both', [0, 2, 9]);                 // red wins on the edge, both pills
  make(api, 'Eee custom', [5, 9], { low_at: 5 });   // orange because of its own number
  make(api, 'Fff size out', [0, 9]);                // one size gone
  api.createProduct({ name: 'Ggg saree', kind: 'piece', variants: [{ colour: 'Red', price: 9000 }] });
  const page = await openApp(s, s.ownerCookie, { width: 320, height: 700 });
  await page.eval(`show('stock')`);
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length >= 7`, 'the cards');
  const card = (name) => page.eval(`(() => { const c = [...document.querySelectorAll('#list [data-prod]')].find((x) => x.querySelector('strong').textContent === ${JSON.stringify(name)}); const b = getComputedStyle(c); return { cls: [...c.classList].filter((x) => x.startsWith('s-')).join(), edge: b.borderLeftColor, edgeW: b.borderLeftWidth, text: c.innerText }; })()`);
  const fine = await card('Aaa fine'), low = await card('Bbb low'), gone = await card('Ccc gone'), both = await card('Ddd both'), custom = await card('Eee custom'), size = await card('Fff size out'), saree = await card('Ggg saree');
  assert.equal(fine.cls, 's-ok'); assert.doesNotMatch(fine.text, /Sold out|Running low|running low/);
  assert.equal(low.cls, 's-run'); assert.match(low.text, /1 running low/); assert.equal(low.edgeW, '5px'); assert.equal(low.edge, 'rgb(239, 125, 26)');
  assert.equal(gone.cls, 's-out'); assert.match(gone.text, /Sold out/); assert.equal(gone.edge, await page.eval(`getComputedStyle(document.documentElement).getPropertyValue('--bad') && (() => { const t = document.createElement('i'); t.style.color = getComputedStyle(document.documentElement).getPropertyValue('--bad'); document.body.append(t); const c = getComputedStyle(t).color; t.remove(); return c; })()`));
  assert.equal(both.cls, 's-out', 'red beats orange'); assert.match(both.text, /1 running low/); assert.match(both.text, /1 sold out/);
  assert.equal(custom.cls, 's-run', 'its own number of 5'); assert.match(custom.text, /Low-stock number: 5/);
  assert.equal(size.cls, 's-out'); assert.match(size.text, /1 sold out/);
  assert.equal(saree.cls, 's-ok', 'a piece in stock is not low'); assert.match(saree.text, /Low-stock number: 3/);
  // the size rows carry the same colours and words
  await page.eval(`[...document.querySelectorAll('#list [data-prod]')].find((x) => x.querySelector('strong').textContent === 'Ddd both').querySelector('[data-open]').click()`);
  await page.waitFor(`document.querySelectorAll('#list [data-prod] .sizes .var').length === 3`, 'the sizes');
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#list .sizes .var')].map((v) => [[...v.classList].find((x) => x.startsWith('s-')), /Sold out/.test(v.innerText), /running low/i.test(v.innerText)])`), [['s-out', true, false], ['s-run', false, true], ['s-ok', false, false]]);
  assert.equal(await page.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true, 'no sideways scroll at 320 px');
  // the buttons stay finger-sized
  assert.equal(await page.eval(`[...document.querySelectorAll('#list [data-lowat]')].every((b) => b.getBoundingClientRect().height >= 44)`), true);
  assert.deepEqual(page.logs, []);
  await page.close();
});

test('the owner changes a product\'s low-stock number on its card and the colours follow; a bad number is refused', { skip }, async () => {
  const s = await boot();
  make(createApi(s.db), 'Kurti', [4, 9]);
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('stock')`);
  await page.waitFor(`document.querySelector('#list [data-prod]')`, 'the card');
  const read = () => page.eval(`[...document.querySelector('#list [data-prod]').classList].find((x) => x.startsWith('s-'))`);
  assert.equal(await read(), 's-ok');
  const answer = (v) => page.eval(`window.prompt = () => ${JSON.stringify(v)}; window.alert = (m) => { window.__alert = m; };`);
  await answer('4'); await page.eval(`document.querySelector('[data-lowat]').click()`);
  await page.waitFor(`document.querySelector('#list [data-prod]').classList.contains('s-run')`, 'the card to turn orange');
  assert.equal(s.db.prepare("select low_at from products where name = 'Kurti'").get().low_at, 4);
  assert.match(await page.eval(`document.querySelector('#list [data-prod]').innerText`), /Low-stock number: 4/);
  await answer('abc'); await page.eval(`document.querySelector('[data-lowat]').click()`);
  await page.waitFor(`window.__alert`, 'a friendly message');
  assert.match(await page.eval(`window.__alert`), /whole number from 0 to 10,000/);
  assert.equal(s.db.prepare("select low_at from products where name = 'Kurti'").get().low_at, 4);
  await answer('0'); await page.eval(`document.querySelector('[data-lowat]').click()`);
  await page.waitFor(`document.querySelector('#list [data-prod]').classList.contains('s-ok')`, 'the card to go back to normal');
  await page.close();
});

test('the home screen has a red line for sold out and an orange line for running low, each opening the matching Stock filter', { skip }, async () => {
  const s = await boot();
  const api = createApi(s.db);
  make(api, 'Kurti', [0, 2, 9]); make(api, 'Blouse', [1, 9]);
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('home')`);
  await page.waitFor(`document.querySelector('#hmAttention .att.stock.run')`, 'the orange line');
  assert.match(await page.eval(`document.querySelector('#hmAttention .att.stock.run').innerText`), /2 sizes running low/);
  assert.match(await page.eval(`document.querySelector('#hmAttention .att.stock.out').innerText`), /1 item out of stock/);
  await page.eval(`document.querySelector('#hmAttention .att.stock.run [data-go]').click()`);
  await page.waitFor(`nav.current() === 'stock' && document.getElementById('stStatus').value === 'low'`, 'Stock opened on "running low"');
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length === 2`, 'the two products');
  await page.close();
});

test('Bill search results show the same colours and words, on the real screen', { skip }, async () => {
  const s = await boot();
  make(createApi(s.db), 'Lehenga', [0, 2, 9]);
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('bill')`);
  await type(page, 'nameQ', 'lehenga');
  await page.waitFor(`document.querySelectorAll('#nameResults .card').length === 3`, 'three results');
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('#nameResults .card')].map((c) => [[...c.classList].find((x) => x.startsWith('s-')), c.querySelector('.pill-out, .pill-run, .good').innerText])`),
    [['s-out', 'Sold out'], ['s-run', '2 in stock · running low'], ['s-ok', '9 in stock']]);
  await page.close();
});
