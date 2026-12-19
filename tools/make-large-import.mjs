// Makes a realistic big stock spreadsheet, to try the import on: node tools/make-large-import.mjs [file=data/large-import.xlsx] [rows=50000]
// About 6 sizes to a product, colours, 5% of rows with the shop's own 13-digit barcodes, and a few deliberate mistakes (a missing price,
// an unknown category, "M,L" in one cell, a barcode used twice) so the error report has something to say. The same shop every time.
import { writeFileSync, mkdirSync } from 'node:fs';
import * as fflate from 'fflate';
import { DEFAULT_CATEGORIES } from '../catalog.mjs';
globalThis.fflate = fflate;
await import('../public/xlsx.js'); await import('../public/importcheck.js'); await import('../public/importtemplate.js');

export function largeRows(total = 50000) {
  let seed = 7; const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
  const pick = (a) => a[rnd(a.length)];
  const words = ['Cotton', 'Rayon', 'Silk', 'Printed', 'Embroidered', 'Chanderi', 'Georgette', 'Linen', 'Anarkali', 'Straight', 'Bridal', 'Party'], colours = ['Red', 'Blue', 'Green', 'Maroon', 'Navy', 'Pink', 'Black', 'White', 'Mustard', 'Peach', 'Teal', 'Grey'];
  const sizes = ['S', 'M', 'L', 'XL', 'XXL', '36', '38', '40'], rows = []; let ean = 8900000000000;
  const cats = DEFAULT_CATEGORIES.filter((c) => c !== 'Fabric / Material');
  const SEPT = rnd; void SEPT;
  for (let p = 1; rows.length < total; p++) {
    const cat = pick(cats), name = `${pick(words)} ${cat.toLowerCase().split(' ')[0]} ${p}`, colour = pick(colours), n = 1 + rnd(8), base = (2 + rnd(60)) * 50, style = p % 3 === 0 ? `ST-${String(p).padStart(5, '0')}` : '';
    for (let s = 0; s < n && rows.length < total; s++) {
      const price = base + s * 50, own = rnd(100) < 5;
      rows.push([style, name, cat, rnd(40) === 0 ? 'One piece' : 'Many', n === 1 && rnd(3) === 0 ? '' : sizes[s], colour, price % 7 ? price : `₹${price.toLocaleString('en-IN')}`, '', p % 5 === 0 ? 12 : '', '', Math.round(price * 0.6), rnd(15), own ? String(++ean) : '', '']);
    }
  }
  const at = (i) => Math.floor((rows.length / 1000) * i) + 1;
  rows[at(100)][6] = '';                       // a missing price
  rows[at(300)][2] = 'Kurtis';                 // a category that is not in the list
  rows[at(500)][4] = 'M,L';                    // two sizes in one cell
  rows[at(700)][12] = rows[at(800)][12] = 'DUPL0001'; // the same barcode twice
  return rows;
}
if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  const file = process.argv[2] || 'data/large-import.xlsx', total = Number(process.argv[3] || 50000);
  mkdirSync('data', { recursive: true });
  const sheets = globalThis.TilloTemplate.build(DEFAULT_CATEGORIES); sheets[0].rows = [globalThis.TilloImport.HEADERS, ...largeRows(total)]; sheets[0].lists[0].to = total + 1; sheets[0].lists[1].to = total + 1;
  const t = Date.now(); writeFileSync(file, globalThis.TilloXlsx.write(sheets));
  console.log(`wrote ${file}: ${total} rows in ${((Date.now() - t) / 1000).toFixed(1)} s`);
}
