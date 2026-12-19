import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../db.mjs';
import { createServer } from '../server.mjs';
import { listAudit } from '../auth.mjs';
import * as authModule from '../auth.mjs';
import * as tf from '../twofactor.mjs';

const T0 = Date.UTC(2026, 11, 1, 6, 0, 0);

// Every server started here is shut down when the file finishes, even if a test fails halfway: a stuck server would hang the whole run.
const open = new Set();
after(async () => { for (const close of [...open]) await close(); });

// A real server on a random port, a clock we control, and a tiny browser that keeps cookies.
async function boot(options = {}) {
  const db = openDb(':memory:');
  let clock = T0;
  const server = createServer(db, { now: () => clock, ...options });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = () => {
    let cookie = '';
    const call = async (method, path, body, headers = {}) => {
      const res = await fetch(base + path, { method, redirect: 'manual',
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
        body: body !== undefined ? JSON.stringify(body) : undefined });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data, headers: res.headers };
    };
    return { get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b = {}, h) => call('PUT', p, b, h), call, get cookie() { return cookie; } };
  };
  const close = () => { open.delete(close); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); };
  open.add(close);
  return { db, server, base, browser, tick: (ms) => { clock += ms; }, now: () => clock, close };
}

// An owner, a biller, one product and one bill, each in their own browser.
async function seeded(options) {
  const s = await boot(options);
  const owner = s.browser();
  assert.equal((await owner.post('/api/auth/setup', { name: 'Owner', username: 'owner', password: 'correct horse', shop_name: 'Test Boutique' })).status, 201);
  assert.equal((await owner.post('/api/users', { name: 'Priya', username: 'priya', password: 'blouse-2026', role: 'biller' })).status, 201);
  const biller = s.browser();
  assert.equal((await biller.post('/api/auth/login', { username: 'priya', password: 'blouse-2026' })).status, 200);
  const made = (await owner.post('/api/products', { name: 'Silk saree', kind: 'variant', variants: [{ price: 2000, qty: 5, size: 'Free', colour: 'Red' }] })).data;
  return { ...s, owner, biller, item: made[0] };
}

test('every route is locked the way its table says, so a new route cannot be left open by accident', async () => {
  const s = await seeded();
  const concrete = (p) => p.replace(/\\\//g, '/').replace(/[\^$]/g, '').replaceAll('(\\d+)', '1').replaceAll('([\\w-]+)', 'abc')
    .replace('(sales-register|purchase-register|gst-summary|profit)', 'gst-summary').replace(/\\\./g, '.');
  const anon = s.browser();
  const counts = { public: 0, user: 0, admin: 0 };
  for (const r of s.server.routes) {
    counts[r.who]++;
    const path = concrete(r.pattern);
    const body = r.method === 'GET' ? undefined : {};
    const as = async (who) => (await who.call(r.method, path, body)).status;
    if (r.who === 'public') { assert.notEqual(await as(anon), 401, `${r.method} ${path} should be open`); continue; }
    assert.equal(await as(anon), 401, `${r.method} ${path} must need sign-in`);
    const billerStatus = await as(s.biller);
    if (r.who === 'admin') assert.equal(billerStatus, 403, `${r.method} ${path} must be admin only`);
    else assert.ok(![401, 403].includes(billerStatus), `${r.method} ${path} must be open to billers (got ${billerStatus})`);
    const ownerStatus = await as(s.owner);
    assert.ok(![401, 403].includes(ownerStatus), `${r.method} ${path} must work for the admin (got ${ownerStatus})`);
    assert.notEqual(ownerStatus, 500, `${r.method} ${path} crashed`);
  }
  // the exact set of things that need no sign-in (a change here is a decision, not an accident)
  assert.deepEqual(s.server.routes.filter((r) => r.who === 'public').map((r) => r.pattern).sort(),
    ['^\\/api\\/auth\\/me$', '^\\/api\\/brand$', '^\\/api\\/credit-note\\/([\\w-]+)$', '^\\/api\\/invoice\\/([\\w-]+)$', '^\\/api\\/logo$']);
  assert.ok(counts.admin >= 15 && counts.user >= 15, JSON.stringify(counts));
  await s.close();
});

test('a biller can bill and look things up, but never sees what the shop paid for the goods', async () => {
  const s = await seeded();
  const ownerItems = (await s.owner.get('/api/items')).data.items;
  assert.ok('last_cost_paise' in ownerItems[0]);
  assert.ok(!('last_cost_paise' in (await s.biller.get('/api/items')).data.items[0]));
  assert.ok(!('last_cost_paise' in (await s.biller.get('/api/lookup?code=' + s.item.barcode)).data));
  const bill = await s.biller.post('/api/bills', { client_key: 'b1', lines: [{ item_id: s.item.id, qty: 1 }], payments: [{ method: 'cash', amount: 2000 }] });
  assert.equal(bill.status, 201);
  assert.equal(bill.data.total_paise, 200000);
  await s.close();
});

test('billers cannot change prices, stock, products, suppliers, settings, people or reports', async () => {
  const s = await seeded();
  const tries = [
    ['PUT', `/api/items/${s.item.id}/price`, { price: 1 }], ['POST', `/api/items/${s.item.id}/stock`, { delta: -5, reason: 'x' }],
    ['POST', '/api/products', { name: 'N', variants: [{ price: 1 }] }], ['PUT', '/api/settings', { shop_name: 'Hijacked' }],
    ['POST', '/api/users', { name: 'Me', username: 'mememe', password: 'blouse-2026', role: 'admin' }], ['GET', '/api/reports'],
    ['GET', '/api/audit'], ['GET', '/api/users'], ['GET', '/api/suppliers'], ['GET', '/api/reports/gst-summary.csv'],
  ];
  for (const [m, p, b] of tries) assert.equal((await s.biller.call(m, p, b)).status, 403, `${m} ${p}`);
  assert.equal((await s.owner.get('/api/items')).data.items[0].price, 2000);                     // nothing moved
  assert.equal((await s.owner.get('/api/settings')).data.shop_name, 'Test Boutique');
  await s.close();
});

test('billers cannot cancel a bill or approve a late return, but can do a normal return', async () => {
  const s = await seeded();
  const bill = (await s.biller.post('/api/bills', { client_key: 'b1', lines: [{ item_id: s.item.id, qty: 2 }], payments: [{ method: 'cash', amount: 4000 }] })).data;
  assert.equal((await s.biller.post(`/api/bills/${bill.id}/cancel`, { reason: 'changed mind' })).status, 403);
  const ret = { client_key: 'r1', bill_id: bill.id, reason: 'wrong size', lines: [{ bill_line_id: bill.lines[0].id, qty: 1, condition: 'resalable' }], refunds: [{ method: 'cash', amount: 2000 }] };
  const late = await s.biller.post('/api/returns', { ...ret, client_key: 'r-late', late_ok: true });
  assert.equal(late.status, 403);
  assert.match(late.data.error, /admin can approve/);
  assert.equal((await s.biller.post('/api/exchanges', { ...ret, client_key: 'x-late', late_ok: true })).status, 403);
  const normal = await s.biller.post('/api/returns', ret);
  assert.equal(normal.status, 201, JSON.stringify(normal.data));
  assert.equal((await s.owner.post(`/api/bills/${bill.id}/cancel`, { reason: 'test' })).status, 400); // has a return, so even the admin is refused: earlier rule still holds
  await s.close();
});

test('records remember who made them, and the activity log names the person', async () => {
  const s = await seeded();
  const bill = (await s.biller.post('/api/bills', { client_key: 'b1', lines: [{ item_id: s.item.id, qty: 1 }], payments: [{ method: 'cash', amount: 2000 }] })).data;
  const priya = s.db.prepare("select id from users where username = 'priya'").get().id;
  assert.equal(s.db.prepare('select created_by from bills where id = ?').get(bill.id).created_by, priya);
  // replaying the same saved request by someone else does not change the author
  await s.owner.post('/api/bills', { client_key: 'b1', lines: [{ item_id: s.item.id, qty: 1 }], payments: [{ method: 'cash', amount: 2000 }] });
  assert.equal(s.db.prepare('select created_by from bills where id = ?').get(bill.id).created_by, priya);
  await s.owner.put(`/api/items/${s.item.id}/price`, { price: 2500 });
  await s.owner.post(`/api/bills/${bill.id}/cancel`, { reason: 'duplicate entry' });
  const log = (await s.owner.get('/api/audit')).data;
  const priceLine = log.find((l) => l.detail.startsWith('Price changed'));
  assert.equal(priceLine.user_name, 'Owner');
  assert.match(log.find((l) => l.detail.startsWith('Cancelled bill')).detail, /duplicate entry/);
  await s.close();
});

test('a wrong password is refused, signing out really ends the session, and the cookie is locked down', async () => {
  const s = await seeded({ secureCookie: true });
  const b = s.browser();
  assert.equal((await b.post('/api/auth/login', { username: 'priya', password: 'bad bad bad' })).status, 401);
  assert.equal((await b.get('/api/items')).status, 401);
  const ok = await b.post('/api/auth/login', { username: 'priya', password: 'blouse-2026' });
  const flags = ok.headers.get('set-cookie');
  assert.match(flags, /HttpOnly/); assert.match(flags, /SameSite=Lax/); assert.match(flags, /Secure/); assert.match(flags, /Max-Age=2592000/);
  assert.equal((await b.get('/api/items')).status, 200);
  const old = b.cookie;
  assert.equal((await b.post('/api/auth/logout')).status, 200);
  assert.equal((await b.get('/api/items')).status, 401);
  assert.equal((await b.get('/api/items', { cookie: old })).status, 401); // the old cookie is dead, not just forgotten by the browser
  await s.close();
});

test('a session ends after 30 idle days, and a switched-off person is out at once', async () => {
  const s = await seeded();
  assert.equal((await s.biller.get('/api/items')).status, 200);
  const id = s.db.prepare("select id from users where username = 'priya'").get().id;
  await s.owner.put(`/api/users/${id}`, { active: false });
  assert.equal((await s.biller.get('/api/items')).status, 401);
  assert.equal((await s.owner.get('/api/items')).status, 200);
  s.tick(31 * 24 * 3600 * 1000);
  assert.equal((await s.owner.get('/api/items')).status, 401);
  await s.close();
});

test('five wrong passwords lock the person, and too many tries from one device are stopped', async () => {
  const s = await seeded();
  const b = s.browser();
  for (let i = 0; i < 5; i++) assert.equal((await b.post('/api/auth/login', { username: 'priya', password: 'nope nope' })).status, 401);
  const locked = await b.post('/api/auth/login', { username: 'priya', password: 'blouse-2026' });
  assert.equal(locked.status, 429);
  assert.match(locked.data.error, /Try again in 5 minutes/);
  s.tick(5 * 60 * 1000 + 1000);
  assert.equal((await b.post('/api/auth/login', { username: 'priya', password: 'blouse-2026' })).status, 200);
  // a guesser spreading attempts over many usernames is still stopped by address
  const fresh = await boot();
  const g = fresh.browser();
  let last;
  for (let i = 0; i < 40; i++) last = await g.post('/api/auth/login', { username: 'user' + i, password: 'guess guess' });
  assert.equal(last.status, 429);
  await fresh.close(); await s.close();
});

test('first-time setup: open once, needs the setup code when one is set, and shows in /me', async () => {
  const s = await boot({ setupCode: 'JASMINE-42' });
  const b = s.browser();
  assert.deepEqual((await b.get('/api/auth/me')).data, { user: null, needs_setup: true });
  const body = { name: 'Owner', username: 'owner', password: 'correct horse' };
  assert.equal((await b.post('/api/auth/setup', body)).status, 403);
  assert.equal((await b.post('/api/auth/setup', { ...body, setup_code: 'wrong' })).status, 403);
  assert.equal(s.db.prepare('select count(*) as n from users').get().n, 0);
  const done = await b.post('/api/auth/setup', { ...body, setup_code: 'JASMINE-42' });
  assert.equal(done.status, 201);
  const me = (await b.get('/api/auth/me')).data;
  assert.equal(me.user.role, 'admin'); assert.equal(me.needs_setup, false);
  const again = await s.browser().post('/api/auth/setup', { name: 'Eve', username: 'eve', password: 'correct horse', setup_code: 'JASMINE-42' });
  assert.equal(again.status, 403);
  assert.equal(s.db.prepare('select count(*) as n from users').get().n, 1);
  await s.close();
});

test('requests from another website or without JSON are refused, even with a valid cookie', async () => {
  const s = await seeded();
  const host = new URL(s.base).host;
  const evil = await s.owner.post('/api/bills', {}, { origin: 'https://evil.example' });
  assert.equal(evil.status, 403); assert.equal(evil.data.code, 'origin');
  assert.equal((await s.owner.post('/api/bills', {}, { origin: 'null' })).status, 403);
  const form = await s.owner.call('POST', '/api/settings', undefined, { 'content-type': 'text/plain', origin: s.base });
  assert.equal(form.status, 415);
  const same = await s.owner.put('/api/settings', { tagline: 'hello' }, { origin: 'http://' + host });
  assert.equal(same.status, 200);
  assert.equal((await s.owner.get('/api/settings', { origin: 'https://evil.example' })).status, 200); // reads are not state-changing
  await s.close();
});

test('invoice and credit-note links work without signing in, but show only that one document', async () => {
  const s = await seeded();
  const bill = (await s.biller.post('/api/bills', { client_key: 'b1', customer: { mobile: '9876543210', name: 'Asha' }, lines: [{ item_id: s.item.id, qty: 1 }], payments: [{ method: 'upi', amount: 2000 }] })).data;
  const anon = s.browser();
  const inv = await anon.get(`/api/invoice/${bill.share_token}`);
  assert.equal(inv.status, 200); assert.equal(inv.data.invoice_no, bill.invoice_no);
  assert.equal((await anon.get('/api/invoice/00000000-0000-0000-0000-000000000000')).status, 400);
  assert.equal((await anon.get('/api/bills/' + bill.id)).status, 401);
  assert.equal((await anon.get('/api/customers?q=asha')).status, 401);
  const brand = (await anon.get('/api/brand')).data;
  assert.deepEqual(Object.keys(brand).sort(), ['brand_color', 'logo_v', 'shop_name', 'tagline', 'theme']); // nothing else about the shop leaks (logo_v is just a version label)
  await s.close();
});

test('the app files load without signing in (they hold no data); hidden files and the code do not', async () => {
  const s = await seeded();
  const anon = s.browser();
  assert.equal((await anon.get('/')).status, 200);
  assert.equal((await anon.get('/theme.js')).status, 200);
  for (const p of ['/server.mjs', '/../server.mjs', '/%2e%2e/server.mjs', '/..%2fserver.mjs', '/package.json', '/data/shop.db', '/.env', '/vendor/../../auth.mjs']) {
    const r = await anon.get(p);
    assert.ok(r.status >= 400 && !String(r.data).includes('createServer') && !String(r.data).includes('SQLite format'), `${p} -> ${r.status}`);
  }
  const page = await anon.get('/');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await anon.get('/api/brand')).headers.get('cache-control'), 'no-store');
  await s.close();
});

test('an oversized request is refused, not swallowed', async () => {
  const s = await seeded();
  const r = await s.owner.post('/api/products', { name: 'x'.repeat(1_200_000) });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /too large/);
  await s.close();
});

test('the admin can add people and see the log; passwords are never sent back', async () => {
  const s = await seeded();
  const users = (await s.owner.get('/api/users')).data;
  assert.deepEqual(users.map((u) => u.username).sort(), ['owner', 'priya']);
  assert.ok(!JSON.stringify(users).includes('pw_hash') && !JSON.stringify(users).includes('pbkdf2'));
  const id = users.find((u) => u.username === 'priya').id;
  assert.equal((await s.owner.post(`/api/users/${id}/password`, { password: 'saree-new-77' })).status, 200);
  assert.equal((await s.biller.get('/api/items')).status, 401); // reset signs her out
  assert.equal((await s.browser().post('/api/auth/login', { username: 'priya', password: 'saree-new-77' })).status, 200);
  assert.equal((await s.owner.put(`/api/users/${users.find((u) => u.username === 'owner').id}`, { active: false })).status, 400); // not yourself
  assert.ok(listAudit(s.db).some((l) => l.action === 'password_reset'));
  await s.close();
});

test('the home-screen manifest carries the shop name and colour, and needs no sign-in', async () => {
  const s = await seeded();
  const anon = s.browser();
  let m = (await anon.get('/manifest.webmanifest')).data;
  assert.equal(m.name, 'Test Boutique'); assert.equal(m.theme_color, '#004441'); assert.equal(m.display, 'standalone');
  await s.owner.put('/api/settings', { theme: 'jasmine' });
  assert.equal((await anon.get('/manifest.webmanifest')).data.theme_color, '#1d6b57');
  await s.owner.put('/api/settings', { brand_color: '#336699' });
  assert.equal((await anon.get('/manifest.webmanifest')).data.theme_color, '#336699');
  const icon = await fetch(s.base + '/icon-192.png');
  assert.equal(icon.status, 200); assert.equal(icon.headers.get('content-type'), 'image/png');
  await s.close();
});

// ---- served from a sub-path, as in fawlabs.in/tillo
test('under /tillo: the app, the API and the cookie all live there; /tillo and /tillo/ both show the app, with no redirect', async () => {
  const s = await boot({ basePath: '/tillo' });
  const raw = (p, init = {}) => fetch(s.base + p, { redirect: 'manual', ...init });
  // No redirect either way: a site in front that strips trailing slashes would otherwise bounce visitors between the two forms forever.
  for (const p of ['/tillo', '/tillo/', '/tillo?x=1']) {
    const r = await raw(p);
    assert.equal(r.status, 200, p);
    assert.ok((await r.text()).includes('<base href="/tillo/">'), `${p}: pages must learn their base`);
  }
  const page = await (await raw('/tillo/')).text();
  assert.ok((await (await raw('/tillo/invoice.html')).text()).includes('<base href="/tillo/">'));
  assert.equal((await raw('/tillo/theme.js')).status, 200);

  const body = { name: 'Owner', username: 'owner', password: 'correct horse' };
  const setup = await raw('/tillo/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(setup.status, 201);
  const cookie = setup.headers.get('set-cookie');
  assert.match(cookie, /^tillo_sid=/); assert.match(cookie, /Path=\/tillo;/);
  const sid = cookie.split(';')[0];
  assert.equal((await raw('/tillo/api/items', { headers: { cookie: sid } })).status, 200);
  assert.equal((await raw('/api/items', { headers: { cookie: sid } })).status, 200); // a proxy that strips the prefix works too
  assert.equal((await raw('/tillo/api/items')).status, 401);

  const m = await (await raw('/tillo/manifest.webmanifest')).json();
  assert.equal(m.start_url, '/tillo/'); assert.equal(m.scope, '/tillo/');
  assert.deepEqual(m.icons.map((i) => i.src), ['/tillo/icon-192.png', '/tillo/icon-512.png']);
  for (const p of ['/tillo/../server.mjs', '/tillo/%2e%2e/server.mjs', '/tillo/.env']) {
    const r = await raw(p);
    assert.ok(r.status >= 400 || !(await r.text()).includes('createServer'), p);
  }
  await s.close();
});

test('at the root of a domain nothing changes: base is "/", cookie path is "/"', async () => {
  const s = await boot();
  const page = await (await fetch(s.base + '/')).text();
  assert.ok(page.includes('<base href="/">'));
  const r = await fetch(s.base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'O', username: 'owner', password: 'correct horse' }) });
  assert.match(r.headers.get('set-cookie'), /Path=\/;/);
  assert.equal((await (await fetch(s.base + '/manifest.webmanifest')).json()).start_url, '/');
  await s.close();
});

test('the base path setting accepts plain paths only', async () => {
  const { cleanBase } = await import('../server.mjs');
  assert.equal(cleanBase('tillo'), '/tillo'); assert.equal(cleanBase('/tillo/'), '/tillo'); assert.equal(cleanBase(''), ''); assert.equal(cleanBase(undefined), '');
  assert.equal(cleanBase('/apps/tillo'), '/apps/tillo');
  for (const bad of ['/a b', '/../x', '/x/..', '/x?y', '//evil.com', '/"quoted"', '/<script>']) assert.throws(() => cleanBase(bad), /BASE_PATH/, bad);
});

test('no page or script asks for an address from the site root (that would break under /tillo)', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../public/', import.meta.url);
  const hits = [];
  for (const f of readdirSync(dir).filter((n) => /\.(html|js)$/.test(n))) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    text.split('\n').forEach((line, i) => {
      if (/(['"`])\/(api|invoice|creditnote|jobsheet|labels|manifest|apple|icon|vendor|theme|app|auth)[./]/.test(line) || /(href|src)="\/[a-z]/.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('the admin can download a full backup; it holds the shop data but never passwords or sign-in tokens', async () => {
  const s = await seeded();
  await s.biller.post('/api/bills', { client_key: 'b1', customer: { mobile: '9876543210', name: 'Asha' }, lines: [{ item_id: s.item.id, qty: 1 }], payments: [{ method: 'cash', amount: 2000 }] });
  assert.equal((await s.biller.get('/api/backup.json')).status, 403);
  const r = await s.owner.get('/api/backup.json');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="tillo-backup-\d{4}-\d{2}-\d{2}\.json"/);
  const b = r.data;
  assert.equal(b.app, 'tillo');
  assert.equal(b.tables.bills.length, 1); assert.equal(b.tables.customers[0].name, 'Asha'); assert.equal(b.tables.items.length, 1);
  assert.ok(!('sessions' in b.tables));
  const text = JSON.stringify(b);
  for (const secret of ['pw_hash', 'pbkdf2', 'correct horse', 'blouse-2026', 'token_hash']) assert.ok(!text.includes(secret), `backup leaked ${secret}`);
  assert.ok((await s.owner.get('/api/audit')).data.some((l) => l.action === 'export' && /full backup/.test(l.detail)));
  await s.close();
});

test('the dashboard is for admins, and a delivered order counts as the sale of whoever delivered it', async () => {
  const s = await seeded({ now: () => Date.now() }); // the bills below are stamped with the real date, so the dashboard must read the real date too
  assert.equal((await s.biller.get('/api/dashboard')).status, 403);
  assert.equal((await s.browser().get('/api/dashboard')).status, 401);
  const o = (await s.biller.post('/api/orders', { client_key: 'o1', customer: { mobile: '9848012345', name: 'Lakshmi' }, due_date: '2099-01-01', lines: [{ garment: 'Blouse', price: 800 }] })).data;
  await s.biller.post(`/api/orders/${o.id}/status`, { status: 'ready' });
  const done = (await s.biller.post(`/api/orders/${o.id}/deliver`, { payments: [{ method: 'cash', amount: 800 }] })).data;
  const priya = s.db.prepare("select id from users where username = 'priya'").get().id;
  assert.equal(s.db.prepare('select created_by from bills where id = ?').get(done.bill.id).created_by, priya);
  const d = (await s.owner.get('/api/dashboard')).data;
  assert.deepEqual(d.staff.today.map((x) => [x.name, x.bills, x.sales_paise]), [['Priya', 1, 80000]]);
  await s.close();
});

test('behind a front site (fawlabs.in passing /tillo through): its public address is trusted only when it matches exactly', async () => {
  const s = await boot({ basePath: '/tillo', publicHost: 'fawlabs.in', trustProxy: true });
  const send = (path, body, headers) => fetch(s.base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const via = (ip, extra = {}) => ({ 'x-forwarded-host': 'fawlabs.in', origin: 'https://fawlabs.in', ...(ip ? { 'x-forwarded-for': ip } : {}), ...extra });
  const owner = { name: 'O', username: 'owner', password: 'correct horse' };

  // a browser on fawlabs.in, reaching the app through the front site, can sign up and sign in
  assert.equal((await fetch(s.base + '/tillo')).status, 200);
  assert.equal((await send('/tillo/api/auth/setup', owner, via('203.0.113.9'))).status, 201);
  assert.equal((await send('/tillo/api/auth/login', owner, via('203.0.113.9'))).status, 200);

  // but another site cannot act as that browser, and nobody can borrow the public address by just claiming it
  assert.equal((await send('/tillo/api/auth/login', owner, via('203.0.113.9', { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await send('/tillo/api/auth/login', owner, { 'x-forwarded-host': 'evil.example', origin: 'https://evil.example' })).status, 403); // a host we do not know is not believed
  assert.equal((await send('/tillo/api/auth/login', owner, { origin: 'https://fawlabs.in' })).status, 403);                                         // a direct call cannot use the public address
  assert.equal((await send('/tillo/api/auth/login', owner, { 'x-forwarded-host': 'evil.example', origin: 'https://fawlabs.in' })).status, 403);     // a wrong forwarded host cannot make the public address count
  assert.equal((await send('/tillo/api/auth/login', owner, { 'x-forwarded-host': 'fawlabs.in.evil.example', origin: 'https://fawlabs.in.evil.example' })).status, 403);

  // the sign-in limit counts the real visitor, not the front site: one visitor is stopped, another is not
  let last;
  for (let i = 0; i < 31; i++) last = await send('/tillo/api/auth/login', { username: 'nobody' + i, password: 'guess guess' }, via('198.51.100.1'));
  assert.equal(last.status, 429);
  assert.equal((await send('/tillo/api/auth/login', { username: 'someone', password: 'guess guess' }, via('198.51.100.2'))).status, 401);

  // with no visitor address at all, nobody is lumped into one bucket and locked out together
  for (let i = 0; i < 40; i++) last = await send('/tillo/api/auth/login', { username: 'anon' + i, password: 'guess guess' }, via(null));
  assert.equal(last.status, 401);
  await s.close();
});

test('clean addresses: /welcome shows the landing page, under /tillo too, and nothing private is reachable this way', async () => {
  for (const options of [{}, { basePath: '/tillo' }]) {
    const s = await boot(options);
    const root = options.basePath ?? '';
    const page = await fetch(`${s.base}${root}/welcome`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const text = await page.text();
    assert.ok(text.includes(`<base href="${root}/">`) && text.includes('Billing and stock for'));
    assert.equal((await fetch(`${s.base}${root}/welcome.html`)).status, 200);
    for (const p of ['/nothing-here', '/server', '/auth', '/db', '/package', '/worker']) assert.equal((await fetch(`${s.base}${root}${p}`)).status, 404, p); // no .html file of that name: no guessing at source files
    const api = await fetch(`${s.base}${root}/api/welcome`);                                                                                    // the API is still the API: an unknown route is a JSON "not found", never a page
    assert.equal(api.status, 404); assert.match(api.headers.get('content-type'), /json/);
    await s.close();
  }
});

test('the server labels files correctly: pictures, fonts and text', async () => {
  const s = await boot();
  const type = async (p) => (await fetch(s.base + p)).headers.get('content-type');
  assert.equal(await type('/brand/shots/home.jpg'), 'image/jpeg');
  assert.equal(await type('/icon-192.png'), 'image/png');
  assert.equal(await type('/fonts/plus-jakarta-sans-latin.woff2'), 'font/woff2');
  assert.match(await type('/fonts/OFL-plus-jakarta-sans.txt'), /text\/plain/);
  assert.match(await type('/welcome'), /text\/html/);
  await s.close();
});


// ---------- two-factor sign-in over HTTP ----------
// The server's sign-in settings are shared by everything in this file, so each of these puts them back when it finishes.
const SECRET = 'http-test-auth-secret-0123456789abcd', RECOVERY = 'http-test-recovery-key-0123456789abcdef';
async function secure(t, options = {}) {
  authModule.configureAuth({ authSecret: SECRET });
  t.after(() => authModule.configureAuth({ authSecret: '' }));
  return boot({ authSecret: SECRET, ...options });
}
const OWNER = { name: 'Owner', username: 'owner', password: 'correct horse' };
const code = (s, b32) => tf.totpAt(tf.b32decode(b32), s.now());
// An owner who has signed up and switched two-factor on. Returns their browser, the secret key and the recovery codes.
async function enrolled(s, user = OWNER, password = OWNER.password, existing) {
  const b = existing ?? s.browser();
  if (!existing) assert.equal((await b.post('/api/auth/setup', user)).status, 201);
  const start = (await b.post('/api/auth/2fa/start', { password })).data;
  const done = await b.post('/api/auth/2fa/enable', { code: await code(s, start.secret) });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  return { browser: b, secret: start.secret, codes: done.data.recovery_codes };
}

test('two-factor: an admin must set it up before anything else works, and the server enforces it, not just the page', async (t) => {
  const s = await secure(t);
  const owner = s.browser();
  assert.equal((await owner.post('/api/auth/setup', OWNER)).status, 201);

  // signed in, but not allowed to do anything yet
  for (const p of ['/api/items', '/api/bills', '/api/settings', '/api/users', '/api/reports']) {
    const r = await owner.get(p);
    assert.equal(r.status, 403, p); assert.equal(r.data.code, 'needs_2fa', p);
  }
  assert.equal((await owner.post('/api/products', { name: 'X', variants: [{ price: 1 }] })).status, 403);
  const me = (await owner.get('/api/auth/me')).data;
  assert.deepEqual([me.user.twofa, me.two_factor.required, me.two_factor.enabled, me.two_factor.available], [false, true, false, true]);
  assert.equal((await owner.get('/api/brand')).status, 200);                    // the open doors stay open

  // set up
  assert.equal((await owner.post('/api/auth/2fa/start', { password: 'not it' })).status, 400);
  const start = (await owner.post('/api/auth/2fa/start', { password: OWNER.password })).data;
  assert.match(start.uri, /^otpauth:\/\/totp\//);
  assert.equal((await owner.post('/api/auth/2fa/enable', { code: '000000' })).status, 400);
  assert.equal((await owner.get('/api/items')).status, 403);                    // a wrong code does not open the door
  const done = await owner.post('/api/auth/2fa/enable', { code: await code(s, start.secret) });
  assert.equal(done.status, 200); assert.equal(done.data.recovery_codes.length, 10);
  assert.equal((await owner.get('/api/items')).status, 200);                    // now everything works
  assert.equal((await owner.get('/api/auth/me')).data.two_factor.enabled, true);
  await s.close();
});

test('two-factor: billers are not asked under the default rule, and are the moment the owner says everyone', async (t) => {
  const s = await secure(t);
  const { browser: owner } = await enrolled(s);
  assert.equal((await owner.post('/api/users', { name: 'Priya', username: 'priya', password: 'blouse-2026', role: 'biller' })).status, 201);
  const priya = s.browser();
  assert.equal((await priya.post('/api/auth/login', { username: 'priya', password: 'blouse-2026' })).status, 200);
  assert.equal((await priya.get('/api/items')).status, 200);                    // not asked

  assert.equal((await owner.put('/api/settings', { require_2fa: 'nobody' })).status, 400);     // the rule can only be tightened, never switched off
  assert.equal((await priya.put('/api/settings', { require_2fa: 'everyone' })).status, 403);   // and only an admin can change it
  assert.equal((await owner.put('/api/settings', { require_2fa: 'everyone' })).status, 200);
  const gated = await priya.get('/api/items');                                  // the same open session is stopped at once
  assert.equal(gated.status, 403); assert.equal(gated.data.code, 'needs_2fa');
  await enrolled(s, null, 'blouse-2026', priya);
  assert.equal((await priya.get('/api/items')).status, 200);
  await s.close();
});

test('two-factor: signing in needs the code, a used code is dead, a recovery code works once, and guessing is stopped', async (t) => {
  const s = await secure(t);
  const { secret, codes } = await enrolled(s);
  s.tick(31_000);
  const fresh = s.browser();

  const noCode = await fresh.post('/api/auth/login', OWNER);
  assert.equal(noCode.status, 401); assert.equal(noCode.data.code, 'code_required');
  assert.equal(noCode.headers.get('set-cookie'), null);                         // no cookie, no session, until the code is proven
  assert.equal((await fresh.get('/api/items')).status, 401);
  const wrong = await fresh.post('/api/auth/login', { ...OWNER, code: '000000' });
  assert.equal(wrong.status, 401); assert.equal(wrong.data.code, 'bad_code');

  const good = await code(s, secret);
  const ok = await fresh.post('/api/auth/login', { ...OWNER, code: good });
  assert.equal(ok.status, 200); assert.match(ok.headers.get('set-cookie'), /tillo_sid=/);
  assert.equal((await fresh.get('/api/items')).status, 200);
  assert.equal((await s.browser().post('/api/auth/login', { ...OWNER, code: good })).data.code, 'bad_code'); // the same code, seconds later, from anywhere

  const viaRecovery = await s.browser().post('/api/auth/login', { ...OWNER, code: codes[0].toLowerCase() });
  assert.equal(viaRecovery.status, 200); assert.equal(viaRecovery.data.recovery_left, 9);
  assert.equal((await s.browser().post('/api/auth/login', { ...OWNER, code: codes[0] })).data.code, 'bad_code'); // used

  // someone with the password tries six-digit codes: five wrong ones lock the account for five minutes
  const thief = s.browser();
  let last;
  for (let i = 0; i < 5; i++) last = await thief.post('/api/auth/login', { ...OWNER, code: String(111111 + i) });
  last = await thief.post('/api/auth/login', { ...OWNER, code: await code(s, secret) });
  assert.equal(last.status, 429); assert.match(last.data.error, /Try again in 5 minutes/);
  await s.close();
});

test('two-factor: its routes need a signed-in person, JSON from this site, and an admin to clear someone else\'s', async (t) => {
  const s = await secure(t);
  const { browser: owner } = await enrolled(s);
  assert.equal((await owner.post('/api/users', { name: 'Priya', username: 'priya', password: 'blouse-2026', role: 'biller' })).status, 201);
  const anon = s.browser();
  for (const p of ['start', 'enable', 'disable', 'recovery-codes']) assert.equal((await anon.post(`/api/auth/2fa/${p}`, {})).status, 401, p);
  assert.equal((await owner.post('/api/auth/2fa/start', { password: OWNER.password }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await owner.call('POST', '/api/auth/2fa/start', undefined, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await owner.post('/api/auth/2fa/nonsense', {})).status, 404);

  // clearing someone else's: admin only; it signs them out
  const priya = s.browser();
  await priya.post('/api/auth/login', { username: 'priya', password: 'blouse-2026' });
  const { codes } = await enrolled(s, null, 'blouse-2026', priya);
  const id = (await owner.get('/api/users')).data.find((u) => u.username === 'priya').id;
  assert.equal((await priya.post(`/api/users/${id}/2fa/reset`, {})).status, 403);
  assert.equal((await owner.post(`/api/users/${id}/2fa/reset`, {})).status, 200);
  assert.equal((await priya.get('/api/items')).status, 401);                    // signed out
  const again = await s.browser().post('/api/auth/login', { username: 'priya', password: 'blouse-2026' });
  assert.equal(again.status, 200);                                              // no code asked any more
  assert.equal((await s.browser().post('/api/auth/login', { username: 'priya', password: 'blouse-2026', code: codes[0] })).status, 200); // and a leftover code is just ignored
  assert.equal((await owner.get('/api/users')).data.find((u) => u.username === 'priya').totp_enabled, 0);
  await s.close();
});

test('two-factor: the people list says who has it on, and backups never hold a secret or a recovery code', async (t) => {
  const s = await secure(t);
  const { browser: owner, secret, codes } = await enrolled(s);
  const users = (await owner.get('/api/users')).data;
  assert.equal(users[0].totp_enabled, 1);
  const backup = (await owner.get('/api/backup.json')).data;
  const text = JSON.stringify(backup);
  for (const bad of [secret, 'totp_secret', 'totp_pending', 'pw_hash', 'code_hash', 'v1.', ...codes.map((c) => c.replace('-', ''))]) assert.ok(!text.includes(bad), `backup holds ${bad}`);
  await s.close();
});

test('operator recovery does not exist unless a key is set, resists guessing, and when used forces a new password', async (t) => {
  // no key set: the door is not there
  const none = await secure(t);
  assert.equal((await none.browser().post('/api/auth/recover', { key: 'x'.repeat(30), username: 'owner', new_password: 'a-new-password-1' })).status, 404);
  await none.close();

  const s = await secure(t, { recoveryKey: RECOVERY });
  const { browser: oldSession } = await enrolled(s);
  const attacker = s.browser();
  const body = (key) => ({ key, username: 'owner', new_password: 'attackers-choice-1' });
  assert.equal((await attacker.post('/api/auth/recover', body('wrong'))).status, 403);
  assert.equal((await attacker.post('/api/auth/recover', body(RECOVERY.slice(0, -1) + 'X'))).status, 403);
  assert.equal((await oldSession.get('/api/items')).status, 200);               // nothing changed
  for (let i = 0; i < 3; i++) await attacker.post('/api/auth/recover', body('guess' + i));
  const blocked = await attacker.post('/api/auth/recover', body(RECOVERY));      // five wrong in ten minutes: even the right key waits
  assert.equal(blocked.status, 429);
  assert.equal((await oldSession.get('/api/items')).status, 200);
  assert.ok(listAudit(s.db).filter((l) => l.action === 'recovery_failed').length >= 5);
  s.tick(11 * 60_000);

  // the operator, with the key
  const done = await attacker.post('/api/auth/recover', { key: RECOVERY, username: 'owner', new_password: 'a-new-password-1' });
  assert.equal(done.status, 200);
  assert.equal((await oldSession.get('/api/items')).status, 401);               // everyone signed in as them is signed out
  const owner = s.browser();
  assert.equal((await owner.post('/api/auth/login', { username: 'owner', password: 'correct horse' })).status, 401);   // the old password is gone
  const login = await owner.post('/api/auth/login', { username: 'owner', password: 'a-new-password-1' });
  assert.equal(login.status, 200);                                              // no code asked: two-factor was cleared
  assert.equal(login.data.user.must_change_password, true);
  const stuck = await owner.get('/api/items');
  assert.equal(stuck.status, 403); assert.equal(stuck.data.code, 'must_change_password');
  assert.equal((await owner.post('/api/auth/password', { current: 'a-new-password-1', next: 'weak' })).status, 400);
  assert.equal((await owner.post('/api/auth/password', { current: 'a-new-password-1', next: 'my-own-choice-77' })).status, 200);
  const next = await owner.get('/api/items');
  assert.equal(next.status, 403); assert.equal(next.data.code, 'needs_2fa');     // and as an admin they set two-factor up again
  assert.ok(listAudit(s.db).some((l) => l.action === 'recovery_used'));
  await s.close();
});

test('without an AUTH_SECRET nothing is required and nobody is locked out, and the page is told it is unavailable', async (t) => {
  authModule.configureAuth({ authSecret: '' });
  const s = await boot();
  const owner = s.browser();
  assert.equal((await owner.post('/api/auth/setup', OWNER)).status, 201);
  assert.equal((await owner.get('/api/items')).status, 200);                    // not gated
  const me = (await owner.get('/api/auth/me')).data;
  assert.deepEqual([me.two_factor.available, me.two_factor.required], [false, false]);
  const start = await owner.post('/api/auth/2fa/start', { password: OWNER.password });
  assert.equal(start.status, 400); assert.match(start.data.error, /not switched on/);
  await s.close();
});

// ---- limits for billers: discounts and money handed back ----
const rupeesNum = (p) => p / 100;
const billOf = (s, qty, extra = {}) => s.biller.post('/api/bills', { client_key: crypto.randomUUID(), lines: [{ item_id: s.item.id, qty }], payments: [{ method: 'cash', amount: 2000 * qty }], ...extra });

test('discounts and refunds are the shop\'s own choice: a biller can give any discount up to the whole bill, and refund any return, with nothing blocked', async () => {
  const s = await seeded();                       // one saree costs ₹2,000
  assert.equal((await billOf(s, 1, { discount: 1000, payments: [{ method: 'cash', amount: 1000 }] })).status, 201, '50% off is allowed');
  assert.equal((await billOf(s, 1, { discount: 2000, payments: [] })).status, 201, 'a free item is allowed too');
  const over = await billOf(s, 1, { discount: 2001, payments: [] });
  assert.equal(over.status, 400); assert.match(over.data.error, /more than the bill/, 'but never more than the bill');
  const o = (await s.biller.post('/api/orders', { client_key: 'od1', customer: { mobile: '9848012345', name: 'Lakshmi' }, due_date: '2099-01-01', lines: [{ garment: 'Blouse', price: 800 }] })).data;
  await s.biller.post(`/api/orders/${o.id}/status`, { status: 'ready' });
  assert.equal((await s.biller.post(`/api/orders/${o.id}/deliver`, { discount: 300, payments: [{ method: 'cash', amount: 500 }] })).status, 200);
  // a big refund by a biller goes through too
  const sale = (await billOf(s, 3)).data;                                  // ₹6,000 in cash
  const refund = await s.biller.post('/api/returns', { client_key: crypto.randomUUID(), bill_id: sale.id, reason: 'Faulty', lines: [{ bill_line_id: sale.lines[0].id, qty: 3, condition: 'resalable' }], refunds: [{ method: 'cash', amount: 6000 }] });
  assert.equal(refund.status, 201, 'no refund limit');
  const log = (await s.owner.get('/api/audit')).data; assert.equal((log.rows ?? log).filter((r) => r.action === 'limit').length, 0, 'nothing was blocked');
});

const order = (who, garment, price, extra = {}) => who.post('/api/orders', { client_key: crypto.randomUUID(), customer: { mobile: '9848012345', name: 'Lakshmi' },
  due_date: '2099-01-01', lines: [{ kind: 'stitching', garment, price, ...extra }] });

test('billers cannot bill work or order advances by hand-made request, and a biller cannot pick a lower GST rate for work', async () => {
  const s = await seeded();
  const hand = await s.biller.post('/api/bills', { client_key: crypto.randomUUID(), service_lines: [{ name: 'Blouse stitching', price: 1, gst_rate: 0 }], payments: [{ method: 'cash', amount: 1 }] });
  assert.equal(hand.status, 400); assert.match(hand.data.error, /through its order/);
  assert.equal((await s.biller.post('/api/bills', { client_key: crypto.randomUUID(), order_id: 1, lines: [{ item_id: s.item.id, qty: 1 }] })).status, 400);
  assert.equal((await s.owner.post('/api/bills', { client_key: crypto.randomUUID(), service_lines: [{ name: 'x', price: 1 }] })).status, 400, 'no one bills work this way');
  assert.equal(s.db.prepare('select count(*) as n from bills').get().n, 0);
  // an exchange's new sale cannot carry work lines either
  const sale = (await billOf(s, 1)).data;
  const ex = await s.owner.post('/api/exchanges', { client_key: crypto.randomUUID(), bill_id: sale.id, reason: 'x', lines: [{ bill_line_id: sale.lines[0].id, qty: 1, condition: 'resalable' }],
    refunds: [], new_bill: { lines: [{ item_id: s.item.id, qty: 1 }], service_lines: [{ name: 'Free work', price: 0, gst_rate: 0 }], payments: [] } });
  assert.equal(ex.status, 201);
  assert.equal(s.db.prepare("select count(*) as n from bill_lines where name = 'Free work'").get().n, 0, 'the work line was ignored');
  // GST on work follows the shop's rate for a biller, whatever the request says; an admin may still choose
  const lo = (await order(s.biller, 'Blouse', 1000, { gst_rate: 0 })).data, hi = (await order(s.owner, 'Blouse', 1000, { gst_rate: 12 })).data;
  assert.equal(lo.lines[0].gst_rate, 5); assert.equal(hi.lines[0].gst_rate, 12);
});

test('profit: only the admin sees it (the figures show what the shop paid), in the report and as a download', async () => {
  const s = await seeded();
  s.db.prepare('update items set last_cost_paise = 120000 where id = ?').run(s.item.id);              // costs ₹1,200; sells for ₹2,000 incl. GST
  assert.equal((await billOf(s, 1)).status, 201);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // bills carry the real clock
  const q = `from=${today}&to=${today}`;
  for (const path of [`/api/reports?${q}`, `/api/reports/profit.csv?${q}`]) {
    assert.equal((await s.biller.get(path)).status, 403, `${path} must be admin only`);
  }
  const rep = (await s.owner.get(`/api/reports?${q}`)).data;
  assert.equal(rep.profit.goods.cost_paise, 120000);
  assert.ok(rep.profit.goods.profit_paise > 0 && rep.profit.goods.margin_pct > 30);
  const csv = await s.owner.get(`/api/reports/profit.csv?${q}`);
  assert.equal(csv.status, 200); assert.match(csv.data, /Silk saree/); assert.match(String(csv.headers.get('content-disposition')), /profit-/);
  const log = (await s.owner.get('/api/audit')).data; assert.ok((log.rows ?? log).some((r) => /Downloaded profit/.test(r.detail)), 'the download is logged');
  // a biller's own item and bill views never carry cost
  assert.equal(JSON.stringify((await s.biller.get('/api/items')).data).includes('last_cost'), false);
});

// ---- the shop's logo
const tinyPng = (pad = 20) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 20, 8, 6, 0, 0, 0, 1, 2, 3, 4,
  ...new Array(pad).fill(5), 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const logoUrl = (bytes = tinyPng()) => `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;

test('logo: only the admin can set or remove it, anyone can see it (invoices and the sign-in page need it), and it is served as a plain picture', async () => {
  const s = await seeded();
  const anon = s.browser();
  assert.equal((await anon.get('/api/logo')).status, 404, 'no logo yet');
  assert.equal((await anon.get('/api/brand')).data.logo_v, '');
  assert.equal((await s.biller.put('/api/logo', { image: logoUrl() })).status, 403, 'a biller cannot change the logo');
  assert.equal((await s.biller.post('/api/logo/remove', {})).status, 403);
  assert.equal((await anon.put('/api/logo', { image: logoUrl() })).status, 401);
  const bytes = tinyPng(50);
  const saved = await s.owner.put('/api/logo', { image: logoUrl(bytes) });
  assert.equal(saved.status, 200); assert.match(saved.data.logo_v, /^[0-9a-f]{10}$/);
  // anyone can fetch it, as a picture, never as something that can run
  const res = await fetch(`${s.base}/api/logo`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(res.headers.get('cache-control'), /immutable/);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [...bytes]);
  // the version label is public so pages can ask for the right picture; invoices carry it too
  assert.equal((await anon.get('/api/brand')).data.logo_v, saved.data.logo_v);
  const bill = (await billOf(s, 1)).data;
  assert.equal((await anon.get(`/api/invoice/${bill.share_token}`)).data.shop.logo_v, saved.data.logo_v);
  const settings = (await s.biller.get('/api/settings')).data;
  assert.equal(JSON.stringify(settings).includes('iVBOR'), false, 'the picture is not inside settings');
  assert.equal('logo_data' in settings, false);
  assert.equal((await anon.get(`/api/invoice/${bill.share_token}`)).data.shop.logo_data, undefined);
  // the change is in the activity log
  const log = (await s.owner.get('/api/audit')).data; assert.ok((log.rows ?? log).some((r) => /logo changed/i.test(r.detail)));
  // removing it
  assert.equal((await s.owner.post('/api/logo/remove', {})).status, 200);
  assert.equal((await anon.get('/api/logo')).status, 404);
  assert.equal((await anon.get('/api/brand')).data.logo_v, '');
});

test('logo: bad pictures are refused over the wire and change nothing; a request from another website is refused', async () => {
  const s = await seeded();
  const good = await s.owner.put('/api/logo', { image: logoUrl() });
  const keep = good.data.logo_v;
  const svg = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'.repeat(3)).toString('base64')}`;
  for (const image of [svg, 'not a picture', '', null, 5, logoUrl(new TextEncoder().encode('<script>alert(1)</script>'.repeat(5))), logoUrl(tinyPng(200_000))]) {
    const r = await s.owner.put('/api/logo', { image });
    assert.equal(r.status, 400, `${String(image).slice(0, 30)} must be refused`);
  }
  assert.equal((await s.owner.put('/api/logo', {})).status, 400);
  assert.equal((await s.owner.get('/api/brand')).data.logo_v, keep, 'the good logo is still there');
  const cross = await s.owner.put('/api/logo', { image: logoUrl(tinyPng(77)) }, { origin: 'https://evil.example' });
  assert.notEqual(cross.status, 200, 'another website cannot change the logo');
  assert.equal((await s.owner.get('/api/brand')).data.logo_v, keep);
  // a stored type that is not a picture is never served
  s.db.prepare("update settings set value = 'text/html' where key = 'logo_type'").run();
  assert.equal((await s.browser().get('/api/logo')).status, 404);
});

test('a mistyped address shows a small page with a way back (not raw code), while addresses under /api keep their plain answers', async () => {
  const s = await boot();
  const anon = s.browser();
  const page = await anon.get('/this-page-does-not-exist');
  assert.equal(page.status, 404);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.data, /That page was not found/); assert.match(page.data, /href="\/"/);
  assert.doesNotMatch(page.data, /"error"/, 'no raw JSON on a page a person sees');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(!page.data.includes('<script'), 'the page runs no script');
  const api = await anon.get('/api/this-does-not-exist');
  assert.equal(api.status, 404); assert.deepEqual(api.data, { error: 'Not found' });
  assert.equal((await anon.get('/.env')).status >= 400, true);
  await s.close();
  // under a sub-path the way back goes to the sub-path
  const t = await boot({ env: { BASE_PATH: '/tillo' } });
  const sub = await t.browser().get('/tillo/nothing-here');
  assert.equal(sub.status, 404); assert.match(sub.data, /href="\/tillo\/"/);
  await t.close();
});

test('invoice and credit-note pages explain a bad link in plain words instead of showing a bare code word', () => {
  for (const f of ['invoice.html', 'creditnote.html']) {
    const html = readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
    assert.match(html, /link is not working/, f);
    assert.match(html, /ask the shop to send it again/i, f);
    assert.doesNotMatch(html, /textContent = e\.message/, `${f} must not dump the raw error`);
  }
});

test('every kind of activity-log entry has a plain name on the Activity screen (no raw code words like two_factor_on)', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const actions = new Set();
  for (const f of ['app.mjs', 'auth.mjs', 'billing.mjs', 'orders.mjs', 'returns.mjs', 'purchasing.mjs', 'logo.mjs']) {
    for (const m of read(f).matchAll(/\baudit\(\s*db\s*,[^,]+,\s*'([a-z_]+)'/g)) actions.add(m[1]);
  }
  actions.add('change'); actions.add('export'); // written by the route table's notes
  const names = read('public/app.js').match(/const LOG_NAMES = \{([\s\S]*?)\};/)[1];
  const missing = [...actions].filter((a) => !new RegExp(`\\b${a}\\s*:`).test(names));
  assert.deepEqual(missing, [], `these log entries would show a raw code word: ${missing.join(', ')}`);
});

test('categories and codes over HTTP: billers may read the list but not change it; every change is in the activity log', async () => {
  const s = await seeded();
  assert.equal((await s.biller.get('/api/categories')).status, 200);
  assert.ok((await s.biller.get('/api/categories')).data.length >= 13);
  for (const [m, p, b] of [['POST', '/api/categories', { name: 'Hijack' }], ['PUT', '/api/categories/1', { name: 'Hijack' }], ['POST', '/api/categories/reorder', { ids: [2, 1] }],
    ['PUT', `/api/products/${s.item.product_id}`, { name: 'Hijack' }], ['POST', `/api/products/${s.item.product_id}/items`, { variants: [{ size: 'S', price: 1 }] }], ['PUT', `/api/items/${s.item.id}/sku`, { sku: 'HIJACK' }], ['GET', '/api/style-code']])
    assert.equal((await s.biller.call(m, p, b)).status, 403, `${m} ${p}`);
  const cat = (await s.owner.post('/api/categories', { name: 'Pattu lehenga' })).data;
  assert.equal(cat.prefix, 'PAT');
  const made = (await s.owner.post('/api/products', { name: 'Bridal lehenga', category_id: cat.id, variants: [{ size: 'M', price: 25000, qty: 1 }, { size: 'L', price: 26000, qty: 1 }] })).data;
  assert.deepEqual(made.map((m) => m.sku), ['PAT-0001-M', 'PAT-0001-L']);
  assert.equal((await s.owner.get(`/api/style-code?category_id=${cat.id}`)).data.style_code, 'PAT-0002');
  assert.equal((await s.owner.put(`/api/items/${made[0].id}/sku`, { sku: 'bridal m' })).data.sku, 'BRIDALM');
  assert.equal((await s.owner.put(`/api/items/${made[1].id}/sku`, { sku: 'BRIDALM' })).status, 400);
  const added = await s.owner.post(`/api/products/${made[0].product_id}/items`, { variants: [{ size: 'XL', price: 27000, qty: 2 }] });
  assert.equal(added.status, 201); assert.equal(added.data[0].sku, 'PAT-0001-XL');
  assert.equal((await s.owner.post('/api/products', { name: 'Bad', variants: [{ size: 'M, L', price: 1 }] })).status, 400);
  const log = (await s.owner.get('/api/audit?limit=50')).data.map((r) => r.detail).join('\n');
  assert.match(log, /Added category Pattu lehenga/); assert.match(log, /SKU changed on item/); assert.match(log, /Added 1 size to "Bridal lehenga"/);
  await s.close();
});

test('stock over HTTP: pages with a next marker, billers never get costs, search works, big-shop backup comes in slices', async () => {
  const s = await seeded();
  for (let p = 0; p < 12; p++) await s.owner.post('/api/products', { name: `Kurti ${p}`, category: 'Kurti', variants: ['S', 'M', 'L', 'XL'].map((z) => ({ size: z, colour: 'Blue', price: 500, qty: 2 })) });
  const first = (await s.biller.get('/api/stock')).data;
  assert.equal(first.products.length, 13); assert.equal(first.next, null); assert.equal(first.totals.products, 13);
  assert.equal((await s.biller.get('/api/stock?limit=5')).data.next, 5);
  const page = (await s.biller.get('/api/items?q=kurti%20blue%20m&limit=5')).data;
  assert.equal(page.items.length, 5); assert.equal(page.next, 5); assert.ok(page.items.every((i) => !('last_cost_paise' in i)));
  const detail = (await s.biller.get(`/api/stock/${first.products[0].id}`)).data;
  assert.ok(detail.items.length > 0 && detail.items.every((i) => !('last_cost_paise' in i)));
  assert.equal((await s.biller.get('/api/labels/select')).status, 403);
  assert.equal((await s.owner.get('/api/labels/select?q=kurti')).data.items.length, 48);
  // backup in slices: the list, then a slice; the old one-file download still works for a small shop
  assert.equal((await s.biller.get('/api/backup-parts')).status, 403);
  const parts = (await s.owner.get('/api/backup-parts')).data;
  assert.ok(parts.tables.some((t) => t.name === 'items' && t.rows === 49));
  const slice = (await s.owner.get('/api/backup-part?table=items&after=0')).data;
  assert.equal(slice.rows.length, 49); assert.equal(slice.next, null); assert.ok(!('search' in slice.rows[0]));
  assert.equal((await s.owner.get('/api/backup-part?table=sessions')).status, 400);
  assert.equal((await s.owner.get('/api/backup-part?table=items_fts_data')).status, 400);
  assert.equal((await s.owner.get('/api/backup.json')).status, 200);
  const log = (await s.owner.get('/api/audit?limit=20')).data.map((r) => r.detail).join('\n');
  assert.match(log, /Started a full backup download/);
  await s.close();
});

// ---- receipts: photos of supplier bills
const fakeFile = (head, n = 3000) => { const b = new Uint8Array(n).fill(7); b.set(head); return Buffer.from(b).toString('base64'); };
const JPG = [0xff, 0xd8, 0xff, 0xe0], PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
async function withBill() {
  const s = await seeded();
  const sup = (await s.owner.post('/api/suppliers', { name: 'Sri Textiles' })).data;
  const pu = (await s.owner.post('/api/purchases', { client_key: 'p1', supplier_id: sup.id, bill_no: 'A1', bill_date: '2026-12-01', lines: [{ item_id: s.item.id, qty: 2, cost: 1000, gst_rate: 5 }] })).data;
  return { ...s, pu };
}

test('receipts: a real photo or PDF is kept and served back to the admin only, with a fixed type that cannot run as a page', async () => {
  const s = await withBill();
  for (const [head, mime] of [[JPG, 'image/jpeg'], [PNG, 'image/png'], [WEBP, 'image/webp'], [PDF, 'application/pdf']]) {
    const r = await s.owner.post(`/api/purchases/${s.pu.id}/files`, { name: 'x.html', data: fakeFile(head) });
    assert.equal(r.status, 201, mime); assert.equal(r.data.mime, mime);
    const got = await fetch(s.base + `/api/purchases/${s.pu.id}/files/${r.data.id}`, { headers: { cookie: s.owner.cookie } });
    assert.equal(got.status, 200); assert.equal(got.headers.get('content-type'), mime, 'the type comes from the file, not from its name');
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff'); assert.match(got.headers.get('cache-control'), /private, no-store/);
    assert.equal(Buffer.from(await got.arrayBuffer()).toString('base64'), fakeFile(head));
    assert.equal(s.owner.cookie.includes('tillo'), true);
  }
  // things that are not photos are refused, however they are named
  for (const [what, data] of [['a web page', Buffer.from('<html><script>alert(1)</script></html>' + ' '.repeat(50)).toString('base64')], ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>' + ' '.repeat(50)).toString('base64')], ['a GIF', fakeFile([0x47, 0x49, 0x46, 0x38])], ['not base64', '!!!'], ['empty', '']]) {
    assert.equal((await s.owner.post(`/api/purchases/${s.pu.id}/files`, { name: 'bill.jpg', data })).status, 400, what);
  }
  const list = (await s.owner.get('/api/purchases')).data;
  assert.equal(list[0].file_count, 4);
  assert.equal((await s.owner.get(`/api/purchases/${s.pu.id}`)).data.files.length, 4);
  assert.equal((await s.owner.get('/api/receipts/usage')).data.files, 4);
  await s.close();
});

test('receipts: only signed-in admins, from this site, as JSON; 6 files at most; 1.5 MB each; other requests keep the 1 MB limit', async () => {
  const s = await withBill();
  const url = `/api/purchases/${s.pu.id}/files`, ok = { name: 'a.jpg', data: fakeFile(JPG) };
  assert.equal((await s.browser().post(url, ok)).status, 401);
  assert.equal((await s.biller.post(url, ok)).status, 403);
  const up = (await s.owner.post(url, ok)).data;
  assert.equal((await s.biller.get(`${url}/${up.id}`)).status, 403); assert.equal((await s.browser().get(`${url}/${up.id}`)).status, 401);
  assert.equal((await s.biller.post(`${url}/${up.id}/remove`)).status, 403);
  assert.equal((await s.owner.post(url, ok, { origin: 'https://evil.example' })).status, 403, 'another site cannot upload');
  assert.equal((await s.owner.call('POST', url, ok, { 'content-type': 'text/plain' })).status, 415, 'it must be JSON');
  assert.equal((await s.owner.post(url, { name: 'big.jpg', data: fakeFile(JPG, 1_500_001) })).status, 400, 'a file over 1.5 MB is refused with a message');
  assert.match((await s.owner.post(url, { name: 'big.jpg', data: fakeFile(JPG, 1_500_001) })).data.error, /too big/);
  assert.equal((await s.owner.post(url, { name: 'edge.jpg', data: fakeFile(JPG, 1_500_000) })).status, 201, 'exactly 1.5 MB is fine');
  assert.equal((await s.owner.post(url, { name: 'huge.jpg', data: 'A'.repeat(2_300_000) })).status, 400, 'a request over the upload limit is refused before it is read');
  assert.match((await s.owner.post(url, { name: 'huge.jpg', data: 'A'.repeat(2_300_000) })).data.error, /too large/);
  assert.equal((await s.owner.post('/api/products', { name: 'N', variants: [{ price: 1, colour: 'x'.repeat(1_100_000) }] })).status, 400, 'everything else keeps the 1 MB limit');
  for (let i = 0; i < 3; i++) assert.equal((await s.owner.post(url, ok)).status, 201);           // 1 + edge + 3 = 5 ... one more fits
  assert.equal((await s.owner.post(url, ok)).status, 201);
  const seventh = await s.owner.post(url, ok);
  assert.equal(seventh.status, 400); assert.match(seventh.data.error, /6 photos at most/);
  assert.equal((await s.owner.post('/api/purchases/9999/files', ok)).status, 400);
  await s.close();
});

test('receipts: removing and adding later work, a cancelled bill keeps its photos, and the activity log says who did what', async () => {
  const s = await withBill();
  const url = `/api/purchases/${s.pu.id}/files`;
  const a = (await s.owner.post(url, { name: 'front.jpg', data: fakeFile(JPG) })).data, b = (await s.owner.post(url, { name: 'back.png', data: fakeFile(PNG) })).data;
  assert.equal((await s.owner.post(`${url}/${a.id}/remove`)).data.removed, true);
  assert.equal((await s.owner.get(`/api/purchases/${s.pu.id}`)).data.files.length, 1);
  assert.equal((await s.owner.post(`/api/purchases/${s.pu.id}/cancel`, { reason: 'wrong bill' })).status, 200);
  assert.equal((await s.owner.get(`/api/purchases/${s.pu.id}`)).data.files.length, 1, 'cancelling keeps the photos');
  assert.equal((await s.owner.post(`${url}/${a.id}/remove`)).status, 400);
  assert.equal((await s.owner.post(`/api/purchases/9999/files/${b.id}/remove`)).status, 400, 'a photo of one bill cannot be reached through another');
  const log = (await s.owner.get('/api/audit?limit=30')).data.map((r) => r.detail).join('\n');
  assert.match(log, /Added a photo to supplier bill #1/); assert.match(log, /Removed "front.jpg" from supplier bill #1/);
  assert.ok(!log.includes('/9j/') && !log.includes(fakeFile(JPG).slice(0, 40)), 'the picture itself is not copied into the log');
  await s.close();
});

test('receipts: the JSON backup lists them without the pictures; the database copy (backup.mjs) keeps the pictures', async () => {
  const s = await withBill();
  await s.owner.post(`/api/purchases/${s.pu.id}/files`, { name: 'front.jpg', data: fakeFile(JPG, 200_000) });
  const whole = JSON.parse((await s.owner.get('/api/backup.json')).data ? JSON.stringify((await s.owner.get('/api/backup.json')).data) : '{}');
  assert.equal(whole.tables.purchase_files.length, 1); assert.ok(!('bytes' in whole.tables.purchase_files[0])); assert.equal(whole.tables.purchase_files[0].size, 200000);
  assert.ok(JSON.stringify(whole).length < 150_000, 'the backup did not grow by the size of the photo');
  const { backup } = await import('../backup.mjs'); const { mkdtempSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path'); const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'tillo-bk-'));
  const copy = new DatabaseSync(backup(s.db, dir));
  assert.equal(copy.prepare('select size, length(bytes) as n from purchase_files').get().n, 200000);
  copy.close(); rmSync(dir, { recursive: true, force: true });
  await s.close();
});
