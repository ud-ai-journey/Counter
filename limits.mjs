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
