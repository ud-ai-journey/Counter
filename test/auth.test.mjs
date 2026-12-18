import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import * as auth from '../auth.mjs';

const MIN = 60 * 1000, DAY = 24 * 60 * MIN;
const T0 = Date.UTC(2026, 11, 1, 6, 0, 0);

async function shop() {
  const db = openDb(':memory:');
  const owner = await auth.setupAdmin(db, { name: 'Owner', username: 'Owner', password: 'correct horse' }, T0);
  return { db, owner };
}
const denied = (p, status, code) => assert.rejects(p, (e) => e instanceof auth.Denied && e.status === status && (!code || e.code === code), `expected ${status} ${code ?? ''}`);

test('passwords are hashed with a fresh salt each time, and only the right one verifies', async () => {
  const a = await auth.hashPassword('pa55word!'), b = await auth.hashPassword('pa55word!');
  assert.notEqual(a, b);
  assert.ok(!a.includes('pa55word'));
  assert.ok(await auth.verifyPassword('pa55word!', a));
  assert.ok(!(await auth.verifyPassword('pa55word?', a)));
  assert.ok(!(await auth.verifyPassword('pa55word!', 'garbage')));
});

test('weak passwords and bad usernames are refused', () => {
  assert.throws(() => auth.checkPassword('short'), /8 characters/);
  assert.throws(() => auth.checkPassword('password'), /too easy/);
  assert.throws(() => auth.checkPassword('Lakshmi123', 'lakshmi123'), /too easy/); // same as the username, any case
  assert.throws(() => auth.checkPassword('x'.repeat(129)), /too long/);
  assert.equal(auth.checkPassword('correct horse'), 'correct horse');
  for (const u of ['ab', 'has space', 'semi;colon', 'x'.repeat(31)]) assert.throws(() => auth.cleanUsername(u), /Username/);
  assert.equal(auth.cleanUsername('  Priya.S  '), 'priya.s');
});

test('first-time setup makes one admin, and works only once', async () => {
  const db = openDb(':memory:');
  assert.ok(auth.needsSetup(db));
  const u = await auth.setupAdmin(db, { name: 'Owner', username: 'owner', password: 'correct horse' }, T0);
  assert.equal(u.role, 'admin');
  assert.ok(!auth.needsSetup(db));
  await denied(auth.setupAdmin(db, { name: 'Intruder', username: 'intruder', password: 'correct horse' }, T0), 403, 'setup_done');
  assert.equal(auth.listUsers(db).length, 1);
});

test('two setups racing at the same moment still make only one admin', async () => {
  const db = openDb(':memory:');
  const results = await Promise.allSettled([
    auth.setupAdmin(db, { name: 'A', username: 'aaa', password: 'correct horse' }, T0),
    auth.setupAdmin(db, { name: 'B', username: 'bbb', password: 'correct horse' }, T0),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(auth.listUsers(db).length, 1);
});

test('sign in gives a session; the database never holds the token itself', async () => {
  const { db } = await shop();
  const { token, user } = await auth.login(db, { username: 'OWNER', password: 'correct horse' }, T0 + MIN);
  assert.equal(user.username, 'owner');
  assert.equal(auth.authenticate(db, token, T0 + 2 * MIN).role, 'admin');
  assert.equal(auth.authenticate(db, token + 'x', T0 + 2 * MIN), null);
  assert.equal(auth.authenticate(db, '', T0), null);
  const stored = db.prepare('select token_hash from sessions').all().map((r) => r.token_hash);
  assert.ok(stored.length === 1 && !stored.includes(token));
  assert.ok(!JSON.stringify(db.prepare('select * from users').all()).includes('correct horse'));
});

test('a wrong username and a wrong password look exactly the same', async () => {
  const { db } = await shop();
  const msgs = [];
  for (const body of [{ username: 'nobody', password: 'correct horse' }, { username: 'owner', password: 'wrong wrong' }]) {
    await assert.rejects(auth.login(db, body, T0), (e) => { msgs.push([e.status, e.code, e.message]); return true; });
  }
  assert.deepEqual(msgs[0], msgs[1]);
});

test('five wrong passwords lock the account for five minutes, even against the right password', async () => {
  const { db } = await shop();
  for (let i = 0; i < 5; i++) await denied(auth.login(db, { username: 'owner', password: 'nope nope' }, T0 + i * 1000), 401, 'bad_login');
  await denied(auth.login(db, { username: 'owner', password: 'correct horse' }, T0 + 10_000), 429, 'locked');
  await denied(auth.login(db, { username: 'owner', password: 'correct horse' }, T0 + 4 * MIN), 429, 'locked');
  const ok = await auth.login(db, { username: 'owner', password: 'correct horse' }, T0 + 5 * MIN + 5000);
  assert.ok(ok.token);
  // and a success wipes the count: four more wrong ones do not lock it again
  for (let i = 0; i < 4; i++) await denied(auth.login(db, { username: 'owner', password: 'nope nope' }, T0 + 6 * MIN), 401);
  assert.ok((await auth.login(db, { username: 'owner', password: 'correct horse' }, T0 + 6 * MIN)).token);
});

test('sessions last 30 days, extend with use, and then end', async () => {
  const { db } = await shop();
  const { token } = await auth.login(db, { username: 'owner', password: 'correct horse' }, T0);
  assert.ok(auth.authenticate(db, token, T0 + 29 * DAY));      // still valid, and this use extends it
  assert.ok(auth.authenticate(db, token, T0 + 58 * DAY));      // would have ended on day 30 without the extension
  assert.equal(auth.authenticate(db, token, T0 + 89 * DAY), null);
  const idle = await auth.login(db, { username: 'owner', password: 'correct horse' }, T0);
  assert.equal(auth.authenticate(db, idle.token, T0 + 31 * DAY), null); // unused for 31 days
});

test('signing out ends that session only', async () => {
  const { db, owner } = await shop();
  const a = await auth.login(db, { username: 'owner', password: 'correct horse' }, T0);
  const b = await auth.login(db, { username: 'owner', password: 'correct horse' }, T0);
  auth.logout(db, a.token, owner, T0);
  assert.equal(auth.authenticate(db, a.token, T0), null);
  assert.ok(auth.authenticate(db, b.token, T0));
});

test('an admin adds billers; usernames are unique; a biller is only a biller', async () => {
  const { db, owner } = await shop();
  const p = await auth.createUser(db, { name: 'Priya', username: 'priya', password: 'blouse-2026', role: 'biller' }, owner, T0);
  assert.equal(p.role, 'biller');
  await assert.rejects(auth.createUser(db, { name: 'Other', username: 'PRIYA', password: 'blouse-2026' }, owner, T0), /taken/);
  await assert.rejects(auth.createUser(db, { name: 'X', username: 'xyz', password: 'blouse-2026', role: 'god' }, owner, T0), /Role/);
  assert.equal((await auth.login(db, { username: 'priya', password: 'blouse-2026' }, T0)).user.role, 'biller');
});

test('switching someone off signs them out at once and blocks sign-in; switching on restores it', async () => {
  const { db, owner } = await shop();
  const p = await auth.createUser(db, { name: 'Priya', username: 'priya', password: 'blouse-2026' }, owner, T0);
  const { token } = await auth.login(db, { username: 'priya', password: 'blouse-2026' }, T0);
  auth.updateUser(db, p.id, { active: false }, owner, T0);
  assert.equal(auth.authenticate(db, token, T0), null);
  await denied(auth.login(db, { username: 'priya', password: 'blouse-2026' }, T0), 401, 'bad_login');
  auth.updateUser(db, p.id, { active: true }, owner, T0);
  assert.equal(auth.authenticate(db, token, T0), null); // switching on again must not bring the old login back to life
  assert.ok((await auth.login(db, { username: 'priya', password: 'blouse-2026' }, T0)).token);
});

test('nobody can switch off or demote themselves (the shop could be left with no admin)', async () => {
  const { db, owner } = await shop();
  assert.throws(() => auth.updateUser(db, owner.id, { active: false }, owner, T0), /yourself/);
  assert.throws(() => auth.updateUser(db, owner.id, { role: 'biller' }, owner, T0), /yourself/);
  assert.equal(auth.listUsers(db)[0].role, 'admin');
});

test('the last active admin can never be removed, even by a stale request from another admin', async () => {
  const { db, owner } = await shop();
  const second = await auth.createUser(db, { name: 'Manager', username: 'manager', password: 'saree-2026', role: 'admin' }, owner, T0);
  auth.updateUser(db, second.id, { active: false }, owner, T0);
  // `second` is now off, but the owner's record still says admin: a request still carrying second's identity tries to remove the owner
  assert.throws(() => auth.updateUser(db, owner.id, { active: false }, second, T0), /at least one active admin/);
  assert.equal(db.prepare('select active from users where id = ?').get(owner.id).active, 1); // rolled back
});

test('resetting a password signs that person out everywhere and clears a lock', async () => {
  const { db, owner } = await shop();
  const p = await auth.createUser(db, { name: 'Priya', username: 'priya', password: 'blouse-2026' }, owner, T0);
  const { token } = await auth.login(db, { username: 'priya', password: 'blouse-2026' }, T0);
  for (let i = 0; i < 5; i++) await assert.rejects(auth.login(db, { username: 'priya', password: 'bad bad bad' }, T0));
  await auth.resetPassword(db, p.id, 'new-saree-99', owner, T0 + MIN);
  assert.equal(auth.authenticate(db, token, T0 + MIN), null);
  await denied(auth.login(db, { username: 'priya', password: 'blouse-2026' }, T0 + MIN), 401);
  assert.ok((await auth.login(db, { username: 'priya', password: 'new-saree-99' }, T0 + MIN)).token);
  await assert.rejects(auth.resetPassword(db, p.id, 'short', owner, T0), /8 characters/);
});

test('changing your own password needs the old one and signs out your other phones but not this one', async () => {
  const { db, owner } = await shop();
  const phone = await auth.login(db, { username: 'owner', password: 'correct horse' }, T0);
  const counter = await auth.login(db, { username: 'owner', password: 'correct horse' }, T0);
  await assert.rejects(auth.changeOwnPassword(db, owner, { current: 'wrong wrong', next: 'brand-new-pw' }, phone.token, T0), /current password/);
  await auth.changeOwnPassword(db, owner, { current: 'correct horse', next: 'brand-new-pw' }, phone.token, T0);
  assert.ok(auth.authenticate(db, phone.token, T0));
  assert.equal(auth.authenticate(db, counter.token, T0), null);
  assert.ok((await auth.login(db, { username: 'owner', password: 'brand-new-pw' }, T0)).token);
});

test('the activity log records who did what and never holds a password or token', async () => {
  const { db, owner } = await shop();
  const p = await auth.createUser(db, { name: 'Priya', username: 'priya', password: 'blouse-2026' }, owner, T0);
  const { token } = await auth.login(db, { username: 'priya', password: 'blouse-2026' }, T0);
  await assert.rejects(auth.login(db, { username: 'priya', password: 'guess-guess' }, T0));
  auth.updateUser(db, p.id, { role: 'admin' }, owner, T0);
  await auth.resetPassword(db, p.id, 'another-pass-1', owner, T0);
  const log = auth.listAudit(db);
  const actions = log.map((l) => l.action);
  for (const a of ['setup', 'user_created', 'login', 'login_failed', 'user_changed', 'password_reset']) assert.ok(actions.includes(a), a);
  assert.equal(log.find((l) => l.action === 'user_changed').detail, 'priya: role biller to admin');
  assert.equal(log.find((l) => l.action === 'user_changed').user_name, 'Owner');
  const everything = JSON.stringify(log);
  for (const secret of ['correct horse', 'blouse-2026', 'guess-guess', 'another-pass-1', token]) assert.ok(!everything.includes(secret), `log leaked ${secret}`);
  assert.ok(log[0].id > log[log.length - 1].id); // newest first
  assert.equal(auth.listAudit(db, { limit: 2 }).length, 2);
});

test('raising the hashing strength upgrades a password the next time its owner signs in', async () => {
  const { db } = await shop();
  const before = db.prepare("select pw_hash from users where username = 'owner'").get().pw_hash;
  assert.equal(auth.hashStrength(before), 100_000);
  try {
    assert.equal(auth.configureAuth({ iterations: 150_000 }), 150_000);
    assert.ok((await auth.login(db, { username: 'owner', password: 'correct horse' }, T0)).token); // still works with the old hash
    const after = db.prepare("select pw_hash from users where username = 'owner'").get().pw_hash;
    assert.equal(auth.hashStrength(after), 150_000);
    assert.ok((await auth.login(db, { username: 'owner', password: 'correct horse' }, T0)).token); // and with the new one
    await denied(auth.login(db, { username: 'owner', password: 'wrong wrong' }, T0), 401);
    assert.equal(auth.hashStrength(db.prepare("select pw_hash from users where username = 'owner'").get().pw_hash), 150_000); // a wrong password changes nothing
    for (const bad of [5000, 'abc', 3_000_000, 12.5]) assert.throws(() => auth.configureAuth({ iterations: bad }), /PBKDF2_ITERATIONS/);
  } finally { auth.configureAuth({ iterations: 100_000 }); }
});
