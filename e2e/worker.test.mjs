// Runs the real thing: the app inside Cloudflare's own runtime (workerd, through `wrangler dev`), with its
// Durable Object database on disk, and checks it behaves exactly like the Node copy the 120 unit tests cover.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { openDb } from '../db.mjs';
import { createServer } from '../server.mjs';
import * as tf from '../twofactor.mjs';
import { browser, runScenario } from './scenario.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js');
const state = mkdtempSync(join(tmpdir(), 'tillo-e2e-'));
const children = new Set();
after(() => { for (const c of children) try { process.kill(-c.pid, 'SIGKILL'); } catch { /* already gone */ } rmSync(state, { recursive: true, force: true }); });

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });

async function startWorker(vars = {}, persist = state) {
  const port = await freePort();
  const args = [wrangler, 'dev', '--local', '--port', String(port), '--persist-to', persist, '--var', 'COOKIE_SECURE:0',
    ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])];
  const child = spawn(process.execPath, args, { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' } });
  children.add(child);
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error('wrangler exited early:\n' + log.slice(-1500));
    try { if ((await fetch(base + '/api/auth/me', { signal: AbortSignal.timeout(1500) })).ok || /Ready on/.test(log)) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { base, stop: async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } await new Promise((r) => { if (child.exitCode !== null) return r(); child.once('exit', r); setTimeout(r, 4000); }); children.delete(child); } };
}

// Worked out by hand (GST 5% inclusive: 1050 = 1000 + 50; order 800 = 761.90 + 38.10), and equal to what the Node copy gives.
const EXPECTED = {
  needsSetupAtStart: true,
  barcodes: ['10000001', '10000002'],
  costHiddenFromBiller: true,
  bill1: { invoice: 'INV/FY/00001', total: 210000, taxable: 200000, cgst: 5000, sgst: 5000, due: 110000 },
  doubleTapSameBill: true,
  kurtiAfterSale: 8,
  afterPayment: { due: 70000, balance: 70000 },
  return1: { no: 'CN/FY/00001', total: 105000, taxable: 100000, storeCredit: 35000 },
  kurtiAfterReturn: 9,
  afterReturn: { billDue: 0, balance: -35000 },
  purchases: { first: [500000, 25000, 525000], second: [800000, 40000, 840000] },
  stockAfterPurchases: { kurti: 19, saree: 1 },
  duplicateSupplierBill: [400, 19],
  order: { no: 'ST-0001', status: 'delivered', invoice: 'INV/FY/00002', total: 80000, paid: 80000, taxable: 76190, tax: 3810 },
  brokenExchange: { status: 400, creditNotesAfter: 0, kurtiStock: 19 },
  exchange: { creditNote: 105000, newBill: 105000, newBillDue: 0 },
  billerBlocked: [403, 403, 403, 403],
  anonymousBlocked: 401,
  report: { net: 185000, returns: 210000, output: 8810, input: 65000, net_payable: -56190 },
  // three bills today (2100 + 800 order + 1050 exchange) less two returns (1050 + 1050); all of it Priya's, including the delivered order
  dashboard: { today: { bills: 3, sales_paise: 395000, returns: 2, returns_paise: 210000, net_sales_paise: 185000 }, staff: [['Priya', 3, 395000, 2, 210000, 185000]], outOfStock: 0, overdue: 0, owing: 0, billerBlocked: 403 },
  csv: [200, 'text/csv; charset=utf-8', 'efbbbf'],
  kurtiBeforeCancel: 16,
  cancelWithReturn: 400,
  kurtiAfterCancel: 19,
  backup: { bills: 4, users: 2, leaked: false },
  auditHasCancel: true,
};

let worker, owner;
// After a restart the Worker listens on a new port; the person is the same, so the same cookie goes with them.
const sameOwner = () => { const b = browser(worker.base); b.cookie = owner.cookie; return b; };

test('a full day in the shop gives the hand-worked numbers on the Node copy', async () => {
  const server = createServer(openDb(':memory:'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { assert.deepEqual((await runScenario(`http://127.0.0.1:${server.address().port}`)).f, EXPECTED); }
  finally { server.close(); server.closeAllConnections(); }
});

test('the same day on Cloudflare (Durable Object SQLite) gives exactly the same numbers', { timeout: 120000 }, async () => {
  worker = await startWorker();
  const out = await runScenario(worker.base);
  owner = out.owner;
  assert.deepEqual(out.f, EXPECTED);
});

test('on Cloudflare, data and sign-ins survive a restart, and invoice numbers carry on', { timeout: 120000 }, async () => {
  await worker.stop();
  worker = await startWorker();
  owner = sameOwner();
  const me = (await owner.get('/api/auth/me')).data;
  assert.equal(me.user?.username, 'owner'); assert.equal(me.needs_setup, false);   // the same cookie still works
  const next = await owner.post('/api/bills', { client_key: 'after-restart', lines: [{ item_id: 1, qty: 1 }], payments: [{ method: 'cash', amount: 1050 }] });
  assert.equal(next.status, 201);
  assert.match(next.data.invoice_no, /\/00005$/);      // bills 1 to 4 exist (one cancelled); numbering has no gaps and no repeats
  assert.equal((await owner.get('/api/lookup?code=10000001')).data.qty, 18);
});

test('on Cloudflare each shop is its own database: another shop name starts empty and cannot see this one', { timeout: 120000 }, async () => {
  await worker.stop();
  worker = await startWorker({ TENANT_ID: 'another-shop' });
  const other = browser(worker.base);
  assert.equal((await other.get('/api/auth/me')).data.needs_setup, true);            // brand new database
  assert.equal((await sameOwner().get('/api/items')).status, 401);                    // the first shop's cookie means nothing here
  assert.equal((await other.post('/api/auth/setup', { shop_name: 'Other Shop', name: 'Other', username: 'other', password: 'correct horse' })).status, 201);
  assert.equal((await other.get('/api/items')).data.items.length, 0);
  assert.equal((await other.get('/api/bills')).data.length, 0);
  await worker.stop();
  worker = await startWorker();                                                       // back to the first shop: its data is untouched
  owner = sameOwner();
  assert.equal((await owner.get('/api/bills')).data.length, 5);
  assert.equal((await owner.get('/api/auth/me')).data.user.name, 'Owner');
});

test('on Cloudflare under /tillo, behind a front site at fawlabs.in: pages, API, cookie and home-screen file all work', { timeout: 120000 }, async () => {
  await worker.stop();
  worker = await startWorker({ BASE_PATH: '/tillo', PUBLIC_HOST: 'fawlabs.in' }, mkdtempSync(join(tmpdir(), 'tillo-e2e-base-')));
  const raw = (p, init = {}) => fetch(worker.base + p, { redirect: 'manual', ...init });
  for (const p of ['/tillo', '/tillo/']) { // both forms show the app, with no redirect between them
    const r = await raw(p);
    assert.equal(r.status, 200, p);
    assert.ok((await r.text()).includes('<base href="/tillo/">'));
  }
  assert.equal((await raw('/tillo/icon-192.png')).status, 200);
  // the guides, a picture and a PDF come through Cloudflare's own file serving, with the right types
  for (const [path, type] of [['/tillo/guide', /text\/html/], ['/tillo/guide-te', /text\/html/], ['/tillo/features', /text\/html/], ['/tillo/guide-img/10-invoice.jpg', /image\/jpeg/], ['/tillo/og/tillo.jpg', /image\/jpeg/], ['/tillo/og/tillo-te.jpg', /image\/jpeg/], ['/tillo/guide-qr.svg', /image\/svg/], ['/tillo/download/tillo-guide-telugu.pdf', /application\/pdf/]]) {
    const g = await raw(path); assert.equal(g.status, 200, path); assert.match(g.headers.get('content-type'), type, path);
  }
  assert.ok((await (await raw('/tillo/guide-te')).text()).includes('<html lang="te">'));
  const lost = await raw('/tillo/this-page-does-not-exist');                        // a mistyped address: a small page with a way back, not raw code
  assert.equal(lost.status, 404); assert.match(lost.headers.get('content-type'), /text\/html/);
  const lostBody = await lost.text(); assert.ok(lostBody.includes('That page was not found') && lostBody.includes('href="/tillo/"'));
  const lostApi = await raw('/tillo/api/this-does-not-exist'); assert.equal(lostApi.status, 404); assert.deepEqual(await lostApi.json(), { error: 'Not found' });
  // what Vercel sends when it passes fawlabs.in/tillo through: the visitor's browser says Origin fawlabs.in, the proxy says so too
  const viaVercel = { 'content-type': 'application/json', origin: 'https://fawlabs.in', 'x-forwarded-host': 'fawlabs.in', 'x-forwarded-for': '203.0.113.7' };
  const body = JSON.stringify({ name: 'O', username: 'owner', password: 'correct horse' });
  assert.equal((await raw('/tillo/api/auth/setup', { method: 'POST', headers: { ...viaVercel, origin: 'https://evil.example' }, body })).status, 403);   // another site is refused
  assert.equal((await raw('/tillo/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://fawlabs.in' }, body })).status, 403); // claiming the address without the proxy is refused
  const setup = await raw('/tillo/api/auth/setup', { method: 'POST', headers: viaVercel, body });
  assert.equal(setup.status, 201);
  assert.match(setup.headers.get('set-cookie'), /Path=\/tillo;/);
  const m = await (await raw('/tillo/manifest.webmanifest')).json();
  assert.equal(m.scope, '/tillo/'); assert.equal(m.icons[0].src, '/tillo/icon-192.png');
  for (const p of ['/tillo/.env', '/tillo/../worker.mjs', '/tillo/%2e%2e/worker.mjs', '/tillo/worker.mjs', '/tillo/wrangler.jsonc']) {
    const r = await raw(p); const t = await r.text();
    assert.ok(r.status >= 400 || !/ShopDO|durable_objects/.test(t), `${p} -> ${r.status}`);
  }
  await worker.stop();
});


test('on Cloudflare: two-factor is enforced, survives a restart, degrades safely without its key, and operator recovery works', { timeout: 240000 }, async () => {
  const persist = mkdtempSync(join(tmpdir(), 'tillo-e2e-2fa-'));
  const vars = { AUTH_SECRET: 'cloudflare-e2e-auth-secret-0123456789', RECOVERY_KEY: 'cloudflare-e2e-recovery-key-0123456789abc' };
  const OWNER = { name: 'Owner', username: 'owner', password: 'correct horse' };
  let w = await startWorker(vars, persist);
  const owner = browser(w.base);
  assert.equal((await owner.post('/api/auth/setup', OWNER)).status, 201);
  const gated = await owner.get('/api/items');
  assert.equal(gated.status, 403); assert.equal(gated.data.code, 'needs_2fa');          // enforced by the server, in Cloudflare's runtime too
  const start = (await owner.post('/api/auth/2fa/start', { password: OWNER.password })).data;
  const secret = tf.b32decode(start.secret);
  const on = await owner.post('/api/auth/2fa/enable', { code: await tf.totpAt(secret, Date.now()) });
  assert.equal(on.status, 200); const codes = on.data.recovery_codes;
  assert.equal((await owner.get('/api/items')).status, 200);

  // restart on the same stored data and the same AUTH_SECRET: the encrypted secret is still readable, and a new code works
  await w.stop(); w = await startWorker(vars, persist);
  const again = browser(w.base);
  assert.equal((await again.post('/api/auth/login', OWNER)).data.code, 'code_required');
  assert.equal((await again.post('/api/auth/login', { ...OWNER, code: '000000' })).data.code, 'bad_code');
  const next = await again.post('/api/auth/login', { ...OWNER, code: await tf.totpAt(secret, Date.now() + 30_000) });   // the next 30 seconds: accepted, and newer than the one used
  assert.equal(next.status, 200, JSON.stringify(next.data));

  // the server loses its AUTH_SECRET (a different one is set): authenticator codes cannot be read, recovery codes still work
  await w.stop(); w = await startWorker({ ...vars, AUTH_SECRET: 'a-completely-different-secret-0123456789' }, persist);
  const lost = browser(w.base);
  assert.equal((await lost.post('/api/auth/login', { ...OWNER, code: await tf.totpAt(secret, Date.now() + 60_000) })).data.code, 'bad_code');
  const viaCode = await lost.post('/api/auth/login', { ...OWNER, code: codes[0] });
  assert.equal(viaCode.status, 200); assert.equal(viaCode.data.recovery_left, 9);

  // operator recovery: wrong key refused, right key resets, the old session dies, a new password is forced
  await w.stop(); w = await startWorker(vars, persist);
  const op = browser(w.base);
  assert.equal((await op.post('/api/auth/recover', { key: 'not-the-key-not-the-key-not-the-key', username: 'owner', new_password: 'a-new-password-1' })).status, 403);
  assert.equal((await op.post('/api/auth/recover', { key: vars.RECOVERY_KEY, username: 'owner', new_password: 'a-new-password-1' })).status, 200);
  const oldSession = browser(w.base); oldSession.cookie = owner.cookie;                                    // the first sign-in's cookie, at the new address
  assert.equal((await oldSession.get('/api/items')).status, 401);
  const back = browser(w.base);
  const login = await back.post('/api/auth/login', { username: 'owner', password: 'a-new-password-1' });
  assert.equal(login.status, 200); assert.equal(login.data.user.must_change_password, true);
  assert.equal((await back.get('/api/items')).data.code, 'must_change_password');
  await w.stop();
});

test('on Cloudflare: the logo is stored, served as a picture to anyone, survives a restart, and a fake picture is refused', { timeout: 180000 }, async () => {
  const persist = mkdtempSync(join(tmpdir(), 'tillo-e2e-logo-'));
  let w = await startWorker({}, persist);
  const owner = browser(w.base);
  assert.equal((await owner.post('/api/auth/setup', { name: 'Owner', username: 'owner', password: 'correct horse', shop_name: 'Logo Shop' })).status, 201);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 20, 8, 6, 0, 0, 0, 1, 2, 3, 4,
    ...new Array(3000).fill(5), 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  const url = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
  const saved = await owner.put('/api/logo', { image: url });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const fetchLogo = async (base) => { const r = await fetch(`${base}/api/logo`); return { status: r.status, type: r.headers.get('content-type'), body: new Uint8Array(await r.arrayBuffer()) }; };
  let got = await fetchLogo(w.base);
  assert.equal(got.status, 200); assert.equal(got.type, 'image/png'); assert.deepEqual([...got.body], [...png]);
  assert.equal((await owner.put('/api/logo', { image: `data:image/png;base64,${Buffer.from('<script>alert(1)</script>'.repeat(4)).toString('base64')}` })).status, 400);
  assert.equal(JSON.stringify((await owner.get('/api/settings')).data).includes('logo_data'), false);
  await w.stop(); w = await startWorker({}, persist);                                     // the same stored data after a restart
  got = await fetchLogo(w.base);
  assert.equal(got.status, 200); assert.deepEqual([...got.body], [...png]);
  assert.equal((await browser(w.base).get('/api/brand')).data.logo_v, saved.data.logo_v);
  await w.stop();
});

test('on Cloudflare: an invoice link carries the shop\'s name and logo for link previews, a wrong link carries nothing, and the addresses are the public ones', { timeout: 180000 }, async () => {
  const persist = mkdtempSync(join(tmpdir(), 'tillo-e2e-preview-'));
  const w = await startWorker({ BASE_PATH: '/tillo', PUBLIC_HOST: 'fawlabs.in', COOKIE_SECURE: '0' }, persist);
  const via = { 'x-forwarded-host': 'fawlabs.in', 'x-forwarded-for': '203.0.113.7', origin: 'https://fawlabs.in' };
  let cookie = '';
  const api = async (method, path, body) => {
    const r = await fetch(w.base + '/tillo' + path, { method, redirect: 'manual', headers: { ...via, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  assert.equal((await api('POST', '/api/auth/setup', { name: 'Owner', username: 'owner', password: 'correct horse', shop_name: 'Cloud "Boutique" & Co' })).status, 201);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 20, 8, 6, 0, 0, 0, 1, 2, 3, 4, ...new Array(80).fill(5), 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  const logo = await api('PUT', '/api/logo', { image: `data:image/png;base64,${Buffer.from(png).toString('base64')}` });
  assert.equal(logo.status, 200);
  const item = (await api('POST', '/api/products', { name: 'Saree', kind: 'variant', variants: [{ price: 1500, qty: 5, size: 'F', colour: 'R' }] })).data[0];
  const bill = (await api('POST', '/api/bills', { client_key: 'k1', lines: [{ item_id: item.id, qty: 1 }], customer: { mobile: '9848012345', name: 'L' }, payments: [{ method: 'cash', amount: 1000 }] })).data;
  const tag = (h, p) => (h.match(new RegExp(`<meta (?:property|name)="${p}" content="([^"]*)"`)) ?? [])[1];
  const open = (path) => fetch(w.base + '/tillo' + path, { headers: { 'x-forwarded-host': 'fawlabs.in' } });

  const res = await open(`/invoice.html?t=${bill.share_token}`);
  assert.equal(res.status, 200); assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  const html = await res.text();
  assert.match(tag(html, 'og:title'), /^Invoice INV\/\d\d-\d\d\/00001 from Cloud &quot;Boutique&quot; &amp; Co$/);
  assert.equal(tag(html, 'og:description'), 'Total ₹1,500. Balance due ₹500. Tap to see your GST invoice.');
  assert.equal(tag(html, 'og:url'), `https://fawlabs.in/tillo/invoice?t=${bill.share_token}`);
  assert.equal(tag(html, 'og:image'), `https://fawlabs.in/tillo/api/logo?v=${logo.data.logo_v}`);
  assert.ok(html.includes('<base href="/tillo/">'));
  // the logo address in the tags really serves the logo, to anyone
  const img = await fetch(`${w.base}/tillo/api/logo?v=${logo.data.logo_v}`);
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
  // a wrong link: still a page, no preview, no shop name, still kept out of search engines
  const bad = await open('/invoice?t=not-a-real-token');
  assert.equal(bad.status, 200); assert.equal(bad.headers.get('x-robots-tag'), 'noindex, nofollow');
  const badHtml = await bad.text();
  assert.equal(tag(badHtml, 'og:title'), undefined); assert.ok(!badHtml.includes('Boutique'));
  // a credit note
  const cn = (await api('POST', '/api/returns', { client_key: 'r1', bill_id: bill.id, reason: 'x', lines: [{ bill_line_id: bill.lines[0].id, qty: 1, condition: 'resalable' }], refunds: [] })).data;
  const cnHtml = await (await open(`/creditnote?t=${cn.share_token}`)).text();
  assert.match(tag(cnHtml, 'og:title'), /^Credit note CN\/\d\d-\d\d\/00001 from Cloud /);
  assert.equal(tag(cnHtml, 'og:url'), `https://fawlabs.in/tillo/creditnote?t=${cn.share_token}`);
  await w.stop();
});

test('on Cloudflare: receipts keep their bytes exactly, stock search and paging work, backup comes in slices', { timeout: 180000 }, async () => {
  await worker.stop();
  worker = await startWorker({}, mkdtempSync(join(tmpdir(), 'tillo-e2e-new-')));
  const o = browser(worker.base);
  assert.equal((await o.post('/api/auth/setup', { shop_name: 'Big', name: 'O', username: 'owner', password: 'correct horse' })).status, 201);
  for (let p = 0; p < 12; p++) await o.post('/api/products', { name: `Cotton kurti ${p}`, category: 'Kurti', variants: ['S', 'M', 'L'].map((z) => ({ size: z, colour: p % 2 ? 'Blue' : 'Red', price: 999, qty: 4 })) });
  const find = async (q) => (await o.get('/api/items?q=' + encodeURIComponent(q))).data.items;
  assert.equal((await find('blue kurti m')).length, 6);
  assert.equal((await find('kurti 11')).length, 3);
  const rename = await o.put('/api/products/1', { name: 'Chikankari tunic' });
  assert.equal(rename.status, 200);
  assert.equal((await find('chikankari')).length, 3); assert.equal((await find('cotton')).length, 33, 'search follows a rename (the index triggers run in Cloudflare)');
  assert.equal((await o.get('/api/stock?limit=5')).data.next, 5);
  assert.equal((await o.get('/api/stock')).data.totals.products, 12);
  // a receipt, with bytes that include every value from 0 to 255
  const sup = (await o.post('/api/suppliers', { name: 'Sri' })).data;
  const pu = (await o.post('/api/purchases', { client_key: 'p', supplier_id: sup.id, bill_no: '1', bill_date: '2026-12-01', lines: [{ item_id: 1, qty: 1, cost: 100, gst_rate: 5 }] })).data;
  const bytes = new Uint8Array(300_000); for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256; bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  const up = await o.post(`/api/purchases/${pu.id}/files`, { name: 'bill.jpg', data: Buffer.from(bytes).toString('base64') });
  assert.equal(up.status, 201);
  const got = await fetch(worker.base + `/api/purchases/${pu.id}/files/${up.data.id}`, { headers: { cookie: o.cookie } });
  assert.equal(got.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), bytes);
  assert.equal((await o.get('/api/backup-parts')).data.tables.some((t) => t.name === 'purchase_files' && t.rows === 1), true);
  assert.ok(!('bytes' in (await o.get('/api/backup-part?table=purchase_files')).data.rows[0]));
  await worker.stop();
  worker = await startWorker({}, state);   // back to the shared state for any later test
});

test('on Cloudflare: a small import runs in chunks, counts the database rows it really wrote, can be repeated safely and undone; print settings and export work', { timeout: 180000 }, async () => {
  await worker?.stop();
  worker = await startWorker({}, mkdtempSync(join(tmpdir(), 'tillo-e2e-imp-')));
  const o = browser(worker.base);
  await o.post('/api/auth/setup', { shop_name: 'Imp', name: 'O', username: 'owner', password: 'correct horse' });
  const mk = (n, name, size, extra = {}) => ({ n, group: name, style: '', name, category: 'Kurti', kind: 'variant', size, colour: 'Blue', price_paise: 99900, price_excl_paise: null, gst: null, hsn: '', cost_paise: 60000, qty: 4, barcode: '', sku: '', ...extra });
  const b = (await o.post('/api/import/start', { file_name: 'a.xlsx', rows_total: 4, chunks_total: 2, chunk_rows: 100 })).data;
  const c1 = (await o.post(`/api/import/${b.id}/chunk`, { chunk_no: 1, rows: [mk(2, 'Cotton kurti', 'M'), mk(3, 'Cotton kurti', 'L', { barcode: 'OWN00001' })] })).data;
  assert.equal(c1.items, 2); assert.ok(c1.rows_written >= 8, `real rows written were counted (${c1.rows_written})`);
  const again = (await o.post(`/api/import/${b.id}/chunk`, { chunk_no: 1, rows: [mk(2, 'Cotton kurti', 'M')] })).data; assert.equal(again.repeat, true);
  await o.post(`/api/import/${b.id}/chunk`, { chunk_no: 2, rows: [mk(4, 'Silk saree', '', { kind: 'piece', qty: 1 })] });
  assert.equal((await o.get('/api/items?q=cotton%20kurti%20blue')).data.items.length, 2);
  assert.deepEqual((await o.get('/api/items?q=OWN00001')).data.items.map((i) => i.barcode), ['OWN00001']);
  await o.post(`/api/import/${b.id}/finish`, { status: 'done' });
  const page = (await o.get(`/api/export/items?batch=${b.id}`)).data; assert.equal(page.rows.length, 3);
  const cfg = (await o.get('/api/print/config')).data; assert.equal(cfg.profiles.length, 4);
  assert.equal((await o.put('/api/print/config', { ...cfg, part_size: 100 })).data.part_size, 100);
  assert.equal((await o.post('/api/labels/printed', { ids: page.rows.map((r) => r.id) })).data.marked, 3);
  assert.equal((await o.get(`/api/export/items?unprinted=1`)).data.rows.length, 0);
  const u = (await o.post('/api/update/apply', { rows: [{ n: 2, barcode: 'OWN00001', price_paise: 109900, qty: 9 }] })).data; assert.deepEqual([u.prices, u.stock], [1, 1]);
  const refused = await o.post(`/api/import/${b.id}/undo`); assert.equal(refused.status, 400); assert.match(refused.data.error, /changed by hand/);   // the Excel update changed stock, so the import can no longer be undone
  assert.equal((await o.get('/api/items')).data.items.length, 3, 'and nothing was removed');
  await worker.stop(); worker = await startWorker({}, state);
});

// Opt-in (it takes a few minutes): a shop with 50,000 items inside the real Cloudflare runtime, and how long each everyday screen takes.
//   TILLO_BIG=1 node --test e2e/worker.test.mjs
test('on Cloudflare: a 50,000-item shop (TILLO_BIG=1)', { timeout: 1500000, skip: process.env.TILLO_BIG ? false : 'set TILLO_BIG=1 to run' }, async () => {
  const { measure, table } = await import('../tools/measure-large.mjs');
  await worker?.stop();
  worker = await startWorker({}, mkdtempSync(join(tmpdir(), 'tillo-e2e-big-')));
  const o = browser(worker.base);
  await o.post('/api/auth/setup', { shop_name: 'Big', name: 'O', username: 'owner', password: 'correct horse' });
  const words = ['Cotton', 'Rayon', 'Silk', 'Printed', 'Embroidered', 'Chanderi'], cats = ['Kurti', 'Blouse', 'Dress', 'Lehenga'], cols = ['Red', 'Blue', 'Green', 'Maroon', 'Navy', 'Pink'], sizes = ['S', 'M', 'L', 'XL', 'XXL', '38', '40', '42'];
  const t0 = Date.now(); let made = 0, p = 0;
  while (made < 50000) {
    const n = Math.min(100, 50000 - made), per = 8;
    for (let k = 0; k * per < n; k++) {
      const res = await o.post('/api/products', { name: `${words[p % 6]} ${cats[p % 4].toLowerCase()} ${++p}`, category: cats[p % 4], variants: sizes.map((z, i) => ({ size: z, colour: cols[p % 6], price: 500 + i * 50, qty: (p + i) % 9 })) });
      if (res.status !== 201) throw new Error(JSON.stringify(res.data));
      made += per;
    }
  }
  console.log(`seeded ${made} items in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  for (let b = 0; b < 300; b++) await o.post('/api/bills', { client_key: 'b' + b, lines: [{ item_id: 1 + b * 7, qty: 1 }], payments: [{ method: 'cash', amount: 500 }] });
  const call = async (path) => { const s = performance.now(); const r = await fetch(worker.base + path, { headers: { cookie: o.cookie } }); const body = await r.arrayBuffer(); return { status: r.status, bytes: body.byteLength, ms: performance.now() - s }; };
  const rows = await measure(call);
  console.log('\nCLOUDFLARE RUNTIME (wrangler dev, local), 50,000 items, 300 bills\n' + table(rows));
  assert.ok(rows.filter((r) => r.status === 200).every((r) => r.bytes < 100 * 1024), 'no response over 100 KB');
  await worker.stop();
  worker = await startWorker({}, state);
});

// Opt-in: the whole 50,000-row spreadsheet import inside the Cloudflare runtime, with the database rows each chunk really wrote.
//   node tools/make-large-import.mjs && TILLO_BIG=1 node --test --test-name-pattern="50,000-row" e2e/worker.test.mjs
test('on Cloudflare: a 50,000-row spreadsheet import (TILLO_BIG=1)', { timeout: 1500000, skip: process.env.TILLO_BIG ? false : 'set TILLO_BIG=1 to run' }, async () => {
  const { measureImport } = await import('../tools/measure-import.mjs');
  const { DEFAULT_CATEGORIES } = await import('../catalog.mjs');
  await worker?.stop();
  worker = await startWorker({}, mkdtempSync(join(tmpdir(), 'tillo-e2e-import-')));
  const o = browser(worker.base);
  await o.post('/api/auth/setup', { shop_name: 'Big', name: 'O', username: 'owner', password: 'correct horse' });
  const call = async (method, path, body) => { const r = await o.call(method, path, body); return { status: r.status, data: r.data }; };
  const out = await measureImport({ call, categories: DEFAULT_CATEGORIES, file: join(root, 'data/large-import.xlsx'), chunk: Number(process.env.CHUNK || 250) });
  console.log('\nCLOUDFLARE RUNTIME (wrangler dev, local):\n', JSON.stringify(out, null, 1));
  const lim = (await o.get('/api/import/limits')).data;
  console.log('import budget after:', JSON.stringify(lim));
  assert.ok(out.items > 49000);
  await worker.stop(); worker = await startWorker({}, state);
});
