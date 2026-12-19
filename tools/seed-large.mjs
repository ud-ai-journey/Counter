// Fills a scratch database with a big shop, to see how the app copes: node tools/seed-large.mjs [file] [items=50000] [bills=3000]
// The file is made fresh (an old one with the same name is removed). Never point it at the live shop's database.
import { rmSync, existsSync } from 'node:fs';
import { openDb } from '../db.mjs';
import { createApi } from '../app.mjs';
import { createBill } from '../billing.mjs';
import { tx } from '../dbcore.mjs';

export function seedLarge(db, { items = 50000, bills = 3000 } = {}) {
  const api = createApi(db);
  let seed = 12345; const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (((t ^ (t >>> 14)) >>> 0) % n); }; // a small, well-mixed random-number maker (same shop every time)
  const pick = (a) => a[rnd(a.length)];
  const kinds = [['Kurti', ['Cotton', 'Rayon', 'Anarkali', 'Straight', 'A-line', 'Printed', 'Embroidered', 'Chanderi']], ['Blouse', ['Silk', 'Padded', 'Boat neck', 'Princess cut', 'Ready-made', 'Maggam']], ['Lehenga', ['Bridal', 'Party', 'Pattu', 'Net', 'Velvet']],
    ['Dress', ['Maxi', 'Wrap', 'Skater', 'Shirt', 'Bodycon']], ['Kids wear', ['Frock', 'Ethnic set', 'Kurta set', 'Pavadai']], ["Men's wear", ['Shirt', 'Kurta', 'Pyjama', 'Nehru jacket']], ['Dupatta', ['Chiffon', 'Banarasi', 'Phulkari']], ['Bottom wear', ['Leggings', 'Palazzo', 'Churidar', 'Cigarette pants']]];
  const colours = ['Red', 'Blue', 'Green', 'Yellow', 'Maroon', 'Navy', 'Black', 'White', 'Pink', 'Mustard', 'Peach', 'Teal', 'Purple', 'Grey', 'Orange', 'Cream'];
  const sizes = ['S', 'M', 'L', 'XL', 'XXL', '38', '40', '42', 'Free'];
  let made = 0, products = 0;
  const t0 = Date.now();
  while (made < items) {
    tx(db, () => {
      for (let k = 0; k < 200 && made < items; k++) {
        const [cat, names] = pick(kinds), colour = pick(colours);
        const rows = [], n = 4 + rnd(5);
        const base = (3 + rnd(40)) * 100;
        for (let s = 0; s < n && made + rows.length < items; s++) rows.push({ size: sizes[s % sizes.length], colour, price: base + s * 50, qty: rnd(10) < 2 ? 0 : rnd(12) });
        api.createProduct({ name: `${pick(names)} ${cat.toLowerCase()} ${++products}`, category: cat, hsn: '6104', gst_rate: base > 2500 ? 12 : 5, variants: rows });
        made += rows.length;
      }
    });
  }
  const itemRows = db.prepare('select id, price_paise from items where qty > 3 limit 5000').all();
  let billed = 0;
  for (let b = 0; b < bills; b++) {
    const lines = [pick(itemRows), pick(itemRows)];
    try { createBill(db, { client_key: `seed-${b}`, lines: lines.map((l) => ({ item_id: l.id, qty: 1 })), payments: [{ method: 'cash', amount: (lines[0].price_paise + (lines[1].id === lines[0].id ? lines[0].price_paise : lines[1].price_paise)) / 100 }] }, new Date(Date.now() - rnd(60) * 86400000)); billed++; } catch (e) { /* a repeat of a single piece: skip */ }
  }
  return { items: made, products, bills: billed, seconds: (Date.now() - t0) / 1000 };
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  const file = process.argv[2] || 'data/scratch-large.db';
  if (/shop\.db$/.test(file)) throw new Error('That looks like the real shop database. Use a scratch file name.');
  if (existsSync(file)) for (const x of ['', '-wal', '-shm']) rmSync(file + x, { force: true });
  const db = openDb(file);
  console.log(seedLarge(db, { items: Number(process.argv[3] || 50000), bills: Number(process.argv[4] || 3000) }), '->', file);
}
