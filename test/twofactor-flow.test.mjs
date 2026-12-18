import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { dumpAll } from '../dbcore.mjs';
import * as auth from '../auth.mjs';
import * as tf from '../twofactor.mjs';

const SECRET = 'test-auth-secret-0123456789abcdef';
auth.configureAuth({ authSecret: SECRET });
const MIN = 60_000, T0 = Date.UTC(2026, 11, 1, 6, 0, 0);
const PW = 'correct horse';

async function shop() {
  const db = openDb(':memory:');
  const owner = await auth.setupAdmin(db, { name: 'Owner', username: 'owner', password: PW }, T0);
  return { db, owner };
}
const addBiller = (db, owner, name = 'priya') => auth.createUser(db, { name, username: name, password: 'blouse-2026', role: 'biller' }, owner, T0);
// Switch two-factor on for someone, the way their phone would: returns the secret and the recovery codes.
async function enrol(db, user, password, t = T0) {
  const s = await auth.startTwoFactor(db, user, { password }, 'Tara By Triveni', t);
  const secret = tf.b32decode(s.secret);
  const r = await auth.enableTwoFactor(db, user, { code: await tf.totpAt(secret, t) }, t);
  return { secret, b32: s.secret, codes: r.recovery_codes, uri: s.uri };
}
const codeAt = (secret, t) => tf.totpAt(secret, t);
const row = (db, id) => db.prepare('select * from users where id = ?').get(id);
const denied = (p, status, code) => assert.rejects(p, (e) => e instanceof auth.Denied && e.status === status && (!code || e.code === code), `expected ${status} ${code ?? ''}`);
const actions = (db) => auth.listAudit(db, { limit: 500 }).map((l) => l.action);

test('switching on: needs the password, then the first code from the app; the secret is stored encrypted and the codes only as hashes', async () => {
  const { db, owner } = await shop();
  await assert.rejects(auth.startTwoFactor(db, owner, { password: 'not it' }, 'Shop', T0), /password is not right/);
  assert.equal(row(db, owner.id).failed, 1);                                   // a wrong password here counts like at sign-in
  assert.equal(row(db, owner.id).totp_pending, null);

  const s = await auth.startTwoFactor(db, owner, { password: PW }, 'Tara By Triveni', T0);
  assert.match(s.secret, /^[A-Z2-7]{32}$/);
  assert.ok(s.uri.startsWith('otpauth://totp/Tara%20By%20Triveni:owner?secret=' + s.secret));
  const pending = row(db, owner.id);
  assert.equal(pending.totp_enabled, 0);
  assert.match(pending.totp_pending, /^v1\./); assert.ok(!pending.totp_pending.includes(s.secret));   // encrypted, never plain

  const secret = tf.b32decode(s.secret);
  await assert.rejects(auth.enableTwoFactor(db, owner, { code: '000000' }, T0), /code is not right/);
  assert.equal(row(db, owner.id).totp_enabled, 0);                              // a wrong first code switches nothing on

  const { recovery_codes } = await auth.enableTwoFactor(db, owner, { code: await codeAt(secret, T0) }, T0);
  assert.equal(recovery_codes.length, 10);
  const on = row(db, owner.id);
  assert.equal(on.totp_enabled, 1); assert.equal(on.totp_pending, null);
  assert.match(on.totp_secret, /^v1\./);
  assert.equal(on.totp_last_step, tf.stepOf(T0));                               // the code just used cannot be used again
  const stored = JSON.stringify(db.prepare('select * from recovery_codes').all());
  for (const c of recovery_codes) assert.ok(!stored.includes(c) && !stored.includes(c.replace('-', '')), 'a recovery code is stored in plain text');
  assert.equal(db.prepare('select count(*) as n from recovery_codes where user_id = ?').get(owner.id).n, 10);

  await assert.rejects(auth.enableTwoFactor(db, owner, { code: await codeAt(secret, T0 + 40_000) }, T0 + 40_000), /Start the set-up first/);
  await assert.rejects(auth.startTwoFactor(db, owner, { password: PW }, 'Shop', T0), /already on/);
  assert.ok(actions(db).includes('two_factor_on'));
});

test('signing in: the password alone is not enough, a missing code costs nothing, a wrong one counts, a used one is dead', async () => {
  const { db, owner } = await shop();
  const { secret } = await enrol(db, owner, PW);
  const t = T0 + 5 * MIN;

  for (let i = 0; i < 12; i++) await denied(auth.login(db, { username: 'owner', password: PW }, t + i), 401, 'code_required'); // asking for the code is not a failure
  assert.equal(row(db, owner.id).failed, 0);
  assert.equal(db.prepare('select count(*) as n from sessions').get().n, 0, 'no session before the code is proven');

  await denied(auth.login(db, { username: 'owner', password: PW, code: '000000' }, t), 401, 'bad_code');
  assert.equal(row(db, owner.id).failed, 1);
  await denied(auth.login(db, { username: 'owner', password: 'wrong wrong', code: await codeAt(secret, t) }, t), 401, 'bad_login'); // a right code does not rescue a wrong password

  const good = await codeAt(secret, t);
  const ok = await auth.login(db, { username: 'owner', password: PW, code: good }, t);
  assert.ok(ok.token); assert.equal(ok.used, 'totp'); assert.equal(ok.user.twofa, true);
  assert.equal(row(db, owner.id).failed, 0);                                    // success wipes the count
  assert.equal(auth.authenticate(db, ok.token, t).twofa, true);

  // the same code again (someone who saw it over a shoulder): refused. The next one works.
  await denied(auth.login(db, { username: 'owner', password: PW, code: good }, t + 2000), 401, 'bad_code');
  assert.ok((await auth.login(db, { username: 'owner', password: PW, code: await codeAt(secret, t + 30_000) }, t + 30_000)).token);
});

test('a phone a few seconds behind still works, but not a code from a minute ago', async () => {
  const { db, owner } = await shop();
  const { secret } = await enrol(db, owner, PW);
  const t = T0 + 10 * MIN;
  assert.ok((await auth.login(db, { username: 'owner', password: PW, code: await codeAt(secret, t - 30_000) }, t)).token);        // one step behind
  await denied(auth.login(db, { username: 'owner', password: PW, code: await codeAt(secret, t - 120_000) }, t + 1), 401, 'bad_code'); // two minutes behind
});

test('recovery codes: any way of typing one works, once, and each use is logged and counted', async () => {
  const { db, owner } = await shop();
  const { codes } = await enrol(db, owner, PW);
  const t = T0 + 5 * MIN;
  const first = await auth.login(db, { username: 'owner', password: PW, code: codes[0].toLowerCase().replace('-', ' ') }, t);
  assert.equal(first.used, 'recovery'); assert.equal(first.recovery_left, 9);
  await denied(auth.login(db, { username: 'owner', password: PW, code: codes[0] }, t + 1), 401, 'bad_code'); // used up
  assert.equal((await auth.login(db, { username: 'owner', password: PW, code: codes[1].replace('-', '') }, t + 2)).recovery_left, 8);
  assert.equal(auth.twoFactorStatus(db, owner).recovery_left, 8);
  const log = auth.listAudit(db).find((l) => l.action === 'recovery_code_used');
  assert.match(log.detail, /\d recovery codes left/);
  assert.ok(!JSON.stringify(auth.listAudit(db, { limit: 500 })).includes(codes[0].replace('-', '')), 'the log never holds a code');
});

test('six-digit codes cannot be guessed quickly: five wrong ones lock the account, even for the right code afterwards', async () => {
  const { db, owner } = await shop();
  const { secret } = await enrol(db, owner, PW);
  const t = T0 + 5 * MIN;
  for (let i = 0; i < 5; i++) await denied(auth.login(db, { username: 'owner', password: PW, code: String(100000 + i) }, t + i), 401, 'bad_code');
  await denied(auth.login(db, { username: 'owner', password: PW, code: await codeAt(secret, t + 10) }, t + 10), 429, 'locked'); // even the right code
  assert.ok(actions(db).includes('login_locked'));
});

test('each lockout in a row lasts twice as long, up to six hours; a good sign-in starts over', async () => {
  const { db, owner } = await shop();
  let t = T0;
  const expected = [5, 10, 20, 40, 80, 160, 320, 360, 360];
  for (const minutes of expected) {
    for (let i = 0; i < 5; i++) await assert.rejects(auth.login(db, { username: 'owner', password: 'not it at all' }, t + i));
    const text = minutes >= 120 ? `${Math.ceil(minutes / 60)} hours` : `${minutes} minute${minutes === 1 ? '' : 's'}`;
    await assert.rejects(auth.login(db, { username: 'owner', password: PW }, t + 10), (e) => e.status === 429 && e.message.includes(text), `lock of ${minutes} minutes: ${text}`);
    assert.equal(row(db, owner.id).locked_until, t + 4 + minutes * MIN);       // the lock starts at the fifth wrong try
    t += minutes * MIN + MIN;                                                   // wait it out (and a minute more)
  }
  assert.ok((await auth.login(db, { username: 'owner', password: PW }, t)).token);
  assert.equal(row(db, owner.id).strikes, 0);
  for (let i = 0; i < 5; i++) await assert.rejects(auth.login(db, { username: 'owner', password: 'not it at all' }, t + 100 + i));
  assert.equal(row(db, owner.id).locked_until, t + 104 + 5 * MIN);              // back to five minutes
});

test('switching it off or renewing recovery codes needs the password and a current code from the app, and your shop may forbid it', async () => {
  const { db, owner } = await shop();
  const priya = await addBiller(db, owner);
  const a = await enrol(db, owner, PW);
  const p = await enrol(db, priya, 'blouse-2026');
  const later = T0 + 61_000;

  // an admin cannot switch it off while the shop requires it for admins; a biller can (policy is "admins")
  await assert.rejects(auth.disableTwoFactor(db, owner, { password: PW, code: await codeAt(a.secret, later) }, later), /requires two-factor/);
  await assert.rejects(auth.disableTwoFactor(db, priya, { password: 'wrong wrong', code: await codeAt(p.secret, later) }, later), /password is not right/);
  await assert.rejects(auth.disableTwoFactor(db, priya, { password: 'blouse-2026', code: p.codes[0] }, later), /code is not right/);   // a recovery code is not enough here
  await assert.rejects(auth.disableTwoFactor(db, priya, { password: 'blouse-2026', code: '123456' }, later), /code is not right/);
  assert.equal(row(db, priya.id).totp_enabled, 1);
  await auth.disableTwoFactor(db, priya, { password: 'blouse-2026', code: await codeAt(p.secret, later + 31_000) }, later + 31_000);
  const off = row(db, priya.id);
  assert.deepEqual([off.totp_enabled, off.totp_secret, off.totp_pending], [0, null, null]);
  assert.equal(db.prepare('select count(*) as n from recovery_codes where user_id = ?').get(priya.id).n, 0);
  assert.ok((await auth.login(db, { username: 'priya', password: 'blouse-2026' }, later + 60_000)).token);   // signs in with the password alone again

  // when the shop requires it of everyone, a biller cannot switch it off either
  db.prepare("update settings set value = 'everyone' where key = 'require_2fa'").run();
  const p2 = await enrol(db, priya, 'blouse-2026', later + 200_000);
  await assert.rejects(auth.disableTwoFactor(db, priya, { password: 'blouse-2026', code: await codeAt(p2.secret, later + 260_000) }, later + 260_000), /requires two-factor/);

  // new recovery codes: the old ones stop working at once
  const renew = await auth.newRecoveryCodesFor(db, owner, { password: PW, code: await codeAt(a.secret, later + 300_000) }, later + 300_000);
  assert.equal(renew.recovery_codes.length, 10);
  await denied(auth.login(db, { username: 'owner', password: PW, code: a.codes[0] }, later + 400_000), 401, 'bad_code');
  assert.equal((await auth.login(db, { username: 'owner', password: PW, code: renew.recovery_codes[0] }, later + 400_001)).used, 'recovery');
});

test('an admin can clear someone else\'s two-factor (lost phone), which signs them out; nobody can do it to themselves this way', async () => {
  const { db, owner } = await shop();
  const priya = await addBiller(db, owner);
  const p = await enrol(db, priya, 'blouse-2026');
  const t = T0 + 5 * MIN;
  const session = await auth.login(db, { username: 'priya', password: 'blouse-2026', code: await codeAt(p.secret, t) }, t);
  assert.ok(auth.authenticate(db, session.token, t));
  assert.throws(() => auth.resetTwoFactor(db, owner.id, owner, t), /cannot reset your own/);
  assert.throws(() => auth.resetTwoFactor(db, 999, owner, t), /No such user/);
  auth.resetTwoFactor(db, priya.id, owner, t);
  assert.equal(auth.authenticate(db, session.token, t), null);                  // signed out everywhere
  assert.equal(row(db, priya.id).totp_enabled, 0);
  assert.equal(db.prepare('select count(*) as n from recovery_codes where user_id = ?').get(priya.id).n, 0);
  assert.ok((await auth.login(db, { username: 'priya', password: 'blouse-2026' }, t + 1)).token);
  assert.ok(auth.listAudit(db).some((l) => l.action === 'two_factor_reset' && l.detail === 'priya' && l.user_name === 'Owner'));
});

test('who must use it: admins by default, everyone if the shop says so, and never when the server cannot offer it', async () => {
  const { db, owner } = await shop();
  const priya = await addBiller(db, owner);
  assert.equal(auth.policyOf(db), 'admins');
  assert.deepEqual([auth.requiresTwoFactor(db, owner), auth.requiresTwoFactor(db, priya)], [true, false]);
  db.prepare("update settings set value = 'everyone' where key = 'require_2fa'").run();
  assert.deepEqual([auth.requiresTwoFactor(db, owner), auth.requiresTwoFactor(db, priya)], [true, true]);
  try {
    auth.configureAuth({ authSecret: '' });
    assert.equal(auth.twoFactorAvailable(), false);
    assert.equal(auth.requiresTwoFactor(db, owner), false);                     // no key on the server: nobody is locked out by a missing setting
    await assert.rejects(auth.startTwoFactor(db, owner, { password: PW }, 'Shop', T0), /not switched on for this server/);
    assert.deepEqual(auth.twoFactorStatus(db, owner), { available: false, enabled: false, required: false, policy: 'everyone', recovery_left: 0 });
  } finally { auth.configureAuth({ authSecret: SECRET }); }
  assert.throws(() => auth.configureAuth({ authSecret: 'too short' }), /at least 24/);
});

test('if the server loses its AUTH_SECRET, authenticator codes cannot be read, but recovery codes still get in, and the log says why', async () => {
  const { db, owner } = await shop();
  const { secret, codes } = await enrol(db, owner, PW);
  const t = T0 + 5 * MIN;
  try {
    auth.configureAuth({ authSecret: 'a-different-secret-entirely-0123456789' });
    await denied(auth.login(db, { username: 'owner', password: PW, code: await codeAt(secret, t) }, t), 401, 'bad_code');
    assert.equal((await auth.login(db, { username: 'owner', password: PW, code: codes[2] }, t + 1)).used, 'recovery');
    assert.ok(auth.listAudit(db).some((l) => l.action === 'two_factor_error' && /AUTH_SECRET/.test(l.detail)));
  } finally { auth.configureAuth({ authSecret: SECRET }); }
  assert.ok((await auth.login(db, { username: 'owner', password: PW, code: await codeAt(secret, t + 60_000) }, t + 60_000)).token); // and back to normal with the right one
});

test('operator recovery: clears the password, two-factor and sessions, makes them choose a new password, and logs it', async () => {
  const { db, owner } = await shop();
  const { secret } = await enrol(db, owner, PW);
  const t = T0 + 5 * MIN;
  const session = await auth.login(db, { username: 'owner', password: PW, code: await codeAt(secret, t) }, t);
  await assert.rejects(auth.recoverAccount(db, { username: 'owner', newPassword: 'short' }, t), /8 characters/);
  await assert.rejects(auth.recoverAccount(db, { username: 'nobody', newPassword: 'a-new-password-1' }, t), /No such user/);
  assert.ok(auth.authenticate(db, session.token, t), 'a refused recovery changes nothing');
  assert.equal(row(db, owner.id).totp_enabled, 1);

  const r = await auth.recoverAccount(db, { username: ' OWNER ', newPassword: 'a-new-password-1' }, t + 1000);
  assert.equal(r.username, 'owner');
  assert.equal(auth.authenticate(db, session.token, t + 1000), null);
  const u = row(db, owner.id);
  assert.deepEqual([u.totp_enabled, u.totp_secret, u.pw_must_change], [0, null, 1]);
  assert.equal(db.prepare('select count(*) as n from recovery_codes where user_id = ?').get(owner.id).n, 0);
  await denied(auth.login(db, { username: 'owner', password: PW }, t + 2000), 401, 'bad_login');
  const back = await auth.login(db, { username: 'owner', password: 'a-new-password-1' }, t + 3000);
  assert.equal(back.user.must_change_password, true);
  await auth.changeOwnPassword(db, back.user, { current: 'a-new-password-1', next: 'my-own-choice-77' }, back.token, t + 4000);
  assert.equal(row(db, owner.id).pw_must_change, 0);
  const log = auth.listAudit(db).find((l) => l.action === 'recovery_used');
  assert.equal(log.user_id, null); assert.match(log.detail, /owner/);
});

test('backups never hold authenticator secrets or recovery codes', async () => {
  const { db, owner } = await shop();
  const { b32, codes } = await enrol(db, owner, PW);
  await auth.startTwoFactor(db, await addBiller(db, owner), { password: 'blouse-2026' }, 'Shop', T0); // a pending one too
  const dump = dumpAll(db);
  const text = JSON.stringify(dump);
  assert.ok(!('recovery_codes' in dump) && !('sessions' in dump));
  for (const field of ['totp_secret', 'totp_pending', 'pw_hash', 'code_hash']) assert.ok(!text.includes(field), field);
  assert.ok(!text.includes(b32) && !text.includes('v1.'));
  for (const c of codes) assert.ok(!text.includes(c.replace('-', '')));
  assert.ok(dump.users.every((u) => 'totp_enabled' in u));                      // whether it is on is fine to export; the secret is not
});

test('databases made before two-factor existed gain the new columns when opened', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../dbcore.mjs');
  const old = new DatabaseSync(':memory:');
  old.exec(`create table users (id integer primary key, username text not null unique collate nocase, name text not null, role text not null, pw_hash text not null,
    active integer not null default 1, failed integer not null default 0, locked_until integer not null default 0, last_login_at integer, created_at integer not null);
    insert into users (username, name, role, pw_hash, created_at) values ('old', 'Old', 'admin', 'x', 1);`);
  migrate(old);
  const u = old.prepare('select * from users').get();
  assert.deepEqual([u.totp_enabled, u.strikes, u.pw_must_change, u.totp_secret], [0, 0, 0, null]);
  assert.equal(old.prepare("select value from settings where key = 'require_2fa'").get().value, 'admins');
});
