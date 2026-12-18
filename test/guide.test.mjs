import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { openDb } from '../db.mjs';
import { createServer } from '../server.mjs';
import { SECTIONS, FEATURES, URL as APP_URL } from '../tools/guide-content.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const TELUGU = /[\u0C00-\u0C7F]/;
const bolds = (s) => [...String(s).matchAll(/<b>(.*?)<\/b>/g)].map((m) => m[1]);
// the app's own words, to tell a button name (never translated) from a bold label that is just emphasis (translated)
const APP_TEXT = ['index.html', 'app.js', 'auth.js', 'twofactor.js', 'labels.html', 'invoice.html', 'creditnote.html', 'jobsheet.html'].map((f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8')).join('\n').toLowerCase();
// phrases the guide stresses in bold that are emphasis, not button names (they may also happen to occur in the app's sentences)
const EMPHASIS = new Set(['two-factor sign-in', 'only once', '7 days']);
const inApp = (name) => !EMPHASIS.has(name) && APP_TEXT.includes(name.replace(/&amp;/g, '&').toLowerCase());
// every piece of text in a block, as [language, text] pairs
const texts = (b, code) => {
  const out = [];
  const add = (v) => { if (Array.isArray(v)) v.forEach(add); else if (typeof v === 'string') out.push(v); };
  add(b[code]); if (b.q) { add(b.q[code]); add(b.a[code]); } if (b.cap) add(b.cap[code]);
  if (b.head) add(b.head[code]); if (b.rows) b.rows.forEach((r) => add(r[code]));
  return out;
};

test('the English and Telugu guides say the same things in the same order: same parts, same pictures, same button names', () => {
  assert.ok(SECTIONS.length >= 12);
  for (const s of SECTIONS) {
    assert.ok(s.title.en && s.title.te, `${s.id} needs a title in both languages`);
    for (const [i, b] of s.blocks.entries()) {
      const where = `${s.id} block ${i} (${b.k})`;
      const en = texts(b, 'en'), te = texts(b, 'te');
      assert.ok(en.length > 0, `${where} has no English`);
      assert.equal(te.length, en.length, `${where}: Telugu has a different number of lines`);
      // the Telugu is really Telugu, not English pasted in (a table's Yes/No cells and header names may stay Latin)
      // (a line made only of button names, like a list of date buttons, has nothing to translate)
      if (b.k !== 'table') for (const t of te) if (t.replace(/<b>.*?<\/b>/g, '').replace(/[^A-Za-z\u0C00-\u0C7F]/g, '')) assert.match(t, TELUGU, `${where}: this Telugu text has no Telugu in it: ${t.slice(0, 60)}`);
      // the names of buttons and screens are the same in both: only the words around them are translated
      for (let n = 0; n < en.length; n++) assert.deepEqual(bolds(te[n]).filter(inApp), bolds(en[n]).filter(inApp), `${where}, line ${n + 1}: the bold button names differ between English and Telugu`);
    }
  }
  assert.equal(FEATURES.groups.length, 9);
  for (const g of FEATURES.groups) { assert.ok(g.title.en && g.title.te); assert.equal(g.items.te.length, g.items.en.length, `${g.title.en}: different number of points`); for (const t of [...g.items.te, g.title.te]) assert.match(t, TELUGU); }
});

test('every button and screen name the guide shows in bold really exists in the app (so the guide never describes a button that is not there)', () => {
  // bold words that are not names on the app's own screens: phone and browser terms, examples of what appears, and emphasis
  const NOT_APP_NAMES = new Set(['Chrome', 'Safari', 'iPhone (use Safari):', 'Android (use Chrome):', 'Add to Home Screen', 'Add to Home screen', 'Install app', 'scan the QR code', 'left out', 'Backup:',
    'Balance due ₹0', 'Owes ₹300', 'Advance ₹300', 'INV/26-27/00005', 'ST-0001', 'CN/26-27/00001', 'Make admin', 'Make biller']);
  const missing = new Set();
  for (const s of SECTIONS) for (const b of s.blocks) for (const t of texts(b, 'en')) for (const name of bolds(t)) {
    if (NOT_APP_NAMES.has(name) || EMPHASIS.has(name)) continue;
    if (!inApp(name)) missing.add(name);
  }
  assert.deepEqual([...missing], [], `the guide names buttons that are not in the app: ${[...missing].join(' | ')}`);
});

test('the four pages are up to date with the content file, and each declares its language', () => {
  const stamp = createHash('sha256').update(readFileSync(new URL('../tools/guide-content.mjs', import.meta.url))).update(readFileSync(new URL('../tools/build-guides.mjs', import.meta.url))).digest('hex').slice(0, 16);
  for (const [file, lang] of [['guide.html', 'en'], ['guide-te.html', 'te'], ['features.html', 'en'], ['features-te.html', 'te']]) {
    const html = read(`public/${file}`);
    assert.ok(html.includes(`source ${stamp}`), `${file} is out of date: run  node tools/build-guides.mjs  and  sh tools/make-pdfs.sh`);
    assert.match(html, new RegExp(`<html lang="${lang}">`));
  }
});

test('the pages load nothing from outside, use only addresses that work under /tillo, and use only pictures that exist; no picture is left unused', () => {
  const used = new Set();
  for (const file of ['guide.html', 'guide-te.html', 'features.html', 'features-te.html']) {
    const html = read(`public/${file}`);
    assert.doesNotMatch(html, /<script[^>]+src=/i, `${file} loads a script`);
    assert.doesNotMatch(html, /(src|href)="https?:\/\/(?!fawlabs\.in\/tillo")/i, `${file} points at another site`);
    assert.doesNotMatch(html, /(src|href)="\//, `${file} has an address starting with / which breaks under /tillo`);
    for (const m of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
      const u = m[1];
      if (/^(https?:|mailto:)/.test(u)) continue;
      if (['guide', 'guide-te', 'features', 'features-te'].includes(u)) continue;
      assert.ok(existsSync(new URL(`../public/${u}`, import.meta.url)), `${file} uses ${u} which does not exist`);
      if (u.startsWith('guide-img/')) used.add(u.replace('guide-img/', ''));
    }
  }
  const files = readdirSync(new URL('../public/guide-img/', import.meta.url));
  assert.deepEqual(files.filter((f) => !used.has(f)), [], 'these pictures are not used by any page');
  assert.equal(used.size, files.length);
});

test('the QR code is the sign-in address, the four PDFs exist and are real PDFs, and nothing is huge', () => {
  const ctx = {}; runInNewContext(read('public/vendor/qrcode.js'), ctx);
  const q = ctx.qrcode(0, 'M'); q.addData(APP_URL); q.make();
  assert.equal(read('public/guide-qr.svg'), q.createSvgTag({ cellSize: 8, margin: 0, scalable: true }), 'the QR file is not the code for ' + APP_URL);
  for (const f of ['tillo-guide-english', 'tillo-guide-telugu', 'tillo-features-english', 'tillo-features-telugu']) {
    const path = new URL(`../public/download/${f}.pdf`, import.meta.url);
    assert.ok(existsSync(path), `${f}.pdf is missing: run  sh tools/make-pdfs.sh`);
    const bytes = readFileSync(path);
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    assert.ok(bytes.length > 100_000 && bytes.length < 6_000_000, `${f}.pdf is ${bytes.length} bytes`);
    const pages = (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    assert.equal(pages, f.includes('features') ? 1 : pages, `${f}.pdf must be one page`);
    if (f.includes('guide')) assert.ok(pages >= 10, `${f}.pdf has only ${pages} pages`);
  }
  assert.ok(statSync(new URL('../public/guide-img', import.meta.url)).isDirectory());
});

const open = new Set();
after(async () => { for (const close of [...open]) await close(); });
async function boot(env = {}) {
  const server = createServer(openDb(':memory:'), { env });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const close = () => { open.delete(close); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); };
  open.add(close);
  return { base: `http://127.0.0.1:${server.address().port}`, close };
}

test('anyone can open the guides, the sheets, their pictures and the PDFs without signing in, and they are served as what they are', async () => {
  const s = await boot();
  for (const p of ['/guide', '/guide-te', '/features', '/features-te']) {
    const r = await fetch(s.base + p);
    assert.equal(r.status, 200, p); assert.match(r.headers.get('content-type'), /text\/html/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await r.text(), /<base href="\/">/, 'pages learn where they live, like every other page');
  }
  const img = await fetch(s.base + '/guide-img/01-signin.jpg');
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/jpeg');
  const css = await fetch(s.base + '/guide.css'); assert.equal(css.status, 200); assert.match(css.headers.get('content-type'), /text\/css/);
  const svg = await fetch(s.base + '/guide-qr.svg'); assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  const pdf = await fetch(s.base + '/download/tillo-guide-telugu.pdf');
  assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  await s.close();
  // behind a sub-path (fawlabs.in/tillo) the same pages work and find their own files
  const t = await boot({ BASE_PATH: '/tillo' });
  const page = await fetch(t.base + '/tillo/guide');
  assert.equal(page.status, 200); assert.match(await page.text(), /<base href="\/tillo\/">/);
  assert.equal((await fetch(t.base + '/tillo/guide-img/10-invoice.jpg')).status, 200);
  assert.equal((await fetch(t.base + '/tillo/download/tillo-features-english.pdf')).status, 200);
  await t.close();
});

test('the sign-in screen points to the guide in both languages', () => {
  const html = read('public/index.html');
  assert.match(html, /href="guide"[^>]*>English guide</);
  assert.match(html, /href="guide-te"[^>]*>తెలుగు గైడ్</);
});
