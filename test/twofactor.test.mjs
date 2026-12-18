import test from 'node:test';
import assert from 'node:assert/strict';
import * as tf from '../twofactor.mjs';

const KEY = new TextEncoder().encode('12345678901234567890'); // the key RFC 6238 uses for its test values

test('codes match the official RFC 6238 test values, in 8 digits and in the 6 digits apps show', async () => {
  const vectors = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [seconds, eight] of vectors) {
    assert.equal(await tf.totpAt(KEY, seconds * 1000, 8), eight, `8 digits at ${seconds}s`);
    assert.equal(await tf.totpAt(KEY, seconds * 1000, 6), eight.slice(2), `6 digits at ${seconds}s`);
  }
});

test('codes match the official RFC 4226 counter values, and the standard key spells the standard way in base32', async () => {
  const want = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  for (let i = 0; i < want.length; i++) assert.equal(await tf.hotp(KEY, i), want[i], `counter ${i}`);
  assert.equal(tf.b32encode(KEY), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
});

test('base32 round-trips any secret, tolerates how people type it, and refuses nonsense', () => {
  for (let n = 1; n <= 40; n++) {
    const bytes = crypto.getRandomValues(new Uint8Array(n));
    assert.deepEqual([...tf.b32decode(tf.b32encode(bytes))], [...bytes], `${n} bytes`);
  }
  const k = tf.b32encode(KEY);
  assert.deepEqual([...tf.b32decode(k.toLowerCase().replace(/(.{4})/g, '$1 '))], [...KEY]);   // lower case with spaces, as an app might show it
  assert.deepEqual([...tf.b32decode(k + '====')], [...KEY]);
  assert.throws(() => tf.b32decode('NOT*VALID1'), /valid secret/);
});

test('a code is accepted for this 30 seconds and one step either side, never two, and never twice', async () => {
  const t = 1_700_000_000_000, now = tf.stepOf(t);
  const at = (d) => tf.hotp(KEY, now + d);
  assert.equal(await tf.verifyTotp(KEY, await at(0), t), now);
  assert.equal(await tf.verifyTotp(KEY, await at(-1), t), now - 1);          // a phone a few seconds slow
  assert.equal(await tf.verifyTotp(KEY, await at(1), t), now + 1);           // or a few seconds fast
  assert.equal(await tf.verifyTotp(KEY, await at(-2), t), null);
  assert.equal(await tf.verifyTotp(KEY, await at(2), t), null);
  // replay: once a step has been used, that code and every older one are refused; a newer one still works
  assert.equal(await tf.verifyTotp(KEY, await at(0), t, now), null);
  assert.equal(await tf.verifyTotp(KEY, await at(-1), t, now), null);
  assert.equal(await tf.verifyTotp(KEY, await at(1), t, now), now + 1);
  // spaces are fine (apps show "123 456"); anything that is not six digits is refused without error
  const code = await at(0);
  assert.equal(await tf.verifyTotp(KEY, `${code.slice(0, 3)} ${code.slice(3)}`, t), now);
  for (const bad of ['', '12345', '1234567', 'abcdef', '12345a', null, undefined, '１２３４５６']) assert.equal(await tf.verifyTotp(KEY, bad, t), null, String(bad));
  // a wrong secret never matches
  assert.equal(await tf.verifyTotp(tf.newSecret(), await at(0), t), null);
});

test('the secret and the QR link are in the form authenticator apps expect', () => {
  const secret = tf.newSecret();
  assert.equal(secret.length, 20);                                            // 160 bits
  const b32 = tf.b32encode(secret);
  assert.match(b32, /^[A-Z2-7]{32}$/);
  const uri = tf.otpauthUri({ secretB32: b32, account: 'anita', issuer: 'Tara By Triveni' });
  assert.equal(uri, `otpauth://totp/Tara%20By%20Triveni:anita?secret=${b32}&issuer=Tara%20By%20Triveni&algorithm=SHA1&digits=6&period=30`);
  assert.notEqual(tf.b32encode(tf.newSecret()), b32); // each one is new
  const u = new URL(uri);
  assert.equal(u.protocol, 'otpauth:'); assert.equal(u.searchParams.get('secret'), b32);
});

test('recovery codes: ten different ones, in a form that is hard to misread, accepted however they are typed', () => {
  const codes = tf.newRecoveryCodes();
  assert.equal(codes.length, 10); assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);   // no I, O, 0 or 1
  const c = codes[0], plain = c.replace('-', '');
  for (const typed of [c, c.toLowerCase(), plain, ` ${c.toLowerCase()} `, `${plain.slice(0, 5)} ${plain.slice(5)}`]) assert.equal(tf.normalizeRecovery(typed), plain, typed);
  for (const bad of ['', '12345', 'ABCDE-FGHJ', 'ABCDE-FGHJKL', 'ABCDE-FGHI0', null, '123456']) assert.equal(tf.normalizeRecovery(bad), null, String(bad));
});

test('secrets are encrypted before they are stored: unreadable without the key, and any change is noticed', async () => {
  const key = 'a-long-server-secret-0123456789abcdef', secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  const sealed = await tf.seal(key, secret);
  assert.match(sealed, /^v1\.[\w-]+\.[\w-]+$/);
  assert.ok(!sealed.includes(secret) && !sealed.includes('JBSWY3'));
  assert.equal(await tf.unseal(key, sealed), secret);
  assert.notEqual(await tf.seal(key, secret), sealed);                                       // a fresh random start each time
  await assert.rejects(tf.unseal('another-server-secret-0123456789abcdef', sealed));          // the wrong key
  const [v, iv, ct] = sealed.split('.');
  await assert.rejects(tf.unseal(key, `${v}.${iv}.${ct.slice(0, -2)}AA`));                    // tampered
  await assert.rejects(tf.unseal(key, 'nonsense'));
});
