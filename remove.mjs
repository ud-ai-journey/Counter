// Deleting a wrong entry. An item that was never sold, returned or bought against is removed for good, as if it had not been typed.
// One that appears on a bill or a supplier bill cannot be erased without breaking those records, so it is only taken out of stock (active = 0):
// it leaves the Stock list, search, scanning and totals, and old invoices and reports stay exactly as they were.
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';

const usedBy = (db, itemId) => ['bill_lines', 'credit_note_lines', 'purchase_lines'].some((t) => db.prepare(`select 1 from ${t} where item_id = ? limit 1`).get(itemId));

function removeOne(db, itemId) {
  if (usedBy(db, itemId)) { db.prepare('update items set active = 0 where id = ?').run(itemId); return 'hidden'; }
  db.prepare('delete from stock_moves where item_id = ?').run(itemId);
  db.prepare('delete from items where id = ?').run(itemId);
  return 'deleted';
}
const dropEmptyProduct = (db, productId) => db.prepare('delete from products where id = ? and not exists (select 1 from items where product_id = products.id)').run(productId);
const label = (r) => [r.name, [r.size, r.colour].filter(Boolean).join(' ')].filter(Boolean).join(' ');

export function removeItem(db, itemId) {
  const item = db.prepare('select i.id, i.product_id, i.size, i.colour, i.barcode, p.name from items i join products p on p.id = i.product_id where i.id = ? and i.active = 1').get(itemId);
  if (!item) throw new Bad('That item is already gone');
  return tx(db, () => {
    const how = removeOne(db, item.id);
    dropEmptyProduct(db, item.product_id);
    return { name: label(item), barcode: item.barcode, deleted: how === 'deleted' ? 1 : 0, hidden: how === 'hidden' ? 1 : 0 };
  });
}

export function removeProduct(db, productId) {
  const p = db.prepare('select id, name from products where id = ?').get(productId);
  const items = p ? db.prepare('select id from items where product_id = ? and active = 1').all(p.id) : [];
  if (!items.length) throw new Bad('That product is already gone');
  return tx(db, () => {
    const out = { name: p.name, deleted: 0, hidden: 0 };
    for (const i of items) out[removeOne(db, i.id)]++;
    dropEmptyProduct(db, p.id);
    return out;
  });
}
