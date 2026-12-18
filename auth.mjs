import { createHash } from 'node:crypto';
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';
import * as tf from './twofactor.mjs';

// Two roles. An admin (the owner, or one trusted manager) can do everything. A biller can bill, look things up,
// take customer payments, handle orders and returns inside the return window, and nothing that touches
// prices, stock counts, supplier money, reports, settings or other people's accounts.
export const ROLES = ['admin', 'biller'];

export class Denied extends Error {
  constructor(message, status = 403, code = 'denied') { super(message); this.status = status; this.code = code; }
}

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_MS = 30 * DAY;        // sliding: every day of use extends it
export const LOCK_AFTER = 5;               // wrong passwords in a row
export const LOCK_MS = 5 * 60 * 1000;     // the first lock; each lock in a row after it lasts twice as long...
export const LOCK_MAX_MS = 6 * 60 * 60 * 1000; // ...up to this
// Password hashing cost. It is stored inside each hash, so it can be raised later: a password is re-hashed at the
// strength currently set the next time that person signs in. (On Cloudflare's free plan a request may use 10 ms of CPU;
// a paid plan allows far more, and then this can be raised to the 600,000 that OWASP recommends.)
let ITERATIONS = 100_000;
// AUTH_SECRET encrypts each person's authenticator secret before it is stored. Without it, two-factor sign-in is not offered.
let AUTH_SECRET = '';
export function configureAuth({ iterations, authSecret } = {}) {
  if (iterations !== undefined && iterations !== '') {
    const n = Number(iterations);
    if (!Number.isInteger(n) || n < 10_000 || n > 2_000_000) throw new Error('PBKDF2_ITERATIONS must be a whole number from 10000 to 2000000');
    ITERATIONS = n;
  }
  if (authSecret !== undefined) {
    const k = String(authSecret ?? '');
    if (k && k.length < 24) throw new Error('AUTH_SECRET must be at least 24 characters');
    AUTH_SECRET = k;
  }
  return ITERATIONS;
}
export const twoFactorAvailable = () => AUTH_SECRET.length >= 24;
export const safeEqual = (a, b) => tf.sameBytes(enc.encode(String(a ?? '')), enc.encode(String(b ?? '')));
export const hashStrength = (stored) => Number(String(stored).split('$')[1]) || 0;

// ---- crypto (passwords use WebCrypto, which Node and Cloudflare Workers both have)
const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
const sameBytes = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < Math.min(a.length, b.length); i++) d |= a[i] ^ b[i]; return d === 0; };

export async function hashPassword(password) {
  const salt = random(16);
  return `pbkdf2-sha256$${ITERATIONS}$${b64(salt)}$${b64(await derive(password, salt, ITERATIONS))}`;
}
export async function verifyPassword(password, stored) {
  const [scheme, iter, salt, hash] = String(stored).split('$');
  if (scheme !== 'pbkdf2-sha256' || !hash) return false;
  return sameBytes(await derive(password, unb64(salt), Number(iter)), unb64(hash));
}
let decoy; // checked when the username does not exist, so a wrong username takes as long as a wrong password
const decoyHash = () => (decoy ??= hashPassword('not-a-real-account'));

// ---- rules
const COMMON = new Set(['password', '12345678', '123456789', '1234567890', '11111111', '00000000', 'qwertyui', 'password1', 'iloveyou', 'abcd1234', 'admin123', 'welcome1']);
export function checkPassword(password, username = '') {
  const p = String(password ?? '');
  if (p.length < 8) throw new Bad('Password must be at least 8 characters');
  if (p.length > 128) throw new Bad('Password is too long (128 characters at most)');
  if (COMMON.has(p.toLowerCase()) || p.toLowerCase() === String(username).toLowerCase()) throw new Bad('That password is too easy to guess. Choose another.');
  return p;
}
export function cleanUsername(u) {
  const v = String(u ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(v)) throw new Bad('Username must be 3 to 30 letters, numbers, dots, dashes or underscores');
  return v;
}
const cleanName = (n) => {
  const v = String(n ?? '').trim();
  if (!v || v.length > 60) throw new Bad('Name is required (60 characters at most)');
  return v;
};
const cleanRole = (r) => { if (!ROLES.includes(r)) throw new Bad('Role must be admin or biller'); return r; };

const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, twofa: !!u.totp_enabled, must_change_password: !!u.pw_must_change });
const nowMs = (now) => (now instanceof Date ? now.getTime() : Number(now ?? Date.now()));

// ---- activity log
export function audit(db, actor, action, detail = '', now = Date.now()) {
  db.prepare('insert into audit_log (at, user_id, user_name, action, detail) values (?,?,?,?,?)')
    .run(nowMs(now), actor?.id ?? null, actor?.name ?? actor?.username ?? '', action, String(detail).slice(0, 500));
}
export function listAudit(db, { limit = 100, before } = {}) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const rows = before
    ? db.prepare('select * from audit_log where id < ? order by id desc limit ?').all(Number(before), n)
    : db.prepare('select * from audit_log order by id desc limit ?').all(n);
  return rows;
}

// ---- first-time setup: the very first account is the admin, and this works only while there are no accounts
export const needsSetup = (db) => db.prepare('select count(*) as n from users').get().n === 0;

export async function setupAdmin(db, body, now = Date.now()) {
  const username = cleanUsername(body.username), name = cleanName(body.name), password = checkPassword(body.password, username);
  const pw_hash = await hashPassword(password);
  return tx(db, () => {
    if (!needsSetup(db)) throw new Denied('Setup is already done. Sign in instead.', 403, 'setup_done');
    const id = Number(db.prepare("insert into users (username, name, role, pw_hash, created_at) values (?,?, 'admin', ?, ?)").run(username, name, pw_hash, nowMs(now)).lastInsertRowid);
    audit(db, { id, name }, 'setup', `First admin ${username} created`, now);
    return { id, username, name, role: 'admin' };
  });
}

// ---- sign in and out
const lockFor = (strikes) => Math.min(LOCK_MS * 2 ** (strikes - 1), LOCK_MAX_MS);
const lockText = (ms) => { const m = Math.ceil(ms / 60000); return m >= 120 ? `${Math.ceil(m / 60)} hours` : `${m} minute${m === 1 ? '' : 's'}`; };

// One more wrong password or wrong code. Five in a row lock the account, and each lock in a row lasts twice as long as the one
// before (5 minutes, 10, 20 ... up to 6 hours): a thief who has a password still cannot guess six-digit codes quickly.
function recordFailure(db, u, t, why) {
  const failed = u.failed + 1;
  if (failed >= LOCK_AFTER) {
    const strikes = u.strikes + 1, ms = lockFor(strikes);
    db.prepare('update users set failed = 0, strikes = ?, locked_until = ? where id = ?').run(strikes, t + ms, u.id);
    audit(db, u, 'login_locked', `Locked for ${lockText(ms)} after ${LOCK_AFTER} wrong tries (${why})`, t);
  } else {
    db.prepare('update users set failed = ? where id = ?').run(failed, u.id);
    audit(db, u, 'login_failed', why, t);
  }
}
const recoveryHash = (userId, code) => sha256Sync(`recovery:${userId}:${code}`);
const recoveryLeft = (db, userId) => db.prepare('select count(*) as n from recovery_codes where user_id = ? and used_at is null').get(userId).n;

// A six-digit authenticator code, or one of the one-time recovery codes. Returns 'totp', 'recovery' or false.
async function checkSecondFactor(db, u, supplied, t) {
  const digits = String(supplied).replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) {
    let secret;
    try { secret = tf.b32decode(await tf.unseal(AUTH_SECRET, u.totp_secret)); }
    catch { audit(db, u, 'two_factor_error', 'The stored authenticator secret could not be read (is AUTH_SECRET the same as before?)', t); return false; }
    const step = await tf.verifyTotp(secret, digits, t, u.totp_last_step);
    if (step === null) return false;
    db.prepare('update users set totp_last_step = ? where id = ?').run(step, u.id);
    return 'totp';
  }
  const rc = tf.normalizeRecovery(supplied);
  if (!rc) return false;
  const row = db.prepare('select id from recovery_codes where user_id = ? and code_hash = ? and used_at is null').get(u.id, recoveryHash(u.id, rc));
  if (!row) return false;
  db.prepare('update recovery_codes set used_at = ? where id = ?').run(t, row.id);
  audit(db, u, 'recovery_code_used', `${recoveryLeft(db, u.id)} recovery codes left`, t);
  return 'recovery';
}

export async function login(db, { username, password, code }, now = Date.now()) {
  const t = nowMs(now);
  const u = db.prepare('select * from users where username = ?').get(String(username ?? '').trim().toLowerCase());
  const wrong = new Denied('Wrong username or password', 401, 'bad_login');
  if (!u || !u.active) {
    await verifyPassword(String(password ?? ''), await decoyHash());
    audit(db, null, 'login_failed', `Unknown or inactive username "${String(username ?? '').slice(0, 40)}"`, t);
    throw wrong;
  }
  if (u.locked_until > t) throw new Denied(`Too many wrong attempts. Try again in ${lockText(u.locked_until - t)}.`, 429, 'locked');
  if (!(await verifyPassword(String(password ?? ''), u.pw_hash))) { recordFailure(db, u, t, 'Wrong password'); throw wrong; }

  // the password was right; if two-factor is on, the second proof is needed too
  let used = 'password';
  if (u.totp_enabled) {
    const supplied = String(code ?? '').trim();
    if (!supplied) throw new Denied('Enter the 6-digit code from your authenticator app', 401, 'code_required');
    used = await checkSecondFactor(db, u, supplied, t);
    if (!used) { recordFailure(db, u, t, 'Wrong code'); throw new Denied('That code is not right', 401, 'bad_code'); }
  }

  const token = b64(random(32));
  if (hashStrength(u.pw_hash) < ITERATIONS) { // the setting was raised since this password was saved: upgrade it now, while we have the password
    db.prepare('update users set pw_hash = ? where id = ?').run(await hashPassword(String(password)), u.id);
  }
  tx(db, () => {
    db.prepare('update users set failed = 0, strikes = 0, locked_until = 0, last_login_at = ? where id = ?').run(t, u.id);
    db.prepare('insert into sessions (token_hash, user_id, created_at, last_seen, expires_at) values (?,?,?,?,?)').run(sha256Sync(token), u.id, t, t, t + SESSION_MS);
    db.prepare('delete from sessions where expires_at < ?').run(t); // tidy up old ones
    audit(db, u, 'login', used === 'recovery' ? 'with a recovery code' : '', t);
  });
  return { token, user: publicUser(u), used, recovery_left: used === 'recovery' ? recoveryLeft(db, u.id) : undefined };
}

// Sessions are looked up by the hash of their token.
function sha256Sync(text) { return createHash('sha256').update(text).digest('base64url'); }

export function authenticate(db, token, now = Date.now()) {
  if (!token) return null;
  const t = nowMs(now);
  const h = sha256Sync(token);
  const row = db.prepare(`select s.last_seen, u.id, u.username, u.name, u.role, u.totp_enabled, u.pw_must_change from sessions s join users u on u.id = s.user_id
    where s.token_hash = ? and s.expires_at > ? and u.active = 1`).get(h, t);
  if (!row) return null;
  if (t - row.last_seen > 60 * 60 * 1000) db.prepare('update sessions set last_seen = ?, expires_at = ? where token_hash = ?').run(t, t + SESSION_MS, h);
  return publicUser(row);
}
export function logout(db, token, user, now = Date.now()) {
  if (!token) return;
  db.prepare('delete from sessions where token_hash = ?').run(sha256Sync(token));
  if (user) audit(db, user, 'logout', '', now);
}

// ---- managing people (admin)
export function listUsers(db) {
  return db.prepare('select id, username, name, role, active, last_login_at, created_at, totp_enabled from users order by active desc, lower(name)').all();
}
const adminCount = (db) => db.prepare("select count(*) as n from users where role = 'admin' and active = 1").get().n;

export async function createUser(db, body, actor, now = Date.now()) {
  const username = cleanUsername(body.username), name = cleanName(body.name), role = cleanRole(body.role ?? 'biller');
  const pw_hash = await hashPassword(checkPassword(body.password, username));
  const clash = db.prepare('select 1 from users where username = ?').get(username);
  if (clash) throw new Bad('That username is taken');
  const id = Number(db.prepare('insert into users (username, name, role, pw_hash, created_at) values (?,?,?,?,?)').run(username, name, role, pw_hash, nowMs(now)).lastInsertRowid);
  audit(db, actor, 'user_created', `${username} (${role})`, now);
  return { id, username, name, role, active: 1 };
}

export function updateUser(db, id, body, actor, now = Date.now()) {
  const u = db.prepare('select * from users where id = ?').get(id);
  if (!u) throw new Bad('No such user');
  if (u.id === actor.id && (body.role !== undefined || body.active !== undefined)) throw new Bad('You cannot change your own role or switch yourself off');
  return tx(db, () => {
    const name = body.name === undefined ? u.name : cleanName(body.name);
    const role = body.role === undefined ? u.role : cleanRole(body.role);
    const active = body.active === undefined ? u.active : body.active ? 1 : 0;
    db.prepare('update users set name = ?, role = ?, active = ? where id = ?').run(name, role, active, id);
    if (!adminCount(db)) throw new Bad('There must always be at least one active admin');
    if (!active) db.prepare('delete from sessions where user_id = ?').run(id);
    const changes = [role !== u.role && `role ${u.role} to ${role}`, active !== u.active && (active ? 'switched on' : 'switched off'), name !== u.name && 'renamed'].filter(Boolean).join(', ');
    if (changes) audit(db, actor, 'user_changed', `${u.username}: ${changes}`, now);
    return { id, username: u.username, name, role, active };
  });
}

export async function resetPassword(db, id, newPassword, actor, now = Date.now()) {
  const u = db.prepare('select * from users where id = ?').get(id);
  if (!u) throw new Bad('No such user');
  const pw_hash = await hashPassword(checkPassword(newPassword, u.username));
  tx(db, () => {
    db.prepare('update users set pw_hash = ?, failed = 0, strikes = 0, locked_until = 0 where id = ?').run(pw_hash, id);
    db.prepare('delete from sessions where user_id = ?').run(id); // everyone signed in as them is signed out
    audit(db, actor, 'password_reset', u.username, now);
  });
  return { ok: true };
}

export async function changeOwnPassword(db, user, { current, next }, keepToken, now = Date.now()) {
  const u = db.prepare('select * from users where id = ?').get(user.id);
  if (!(await verifyPassword(String(current ?? ''), u.pw_hash))) throw new Bad('Your current password is not right');
  const pw_hash = await hashPassword(checkPassword(next, u.username));
  tx(db, () => {
    db.prepare('update users set pw_hash = ?, pw_must_change = 0 where id = ?').run(pw_hash, u.id);
    db.prepare('delete from sessions where user_id = ? and token_hash <> ?').run(u.id, sha256Sync(keepToken ?? '')); // other phones are signed out
    audit(db, user, 'password_changed', '', now);
  });
  return { ok: true };
}

// ---- two-factor sign-in: who must use it, and switching it on and off
export const policyOf = (db) => db.prepare("select value from settings where key = 'require_2fa'").get()?.value ?? 'admins';
// True when this person must have two-factor on. Never true if the server cannot offer it (no AUTH_SECRET), so nobody is locked out by a missing setting.
export const requiresTwoFactor = (db, user) => twoFactorAvailable() && (policyOf(db) === 'everyone' || (policyOf(db) === 'admins' && user.role === 'admin'));

export function twoFactorStatus(db, user) {
  const row = db.prepare('select totp_enabled from users where id = ?').get(user.id);
  return { available: twoFactorAvailable(), enabled: !!row?.totp_enabled, required: requiresTwoFactor(db, user), policy: policyOf(db), recovery_left: row?.totp_enabled ? recoveryLeft(db, user.id) : 0 };
}

// Re-asks for the password before anything that changes a person's security. A wrong password counts towards the lock like at sign-in.
async function confirmPassword(db, u, password, t) {
  if (u.locked_until > t) throw new Denied(`Too many wrong attempts. Try again in ${lockText(u.locked_until - t)}.`, 429, 'locked');
  if (!(await verifyPassword(String(password ?? ''), u.pw_hash))) { recordFailure(db, u, t, 'Wrong password (security check)'); throw new Bad('Your password is not right'); }
}
const needAvailable = () => { if (!twoFactorAvailable()) throw new Bad('Two-factor sign-in is not switched on for this server (it has no AUTH_SECRET)'); };

// Step 1: make a secret and hand it over as a key and a QR link. Nothing is switched on until a code from the app is confirmed.
export async function startTwoFactor(db, user, { password }, issuer, now = Date.now()) {
  needAvailable();
  const t = nowMs(now), u = db.prepare('select * from users where id = ?').get(user.id);
  await confirmPassword(db, u, password, t);
  if (u.totp_enabled) throw new Bad('Two-factor sign-in is already on');
  const secretB32 = tf.b32encode(tf.newSecret());
  db.prepare('update users set totp_pending = ? where id = ?').run(await tf.seal(AUTH_SECRET, secretB32), u.id);
  return { secret: secretB32, uri: tf.otpauthUri({ secretB32, account: u.username, issuer: issuer || 'Tillo' }) };
}

// Step 2: the person types the first code their app shows. Only then is it on, and the recovery codes are made (shown this once).
export async function enableTwoFactor(db, user, { code }, now = Date.now()) {
  needAvailable();
  const t = nowMs(now), u = db.prepare('select * from users where id = ?').get(user.id);
  if (u.locked_until > t) throw new Denied(`Too many wrong attempts. Try again in ${lockText(u.locked_until - t)}.`, 429, 'locked');
  if (!u.totp_pending) throw new Bad('Start the set-up first');
  const secret = tf.b32decode(await tf.unseal(AUTH_SECRET, u.totp_pending));
  const step = await tf.verifyTotp(secret, code, t, 0);
  if (step === null) { recordFailure(db, u, t, 'Wrong code while setting up two-factor'); throw new Bad('That code is not right. Check the time on your phone and try the next code.'); }
  const codes = tf.newRecoveryCodes(10);
  tx(db, () => {
    db.prepare('update users set totp_secret = totp_pending, totp_pending = null, totp_enabled = 1, totp_last_step = ? where id = ?').run(step, u.id);
    db.prepare('delete from recovery_codes where user_id = ?').run(u.id);
    for (const c of codes) db.prepare('insert into recovery_codes (user_id, code_hash) values (?,?)').run(u.id, recoveryHash(u.id, tf.normalizeRecovery(c)));
    audit(db, user, 'two_factor_on', '', t);
  });
  return { recovery_codes: codes };
}

// Needs the password and a current code from the app (a recovery code does not count here).
async function confirmStrong(db, u, { password, code }, t) {
  await confirmPassword(db, u, password, t);
  const digits = String(code ?? '').replace(/\s/g, '');
  const secret = tf.b32decode(await tf.unseal(AUTH_SECRET, u.totp_secret));
  const step = /^\d{6}$/.test(digits) ? await tf.verifyTotp(secret, digits, t, u.totp_last_step) : null;
  if (step === null) { recordFailure(db, u, t, 'Wrong code (security check)'); throw new Bad('That code is not right'); }
  db.prepare('update users set totp_last_step = ? where id = ?').run(step, u.id);
}

export async function newRecoveryCodesFor(db, user, body, now = Date.now()) {
  needAvailable();
  const t = nowMs(now), u = db.prepare('select * from users where id = ?').get(user.id);
  if (!u.totp_enabled) throw new Bad('Two-factor sign-in is not on');
  await confirmStrong(db, u, body, t);
  const codes = tf.newRecoveryCodes(10);
  tx(db, () => {
    db.prepare('delete from recovery_codes where user_id = ?').run(u.id);
    for (const c of codes) db.prepare('insert into recovery_codes (user_id, code_hash) values (?,?)').run(u.id, recoveryHash(u.id, tf.normalizeRecovery(c)));
    audit(db, user, 'recovery_codes_renewed', 'the old codes no longer work', t);
  });
  return { recovery_codes: codes };
}

export async function disableTwoFactor(db, user, body, now = Date.now()) {
  needAvailable();
  const t = nowMs(now), u = db.prepare('select * from users where id = ?').get(user.id);
  if (!u.totp_enabled) throw new Bad('Two-factor sign-in is not on');
  if (requiresTwoFactor(db, user)) throw new Bad('Your shop requires two-factor sign-in for your role, so it cannot be switched off');
  await confirmStrong(db, u, body, t);
  tx(db, () => {
    db.prepare('update users set totp_secret = null, totp_pending = null, totp_enabled = 0, totp_last_step = 0 where id = ?').run(u.id);
    db.prepare('delete from recovery_codes where user_id = ?').run(u.id);
    audit(db, user, 'two_factor_off', '', t);
  });
  return { ok: true };
}

// An admin clears someone else's two-factor (a lost phone): they are signed out everywhere and set it up again at their next sign-in.
export function resetTwoFactor(db, id, actor, now = Date.now()) {
  const u = db.prepare('select * from users where id = ?').get(id);
  if (!u) throw new Bad('No such user');
  if (u.id === actor.id) throw new Bad('You cannot reset your own two-factor here. Use the Security card under More.');
  tx(db, () => {
    db.prepare('update users set totp_secret = null, totp_pending = null, totp_enabled = 0, totp_last_step = 0 where id = ?').run(id);
    db.prepare('delete from recovery_codes where user_id = ?').run(id);
    db.prepare('delete from sessions where user_id = ?').run(id);
    audit(db, actor, 'two_factor_reset', u.username, now);
  });
  return { ok: true };
}

// The way back in when the only admin has lost both their password and their phone. It exists only when the person running the
// server has set a RECOVERY_KEY, and the caller (app.mjs) checks that key. It clears that account's password, two-factor and sessions,
// and makes them choose a new password at once. Every use is written to the activity log.
export async function recoverAccount(db, { username, newPassword }, now = Date.now()) {
  const u = db.prepare('select * from users where username = ?').get(String(username ?? '').trim().toLowerCase());
  if (!u) throw new Bad('No such user');
  const pw_hash = await hashPassword(checkPassword(newPassword, u.username));
  tx(db, () => {
    db.prepare('update users set pw_hash = ?, failed = 0, strikes = 0, locked_until = 0, totp_secret = null, totp_pending = null, totp_enabled = 0, totp_last_step = 0, pw_must_change = 1 where id = ?').run(pw_hash, u.id);
    db.prepare('delete from sessions where user_id = ?').run(u.id);
    db.prepare('delete from recovery_codes where user_id = ?').run(u.id);
    audit(db, null, 'recovery_used', `Operator recovery for ${u.username}`, now);
  });
  return { ok: true, username: u.username };
}
