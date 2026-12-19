// How the app behaves with a big shop. `measure(call)` runs the everyday screens against any server and reports time and size for each.
//   node tools/measure-large.mjs [items=50000]      (Node: builds a scratch shop in memory, asks the app directly, no network)
// The Cloudflare numbers come from the same measure() inside e2e/worker.test.mjs (run with TILLO_BIG=1).
import { openDb } from '../db.mjs';
import { createApp } from '../app.mjs';
import { seedLarge } from './seed-large.mjs';

const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
const kb = (n) => (n / 1024).toFixed(1) + ' KB';

// call(path) -> { status, bytes, ms } : each is asked three times; the middle time is reported, so one slow moment does not decide.
export async function measure(call, { itemCount = 0 } = {}) {
  const rows = [];
  const probe = async (label, path, opts) => {
    const times = []; let r;
    for (let i = 0; i < 3; i++) { r = await call(path, opts); times.push(r.ms); }
    times.sort((a, b) => a - b);
    rows.push({ label, path: path.length > 60 ? path.slice(0, 57) + '...' : path, status: r.status, ms: times[1], bytes: r.bytes });
    return r;
  };
  await probe('Stock: first page (40 products)', '/api/stock');
  await probe('Stock: search "blue kurti M"', '/api/stock?q=blue%20kurti%20m');
  await probe('Stock: search a barcode', '/api/stock?q=10000500');
  await probe('Stock: search finds nothing', '/api/stock?q=zzzzqq');
  await probe('Stock: running low only', '/api/stock?status=low');
  await probe('Stock: sold out only', '/api/stock?status=out');
  await probe('Bill by name: running low only', '/api/items?status=low&limit=8');
  await probe('Stock: lowest first', '/api/stock?sort=lowest');
  await probe('Stock: open one product', '/api/stock/5');
  await probe('Bill by name: "cotton kurti"', '/api/items?q=cotton%20kurti&limit=8');
  await probe('Labels: select all shown', '/api/labels/select?q=kurti');
  await probe('Scan: look up a barcode', '/api/lookup?code=10000500');
  await probe('Home screen numbers', '/api/dashboard');
  await probe('Reports: this month', '/api/reports?from=2026-12-01&to=2026-12-31');
  await probe('Backup: list of parts', '/api/backup-parts');
  await probe('Backup: one slice of items (about 80 KB)', '/api/backup-part?table=items&after=0');
  const one = await call('/api/backup.json');
  rows.push({ label: 'Backup: one file (refused when the shop is big)', path: '/api/backup.json', status: one.status, ms: one.ms, bytes: one.bytes });
  return rows;
}
export function table(rows) {
  const w = Math.max(...rows.map((r) => r.label.length));
  return rows.map((r) => `${r.label.padEnd(w)}  ${String(r.status).padEnd(4)} ${r.ms.toFixed(1).padStart(8)} ms  ${kb(r.bytes).padStart(10)}`).join('\n');
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  const items = Number(process.argv[2] || 50000);
  const db = openDb(':memory:');
  const t0 = Date.now();
  const seeded = seedLarge(db, { items, bills: 3000 });
  console.log(`Made ${seeded.items} items, ${seeded.products} products, ${seeded.bills} bills in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const app = createApp(db, { env: {} });
  const json = (path, init = {}) => new Request('http://localhost' + path, { ...init, headers: { 'content-type': 'application/json', origin: 'http://localhost', ...(init.headers ?? {}) } });
  const setup = await app.handle(json('/api/auth/setup', { method: 'POST', body: JSON.stringify({ name: 'Owner', username: 'owner', password: 'correct horse', shop_name: 'Big' }) }));
  const cookie = setup.headers.get('set-cookie').split(';')[0];
  const call = async (path) => {
    const s = process.hrtime.bigint();
    const res = await app.handle(json(path, { headers: { cookie } }));
    const body = await res.arrayBuffer();
    return { status: res.status, bytes: body.byteLength, ms: Number(process.hrtime.bigint() - s) / 1e6 };
  };
  const rows = await measure(call);
  console.log(table(rows));
  global.gc?.();
  const m = process.memoryUsage();
  console.log(`\nMemory after all of it: heap ${mb(m.heapUsed)}, whole process ${mb(m.rss)} (the database itself lives in this process here)`);
  console.log(`Largest response: ${kb(Math.max(...rows.filter((r) => r.status === 200).map((r) => r.bytes)))}`);
}
