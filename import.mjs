// Bringing a shop's whole stock in from a spreadsheet, safely: in small chunks, each in one transaction, each safe to send twice,
// so a phone that sleeps or a signal that drops loses nothing and can carry on. The spreadsheet itself is read in the browser;
// the server only ever sees clean rows, a few hundred at a time, and checks every one again.
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';
import * as catalog from './catalog.mjs';
import * as taxes from './taxes.mjs';
import { itemFilter } from './stock.mjs';
import './public/importcheck.js';

const I = globalThis.TilloImport;
export const MAX_CHUNK_ROWS = 500;
// Database rows written per imported size, measured in Cloudflare's runtime (see e2e test and README). Used for the "this import writes about N rows" estimate.
export const WRITES_PER_ITEM = 7;   // 6.9 measured (344,666 rows for 49,996 items, products and every index entry included)
export const FREE_DAILY_WRITES = 100_000;
export const FREE_IMPORT_SHARE = 90_000;   // an import stops at this many writes a day on the Free plan, leaving room for the shop's own work

const today = (now) => new Date(now).toISOString().slice(0, 10);
const setting = (db, k) => db.prepare('select value from settings where key = ?').get(k)?.value;
const put = (db, k, v) => db.prepare('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(k, String(v));

export function limits(db, now = Date.now()) {
  const plan = setting(db, 'cf_plan') === 'paid' ? 'paid' : 'free';
  const used = setting(db, 'import_writes_day') === today(now) ? Number(setting(db, 'import_writes_today') || 0) : 0;
  return { plan, writes_per_item: WRITES_PER_ITEM, daily_budget: plan === 'paid' ? null : FREE_IMPORT_SHARE, used_today: used, left_today: plan === 'paid' ? null : Math.max(FREE_IMPORT_SHARE - used, 0), chunk_rows: plan === 'paid' ? 250 : 100 }; // 100 rows a request keeps each one near 10 ms on the Free plan (measured: README)
}
const addWrites = (db, n, now) => { const day = today(now); const cur = setting(db, 'import_writes_day') === day ? Number(setting(db, 'import_writes_today') || 0) : 0; put(db, 'import_writes_day', day); put(db, 'import_writes_today', cur + n); };

const batchRow = (db, id) => { const b = db.prepare('select * from import_batches where id = ?').get(id); if (!b) throw new Bad('That import was not found'); return { ...b }; };
export function getBatch(db, id) { const b = batchRow(db, id); return { ...b, chunks: db.prepare('select chunk_no from import_chunks where batch_id = ? order by chunk_no').all(id).map((c) => c.chunk_no) }; }
export const listBatches = (db) => db.prepare('select id from import_batches order by id desc limit 10').all().map((r) => getBatch(db, r.id));

export function startBatch(db, body, user, now = Date.now()) {
  const file = String(body.file_name ?? '').replace(/[^\w .()-]/g, '').slice(0, 80) || 'stock.xlsx';
  const total = Number(body.rows_total), chunks = Number(body.chunks_total);
  if (!Number.isInteger(total) || total < 1 || total > 200000 || !Number.isInteger(chunks) || chunks < 1 || chunks > 2000) throw new Bad('That file has no rows to import, or too many (200,000 at most).');
  const id = Number(db.prepare('insert into import_batches (file_name, rows_total, chunks_total, fingerprint, chunk_rows, created_by, updated_at) values (?,?,?,?,?,?,?)')
    .run(file, total, chunks, String(body.fingerprint ?? '').slice(0, 80), Math.min(Math.max(Number(body.chunk_rows) || 250, 10), MAX_CHUNK_ROWS), user?.id ?? null, new Date(now).toISOString().slice(0, 19).replace('T', ' ')).lastInsertRowid);
  return getBatch(db, id);
}

// Which of these already exist in the shop? (the preview asks before anything is saved)
export function existing(db, body) {
  const find = (sql, list) => (Array.isArray(list) && list.length ? db.prepare(sql).all(JSON.stringify(list.slice(0, 5000).map(String))).map((r) => r.v) : []);
  return {
    barcodes: find('select barcode as v from items where barcode in (select value from json_each(?))', body.barcodes),
    skus: find('select sku as v from items where sku in (select value from json_each(?))', body.skus),
    styles: find('select style_code as v from products where style_code in (select value from json_each(?))', body.styles),
  };
}

export function importChunk(db, batchId, body, user, now = Date.now()) {
  const chunkNo = Number(body.chunk_no), rows = Array.isArray(body.rows) ? body.rows : [];
  if (!Number.isInteger(chunkNo) || chunkNo < 1) throw new Bad('Missing chunk number');
  if (rows.length > MAX_CHUNK_ROWS) throw new Bad(`Send at most ${MAX_CHUNK_ROWS} rows at a time`);
  const batch = batchRow(db, batchId);
  if (!['running', 'paused'].includes(batch.status)) throw new Bad(`This import is ${batch.status === 'done' ? 'finished' : batch.status}. Start a new one.`);
  const before = db.rowsWritten ?? null;
  const again = db.prepare('select result from import_chunks where batch_id = ? and chunk_no = ?').get(batchId, chunkNo);
  if (again) return { ...JSON.parse(again.result), repeat: true };           // the same chunk twice: nothing happens the second time
  return tx(db, () => {
    const cats = new Map(db.prepare('select id, name, hsn from categories').all().map((c) => [I.key(c.name), c]));
    const ctx = { categories: new Map([...cats].map(([k, c]) => [k, c.name])) };
    const skipped = [], good = [];
    const skip = (r, col, why) => skipped.push({ row: r?.n ?? 0, col, why });
    for (const raw of rows) {
      const { row, problems } = I.recheck({ ...raw, n: Number(raw.n) || 0 }, ctx);
      const err = problems.find((p) => p.level === 'error');
      if (row.example) continue;
      if (err) { skip(row, err.col, err.why); continue; }
      row.group = String(raw.group ?? (row.style ? 's:' + row.style : 'n:' + I.key(row.name) + '|' + I.key(row.category)));
      good.push(row);
    }
    // groups, in order of first appearance
    const groups = new Map();
    for (const r of good) { if (!groups.has(r.group)) groups.set(r.group, []); groups.get(r.group).push(r); }
    const counters = new Map();
    const nextStyle = (prefix) => { // the next free KUR-0012, counted once per chunk, not searched for every product
      if (!counters.has(prefix)) counters.set(prefix, Number(db.prepare("select coalesce(max(cast(substr(style_code, ?) as integer)), 0) as n from products where style_code like ? and substr(style_code, ?, 1) between '0' and '9'").get(prefix.length + 2, prefix + '-%', prefix.length + 2).n));
      let n = counters.get(prefix), code;
      do { code = `${prefix}-${String(++n).padStart(4, '0')}`; } while (db.prepare('select 1 from products where style_code = ?').get(code));
      counters.set(prefix, n); return code;
    };
    let nextBc = Number(setting(db, 'next_barcode'));
    const freeBarcode = () => { while (db.prepare('select 1 from items where barcode = ?').get(String(nextBc))) nextBc++; return String(nextBc++); };
    const takenSku = new Set(); let products = 0, items = 0, units = 0;
    for (const rowsOf of groups.values()) {
      const first = rowsOf[0], cat = first.category ? cats.get(I.key(first.category)) : null;
      let prod = first.style ? db.prepare('select id, name, category_id, style_code, gst_rate, gst_mode from products where style_code = ?').get(first.style) : null;
      if (prod && (I.key(prod.name) !== I.key(first.name) || (cat?.id ?? null) !== (prod.category_id ?? null))) { for (const r of rowsOf) skip(r, 'Style code', `Style code ${first.style} already belongs to a different product ("${prod.name}") in your shop`); continue; }
      let created = false;
      if (!prod) {
        const given = rowsOf.map((r) => r.gst).find((g) => g !== null && g !== undefined);
        const rule = given === undefined ? taxes.ruleFor(db, cat?.id ?? null) : null;
        const style = first.style || nextStyle(cat ? (db.prepare('select prefix from categories where id = ?').get(cat.id).prefix || 'ITM') : 'ITM');
        const hsn = rowsOf.map((r) => r.hsn).find(Boolean) || cat?.hsn || '';
        const pid = Number(db.prepare('insert into products (name, category, category_id, hsn, gst_rate, style_code, gst_mode, import_batch_id) values (?,?,?,?,?,?,?,?)')
          .run(first.name, cat?.name ?? '', cat?.id ?? null, hsn, given ?? (rule ? rule.slabs[0].rate : 5), style, rule ? 'rule' : 'fixed', batchId).lastInsertRowid);
        prod = { id: pid, name: first.name, category_id: cat?.id ?? null, style_code: style, gst_rate: given ?? (rule ? rule.slabs[0].rate : 5), gst_mode: rule ? 'rule' : 'fixed' };
        created = true;
      }
      const have = new Set(db.prepare('select size, colour from items where product_id = ? and active = 1').all(prod.id).map((r) => `${r.size.toLowerCase()}|${r.colour.toLowerCase()}`));
      const pr = { name: prod.name, category: cat?.name ?? db.prepare('select category from products where id = ?').get(prod.id).category, style_code: prod.style_code };
      let made = 0;
      for (const r of rowsOf) {
        const vk = `${r.size.toLowerCase()}|${r.colour.toLowerCase()}`;
        if ((r.size || r.colour) && have.has(vk)) { skip(r, 'Size', `${[r.size, r.colour].filter(Boolean).join(' ')} already exists for this product`); continue; }
        let price = r.price_paise;
        if (price === null) { // a price before GST: add the GST that applies
          const rate = prod.gst_mode === 'rule' ? findRate(taxes.ruleFor(db, prod.category_id), r.price_excl_paise) : prod.gst_rate;
          if (rate === null) { skip(r, 'Price before GST', 'Cannot work out the GST from a price before GST here. Give the GST % in this row, or use "Price with GST".'); continue; }
          price = Math.round(r.price_excl_paise * (100 + rate) / 100);
        }
        let barcode = r.barcode;
        if (barcode && db.prepare('select 1 from items where barcode = ?').get(barcode)) { skip(r, 'Barcode', `Barcode ${barcode} is already used by another item in your shop`); continue; }
        let sku = r.sku;
        if (sku && (takenSku.has(sku) || db.prepare('select 1 from items where sku = ?').get(sku))) { skip(r, 'SKU', `SKU ${sku} is already used in your shop`); continue; }
        sku = sku || catalog.uniqueSku(db, catalog.skuBase(prod.style_code, r.size, r.colour), takenSku);
        takenSku.add(sku); have.add(vk);
        barcode = barcode || freeBarcode();
        db.prepare('insert into items (product_id, kind, size, colour, price_paise, qty, barcode, sku, search, last_cost_paise, import_batch_id) values (?,?,?,?,?,?,?,?,?,?,?)')
          .run(prod.id, r.kind, r.size, r.colour, price, r.qty, barcode, sku, catalog.searchText(pr, { size: r.size, colour: r.colour, barcode, sku }), r.cost_paise ?? 0, batchId);
        items++; made++; units += r.qty;
      }
      if (created) { if (made) products++; else db.prepare('delete from products where id = ?').run(prod.id); }
    }
    put(db, 'next_barcode', nextBc);
    skipped.sort((a, b) => a.row - b.row);
    const written = before === null ? null : db.rowsWritten - before;
    const result = { chunk_no: chunkNo, products, items, units, skipped: skipped.slice(0, 100), skipped_count: skipped.length, rows: rows.length, rows_written: written };
    db.prepare('insert into import_chunks (batch_id, chunk_no, result) values (?,?,?)').run(batchId, chunkNo, JSON.stringify(result));
    db.prepare("update import_batches set rows_done = rows_done + ?, products = products + ?, items = items + ?, skipped = skipped + ?, opening_units = opening_units + ?, rows_written = rows_written + ?, updated_at = ? where id = ?")
      .run(rows.length, products, items, skipped.length, units, written ?? items * WRITES_PER_ITEM, new Date(now).toISOString().slice(0, 19).replace('T', ' '), batchId);
    addWrites(db, written ?? items * WRITES_PER_ITEM, now);
    return result;
  });
}
// the GST % from the rule, for a price before GST: the step whose own price (with its GST added) lands in that step
function findRate(rule, excl) {
  if (!rule) return null;
  for (const s of rule.slabs) { const incl = Math.round(excl * (100 + s.rate) / 100); if (taxes.rateForPrice(rule.slabs, incl) === s.rate) return s.rate; }
  return null;
}

export function resumeBatch(db, id) {
  const b = batchRow(db, id);
  if (!['paused', 'running'].includes(b.status)) throw new Bad('This import cannot be resumed.');
  db.prepare("update import_batches set status = 'running' where id = ?").run(id);
  return getBatch(db, id);
}

export function finishBatch(db, id, status) {
  const b = batchRow(db, id);
  if (!['done', 'stopped', 'paused'].includes(status)) throw new Bad('Unknown status');
  if (['undone', 'done'].includes(b.status) && status !== b.status) throw new Bad('This import is already closed');
  db.prepare('update import_batches set status = ? where id = ?').run(status, id);
  return getBatch(db, id);
}

// Undo, a few hundred at a time (a big delete is a big write). Refuses, and removes nothing, if any of it has been sold, returned, bought against or changed by hand.
export function undoStep(db, id, step = 400) {
  const b = batchRow(db, id);
  if (b.status === 'undone') return { done: true, remaining: 0, batch: getBatch(db, id) };
  if (b.status === 'running') throw new Bad('Stop the import first, then undo it.');
  if (b.status !== 'undoing') {
    const used = (sql, what) => { if (db.prepare(sql).get(id)) throw new Bad(`This import cannot be undone: ${what}. Nothing was removed.`); };
    used('select 1 from bill_lines bl join items i on i.id = bl.item_id where i.import_batch_id = ? limit 1', 'some of the items have been sold');
    used('select 1 from credit_note_lines cl join items i on i.id = cl.item_id where i.import_batch_id = ? limit 1', 'some of the items have been returned');
    used('select 1 from purchase_lines pl join items i on i.id = pl.item_id where i.import_batch_id = ? limit 1', 'a supplier bill has been entered for some of the items');
    used('select 1 from stock_moves m join items i on i.id = m.item_id where i.import_batch_id = ? limit 1', 'the stock of some of the items was changed by hand');
    db.prepare("update import_batches set status = 'undoing' where id = ?").run(id);
  }
  return tx(db, () => {
    const ids = db.prepare('select id from items where import_batch_id = ? limit ?').all(id, step).map((r) => r.id);
    if (ids.length) db.prepare('delete from items where id in (select value from json_each(?))').run(JSON.stringify(ids));
    const remaining = db.prepare('select count(*) as n from items where import_batch_id = ?').get(id).n;
    if (!remaining) {
      db.prepare('delete from products where import_batch_id = ? and not exists (select 1 from items where items.product_id = products.id)').run(id);
      db.prepare("update import_batches set status = 'undone' where id = ?").run(id);
    }
    return { done: !remaining, remaining, removed: ids.length, batch: getBatch(db, id) };
  });
}

// A page of items as spreadsheet rows (for "Download barcodes" and "Export stock"): the same columns as the import template, plus barcode, SKU and the shop's own codes.
export function exportPage(db, opts, hideCost = false) {
  const after = Number(opts.after) || 0, limit = Math.min(Number(opts.limit) || 1000, 2000);
  const where = ['i.active = 1', 'i.id > ?'], args = [after];
  if (opts.batch) { where.push('i.import_batch_id = ?'); args.push(Number(opts.batch)); }
  if (opts.unprinted === '1') where.push('i.labels_printed_at is null');
  { const f = itemFilter({ q: opts.q, category: opts.category, status: opts.status }); where.push(...f.where); args.push(...f.args); }
  if (opts.barcode_from) { where.push('i.barcode >= ?'); args.push(String(opts.barcode_from)); }
  if (opts.barcode_to) { where.push('i.barcode <= ?'); args.push(String(opts.barcode_to)); }
  if (opts.ids) { where.push('i.id in (select value from json_each(?))'); args.push(JSON.stringify(String(opts.ids).split(',').map(Number).filter(Number.isInteger).slice(0, 500))); }
  const rows = db.prepare(`select i.id, p.style_code, p.name, p.category, i.kind, i.size, i.colour, i.price_paise, p.gst_rate, p.hsn, i.last_cost_paise, i.qty, i.barcode, i.sku, i.labels_printed_at
    from items i join products p on p.id = i.product_id where ${where.join(' and ')} order by i.id limit ?`).all(...args, limit + 1);
  const page = rows.slice(0, limit);
  return { rows: page.map((r) => ({ ...r, ...(hideCost ? { last_cost_paise: undefined } : {}) })), next: rows.length > limit ? page[page.length - 1].id : null };
}
