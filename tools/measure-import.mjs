// Time a whole 50,000-row import in Node: open the file, check it, send it to the app in chunks, then try the screens.
//   node tools/measure-import.mjs [file=data/large-import.xlsx] [chunk=250]     (make the file first: node tools/make-large-import.mjs)
import { readFileSync } from 'node:fs';
import * as fflate from 'fflate';
import { openDb } from '../db.mjs';
import { createApp } from '../app.mjs';
import { DEFAULT_CATEGORIES } from '../catalog.mjs';
globalThis.fflate = fflate;
await import('../public/xlsx.js'); await import('../public/importcheck.js');

const ms = (t) => (t / 1000).toFixed(2) + ' s';
export async function measureImport({ call, categories, file, chunk = 250, log = console.log }) {
  const X = globalThis.TilloXlsx, I = globalThis.TilloImport, out = {};
  let t = performance.now(); const book = X.read(new Uint8Array(readFileSync(file))); out.parse_ms = performance.now() - t;
  const table = book.sheets[book.names[0]];
  t = performance.now(); const check = I.checkAll(table, { categories: new Map(categories.map((c) => [I.key(c), c])) }); out.check_ms = performance.now() - t;
  Object.assign(out, { rows: table.length - 1, valid: check.valid.length, errors: new Set(check.problems.filter((p) => p.level === 'error').map((p) => p.row)).size });
  log(`opened ${out.rows} rows in ${ms(out.parse_ms)}, checked in ${ms(out.check_ms)}: ${out.valid} can be imported, ${out.errors} rows have problems`);
  const chunks = I.chunkRows(check.valid, chunk);
  const b = (await call('POST', '/api/import/start', { file_name: 'large.xlsx', rows_total: out.valid, chunks_total: chunks.length })).data;
  const times = [], written = []; let items = 0, skipped = 0;
  t = performance.now();
  for (let i = 0; i < chunks.length; i++) {
    const s = performance.now();
    const r = await call('POST', `/api/import/${b.id}/chunk`, { chunk_no: i + 1, rows: chunks[i] });
    if (r.status !== 200) throw new Error(`chunk ${i + 1}: ${r.status} ${JSON.stringify(r.data)}`);
    times.push(performance.now() - s); items += r.data.items; skipped += r.data.skipped_count; if (r.data.rows_written != null) written.push([r.data.rows_written, r.data.items]);
  }
  out.import_ms = performance.now() - t;
  await call('POST', `/api/import/${b.id}/finish`, { status: 'done' });
  times.sort((a, c) => a - c);
  Object.assign(out, { chunks: chunks.length, chunk_rows: chunk, items, skipped, chunk_ms_median: times[times.length >> 1], chunk_ms_p95: times[Math.floor(times.length * 0.95)], chunk_ms_max: times.at(-1),
    writes_per_item: written.length ? written.reduce((a, w) => a + w[0], 0) / Math.max(1, written.reduce((a, w) => a + w[1], 0)) : null, items_per_s: items / (out.import_ms / 1000) });
  return out;
}
if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  const file = process.argv[2] || 'data/large-import.xlsx', chunk = Number(process.argv[3] || 250);
  const db = openDb(':memory:'), app = createApp(db, { env: {} });
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await app.handle(new Request('http://localhost' + path, { method, headers: { 'content-type': 'application/json', origin: 'http://localhost', ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) }));
    if (!cookie && res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  await call('POST', '/api/auth/setup', { name: 'O', username: 'owner', password: 'correct horse', shop_name: 'Big' });
  const base = process.memoryUsage().rss;
  const out = await measureImport({ call, categories: DEFAULT_CATEGORIES, file, chunk });
  console.log(`imported ${out.items} sizes (${out.skipped} skipped by the server) in ${ms(out.import_ms)}: ${out.items_per_s.toFixed(0)} items a second`);
  console.log(`one chunk of ${out.chunk_rows} rows: median ${out.chunk_ms_median.toFixed(0)} ms, 95th ${out.chunk_ms_p95.toFixed(0)} ms, slowest ${out.chunk_ms_max.toFixed(0)} ms`);
  console.log(`memory: ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB now, ${(base / 1048576).toFixed(0)} MB before; database rows: ${db.prepare('select count(*) as n from items').get().n} items, ${db.prepare('select count(*) as n from products').get().n} products`);
  const { measure, table } = await import('./measure-large.mjs');
  const t0 = Date.now();
  const rows = await measure(async (path) => { const s = process.hrtime.bigint(); const r = await app.handle(new Request('http://localhost' + path, { headers: { cookie } })); const b = await r.arrayBuffer(); return { status: r.status, bytes: b.byteLength, ms: Number(process.hrtime.bigint() - s) / 1e6 }; });
  console.log('\nscreens after the import\n' + table(rows)); void t0;
}
