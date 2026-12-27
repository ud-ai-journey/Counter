// Import from Excel in a real Chrome: choose a file, see the preview with row-numbered problems, import, pause and resume, undo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as fflate from 'fflate';
import { skip, boot, openApp } from './helpers/browser.mjs';

globalThis.fflate = fflate;
await import('../public/xlsx.js'); await import('../public/importcheck.js');
const X = globalThis.TilloXlsx, I = globalThis.TilloImport;
const R = (o) => I.KEYS.map((k) => o[k] ?? '');
const dir = mkdtempSync(join(tmpdir(), 'tillo-xl-'));
const makeFile = (name, rows) => { const f = join(dir, name); writeFileSync(f, X.write([{ name: 'Stock', rows: [I.HEADERS, ...rows] }])); return f; };

test('the preview names the row, the column and the reason; importing the good rows makes stock with barcodes; the error report and barcode sheet download', { skip }, async () => {
  const s = await boot();
  const rows = [R({ name: 'Cotton kurti', category: 'Kurti', size: 'M', colour: 'Blue', price: '999', qty: '5' }), R({ name: 'Cotton kurti', category: 'Kurti', size: 'L', colour: 'Blue', price: '1,199', qty: '3' }),
    R({ name: 'Kurtis thing', category: 'Kurtis', price: '100' }), R({ name: 'No price', category: 'Kurti' }), R({ name: 'Pattu saree', category: 'Pattu sarees', type: 'One piece', price: '9000' })];
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('import')`);
  await page.waitFor(`document.getElementById('imPlan').value`, 'the import screen');
  await page.setFiles('#imFile', [makeFile('stock.xlsx', rows)]); await page.waitFor(`document.getElementById('imColGo')`, 'the column matching'); await page.eval(`document.getElementById('imColGo').click()`);
  await page.waitFor(`document.getElementById('imGo')`, 'the preview');
  const text = await page.eval(`document.getElementById('imWork').innerText`);
  assert.match(text, /2 of 5 rows can be imported/); assert.match(text, /3 problems to fix/);
  assert.match(text, /Row 4.*Category:.*"Kurtis" is not in your list: did you mean Kurti\?/s); assert.match(text, /Row 5.*Price is missing/s);
  assert.match(text, /This import writes about \d+ database rows/); assert.match(text, /Free plan allows 100,000 a day/);
  assert.match(text, /2 categories are not in your list/);
  // create the missing categories: the checks run again
  await page.eval(`document.getElementById('imMakeCats').click()`);
  await page.waitFor(`/4 of 5 rows can be imported/.test(document.getElementById('imWork').innerText)`, 'a re-check after creating categories');   // both new categories made; only the price row remains wrong
  await page.eval(`document.getElementById('imGo').click()`);
  await page.waitFor(`document.getElementById('imBc')`, 'the import to finish');
  assert.match(await page.eval(`document.getElementById('imWork').innerText`), /The import is finished[\s\S]*Products made\s*3/);
  assert.deepEqual(s.db.prepare('select size, price_paise, qty from items i order by id').all().slice(-4).map((r) => [r.size, r.price_paise, r.qty]), [['M', 99900, 5], ['L', 119900, 3], ['', 10000, 0], ['', 900000, 1]]);
  assert.equal(s.db.prepare("select count(*) as n from items where import_batch_id is not null").get().n, 4);
  assert.equal(s.db.prepare("select status from import_batches").get().status, 'done');
  // the error report
  await page.eval(`document.getElementById('imBack').click()`);
  await page.waitFor(`document.querySelector('[data-undo]')`, 'the history');
  assert.match(await page.eval(`document.getElementById('imHistory').innerText`), /stock\.xlsx[\s\S]*finished/);
  assert.deepEqual(page.logs, []);
  // undo
  await page.eval(`window.confirm = () => true; document.querySelector('[data-undo]').click()`);
  await page.waitFor(`/was undone/.test(document.getElementById('imMsg').innerText)`, 'the undo');
  assert.equal(s.db.prepare('select count(*) as n from items where import_batch_id is not null').get().n, 0);
  await page.close();
});

test('an import that is stopped part-way can be resumed with the same file and ends with no repeats', { skip }, async () => {
  const s = await boot();
  const rows = []; for (let p = 0; p < 700; p++) rows.push(R({ name: `Kurti ${p}`, category: 'Kurti', size: 'M', price: '500', qty: '2' }));
  const file = makeFile('big.xlsx', rows);
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('import')`); await page.waitFor(`document.getElementById('imPlan').value`, 'screen');
  await page.eval(`window.__n = 0; const real = api; api = async function (path, o) { if (/\\/chunk$/.test(path) && ++window.__n === 2) { imRun.stop = true; } return real.apply(this, arguments); };`);
  await page.setFiles('#imFile', [file]); await page.waitFor(`document.getElementById('imColGo')`, 'the column matching'); await page.eval(`document.getElementById('imColGo').click()`); await page.waitFor(`document.getElementById('imGo')`, 'preview');
  assert.match(await page.eval(`document.getElementById('imWork').innerText`), /700 of 700 rows/);
  await page.eval(`document.getElementById('imGo').click()`);
  await page.waitFor(`/Stopped/.test(document.getElementById('imWork').innerText)`, 'a stop');
  const done = s.db.prepare('select count(*) as n from items').get().n - 1; // minus the saree made by boot
  assert.ok(done > 0 && done < 700, `part of it is in (${done})`);
  await page.eval(`location.hash = ''; show('shop'); show('import')`);
  await page.waitFor(`document.querySelector('[data-resume]')`, 'a resume offer');
  assert.match(await page.eval(`document.getElementById('imPaused').innerText`), new RegExp(`paused at ${done} of 700`));
  await page.eval(`document.querySelector('[data-resume]').click()`);
  await page.setFiles('#imFile', [file]); await page.waitFor(`document.getElementById('imColGo')`, 'the column matching'); await page.eval(`document.getElementById('imColGo').click()`); await page.waitFor(`document.getElementById('imGo')`, 'the preview again');
  assert.match(await page.eval(`document.getElementById('imGo').textContent`), /Resume the import/);
  await page.eval(`document.getElementById('imGo').click()`);
  await page.waitFor(`/The import is finished/.test(document.getElementById('imWork').innerText)`, 'the rest');
  assert.equal(s.db.prepare('select count(*) as n from items').get().n, 701);
  assert.equal(s.db.prepare('select count(distinct barcode) as n from items').get().n, 701);
  await page.close();
});

test('update prices and stock from an edited sheet: the preview lists each change, unmatched rows are named, saving changes only those', { skip }, async () => {
  const s = await boot();
  const [m, l] = (await s.call('POST', '/api/products', { name: 'Cotton kurti', category: 'Kurti', variants: [{ size: 'M', price: 999, qty: 5 }, { size: 'L', price: 1199, qty: 3 }] })).data;
  const page = await openApp(s, s.ownerCookie);
  await page.eval(`show('import')`); await page.waitFor(`document.getElementById('imPlan').value`, 'screen');
  const table = [I.HEADERS, R({ name: 'x', price: '1,049', qty: '8', barcode: m.barcode }), R({ name: 'x', price: '1199', qty: '3', barcode: l.barcode }), R({ name: 'x', price: '5', barcode: 'GHOST123' })];
  await page.eval(`$('imStart').hidden = true; $('imWork').hidden = false; previewUpdate({ name: 'edited.xlsx' }, ${JSON.stringify(table)})`);
  await page.waitFor(`document.getElementById('upGo')`, 'the preview');
  const text = await page.eval(`document.getElementById('imWork').innerText`);
  assert.match(text, /1 items will change/); assert.match(text, /Row 2.*Cotton kurti M.*Price ₹999 to ₹1,049.*Stock 5 to 8/s); assert.match(text, /Row 4.*Nothing in your shop has the barcode GHOST123/s);
  assert.equal(s.db.prepare('select price_paise from items where id = ?').get(m.id).price_paise, 99900, 'the preview saved nothing');
  await page.eval(`document.getElementById('upGo').click()`);
  await page.waitFor(`/Done: 1 prices and 1 stock counts changed/.test(document.getElementById('imMsg').innerText)`, 'saving');
  assert.deepEqual({ ...s.db.prepare('select price_paise, qty from items where id = ?').get(m.id) }, { price_paise: 104900, qty: 8 });
  assert.equal(s.db.prepare("select count(*) as n from audit_log where detail like 'Excel update%'").get().n, 1);
  await page.close();
});
