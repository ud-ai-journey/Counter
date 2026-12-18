import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { migrate } from './dbcore.mjs';

export { tx, nextBarcode } from './dbcore.mjs';

// Local and test database (Node's built-in SQLite). On Cloudflare the same tables live in a Durable Object (see db-do.mjs).
export function openDb(file = 'data/shop.db') {
  if (file !== ':memory:') mkdirSync('data', { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on;');
  migrate(db);
  return db;
}
