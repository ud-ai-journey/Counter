// The shop's catalogue: the category list, and the style code (per product) and SKU (per size and colour) that identify things.
// Nothing here is needed to use the app: a product with no category and no style code still works, and gets codes made for it.
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';

// Categories a fashion shop usually starts with. Added once, only when the shop first gets this feature; the admin can rename, hide or reorder them.
export const DEFAULT_CATEGORIES = ['Saree', 'Kurti', 'Blouse', 'Lehenga', 'Salwar / Churidar', 'Dupatta', 'Dress', 'Western wear', 'Kids wear', "Men's wear", 'Fabric / Material', 'Accessories', 'Bottom wear'];

export const MAX_LIST = 30;           // sizes (or colours) in one product
const MAX_NAME = 60;

// "S, M ,, L, m" -> ['S', 'M', 'L'] : split on commas, tidy spaces, drop empty and repeated (ignoring capital letters), cap the length.
// public/listparse.js has the same rules for the phone; a test keeps the two identical.
export function parseList(text, max = MAX_LIST) {
  const out = [], seen = new Set();
  for (const part of String(text ?? '').split(/[,;\n]/)) {
    const v = part.replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase()); out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

const alnum = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const prefixFor = (name) => (alnum(name).replace(/[0-9]/g, '').slice(0, 3).padEnd(3, 'X') || 'ITM');
// KUR-0012 + size M + colour Blue -> KUR-0012-M-BLU
export function skuBase(style, size, colour) {
  return [style, alnum(size).slice(0, 8), alnum(colour).slice(0, 3)].filter(Boolean).join('-');
}
export function uniqueSku(db, base, takenNow = new Set()) {
  let sku = base, n = 1;
  while (takenNow.has(sku) || db.prepare('select 1 from items where sku = ?').get(sku)) sku = `${base}-${++n}`;
  return sku;
}

// ---- the words a search looks through: product name, category, style code, size, colour, barcode and SKU, kept in lower case in items.search
// (and in a trigram index over it, see dbcore.mjs), so "blue kurti M" or half a barcode finds things without reading every row.
const lowerAscii = (s) => String(s ?? '').replace(/[A-Z]/g, (c) => c.toLowerCase()); // SQLite's lower() only does A-Z too, so the two always agree
export const searchText = (product, item) => lowerAscii([product.name, product.category, product.style_code ?? '', item.size, item.colour, item.barcode, item.sku ?? ''].join(' '));
export const SEARCH_SQL = `lower((select name || ' ' || category || ' ' || coalesce(style_code, '') from products where id = items.product_id) || ' ' || size || ' ' || colour || ' ' || barcode || ' ' || coalesce(sku, ''))`;
// Re-make the search words of some items after a name, category, style code or SKU changed. `where` is a condition on items.
export function refreshSearch(db, where, ...args) { db.prepare(`update items set search = ${SEARCH_SQL} where ${where}`).run(...args); }

export function listCategories(db) {
  return db.prepare(`select c.id, c.name, c.prefix, c.hsn, c.sort, c.active, c.gst_rule_id,
      (select count(*) from products p where p.category_id = c.id) as products
    from categories c order by c.sort, c.id`).all();
}

const cleanName = (v) => {
  const name = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw new Bad('Category name is required');
  if (name.length > MAX_NAME) throw new Bad(`Category name can be at most ${MAX_NAME} letters`);
  return name;
};
const cleanPrefix = (v, name) => {
  const p = alnum(v).slice(0, 4);
  return p || prefixFor(name);
};
const cleanHsn = (v) => {
  const h = String(v ?? '').trim();
  if (h && !/^\d{4,8}$/.test(h)) throw new Bad('HSN code is 4 to 8 digits');
  return h;
};

export function createCategory(db, body) {
  const name = cleanName(body.name);
  if (db.prepare('select 1 from categories where name = ?').get(name)) throw new Bad('That category already exists');
  const sort = db.prepare('select coalesce(max(sort), 0) + 1 as n from categories').get().n;
  const id = Number(db.prepare('insert into categories (name, prefix, hsn, sort) values (?,?,?,?)').run(name, cleanPrefix(body.prefix, name), cleanHsn(body.hsn), sort).lastInsertRowid);
  return db.prepare('select * from categories where id = ?').get(id);
}

export function updateCategory(db, id, body) {
  const cur = db.prepare('select * from categories where id = ?').get(id);
  if (!cur) throw new Bad('Category not found');
  const name = body.name === undefined ? cur.name : cleanName(body.name);
  const clash = db.prepare('select id from categories where name = ? and id != ?').get(name, id);
  if (clash) throw new Bad('That category already exists');
  return tx(db, () => {
    db.prepare('update categories set name = ?, prefix = ?, hsn = ?, active = ? where id = ?')
      .run(name, body.prefix === undefined ? cur.prefix : cleanPrefix(body.prefix, name), body.hsn === undefined ? cur.hsn : cleanHsn(body.hsn),
        body.active === undefined ? cur.active : (body.active ? 1 : 0), id);
    // Reports group by the category's name as kept on each product, so a rename follows its products.
    if (name !== cur.name) { db.prepare('update products set category = ? where category_id = ?').run(name, id); refreshSearch(db, 'product_id in (select id from products where category_id = ?)', id); }
    return listCategories(db).find((c) => c.id === id);
  });
}

// ids in the new order; any category left out keeps its place after them
export function reorderCategories(db, ids) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger);
  return tx(db, () => {
    list.forEach((id, i) => db.prepare('update categories set sort = ? where id = ?').run(i + 1, id));
    const rest = db.prepare(`select id from categories where id not in (${list.map(() => '?').join(',') || 'null'}) order by sort, id`).all(...list);
    rest.forEach((r, i) => db.prepare('update categories set sort = ? where id = ?').run(list.length + i + 1, r.id));
    return listCategories(db);
  });
}

// The category for a new product: by id, or by name (made on the spot if it is new, so the list never misses one that is in use).
export function resolveCategory(db, { category_id, category }) {
  if (category_id !== undefined && category_id !== null && category_id !== '') {
    const c = db.prepare('select * from categories where id = ?').get(Number(category_id));
    if (!c) throw new Bad('Category not found');
    return c;
  }
  const name = String(category ?? '').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  return db.prepare('select * from categories where name = ?').get(name) ?? createCategory(db, { name });
}

// KUR-0012: the category's letters plus the next number nobody has used.
export function suggestStyleCode(db, prefix) {
  const p = alnum(prefix) || 'ITM';
  const row = db.prepare(`select max(cast(substr(style_code, ?) as integer)) as n from products where style_code like ? and substr(style_code, ?, 1) between '0' and '9'`)
    .get(p.length + 2, `${p}-%`, p.length + 2);
  let n = (row?.n ?? 0) + 1, code;
  do { code = `${p}-${String(n++).padStart(4, '0')}`; } while (db.prepare('select 1 from products where style_code = ?').get(code));
  return code;
}

export function cleanStyleCode(v) {
  const s = String(v ?? '').toUpperCase().replace(/\s+/g, '').trim();
  if (!s) return '';
  if (!/^[A-Z0-9][A-Z0-9._-]{0,23}$/.test(s)) throw new Bad('Style code can use letters, numbers and dashes, up to 24 characters');
  return s;
}
export function cleanSku(v) {
  const s = String(v ?? '').toUpperCase().replace(/\s+/g, '').trim();
  if (!s) throw new Bad('SKU cannot be empty');
  if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(s)) throw new Bad('SKU can use letters, numbers and dashes, up to 40 characters');
  return s;
}

// Once, when a shop first gets this feature: its existing free-text categories become the list, and every product and item gets a code.
// Bills, stock, prices and the product's own category text are not touched, so every invoice and report comes out the same.
export function backfillCatalog(db) {
  if (db.prepare("select 1 from settings where key = 'catalog_v1'").get()) return;
  tx(db, () => {
    const used = db.prepare("select category, min(id) as first from products where trim(category) != '' group by lower(trim(category)) order by first").all();
    let sort = 0;
    for (const u of used) {
      const name = u.category.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
      db.prepare('insert or ignore into categories (name, prefix, sort) values (?,?,?)').run(name, prefixFor(name), ++sort);
    }
    for (const name of DEFAULT_CATEGORIES) db.prepare('insert or ignore into categories (name, prefix, sort) values (?,?,?)').run(name, prefixFor(name), ++sort);
    db.exec(`update products set category_id = (select c.id from categories c where c.name = lower(trim(products.category)) collate nocase) where category_id is null and trim(category) != ''`);
    const counters = new Map();
    for (const p of db.prepare(`select p.id, coalesce(c.prefix, 'ITM') as prefix from products p left join categories c on c.id = p.category_id where p.style_code is null order by p.id`).all()) {
      const n = (counters.get(p.prefix) ?? 0);
      let code, k = n;
      do { code = `${p.prefix}-${String(++k).padStart(4, '0')}`; } while (db.prepare('select 1 from products where style_code = ?').get(code));
      counters.set(p.prefix, k);
      db.prepare('update products set style_code = ? where id = ?').run(code, p.id);
    }
    for (const i of db.prepare(`select i.id, i.size, i.colour, p.style_code from items i join products p on p.id = i.product_id where i.sku is null order by i.id`).all()) {
      db.prepare('update items set sku = ? where id = ?').run(uniqueSku(db, skuBase(i.style_code, i.size, i.colour)), i.id);
    }
    db.prepare("insert or ignore into settings (key, value) values ('catalog_v1', '1')").run();
  });
}
