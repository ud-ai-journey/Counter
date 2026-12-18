// What a biller may do without an admin: how much discount to give, and how much money to hand back.
// Admins are never limited. The checks run on the server, so a changed page or a hand-made request cannot get round them.
import { Denied } from './denied.mjs';
import { toPaise, todayIST, stamp } from './money.mjs';

export const DEFAULTS = { biller_max_discount_pct: '10', biller_max_refund: '2000', biller_max_refund_day: '10000' };
const rupees = (p) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
export const restricted = (actor) => !!actor && actor.role !== 'admin'; // no actor = the app itself (tests, internal use)

export function limitsOf(db) {
  const get = (k) => db.prepare('select value from settings where key = ?').get(k)?.value ?? DEFAULTS[k];
  const num = (k) => { const raw = String(get(k)).trim(); const n = raw === '' ? NaN : Number(raw); return Number.isFinite(n) && n >= 0 ? n : Number(DEFAULTS[k]); }; // a damaged setting falls back to the safe default, never to "no limit"
  return { discount_pct: Math.min(num('biller_max_discount_pct'), 100), refund_paise: toPaise(num('biller_max_refund')), refund_day_paise: toPaise(num('biller_max_refund_day')) };
}

export function checkDiscount(db, actor, discountPaise, grossPaise) {
  if (!restricted(actor) || discountPaise <= 0) return;
  const { discount_pct } = limitsOf(db);
  const most = Math.floor((grossPaise * discount_pct) / 100);
  if (discountPaise > most) {
    throw new Denied(`Billers can give at most ${discount_pct}% off, which is ${rupees(most)} on this bill. Ask an admin to approve a bigger discount.`, 403, 'limit');
  }
}

// `amountPaise` is money handed back now (cash, UPI or card), not credit kept for later.
export function checkRefund(db, actor, amountPaise, now = new Date()) {
  if (!restricted(actor) || amountPaise <= 0) return;
  const L = limitsOf(db);
  if (amountPaise > L.refund_paise) {
    throw new Denied(`Billers can refund at most ${rupees(L.refund_paise)} at a time, and this is ${rupees(amountPaise)}. Ask an admin to approve it, or leave the rest as store credit.`, 403, 'limit');
  }
  const dayStart = stamp(new Date(`${todayIST(now)}T00:00:00+05:30`)); // India's midnight, as the database's UTC time
  const already = db.prepare(`select coalesce(sum(r.amount_paise), 0) as n from refunds r join credit_notes cn on cn.id = r.credit_note_id
    where cn.created_by = ? and r.at >= ?`).get(actor.id, dayStart).n;
  if (already + amountPaise > L.refund_day_paise) {
    throw new Denied(`Billers can refund at most ${rupees(L.refund_day_paise)} in a day. You have refunded ${rupees(already)} today. Ask an admin to approve this one.`, 403, 'limit');
  }
}

// ---- minimum prices for stitching, embroidery and other work taken as an order
// The owner lists a lowest price per garment and kind of work. "Any" as the garment covers every garment of that kind. Billers may charge more, never less.
export const WORK_KINDS = ['stitching', 'embroidery', 'alteration', 'other'];
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

export function floorsOf(db) {
  const raw = db.prepare("select value from settings where key = 'price_floors'").get()?.value ?? '[]';
  let list;
  try { list = JSON.parse(raw); } catch { list = null; }
  // A list that cannot be read must not become "no minimum": billers are stopped until an admin fixes it.
  if (!Array.isArray(list)) throw new Denied('The minimum prices are not set up correctly. Ask an admin to check them in More > Shop details.', 403, 'limit');
  return list.map((f) => ({ garment: String(f.garment), kind: String(f.kind), min_paise: toPaise(f.min) }));
}

export function floorFor(db, garment, kind) {
  const all = floorsOf(db);
  return all.find((f) => same(f.garment, garment) && f.kind === kind) ?? all.find((f) => same(f.garment, 'Any') && f.kind === kind) ?? null;
}

export function checkServicePrice(db, actor, garment, kind, pricePaise) {
  if (!restricted(actor)) return;
  const f = floorFor(db, garment, kind);
  if (f && pricePaise < f.min_paise) {
    throw new Denied(`Billers cannot charge less than ${rupees(f.min_paise)} for ${String(garment).toLowerCase()} ${kind}. Ask an admin to take this order.`, 403, 'limit');
  }
}

// What the owner typed, checked and tidied. Throws a plain message for anything that would make a floor ambiguous or unreadable.
export function cleanFloors(input, fail) {
  if (!Array.isArray(input)) throw fail('Minimum prices must be a list');
  if (input.length > 100) throw fail('At most 100 minimum prices');
  const seen = new Set();
  return input.map((f) => {
    if (!f || typeof f !== 'object') throw fail('Each minimum price needs a garment, a kind of work and an amount');
    const garment = String(f.garment ?? '').trim().slice(0, 40);
    if (!garment) throw fail('Choose a garment (or "Any") for each minimum price');
    if (!WORK_KINDS.includes(f.kind)) throw fail('Choose the kind of work for each minimum price');
    const raw = typeof f.min === 'number' || typeof f.min === 'string' ? String(f.min).trim() : '';
    const min = Number(raw);
    if (raw === '' || !Number.isFinite(min) || min < 0 || min > 10_000_000) throw fail('Each minimum price must be an amount in rupees, 0 or more');
    const id = `${garment.toLowerCase()}|${f.kind}`;
    if (seen.has(id)) throw fail(`${garment} ${f.kind} is listed twice`);
    seen.add(id);
    return { garment, kind: f.kind, min };
  });
}
