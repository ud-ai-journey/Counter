// Shared by the browser tests: a real server on a random port with an owner, a biller, one product and one bill; and a real Chrome page signed in as either.
import { after } from 'node:test';
import { openDb } from '../../db.mjs';
import { createServer } from '../../server.mjs';
import { launchChrome, chromePath } from '../../tools/cdp.mjs';

export const skip = chromePath() ? false : 'Chrome is not installed here';
let chrome; const closers = [];
after(async () => { for (const c of closers) await c(); await chrome?.close(); });

export async function boot() {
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
  return { db, base, ownerCookie: ck, billerCookie: priya.cookie, bill, item, call: (m, p, b) => call(m, p, b, ck) };
}
export const visible = (page) => page.eval(`[...document.querySelectorAll('main > section')].filter((s) => !s.hidden).map((s) => s.id).join(',')`);

export async function openApp(s, cookie, size) {
  chrome ??= await launchChrome();
  const page = await (await chrome.newPage()).init(size);
  await page.goto(s.base + '/welcome'); // a page to come from, so Back from the app's first screen has somewhere to go
  await page.cookie('tillo_sid', cookie.split('=')[1], s.base);
  await page.goto(s.base + '/');
  await page.waitFor(`typeof nav !== 'undefined' && nav.current()`, 'the app to start');
  return page;
}
