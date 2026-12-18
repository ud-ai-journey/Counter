import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createServer } from '../server.mjs';
import { listAudit } from '../auth.mjs';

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
  return { db, server, base, browser, tick: (ms) => { clock += ms; }, close };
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
  const concrete = (p) => p.replace(/\\\//g, '/').replace(/[\^$]/g, '').replace('(\\d+)', '1').replace('([\\w-]+)', 'abc')
    .replace('(sales-register|purchase-register|gst-summary)', 'gst-summary').replace(/\\\./g, '.');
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
    ['^\\/api\\/auth\\/me$', '^\\/api\\/brand$', '^\\/api\\/credit-note\\/([\\w-]+)$', '^\\/api\\/invoice\\/([\\w-]+)$']);
  assert.ok(counts.admin >= 15 && counts.user >= 15, JSON.stringify(counts));
  await s.close();
});

test('a biller can bill and look things up, but never sees what the shop paid for the goods', async () => {
  const s = await seeded();
  const ownerItems = (await s.owner.get('/api/items')).data;
  assert.ok('last_cost_paise' in ownerItems[0]);
  assert.ok(!('last_cost_paise' in (await s.biller.get('/api/items')).data[0]));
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
  assert.equal((await s.owner.get('/api/items')).data[0].price, 2000);                     // nothing moved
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
  assert.deepEqual(Object.keys(brand).sort(), ['brand_color', 'shop_name', 'tagline', 'theme']); // nothing else about the shop leaks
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
