import { tx } from './dbcore.mjs';
import { toPaise, stamp } from './money.mjs';
import { Bad } from './billing.mjs';

const METHODS = ['cash', 'upi', 'card', 'bank'];
// A supplier's printed total may differ from our sum by rounding or small freight. Beyond this it is probably a typo.
const MAX_ADJUSTMENT_PAISE = 10000; // ₹100

const payableSql = `
  coalesce((select sum(total_paise) from purchases where supplier_id = s.id and status = 'active'), 0)
  - coalesce((select sum(amount_paise) from supplier_payments where supplier_id = s.id), 0)`;

const today = (now) => new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })).toLocaleDateString('en-CA');

function validatePayments(list) {
  return (Array.isArray(list) ? list : []).map((p) => {
    if (!METHODS.includes(p.method)) throw new Bad('Payment must be cash, UPI, card or bank transfer');
    const amount = toPaise(p.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new Bad('Payment amount must be more than zero');
    return { method: p.method, amount };
  });
}

// What the shop owes suppliers, as of now.
export function payableTotals(db) {
  const r = db.prepare(`select coalesce(sum(case when p > 0 then p else 0 end), 0) as owed, coalesce(sum(case when p > 0 then 1 else 0 end), 0) as n
    from (select ${payableSql} as p from suppliers s)`).get();
  return { owed_to_suppliers_paise: r.owed, suppliers_owed: r.n };
}

export function createSupplier(db, body) {
  const name = String(body.name ?? '').trim();
  if (!name) throw new Bad('Supplier name is required');
  if (db.prepare('select 1 from suppliers where name = ?').get(name)) throw new Bad('A supplier with this name already exists');
  const phone = String(body.phone ?? '').replace(/\D/g, '').slice(-10);
  const id = Number(db.prepare('insert into suppliers (name, phone, gstin) values (?,?,?)')
    .run(name, phone, String(body.gstin ?? '').trim().toUpperCase()).lastInsertRowid);
  return getSupplier(db, id);
}

export function getSupplier(db, id) {
  return db.prepare(`select s.id, s.name, s.phone, s.gstin, ${payableSql} as payable_paise from suppliers s where s.id = ?`).get(id);
}

export function listSuppliers(db, q = '') {
  const like = `%${q.trim()}%`;
  return db.prepare(`select s.id, s.name, s.phone, s.gstin, ${payableSql} as payable_paise from suppliers s
    where s.name like ? or s.phone like ? order by payable_paise desc, s.name limit 200`).all(like, like);
}

export function createPurchase(db, body, now = new Date()) {
  const clientKey = String(body.client_key ?? '').trim();
  if (!clientKey) throw new Bad('Missing client_key (stops a double tap saving twice)');
  const again = db.prepare('select id from purchases where client_key = ?').get(clientKey);
  if (again) return getPurchase(db, again.id);

  const supplierId = Number(body.supplier_id);
  if (!db.prepare('select 1 from suppliers where id = ?').get(supplierId)) throw new Bad('Choose a supplier');
  const billNo = String(body.bill_no ?? '').trim();
  if (!billNo) throw new Bad("Enter the supplier's bill number");
  if (db.prepare('select 1 from purchases where supplier_id = ? and bill_no = ?').get(supplierId, billNo)) {
    throw new Bad('This supplier bill number is already entered');
  }
  const billDate = String(body.bill_date || today(now));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate)) throw new Bad('Bill date must look like 2026-12-16');
  const asked = Array.isArray(body.lines) ? body.lines : [];
  if (!asked.length) throw new Bad('Add at least one item received');
  const payments = validatePayments(body.payments);

  return tx(db, () => {
    const warnings = [];
    const lines = asked.map((l) => {
      const item = db.prepare('select i.*, p.name, p.gst_rate as product_rate from items i join products p on p.id = i.product_id where i.id = ?').get(Number(l.item_id));
      if (!item) throw new Bad('An item on this bill no longer exists');
      const qty = Number(l.qty);
      if (!Number.isInteger(qty) || qty < 1) throw new Bad('Quantity must be a whole number, at least 1');
      const cost = toPaise(l.cost);
      if (!Number.isInteger(cost) || cost < 0) throw new Bad('Cost cannot be negative');
      const rate = l.gst_rate === undefined || l.gst_rate === '' ? item.product_rate : Number(l.gst_rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Bad('GST % must be between 0 and 100');
      const taxable = qty * cost;
      const gst = Math.round((taxable * rate) / 100);
      return { item, qty, cost, rate, taxable, gst, label: [item.name, item.size, item.colour].filter(Boolean).join(' ') };
    });

    const taxable = lines.reduce((a, l) => a + l.taxable, 0);
    const gst = lines.reduce((a, l) => a + l.gst, 0);
    const computed = taxable + gst;
    const printed = body.bill_total === undefined || body.bill_total === '' || body.bill_total === null ? computed : toPaise(body.bill_total);
    if (!Number.isInteger(printed) || printed < 0) throw new Bad('Bill total cannot be negative');
    const adjustment = printed - computed;
    if (Math.abs(adjustment) > MAX_ADJUSTMENT_PAISE) {
      throw new Bad(`The items add up to ₹${(computed / 100).toFixed(2)} but the supplier's bill says ₹${(printed / 100).toFixed(2)}. Check the quantities and costs, or a missing item.`);
    }
    if (adjustment !== 0) warnings.push(`Bill total differs from the items by ₹${(adjustment / 100).toFixed(2)}; recorded as an adjustment.`);

    const paid = payments.reduce((a, p) => a + p.amount, 0);
    if (paid > printed) throw new Bad('Payments add up to more than the supplier bill');

    const purchaseId = Number(db.prepare(`insert into purchases (supplier_id, bill_no, bill_date, client_key, taxable_paise, gst_paise, adjustment_paise, total_paise)
      values (?,?,?,?,?,?,?,?)`).run(supplierId, billNo, billDate, clientKey, taxable, gst, adjustment, printed).lastInsertRowid);

    const supplier = db.prepare('select name from suppliers where id = ?').get(supplierId).name;
    for (const l of lines) {
      // Read stock fresh: the same piece twice on one bill must fail the second time.
      const current = db.prepare('select kind, qty from items where id = ?').get(l.item.id);
      if (current.kind === 'piece') {
        if (l.qty !== 1) throw new Bad(`${l.label} is a single piece; quantity must be 1`);
        if (current.qty !== 0) throw new Bad(`${l.label} is already in stock. If it is a new piece, add it as a new product.`);
      }
      db.prepare('insert into purchase_lines (purchase_id, item_id, qty, cost_paise, gst_rate, taxable_paise, gst_paise) values (?,?,?,?,?,?,?)')
        .run(purchaseId, l.item.id, l.qty, l.cost, l.rate, l.taxable, l.gst);
      db.prepare('update items set qty = qty + ?, last_cost_paise = ? where id = ?').run(l.qty, l.cost, l.item.id);
      db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(l.item.id, l.qty, `Received from ${supplier}, bill ${billNo}`);
    }
    for (const p of payments) {
      db.prepare('insert into supplier_payments (supplier_id, purchase_id, method, amount_paise, at) values (?,?,?,?,?)').run(supplierId, purchaseId, p.method, p.amount, stamp(now));
    }
    return { ...getPurchase(db, purchaseId), warnings };
  });
}

export function getPurchase(db, id) {
  const p = db.prepare(`select pu.*, s.name as supplier_name from purchases pu join suppliers s on s.id = pu.supplier_id where pu.id = ?`).get(id);
  if (!p) throw new Bad('Purchase not found');
  const lines = db.prepare(`select l.*, pr.name, i.size, i.colour, i.barcode from purchase_lines l
    join items i on i.id = l.item_id join products pr on pr.id = i.product_id where l.purchase_id = ? order by l.id`).all(id);
  const paid = db.prepare('select coalesce(sum(amount_paise), 0) as n from supplier_payments where purchase_id = ?').get(id).n;
  const files = db.prepare('select id, mime, size, name from purchase_files where purchase_id = ? order by id').all(id).map((f) => ({ ...f }));
  return { ...p, lines, files, paid_paise: paid, due_paise: p.status === 'cancelled' ? 0 : p.total_paise - paid };
}

export function listPurchases(db) {
  return db.prepare(`select pu.id, pu.bill_no, pu.bill_date, pu.total_paise, pu.status, s.name as supplier_name,
    coalesce((select sum(amount_paise) from supplier_payments where purchase_id = pu.id), 0) as paid_paise,
    (select count(*) from purchase_files where purchase_id = pu.id) as file_count
    from purchases pu join suppliers s on s.id = pu.supplier_id order by pu.id desc limit 50`).all();
}

export function cancelPurchase(db, id, body) {
  const reason = String(body.reason ?? '').trim();
  if (!reason) throw new Bad('Say why this purchase is being cancelled');
  return tx(db, () => {
    const p = db.prepare('select * from purchases where id = ?').get(id);
    if (!p) throw new Bad('Purchase not found');
    if (p.status === 'cancelled') throw new Bad('This purchase is already cancelled');
    for (const l of db.prepare('select item_id, qty from purchase_lines where purchase_id = ?').all(id)) {
      const item = db.prepare('select i.qty, pr.name from items i join products pr on pr.id = i.product_id where i.id = ?').get(l.item_id);
      // Some of it may already be sold; stock must not go below zero.
      if (item.qty < l.qty) throw new Bad(`Cannot cancel: ${item.name} has only ${item.qty} left but ${l.qty} came in on this bill. Some has been sold.`);
      db.prepare('update items set qty = qty - ? where id = ?').run(l.qty, l.item_id);
      db.prepare('insert into stock_moves (item_id, delta, reason) values (?,?,?)').run(l.item_id, -l.qty, `Purchase ${p.bill_no} cancelled`);
    }
    db.prepare("update purchases set status = 'cancelled', cancel_reason = ? where id = ?").run(reason, id);
    return getPurchase(db, id);
  });
}

// Money paid to a supplier: settles their oldest unpaid bills first; any extra stays as an advance.
export function paySupplier(db, supplierId, body, now = new Date()) {
  const [p] = validatePayments([body]);
  if (!db.prepare('select 1 from suppliers where id = ?').get(supplierId)) throw new Bad('Supplier not found');
  return tx(db, () => {
    let left = p.amount;
    const open = db.prepare(`select pu.id, pu.total_paise - coalesce((select sum(amount_paise) from supplier_payments where purchase_id = pu.id), 0) as due
      from purchases pu where pu.supplier_id = ? and pu.status = 'active' order by pu.id`).all(supplierId);
    for (const bill of open) {
      if (left <= 0) break;
      const part = Math.min(bill.due, left);
      if (part <= 0) continue;
      db.prepare('insert into supplier_payments (supplier_id, purchase_id, method, amount_paise, at) values (?,?,?,?,?)').run(supplierId, bill.id, p.method, part, stamp(now));
      left -= part;
    }
    if (left > 0) db.prepare('insert into supplier_payments (supplier_id, purchase_id, method, amount_paise, at) values (?,?,?,?,?)').run(supplierId, null, p.method, left, stamp(now));
    return getSupplier(db, supplierId);
  });
}
