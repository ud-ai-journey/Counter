// Makes a safe, consistent copy of the shop's database while the app is running.
//   npm run backup            -> data/backups/shop-2026-12-18-0930.db
//   node backup.mjs somewhere -> into that folder instead
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export function backup(db, dir = 'data/backups', now = new Date(), keep = 30) {
  mkdirSync(dir, { recursive: true });
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
  const file = join(dir, `shop-${stamp}.db`);
  if (existsSync(file)) rmSync(file);
  db.exec(`vacuum into '${file.replace(/'/g, "''")}'`); // a consistent snapshot, even if a sale is being saved at that moment
  const old = readdirSync(dir).filter((f) => /^shop-.*\.db$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - keep))) rmSync(join(dir, f)); // keep the newest 30
  return file;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  const db = new DatabaseSync(process.env.DB_FILE ?? 'data/shop.db');
  console.log('Backup written to', backup(db, process.argv[2]));
}
