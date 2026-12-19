// Everything about the database that does not depend on where it runs (Node's SQLite for local use and tests,
// a Cloudflare Durable Object's SQLite in production). A "db" here is anything with:
//   prepare(sql) -> { run(...args), get(...args), all(...args) }     exec(sql)     and optionally transaction(fn)

import { backfillCatalog, refreshSearch } from './catalog.mjs';

export const SCHEMA = `
    create table if not exists products (
      id integer primary key,
      name text not null,
      category text not null default '',
      hsn text not null default '',
      gst_rate real not null default 5,
      created_at text not null default (datetime('now'))
    );
    -- kind 'variant': many pieces share one barcode (size/colour). kind 'piece': one unique item (e.g. a saree).
    create table if not exists items (
      id integer primary key,
      product_id integer not null references products(id),
      kind text not null check (kind in ('variant','piece')),
      size text not null default '',
      colour text not null default '',
      price_paise integer not null check (price_paise >= 0),
      qty integer not null default 0,
      barcode text not null unique,
      last_cost_paise integer not null default 0,
      active integer not null default 1
    );
    create table if not exists stock_moves (
      id integer primary key,
      item_id integer not null references items(id),
      delta integer not null,
      reason text not null,
      at text not null default (datetime('now'))
    );
    create table if not exists settings (key text primary key, value text not null);
    insert or ignore into settings values ('next_barcode', '10000001');
    insert or ignore into settings values ('shop_name', 'My Boutique'), ('gstin', ''), ('state', ''),
      ('address', ''), ('phone', ''), ('invoice_prefix', 'INV'),
      ('service_hsn', '9988'), ('service_gst_rate', '5'), ('next_order', '1'), ('return_days', '7'),
      ('theme', 'tillo'), ('brand_color', ''), ('tagline', ''), ('require_2fa', 'admins'), ('logo_v', '');

    -- The shop's own category list (Saree, Kurti...). products.category keeps the name as text too, so reports never change when this is edited.
    create table if not exists categories (
      id integer primary key,
      name text not null unique collate nocase,
      prefix text not null default '',      -- letters that start style codes: KUR-0012
      hsn text not null default '',         -- default HSN for new products in this category
      gst_rule_id integer,                  -- default tax rule for goods in this category (see gst_rules)
      sort integer not null default 0,
      active integer not null default 1,
      created_at text not null default (datetime('now'))
    );

    -- GST rules for goods: price steps ("up to Rs 2,500: 5%, above: 18%"). Turned on by the admin; see taxes.mjs.
    create table if not exists gst_rules (id integer primary key, name text not null unique collate nocase);
    create table if not exists gst_slabs (id integer primary key, rule_id integer not null references gst_rules(id) on delete cascade, up_to_paise integer, rate real not null);
    -- GST and SAC code for each kind of work (stitching, embroidery, alteration, other).
    create table if not exists service_rates (kind text primary key, gst_rate real not null, sac text not null default '');

    -- A bulk import from a spreadsheet (see import.mjs). Each chunk of rows is saved once; sending it again changes nothing.
    create table if not exists import_batches (
      id integer primary key,
      file_name text not null,
      rows_total integer not null default 0,
      rows_done integer not null default 0,
      chunks_total integer not null default 0,
      fingerprint text not null default '',
      chunk_rows integer not null default 250,  -- how many rows a chunk holds; kept so a resume cuts the file the same way
      status text not null default 'running',   -- running, paused, done, stopped, undoing, undone
      products integer not null default 0,
      items integer not null default 0,
      skipped integer not null default 0,
      opening_units integer not null default 0, -- the opening stock of the whole import, kept here instead of one stock-movement row per item
      rows_written integer not null default 0,
      created_by integer references users(id),
      created_at text not null default (datetime('now')),
      updated_at text
    );
    create table if not exists import_chunks (batch_id integer not null references import_batches(id), chunk_no integer not null, result text not null, primary key (batch_id, chunk_no));

    create table if not exists customers (
      id integer primary key,
      mobile text not null unique,
      name text not null default '',
      state text not null default '',
      created_at text not null default (datetime('now'))
    );
    -- Money columns are whole paise. A bill is never edited after saving; it can only be cancelled.
    create table if not exists bills (
      id integer primary key,
      invoice_no text not null unique,
      fy text not null,
      share_token text not null unique,
      client_key text not null unique,
      customer_id integer references customers(id),
      interstate integer not null default 0,
      gross_paise integer not null,
      discount_paise integer not null,
      total_paise integer not null,
      taxable_paise integer not null,
      cgst_paise integer not null,
      sgst_paise integer not null,
      igst_paise integer not null,
      status text not null default 'active' check (status in ('active','cancelled')),
      cancel_reason text,
      created_at text not null default (datetime('now'))
    );
    create table if not exists bill_lines (
      id integer primary key,
      bill_id integer not null references bills(id),
      item_id integer references items(id),   -- empty for a service line (stitching, embroidery)
      name text not null,
      descr text not null default '',
      hsn text not null default '',
      gst_rate real not null,
      qty integer not null,
      unit_paise integer not null,
      gross_paise integer not null,     -- after the share of the bill discount
      taxable_paise integer not null,
      cgst_paise integer not null,
      sgst_paise integer not null,
      igst_paise integer not null
    );
    -- bill_id empty means an advance not yet tied to a bill.
    create table if not exists payments (
      id integer primary key,
      customer_id integer references customers(id),
      bill_id integer references bills(id),
      order_id integer,
      method text not null check (method in ('cash','upi','card')),
      amount_paise integer not null check (amount_paise > 0),
      at text not null default (datetime('now'))
    );
    create table if not exists invoice_counters (fy text primary key, next integer not null);


    create table if not exists orders (
      id integer primary key,
      order_no text not null unique,
      client_key text not null unique,
      customer_id integer not null references customers(id),
      status text not null default 'received' check (status in ('received','cutting','stitching','ready','delivered','cancelled')),
      tailor text not null default '',
      trial_date text,
      due_date text not null,
      material text not null default 'customer' check (material in ('customer','shop')),
      notes text not null default '',
      total_paise integer not null,
      bill_id integer references bills(id),
      cancel_reason text,
      created_at text not null default (datetime('now'))
    );
    create table if not exists order_lines (
      id integer primary key,
      order_id integer not null references orders(id),
      kind text not null check (kind in ('stitching','embroidery','alteration','other')),
      garment text not null,
      descr text not null default '',
      qty integer not null,
      price_paise integer not null,      -- per piece, GST included
      gst_rate real not null,
      measurements text not null default '{}'  -- JSON of label -> value, in inches
    );
    create table if not exists order_events (
      id integer primary key,
      order_id integer not null references orders(id),
      status text not null,
      at text not null default (datetime('now'))
    );

    -- A credit note reverses part of a sale, GST included. Money is kept as paise.
    create table if not exists credit_notes (
      id integer primary key,
      cn_no text not null unique,
      fy text not null,
      share_token text not null unique,
      client_key text not null unique,
      bill_id integer not null references bills(id),
      customer_id integer references customers(id),
      reason text not null,
      taxable_paise integer not null,
      cgst_paise integer not null,
      sgst_paise integer not null,
      igst_paise integer not null,
      total_paise integer not null,
      created_at text not null default (datetime('now'))
    );
    create table if not exists credit_note_lines (
      id integer primary key,
      credit_note_id integer not null references credit_notes(id),
      bill_line_id integer not null references bill_lines(id),
      item_id integer references items(id),
      name text not null,
      descr text not null default '',
      hsn text not null default '',
      gst_rate real not null,
      qty integer not null,
      amount_paise integer not null,
      taxable_paise integer not null,
      cgst_paise integer not null,
      sgst_paise integer not null,
      igst_paise integer not null,
      condition text not null check (condition in ('resalable','damaged'))
    );
    -- Part of a credit note used up against a bill (the original bill's balance, or a new bill in an exchange).
    create table if not exists bill_credits (
      id integer primary key,
      bill_id integer not null references bills(id),
      credit_note_id integer not null references credit_notes(id),
      amount_paise integer not null check (amount_paise > 0)
    );
    -- Money handed back to a customer against a credit note.
    create table if not exists refunds (
      id integer primary key,
      customer_id integer references customers(id),
      credit_note_id integer not null references credit_notes(id),
      method text not null check (method in ('cash','upi','card')),
      amount_paise integer not null check (amount_paise > 0),
      at text not null default (datetime('now'))
    );

    create table if not exists suppliers (
      id integer primary key,
      name text not null unique collate nocase,
      phone text not null default '',
      gstin text not null default '',
      created_at text not null default (datetime('now'))
    );
    -- A supplier's bill to us. Costs exclude GST; GST is added per line (input tax the shop can claim back).
    create table if not exists purchases (
      id integer primary key,
      supplier_id integer not null references suppliers(id),
      bill_no text not null,
      bill_date text not null,
      client_key text not null unique,
      taxable_paise integer not null,
      gst_paise integer not null,
      adjustment_paise integer not null default 0, -- supplier's printed total minus our sum (round-off, freight)
      total_paise integer not null,
      status text not null default 'active' check (status in ('active','cancelled')),
      cancel_reason text,
      created_at text not null default (datetime('now')),
      unique (supplier_id, bill_no)
    );
    create table if not exists purchase_lines (
      id integer primary key,
      purchase_id integer not null references purchases(id),
      item_id integer not null references items(id),
      qty integer not null,
      cost_paise integer not null,
      gst_rate real not null,
      taxable_paise integer not null,
      gst_paise integer not null
    );
    -- Photos and PDFs of a supplier bill (see receipts.mjs). They stay when the bill is cancelled: they are the shop's history.
    create table if not exists purchase_files (
      id integer primary key,
      purchase_id integer not null references purchases(id),
      mime text not null,
      bytes blob not null,
      size integer not null,
      name text not null default '',
      created_at text not null default (datetime('now')),
      created_by integer references users(id)
    );
    create index if not exists purchase_files_bill on purchase_files (purchase_id);
    -- purchase_id empty means an advance paid to the supplier, not yet tied to a bill.
    create table if not exists supplier_payments (
      id integer primary key,
      supplier_id integer not null references suppliers(id),
      purchase_id integer references purchases(id),
      method text not null check (method in ('cash','upi','card','bank')),
      amount_paise integer not null check (amount_paise > 0),
      at text not null default (datetime('now'))
    );

    -- People who can sign in. Passwords are stored only as salted hashes.
    create table if not exists users (
      id integer primary key,
      username text not null unique collate nocase,
      name text not null,
      role text not null check (role in ('admin','biller')),
      pw_hash text not null,
      active integer not null default 1,
      failed integer not null default 0,        -- wrong passwords in a row
      locked_until integer not null default 0,  -- epoch ms; sign-in refused until then
      last_login_at integer,
      created_at integer not null
    );
    -- One-time recovery codes for a lost phone. Only a hash of each code is stored; a used code is stamped, never deleted.
    create table if not exists recovery_codes (
      id integer primary key,
      user_id integer not null references users(id) on delete cascade,
      code_hash text not null,
      used_at integer
    );
    create index if not exists recovery_lookup on recovery_codes (user_id, code_hash);
    -- Only a hash of the session token is stored, so a copy of the database cannot be used to sign in.
    create table if not exists sessions (
      token_hash text primary key,
      user_id integer not null references users(id) on delete cascade,
      created_at integer not null,
      last_seen integer not null,
      expires_at integer not null
    );
    -- Who did what, newest last. Never edited or deleted by the app.
    create table if not exists audit_log (
      id integer primary key,
      at integer not null,
      user_id integer,
      user_name text not null default '',
      action text not null,
      detail text not null default ''
    );
    create index if not exists audit_at on audit_log (at desc);
`;

// Create or upgrade the tables. Safe to run every time the database is opened.
export function migrate(db) {
  db.exec(SCHEMA);
  // Databases made before a column existed get it added here (create table above never alters an existing table).
  const addColumn = (table, col, def) => {
    if (!db.prepare(`pragma table_info(${table})`).all().some((c) => c.name === col)) db.exec(`alter table ${table} add column ${col} ${def}`);
  };
  for (const t of ['bills', 'credit_notes', 'orders', 'purchases']) addColumn(t, 'created_by', 'integer references users(id)');
  // What a stock item cost (before GST) at the moment it was sold, so profit does not change when a later supplier bill changes the price. Empty on bills made before this existed.
  addColumn('bill_lines', 'unit_cost_paise', 'integer');
  // Two-factor sign-in and the longer lockouts. The secret is stored encrypted, never as plain text.
  addColumn('users', 'strikes', 'integer not null default 0');            // how many lockouts in a row: each one lasts longer
  addColumn('users', 'totp_secret', 'text');                              // encrypted authenticator secret, once switched on
  addColumn('users', 'totp_pending', 'text');                             // encrypted secret during set-up, until the first code is confirmed
  addColumn('users', 'totp_enabled', 'integer not null default 0');
  addColumn('users', 'totp_last_step', 'integer not null default 0');     // newest 30-second step already used, so a code cannot be used twice
  addColumn('users', 'pw_must_change', 'integer not null default 0');     // set after an operator recovery: choose a new password first
  // Categories, style codes and SKUs. Old products get them once, below.
  addColumn('products', 'category_id', 'integer references categories(id)');
  addColumn('products', 'style_code', 'text');                            // the product's own reference, e.g. KUR-0012
  addColumn('items', 'sku', 'text');                                      // one size and colour of it, e.g. KUR-0012-M-BLU
  db.exec(`create unique index if not exists products_style on products (style_code) where style_code is not null;
    create unique index if not exists items_sku on items (sku) where sku is not null;
    create index if not exists products_category on products (category_id);
    create index if not exists products_name on products (name collate nocase, id);`);
  addColumn('products', 'import_batch_id', 'integer');                   // which import made it (empty for products added by hand)
  addColumn('items', 'import_batch_id', 'integer');
  addColumn('items', 'labels_printed_at', 'text');                        // when a label was last printed, so "only items with no label yet" is one tick
  addColumn('products', 'low_at', 'integer not null default 3');          // tell the shop when a size is down to this many (or fewer); 3 is what every product used before
  addColumn('products', 'gst_mode', "text not null default 'fixed'");     // 'fixed': the product's own rate (all existing products). 'rule': the price steps decide.
  // Each kind of work starts at the one rate and SAC code the shop already used for all work, so no order or invoice changes.
  const st = Object.fromEntries(db.prepare("select key, value from settings where key in ('service_gst_rate', 'service_hsn')").all().map((r) => [r.key, r.value]));
  for (const k of ['stitching', 'embroidery', 'alteration', 'other']) db.prepare('insert or ignore into service_rates (kind, gst_rate, sac) values (?,?,?)').run(k, Number(st.service_gst_rate ?? 5), st.service_hsn ?? '9988');
  backfillCatalog(db);
  migrateSearch(db, addColumn);
}

// Fast, forgiving search for shops with tens of thousands of items. items.search holds the lower-case words of each item (product name, category,
// style code, size, colour, barcode, SKU); items_fts is a trigram index over it (any 3 letters in the middle of a word are found); triggers keep the
// index in step when an item's search words change. A change to price or quantity does not touch it.
// items_stock covers everything the stock totals, the stock list and the home screen need, so they read an index and not the whole table.
function migrateSearch(db, addColumn) {
  addColumn('items', 'search', 'text');
  db.exec(`create index if not exists items_stock on items (product_id, active, qty, kind, price_paise, last_cost_paise);
    create index if not exists items_size on items (size collate nocase);`);
  if (!db.prepare("select 1 from settings where key = 'search_v1'").get()) {
    // first time (an old database): make the words for every item, then build the index from them, then switch the triggers on
    db.exec(`drop trigger if exists items_fts_ai; drop trigger if exists items_fts_ad; drop trigger if exists items_fts_au; drop table if exists items_fts;`);
    refreshSearch(db, '1 = 1');
    db.exec(`create virtual table items_fts using fts5(search, content='items', content_rowid='id', tokenize='trigram');
      insert into items_fts (items_fts) values ('rebuild');`);
    db.prepare("insert or ignore into settings (key, value) values ('search_v1', '1')").run();
  }
  db.exec(`create trigger if not exists items_fts_ai after insert on items begin
      insert into items_fts (rowid, search) values (new.id, coalesce(new.search, ''));
    end;
    create trigger if not exists items_fts_ad after delete on items begin
      insert into items_fts (items_fts, rowid, search) values ('delete', old.id, coalesce(old.search, ''));
    end;
    create trigger if not exists items_fts_au after update of search on items begin
      insert into items_fts (items_fts, rowid, search) values ('delete', old.id, coalesce(old.search, ''));
      insert into items_fts (rowid, search) values (new.id, coalesce(new.search, ''));
    end;`);
}

const depth = new WeakMap();
// Transactions can nest (delivering an order creates a bill). The outer one is a real transaction, inner ones are savepoints.
export function tx(db, fn) {
  if (typeof db.transaction === 'function') return db.transaction(fn); // Cloudflare: the platform provides transactions
  const level = depth.get(db) ?? 0;
  const sp = `sp${level}`;
  db.exec(level === 0 ? 'begin' : `savepoint ${sp}`);
  depth.set(db, level + 1);
  try {
    const out = fn();
    db.exec(level === 0 ? 'commit' : `release ${sp}`);
    return out;
  } catch (e) {
    db.exec(level === 0 ? 'rollback' : `rollback to ${sp}; release ${sp}`);
    throw e;
  } finally {
    depth.set(db, level);
  }
}

export function nextBarcode(db) {
  const n = Number(db.prepare("select value from settings where key='next_barcode'").get().value);
  db.prepare("update settings set value=? where key='next_barcode'").run(String(n + 1));
  return String(n);
}

// Tables that never leave the database: sign-in tokens, recovery-code hashes, and the search index (rebuilt from items.search).
const NEVER_DUMPED = (t) => t === 'sessions' || t === 'recovery_codes' || t.startsWith('items_fts');
export const dumpTableNames = (db) => db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all().map((t) => t.name).filter((t) => !NEVER_DUMPED(t));
// Rows as they go into a backup: no password hashes or authenticator secrets, no derived search words.
function scrubRow(table, r) {
  if (table === 'users') { const { pw_hash, totp_secret, totp_pending, ...u } = r; return u; }
  if (table === 'items') { const { search, ...i } = r; return i; }
  if (table === 'purchase_files') { const { bytes, ...f } = r; return f; } // the list of receipts, not the pictures: those would make the file huge (the photos stay in the database, and backup.mjs copies them)
  return { ...r };
}
// One slice of a table, in row order: the rows after `after`, at most `limit`. `next` is where to carry on (null when done).
export function dumpPart(db, table, after = 0, limit = 1000, maxChars = 80000) {
  const rows = db.prepare(`select rowid as _rowid_, * from ${table} where rowid > ? order by rowid limit ?`).all(Number(after) || 0, limit + 1);
  const page = []; let chars = 0;
  for (const r of rows.slice(0, limit)) {
    const row = scrubRow(table, (({ _rowid_, ...x }) => x)(r));
    chars += JSON.stringify(row).length + 1;
    if (page.length && chars > maxChars) break; // a slice stays under about 80 KB, so no single request is big
    page.push({ _rowid_: r._rowid_, row });
  }
  return { table, rows: page.map((p) => p.row), next: page.length < rows.length ? page[page.length - 1]._rowid_ : null };
}

// A plain copy of every table, for the admin's backup download. Only for shops small enough to build in one piece: a big shop is fetched in slices (dumpPart).
export function dumpAll(db) {
  const out = {};
  for (const t of dumpTableNames(db)) out[t] = db.prepare(`select * from ${t}`).all().map((r) => scrubRow(t, { ...r }));
  return out;
}
