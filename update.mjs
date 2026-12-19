// Changing prices and stock from an Excel sheet later (the sheet from "Export stock to Excel", edited). Rows are matched to items by barcode, then by SKU;
// nothing is ever created here: a row that matches nothing is listed as unmatched. The sheet holds the new value, not a change, so sending a row twice changes nothing the second time.
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';

export const MAX_ROWS = 500;
const find = (db, r) => (r.barcode ? db.prepare('select i.id, i.kind, i.qty, i.price_paise, i.barcode, i.sku, p.name, i.size, i.colour from items i join products p on p.id = i.product_id where i.barcode = ? and i.active = 1').get(String(r.barcode)) : null)
  ?? (r.sku ? db.prepare('select i.id, i.kind, i.qty, i.price_paise, i.barcode, i.sku, p.name, i.size, i.colour from items i join products p on p.id = i.product_id where i.sku = ? and i.active = 1').get(String(r.sku).toUpperCase()) : null);
const label = (it) => [it.name, it.size, it.colour].filter(Boolean).join(' ');

function plan(db, rows) {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new Bad(`Send at most ${MAX_ROWS} rows at a time`);
  return rows.map((r) => {
    const n = Number(r.n) || 0, it = find(db, r);
    if (!r.barcode && !r.sku) return { n, status: 'unmatched', why: 'The row has no barcode or SKU, so it cannot be matched to an item.' };
    if (!it) return { n, status: 'unmatched', why: `Nothing in your shop has the ${r.barcode ? 'barcode ' + r.barcode : 'SKU ' + r.sku}. Rows are never added here: use Import from Excel for new items.` };
    const changes = [];
    if (r.price_paise !== null && r.price_paise !== undefined) {
      if (!Number.isInteger(r.price_paise) || r.price_paise <= 0) return { n, status: 'error', item: label(it), why: 'The price must be more than zero.' };
      if (r.price_paise !== it.price_paise) changes.push({ field: 'price', from: it.price_paise, to: r.price_paise });
    }
    if (r.qty !== null && r.qty !== undefined) {
      if (!Number.isInteger(r.qty) || r.qty < 0 || r.qty > 1_000_000) return { n, status: 'error', item: label(it), why: 'The stock must be a whole number, zero or more.' };
      if (it.kind === 'piece' && r.qty > 1) return { n, status: 'error', item: label(it), why: 'A one-piece item can only be 0 or 1.' };
      if (r.qty !== it.qty) changes.push({ field: 'stock', from: it.qty, to: r.qty });
    }
    return { n, status: changes.length ? 'change' : 'same', item_id: it.id, item: label(it), barcode: it.barcode, changes };
  });
}
export const previewRows = (db, rows) => plan(db, rows);

// Applies the rows. Price changes and stock changes both go in the activity log (one line per call, not per item); each stock change is a stock movement "Excel update".
export function applyRows(db, rows) {
  return tx(db, () => {
    const out = plan(db, rows); let prices = 0, stock = 0;
    for (const r of out) {
      if (r.status !== 'change') continue;
      for (const c of r.changes) {
        if (c.field === 'price') { db.prepare('update items set price_paise = ? where id = ?').run(c.to, r.item_id); prices++; }
        else { db.prepare('update items set qty = ? where id = ?').run(c.to, r.item_id); db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(r.item_id, c.to - c.from, 'Excel update'); stock++; }
      }
    }
    return { rows: out.map(({ n, status, why }) => ({ n, status, why })), prices, stock, unmatched: out.filter((r) => r.status === 'unmatched').length, errors: out.filter((r) => r.status === 'error').length };
  });
}
