// Retakes the guide's screenshots from a throw-away demo shop with made-up data, on this computer only. It never touches a real shop.
//   node tools/take-guide-shots.mjs [only,these,names]       (needs Google Chrome; writes public/guide-img/*.jpg, 560 px wide)
import { writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../db.mjs';
import { createServer } from '../server.mjs';
import { createApi } from '../app.mjs';
import { launchChrome } from './cdp.mjs';

const out = new URL('../public/guide-img/', import.meta.url).pathname;
const only = new Set((process.argv[2] ?? '').split(',').filter(Boolean));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const db = openDb(':memory:');
const server = createServer(db);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body, cookie) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
  return { data: await res.json().catch(() => null), cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
};
const owner = await call('POST', '/api/auth/setup', { name: 'Sunita', username: 'sunita', password: 'demo password 1', shop_name: 'Sunita Boutique' });
const ck = owner.cookie;
await call('PUT', '/api/settings', { tagline: 'Sarees, kurtis and tailoring', state: 'Telangana' }, ck);

// ---- made-up stock
const api = createApi(db);
const mk = (name, category, rows, extra = {}) => api.createProduct({ name, category, ...extra, variants: rows.map(([size, colour, price, qty]) => ({ size, colour, price, qty })) });
mk('Cotton kurti', 'Kurti', [['S', 'Blue', 999, 8], ['M', 'Blue', 999, 2], ['L', 'Blue', 1099, 0], ['M', 'Green', 999, 10]]);
mk('Anarkali set', 'Kurti', [['M', 'Maroon', 2499, 6], ['L', 'Maroon', 2499, 1]], { low_at: 2 });
mk('Rayon top', 'Tops', [['S', '', 599, 12], ['M', '', 599, 9], ['L', '', 599, 14]]);
mk('Hair band', '', [['', '', 60, 40]]);
mk('Cotton blouse', 'Blouse', [['32', 'Red', 450, 0], ['34', 'Red', 450, 0]]);
api.createProduct({ name: 'Kanjivaram silk saree', category: 'Saree', kind: 'piece', variants: [{ colour: 'Maroon', price: 12500 }] });
const items = (q) => db.prepare('select i.* from items i join products p on p.id = i.product_id where p.name like ? order by i.id').all(`%${q}%`);
const kurti = items('Cotton kurti'), top = items('Rayon');
// a few bills over the week, so Home has numbers
const bill = (n, lines, paid) => call('POST', '/api/bills', { client_key: 'demo' + n, lines, payments: [{ method: 'upi', amount: paid }] }, ck);
await bill(1, [{ item_id: kurti[0].id, qty: 2 }], 1998); await bill(2, [{ item_id: top[1].id, qty: 3 }, { item_id: kurti[3].id, qty: 1 }], 2796);

const chrome = await launchChrome();
const page = await (await chrome.newPage()).init({ width: 320, height: 692 });
await page.goto(base + '/welcome');
await page.cookie('tillo_sid', ck.split('=')[1], base);
await page.goto(base + '/');
await page.waitFor(`typeof nav !== 'undefined' && nav.current()`, 'the app');
await page.eval(`localStorage.setItem('tillo_demo', '1')`);

const type = (id, value) => page.eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
async function shot(name, quality = 82) {
  if (only.size && !only.has(name)) return;
  await sleep(500);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  const dir = mkdtempSync(join(tmpdir(), 'shot-'));
  const png = join(dir, name + '.png'); writeFileSync(png, Buffer.from(data, 'base64'));
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '--resampleWidth', '560', png, '--out', out + name + '.jpg'], { stdio: 'ignore' });
  console.log('took', name);
}
const scrollTo = (sel, block = 'start') => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: ${JSON.stringify(block)} }); window.scrollBy(0, -100); })()`);
const top0 = () => page.eval(`window.scrollTo(0, 0)`);

// Home (an orange and a red line)
await page.eval(`show('home')`); await page.waitFor(`document.querySelector('#hmAttention .att.stock')`, 'home'); await top0(); await shot('06-home'); await scrollTo('#hmAttention'); await shot('34-home-attention');
// Bill: two items in the list, then the payment, then saved
await page.eval(`show('bill')`);
for (const [q, k] of [['cotton kurti m blue', 0], ['rayon top m', 0]]) {
  await type('nameQ', q); await page.waitFor(`document.querySelectorAll('#nameResults [data-nadd]').length > 0`, 'results');
  await page.eval(`document.querySelector('#nameResults [data-nadd]').click()`); await sleep(300);
}
await page.eval(`document.getElementById('nameQ').value = ''; document.getElementById('nameResults').innerHTML = ''`);
await page.waitFor(`document.querySelectorAll('#cart > .card').length >= 2`, 'the cart'); await top0(); await shot('07-bill-cart');
await type('mobile', '9876500011'); await sleep(300);
await type('payUpi', '1598'); await scrollTo('#checkout'); await shot('08-bill-payment');
await page.eval(`document.getElementById('saveBill').click()`); await page.waitFor(`nav.current() === 'done'`, 'the bill saved'); await top0(); await shot('09-bill-saved');
// Stock with the colours; one product's sizes open
await page.eval(`show('stock')`); await page.waitFor(`document.querySelectorAll('#list [data-prod]').length >= 5`, 'stock');
await page.eval(`[...document.querySelectorAll('#list [data-prod]')].find((x) => x.querySelector('strong').textContent === 'Cotton kurti').querySelector('[data-open]').click()`);
await page.waitFor(`document.querySelectorAll('#list .sizes .var').length >= 4`, 'sizes'); await scrollTo('#list [data-prod][data-prod="1"]'); await shot('11-stock');
// Add product: filled in, price and quantity boxes showing
await page.eval(`openAdd()`); await page.waitFor(`nav.current() === 'add' && document.querySelectorAll('#pCat option').length > 5`, 'add');
await type('pName', 'Cotton kurti'); await page.eval(`(() => { const c = document.getElementById('pCat'); c.value = [...c.options].find((o) => o.textContent === 'Kurti').value; c.dispatchEvent(new Event('change')); })()`);
await type('pSizes', 'S, M, L'); await type('samePrice', '999'); await page.eval(`document.getElementById('samePriceBtn').click()`);
await page.eval(`document.querySelectorAll('#vars [data-f=qty]').forEach((e, n) => { e.value = [6, 8, 4][n]; e.dispatchEvent(new Event('input', { bubbles: true })); })`);
await top0(); await scrollTo('#pLow', 'center'); await sleep(200); await shot('12-add-product');
await scrollTo('#gridBox h2'); await shot('33-add-grid');
// After saving: the success screen
await type('pName', 'Cotton kurti long'); await page.eval(`document.getElementById('save').click()`);
await page.waitFor(`nav.current() === 'done'`, 'success'); await top0(); await shot('26-add-saved');
// Buy
await page.eval(`show('buy')`); await top0(); await shot('14-buy');
// Import, Update, Scanner test, Print center
await page.eval(`show('import')`); await page.waitFor(`document.getElementById('imHistory')`, 'import'); await top0(); await shot('27-import');
await scrollTo('#imExport'); await shot('28-update-excel');
await page.eval(`show('labels')`); await page.waitFor(`document.getElementById('lbSource')`, 'labels'); await top0(); await shot('13-labels');
await page.eval(`document.getElementById('lbDesign').open = true`); await page.waitFor(`document.querySelector('#lbPreview canvas, #lbPreview img')`, 'preview').catch(() => {});
await scrollTo('#lbDesign'); await shot('29-label-design');
await scrollTo('#rcWidth', 'start'); await shot('30-receipt-settings');
await page.eval(`document.getElementById('lbSetup').open = true`); await scrollTo('#lbSetup'); await shot('31-printing-setup');
await page.eval(`show('scantest')`); await top0(); await sleep(300); await page.keys('8901234567893', { gap: 5, end: 'Enter' }); await sleep(400); await shot('32-scanner-test');
if (page.logs.length) console.log('page problems:', page.logs);
await page.close(); await chrome.close(); await new Promise((r) => { server.close(r); server.closeAllConnections(); });
