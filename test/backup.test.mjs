import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../db.mjs';
import { backup } from '../backup.mjs';
import * as auth from '../auth.mjs';

test('a backup is a complete, openable copy and old ones are pruned', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tillo-backup-'));
  const src = join(dir, 'live.db');
  const db = new DatabaseSync(src);
  db.close();
  const live = openDb(':memory:');
  await auth.setupAdmin(live, { name: 'Owner', username: 'owner', password: 'correct horse' }, Date.now());
  const file = backup(live, join(dir, 'b'), new Date(2026, 11, 18, 9, 30));
  assert.ok(existsSync(file) && file.endsWith('shop-2026-12-18-0930.db'));
  const copy = new DatabaseSync(file);
  assert.equal(copy.prepare('select username from users').get().username, 'owner');
  assert.ok(copy.prepare('select count(*) as n from audit_log').get().n >= 1);
  copy.close();
  for (let d = 1; d <= 5; d++) backup(live, join(dir, 'b'), new Date(2026, 11, 18 + d, 9, 30), 3);
  const left = readdirSync(join(dir, 'b')).sort();
  assert.equal(left.length, 3);
  assert.equal(left[2], 'shop-2026-12-23-0930.db'); // newest kept
});
