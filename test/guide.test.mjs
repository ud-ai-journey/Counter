import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { qrWithLogo, qrMatrix, logoModules } from '../tools/qr.mjs';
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
  const stamp = createHash('sha256').update(readFileSync(new URL('../tools/guide-content.mjs', import.meta.url))).update(readFileSync(new URL('../tools/build-guides.mjs', import.meta.url))).update(readFileSync(new URL('../tools/qr.mjs', import.meta.url))).digest('hex').slice(0, 16);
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
    assert.doesNotMatch(html, /(src|href)="https?:\/\/(?!fawlabs\.in\/tillo(?:"|\/))/i, `${file} points at another site`);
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
  assert.equal(read('public/guide-qr.svg'), qrWithLogo(APP_URL), 'the QR file is not the code for ' + APP_URL + ' with the logo: run  node tools/build-guides.mjs');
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

test('the QR code has the logo in the middle and still scans: it decodes with the whole logo area blanked out, and the logo is a small part of the code', () => {
  const svg = read('public/guide-qr.svg');
  assert.match(svg, /<image [^>]*href="data:image\/png;base64,/, 'the logo is missing from the QR code');
  const { n, dark } = qrMatrix(APP_URL), k = logoModules(n), from = (n - k) / 2;
  assert.ok((k * k) / (n * n) < 0.08, 'the logo must cover well under 8% of the code (error correction can repair up to 30%)');
  assert.equal(k % 2, n % 2, 'the logo must sit exactly in the middle');
  // a real QR reader (the same library the app uses for the camera), reading the code with the logo area treated as blank
  const ctx = {}; ctx.self = ctx.window = ctx.globalThis = ctx;
  runInNewContext(read('public/vendor/zxing-library.min.js'), ctx);
  const Z = ctx.ZXing, scale = 6, quiet = 4, side = (n + 2 * quiet) * scale, px = new Int32Array(side * side).fill(0xffffffff);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!dark(r, c) || (r >= from && r < from + k && c >= from && c < from + k)) continue;
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) px[((r + quiet) * scale + y) * side + (c + quiet) * scale + x] = 0xff000000;
  }
  const reader = new Z.MultiFormatReader(); reader.setHints(new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.QR_CODE]]]));
  assert.equal(reader.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.RGBLuminanceSource(px, side, side)))).getText(), APP_URL);
});

// ---- link previews (Open Graph): what WhatsApp and others show when a link is pasted
const jpegSize = (b) => { let i = 2; while (i < b.length) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1]; if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] }; i += 2 + ((b[i + 2] << 8) | b[i + 3]); } return null; };
const meta = (html, prop) => (html.match(new RegExp(`<meta (?:property|name)="${prop}" content="([^"]*)"`)) ?? [])[1];
const PAGES = { 'index.html': ['', 'en'], 'welcome.html': ['welcome', 'en'], 'guide.html': ['guide', 'en'], 'guide-te.html': ['guide-te', 'te'], 'features.html': ['features', 'en'], 'features-te.html': ['features-te', 'te'] };

test('every public page has link-preview tags: title, text, an absolute https address, a real 1200 x 630 picture, and the right language', () => {
  for (const [file, [slug, lang]] of Object.entries(PAGES)) {
    const html = read(`public/${file}`), where = file;
    const url = `https://fawlabs.in/tillo${slug ? '/' + slug : ''}`;
    assert.equal(meta(html, 'og:url'), url, where);
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`), `${where}: canonical`);
    assert.equal(meta(html, 'og:type'), 'website'); assert.equal(meta(html, 'og:site_name'), 'Tillo');
    const title = meta(html, 'og:title'), desc = meta(html, 'og:description');
    assert.ok(title && title.length >= 8 && title.length <= 90, `${where}: title length`);
    assert.ok(desc && desc.length >= 40 && desc.length <= 200, `${where}: description length ${desc?.length}`);
    assert.equal(meta(html, 'twitter:card'), 'summary_large_image'); assert.equal(meta(html, 'twitter:title'), title); assert.equal(meta(html, 'twitter:description'), desc);
    const img = meta(html, 'og:image');
    assert.match(img, /^https:\/\/fawlabs\.in\/tillo\/og\/[\w-]+\.jpg$/, `${where}: the picture must be an absolute https address`);
    assert.equal(meta(html, 'twitter:image'), img);
    assert.equal(meta(html, 'og:image:width'), '1200'); assert.equal(meta(html, 'og:image:height'), '630');
    assert.ok(meta(html, 'og:image:alt'), `${where}: picture description`);
    // the picture exists, is what the tags say, and is light enough for WhatsApp to show
    const file2 = new URL(`../public/og/${img.split('/').pop()}`, import.meta.url);
    assert.ok(existsSync(file2), `${where}: ${img} is missing`);
    const bytes = readFileSync(file2), size = jpegSize(bytes);
    assert.deepEqual(size, { w: 1200, h: 630 }, `${where}: the picture is not 1200 x 630`);
    assert.ok(bytes.length < 300_000, `${where}: the picture is ${bytes.length} bytes; WhatsApp may not show pictures over about 300 KB`);
    // Telugu pages announce Telugu, in Telugu
    if (lang === 'te') { assert.equal(meta(html, 'og:locale'), 'te_IN'); assert.match(title + desc, TELUGU, `${where}: Telugu page, English preview`); assert.match(img, /tillo-te\.jpg$/); }
    else assert.equal(meta(html, 'og:locale'), 'en_IN');
  }
});

test('the English feature sheet links to the English guide and the Telugu one to the Telugu guide, and each sheet links to the other language', () => {
  const en = read('public/features.html'), te = read('public/features-te.html');
  assert.match(en, /<a href="guide">Full guide<\/a>/); assert.match(en, /<a href="features-te">/);
  assert.match(te, /<a href="guide-te">/); assert.match(te, /<a href="features">/);
  assert.doesNotMatch(en, /<a href="guide-te">Full guide/);
});

test('the preview pictures are served to anyone, as pictures, and the preview tags survive the sub-path', async () => {
  const s = await boot();
  for (const f of ['tillo.jpg', 'tillo-te.jpg']) { const r = await fetch(`${s.base}/og/${f}`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg'); }
  const home = await (await fetch(s.base + '/')).text();
  assert.match(home, /property="og:image" content="https:\/\/fawlabs\.in\/tillo\/og\/tillo\.jpg"/, 'the sign-in page carries the preview tags');
  await s.close();
});
