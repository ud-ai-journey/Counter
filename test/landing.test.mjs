import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pub = new URL('../public/', import.meta.url);
const html = fs.readFileSync(new URL('welcome.html', pub), 'utf8');

test('the landing page has what a shared link and a search result need', () => {
  assert.match(html, /<title>Tillo[^<]{10,}<\/title>/);
  assert.match(html, /<meta name="description" content="[^"]{60,200}">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/fawlabs\.in\/tillo\/brand\/tillo-logo\.png">/);
  assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1, 'exactly one main heading');
  assert.match(html, /<html lang="en">/);
  assert.match(html, /name="viewport"/);
});

test('every file the landing page points at exists, and nothing is fetched from elsewhere', () => {
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length > 15);
  for (const ref of refs) {
    if (ref.startsWith('#') || ref.startsWith('https://fawlabs.in')) continue;   // in-page links and the owner's own site
    if (ref === './' || ref === 'welcome') continue;                                 // the app itself, and this page
    assert.ok(!/^(https?:)?\/\//.test(ref), `external address ${ref}`);
    assert.ok(!ref.startsWith('/'), `root-absolute address ${ref}: it would break under /tillo`);
    assert.ok(fs.existsSync(new URL(ref, pub)), `missing file ${ref}`);
  }
  // files pulled in from the page's own style sheet (the font) must exist too
  for (const [, ref] of html.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/g)) {
    assert.ok(!/^(https?:)?\/\//.test(ref) && !ref.startsWith('/'), `style sheet address ${ref}`);
    assert.ok(fs.existsSync(new URL(ref, pub)), `missing file ${ref}`);
  }
  assert.ok(!/<script/i.test(html), 'no scripts: nothing to block, nothing to break');
  assert.ok(!/url\(\s*['"]?https?:/i.test(html), 'no remote images or fonts');
  for (const link of html.matchAll(/<a [^>]*target="_blank"[^>]*>/g)) assert.match(link[0], /rel="noopener"/);
  // the anchors in the menu land on real sections
  for (const [, id] of html.matchAll(/href="#([\w-]+)"/g)) assert.ok(html.includes(`id="${id}"`), `no section #${id}`);
});

test('every picture has a description for people who cannot see it (or is purely decoration)', () => {
  for (const [tag] of html.matchAll(/<img [^>]*>/g)) assert.match(tag, /\salt="/, tag.slice(0, 80));
  const phones = [...html.matchAll(/<img src="brand\/shots\/[^"]+" alt="([^"]*)"/g)];
  assert.ok(phones.filter(([, alt]) => alt.length > 15).length >= 4, 'the step screenshots carry real descriptions');
});

test('the page makes no promise the product has not kept', () => {
  const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').toLowerCase();
  for (const bad of ['testimonial', 'trusted by', 'customers love', 'lorem', 'todo', 'coming soon', '99.9', 'unlimited', 'best in', 'award', 'offline mode', 'works offline']) assert.ok(!text.includes(bad), `found "${bad}"`);
  assert.match(text, /needs? the internet/);                              // it says plainly that it needs internet
  assert.match(text, /not a gst return/);                                  // and that the summary is not a filing
  assert.match(text, /confirm your rates with your accountant/);
});

test('the screenshots are real images of a sensible size', () => {
  for (const name of ['home', 'bill', 'orders', 'invoice', 'labels']) {
    const b = fs.readFileSync(new URL(`brand/shots/${name}.jpg`, pub));
    assert.deepEqual([...b.subarray(0, 3)], [0xff, 0xd8, 0xff], `${name} is a JPEG`);
    assert.ok(b.length > 15_000 && b.length < 150_000, `${name} is ${b.length} bytes`);
  }
});

test('the page is built to load smoothly and respect people who dislike motion', () => {
  // every picture states its size, so nothing jumps while it loads
  for (const [tag] of html.matchAll(/<img [^>]*>/g)) assert.match(tag, /\swidth="\d+"[^>]*\sheight="\d+"|\sheight="\d+"[^>]*\swidth="\d+"/, tag.slice(0, 90));
  // pictures below the first screen load lazily; the hero ones do not
  const lazy = [...html.matchAll(/<img [^>]*loading="lazy"[^>]*>/g)].length;
  assert.ok(lazy >= 6, `${lazy} lazy pictures`);
  // anything that moves can be switched off
  assert.match(html, /@keyframes/);
  assert.match(html, /prefers-reduced-motion:\s*reduce\)\s*\{[^}]*animation:\s*none/);
  // the font is the one we ship, and falls back to the system font while loading
  assert.match(html, /font-display:\s*swap/);
  assert.match(html, /font-family:var\(--display\)|--display:\s*"Jakarta",\s*ui-sans-serif/);
  // the font's licence travels with it
  assert.ok(fs.existsSync(new URL('fonts/OFL-plus-jakarta-sans.txt', pub)));
  assert.match(fs.readFileSync(new URL('fonts/OFL-plus-jakarta-sans.txt', pub), 'utf8'), /SIL Open Font License/);
});

test('the page works as one piece: a barcode graphic, every icon it uses, and a single main heading', () => {
  const defined = new Set([...html.matchAll(/<symbol id="([\w-]+)"/g)].map((m) => m[1]));
  const used = [...html.matchAll(/<use href="#([\w-]+)"/g)].map((m) => m[1]);
  assert.ok(used.length >= 15);
  for (const id of used) assert.ok(defined.has(id), `icon #${id} is used but not defined`);
  assert.ok((html.match(/<rect x="\d+" y="0" width="\d" height="60"\/>/g) ?? []).length >= 40, 'the barcode graphic is drawn');
  assert.ok(!html.includes('<!--BARS-->'), 'the placeholder was filled in');
});
