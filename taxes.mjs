// GST for goods and for work, set by the admin. Nothing here is switched on until the admin chooses it: a shop that touches nothing
// bills every product at the fixed rate it already has, and stitching at the one rate it already had.
import { tx } from './dbcore.mjs';
import { Bad } from './billing.mjs';

export const SERVICE_KINDS = ['stitching', 'embroidery', 'alteration', 'other'];
export const KIND_LABEL = { stitching: 'Stitching', embroidery: 'Embroidery', alteration: 'Alteration', other: 'Other work' };

// DECISION FOR THE OWNER'S ACCOUNTANT: the slab is chosen from the item's shelf price per piece (with GST, before any bill discount).
export const rateForPrice = (slabs, unitPaise) => (slabs.find((s) => s.up_to_paise === null || unitPaise <= s.up_to_paise) ?? slabs[slabs.length - 1]).rate;

// The starting point offered on the Tax and prices screen: apparel (HS 61 and 62) at 5% up to Rs 2,500 per piece and 18% above,
// from Notification 9/2025-Central Tax (Rate) dated 17 Sep 2025 (in force from 22 Sep 2025). Not applied until the admin turns it on.
export const CLOTHES_TEMPLATE = { name: 'Clothes by price', slabs: [{ up_to: 2500, rate: 5 }, { up_to: null, rate: 18 }] };

export function getRule(db, id) {
  const r = db.prepare('select id, name from gst_rules where id = ?').get(id);
  if (!r) return null;
  return { ...r, slabs: db.prepare('select id, up_to_paise, rate from gst_slabs where rule_id = ? order by case when up_to_paise is null then 1 else 0 end, up_to_paise').all(id).map((s) => ({ ...s })) };
}
export const listRules = (db) => db.prepare('select id from gst_rules order by id').all().map((r) => getRule(db, r.id));

function cleanSlabs(raw) {
  const list = Array.isArray(raw) ? raw : [];
  if (!list.length || list.length > 8) throw new Bad('A price rule needs 1 to 8 steps');
  const slabs = list.map((s) => {
    const rate = Number(s.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Bad('GST % must be between 0 and 100');
    const open = s.up_to === null || s.up_to === undefined || s.up_to === '';
    const up = open ? null : Math.round(Number(s.up_to) * 100);
    if (!open && (!Number.isInteger(up) || up <= 0)) throw new Bad('A price limit must be more than zero');
    return { up_to_paise: up, rate };
  });
  for (let i = 0; i < slabs.length; i++) {
    const last = i === slabs.length - 1;
    if (last !== (slabs[i].up_to_paise === null)) throw new Bad('The last step is "above that" (no limit); the steps before it each need a limit');
    if (i && slabs[i].up_to_paise !== null && slabs[i].up_to_paise <= slabs[i - 1].up_to_paise) throw new Bad('Each limit must be higher than the one before');
  }
  return slabs;
}
export function saveRule(db, id, body) {
  const name = String(body.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw new Bad('Give the rule a name');
  const slabs = cleanSlabs(body.slabs);
  return tx(db, () => {
    if (db.prepare('select 1 from gst_rules where name = ? and id != ?').get(name, id ?? 0)) throw new Bad('That name is already used');
    if (id) { if (!db.prepare('select 1 from gst_rules where id = ?').get(id)) throw new Bad('Rule not found'); db.prepare('update gst_rules set name = ? where id = ?').run(name, id); db.prepare('delete from gst_slabs where rule_id = ?').run(id); }
    else id = Number(db.prepare('insert into gst_rules (name) values (?)').run(name).lastInsertRowid);
    for (const s of slabs) db.prepare('insert into gst_slabs (rule_id, up_to_paise, rate) values (?,?,?)').run(id, s.up_to_paise, s.rate);
    return getRule(db, id);
  });
}
export function setDefaultRule(db, ruleId) {
  if (ruleId !== null && ruleId !== '' && !getRule(db, Number(ruleId))) throw new Bad('Rule not found');
  db.prepare("insert into settings (key, value) values ('goods_rule_id', ?) on conflict(key) do update set value = excluded.value").run(ruleId === null || ruleId === '' ? '' : String(Number(ruleId)));
}
export function setCategoryRule(db, categoryId, ruleId) {
  if (ruleId !== null && ruleId !== '' && !getRule(db, Number(ruleId))) throw new Bad('Rule not found');
  db.prepare('update categories set gst_rule_id = ? where id = ?').run(ruleId === null || ruleId === '' ? null : Number(ruleId), categoryId);
}
// The rule that applies to a category's goods: its own, or else the shop-wide one, or none.
export function ruleFor(db, categoryId) {
  const own = categoryId ? db.prepare('select gst_rule_id as r from categories where id = ?').get(categoryId)?.r : null;
  const shop = db.prepare("select value from settings where key = 'goods_rule_id'").get()?.value;
  const id = own || (shop ? Number(shop) : null);
  return id ? getRule(db, id) : null;
}
// The GST % for one item at the price it sells for. `item` carries the product's gst_mode, gst_rate and category_id.
export function goodsRate(db, item) {
  if (item.gst_mode !== 'rule') return item.gst_rate;
  const rule = ruleFor(db, item.category_id);
  return rule ? rateForPrice(rule.slabs, item.price_paise) : item.gst_rate;
}

export function getServiceRates(db) {
  return SERVICE_KINDS.map((k) => ({ kind: k, label: KIND_LABEL[k], ...db.prepare('select gst_rate, sac from service_rates where kind = ?').get(k) }));
}
export function serviceRate(db, kind) { return db.prepare('select gst_rate, sac from service_rates where kind = ?').get(SERVICE_KINDS.includes(kind) ? kind : 'other'); }
export function saveServiceRates(db, body) {
  return tx(db, () => {
    for (const k of SERVICE_KINDS) {
      const v = body[k]; if (!v) continue;
      const rate = Number(v.gst_rate), sac = String(v.sac ?? '').trim();
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Bad(`GST % for ${KIND_LABEL[k]} must be between 0 and 100`);
      if (sac && !/^\d{4,8}$/.test(sac)) throw new Bad(`SAC code for ${KIND_LABEL[k]} is 4 to 8 digits`);
      db.prepare('update service_rates set gst_rate = ?, sac = ? where kind = ?').run(rate, sac, k);
    }
    return getServiceRates(db);
  });
}
export const getTax = (db) => ({ rules: listRules(db), default_rule_id: Number(db.prepare("select value from settings where key = 'goods_rule_id'").get()?.value) || null,
  services: getServiceRates(db), template: CLOTHES_TEMPLATE, categories: db.prepare('select id, name, gst_rule_id from categories where active = 1 order by sort, id').all() });

// ---- prices, in the admin's hands
export function setProductPrices(db, productId, body) {
  const price = body.price === undefined || body.price === '' ? null : Math.round(Number(body.price) * 100);
  if (price === null || !Number.isInteger(price) || price <= 0) throw new Bad('Enter the new price as a number, more than zero');
  return tx(db, () => { const r = db.prepare('update items set price_paise = ? where product_id = ? and active = 1').run(price, productId); if (!r.changes) throw new Bad('Product not found'); return { changed: r.changes }; });
}
// raise (or lower) every price in a category by a percentage, rounded to the nearest rupee
export function raiseCategoryPrices(db, categoryId, percent) {
  const p = Number(percent);
  if (!Number.isFinite(p) || p <= -90 || p > 200 || p === 0) throw new Bad('Enter a percentage like 10 (raise) or -5 (lower)');
  return tx(db, () => {
    if (!db.prepare('select 1 from categories where id = ?').get(categoryId)) throw new Bad('Category not found');
    const r = db.prepare(`update items set price_paise = max(100, cast(round(price_paise * (100 + ?) / 100.0 / 100.0) * 100 as integer)) where active = 1 and product_id in (select id from products where category_id = ?)`).run(p, categoryId);
    return { changed: r.changes };
  });
}
