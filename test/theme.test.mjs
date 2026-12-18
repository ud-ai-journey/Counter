import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { openDb } from '../db.mjs';
import { saveSettings, getSettings, THEME_IDS, Bad } from '../billing.mjs';

// Load the browser file without a browser: it only needs a bare global.
const sandbox = { globalThis: null };
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8'), sandbox);
const Theme = sandbox.Theme;

test('server and browser agree on the list of themes', () => {
  assert.deepEqual(Object.keys(Theme.THEMES), THEME_IDS);
  assert.equal(Theme.DEFAULT, THEME_IDS[0]);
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
  assert.equal(Theme.resolve({ theme: 'nope' }).id, 'silk');
  assert.equal(Theme.resolve({ theme: 'silk', brand_color: 'javascript:1' }).brand, Theme.THEMES.silk.brand);
});

test('printed documents never use the dark theme gold on white paper', () => {
  const t = Theme.resolve({ theme: 'midnight' });
  assert.ok(Theme.contrast(t.docBrand, '#ffffff') >= 4.5);
});

test('settings: theme, colour and tagline are validated and saved', () => {
  const db = openDb(':memory:');
  assert.equal(getSettings(db).theme, 'silk');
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
