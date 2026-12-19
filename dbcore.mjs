// Everything about the database that does not depend on where it runs (Node's SQLite for local use and tests,
// a Cloudflare Durable Object's SQLite in production). A "db" here is anything with:
//   prepare(sql) -> { run(...args), get(...args), all(...args) }     exec(sql)     and optionally transaction(fn)

import { backfillCatalog } from './catalog.mjs';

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
    create index if not exists items_product on items (product_id);
    create index if not exists products_category on products (category_id);`);
  backfillCatalog(db);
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

// A plain copy of every table, for the admin's backup download.
export function dumpAll(db) {
  const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all().map((t) => t.name);
  const out = {};
  for (const t of tables) {
    if (t === 'sessions' || t === 'recovery_codes') continue; // sign-in tokens and recovery code hashes never leave the database
    out[t] = db.prepare(`select * from ${t}`).all().map((r) => ({ ...r }));
    if (t === 'users') out[t] = out[t].map(({ pw_hash, totp_secret, totp_pending, ...u }) => u); // and neither do password hashes or authenticator secrets
  }
  return out;
}
