// Back-button behaviour, checked in a real Chrome acting like an installed phone app (narrow screen, "standalone" display mode, no browser back button).
// The test skips itself on a computer without Chrome.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../db.mjs';
import { createServer } from '../server.mjs';
import { launchChrome, chromePath } from '../tools/cdp.mjs';

const skip = chromePath() ? false : 'Chrome is not installed here';
let chrome; const closers = [];
after(async () => { for (const c of closers) await c(); await chrome?.close(); });

async function boot() {
  const db = openDb(':memory:');
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  closers.push(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  const call = async (method, path, body, cookie) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
    return { res, data: await res.json().catch(() => null), cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
  };
  const owner = await call('POST', '/api/auth/setup', { name: 'Owner', username: 'owner', password: 'correct horse', shop_name: 'Test Boutique' });
  const ck = owner.cookie;
  await call('POST', '/api/users', { name: 'Priya', username: 'priya', password: 'blouse-2026', role: 'biller' }, ck);
  const priya = await call('POST', '/api/auth/login', { username: 'priya', password: 'blouse-2026' });
  const item = (await call('POST', '/api/products', { name: 'Silk saree', kind: 'variant', variants: [{ price: 2000, qty: 5, size: 'Free', colour: 'Red' }] }, ck)).data[0];
  const bill = (await call('POST', '/api/bills', { client_key: 'k1', lines: [{ item_id: item.id, qty: 1 }], payments: [{ method: 'cash', amount: 2000 }] }, ck)).data;
  return { base, ownerCookie: ck, billerCookie: priya.cookie, bill, item };
}
const visible = (page) => page.eval(`[...document.querySelectorAll('main > section')].filter((s) => !s.hidden).map((s) => s.id).join(',')`);

async function openApp(s, cookie, size) {
  chrome ??= await launchChrome();
  const page = await (await chrome.newPage()).init(size);
  // Headless Chrome cannot pretend to be display-mode: standalone, but it has no back button or address bar either, which is the part that matters:
  // the only ways back are the page's own history and the in-app Back. (See the report: the real home-screen check must be done on a phone.)
  await page.goto(s.base + '/welcome'); // a page to come from, so Back from the app's first screen has somewhere to go
  await page.cookie('tillo_sid', cookie.split('=')[1], s.base);
  await page.goto(s.base + '/');
  await page.waitFor(`typeof nav !== 'undefined' && nav.current()`, 'the app to start');
  return page;
}

test('every screen that is not a bottom tab has a Back button, and Back (the button and the phone) returns to the screen you came from', { skip }, async () => {
  const s = await boot();
  const page = await openApp(s, s.ownerCookie);
  assert.equal(await visible(page), 'home');
  const SUB = { add: 'stock', orderNew: 'orders', returns: 'bill', reports: 'shop', users: 'shop', activity: 'shop' };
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
  assert.deepEqual(labels, ['View invoice', 'New bill']); // no mobile number: no WhatsApp button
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
  await page.eval(`document.querySelector('#doneBody button').click()`);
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
  const screens = ['home', 'bill', 'stock', 'add', 'buy', 'orders', 'orderNew', 'returns', 'reports', 'dues', 'shop', 'users', 'activity'];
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
