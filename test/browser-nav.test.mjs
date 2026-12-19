// Back-button behaviour, checked in a real Chrome (narrow screen, no browser back button or address bar, like an installed phone app).
// Headless Chrome cannot pretend to be display-mode: standalone, but it has no back button either, which is the part that matters:
// the only ways back are the page's own history and the in-app Back. The test skips itself on a computer without Chrome.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skip, boot, visible, openApp } from './helpers/browser.mjs';

test('every screen that is not a bottom tab has a Back button, and Back (the button and the phone) returns to the screen you came from', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  assert.equal(await visible(page), 'home');
  const SUB = { add: 'stock', orderNew: 'orders', returns: 'bill', reports: 'shop', users: 'shop', activity: 'shop', categories: 'shop', tax: 'shop', import: 'shop', labels: 'shop', scantest: 'shop' };
  for (const [screen, from] of Object.entries(SUB)) {
    await page.eval(`show(${JSON.stringify(from)})`);
    await page.eval(`show(${JSON.stringify(screen)})`);
    assert.equal(await visible(page), screen);
    const btn = await page.eval(`(() => { const b = document.querySelector('#${screen} .backbtn'); if (!b) return null; const r = b.getBoundingClientRect(); return { w: r.width, h: r.height, shown: b.offsetParent !== null, top: r.top }; })()`);
    assert.ok(btn?.shown, `${screen} has a visible Back button`);
    assert.ok(btn.h >= 44 && btn.w >= 44, `${screen}: Back is at least 44px (${btn.w}x${btn.h})`);
    // the in-app button
    await page.eval(`document.querySelector('#${screen} .backbtn').click()`);
    await page.waitFor(`nav.current() === ${JSON.stringify(from)}`, `Back from ${screen}`);
    // the phone's own back after going forward again
    await page.eval(`show(${JSON.stringify(screen)})`);
    await page.eval(`history.back()`);
    await page.waitFor(`nav.current() === ${JSON.stringify(from)}`, `phone Back from ${screen}`);
    assert.equal(await visible(page), from);
  }
  assert.deepEqual(page.logs, []);
  await page.close();
});

test('Back never leaves the app from a sub-screen, even after a reload; at the first screen it leaves as normal', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('shop')`); await page.eval(`show('reports')`);
  await page.eval(`window.beforeReload = true; setTimeout(() => location.reload(), 10)`);
  await page.waitFor(`window.beforeReload === undefined && typeof nav !== 'undefined' && nav.current() === 'reports'`, 'reload to keep the screen');
  await page.eval(`document.querySelector('#reports .backbtn').click()`);
  await page.waitFor(`nav.current() === 'shop'`, 'Back after reload');
  // one more Back goes to the first screen; one more leaves the app (to the blank page the test came from)
  await page.eval(`history.back()`);
  await page.waitFor(`nav.current() === 'home' && history.state.n === 0`, 'the first screen');
  await page.eval(`setTimeout(() => history.back(), 10)`); // leaving the page ends the DevTools call, so do it a moment later
  await page.waitFor(`location.pathname.endsWith('/welcome')`, 'leaving the app from its first screen');
  await page.close();
});

test('a biller starts on the Bill screen, cannot reach admin screens by address, and still has Back on Returns', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.billerCookie);
  assert.equal(await visible(page), 'bill');
  await page.eval(`show('reports')`);
  assert.equal(await visible(page), 'bill', 'a biller asking for Reports lands on Bill');
  await page.eval(`show('returns')`);
  await page.eval(`document.querySelector('#returns .backbtn').click()`);
  await page.waitFor(`nav.current() === 'bill'`, 'biller Back');
  await page.close();
});

test('success screens: saving a product, then Back buttons, View invoice and the way back from the invoice page', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  // a saved bill -> success screen with the three next steps
  await page.eval(`(async () => { show('bill'); const item = await api('api/lookup?code=${s.item.barcode}'); cart.push({ item, qty: 1 }); renderCart(); $('payCash').value = '2000'; $('saveBill').click(); })()`);
  await page.waitFor(`nav.current() === 'done'`, 'the bill success screen');
  const labels = await page.eval(`[...document.querySelectorAll('#doneBody a, #doneBody button')].map((x) => x.textContent.trim())`);
  assert.deepEqual(labels, ['View invoice', 'Print receipt', 'New bill']); // no mobile number: no WhatsApp button
  // same-origin links never open a new window
  assert.equal(await page.eval(`[...document.querySelectorAll('#doneBody a')].filter((a) => a.target === '_blank' && new URL(a.href).origin === location.origin).length`), 0);
  // View invoice opens in this window with its own Back bar
  const href = await page.eval(`document.querySelector('#doneBody a').href`);
  await page.eval(`document.querySelector('#doneBody a').click()`);
  await page.waitFor(`location.pathname.endsWith('invoice.html')`, 'invoice page');
  await page.waitFor(`document.querySelector('.pagebar') !== null && document.querySelector('#page table')`, 'the invoice and its bar');
  assert.ok(href.includes('from=app'));
  await page.eval(`document.querySelector('.pagebar .pb-back').click()`);
  await page.waitFor(`document.getElementById('doneBody') && nav.current() === 'done'`, 'Back from the invoice returns to the success screen');
  // New bill from the success screen
  await page.eval(`document.querySelector('[data-act=newBill]').click()`);
  await page.waitFor(`nav.current() === 'bill'`, 'New bill');
  assert.deepEqual(page.logs, []);
  await page.close();
});

test('an invoice opened from a WhatsApp link shows no app Back bar; opened from the app it does', { skip }, async () => {
  const s = await boot();
  const t = s.bill.share_token;
  const page = await openApp(s, s.ownerCookie);
  await page.goto(`${s.base}/invoice.html?t=${t}`);
  await page.waitFor(`document.querySelector('#page table')`, 'the invoice');
  assert.equal(await page.eval(`document.querySelector('.pagebar')`), null);
  await page.goto(`${s.base}/creditnote.html?t=nope`);
  assert.equal(await page.eval(`document.querySelector('.pagebar')`), null);
  await page.goto(`${s.base}/invoice.html?t=${t}&from=app`);
  await page.waitFor(`document.querySelector('.pagebar')`, 'the bar');
  await page.goto(`${s.base}/jobsheet.html?id=1`);
  assert.ok(await page.eval(`document.querySelector('.pagebar') !== null`), 'the job sheet is only ever opened from the app');
  await page.goto(`${s.base}/labels.html?items=1:1`);
  assert.ok(await page.eval(`document.querySelector('.pagebar') !== null`));
  await page.close();
});

test('no link to the app\'s own pages opens a new window', () => {
  for (const f of ['public/app.js', 'public/index.html']) {
    const src = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    for (const m of src.matchAll(/target="_blank"[^>]*|href="([^"]*)"[^>]*target="_blank"/g)) {
      const tag = src.slice(Math.max(0, m.index - 160), m.index + 60);
      // the only ones allowed are links made only for outside addresses (WhatsApp, fawlabs.in)
      assert.ok(/external|https:\/\//.test(tag), `${f}: a same-site link opens a new window: ${tag.replace(/\s+/g, ' ')}`);
    }
    assert.ok(!/window\.open\((?!waLink|wa)/.test(src), `${f}: window.open used for something other than WhatsApp`);
  }
});

test('every screen fits a 320px phone with no sideways scrolling', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie, { width: 320, height: 640 });
  const screens = ['home', 'bill', 'stock', 'add', 'buy', 'orders', 'orderNew', 'returns', 'reports', 'dues', 'shop', 'users', 'activity', 'categories', 'tax', 'import', 'labels', 'scantest'];
  const bad = [];
  for (const sc of screens) {
    await page.eval(`show('${sc}')`);
    await new Promise((r) => setTimeout(r, 500));
    const over = await page.eval(`(() => { const d = document.documentElement; return d.scrollWidth - d.clientWidth; })()`);
    if (over > 0) bad.push(`${sc}: ${over}px too wide`);
  }
  assert.deepEqual(bad, []);
  await page.close();
});

test('the screens with real content in them also fit a 320px phone: a bill list, stock with sizes open, a six-row price grid, a success screen, the tax screen', { skip }, async () => {
  const s = await boot();
  await s.call('POST', '/api/products', { name: 'A very long product name for a cotton kurti with embroidery', category: 'Kurti', variants: ['XXL', 'XL', 'L', 'M', 'S', 'Free'].map((z) => ({ size: z, colour: 'Dark green', price: 12999.5, qty: 120 })) });
  const page = await openApp(s, s.ownerCookie, { width: 320, height: 640 });
  const over = async (what) => { await new Promise((r) => setTimeout(r, 400)); const n = await page.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`); assert.ok(n <= 0, `${what} is ${n}px too wide`); };
  await page.eval(`(async () => { show('bill'); for (const code of ['10000001', '10000002']) { const item = await api('api/lookup?code=' + code); cart = TilloCart.addItem(cart, item).cart; } renderCart(); })()`);
  await over('the bill with items');
  await page.eval(`show('stock')`); await page.waitFor(`document.querySelector('[data-open]')`, 'stock'); await page.eval(`document.querySelectorAll('[data-open]')[1].click()`);
  await page.waitFor(`document.querySelector('.sizes .var')`, 'sizes'); await over('stock with sizes open');
  await page.eval(`openAdd()`); await page.waitFor(`document.querySelectorAll('#pCat option').length > 5`, 'add');
  await page.eval(`(() => { const e = document.getElementById('pSizes'); e.value = 'XXS, XS, S, M, L, XL, XXL'; e.dispatchEvent(new Event('input')); const c = document.getElementById('pColours'); c.value = 'Dark green, Off white'; c.dispatchEvent(new Event('input')); })()`);
  await over('the price grid');
  await page.eval(`showDone({ parent: 'stock', title: 'Cotton kurti with a very long name saved', html: '<div class="card donelist"><div class="row"><span>XXL · Dark green<div class="muted">Barcode 10000001 · KUR-0001-XXL-DAR</div></span><strong>₹12,999.50</strong></div></div>', actions: [{ label: 'Print labels', href: 'labels.html', cta: true }, { label: 'Back to stock', act: 'toStock', ghost: true }] })`);
  await over('a success screen');
  await page.eval(`show('tax')`); await page.waitFor(`document.getElementById('taxGoods').innerHTML.length > 10`, 'tax'); await over('tax and prices');
  await page.eval(`show('labels')`); await page.waitFor(`document.querySelectorAll('#lbTemplate option').length === 4`, 'labels'); await page.eval(`document.getElementById('lbDesign').open = true; document.getElementById('lbSetup').open = true`); await over('the print center, open');
  await page.eval(`show('import')`); await page.waitFor(`document.getElementById('imPlan').value`, 'import'); await over('import from Excel');
  await page.eval(`document.getElementById('taxTemplate')?.click()`); await page.waitFor(`document.querySelector('[data-rule]')`, 'a rule'); await over('tax with a rule');
  await page.close();
});
