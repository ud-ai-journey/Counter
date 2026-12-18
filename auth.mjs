import { createHash } from 'node:crypto';
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';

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
export const LOCK_MS = 5 * 60 * 1000;
// Password hashing cost. It is stored inside each hash, so it can be raised later: a password is re-hashed at the
// strength currently set the next time that person signs in. (On Cloudflare's free plan a request may use 10 ms of CPU;
// a paid plan allows far more, and then this can be raised to the 600,000 that OWASP recommends.)
let ITERATIONS = 100_000;
export function configureAuth({ iterations } = {}) {
  if (iterations !== undefined && iterations !== '') {
    const n = Number(iterations);
    if (!Number.isInteger(n) || n < 10_000 || n > 2_000_000) throw new Error('PBKDF2_ITERATIONS must be a whole number from 10000 to 2000000');
    ITERATIONS = n;
  }
  return ITERATIONS;
}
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

const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role });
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
export async function login(db, { username, password }, now = Date.now()) {
  const t = nowMs(now);
  const u = db.prepare('select * from users where username = ?').get(String(username ?? '').trim().toLowerCase());
  const wrong = new Denied('Wrong username or password', 401, 'bad_login');
  if (!u || !u.active) {
    await verifyPassword(String(password ?? ''), await decoyHash());
    audit(db, null, 'login_failed', `Unknown or inactive username "${String(username ?? '').slice(0, 40)}"`, t);
    throw wrong;
  }
  if (u.locked_until > t) {
    const mins = Math.ceil((u.locked_until - t) / 60000);
    throw new Denied(`Too many wrong attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, 429, 'locked');
  }
  if (!(await verifyPassword(String(password ?? ''), u.pw_hash))) {
    const failed = u.failed + 1;
    if (failed >= LOCK_AFTER) {
      db.prepare('update users set failed = 0, locked_until = ? where id = ?').run(t + LOCK_MS, u.id);
      audit(db, u, 'login_locked', `Locked for ${LOCK_MS / 60000} minutes after ${LOCK_AFTER} wrong passwords`, t);
    } else {
      db.prepare('update users set failed = ? where id = ?').run(failed, u.id);
      audit(db, u, 'login_failed', 'Wrong password', t);
    }
    throw wrong;
  }
  const token = b64(random(32));
  if (hashStrength(u.pw_hash) < ITERATIONS) { // the setting was raised since this password was saved: upgrade it now, while we have the password
    db.prepare('update users set pw_hash = ? where id = ?').run(await hashPassword(String(password)), u.id);
  }
  tx(db, () => {
    db.prepare('update users set failed = 0, locked_until = 0, last_login_at = ? where id = ?').run(t, u.id);
    db.prepare('insert into sessions (token_hash, user_id, created_at, last_seen, expires_at) values (?,?,?,?,?)').run(sha256Sync(token), u.id, t, t, t + SESSION_MS);
    db.prepare('delete from sessions where expires_at < ?').run(t); // tidy up old ones
    audit(db, u, 'login', '', t);
  });
  return { token, user: publicUser(u) };
}

// Sessions are looked up by the hash of their token.
function sha256Sync(text) { return createHash('sha256').update(text).digest('base64url'); }

export function authenticate(db, token, now = Date.now()) {
  if (!token) return null;
  const t = nowMs(now);
  const h = sha256Sync(token);
  const row = db.prepare(`select s.last_seen, u.id, u.username, u.name, u.role from sessions s join users u on u.id = s.user_id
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
  return db.prepare('select id, username, name, role, active, last_login_at, created_at from users order by active desc, lower(name)').all();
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
    db.prepare('update users set pw_hash = ?, failed = 0, locked_until = 0 where id = ?').run(pw_hash, id);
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
    db.prepare('update users set pw_hash = ? where id = ?').run(pw_hash, u.id);
    db.prepare('delete from sessions where user_id = ? and token_hash <> ?').run(u.id, sha256Sync(keepToken ?? '')); // other phones are signed out
    audit(db, user, 'password_changed', '', now);
  });
  return { ok: true };
}
