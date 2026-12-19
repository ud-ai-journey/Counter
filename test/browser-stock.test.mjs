// The Stock screen in a real Chrome: grouped cards, sizes on a tap, paging as you scroll, search, filters, and label ticks that survive searching.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip, boot, openApp } from './helpers/browser.mjs';
import { createApi } from '../app.mjs';

const type = (page, id, value) => page.eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const cards = (page) => page.eval(`[...document.querySelectorAll('#list [data-prod] strong')].filter((e) => e.closest('.card') && !e.closest('.sizes')).map((e) => e.textContent)`);

test('stock is one card per product, 40 at a time; sizes open on a tap; search, filters and label ticks work across pages', { skip }, async () => {
  const s = await boot();
  const api = createApi(s.db); // straight into the shop's database: 95 web calls would only slow the test down
  for (let p = 0; p < 95; p++) api.createProduct({ name: `Kurti ${String(p).padStart(2, '0')}`, category: p % 2 ? 'Kurti' : 'Dress', variants: ['S', 'M', 'L'].map((z) => ({ size: z, colour: p % 3 ? 'Blue' : 'Red', price: 500 + p, qty: p === 7 ? 0 : 3 })) });
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('stock')`);
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length === 40`, 'the first 40 cards');
  assert.match(await page.eval(`document.getElementById('stkSummary').textContent`), /96 products .* 850 pieces .* 1 sold out/);
  // more cards come as you scroll to the end
  await page.eval(`document.getElementById('stkSentinel').scrollIntoView()`);
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length >= 80`, 'the second page');
  await page.eval(`document.getElementById('stkSentinel').scrollIntoView()`);
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length === 96`, 'the last page');
  assert.ok(await page.eval(`document.querySelectorAll('#list *').length`) < 3000, 'the page stays small');
  // a card shows the price range and opens its sizes
  await type(page, 'q', 'kurti 07');
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length === 1`, 'a search to narrow the list');
  assert.match(await page.eval(`document.querySelector('#list [data-prod]').innerText`), /Sold out/);
  await type(page, 'q', 'kurti 13 blue l');
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length === 1 && document.querySelector('#list [data-prod] strong').textContent === 'Kurti 13'`, 'a several-word search');
  await page.eval(`document.querySelector('[data-open]').click()`);
  await page.waitFor(`document.querySelectorAll('#list .sizes .var').length === 3`, 'the sizes');
  assert.equal(await page.eval(`document.querySelectorAll('#list .sizes .var')[0].style.background !== '' || document.querySelectorAll('#list .sizes .var')[0].getAttribute('style') !== null`), true, 'the size that matches the search is marked and first');
  assert.match(await page.eval(`document.querySelector('#list .sizes').innerText`), /SKU .*KUR/i);
  // tick one, search for something else: the tick stays counted
  await page.eval(`document.querySelector('[data-pick]').click()`);
  assert.match(await page.eval(`document.getElementById('pickCount').textContent`), /1 label chosen/);
  await type(page, 'q', 'kurti 40');
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length === 1 && document.querySelector('#list [data-prod] strong').textContent === 'Kurti 40'`, 'another search');
  assert.match(await page.eval(`document.getElementById('pickCount').textContent`), /1 label chosen/);
  // select all shown, then print opens the labels page in this window
  await type(page, 'q', '');
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length === 40`, 'the full list again');
  await page.eval(`document.getElementById('pickAll').click()`);
  await page.waitFor(`/chose all 286/i.test(document.getElementById('pickNote').textContent)`, 'select all, capped');
  assert.match(await page.eval(`document.getElementById('pickCount').textContent`), /286 labels chosen/);
  // filters
  await page.eval(`document.getElementById('pickClear').click()`);
  await page.eval(`(() => { const e = document.getElementById('stStatus'); e.value = 'out'; e.dispatchEvent(new Event('change')); })()`);
  await page.waitFor(`document.querySelectorAll('#list [data-prod]').length === 1`, 'the sold-out filter');
  assert.deepEqual(await cards(page), ['Kurti 07']);
  assert.deepEqual(page.logs, []);
  await page.close();
});
