// A scripted day in a shop, driven only through HTTP, so it can be pointed at any running copy of the app
// (the local Node server, or the Cloudflare runtime) and the results compared.
export function browser(base) {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual',
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  return { get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b = {}, h) => call('PUT', p, b, h), call, get cookie() { return cookie; }, set cookie(v) { cookie = v; } };
}

const istDate = (plusDays = 0) => new Date(Date.now() + 330 * 60000 + plusDays * 86400000).toISOString().slice(0, 10);

export async function runScenario(base) {
  const ok = (r, want = [200, 201], what = '') => { if (!want.includes(r.status)) throw new Error(`${what} -> ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`); return r.data; };
  const f = {}; // the facts we compare
  const owner = browser(base), biller = browser(base);

  f.needsSetupAtStart = ok(await owner.get('/api/auth/me')).needs_setup;
  ok(await owner.post('/api/auth/setup', { shop_name: 'Tara By Triveni', name: 'Owner', username: 'owner', password: 'correct horse' }), [201], 'setup');
  ok(await owner.post('/api/users', { name: 'Priya', username: 'priya', password: 'blouse-2026', role: 'biller' }), [201], 'add biller');
  ok(await biller.post('/api/auth/login', { username: 'priya', password: 'blouse-2026' }), [200], 'biller login');

  // products and stock
  const [kurti] = ok(await owner.post('/api/products', { name: 'Cotton kurti', gst_rate: 5, variants: [{ size: 'M', colour: 'Blue', price: 1050, qty: 10 }] }), [201], 'product');
  const [saree] = ok(await owner.post('/api/products', { name: 'Silk saree', kind: 'piece', gst_rate: 5, no_stock: true, variants: [{ price: 12000 }] }), [201], 'piece');
  f.barcodes = [kurti.barcode, saree.barcode];
  const qty = async (item) => ok(await owner.get('/api/lookup?code=' + item.barcode)).qty;
  f.costHiddenFromBiller = !('last_cost_paise' in ok(await biller.get('/api/lookup?code=' + kurti.barcode)));

  // a sale with part payment, repeated by a double tap
  const sale = { client_key: 'sale-1', customer: { mobile: '9848012345', name: 'Lakshmi' }, lines: [{ item_id: kurti.id, qty: 2 }], payments: [{ method: 'cash', amount: 1000 }] };
  const bill = ok(await biller.post('/api/bills', sale), [201], 'bill');
  const again = ok(await biller.post('/api/bills', sale), [201], 'bill again');
  f.bill1 = { invoice: bill.invoice_no.replace(/\d\d-\d\d/, 'FY'), total: bill.total_paise, taxable: bill.taxable_paise, cgst: bill.cgst_paise, sgst: bill.sgst_paise, due: bill.due_paise };
  f.doubleTapSameBill = again.id === bill.id;
  f.kurtiAfterSale = await qty(kurti);
  const cust = ok(await owner.get('/api/customer?mobile=9848012345'));
  ok(await biller.post(`/api/customers/${cust.id}/payments`, { amount: 400, method: 'upi' }), [201], 'payment');
  const afterPay = ok(await owner.get(`/api/bills/${bill.id}`));
  f.afterPayment = { due: afterPay.due_paise, balance: ok(await owner.get('/api/customer?mobile=9848012345')).balance_paise };

  // a return inside the window: the credit pays what is still owed, the rest stays as store credit
  const cn = ok(await biller.post('/api/returns', { client_key: 'ret-1', bill_id: bill.id, reason: 'Does not fit', lines: [{ bill_line_id: afterPay.lines[0].id, qty: 1, condition: 'resalable' }] }), [201], 'return');
  f.return1 = { no: cn.cn_no.replace(/\d\d-\d\d/, 'FY'), total: cn.total_paise, taxable: cn.taxable_paise, storeCredit: cn.store_credit_paise };
  f.kurtiAfterReturn = await qty(kurti);
  f.afterReturn = { billDue: ok(await owner.get(`/api/bills/${bill.id}`)).due_paise, balance: ok(await owner.get('/api/customer?mobile=9848012345')).balance_paise };

  // supplier bills raise stock and create what the shop owes
  const sup = ok(await owner.post('/api/suppliers', { name: 'Surat Textiles', phone: '98765 43210', gstin: '24ABCDE1234F1Z5' }), [201], 'supplier');
  const pu = ok(await owner.post('/api/purchases', { client_key: 'pu-1', supplier_id: sup.id, bill_no: 'ST-100', bill_date: istDate(), lines: [{ item_id: kurti.id, qty: 10, cost: 500 }] }), [201], 'purchase');
  const pu2 = ok(await owner.post('/api/purchases', { client_key: 'pu-2', supplier_id: sup.id, bill_no: 'ST-101', bill_date: istDate(), lines: [{ item_id: saree.id, qty: 1, cost: 8000 }] }), [201], 'purchase 2');
  f.purchases = { first: [pu.taxable_paise, pu.gst_paise, pu.total_paise], second: [pu2.taxable_paise, pu2.gst_paise, pu2.total_paise] };
  f.stockAfterPurchases = { kurti: await qty(kurti), saree: await qty(saree) };
  ok(await owner.post(`/api/suppliers/${sup.id}/payments`, { amount: 1000, method: 'bank' }), [201], 'supplier payment');
  const duplicate = await owner.post('/api/purchases', { client_key: 'pu-3', supplier_id: sup.id, bill_no: 'ST-100', bill_date: istDate(), lines: [{ item_id: kurti.id, qty: 5, cost: 500 }] });
  f.duplicateSupplierBill = [duplicate.status, await qty(kurti)]; // refused, and the stock did not move

  // a stitching order: advance, stages, delivery (delivery makes a bill inside the same transaction)
  const order = ok(await biller.post('/api/orders', { client_key: 'ord-1', customer: { mobile: '9848012345', name: 'Lakshmi' }, due_date: istDate(7),
    lines: [{ kind: 'stitching', garment: 'Blouse', price: 800, measurements: { Bust: '36' } }], payments: [{ method: 'cash', amount: 300 }] }), [201], 'order');
  ok(await biller.post(`/api/orders/${order.id}/status`, { status: 'ready' }), [200], 'ready');
  const done = ok(await biller.post(`/api/orders/${order.id}/deliver`, { payments: [{ method: 'upi', amount: 500 }] }), [200], 'deliver');
  const orderBill = ok(await owner.get(`/api/bills/${done.bill.id}`));
  f.order = { no: order.order_no, status: done.status, invoice: orderBill.invoice_no.replace(/\d\d-\d\d/, 'FY'), total: orderBill.total_paise, paid: orderBill.paid_paise, taxable: orderBill.taxable_paise, tax: orderBill.cgst_paise + orderBill.sgst_paise };

  // an exchange, and one that fails halfway and must leave nothing behind
  const creditNotesBefore = ok(await owner.get('/api/credit-notes')).length;
  const broken = await biller.post('/api/exchanges', { client_key: 'ex-bad', bill_id: bill.id, reason: 'Wrong colour', lines: [{ bill_line_id: afterPay.lines[0].id, qty: 1, condition: 'resalable' }],
    new_bill: { lines: [{ item_id: 999999, qty: 1 }], payments: [] } });
  f.brokenExchange = { status: broken.status, creditNotesAfter: ok(await owner.get('/api/credit-notes')).length - creditNotesBefore, kurtiStock: await qty(kurti) };
  const ex = ok(await biller.post('/api/exchanges', { client_key: 'ex-1', bill_id: bill.id, reason: 'Wrong colour', lines: [{ bill_line_id: afterPay.lines[0].id, qty: 1, condition: 'resalable' }],
    new_bill: { lines: [{ item_id: kurti.id, qty: 1 }], payments: [] } }), [201], 'exchange');
  f.exchange = { creditNote: ex.credit_note.total_paise, newBill: ex.bill.total_paise, newBillDue: ex.bill.due_paise };

  // permissions: a biller is stopped from admin things and the refusal changes nothing
  f.billerBlocked = [
    (await biller.put(`/api/items/${kurti.id}/price`, { price: 1 })).status, (await biller.get('/api/reports')).status,
    (await biller.post(`/api/bills/${bill.id}/cancel`, { reason: 'x' })).status, (await biller.get('/api/backup.json')).status,
  ];
  f.anonymousBlocked = (await browser(base).get('/api/items')).status;

  // the day's report, and the spreadsheet downloads
  const today = istDate();
  const rep = ok(await owner.get(`/api/reports?from=${today}&to=${today}`));
  f.report = { net: rep.sales.net_sales_paise, returns: rep.sales.returns_paise, output: rep.gst.output_tax_paise, input: rep.gst.input_tax_paise, net_payable: rep.gst.net_payable_paise };
  const csv = await fetch(`${base}/api/reports/gst-summary.csv?from=${today}&to=${today}`, { headers: { cookie: owner.cookie } });
  const csvBytes = new Uint8Array(await csv.arrayBuffer());
  f.csv = [csv.status, csv.headers.get('content-type'), [...csvBytes.slice(0, 3)].map((b) => b.toString(16)).join('')]; // starts with the Excel marker ef bb bf

  // the admin Home screen: today's numbers, and each person's share (the order's bill counts for whoever delivered it)
  const dash = ok(await owner.get('/api/dashboard'));
  f.dashboard = { today: dash.sales.today, staff: dash.staff.today.map((s) => [s.name, s.bills, s.sales_paise, s.returns, s.returns_paise, s.net_paise]),
    outOfStock: dash.attention.out_of_stock.count, overdue: dash.attention.overdue_orders.count, owing: dash.attention.customers_owing.count, billerBlocked: (await biller.get('/api/dashboard')).status };

  // cancelling a bill with a return is refused; an untouched one goes back to stock
  const lone = ok(await biller.post('/api/bills', { client_key: 'sale-2', lines: [{ item_id: kurti.id, qty: 3 }], payments: [{ method: 'cash', amount: 3150 }] }), [201], 'bill 2');
  f.kurtiBeforeCancel = await qty(kurti);
  f.cancelWithReturn = (await owner.post(`/api/bills/${bill.id}/cancel`, { reason: 'test' })).status;
  ok(await owner.post(`/api/bills/${lone.id}/cancel`, { reason: 'entered twice' }), [200], 'cancel');
  f.kurtiAfterCancel = await qty(kurti);

  // the backup holds data and never secrets
  const backup = ok(await owner.get('/api/backup.json'));
  const text = JSON.stringify(backup);
  f.backup = { bills: backup.tables.bills.length, users: backup.tables.users.length, leaked: ['pw_hash', 'pbkdf2', 'token_hash', 'correct horse'].some((s) => text.includes(s)) };
  f.auditHasCancel = ok(await owner.get('/api/audit?limit=200')).some((l) => /Cancelled bill/.test(l.detail) && l.user_name === 'Owner');
  return { f, owner, biller, bill, kurti };
}
