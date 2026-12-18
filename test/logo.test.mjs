import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { checkLogo, saveLogo, removeLogo, getLogo, MAX_LOGO_BYTES } from '../logo.mjs';
import { getSettings } from '../billing.mjs';
import { dumpAll } from '../dbcore.mjs';

// Small but structurally real pictures, built here so the tests do not depend on any file.
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const crc = [0xaa, 0xbb, 0xcc, 0xdd];                                   // the checks here read the structure, not the pixel data
const png = (w = 40, h = 20, pad = 0) => new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, (w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255, (h >>> 24) & 255, (h >>> 16) & 255, (h >>> 8) & 255, h & 255, 8, 6, 0, 0, 0, ...crc,
  ...new Array(pad).fill(7),
  0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const jpeg = (w = 40, h = 20, pad = 0) => new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
  0xff, 0xc0, 0, 17, 8, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ...new Array(pad).fill(9), 0xff, 0xd9]);
const url = (type, bytes) => `data:image/${type};base64,${b64(bytes)}`;
const refused = (v, re) => assert.throws(() => checkLogo(v), (e) => e.name === 'Bad' || e.constructor.name === 'Bad' ? (re ? re.test(e.message) : true) : false, `should refuse: ${String(v).slice(0, 40)}`);

test('a real PNG and a real JPEG are accepted, and kept byte for byte', () => {
  const db = openDb(':memory:');
  for (const [type, make, mime] of [['png', png, 'image/png'], ['jpeg', jpeg, 'image/jpeg']]) {
    const bytes = make(300, 120, 100);
    const r = saveLogo(db, url(type, bytes));
    assert.match(r.logo_v, /^[0-9a-f]{10}$/);
    const back = getLogo(db);
    assert.equal(back.type, mime);
    assert.deepEqual([...back.bytes], [...bytes]);
  }
});

test('anything that is not a real PNG or JPEG is refused: SVG, GIF, scripts dressed as pictures, text, wrong names, bad encodings', () => {
  const evilSvg = `data:image/svg+xml;base64,${b64(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))}`;
  refused(evilSvg, /PNG or JPEG/);
  refused(`data:image/gif;base64,${b64(new TextEncoder().encode('GIF89a......................................................................'))}`, /PNG or JPEG/);
  refused(`data:text/html;base64,${b64(new TextEncoder().encode('<script>alert(1)</script>'.repeat(5)))}`, /PNG or JPEG/);
  refused('https://example.com/logo.png', /PNG or JPEG/);
  refused('', /PNG or JPEG/); refused(undefined, /PNG or JPEG/); refused(null, /PNG or JPEG/); refused({ a: 1 }, /PNG or JPEG/);
  const html = new TextEncoder().encode('<html><script>alert(1)</script></html>'.repeat(4));
  refused(url('png', html), /not a real PNG/);                                // says PNG, is a web page
  refused(url('jpeg', html), /not a real JPEG/);
  refused(url('png', jpeg()), /not a real PNG/);                              // a JPEG labelled PNG
  refused(url('jpeg', png()), /not a real JPEG/);
  const badHead = png(); badHead.set([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0x3c, 0x73], 0);       // "<html><s" where the PNG signature belongs, with a proper PNG ending
  refused(url('png', badHead), /not a real PNG/);
  const badTag = png(); badTag.set([0x58, 0x58, 0x58, 0x58], 12);                                    // not the IHDR marker
  refused(url('png', badTag), /not a real PNG/);
  const badHeadJ = jpeg(); badHeadJ.set([0x3c, 0x68, 0x74], 0);
  refused(url('jpeg', badHeadJ), /not a real JPEG/);
  const noEnd = png(); refused(url('png', noEnd.slice(0, noEnd.length - 4)), /not a real PNG/);   // cut short
  const noEndJ = jpeg(); refused(url('jpeg', noEndJ.slice(0, noEndJ.length - 1)), /not a real JPEG/);
  refused('data:image/png;base64,@@@@', /could not be read|PNG or JPEG/);
  refused(`data:image/png;base64,${b64(png()).slice(0, -1)}`, /could not be read/);
  refused(`data:image/png;base64,${b64(png())}\n<script>`, /PNG or JPEG/);
  refused(url('png', new Uint8Array(10)), /too small/);
});

test('size limits: too many bytes, too many pixels, zero pixels', () => {
  refused(url('png', png(40, 20, MAX_LOGO_BYTES)), /too big/);
  assert.ok(checkLogo(url('png', png(40, 20, MAX_LOGO_BYTES - 200))));          // just under is fine
  refused(url('png', png(2001, 100)), /at most 2000 pixels/);
  refused(url('png', png(100, 2001)), /at most 2000 pixels/);
  refused(url('jpeg', jpeg(5000, 100)), /at most 2000 pixels/);
  refused(url('png', png(0, 50)), /at most 2000 pixels/);
  assert.ok(checkLogo(url('png', png(2000, 2000))));
});

test('the picture never travels with ordinary settings, a backup keeps it, and removing it clears everything', () => {
  const db = openDb(':memory:');
  assert.equal(getSettings(db).logo_v, '');
  saveLogo(db, url('png', png(80, 80, 500)));
  const s = getSettings(db);
  assert.match(s.logo_v, /^[0-9a-f]{10}$/);
  assert.equal('logo_data' in s, false, 'the big picture is not in /api/settings or on any invoice');
  assert.equal(JSON.stringify(s).includes('iVBOR'), false);
  const dump = dumpAll(db);
  assert.ok(JSON.stringify(dump.settings ?? dump).includes('logo_data'), 'a full backup does keep the logo');
  removeLogo(db);
  assert.equal(getLogo(db), null);
  assert.equal(getSettings(db).logo_v, '');
  assert.equal(db.prepare("select count(*) as n from settings where key in ('logo_data','logo_type')").get().n, 0);
});

test('a new picture changes the version, the same picture keeps it, and a damaged stored picture is never served', () => {
  const db = openDb(':memory:');
  const a = saveLogo(db, url('png', png(40, 20, 10))).logo_v, again = saveLogo(db, url('png', png(40, 20, 10))).logo_v, b = saveLogo(db, url('png', png(40, 20, 99))).logo_v;
  assert.equal(a, again); assert.notEqual(a, b);
  db.prepare("update settings set value = 'text/html' where key = 'logo_type'").run();
  assert.equal(getLogo(db), null, 'a stored type other than PNG or JPEG is never served');
});
