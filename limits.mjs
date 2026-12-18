// What a biller may do without an admin: how much money to hand back. (Discounts are the shop's own choice and are not limited.)
// Admins are never limited. The checks run on the server, so a changed page or a hand-made request cannot get round them.
import { Denied } from './denied.mjs';
import { toPaise, todayIST, stamp } from './money.mjs';

export const DEFAULTS = { biller_max_refund: '2000', biller_max_refund_day: '10000' };
const rupees = (p) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
export const restricted = (actor) => !!actor && actor.role !== 'admin'; // no actor = the app itself (tests, internal use)

export function limitsOf(db) {
  const get = (k) => db.prepare('select value from settings where key = ?').get(k)?.value ?? DEFAULTS[k];
  const num = (k) => { const raw = String(get(k)).trim(); const n = raw === '' ? NaN : Number(raw); return Number.isFinite(n) && n >= 0 ? n : Number(DEFAULTS[k]); }; // a damaged setting falls back to the safe default, never to "no limit"
  return { refund_paise: toPaise(num('biller_max_refund')), refund_day_paise: toPaise(num('biller_max_refund_day')) };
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
