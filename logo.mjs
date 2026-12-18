// The shop's logo: one small picture, kept with the shop's settings, shown on invoices and in the app.
// Only PNG and JPEG are accepted, and the file is checked for real (not just its name): the first and last bytes, and its size in pixels.
// SVG is refused on purpose, since an SVG file can carry scripts. The picture is served back with a fixed type, so it can never run as a page.
import { createHash } from 'node:crypto';
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';

export const MAX_LOGO_BYTES = 180_000;   // the page shrinks it to a few tens of KB first; this is the ceiling
export const MAX_LOGO_SIDE = 2000;       // pixels, so nobody can store a picture that is huge when opened

const b64bytes = (s) => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 !== 0) throw new Bad('That picture could not be read. Choose a PNG or JPEG file.');
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const toB64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const same = (bytes, at, expect) => expect.every((v, i) => bytes[at + i] === v);
const u32 = (b, at) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

function pngSize(b) {
  // 8-byte signature, then the IHDR chunk (length 13, "IHDR", width, height); the file must end with an IEND chunk.
  if (!same(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) || !same(b, 12, [0x49, 0x48, 0x44, 0x52])) return null;
  if (!same(b, b.length - 8, [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])) return null;
  return { w: u32(b, 16), h: u32(b, 20) };
}
function jpegSize(b) {
  if (!same(b, 0, [0xff, 0xd8, 0xff]) || !same(b, b.length - 2, [0xff, 0xd9])) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] }; // start of frame
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return null;
}

// Checks a picture sent as "data:image/png;base64,...". Returns what to keep, or throws a plain message.
export function checkLogo(dataUrl) {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  if (!m) throw new Bad('Choose a PNG or JPEG picture (not SVG, GIF or a document).');
  const bytes = b64bytes(m[2]);
  if (bytes.length < 40) throw new Bad('That picture is too small to be real.');
  if (bytes.length > MAX_LOGO_BYTES) throw new Bad(`That picture is too big (over ${Math.round(MAX_LOGO_BYTES / 1000)} KB). Choose a smaller one.`);
  const type = m[1] === 'png' ? 'image/png' : 'image/jpeg';
  const size = m[1] === 'png' ? pngSize(bytes) : jpegSize(bytes);
  if (!size) throw new Bad(`That file is not a real ${m[1].toUpperCase()} picture.`);
  if (!size.w || !size.h || size.w > MAX_LOGO_SIDE || size.h > MAX_LOGO_SIDE) throw new Bad(`The picture must be at most ${MAX_LOGO_SIDE} pixels on each side.`);
  return { type, bytes, version: createHash('sha256').update(bytes).digest('hex').slice(0, 10) };
}

export function saveLogo(db, dataUrl) {
  const l = checkLogo(dataUrl);
  tx(db, () => {
    const put = db.prepare('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value');
    put.run('logo_data', toB64(l.bytes)); put.run('logo_type', l.type); put.run('logo_v', l.version);
  });
  return { logo_v: l.version };
}

export function removeLogo(db) {
  tx(db, () => { db.prepare("delete from settings where key in ('logo_data', 'logo_type')").run(); db.prepare("insert into settings (key, value) values ('logo_v', '') on conflict(key) do update set value = ''").run(); });
  return { logo_v: '' };
}

export function getLogo(db) {
  const rows = Object.fromEntries(db.prepare("select key, value from settings where key in ('logo_data', 'logo_type')").all().map((r) => [r.key, r.value]));
  if (!rows.logo_data || !['image/png', 'image/jpeg'].includes(rows.logo_type)) return null;
  return { type: rows.logo_type, bytes: b64bytes(rows.logo_data) };
}
