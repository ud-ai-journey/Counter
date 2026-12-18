const randomUUID = () => crypto.randomUUID();
import { tx } from './dbcore.mjs';
import { checkRefund } from './limits.mjs';
import { toPaise, splitInclusive, splitTax, financialYear, todayIST, stamp } from './money.mjs';
import { Bad, createBill, getBill, getSettings, customerBalance } from './billing.mjs';

const METHODS = ['cash', 'upi', 'card'];
const rupees = (p) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (rows, key) => rows.reduce((a, r) => a + r[key], 0);

function validateRefunds(list) {
  return (Array.isArray(list) ? list : []).map((p) => {
    if (!METHODS.includes(p.method)) throw new Bad('Refund must be cash, UPI or card');
    const amount = toPaise(p.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new Bad('Refund amount must be more than zero');
    return { method: p.method, amount };
  });
}

const billDue = (db, billId) => db.prepare(`select b.total_paise
    - coalesce((select sum(amount_paise) from payments where bill_id = b.id), 0)
    - coalesce((select sum(amount_paise) from bill_credits where bill_id = b.id), 0) as due from bills b where b.id = ?`).get(billId).due;

// Writes the credit note, puts resalable goods back in stock, and uses the credit against what the customer still owes on the bill.
function buildCreditNote(db, body, now) {
  const bill = db.prepare('select * from bills where id = ?').get(Number(body.bill_id));
  if (!bill) throw new Bad('Bill not found');
  if (bill.status === 'cancelled') throw new Bad('This bill is cancelled');
  const reason = String(body.reason ?? '').trim();
  if (!reason) throw new Bad('Say why the goods are being returned');

  const days = Number(getSettings(db).return_days);
  const billDay = todayIST(new Date(bill.created_at.replace(' ', 'T') + 'Z'));
  const age = Math.round((new Date(todayIST(now)) - new Date(billDay)) / 86400000);
  if (age > days && body.late_ok !== true) throw new Bad(`This bill is ${age} days old and the return period is ${days} days.`);

  const asked = Array.isArray(body.lines) ? body.lines : [];
  if (!asked.length) throw new Bad('Choose what is being returned');
  const seen = new Set();
  const lines = asked.map((a) => {
    const row = db.prepare('select * from bill_lines where id = ? and bill_id = ?').get(Number(a.bill_line_id), bill.id);
    if (!row) throw new Bad('An item chosen is not on this bill');
    if (seen.has(row.id)) throw new Bad('The same item is listed twice');
    seen.add(row.id);
    if (row.item_id === null) throw new Bad('Stitching and embroidery work cannot be returned');
    const qty = Number(a.qty);
    if (!Number.isInteger(qty) || qty < 1) throw new Bad('Return quantity must be a whole number, at least 1');
    const done = db.prepare('select coalesce(sum(qty), 0) as q, coalesce(sum(amount_paise), 0) as a from credit_note_lines where bill_line_id = ?').get(row.id);
    const left = row.qty - done.q;
    if (qty > left) throw new Bad(left === 0 ? `${row.name} has already been fully returned` : `Only ${left} of ${row.name} can still be returned`);
    // What the customer paid for these pieces (after their share of any discount). The last piece takes the remainder, so paise are never lost.
    const amount = qty === left ? row.gross_paise - done.a : Math.round((row.gross_paise * qty) / row.qty);
    const { taxable, tax } = splitInclusive(amount, row.gst_rate);
    return { row, qty, amount, taxable, ...splitTax(tax, bill.interstate), condition: a.condition === 'damaged' ? 'damaged' : 'resalable' };
  });

  const fy = financialYear(now);
  const counter = `cn:${fy}`;
  db.prepare('insert or ignore into invoice_counters (fy, next) values (?, 1)').run(counter);
  const n = db.prepare('select next from invoice_counters where fy = ?').get(counter).next;
  db.prepare('update invoice_counters set next = next + 1 where fy = ?').run(counter);
  const cnNo = `CN/${fy}/${String(n).padStart(5, '0')}`;

  const total = lines.reduce((a, l) => a + l.amount, 0);
  const cnId = Number(db.prepare(`insert into credit_notes (cn_no, fy, share_token, client_key, bill_id, customer_id, reason,
      taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, created_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(cnNo, fy, randomUUID(), String(body.client_key), bill.id, bill.customer_id, reason, sum(lines, 'taxable'), sum(lines, 'cgst'),
      sum(lines, 'sgst'), sum(lines, 'igst'), total, now.toISOString().slice(0, 19).replace('T', ' ')).lastInsertRowid);

  for (const l of lines) {
    db.prepare(`insert into credit_note_lines (credit_note_id, bill_line_id, item_id, name, descr, hsn, gst_rate, qty, amount_paise,
        taxable_paise, cgst_paise, sgst_paise, igst_paise, condition) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(cnId, l.row.id, l.row.item_id, l.row.name, l.row.descr, l.row.hsn, l.row.gst_rate, l.qty, l.amount, l.taxable, l.cgst, l.sgst, l.igst, l.condition);
    if (l.condition === 'resalable') {
      const item = db.prepare('select kind, qty from items where id = ?').get(l.row.item_id);
      if (item.kind === 'piece' && item.qty + l.qty > 1) throw new Bad(`${l.row.name} is already back in stock`);
      db.prepare('update items set qty = qty + ? where id = ?').run(l.qty, l.row.item_id);
      db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(l.row.item_id, l.qty, `Returned on ${cnNo}`);
    }
  }
  // First, the credit clears anything still owed on this bill. Only the rest can go back to the customer.
  const use = Math.min(total, Math.max(0, billDue(db, bill.id)));
  if (use > 0) db.prepare('insert into bill_credits (bill_id, credit_note_id, amount_paise) values (?,?,?)').run(bill.id, cnId, use);
  return cnId;
}

// Pays money back. A customer with an account may leave the rest as store credit; a walk-in has no account, so all of it goes now.
function recordRefunds(db, cnId, refundsIn, now, actor) {
  const refunds = validateRefunds(refundsIn);
  const cn = db.prepare('select * from credit_notes where id = ?').get(cnId);
  const used = db.prepare('select coalesce(sum(amount_paise), 0) as n from bill_credits where credit_note_id = ?').get(cnId).n;
  const open = cn.total_paise - used;
  const asked = sum(refunds, 'amount');
  if (cn.customer_id) {
    const cap = Math.min(open, Math.max(0, -customerBalance(db, cn.customer_id)));
    if (asked > cap) throw new Bad(`At most ${rupees(cap)} can be refunded now. The rest of the credit settles what the customer owes.`);
  } else if (asked !== open) {
    throw new Bad(`No customer is recorded on this bill, so the full ${rupees(open)} must be refunded now.`);
  }
  checkRefund(db, actor, asked, now); // a biller's cap on money handed back, per return and per day
  for (const r of refunds) {
    db.prepare('insert into refunds (customer_id, credit_note_id, method, amount_paise, at) values (?,?,?,?,?)').run(cn.customer_id, cnId, r.method, r.amount, stamp(now));
  }
}

export function createReturn(db, body, now = new Date(), actor) {
  const key = String(body.client_key ?? '').trim();
  if (!key) throw new Bad('Missing client_key (stops a double tap saving twice)');
  const again = db.prepare('select id from credit_notes where client_key = ?').get(key);
  if (again) return getCreditNote(db, again.id);
  return tx(db, () => {
    const cnId = buildCreditNote(db, { ...body, client_key: key }, now);
    recordRefunds(db, cnId, body.refunds, now, actor);
    return getCreditNote(db, cnId);
  });
}

// Return and new sale in one go. The credit pays for the new items; the customer pays any difference, or gets the leftover back.
export function createExchange(db, body, now = new Date(), actor) {
  const key = String(body.client_key ?? '').trim();
  if (!key) throw new Bad('Missing client_key (stops a double tap saving twice)');
  const again = db.prepare('select id from credit_notes where client_key = ?').get(key);
  if (again) {
    const cn = getCreditNote(db, again.id);
    const sale = db.prepare('select id from bills where client_key = ?').get(`${key}:sale`);
    return { credit_note: cn, bill: sale ? getBill(db, sale.id) : null };
  }
  return tx(db, () => {
    const original = db.prepare('select c.mobile, c.name from bills b left join customers c on c.id = b.customer_id where b.id = ?').get(Number(body.bill_id));
    const cnId = buildCreditNote(db, { ...body, client_key: key }, now);
    const { service_lines, order_id, ...sale } = body.new_bill ?? {}; // an exchange sells shop items only; work lines and order advances come only from delivering an order
    const bill = createBill(db, {
      ...sale, client_key: `${key}:sale`, credit_note_id: cnId,
      customer: original?.mobile ? { mobile: original.mobile, name: original.name } : sale.customer,
    }, now, actor);
    recordRefunds(db, cnId, body.refunds, now, actor);
    return { credit_note: getCreditNote(db, cnId), bill };
  });
}

export function getCreditNote(db, id) {
  const cn = db.prepare(`select cn.*, b.invoice_no, b.interstate, c.name as customer_name, c.mobile from credit_notes cn
    join bills b on b.id = cn.bill_id left join customers c on c.id = cn.customer_id where cn.id = ?`).get(id);
  if (!cn) throw new Bad('Credit note not found');
  const lines = db.prepare('select * from credit_note_lines where credit_note_id = ? order by id').all(id);
  const refunds = db.prepare('select method, amount_paise, at from refunds where credit_note_id = ? order by id').all(id);
  const applied = db.prepare(`select b.invoice_no, bc.amount_paise from bill_credits bc join bills b on b.id = bc.bill_id where bc.credit_note_id = ? order by bc.id`).all(id);
  return { ...cn, lines, refunds, applied,
    store_credit_paise: cn.total_paise - sum(applied, 'amount_paise') - sum(refunds, 'amount_paise') };
}

export function getCreditNoteByToken(db, token) {
  const row = db.prepare('select id from credit_notes where share_token = ?').get(String(token));
  if (!row) throw new Bad('Credit note not found');
  return { ...getCreditNote(db, row.id), shop: getSettings(db) };
}

export function listCreditNotes(db) {
  return db.prepare(`select cn.id, cn.cn_no, cn.total_paise, cn.reason, cn.created_at, cn.share_token, b.invoice_no, c.name as customer_name
    from credit_notes cn join bills b on b.id = cn.bill_id left join customers c on c.id = cn.customer_id order by cn.id desc limit 50`).all();
}
