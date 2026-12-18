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
  assert.equal((await other.get('/api/items')).data.length, 0);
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
