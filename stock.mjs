// Looking things up in stock, built to stay quick with tens of thousands of items: every list is one page at a time,
// search reads an index (items_fts) instead of every row, and nothing here ever loads "everything".
import { Bad } from './billing.mjs';

export const PAGE = 40;          // rows in a page on the phone
export const MAX_PAGE = 100;     // the most any caller can ask for in one go
export const LOW_STOCK = 3;      // the number a product starts with (products.low_at); a size with that many left or fewer is "low" (one-of-a-kind pieces are never "low")
export const LABEL_PICK_CAP = 300; // "select all" for labels stops here

const itemColumns = `i.id, i.kind, i.size, i.colour, i.price_paise, i.price_paise / 100.0 as price, i.qty, i.barcode, i.sku, i.last_cost_paise, i.active,
  p.id as product_id, p.name, p.category, p.category_id, p.style_code, p.hsn, p.gst_rate, p.low_at`;
export const STATUSES = ['all', 'in', 'low', 'out'];

// "blue kurti M" -> words. A word of 3 or more letters is looked up in the trigram index (it can sit in the middle of a name, a barcode or a SKU).
// A word of 1 or 2 letters is a size or colour exactly ("M", "XL", "42"); next to a longer word it can also be the start of a word ("kurti 07").
export function searchTerms(q) {
  const words = String(q ?? '').toLowerCase().replace(/["']/g, ' ').split(/\s+/).filter(Boolean).slice(0, 8).map((w) => w.slice(0, 40));
  return { long: words.filter((w) => w.length >= 3), short: words.filter((w) => w.length < 3) };
}
const ftsQuery = (long) => long.map((w) => `"${w}"`).join(' AND ');

// SQL for "these items match the typed words": a condition on the alias `i` (items), and its values.
function itemMatch(q) {
  const { long, short } = searchTerms(q);
  const sql = [], args = [];
  if (long.length) { sql.push('i.id in (select rowid from items_fts where items_fts match ?)'); args.push(ftsQuery(long)); }
  for (const w of short) {
    // 1 or 2 letters: a size or colour exactly ("M", "XL", "42"); and, once the longer words have narrowed things down, a two-letter start of a word too ("kurti 07")
    if (long.length && w.length === 2) { sql.push("(i.size = ? collate nocase or i.colour = ? collate nocase or instr(' ' || i.search, ?) > 0)"); args.push(w, w, ' ' + w); }
    else { sql.push('(i.size = ? collate nocase or i.colour = ? collate nocase)'); args.push(w, w); }
  }
  return { sql, args, any: sql.length > 0 };
}

const statusSql = (status) => {
  if (status === 'in') return 'i.qty > 0';
  if (status === 'low') return `i.kind = 'variant' and i.qty >= 1 and i.qty <= p.low_at`;
  if (status === 'out') return 'i.qty <= 0';
  return '';
};
const clean = ({ q, category, status, limit, offset, sort }) => ({
  q: String(q ?? '').slice(0, 200), category: category === undefined || category === '' ? '' : String(category),
  status: STATUSES.includes(status) ? status : 'all', limit: Math.min(Math.max(Number(limit) || PAGE, 1), MAX_PAGE),
  offset: Math.max(Number(offset) || 0, 0), sort: String(sort ?? ''),
});
const categoryFilter = (category, alias) => (category === 'none' ? { sql: `${alias}.category_id is null`, args: [] } : /^\d+$/.test(category) ? { sql: `${alias}.category_id = ?`, args: [Number(category)] } : null);

// The conditions for "items matching these words, category and status" (alias i for items, p for products), for other lists that filter the same way.
export function itemFilter(opts = {}) {
  const o = clean(opts), where = [], args = [];
  const m = itemMatch(o.q); where.push(...m.sql); args.push(...m.args);
  const cat = categoryFilter(o.category, 'p'); if (cat) { where.push(cat.sql); args.push(...cat.args); }
  const st = statusSql(o.status); if (st) where.push(st);
  return { where, args };
}

// One page of single items (for pickers: Bill by name, Buy, Returns). Oldest first, so paging never needs a big sort.
export function listItems(db, opts = {}) {
  const o = clean(opts);
  const where = ['i.active = 1'], args = [];
  const m = itemMatch(o.q); where.push(...m.sql); args.push(...m.args);
  const cat = categoryFilter(o.category, 'p'); if (cat) { where.push(cat.sql); args.push(...cat.args); }
  const st = statusSql(o.status); if (st) where.push(st);
  const rows = db.prepare(`select ${itemColumns} from items i join products p on p.id = i.product_id where ${where.join(' and ')} order by i.id limit ? offset ?`).all(...args, o.limit + 1, o.offset);
  return { items: rows.slice(0, o.limit), next: rows.length > o.limit ? o.offset + o.limit : null };
}

// Ids (and how many are left) of everything matching a filter, up to a cap: "select all in this filter" for printing labels.
export function pickForLabels(db, opts = {}) {
  const o = clean({ ...opts, limit: LABEL_PICK_CAP, offset: 0 });
  const where = ['i.active = 1'], args = [];
  const m = itemMatch(o.q); where.push(...m.sql); args.push(...m.args);
  const cat = categoryFilter(o.category, 'p'); if (cat) { where.push(cat.sql); args.push(...cat.args); }
  const st = statusSql(o.status); if (st) where.push(st);
  const rows = db.prepare(`select i.id, i.qty from items i join products p on p.id = i.product_id where ${where.join(' and ')} order by i.id limit ?`).all(...args, LABEL_PICK_CAP + 1);
  return { items: rows.slice(0, LABEL_PICK_CAP).map((r) => ({ id: r.id, qty: r.qty })), capped: rows.length > LABEL_PICK_CAP, cap: LABEL_PICK_CAP };
}

const ALIVE = 'exists (select 1 from items x where x.product_id = p.id and x.active = 1)';

// The numbers at the top of the Stock screen. Cheap: all of it is read from the items_stock index.
export function stockTotals(db) {
  const products = db.prepare(`select count(*) as n from products p where ${ALIVE}`).get().n;
  const pieces = db.prepare('select coalesce(sum(qty), 0) as n from items where active = 1 and qty > 0').get().n;
  const inStock = db.prepare('select count(distinct product_id) as n from items where active = 1 and qty > 0').get().n;
  return { products, pieces, sold_out: Math.max(products - inStock, 0) };
}

// One page of products (not items): name, category, style code, price range, stock across all sizes, number of sizes. Tapping a card loads its sizes.
export function listStock(db, opts = {}) {
  const o = clean(opts);
  // a product whose sizes have all been deleted is not listed (it is only kept for its old bills)
  const where = [ALIVE], args = [];
  const cat = categoryFilter(o.category, 'p'); if (cat) { where.push(cat.sql); args.push(...cat.args); }
  const m = itemMatch(o.q);
  if (m.any) { where.push(`p.id in (select i.product_id from items i where i.active = 1 and ${m.sql.join(' and ')})`); args.push(...m.args); }
  // A product is "in stock" if any size is, "low" if some size is running low, "sold out" when no size is left.
  if (o.status === 'in') where.push('exists (select 1 from items i where i.product_id = p.id and i.active = 1 and i.qty > 0)');
  if (o.status === 'low') where.push(`exists (select 1 from items i where i.product_id = p.id and i.active = 1 and ${statusSql('low')})`);
  if (o.status === 'out') where.push('not exists (select 1 from items i where i.product_id = p.id and i.active = 1 and i.qty > 0)');
  const needsTotals = o.sort === 'lowest' || o.sort === 'cheapest';
  const order = o.sort === 'newest' ? 'p.id desc' : o.sort === 'lowest' ? 'coalesce(a.qty, 0), p.name collate nocase, p.id' : o.sort === 'cheapest' ? 'coalesce(a.lo, 0), p.name collate nocase, p.id' : 'p.name collate nocase, p.id';
  const from = needsTotals
    ? `products p left join (select product_id, sum(case when qty > 0 then qty else 0 end) as qty, min(price_paise) as lo from items where active = 1 group by product_id) a on a.product_id = p.id`
    : 'products p';
  const page = db.prepare(`select p.id, p.name, p.category, p.category_id, p.style_code, p.low_at from ${from} ${where.length ? 'where ' + where.join(' and ') : ''} order by ${order} limit ? offset ?`).all(...args, o.limit + 1, o.offset);
  const rows = page.slice(0, o.limit);
  const sums = new Map();
  if (rows.length) {
    const ids = rows.map((r) => r.id);
    for (const a of db.prepare(`select product_id, count(*) as sizes, sum(case when qty > 0 then qty else 0 end) as qty, min(price_paise) as lo, max(price_paise) as hi,
        sum(case when qty <= 0 then 1 else 0 end) as sold_out, sum(case when ${statusSql('low')} then 1 else 0 end) as low, max(case when kind = 'piece' then 1 else 0 end) as has_piece
      from items i join products p on p.id = i.product_id where i.active = 1 and i.product_id in (${ids.map(() => '?').join(',')}) group by i.product_id`).all(...ids)) sums.set(a.product_id, a);
  }
  const products = rows.map((r) => {
    const a = sums.get(r.id) ?? { sizes: 0, qty: 0, lo: 0, hi: 0, sold_out: 0, low: 0, has_piece: 0 };
    return { ...r, sizes: a.sizes, qty: a.qty, price_lo_paise: a.lo, price_hi_paise: a.hi, sold_out_sizes: a.sold_out, low_sizes: a.low, has_piece: !!a.has_piece, sold_out: a.sizes > 0 && a.qty <= 0 };
  });
  return { products, next: page.length > o.limit ? o.offset + o.limit : null, totals: stockTotals(db) };
}

// The sizes and colours of one product. With typed words, the ones that match come first and are marked, so a search for a barcode lands on its size.
export function productItems(db, productId, q = '') {
  const p = db.prepare('select id, name, category, category_id, style_code, hsn, gst_rate, low_at from products where id = ?').get(productId);
  if (!p) throw new Bad('Product not found');
  const items = db.prepare(`select ${itemColumns} from items i join products p on p.id = i.product_id where i.product_id = ? and i.active = 1 order by i.id limit 400`).all(productId);
  const m = itemMatch(q);
  let hit = new Set();
  if (m.any) hit = new Set(db.prepare(`select i.id from items i where i.product_id = ? and ${m.sql.join(' and ')}`).all(productId, ...m.args).map((r) => r.id));
  return { product: p, items: items.map((i) => ({ ...i, match: hit.has(i.id) })).sort((a, b) => Number(b.match) - Number(a.match)) };
}
