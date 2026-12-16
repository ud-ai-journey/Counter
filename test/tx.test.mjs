import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, tx } from '../db.mjs';

const count = (db) => db.prepare('select count(*) as n from suppliers').get().n;
const add = (db, name) => db.prepare('insert into suppliers (name) values (?)').run(name);

test('an inner failure after writes undoes only the inner work', () => {
  const db = openDb(':memory:');
  tx(db, () => {
    add(db, 'outer');
    assert.throws(() => tx(db, () => { add(db, 'inner'); throw new Error('boom'); }), /boom/);
    assert.equal(count(db), 1); // the inner write is gone, the outer one is still pending
  });
  assert.equal(count(db), 1);
});

test('an outer failure undoes inner work that had already finished', () => {
  const db = openDb(':memory:');
  assert.throws(() => tx(db, () => { tx(db, () => add(db, 'inner')); throw new Error('later failure'); }), /later failure/);
  assert.equal(count(db), 0);
});

test('a failure does not leave the connection stuck in a transaction', () => {
  const db = openDb(':memory:');
  assert.throws(() => tx(db, () => { throw new Error('x'); }), /x/);
  tx(db, () => add(db, 'works after'));
  assert.equal(count(db), 1);
});
