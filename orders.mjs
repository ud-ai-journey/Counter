import { tx } from './dbcore.mjs';
import { toPaise, todayIST, stamp } from './money.mjs';
import { serviceRate } from './taxes.mjs';
import { Bad, createBill, getBill, getSettings, upsertCustomer } from './billing.mjs';

const FLOW = ['received', 'cutting', 'stitching', 'ready']; // delivered is reached only by delivering (which bills)
const KINDS = ['stitching', 'embroidery', 'alteration', 'other'];
const METHODS = ['cash', 'upi', 'card'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validatePayments(list) {
  return (Array.isArray(list) ? list : []).map((p) => {
    if (!METHODS.includes(p.method)) throw new Bad('Payment must be cash, UPI or card');
    const amount = toPaise(p.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new Bad('Payment amount must be more than zero');
    return { method: p.method, amount };
  });
}

function cleanMeasurements(m) {
  const out = {};
  for (const [k, v] of Object.entries(m && typeof m === 'object' ? m : {})) {
    const key = String(k).trim().slice(0, 30), val = String(v ?? '').trim().slice(0, 20);
    if (key && val) out[key] = val;
    if (Object.keys(out).length >= 30) break;
  }
  return out;
}

const paidFor = (db, orderId) => db.prepare('select coalesce(sum(amount_paise), 0) as n from payments where order_id = ?').get(orderId).n;

function nextOrderNo(db) {
  const n = Number(db.prepare("select value from settings where key = 'next_order'").get().value);
  db.prepare("update settings set value = ? where key = 'next_order'").run(String(n + 1));
  return `ST-${String(n).padStart(4, '0')}`;
}

// `actor` is the signed-in user taking the order. A biller's work is always taxed at the shop's rate; only an admin can choose another. Left out (tests, internal use), no rule applies.
const restricted = (actor) => !!actor && actor.role !== 'admin';
export function createOrder(db, body, now = new Date(), actor) {
  const clientKey = String(body.client_key ?? '').trim();
  if (!clientKey) throw new Bad('Missing client_key (stops a double tap saving twice)');
  const again = db.prepare('select id from orders where client_key = ?').get(clientKey);
  if (again) return getOrder(db, again.id);

  const today = todayIST(now);
  const dueDate = String(body.due_date ?? '');
  if (!DATE.test(dueDate)) throw new Bad('Enter the delivery date');
  if (dueDate < today) throw new Bad('Delivery date cannot be in the past');
  const trial = body.trial_date ? String(body.trial_date) : null;
  if (trial && (!DATE.test(trial) || trial > dueDate)) throw new Bad('Trial date must be on or before the delivery date');
  const material = body.material === 'shop' ? 'shop' : 'customer';
  const asked = Array.isArray(body.lines) ? body.lines : [];
  if (!asked.length) throw new Bad('Add at least one garment');
  const payments = validatePayments(body.payments);
  

  return tx(db, () => {
    const customerId = upsertCustomer(db, body.customer);
    if (!customerId) throw new Bad('Enter the customer mobile number');
    const lines = asked.map((l) => {
      const kind = KINDS.includes(l.kind) ? l.kind : 'stitching';
      const garment = String(l.garment ?? '').trim().slice(0, 40);
      if (!garment) throw new Bad('Choose what is being made (blouse, kurti, …)');
      const qty = Number(l.qty ?? 1);
      if (!Number.isInteger(qty) || qty < 1) throw new Bad('Quantity must be a whole number, at least 1');
      const price = toPaise(l.price);
      if (!Number.isInteger(price) || price <= 0) throw new Bad(`Enter the price for ${garment}`);
      // The page never sends a GST rate for work; a hand-made request from a biller cannot pick a lower one than the shop's rate.
      const rate = restricted(actor) || l.gst_rate === undefined || l.gst_rate === '' ? serviceRate(db, kind).gst_rate : Number(l.gst_rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Bad('GST % must be between 0 and 100');
      return { kind, garment, descr: String(l.descr ?? '').trim().slice(0, 200), qty, price, rate, measurements: cleanMeasurements(l.measurements) };
    });
    const total = lines.reduce((a, l) => a + l.price * l.qty, 0);
    const advance = payments.reduce((a, p) => a + p.amount, 0);
    if (advance > total) throw new Bad('The advance is more than the order total');

    const orderNo = nextOrderNo(db);
    const id = Number(db.prepare(`insert into orders (order_no, client_key, customer_id, tailor, trial_date, due_date, material, notes, total_paise, created_at)
      values (?,?,?,?,?,?,?,?,?,?)`)
      .run(orderNo, clientKey, customerId, String(body.tailor ?? '').trim().slice(0, 40), trial, dueDate, material,
        String(body.notes ?? '').trim().slice(0, 500), total, now.toISOString().slice(0, 19).replace('T', ' ')).lastInsertRowid);
    for (const l of lines) {
      db.prepare('insert into order_lines (order_id, kind, garment, descr, qty, price_paise, gst_rate, measurements) values (?,?,?,?,?,?,?,?)')
        .run(id, l.kind, l.garment, l.descr, l.qty, l.price, l.rate, JSON.stringify(l.measurements));
    }
    db.prepare('insert into order_events (order_id, status) values (?,?)').run(id, 'received');
    for (const p of payments) {
      db.prepare('insert into payments (customer_id, bill_id, order_id, method, amount_paise, at) values (?,?,?,?,?,?)').run(customerId, null, id, p.method, p.amount, stamp(now));
    }
    return getOrder(db, id);
  });
}

export function getOrder(db, id) {
  const o = db.prepare(`select o.*, c.name as customer_name, c.mobile from orders o join customers c on c.id = o.customer_id where o.id = ?`).get(id);
  if (!o) throw new Bad('Order not found');
  const lines = db.prepare('select * from order_lines where order_id = ? order by id').all(id)
    .map((l) => ({ ...l, measurements: JSON.parse(l.measurements) }));
  const events = db.prepare('select status, at from order_events where order_id = ? order by id').all(id);
  const paid = paidFor(db, id);
  const bill = o.bill_id ? db.prepare('select id, invoice_no, share_token from bills where id = ?').get(o.bill_id) : null;
  // Once delivered, what is still owed is whatever the invoice says (after a discount at delivery, or a return); before that, the order total less advances.
  const owed = o.status === 'cancelled' ? 0 : o.status === 'delivered' && o.bill_id ? getBill(db, o.bill_id).due_paise : o.total_paise - paid;
  return { ...o, lines, events, paid_paise: paid, balance_paise: owed, bill };
}

export function listOrders(db, { scope = 'active', q = '' } = {}, now = new Date()) {
  const like = `%${String(q).trim()}%`;
  const today = todayIST(now);
  const where = scope === 'done' ? "o.status in ('delivered','cancelled')" : "o.status not in ('delivered','cancelled')";
  const rows = db.prepare(`select o.id, o.order_no, o.status, o.tailor, o.due_date, o.trial_date, o.total_paise, c.name as customer_name, c.mobile,
      (select group_concat(garment || ' ×' || qty, ', ') from order_lines where order_id = o.id) as summary,
      (select coalesce(sum(amount_paise), 0) from payments where order_id = o.id) as paid_paise,
      (select b.total_paise - coalesce((select sum(amount_paise) from payments where bill_id = b.id), 0)
                            - coalesce((select sum(amount_paise) from bill_credits where bill_id = b.id), 0) from bills b where b.id = o.bill_id) as bill_due
      from orders o join customers c on c.id = o.customer_id
      where ${where} and (o.order_no like ? or c.name like ? or c.mobile like ?)
      order by ${scope === 'done' ? 'o.id desc' : 'o.due_date asc, o.id'} limit 100`).all(like, like, like);
  return rows.map(({ bill_due, ...r }) => ({ ...r, overdue: scope !== 'done' && r.due_date < today,
    balance_paise: r.status === 'cancelled' ? 0 : r.status === 'delivered' && bill_due !== null ? bill_due : r.total_paise - r.paid_paise }));
}

function mustBeOpen(o) {
  if (!o) throw new Bad('Order not found');
  if (o.status === 'delivered') throw new Bad('This order is already delivered');
  if (o.status === 'cancelled') throw new Bad('This order is cancelled');
}

export function setStatus(db, id, body) {
  const status = String(body.status ?? '');
  if (!FLOW.includes(status)) throw new Bad(status === 'delivered' ? 'Use Deliver to hand over an order; that makes the invoice' : 'Unknown status');
  return tx(db, () => {
    const o = db.prepare('select * from orders where id = ?').get(id);
    mustBeOpen(o);
    if (body.tailor !== undefined) db.prepare('update orders set tailor = ? where id = ?').run(String(body.tailor).trim().slice(0, 40), id);
    if (o.status !== status) {
      db.prepare('update orders set status = ? where id = ?').run(status, id);
      db.prepare('insert into order_events (order_id, status) values (?,?)').run(id, status);
    }
    return getOrder(db, id);
  });
}

export function updateOrder(db, id, body, now = new Date()) {
  const o = db.prepare('select * from orders where id = ?').get(id);
  mustBeOpen(o);
  const due = body.due_date === undefined ? o.due_date : String(body.due_date);
  const trial = body.trial_date === undefined ? o.trial_date : (body.trial_date ? String(body.trial_date) : null);
  if (!DATE.test(due) || due < todayIST(now)) throw new Bad('Delivery date cannot be in the past');
  if (trial && (!DATE.test(trial) || trial > due)) throw new Bad('Trial date must be on or before the delivery date');
  db.prepare('update orders set due_date = ?, trial_date = ?, tailor = ?, notes = ? where id = ?')
    .run(due, trial, String(body.tailor ?? o.tailor).trim().slice(0, 40), String(body.notes ?? o.notes).trim().slice(0, 500), id);
  return getOrder(db, id);
}

export function addAdvance(db, id, body, now = new Date()) {
  const [p] = validatePayments([body]);
  return tx(db, () => {
    const o = db.prepare('select * from orders where id = ?').get(id);
    mustBeOpen(o);
    if (p.amount > o.total_paise - paidFor(db, id)) throw new Bad('That is more than the balance on this order');
    db.prepare('insert into payments (customer_id, bill_id, order_id, method, amount_paise, at) values (?,?,?,?,?,?)').run(o.customer_id, null, id, p.method, p.amount, stamp(now));
    return getOrder(db, id);
  });
}

// Handing over makes the tax invoice, in the same numbered series as product bills. Advances are deducted.
export function deliverOrder(db, id, body, now = new Date()) {
  return tx(db, () => {
    const o = db.prepare('select * from orders where id = ?').get(id);
    if (!o) throw new Bad('Order not found');
    if (o.status === 'delivered') return getOrder(db, id);
    if (o.status === 'cancelled') throw new Bad('This order is cancelled');
    if (o.status !== 'ready') throw new Bad('Mark the order Ready before delivering it');
    const c = db.prepare('select mobile, name from customers where id = ?').get(o.customer_id);
    const settings = getSettings(db);
    const lines = db.prepare('select * from order_lines where order_id = ? order by id').all(id);
    const bill = createBill(db, {
      client_key: `order-${id}`, order_id: id, customer: c, discount: body.discount ?? 0, interstate: body.interstate, payments: body.payments,
      service_lines: lines.map((l) => ({
        name: `${l.garment} ${l.kind}`, descr: [l.descr, o.order_no].filter(Boolean).join(' · '), hsn: serviceRate(db, l.kind).sac || settings.service_hsn,
        qty: l.qty, price: l.price_paise / 100, gst_rate: l.gst_rate })),
    }, now);
    db.prepare("update orders set status = 'delivered', bill_id = ? where id = ?").run(bill.id, id);
    db.prepare("insert into order_events (order_id, status) values (?, 'delivered')").run(id);
    return getOrder(db, id);
  });
}

export function cancelOrder(db, id, body) {
  const reason = String(body.reason ?? '').trim();
  if (!reason) throw new Bad('Say why this order is being cancelled');
  return tx(db, () => {
    const o = db.prepare('select * from orders where id = ?').get(id);
    mustBeOpen(o);
    // Any advance stays with the customer as credit; refund it, or use it on another bill.
    db.prepare("update orders set status = 'cancelled', cancel_reason = ? where id = ?").run(reason, id);
    db.prepare("insert into order_events (order_id, status) values (?, 'cancelled')").run(id);
    return getOrder(db, id);
  });
}

// A returning customer's most recent measurements for the same kind of garment.
export function lastMeasurements(db, customerId, garment) {
  const row = db.prepare(`select l.measurements from order_lines l join orders o on o.id = l.order_id
    where o.customer_id = ? and lower(l.garment) = lower(?) and o.status != 'cancelled' and l.measurements != '{}'
    order by o.id desc, l.id desc limit 1`).get(customerId, String(garment));
  return row ? JSON.parse(row.measurements) : null;
}
