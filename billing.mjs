const randomUUID = () => crypto.randomUUID();
import { tx } from './dbcore.mjs';
import { checkDiscount, cleanFloors } from './limits.mjs';
import { toPaise, splitInclusive, splitTax, allocate, financialYear, stamp } from './money.mjs';

export class Bad extends Error {}

const METHODS = ['cash', 'upi', 'card'];

// Must match the keys of THEMES in public/theme.js (a test enforces it).
export const THEME_COLORS = { tillo: '#004441', silk: '#7a1f4d', zari: '#7a5200', jasmine: '#1d6b57', ikat: '#2d3a8c', rose: '#a02856', mono: '#232323', midnight: '#d9a84e' };
export const THEME_IDS = Object.keys(THEME_COLORS);

export function getSettings(db) {
  return Object.fromEntries(db.prepare('select key, value from settings').all().map((r) => [r.key, r.value]));
}

export function saveSettings(db, body) {
  const allowed = ['shop_name', 'gstin', 'state', 'address', 'phone', 'invoice_prefix', 'service_hsn', 'service_gst_rate', 'return_days', 'theme', 'brand_color', 'tagline', 'require_2fa', 'biller_max_discount_pct', 'biller_max_refund', 'biller_max_refund_day', 'price_floors'];
  const days = Number(body.return_days ?? 0);
  if (!Number.isInteger(days) || days < 0 || days > 365) throw new Bad('Return period must be a whole number of days, 0 to 365');
  const rate = Number(body.service_gst_rate ?? 0);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Bad('Service GST % must be between 0 and 100');
  if (body.theme !== undefined && !THEME_IDS.includes(body.theme)) throw new Bad('Unknown theme');
  if (body.brand_color !== undefined && body.brand_color !== '' && !/^#[0-9a-fA-F]{6}$/.test(body.brand_color)) throw new Bad('Brand colour must look like #7a1f4d');
  if (body.tagline !== undefined && String(body.tagline).length > 60) throw new Bad('Tagline can be at most 60 characters');
  if (body.require_2fa !== undefined && !['admins', 'everyone'].includes(body.require_2fa)) throw new Bad('Two-factor policy must be admins or everyone');
  if (body.biller_max_discount_pct !== undefined) {
    const n = Number(body.biller_max_discount_pct);
    if (!['string', 'number'].includes(typeof body.biller_max_discount_pct) || String(body.biller_max_discount_pct).trim() === '' || !Number.isFinite(n) || n < 0 || n > 100) throw new Bad('Biller discount limit must be a percentage from 0 to 100');
  }
  const floors = body.price_floors === undefined ? undefined : JSON.stringify(cleanFloors(body.price_floors, (m) => new Bad(m)));
  for (const k of ['biller_max_refund', 'biller_max_refund_day']) {
    if (body[k] === undefined) continue;
    const n = Number(body[k]);
    if (!['string', 'number'].includes(typeof body[k]) || String(body[k]).trim() === '' || !Number.isFinite(n) || n < 0 || n > 10_000_000) throw new Bad('Biller refund limits must be an amount in rupees, 0 or more');
  }
  const prefix = String(body.invoice_prefix ?? 'INV').trim().toUpperCase();
  // Invoice numbers must stay within 16 characters: prefix + "/26-27/" + 5 digits.
  if (!/^[A-Z0-9]{1,4}$/.test(prefix)) throw new Bad('Invoice prefix must be 1 to 4 letters or digits');
  return tx(db, () => {
    for (const k of allowed) {
      if (body[k] === undefined) continue;
      db.prepare('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value')
        .run(k, k === 'invoice_prefix' ? prefix : k === 'price_floors' ? floors : String(body[k]).trim());
    }
    return getSettings(db);
  });
}

const cleanMobile = (m) => {
  const digits = String(m ?? '').replace(/\D/g, '').slice(-10);
  return digits;
};

export function upsertCustomer(db, c) {
  const mobile = cleanMobile(c?.mobile);
  if (!mobile) return null;
  if (mobile.length !== 10) throw new Bad('Mobile number must be 10 digits');
  const name = String(c.name ?? '').trim();
  const found = db.prepare('select id, name from customers where mobile = ?').get(mobile);
  if (found) {
    if (name && name !== found.name) db.prepare('update customers set name = ? where id = ?').run(name, found.id);
    return found.id;
  }
  return Number(db.prepare('insert into customers (mobile, name) values (?, ?)').run(mobile, name).lastInsertRowid);
}

function validatePayments(list) {
  return (Array.isArray(list) ? list : []).map((p) => {
    if (!METHODS.includes(p.method)) throw new Bad('Payment must be cash, UPI or card');
    const amount = toPaise(p.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new Bad('Payment amount must be more than zero');
    return { method: p.method, amount };
  });
}

// `actor` is the signed-in user making the bill; a biller is held to the discount limit. Left out, no limit applies (tests, internal use).
export function createBill(db, body, now = new Date(), actor) {
  const clientKey = String(body.client_key ?? '').trim();
  if (!clientKey) throw new Bad('Missing client_key (stops a double tap making two bills)');
  const again = db.prepare('select id from bills where client_key = ?').get(clientKey);
  if (again) return getBill(db, again.id);

  const asked = Array.isArray(body.lines) ? body.lines : [];
  // Service lines (stitching, embroidery) have no stock item; they come from a delivered order.
  const services = Array.isArray(body.service_lines) ? body.service_lines : [];
  if (!asked.length && !services.length) throw new Bad('Add at least one item to the bill');
  const orderId = body.order_id ? Number(body.order_id) : null;
  const payments = validatePayments(body.payments);

  return tx(db, () => {
    const warnings = [];
    // Merge repeats of the same item; check each against stock.
    const wanted = new Map();
    for (const l of asked) {
      const qty = Number(l.qty);
      if (!Number.isInteger(qty) || qty < 1) throw new Bad('Quantity must be a whole number, at least 1');
      wanted.set(Number(l.item_id), (wanted.get(Number(l.item_id)) ?? 0) + qty);
    }
    const lines = [];
    for (const [itemId, qty] of wanted) {
      const item = db.prepare(`select i.*, p.name, p.hsn, p.gst_rate from items i join products p on p.id = i.product_id where i.id = ?`).get(itemId);
      if (!item || !item.active) throw new Bad('An item on this bill no longer exists');
      const label = [item.name, item.size, item.colour].filter(Boolean).join(' ');
      if (item.kind === 'piece') {
        if (qty !== 1) throw new Bad(`${label} is a single piece`);
        if (item.qty < 1) throw new Bad(`${label} is already sold`);
      } else if (item.qty < qty) {
        // A shop's counts are often wrong; don't block a customer at the counter. Flag it for the owner.
        warnings.push(`${label}: stock showed ${item.qty}, sold ${qty}. Please recount.`);
      }
      lines.push({ item, itemId: item.id, qty, label, gross: item.price_paise * qty, name: item.name,
        descr: [item.size, item.colour].filter(Boolean).join(' · '), hsn: item.hsn, rate: item.gst_rate, unit: item.price_paise });
    }
    for (const sv of services) {
      const qty = Number(sv.qty ?? 1);
      const unit = toPaise(sv.price);
      const rate = Number(sv.gst_rate);
      if (!Number.isInteger(qty) || qty < 1) throw new Bad('Quantity must be a whole number, at least 1');
      if (!Number.isInteger(unit) || unit < 0) throw new Bad('Service price cannot be negative');
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Bad('GST % must be between 0 and 100');
      lines.push({ item: null, itemId: null, qty, label: String(sv.name), gross: unit * qty, name: String(sv.name),
        descr: String(sv.descr ?? ''), hsn: String(sv.hsn ?? ''), rate, unit });
    }

    const gross = lines.reduce((a, l) => a + l.gross, 0);
    const discount = toPaise(body.discount ?? 0);
    if (!Number.isInteger(discount) || discount < 0) throw new Bad('Discount cannot be negative');
    if (discount > gross) throw new Bad('Discount cannot be more than the bill');
    checkDiscount(db, actor, discount, gross);
    const shares = allocate(discount, lines.map((l) => l.gross));
    const interstate = body.interstate ? 1 : 0;

    let taxable = 0, cgst = 0, sgst = 0, igst = 0;
    lines.forEach((l, n) => {
      l.net = l.gross - shares[n];
      const { taxable: t, tax } = splitInclusive(l.net, l.rate);
      Object.assign(l, { taxable: t }, splitTax(tax, interstate));
      taxable += l.taxable; cgst += l.cgst; sgst += l.sgst; igst += l.igst;
    });
    const total = gross - discount;

    // Advances already taken against an order count towards its bill.
    const advances = orderId ? db.prepare('select coalesce(sum(amount_paise), 0) as n from payments where order_id = ? and bill_id is null').get(orderId).n : 0;
    const paid = payments.reduce((a, p) => a + p.amount, 0) + advances;
    // In an exchange, the credit note's unused value pays for part of the new bill.
    const cnId = body.credit_note_id ? Number(body.credit_note_id) : null;
    let credit = 0;
    if (cnId) {
      const cn = db.prepare('select total_paise from credit_notes where id = ?').get(cnId);
      if (!cn) throw new Bad('Credit note not found');
      const used = db.prepare('select coalesce(sum(amount_paise), 0) as n from bill_credits where credit_note_id = ?').get(cnId).n;
      credit = Math.min(cn.total_paise - used, total);
    }
    if (paid + credit > total) throw new Bad('Payments add up to more than the bill');
    const customerId = upsertCustomer(db, body.customer);
    if (paid + credit < total && !customerId) throw new Bad('Enter the customer mobile number to leave a balance due');

    const fy = financialYear(now);
    db.prepare('insert or ignore into invoice_counters (fy, next) values (?, 1)').run(fy);
    const n = db.prepare('select next from invoice_counters where fy = ?').get(fy).next;
    db.prepare('update invoice_counters set next = next + 1 where fy = ?').run(fy);
    const prefix = getSettings(db).invoice_prefix;
    const invoiceNo = `${prefix}/${fy}/${String(n).padStart(5, '0')}`;

    const billId = Number(db.prepare(`insert into bills (invoice_no, fy, share_token, client_key, customer_id, interstate,
        gross_paise, discount_paise, total_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, created_at)
        values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(invoiceNo, fy, randomUUID(), clientKey, customerId, interstate, gross, discount, total, taxable, cgst, sgst, igst,
        now.toISOString().slice(0, 19).replace('T', ' ')).lastInsertRowid);

    for (const l of lines) {
      db.prepare(`insert into bill_lines (bill_id, item_id, name, descr, hsn, gst_rate, qty, unit_paise, gross_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, unit_cost_paise)
        values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(billId, l.itemId, l.name, l.descr, l.hsn, l.rate, l.qty, l.unit, l.net, l.taxable, l.cgst, l.sgst, l.igst, l.item ? l.item.last_cost_paise : null); // work has no stock cost
      if (l.item) {
        db.prepare('update items set qty = qty - ? where id = ?').run(l.qty, l.item.id);
        db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(l.item.id, -l.qty, `Sold on ${invoiceNo}`);
      }
    }
    if (orderId) db.prepare('update payments set bill_id = ? where order_id = ? and bill_id is null').run(billId, orderId);
    if (credit > 0) db.prepare('insert into bill_credits (bill_id, credit_note_id, amount_paise) values (?,?,?)').run(billId, cnId, credit);
    for (const p of payments) {
      db.prepare('insert into payments (customer_id, bill_id, order_id, method, amount_paise, at) values (?,?,?,?,?,?)').run(customerId, billId, orderId, p.method, p.amount, stamp(now));
    }
    return { ...getBill(db, billId), warnings };
  });
}

export function getBill(db, id) {
  const bill = db.prepare('select * from bills where id = ?').get(id);
  if (!bill) throw new Bad('Bill not found');
  return withDetail(db, bill);
}

export function getBillByToken(db, token) {
  const bill = db.prepare('select * from bills where share_token = ?').get(String(token));
  if (!bill) throw new Bad('Bill not found');
  return { ...withDetail(db, bill), shop: getSettings(db) };
}

function withDetail(db, bill) {
  const lines = db.prepare(`select l.*, coalesce((select sum(qty) from credit_note_lines where bill_line_id = l.id), 0) as returned_qty
    from bill_lines l where l.bill_id = ? order by l.id`).all(bill.id);
  const credits = db.prepare(`select cn.cn_no, cn.share_token, bc.amount_paise from bill_credits bc join credit_notes cn on cn.id = bc.credit_note_id
    where bc.bill_id = ? order by bc.id`).all(bill.id);
  const creditTotal = credits.reduce((a, c) => a + c.amount_paise, 0);
  const returns = db.prepare('select cn_no, share_token, total_paise from credit_notes where bill_id = ? order by id').all(bill.id);
  const payments = db.prepare('select method, amount_paise, at from payments where bill_id = ? order by id').all(bill.id);
  const customer = bill.customer_id ? db.prepare('select id, mobile, name, state from customers where id = ?').get(bill.customer_id) : null;
  const paid = payments.reduce((a, p) => a + p.amount_paise, 0);
  return { ...bill, lines, payments, customer, credits, returns, paid_paise: paid, credit_paise: creditTotal,
    due_paise: bill.status === 'cancelled' ? 0 : bill.total_paise - paid - creditTotal };
}

export function listBills(db, q = '') {
  const like = `%${String(q).trim()}%`;
  return db.prepare(`select b.id, b.invoice_no, b.total_paise, b.status, b.created_at, b.share_token, c.name as customer_name, c.mobile,
      coalesce((select sum(amount_paise) from payments where bill_id = b.id), 0)
        + coalesce((select sum(amount_paise) from bill_credits where bill_id = b.id), 0) as paid_paise,
      coalesce((select sum(total_paise) from credit_notes where bill_id = b.id), 0) as returned_paise
      from bills b left join customers c on c.id = b.customer_id
      where b.invoice_no like ? or c.name like ? or c.mobile like ? order by b.id desc limit 50`).all(like, like, like);
}

export function cancelBill(db, id, body) {
  const reason = String(body.reason ?? '').trim();
  if (!reason) throw new Bad('Say why this bill is being cancelled');
  return tx(db, () => {
    const bill = db.prepare('select * from bills where id = ?').get(id);
    if (!bill) throw new Bad('Bill not found');
    if (bill.status === 'cancelled') throw new Bad('This bill is already cancelled');
    // Goods already came back through a credit note; cancelling too would restock them twice.
    if (db.prepare('select 1 from credit_notes where bill_id = ?').get(id)) throw new Bad('This bill has returns against it, so it cannot be cancelled. The credit notes already reverse the sale.');
    db.prepare("update bills set status = 'cancelled', cancel_reason = ? where id = ?").run(reason, id);
    // Put the goods back. Money already paid stays with the customer as credit, to refund or use later.
    for (const l of db.prepare('select item_id, qty from bill_lines where bill_id = ?').all(id)) {
      db.prepare('update items set qty = qty + ? where id = ?').run(l.qty, l.item_id);
      db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(l.item_id, l.qty, `Cancelled ${bill.invoice_no}`);
    }
    return getBill(db, id);
  });
}

// Balance = what active bills add up to, minus everything the customer has paid. Negative means they are ahead.
const balanceSql = `
  coalesce((select sum(total_paise) from bills where customer_id = c.id and status = 'active'), 0)
  - coalesce((select sum(total_paise) from credit_notes where customer_id = c.id), 0)
  - coalesce((select sum(amount_paise) from payments where customer_id = c.id), 0)
  + coalesce((select sum(amount_paise) from refunds where customer_id = c.id), 0)`;

// Totals across all customers, as of now: what customers owe, and what the shop holds for them as advance or store credit.
export function receivableTotals(db) {
  const r = db.prepare(`select coalesce(sum(case when bal > 0 then bal else 0 end), 0) as owed, coalesce(sum(case when bal < 0 then -bal else 0 end), 0) as held,
      coalesce(sum(case when bal > 0 then 1 else 0 end), 0) as owing, coalesce(sum(case when bal < 0 then 1 else 0 end), 0) as holding
    from (select ${balanceSql} as bal from customers c)`).get();
  return { customers_owe_paise: r.owed, customers_owing: r.owing, held_for_customers_paise: r.held, customers_holding: r.holding };
}

export function customerBalance(db, customerId) {
  return db.prepare(`select ${balanceSql} as n from customers c where c.id = ?`).get(customerId)?.n ?? 0;
}

export function listCustomers(db, q = '') {
  const like = `%${q.trim()}%`;
  return db.prepare(`select c.id, c.mobile, c.name, ${balanceSql} as balance_paise from customers c
      where c.mobile like ? or c.name like ? order by balance_paise desc, c.name limit 100`).all(like, like);
}

export function findCustomer(db, mobile) {
  const m = cleanMobile(mobile);
  return db.prepare(`select c.id, c.mobile, c.name, ${balanceSql} as balance_paise from customers c where c.mobile = ?`).get(m) ?? null;
}

// Money received from a customer: settles what they owe, or sits as an advance if they owe nothing.
export function receivePayment(db, customerId, body, now = new Date()) {
  const [p] = validatePayments([body]);
  if (!db.prepare('select id from customers where id = ?').get(customerId)) throw new Bad('Customer not found');
  return tx(db, () => {
    // Settle the oldest unpaid bills first; whatever is left over is kept as an advance.
    let left = p.amount;
    const open = db.prepare(`select b.id, b.total_paise - coalesce((select sum(amount_paise) from payments where bill_id = b.id), 0)
        - coalesce((select sum(amount_paise) from bill_credits where bill_id = b.id), 0) as due
      from bills b where b.customer_id = ? and b.status = 'active' order by b.id`).all(customerId);
    for (const bill of open) {
      if (left <= 0) break;
      const part = Math.min(bill.due, left);
      if (part <= 0) continue;
      db.prepare('insert into payments (customer_id, bill_id, method, amount_paise, at) values (?,?,?,?,?)').run(customerId, bill.id, p.method, part, stamp(now));
      left -= part;
    }
    if (left > 0) db.prepare('insert into payments (customer_id, bill_id, method, amount_paise, at) values (?,?,?,?,?)').run(customerId, null, p.method, left, stamp(now));
    return db.prepare(`select c.id, c.mobile, c.name, ${balanceSql} as balance_paise from customers c where c.id = ?`).get(customerId);
  });
}
