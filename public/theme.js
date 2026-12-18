/* Look and feel. One shop = one theme (plus an optional own brand colour).
   Every colour in the app comes from a CSS variable set here, so a new theme is one entry below.
   Loaded first on every page; applies the last-used theme from localStorage before the page paints. */
(function (root) {
  const SERIF = 'ui-serif, "Iowan Old Style", Georgia, serif';
  const SANS = '-apple-system, system-ui, "Segoe UI", sans-serif';
  const LIGHT = { card: '#ffffff', ok: '#17794a', okSoft: '#e7f5ee', bad: '#b3261e', badSoft: '#fdecea', onBrand: '#ffffff' };

  // The first entry is the default. `docBrand` is the colour used on printed/shared documents (always on white paper).
  const THEMES = {
    tillo:    { name: 'Tillo',           note: 'Deep green with lime',   dark: false, display: SANS,  ...LIGHT, brand: '#004441', accent: '#a0cd0f', soft: '#e3efed', bg: '#f5f9f8', ink: '#0e1f1d', muted: '#536966', line: '#d8e3e1' },
    silk:     { name: 'Saree Silk',      note: 'Deep maroon on ivory',   dark: false, display: SERIF, ...LIGHT, brand: '#7a1f4d', soft: '#f3e8ee', bg: '#fbf8f9', ink: '#241a20', muted: '#6f6169', line: '#e6dde2' },
    zari:     { name: 'Temple Zari',     note: 'Antique gold on cream',  dark: false, display: SERIF, ...LIGHT, brand: '#7a5200', soft: '#f6ecd6', bg: '#fcfaf4', ink: '#2a2218', muted: '#6b6253', line: '#e8e0cc' },
    jasmine:  { name: 'Jasmine',         note: 'Fresh green, light',     dark: false, display: SANS,  ...LIGHT, brand: '#1d6b57', soft: '#e3f1ec', bg: '#f7faf8', ink: '#15241f', muted: '#587068', line: '#dbe7e2' },
    ikat:     { name: 'Indigo Ikat',     note: 'Deep indigo, crisp',     dark: false, display: SANS,  ...LIGHT, brand: '#2d3a8c', soft: '#e8eaf7', bg: '#f8f8fc', ink: '#1a1c2e', muted: '#5f6280', line: '#e0e2ee' },
    rose:     { name: 'Rose Quartz',     note: 'Soft rose, feminine',    dark: false, display: SERIF, ...LIGHT, brand: '#a02856', soft: '#fbe9ef', bg: '#fef7f9', ink: '#2b1a20', muted: '#7a5f67', line: '#f0dde3' },
    mono:     { name: 'Atelier Mono',    note: 'Black and white, modern',dark: false, display: SANS,  ...LIGHT, brand: '#232323', soft: '#eeeeee', bg: '#fafafa', ink: '#1a1a1a', muted: '#626262', line: '#e3e3e3' },
    midnight: { name: 'Midnight Zari',   note: 'Dark with gold, for evenings', dark: true, display: SERIF, docBrand: '#7a5200',
                card: '#1e1a18', ok: '#5fcf95', okSoft: '#14301f', bad: '#ff8a80', badSoft: '#3a1a18', onBrand: '#1a1208',
                brand: '#d9a84e', soft: '#2c2418', bg: '#141110', ink: '#f4ece4', muted: '#a99d94', line: '#3a322d' },
  };
  const DEFAULT = 'tillo';

  // ---- colour maths (also used by the tests to prove every theme is readable)
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const hex = (c) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
  const lum = (h) => { const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const mix = (a, b, t) => { const p = rgb(a), q = rgb(b); return hex(p.map((v, i) => v + (q[i] - v) * t)); };
  const isHex = (v) => /^#[0-9a-f]{6}$/i.test(String(v || ''));

  // A shop's own colour: darkened until white text on it, and the colour as text on white, are both readable.
  function readableBrand(color) {
    let c = color.toLowerCase();
    for (let i = 0; i < 40 && contrast(c, '#ffffff') < 4.6; i++) c = mix(c, '#000000', 0.06);
    return c;
  }

  function resolve(settings) {
    const s = settings || {};
    const t = THEMES[s.theme] || THEMES[DEFAULT];
    const out = { ...t, id: THEMES[s.theme] ? s.theme : DEFAULT };
    if (!t.dark && isHex(s.brand_color)) {
      out.brand = readableBrand(s.brand_color);
      out.soft = mix(out.brand, '#ffffff', 0.9);
      out.accent = out.brand;
      out.custom = true;
    }
    out.docBrand = t.docBrand || out.brand;
    return out;
  }

  function apply(settings, opts) {
    const doc = !!(opts && opts.doc);               // documents stay white paper; only the brand accent follows the theme
    const t = resolve(settings);
    const el = root.document.documentElement;
    const set = (k, v) => el.style.setProperty('--' + k, v);
    set('brand', doc ? t.docBrand : t.brand);
    set('display', t.display);
    set('accent', t.accent || t.brand);  // a small decorative colour (never used for text)
    if (!doc) {
      for (const k of ['soft', 'bg', 'card', 'ink', 'muted', 'line', 'ok', 'ok-soft', 'bad', 'bad-soft']) {
        set(k, t[k.replace(/-(\w)/g, (_, c) => c.toUpperCase())]);
      }
      set('on-brand', t.onBrand);
      el.style.colorScheme = t.dark ? 'dark' : 'light';
      const meta = root.document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', t.brand);
    } else {
      set('soft', mix(t.docBrand, '#ffffff', 0.9));
    }
    el.dataset.theme = t.id;
    const name = (settings && settings.shop_name) || '';
    for (const n of root.document.querySelectorAll('[data-brand-name]')) n.textContent = name || n.dataset.brandName;
    for (const n of root.document.querySelectorAll('[data-brand-tagline]')) { n.textContent = (settings && settings.tagline) || ''; n.hidden = !(settings && settings.tagline); }
    return t;
  }

  const KEY = 'bb_look';
  function remember(settings) {
    try { localStorage.setItem(KEY, JSON.stringify({ theme: settings.theme, brand_color: settings.brand_color, shop_name: settings.shop_name, tagline: settings.tagline })); } catch (e) { /* private mode */ }
  }

  const api = { THEMES, DEFAULT, contrast, mix, isHex, readableBrand, resolve, apply, remember };
  root.Theme = api;

  if (root.document && root.document.documentElement && root.localStorage) {
    const doc = /\/(invoice|creditnote|jobsheet|labels)\.html$/.test(root.location.pathname);
    api.doc = doc;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { /* ignore */ }
    apply(saved, { doc });
    root.document.addEventListener('DOMContentLoaded', () => apply(saved, { doc }));
  }
})(typeof window !== 'undefined' ? window : globalThis);
