// A database as the live shop has it today (before this round of changes), with real-looking history in it.
// Tests upgrade it with the new migrate() and check that nothing about the past changed.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import * as reports from '../../reports.mjs';

export function oldShopDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('pragma foreign_keys = on;');
  db.exec(readFileSync(new URL('../fixtures/old-shop-schema.sql', import.meta.url), 'utf8'));
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  // three products: two spellings of one category, one saree, and one with no category at all
  run("insert into products (id, name, category, hsn, gst_rate) values (1, 'Cotton kurti', 'Kurti', '6104', 5), (2, 'Silk saree', 'kurti ', '5407', 5), (3, 'Hairband', '', '', 12), (4, 'Blouse piece', 'Blouse', '6206', 5)");
  run("insert into items (id, product_id, kind, size, colour, price_paise, qty, barcode, last_cost_paise) values (1, 1, 'variant', 'M', 'Blue', 105000, 8, '10000001', 60000), (2, 1, 'variant', 'L', 'Blue', 115000, 3, '10000002', 60000), (3, 2, 'piece', '', 'Red', 1200000, 1, '10000003', 700000), (4, 3, 'variant', '', '', 20000, 40, '10000004', 8000), (5, 4, 'variant', 'Free', 'Green', 30000, 0, '10000005', 0)");
  run("update settings set value = '10000006' where key = 'next_barcode'");
  run("insert into customers (id, mobile, name) values (1, '9876543210', 'Lakshmi')");
  // INV/26-27/00001: 2 x kurti M (1050.00 each, 5% inside) paid 1500.00 in cash, 600.00 still owed
  run(`insert into bills (id, invoice_no, fy, share_token, client_key, customer_id, interstate, gross_paise, discount_paise, total_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, created_at)
       values (1, 'INV/26-27/00001', '26-27', 'tok-old-1', 'key-old-1', 1, 0, 210000, 0, 210000, 200000, 5000, 5000, 0, '2026-12-10 05:00:00')`);
  run(`insert into bill_lines (bill_id, item_id, name, descr, hsn, gst_rate, qty, unit_paise, gross_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, unit_cost_paise)
       values (1, 1, 'Cotton kurti', 'M · Blue', '6104', 5, 2, 105000, 210000, 200000, 5000, 5000, 0, 60000)`);
  run("insert into payments (customer_id, bill_id, method, amount_paise, at) values (1, 1, 'cash', 150000, '2026-12-10 05:00:00')");
  run("insert into invoice_counters (fy, next) values ('26-27', 2)");
  // a stitching order with an advance
  run("insert into orders (id, order_no, client_key, customer_id, status, due_date, material, total_paise, created_at) values (1, 'ST-0001', 'ok-old-1', 1, 'stitching', '2026-12-30', 'customer', 80000, '2026-12-11 05:00:00')");
  run("insert into order_lines (order_id, kind, garment, qty, price_paise, gst_rate) values (1, 'stitching', 'Blouse', 1, 80000, 5)");
  run("insert into payments (customer_id, order_id, method, amount_paise, at) values (1, 1, 'upi', 30000, '2026-12-11 05:00:00')");
  run("update settings set value = '2' where key = 'next_order'");
  // a supplier bill
  run("insert into suppliers (id, name) values (1, 'Sri Textiles')");
  run("insert into purchases (id, supplier_id, bill_no, bill_date, client_key, taxable_paise, gst_paise, total_paise, created_at) values (1, 1, 'S-77', '2026-12-05', 'pk-old-1', 480000, 24000, 504000, '2026-12-05 05:00:00')");
  run('insert into purchase_lines (purchase_id, item_id, qty, cost_paise, gst_rate, taxable_paise, gst_paise) values (1, 1, 8, 60000, 5, 480000, 24000)');
  return db;
}

// Everything the past is made of, in a form that can be compared before and after an upgrade.
export function history(db) {
  const all = (sql) => db.prepare(sql).all().map((r) => ({ ...r }));
  return {
    bills: all('select * from bills order by id'), bill_lines: all('select * from bill_lines order by id'), payments: all('select * from payments order by id'),
    orders: all('select * from orders order by id'), order_lines: all('select * from order_lines order by id'), customers: all('select * from customers order by id'),
    purchases: all('select * from purchases order by id'), purchase_lines: all('select * from purchase_lines order by id'),
    items: all('select id, product_id, kind, size, colour, price_paise, qty, barcode, last_cost_paise, active from items order by id'),
    products: all('select id, name, category, hsn, gst_rate from products order by id'),
    settings: all("select key, value from settings where key in ('next_barcode', 'next_order', 'invoice_prefix', 'shop_name') order by key"),
    report: reports.getReport(db, reports.parseRange('2026-12-01', '2026-12-31')),
  };
}
