-- The database as it was before the catalogue (categories, style codes, SKUs) existed: tables and settings exactly as the live shop has them.
-- Made by running the old migrate() once. Used only by test/catalog.test.mjs to prove an old database upgrades safely.
CREATE TABLE products (
      id integer primary key,
      name text not null,
      category text not null default '',
      hsn text not null default '',
      gst_rate real not null default 5,
      created_at text not null default (datetime('now'))
    );
CREATE TABLE items (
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
CREATE TABLE stock_moves (
      id integer primary key,
      item_id integer not null references items(id),
      delta integer not null,
      reason text not null,
      at text not null default (datetime('now'))
    );
CREATE TABLE settings (key text primary key, value text not null);
CREATE TABLE customers (
      id integer primary key,
      mobile text not null unique,
      name text not null default '',
      state text not null default '',
      created_at text not null default (datetime('now'))
    );
CREATE TABLE bills (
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
    , created_by integer references users(id));
CREATE TABLE bill_lines (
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
    , unit_cost_paise integer);
CREATE TABLE payments (
      id integer primary key,
      customer_id integer references customers(id),
      bill_id integer references bills(id),
      order_id integer,
      method text not null check (method in ('cash','upi','card')),
      amount_paise integer not null check (amount_paise > 0),
      at text not null default (datetime('now'))
    );
CREATE TABLE invoice_counters (fy text primary key, next integer not null);
CREATE TABLE orders (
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
    , created_by integer references users(id));
CREATE TABLE order_lines (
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
CREATE TABLE order_events (
      id integer primary key,
      order_id integer not null references orders(id),
      status text not null,
      at text not null default (datetime('now'))
    );
CREATE TABLE credit_notes (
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
    , created_by integer references users(id));
CREATE TABLE credit_note_lines (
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
CREATE TABLE bill_credits (
      id integer primary key,
      bill_id integer not null references bills(id),
      credit_note_id integer not null references credit_notes(id),
      amount_paise integer not null check (amount_paise > 0)
    );
CREATE TABLE refunds (
      id integer primary key,
      customer_id integer references customers(id),
      credit_note_id integer not null references credit_notes(id),
      method text not null check (method in ('cash','upi','card')),
      amount_paise integer not null check (amount_paise > 0),
      at text not null default (datetime('now'))
    );
CREATE TABLE suppliers (
      id integer primary key,
      name text not null unique collate nocase,
      phone text not null default '',
      gstin text not null default '',
      created_at text not null default (datetime('now'))
    );
CREATE TABLE purchases (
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
      created_at text not null default (datetime('now')), created_by integer references users(id),
      unique (supplier_id, bill_no)
    );
CREATE TABLE purchase_lines (
      id integer primary key,
      purchase_id integer not null references purchases(id),
      item_id integer not null references items(id),
      qty integer not null,
      cost_paise integer not null,
      gst_rate real not null,
      taxable_paise integer not null,
      gst_paise integer not null
    );
CREATE TABLE supplier_payments (
      id integer primary key,
      supplier_id integer not null references suppliers(id),
      purchase_id integer references purchases(id),
      method text not null check (method in ('cash','upi','card','bank')),
      amount_paise integer not null check (amount_paise > 0),
      at text not null default (datetime('now'))
    );
CREATE TABLE users (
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
    , strikes integer not null default 0, totp_secret text, totp_pending text, totp_enabled integer not null default 0, totp_last_step integer not null default 0, pw_must_change integer not null default 0);
CREATE TABLE recovery_codes (
      id integer primary key,
      user_id integer not null references users(id) on delete cascade,
      code_hash text not null,
      used_at integer
    );
CREATE TABLE sessions (
      token_hash text primary key,
      user_id integer not null references users(id) on delete cascade,
      created_at integer not null,
      last_seen integer not null,
      expires_at integer not null
    );
CREATE TABLE audit_log (
      id integer primary key,
      at integer not null,
      user_id integer,
      user_name text not null default '',
      action text not null,
      detail text not null default ''
    );
CREATE INDEX recovery_lookup on recovery_codes (user_id, code_hash);
CREATE INDEX audit_at on audit_log (at desc);
insert into settings (key, value) values ('next_barcode', '10000001') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('shop_name', 'My Boutique') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('gstin', '') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('state', '') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('address', '') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('phone', '') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('invoice_prefix', 'INV') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('service_hsn', '9988') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('service_gst_rate', '5') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('next_order', '1') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('return_days', '7') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('theme', 'tillo') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('brand_color', '') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('tagline', '') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('require_2fa', 'admins') on conflict(key) do update set value = excluded.value;
insert into settings (key, value) values ('logo_v', '') on conflict(key) do update set value = excluded.value;
