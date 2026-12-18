import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { openDb } from '../db.mjs';
import { saveSettings, getSettings, THEME_IDS, THEME_COLORS, Bad } from '../billing.mjs';

// Load the browser file without a browser: it only needs a bare global.
const sandbox = { globalThis: null };
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8'), sandbox);
const Theme = sandbox.Theme;

test('server and browser agree on the list of themes', () => {
  assert.deepEqual(Object.keys(Theme.THEMES), THEME_IDS);
  assert.equal(Theme.DEFAULT, THEME_IDS[0]);
  for (const [id, t] of Object.entries(Theme.THEMES)) assert.equal(THEME_COLORS[id], t.brand, `${id}: the home-screen colour must match the theme`);
});

test('every theme is readable (WCAG AA, 4.5:1) for the pairs the app actually uses', () => {
  for (const [id, t] of Object.entries(Theme.THEMES)) {
    const pairs = {
      'text on page': [t.ink, t.bg], 'text on card': [t.ink, t.card], 'muted text on page': [t.muted, t.bg],
      'muted text on card': [t.muted, t.card], 'button text on brand': [t.onBrand, t.brand],
      'brand as text on page': [t.brand, t.bg], 'brand as text on card': [t.brand, t.card], 'brand on tag': [t.brand, t.soft],
      'good on page': [t.ok, t.bg], 'good on its box': [t.ok, t.okSoft], 'bad on page': [t.bad, t.bg], 'bad on its box': [t.bad, t.badSoft],
    };
    for (const [what, [fg, bg]] of Object.entries(pairs)) {
      assert.ok(Theme.contrast(fg, bg) >= 4.5, `${id}: ${what} is ${Theme.contrast(fg, bg).toFixed(2)}:1`);
    }
  }
});

test('a shop colour is darkened until white text on it is readable, never lightened', () => {
  for (const c of ['#ffd700', '#ffffff', '#ff69b4', '#00ffff', '#7a1f4d']) {
    const out = Theme.readableBrand(c);
    assert.ok(Theme.contrast(out, '#ffffff') >= 4.5, `${c} -> ${out}`);
  }
  assert.equal(Theme.readableBrand('#7a1f4d'), '#7a1f4d'); // already fine: untouched
});

test('own colour applies on light themes, is ignored on the dark one, unknown theme falls back', () => {
  const light = Theme.resolve({ theme: 'jasmine', brand_color: '#ffd700' });
  assert.notEqual(light.brand, Theme.THEMES.jasmine.brand);
  assert.ok(light.custom && Theme.contrast(light.brand, '#ffffff') >= 4.5);
  assert.equal(Theme.resolve({ theme: 'midnight', brand_color: '#ff0000' }).brand, Theme.THEMES.midnight.brand);
  assert.equal(Theme.resolve({ theme: 'nope' }).id, 'tillo');
  assert.equal(Theme.resolve({ theme: 'silk', brand_color: 'javascript:1' }).brand, Theme.THEMES.silk.brand);
});

test('printed documents never use the dark theme gold on white paper', () => {
  const t = Theme.resolve({ theme: 'midnight' });
  assert.ok(Theme.contrast(t.docBrand, '#ffffff') >= 4.5);
});

test('settings: theme, colour and tagline are validated and saved', () => {
  const db = openDb(':memory:');
  assert.equal(getSettings(db).theme, 'tillo');
  saveSettings(db, { theme: 'ikat', brand_color: '#336699', tagline: 'Sarees and more' });
  const s = getSettings(db);
  assert.deepEqual([s.theme, s.brand_color, s.tagline], ['ikat', '#336699', 'Sarees and more']);
  saveSettings(db, { brand_color: '' });
  assert.equal(getSettings(db).brand_color, '');
  for (const bad of [{ theme: 'hacker' }, { brand_color: 'red' }, { brand_color: '#12345' }, { tagline: 'x'.repeat(61) }]) {
    assert.throws(() => saveSettings(db, bad), Bad, JSON.stringify(bad));
  }
  assert.equal(getSettings(db).theme, 'ikat'); // a refused save changes nothing
});

test('the accent is a real colour on every theme, and follows an own brand colour', () => {
  for (const [id, t] of Object.entries(Theme.THEMES)) assert.ok(!t.accent || Theme.isHex(t.accent), id);
  assert.equal(Theme.THEMES.tillo.accent, '#a0cd0f');
  const custom = Theme.resolve({ theme: 'tillo', brand_color: '#336699' });
  assert.equal(custom.accent, custom.brand);
});

test('brand files exist: icons are PNGs of the sizes the manifest promises, and the pages point at real logo files', () => {
  const pub = new URL('../public/', import.meta.url);
  const size = (f) => { const b = fs.readFileSync(new URL(f, pub)); assert.equal(b.subarray(1, 4).toString(), 'PNG', f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  assert.deepEqual(size('icon-192.png'), [192, 192]);
  assert.deepEqual(size('icon-512.png'), [512, 512]);
  assert.deepEqual(size('apple-touch-icon.png'), [180, 180]);
  assert.deepEqual(size('favicon-32.png'), [32, 32]);
  const [w, h] = size('brand/tillo-logo.png');
  assert.ok(w >= 800 && w / h > 2.5 && w / h < 3.5, `logo is ${w}x${h}`);
  const html = fs.readFileSync(new URL('index.html', pub), 'utf8');
  for (const [, ref] of html.matchAll(/(?:src|href)="((?:brand\/|icon|apple|favicon)[^"]+)"/g)) assert.ok(fs.existsSync(new URL(ref, pub)), `index.html points at missing ${ref}`);
});

test('the sign-in screen and More credit fawlabs.in, with a safe external link', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const links = [...html.matchAll(/<a href="https:\/\/fawlabs\.in"([^>]*)>/g)];
  assert.equal(links.length, 2);
  for (const [, attrs] of links) assert.match(attrs, /rel="noopener"/);
  assert.ok(html.includes('Powered by <a href="https://fawlabs.in"'));
});

test('the extra colours worked out for every theme are readable: main-action text, teal text, and the header gradient', () => {
  for (const [id, base] of Object.entries(Theme.THEMES)) {
    for (const custom of [false, true]) {
      if (custom && base.dark) continue;
      const t = Theme.resolve({ theme: id, brand_color: custom ? '#ffd700' : '' });
      const d = Theme.derive(t);
      const label = `${id}${custom ? ' + own colour' : ''}`;
      assert.ok(Theme.contrast(Theme.pickOn(d.accent), d.accent) >= 4.5, `${label}: text on the main-action colour`);
      assert.ok(Theme.contrast(d.secondaryText, t.card) >= 4.5, `${label}: teal text on cards (${d.secondaryText})`);
      assert.ok(Theme.contrast(d.secondaryText, d.secondarySoft) >= 4.5, `${label}: teal text on its soft tint`);
      assert.ok(Theme.contrast(t.brand, d.accentSoft) >= 4.5, `${label}: brand text on the soft lime tint`);
      assert.ok(Theme.contrast(t.onBrand, d.heroFrom) >= 4.5 && Theme.contrast(t.onBrand, d.heroTo) >= 4.5, `${label}: header text on both ends of the gradient`);
    }
  }
  const tillo = Theme.derive(Theme.resolve({ theme: 'tillo' }));
  assert.equal(tillo.secondary, '#04a99f'); assert.equal(tillo.accent, '#a0cd0f');
  assert.notEqual(tillo.heroTo, tillo.heroFrom); // the default theme's header really is a gradient
  const own = Theme.derive(Theme.resolve({ theme: 'tillo', brand_color: '#336699' }));
  assert.equal(own.heroTo, own.heroFrom);          // an own colour stays one flat colour
});
