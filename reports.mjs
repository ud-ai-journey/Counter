import { Bad, receivableTotals, getSettings, listCustomers } from './billing.mjs';
import { listOrders } from './orders.mjs';
import { payableTotals } from './purchasing.mjs';
import { todayIST } from './money.mjs';

// Every date here is an Indian date. Stored times are UTC, so shift by +5:30 before taking the day.
const day = (col) => `date(${col}, '+330 minutes')`;
const num = (row, key) => Number(row?.[key] ?? 0);

export function parseRange(from, to) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s);
  if (!ok(String(from)) || !ok(String(to))) throw new Bad('Choose a start and end date');
  if (from > to) throw new Bad('The start date is after the end date');
  if ((new Date(to) - new Date(from)) / 86400000 > 400) throw new Bad('Choose a period of up to about a year');
  return { from: String(from), to: String(to) };
}

// Every line sold, and every line returned (as negatives), with its Indian date. Cancelled bills are left out.
// Returns count on the day the credit note is issued, because that is when the sale is reversed for GST.
const LINES = `
  select bl.item_id, bl.name, bl.descr, bl.hsn, bl.gst_rate as rate, bl.qty as qty, bl.gross_paise as amount, bl.taxable_paise as taxable,
         bl.cgst_paise as cgst, bl.sgst_paise as sgst, bl.igst_paise as igst, ${day('b.created_at')} as d
    from bill_lines bl join bills b on b.id = bl.bill_id where b.status = 'active'
  union all
  select cl.item_id, cl.name, cl.descr, cl.hsn, cl.gst_rate, -cl.qty, -cl.amount_paise, -cl.taxable_paise,
         -cl.cgst_paise, -cl.sgst_paise, -cl.igst_paise, ${day('cn.created_at')}
    from credit_note_lines cl join credit_notes cn on cn.id = cl.credit_note_id`;

const taxRow = (r) => ({ taxable_paise: num(r, 'taxable'), cgst_paise: num(r, 'cgst'), sgst_paise: num(r, 'sgst'), igst_paise: num(r, 'igst'), amount_paise: num(r, 'amount') });
const addUp = (rows) => rows.reduce((a, r) => {
  for (const k of ['taxable_paise', 'cgst_paise', 'sgst_paise', 'igst_paise', 'amount_paise']) a[k] += r[k] ?? 0;
  return a;
}, { taxable_paise: 0, cgst_paise: 0, sgst_paise: 0, igst_paise: 0, amount_paise: 0 });


const addDays = (iso, n) => new Date(new Date(iso + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);

// Sales for a period, net of returns. Returns count on the day the credit note is issued.
function salesTotals(db, from, to) {
  const b = db.prepare(`select count(*) as n, coalesce(sum(gross_paise),0) as gross, coalesce(sum(discount_paise),0) as discount, coalesce(sum(total_paise),0) as total
    from bills where status = 'active' and ${day('created_at')} between ? and ?`).get(from, to);
  const cancelled = db.prepare(`select count(*) as n from bills where status = 'cancelled' and ${day('created_at')} between ? and ?`).get(from, to).n;
  const r = db.prepare(`select count(*) as n, coalesce(sum(total_paise),0) as total from credit_notes where ${day('created_at')} between ? and ?`).get(from, to);
  return { bills: b.n, cancelled_bills: cancelled, gross_paise: b.gross, discount_paise: b.discount, sales_paise: b.total, returns: r.n, returns_paise: r.total, net_sales_paise: b.total - r.total };
}

// Money in and out by method: customers paying us, refunds to customers, and what we paid suppliers.
function moneyByMethod(db, from, to) {
  const received = db.prepare(`select method, sum(amount_paise) as n from payments where ${day('at')} between ? and ? group by method`).all(from, to);
  const refunded = db.prepare(`select method, sum(amount_paise) as n from refunds where ${day('at')} between ? and ? group by method`).all(from, to);
  const paidOut = db.prepare(`select method, sum(amount_paise) as n from supplier_payments where ${day('at')} between ? and ? group by method`).all(from, to);
  const pick = (rows, m) => num(rows.find((r) => r.method === m), 'n');
  return ['cash', 'upi', 'card', 'bank'].map((m) => ({ method: m, received_paise: pick(received, m), refunded_paise: pick(refunded, m), paid_to_suppliers_paise: pick(paidOut, m) }))
    .filter((r) => r.received_paise || r.refunded_paise || r.paid_to_suppliers_paise);
}

// Who sold what: each person's bills and the returns they handled. Records from before sign-in existed have no person.
function staffSales(db, from, to) {
  const sold = db.prepare(`select created_by as uid, count(*) as n, coalesce(sum(total_paise),0) as total from bills
    where status = 'active' and ${day('created_at')} between ? and ? group by created_by`).all(from, to);
  const back = db.prepare(`select created_by as uid, count(*) as n, coalesce(sum(total_paise),0) as total from credit_notes
    where ${day('created_at')} between ? and ? group by created_by`).all(from, to);
  const names = Object.fromEntries(db.prepare('select id, name from users').all().map((u) => [u.id, u.name]));
  const rows = new Map();
  const row = (uid) => {
    const k = uid ?? 'none';
    if (!rows.has(k)) rows.set(k, { user_id: uid ?? null, name: uid == null ? 'Not recorded' : (names[uid] ?? 'Removed person'), bills: 0, sales_paise: 0, returns: 0, returns_paise: 0, net_paise: 0 });
    return rows.get(k);
  };
  for (const r of sold) { const x = row(r.uid); x.bills = r.n; x.sales_paise = r.total; }
  for (const r of back) { const x = row(r.uid); x.returns = r.n; x.returns_paise = r.total; }
  for (const x of rows.values()) x.net_paise = x.sales_paise - x.returns_paise;
  return [...rows.values()].sort((a, b) => b.net_paise - a.net_paise || a.name.localeCompare(b.name));
}

// Items to look at: out of stock (variants) or counted below zero. (Written so the items_stock index answers it without reading whole rows.)
const ATTENTION_WHERE = `i.active = 1 and i.qty <= 0 and (i.qty < 0 or i.kind = 'variant')`;
function stockAttention(db, limit) {
  // The few to show are picked from the index first (most negative first, then oldest), and only those few are joined to their names.
  const items = db.prepare(`select p.name, i.size, i.colour, i.qty from (select id, product_id, size, colour, qty from items i where ${ATTENTION_WHERE} order by i.qty, i.id limit ?) i join products p on p.id = i.product_id order by i.qty, i.id`).all(limit)
    .map((r) => ({ name: r.name, descr: [r.size, r.colour].filter(Boolean).join(' · '), qty: r.qty }));
  const count = db.prepare(`select count(*) as n from items i where ${ATTENTION_WHERE}`).get().n;
  return { count, items };
}
// Sizes running low: down to the product's own "tell me" number (or fewer) but not sold out. One-of-a-kind pieces are never "low".
function stockLow(db, limit) {
  const where = `i.active = 1 and i.kind = 'variant' and i.qty >= 1 and i.qty <= p.low_at`;
  const items = db.prepare(`select p.name, i.size, i.colour, i.qty from items i join products p on p.id = i.product_id where ${where} order by i.qty, i.id limit ?`).all(limit)
    .map((x) => ({ name: x.name, descr: [x.size, x.colour].filter(Boolean).join(' · '), qty: x.qty }));
  const count = db.prepare(`select count(*) as n from items i join products p on p.id = i.product_id where ${where}`).get().n;
  return { count, items };
}
function stockTotals(db) {
  const n = db.prepare('select count(*) as n from items where active = 1').get().n;
  const s = db.prepare(`select coalesce(sum(qty),0) as units, coalesce(sum(qty * price_paise),0) as retail, coalesce(sum(qty * last_cost_paise),0) as cost,
      coalesce(sum(case when last_cost_paise = 0 then 1 else 0 end),0) as no_cost
    from items where active = 1 and qty > 0`).get();
  return { items: n, units: s.units, retail_paise: s.retail, cost_paise: s.cost, items_without_cost: s.no_cost };
}

export function getReport(db, range, now = new Date()) {
  const { from, to } = range;
  const between = `d between ? and ?`;

  const sales = salesTotals(db, from, to);

  const byRate = db.prepare(`select rate, sum(taxable) as taxable, sum(cgst) as cgst, sum(sgst) as sgst, sum(igst) as igst, sum(amount) as amount
    from (${LINES}) where ${between} group by rate order by rate`).all(from, to).map((r) => ({ rate: r.rate, ...taxRow(r) }));
  const output = addUp(byRate);

  const hsn = db.prepare(`select hsn, rate, sum(qty) as qty, sum(taxable) as taxable, sum(cgst) as cgst, sum(sgst) as sgst, sum(igst) as igst, sum(amount) as amount
    from (${LINES}) where ${between} group by hsn, rate having qty != 0 or amount != 0 order by hsn, rate`).all(from, to)
    .map((r) => ({ hsn: r.hsn || '(none)', rate: r.rate, qty: r.qty, ...taxRow(r) }));

  const purchases = db.prepare(`select count(*) as n, coalesce(sum(taxable_paise),0) as taxable, coalesce(sum(gst_paise),0) as gst,
      coalesce(sum(adjustment_paise),0) as adjustment, coalesce(sum(total_paise),0) as total
    from purchases where status = 'active' and bill_date between ? and ?`).get(from, to);
  const inputByRate = db.prepare(`select l.gst_rate as rate, sum(l.taxable_paise) as taxable, sum(l.gst_paise) as gst
    from purchase_lines l join purchases p on p.id = l.purchase_id where p.status = 'active' and p.bill_date between ? and ? group by l.gst_rate order by l.gst_rate`)
    .all(from, to).map((r) => ({ rate: r.rate, taxable_paise: r.taxable, gst_paise: r.gst }));

  const outputTax = output.cgst_paise + output.sgst_paise + output.igst_paise;
  const inputTax = num(purchases, 'gst');

  const money = moneyByMethod(db, from, to);

  const dailyRows = db.prepare(`select d, sum(amount) as amount from (${LINES}) where ${between} group by d order by d`).all(from, to);
  const dailyBills = Object.fromEntries(db.prepare(`select ${day('created_at')} as d, count(*) as n from bills where status = 'active' and ${day('created_at')} between ? and ? group by d`).all(from, to).map((r) => [r.d, r.n]));
  const daily = dailyRows.map((r) => ({ date: r.d, net_sales_paise: r.amount, bills: dailyBills[r.d] ?? 0 }));

  const top = db.prepare(`select name, descr, sum(qty) as qty, sum(amount) as amount from (${LINES}) where ${between}
    group by name, descr having qty > 0 order by amount desc limit 10`).all(from, to).map((r) => ({ name: r.name, descr: r.descr, qty: r.qty, amount_paise: r.amount }));

  const categories = db.prepare(`select case when x.item_id is null then 'Stitching & embroidery' else coalesce(nullif(p.category, ''), 'Uncategorised') end as category,
      sum(x.qty) as qty, sum(x.amount) as amount
    from (${LINES}) x left join items i on i.id = x.item_id left join products p on p.id = i.product_id
    where x.d between ? and ? group by category having amount != 0 order by amount desc`).all(from, to)
    .map((r) => ({ category: r.category, qty: r.qty, amount_paise: r.amount }));

  const damaged = db.prepare(`select cl.name, cl.descr, sum(cl.qty) as qty, sum(cl.amount_paise) as amount from credit_note_lines cl
    join credit_notes cn on cn.id = cl.credit_note_id where cl.condition = 'damaged' and ${day('cn.created_at')} between ? and ?
    group by cl.name, cl.descr order by amount desc`).all(from, to).map((r) => ({ name: r.name, descr: r.descr, qty: r.qty, amount_paise: r.amount }));

  // Stock and dues are "as of now", not for the period.
  const stock = { ...stockTotals(db), attention: stockAttention(db, 25).items };

  const open = db.prepare(`select status, count(*) as n, coalesce(sum(total_paise),0) as value from orders where status not in ('delivered','cancelled') group by status`).all();
  const today = todayIST(now);
  const overdue = db.prepare(`select count(*) as n from orders where status not in ('delivered','cancelled') and due_date < ?`).get(today).n;
  const advances = db.prepare(`select coalesce(sum(amount_paise),0) as n from payments where order_id in (select id from orders where status not in ('delivered','cancelled'))`).get().n;

  return {
    period: { from, to },
    sales,
    money,
    staff: staffSales(db, from, to),
    gst: {
      output_by_rate: byRate, output_total: output, hsn,
      purchases: { bills: purchases.n, taxable_paise: purchases.taxable, gst_paise: purchases.gst, adjustment_paise: purchases.adjustment, total_paise: purchases.total },
      input_by_rate: inputByRate,
      output_tax_paise: outputTax, input_tax_paise: inputTax, net_payable_paise: outputTax - inputTax,
    },
    daily, top, categories, damaged,
    profit: getProfit(db, range),
    stock,
    dues: { ...receivableTotals(db), ...payableTotals(db) },
    stitching: { open: open.map((r) => ({ status: r.status, orders: r.n, value_paise: r.value })), overdue, advances_held_paise: advances },
  };
}


// ---------- the admin Home screen: how the shop is doing right now ----------

export function getDashboard(db, now = new Date()) {
  const today = todayIST(now), yesterday = addDays(today, -1), weekFrom = addDays(today, -6), monthFrom = today.slice(0, 8) + '01';
  const t = salesTotals(db, today, today), y = salesTotals(db, yesterday, yesterday), w = salesTotals(db, weekFrom, today), m = salesTotals(db, monthFrom, today);

  // seven bars, oldest first, with zero for days nothing happened (same measure as the totals, so the bars add up to the week)
  const soldBy = Object.fromEntries(db.prepare(`select ${day('created_at')} as d, sum(total_paise) as n from bills where status = 'active' and ${day('created_at')} between ? and ? group by d`).all(weekFrom, today).map((r) => [r.d, r.n]));
  const backBy = Object.fromEntries(db.prepare(`select ${day('created_at')} as d, sum(total_paise) as n from credit_notes where ${day('created_at')} between ? and ? group by d`).all(weekFrom, today).map((r) => [r.d, r.n]));
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekFrom, i)).map((d) => ({ date: d, net_sales_paise: (soldBy[d] ?? 0) - (backBy[d] ?? 0) }));

  const open = listOrders(db, { scope: 'active' }, now);
  const overdue = open.filter((o) => o.overdue);
  const ready = open.filter((o) => o.status === 'ready');
  const owing = listCustomers(db, '').filter((c) => c.balance_paise > 0);
  const slim = (o) => ({ id: o.id, order_no: o.order_no, customer_name: o.customer_name, due_date: o.due_date, status: o.status, summary: o.summary, balance_paise: o.balance_paise });

  return {
    today,
    sales: {
      today: { bills: t.bills, sales_paise: t.sales_paise, returns: t.returns, returns_paise: t.returns_paise, net_sales_paise: t.net_sales_paise },
      yesterday: { bills: y.bills, net_sales_paise: y.net_sales_paise },
      week: { bills: w.bills, net_sales_paise: w.net_sales_paise, days },
      month: { bills: m.bills, net_sales_paise: m.net_sales_paise },
    },
    collected_today: moneyByMethod(db, today, today),
    attention: {
      out_of_stock: stockAttention(db, 8),
      low_stock: stockLow(db, 8),
      overdue_orders: { count: overdue.length, orders: overdue.slice(0, 8).map(slim) },
      ready_orders: { count: ready.length, orders: ready.slice(0, 8).map(slim) },
      customers_owing: { count: owing.length, top: owing.slice(0, 5).map((c) => ({ id: c.id, name: c.name, mobile: c.mobile, balance_paise: c.balance_paise })) },
    },
    dues: { ...receivableTotals(db), ...payableTotals(db) },
    stock: stockTotals(db),
    staff: { today: staffSales(db, today, today), month: staffSales(db, monthFrom, today) },
  };
}

// ---------- CSV for the accountant ----------

class Rs { constructor(p) { this.p = p ?? 0; } } // rupees with two decimals
const rs = (p) => new Rs(p);
function cell(v) {
  if (v instanceof Rs) return (v.p / 100).toFixed(2);
  if (typeof v === 'number') return String(v);
  let s = String(v ?? '');
  // A name that starts with = + - @ would run as a formula when opened in a spreadsheet.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
const toCsv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

export function salesRegisterCsv(db, { from, to }) {
  const invoices = db.prepare(`select ${day('b.created_at')} as d, b.invoice_no as no, '' as against, b.status, b.taxable_paise, b.cgst_paise, b.sgst_paise, b.igst_paise, b.total_paise,
      coalesce(c.name, '') as name, coalesce(c.mobile, '') as mobile
    from bills b left join customers c on c.id = b.customer_id where ${day('b.created_at')} between ? and ? order by b.id`).all(from, to);
  const notes = db.prepare(`select ${day('cn.created_at')} as d, cn.cn_no as no, b.invoice_no as against, 'active' as status, -cn.taxable_paise as taxable_paise, -cn.cgst_paise as cgst_paise,
      -cn.sgst_paise as sgst_paise, -cn.igst_paise as igst_paise, -cn.total_paise as total_paise, coalesce(c.name, '') as name, coalesce(c.mobile, '') as mobile
    from credit_notes cn join bills b on b.id = cn.bill_id left join customers c on c.id = cn.customer_id where ${day('cn.created_at')} between ? and ? order by cn.id`).all(from, to);
  const rows = [['Date', 'Type', 'Number', 'Against invoice', 'Customer', 'Mobile', 'Status', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total']];
  const add = (type) => (r) => {
    const gone = r.status === 'cancelled'; // cancelled invoices stay listed (numbers must be accounted for) with no value
    rows.push([r.d, type, r.no, r.against, r.name, r.mobile, gone ? 'Cancelled' : 'Active',
      rs(gone ? 0 : r.taxable_paise), rs(gone ? 0 : r.cgst_paise), rs(gone ? 0 : r.sgst_paise), rs(gone ? 0 : r.igst_paise), rs(gone ? 0 : r.total_paise)]);
  };
  invoices.forEach(add('Invoice'));
  notes.forEach(add('Credit note'));
  return toCsv(rows);
}

export function purchaseRegisterCsv(db, { from, to }) {
  const rows = [['Bill date', 'Supplier', 'Supplier GSTIN', 'Supplier bill no', 'Status', 'Taxable value', 'GST', 'Adjustment', 'Total']];
  for (const r of db.prepare(`select p.bill_date, s.name, s.gstin, p.bill_no, p.status, p.taxable_paise, p.gst_paise, p.adjustment_paise, p.total_paise
      from purchases p join suppliers s on s.id = p.supplier_id where p.bill_date between ? and ? order by p.bill_date, p.id`).all(from, to)) {
    const gone = r.status === 'cancelled';
    rows.push([r.bill_date, r.name, r.gstin, r.bill_no, gone ? 'Cancelled' : 'Active', rs(gone ? 0 : r.taxable_paise), rs(gone ? 0 : r.gst_paise), rs(gone ? 0 : r.adjustment_paise), rs(gone ? 0 : r.total_paise)]);
  }
  return toCsv(rows);
}

export function gstSummaryCsv(db, range, now = new Date()) {
  const rep = getReport(db, range, now), g = rep.gst, shop = getSettings(db);
  const rows = [
    [shop.shop_name, `GSTIN ${shop.gstin}`], [`GST summary ${range.from} to ${range.to}`], ['Working summary for your accountant. Not a GST return.'], [],
    ['OUTPUT TAX: sales less credit notes, by rate'], ['GST rate %', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total incl. GST'],
    ...g.output_by_rate.map((r) => [r.rate, rs(r.taxable_paise), rs(r.cgst_paise), rs(r.sgst_paise), rs(r.igst_paise), rs(r.amount_paise)]),
    ['Total', rs(g.output_total.taxable_paise), rs(g.output_total.cgst_paise), rs(g.output_total.sgst_paise), rs(g.output_total.igst_paise), rs(g.output_total.amount_paise)], [],
    ['HSN / SAC SUMMARY'], ['HSN / SAC', 'GST rate %', 'Net quantity', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total incl. GST'],
    ...g.hsn.map((r) => [r.hsn, r.rate, r.qty, rs(r.taxable_paise), rs(r.cgst_paise), rs(r.sgst_paise), rs(r.igst_paise), rs(r.amount_paise)]), [],
    ['INPUT TAX: supplier bills, by rate'], ['GST rate %', 'Taxable value', 'GST paid'],
    ...g.input_by_rate.map((r) => [r.rate, rs(r.taxable_paise), rs(r.gst_paise)]),
    ['Total', rs(g.purchases.taxable_paise), rs(g.purchases.gst_paise)], [],
    ['Output tax', rs(g.output_tax_paise)], ['Input tax', rs(g.input_tax_paise)],
    [g.net_payable_paise >= 0 ? 'Net GST payable (before eligibility checks)' : 'Input tax exceeds output tax by', rs(Math.abs(g.net_payable_paise))],
  ];
  return toCsv(rows);
}


// ---------- profit ----------
// Gross profit on goods = what was sold (before GST) minus what those goods cost (before GST).
// Cost is what the shop last paid for the item when it was sold, kept on the bill line, so a later supplier price does not rewrite old profit.
// A return puts the cost back only when the goods go back on the shelf; a damaged return keeps the cost, which is the loss.
// Stitching and embroidery have no material or tailor costs recorded, so they are shown as income, never as profit.
// Goods with no cost recorded are left out of the profit and reported separately, so profit is never flattered by a missing cost.
export function getProfit(db, { from, to }) {
  const sold = db.prepare(`select bl.item_id, bl.qty, bl.taxable_paise as rev, bl.unit_cost_paise as snap, i.last_cost_paise as now_cost, p.name as pname
      from bill_lines bl join bills b on b.id = bl.bill_id left join items i on i.id = bl.item_id left join products p on p.id = i.product_id
      where b.status = 'active' and ${day('b.created_at')} between ? and ?`).all(from, to);
  const back = db.prepare(`select cl.item_id, cl.qty, cl.taxable_paise as rev, cl.condition, bl.unit_cost_paise as snap, i.last_cost_paise as now_cost, p.name as pname
      from credit_note_lines cl join credit_notes cn on cn.id = cl.credit_note_id join bill_lines bl on bl.id = cl.bill_line_id
      left join items i on i.id = cl.item_id left join products p on p.id = i.product_id
      where ${day('cn.created_at')} between ? and ?`).all(from, to);

  const products = new Map();
  let work = 0, unknownRevenue = 0, unknownUnits = 0, estimated = 0, writtenOff = 0;
  const flagged = new Set();
  const row = (name) => { if (!products.has(name)) products.set(name, { name, units: 0, revenue_paise: 0, cost_paise: 0, partly_uncosted: false }); return products.get(name); };
  const unit = (r) => (r.snap ?? r.now_cost ?? 0); // a bill from before costs were kept uses today's cost, and is counted as an estimate
  // A line whose cost was never recorded cannot show a real profit (it would look like 100%), so it is kept out of the profit figures and reported on its own.
  for (const r of sold) {
    if (r.item_id === null) { work += r.rev; continue; }
    const name = r.pname ?? 'Removed item', c = unit(r);
    if (c === 0) { unknownRevenue += r.rev; unknownUnits += r.qty; flagged.add(name); if (products.has(name)) products.get(name).partly_uncosted = true; continue; }
    const x = row(name);
    x.units += r.qty; x.revenue_paise += r.rev; x.cost_paise += r.qty * c;
    if (r.snap === null) estimated++;
  }
  for (const r of back) {
    if (r.item_id === null) { work -= r.rev; continue; }
    const name = r.pname ?? 'Removed item', c = unit(r);
    if (c === 0) { unknownRevenue -= r.rev; unknownUnits -= r.qty; continue; }
    const x = row(name);
    x.units -= r.qty; x.revenue_paise -= r.rev;
    if (r.condition === 'resalable') x.cost_paise -= r.qty * c; else writtenOff += r.qty * c;
  }
  for (const name of flagged) if (products.has(name)) products.get(name).partly_uncosted = true;
  const list = [...products.values()].filter((x) => x.units !== 0 || x.revenue_paise !== 0 || x.cost_paise !== 0)
    .map((x) => ({ ...x, profit_paise: x.revenue_paise - x.cost_paise, margin_pct: x.revenue_paise > 0 ? Math.round(((x.revenue_paise - x.cost_paise) / x.revenue_paise) * 1000) / 10 : null }))
    .sort((a, b) => b.profit_paise - a.profit_paise || a.name.localeCompare(b.name));
  const revenue = list.reduce((a, x) => a + x.revenue_paise, 0), cost = list.reduce((a, x) => a + x.cost_paise, 0);
  return {
    goods: { units: list.reduce((a, x) => a + x.units, 0), revenue_paise: revenue, cost_paise: cost, profit_paise: revenue - cost,
      margin_pct: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : null },
    work_income_paise: work,
    written_off_paise: writtenOff,
    by_product: list,
    // Sales that could not be counted because no cost is recorded for the item. Enter a supplier bill and they count from the next sale.
    attention: { revenue_without_cost_paise: unknownRevenue, units_without_cost: unknownUnits, products_without_cost: [...flagged].sort(), estimated_lines: estimated },
  };
}

export function profitCsv(db, range, now = new Date()) {
  const p = getProfit(db, range), shop = getSettings(db);
  const rows = [
    [shop.shop_name], [`Profit on goods ${range.from} to ${range.to}`],
    ['Gross profit before rent, salaries, tailor and material costs, and other expenses. All amounts are before GST.'], [],
    ['Product', 'Units sold (net of returns)', 'Sales before GST', 'Cost of goods', 'Gross profit', 'Margin %', 'Note'],
    ...p.by_product.map((x) => [x.name, x.units, rs(x.revenue_paise), rs(x.cost_paise), rs(x.profit_paise), x.margin_pct ?? '', x.partly_uncosted ? 'Some sales not counted' : '']),
    ['Total', p.goods.units, rs(p.goods.revenue_paise), rs(p.goods.cost_paise), rs(p.goods.profit_paise), p.goods.margin_pct ?? '', ''], [],
    ['Stitching and embroidery income (no costs tracked)', rs(p.work_income_paise)],
    ['Cost of damaged returns written off (already in the cost above)', rs(p.written_off_paise)],
    ['Sales with no cost recorded (NOT counted in the profit above)', rs(p.attention.revenue_without_cost_paise)],
  ];
  return toCsv(rows);
}
