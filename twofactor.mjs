// The building blocks of two-factor sign-in. Nothing here touches the database.
//   - authenticator-app codes (TOTP, RFC 6238): the six digits that change every 30 seconds
//   - one-time recovery codes, for a lost phone
//   - encryption of each person's secret before it is stored
// Uses only WebCrypto, so it runs the same in Node and on Cloudflare.

const enc = new TextEncoder();
const dec = new TextDecoder();
export const STEP_MS = 30_000;
export const DIGITS = 6;

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
export const sameBytes = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < Math.min(a.length, b.length); i++) d |= a[i] ^ b[i]; return d === 0; };

// ---- base32 (what authenticator apps use for the secret key)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function b32encode(bytes) {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function b32decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0; const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Not a valid secret key');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Uint8Array.from(out);
}

// ---- TOTP
async function hmacSha1(keyBytes, message) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
}
// The code for one 30-second step. `digits` is 6 for the apps; the RFC's own examples use 8.
export async function hotp(secretBytes, counter, digits = DIGITS) {
  const msg = new Uint8Array(8);
  let c = BigInt(counter);
  for (let i = 7; i >= 0; i--) { msg[i] = Number(c & 255n); c >>= 8n; }
  const h = await hmacSha1(secretBytes, msg);
  const o = h[19] & 0xf;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
export const stepOf = (nowMs) => Math.floor(nowMs / STEP_MS);
export const totpAt = (secretBytes, nowMs, digits = DIGITS) => hotp(secretBytes, stepOf(nowMs), digits);

// Accepts the code for this 30 seconds or the one either side (phones drift by a few seconds). A code that has been used,
// or any older one, is refused: `lastStep` is the newest step already accepted. Returns the step that matched, or null.
export async function verifyTotp(secretBytes, supplied, nowMs, lastStep = 0) {
  const want = enc.encode(String(supplied).replace(/\s/g, ''));
  if (want.length !== DIGITS || !/^\d+$/.test(dec.decode(want))) return null;
  const now = stepOf(nowMs);
  let matched = null;
  for (const step of [now, now - 1, now + 1]) {   // all three are always checked, so timing does not say which one was close
    const ok = sameBytes(enc.encode(await hotp(secretBytes, step)), want);
    if (ok && step > lastStep && (matched === null || step > matched)) matched = step;
  }
  return matched;
}

export const newSecret = () => random(20);        // 160 bits, as RFC 4226 recommends
export function otpauthUri({ secretB32, account, issuer }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_MS / 1000}`;
}

// ---- recovery codes: ten random 10-character codes, shown once, stored only as hashes (by the caller)
const RC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';     // no I, O, 0 or 1: they get misread
export function newRecoveryCodes(n = 10) {
  return Array.from({ length: n }, () => {
    const bytes = random(10);
    const s = Array.from(bytes, (b) => RC[b & 31]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
// What a person types (any case, with or without the dash or spaces) to the plain 10 characters, or null if it cannot be a code.
export function normalizeRecovery(input) {
  const s = String(input ?? '').toUpperCase().replace(/[\s-]/g, '');
  return s.length === 10 && [...s].every((ch) => RC.includes(ch)) ? s : null;
}

// ---- encryption of secrets at rest (AES-256-GCM). `keyText` is the server's secret (AUTH_SECRET).
const keys = new Map();
async function aesKey(keyText) {
  if (!keys.has(keyText)) {
    const raw = await crypto.subtle.digest('SHA-256', enc.encode(`tillo-2fa-v1:${keyText}`));
    keys.set(keyText, await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']));
  }
  return keys.get(keyText);
}
export async function seal(keyText, plaintext) {
  const iv = random(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(keyText), enc.encode(plaintext));
  return `v1.${b64(iv)}.${b64(ct)}`;
}
export async function unseal(keyText, sealed) {
  const [v, iv, ct] = String(sealed).split('.');
  if (v !== 'v1' || !iv || !ct) throw new Error('Unreadable secret');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(keyText), unb64(ct)));
}
