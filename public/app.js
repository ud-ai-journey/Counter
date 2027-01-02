const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rupees = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const rp = (paise) => rupees(paise / 100); // paise -> rupees text
// Pages may live under a sub-path (fawlabs.in/tillo/), so every address is built from where this page is, never from the site root.
const abs = (p) => new URL(p, document.baseURI).href;
const toPaise = (v) => Math.round(Number(v || 0) * 100);

async function api(path, opts) {
  let res;
  try { res = await fetch(path, opts && { ...opts, headers: { 'content-type': 'application/json' }, body: JSON.stringify(opts.body) }); }
  catch (e) { throw new Error('No connection. Check your signal and try again.'); }   // not the browser's own wording ("Failed to fetch")
  const data = await res.json().catch(() => ({ error: 'Something went wrong. Please try again.' }));
  if ((res.status === 401 && data.code === 'auth') || (res.status === 403 && (data.code === 'needs_2fa' || data.code === 'must_change_password'))) { location.reload(); throw new Error('Please sign in again'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}
const isAdmin = () => window.me?.role === 'admin'; // only hides things; the server enforces every rule
const msg = (el, text, ok) => { el.innerHTML = text ? `<div class="msg ${ok ? 'ok' : ''}">${text}</div>` : ''; };

// ---- screens, and the history behind them (see nav.js)
const TABS = ['home', 'bill', 'scan', 'stock', 'add', 'buy', 'orders', 'orderNew', 'returns', 'reports', 'dues', 'shop', 'users', 'activity', 'categories', 'tax', 'receipts', 'import', 'labels', 'scantest', 'done'];
const ADMIN_ONLY = ['home', 'buy', 'add', 'reports', 'users', 'activity', 'categories', 'tax', 'receipts', 'import', 'labels'];
const NAV_OF = { scantest: 'shop', labels: 'shop', import: 'shop', receipts: 'dues', scan: 'bill', add: 'stock', orderNew: 'orders', returns: 'bill', reports: 'shop', users: 'shop', activity: 'shop', categories: 'shop', tax: 'shop' }; // screens reached from another tab keep that tab lit
const PARENT = { scantest: 'shop', labels: 'shop', import: 'shop', receipts: 'dues', scan: 'bill', add: 'stock', orderNew: 'orders', returns: 'bill', reports: 'shop', users: 'shop', activity: 'shop', categories: 'shop', tax: 'shop' }; // where Back goes when there is no earlier screen (a reload)
let settings = {};
const rootScreen = () => (isAdmin() ? 'home' : 'bill'); // the first screen: Back from here leaves the app
let doneSpec = null;
try { doneSpec = JSON.parse(sessionStorage.getItem('tillo_done') || 'null'); } catch (e) { doneSpec = null; }
const parentOf = (tab) => (tab === 'done' ? doneSpec?.parent : PARENT[tab]);
const nav = TilloNav.createNav({
  history, location, tabs: TABS, rootOf: rootScreen, parentOf,
  allowed: (tab) => isAdmin() || !ADMIN_ONLY.includes(tab),
  restorable: (tab) => (tab === 'done' ? !!doneSpec : tab !== 'scan' && tab !== 'receipts' && tab !== 'import' && tab !== 'labels' && tab !== 'scantest'), // a reload cannot reopen the camera by itself
  onShow: render,
});
const show = (tab, opts) => nav.go(tab, opts);
const goBack = () => nav.back();
window.addEventListener('popstate', (e) => nav.pop(e.state));
document.addEventListener('click', (e) => { if (e.target.closest('[data-back]')) goBack(); });
function render(tab) {
  for (const s of TABS) $(s).hidden = s !== tab;
  const lit = tab === 'done' ? (doneSpec?.parent ?? rootScreen()) : (NAV_OF[tab] ?? tab);
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === (NAV_OF[lit] ?? lit)));
  if (tab !== 'scan') stopCamera();
  if (tab === 'scan') startCamera();
  if (tab === 'bill') renderCart();
  if (tab === 'stock') loadStock();
  if (tab === 'buy') loadBuy();
  if (tab === 'add') startAdd();
  if (tab === 'orders') loadOrders();
  if (tab === 'orderNew') startOrder();
  if (tab === 'returns' && !rtBill) searchBills();
  if (tab === 'reports') loadReport();
  if (tab === 'dues') loadDues();
  if (tab === 'shop') loadShop();
  if (tab === 'home') loadHome();
  if (tab === 'users') loadUsers();
  if (tab === 'activity') loadActivity();
  if (tab === 'categories') loadCategoryAdmin();
  if (tab === 'tax') loadTax();
  if (tab === 'receipts') drawReceipts();
  if (tab === 'import') loadImport();
  if (tab === 'labels') loadLabelsScreen();
  if (tab === 'scantest') $('stClear').click();
  if (tab === 'done') drawDone();
  window.scrollTo(0, 0);
}
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => show(b.dataset.tab)));
// The Back bar sticks just under the header, whatever height the header has (a logo makes it taller).
const hdr = document.querySelector('header');
const setHdr = () => document.documentElement.style.setProperty('--hdr', hdr.offsetHeight + 'px');
setHdr(); new ResizeObserver(setHdr).observe(hdr);

// ---- the success screen: what was just made, then the next steps as big buttons. Kept in the browser tab, so a reload or Back from another page brings it back.
const DONE_ACTS = {}; // name -> function, filled in below where each action is defined
function showDone(spec) {
  doneSpec = spec;
  try { sessionStorage.setItem('tillo_done', JSON.stringify(spec)); } catch (e) { /* private mode: the screen still works, it just will not survive a reload */ }
  show('done');
}
function drawDone() {
  const d = doneSpec;
  if (!d) return;
  $('doneBody').innerHTML = `<div class="donecard"><div class="tick" aria-hidden="true">✓</div><h2>${esc(d.title)}</h2>${d.sub ? `<div class="muted">${esc(d.sub)}</div>` : ''}</div>
    ${d.html || ''}
    ${(d.actions || []).map((a) => (a.href
      ? `<a class="${a.cta ? 'primary cta' : a.ghost ? 'ghost' : 'primary'}" href="${esc(a.href)}"${a.external ? ' target="_blank" rel="noopener"' : ''}>${esc(a.label)}</a>`
      : `<button type="button" class="${a.ghost ? 'ghost' : a.cta ? 'primary cta' : 'primary'}" data-act="${esc(a.act)}" style="${a.ghost ? 'width:100%;margin-top:10px' : ''}">${esc(a.label)}</button>`)).join('')}`;
}
$('doneBody').onclick = (e) => { const a = e.target.closest('[data-act]'); if (a && DONE_ACTS[a.dataset.act]) DONE_ACTS[a.dataset.act](); };
// Pages of the app itself (invoice, labels, job sheet) open in this window, with their own Back bar; ?from=app tells them to show it.
const inApp = (page) => abs(page + (page.includes('?') ? '&' : '?') + 'from=app');
api('api/settings').then((s) => { settings = s; Theme.remember(s); Theme.apply(s); });

// ---- shared item card
const describe = (i) => [i.size, i.colour].filter(Boolean).join(' · ');
function itemCard(i, extra = '') {
  const stockText = i.qty <= 0 ? 'Sold out' : i.kind === 'piece' ? 'In stock' : `${i.qty} in stock`;
  return `<div class="card s-${stockLevel(i)}"><div class="row"><div><strong>${esc(i.name)}</strong>
    <div class="muted">${esc(describe(i)) || '&nbsp;'}</div></div><div class="price">${rupees(i.price)}</div></div>
    <div class="row muted" style="margin-top:6px"><span><span class="tag">${i.kind === 'piece' ? 'Only one piece' : 'Many pieces'}</span> ${esc(i.barcode)}</span>
    <span class="${{ out: 'pill-out', run: 'pill-run', ok: 'good' }[stockLevel(i)]}">${stockText}${stockLevel(i) === 'run' ? ' · running low' : ''}</span></div>${extra}</div>`;
}

// ================= BILL =================
// Two states. REVIEW (this screen): the list of everything on the bill, with one customer, one discount, one payment and one Save.
// SCAN (its own full-screen camera, see below): every item scanned is added to the same list, and the camera keeps running until Done.
let cart = []; // {item, qty}
let billKey = crypto.randomUUID(); // one per bill: a double tap on Save cannot make two bills
const itemCache = new Map();       // barcode -> item, for this bill only (a repeat scan does not ask the server again)
try { const saved = JSON.parse(sessionStorage.getItem('tillo_cart') || 'null'); if (saved?.cart?.length) { cart = saved.cart; billKey = saved.billKey || billKey; } } catch (e) { /* start empty */ }
const keepCart = () => { try { sessionStorage.setItem('tillo_cart', JSON.stringify({ cart, billKey })); } catch (e) { /* private mode */ } };

async function fetchItem(code) {
  const key = String(code).trim();
  if (itemCache.has(key)) return itemCache.get(key);
  const item = await api('api/lookup?code=' + encodeURIComponent(key));
  itemCache.set(key, item);
  return item;
}
// Adds one item to the list. Returns what happened, so the camera can show it and the typed box can say it.
function addToCart(item) {
  const r = TilloCart.addItem(cart, item);
  cart = r.cart; keepCart(); renderCart();
  return r;
}
async function addByCode(code) { // typed, from a scanner gun, or read from a photo
  try {
    const r = addToCart(await fetchItem(code));
    msg($('scanMsg'), r.kind === 'added' ? `${esc(r.text)}${r.warn ? ' · ' + esc(r.warn) : ''}` : esc(r.text), r.kind === 'added');
  } catch (e) { msg($('scanMsg'), `${esc(e.message)}: ${esc(code)}`); }
}
const subtotalPaise = () => TilloCart.subtotal(cart);
const totalPaise = () => Math.max(subtotalPaise() - toPaise($('disc').value), 0);
const paidPaise = () => toPaise($('payCash').value) + toPaise($('payUpi').value) + toPaise($('payCard').value);

function renderCart() {
  $('checkout').hidden = !cart.length;
  $('camBtnTxt').textContent = cart.length ? 'Add more items with the camera' : 'Scan items with the camera';
  $('cart').innerHTML = cart.length ? `<div class="row" style="margin-top:14px"><h2 style="margin:0;font-size:19px">On this bill</h2><span class="muted">${esc(TilloCart.summary(cart))}</span></div>` +
    cart.map((l, n) => `<div class="card"><div class="row"><div style="min-width:0"><strong>${esc(l.item.name)}</strong>
    <div class="muted">${esc(describe(l.item))}</div></div><div class="price">${rp(l.item.price_paise * l.qty)}</div></div>
    <div class="row" style="margin-top:8px"><span class="muted">${rupees(l.item.price)} each${l.item.kind === 'variant' && l.qty > l.item.qty ? ` · <span class="low">only ${l.item.qty} in stock</span>` : ''}</span>
    <span style="white-space:nowrap"><button class="ghost" data-dec="${n}" aria-label="One less">−</button> <strong style="padding:0 8px">${l.qty}</strong>
    ${l.item.kind === 'variant' ? `<button class="ghost" data-inc="${n}" aria-label="One more">+</button>` : ''} <button class="ghost" data-del="${n}">Remove</button></span></div></div>`).join('') : '';
  renderTotals();
}
function renderTotals() {
  const sub = subtotalPaise(), total = totalPaise(), due = total - paidPaise();
  $('totals').innerHTML = `<div class="card"><div class="row"><span>Items</span><span>${rp(sub)}</span></div>
    ${sub !== total ? `<div class="row"><span>Discount</span><span>−${rp(sub - total)}</span></div>` : ''}
    <div class="row price"><span>Total</span><span>${rp(total)}</span></div>
    <div class="row ${due > 0 ? 'low' : due < 0 ? 'low' : 'good'}"><span>${due < 0 ? 'Paid too much by' : 'Balance due'}</span><span>${rp(Math.abs(due))}</span></div></div>`;
}
$('cart').onclick = (e) => {
  const d = e.target.dataset;
  if (d.inc !== undefined) cart = TilloCart.changeQty(cart, Number(d.inc), +1);
  else if (d.dec !== undefined) cart = TilloCart.changeQty(cart, Number(d.dec), -1);
  else if (d.del !== undefined) cart = TilloCart.remove(cart, Number(d.del));
  else return;
  keepCart(); renderCart();
};
for (const id of ['disc', 'payCash', 'payUpi', 'payCard']) $(id).oninput = renderTotals;
$('checkout').onclick = (e) => {
  const id = e.target.dataset.full;
  if (!id) return;
  for (const f of ['payCash', 'payUpi', 'payCard']) $(f).value = '';
  $(id).value = (totalPaise() / 100).toString();
  renderTotals();
};

$('code').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && $('code').value.trim()) { addByCode($('code').value.trim()); $('code').value = ''; }
});
// Finding an item by its name (a label that will not scan): type, tap the one you want
let nameTimer;
$('nameQ').oninput = () => {
  clearTimeout(nameTimer);
  nameTimer = setTimeout(async () => {
    const q = $('nameQ').value.trim();
    if (!q) { $('nameResults').innerHTML = ''; return; }
    try {
      const items = (await api('api/items?limit=8&q=' + encodeURIComponent(q))).items;
      $('nameResults')._items = items;
      $('nameResults').innerHTML = items.map((i) => `<div class="card s-${stockLevel(i)}"><div class="row"><div style="min-width:0"><strong>${esc(i.name)}</strong>
        <div class="muted">${esc(describe(i))} · ${rupees(i.price)} · ${stockPill(i)}</div></div>
        ${i.kind === 'piece' && i.qty < 1 ? '<span class="low">Sold out</span>' : `<button class="ghost" data-nadd="${i.id}">Add</button>`}</div></div>`).join('') || '<p class="muted">No item matches. Try fewer words.</p>';
    } catch (err) { msg($('scanMsg'), esc(err.message)); }
  }, 250);
};
$('nameResults').onclick = (e) => {
  const id = Number(e.target.dataset.nadd); if (!id) return;
  const item = $('nameResults')._items.find((i) => i.id === id);
  const r = addToCart(item);
  itemCache.set(item.barcode, item);
  msg($('scanMsg'), r.kind === 'added' ? esc(r.text) : esc(r.text), r.kind === 'added');
  if (r.kind === 'added') { $('nameQ').value = ''; $('nameResults').innerHTML = ''; }
};
// Fallback that works on any phone: take a photo with the phone's own camera (sharp, properly focused) and read the barcode from it.
$('photoIn').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    const Z = window.ZXing || ZXingBrowser, hints = new Map();
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const r = new ZXingBrowser.BrowserMultiFormatReader(hints);
    const result = await r.decodeFromImageUrl(url);
    addByCode(result.getText());
  } catch (err) { msg($('scanMsg'), 'No barcode found in that photo. Get closer so the bars fill most of the picture, hold steady, and try again.'); }
  finally { URL.revokeObjectURL(url); }
};

// ---- SCAN: the camera fills the screen and stays on while items are scanned one after another
let reader, controls, gate = TilloCart.scanGate(900), busy = new Set(), toastTimer, audio;
let muted = localStorage.getItem('tillo_mute') === '1';
const drawMute = () => { $('scanMute').textContent = muted ? 'Beep off' : 'Beep on'; };
$('scanMute').onclick = () => { muted = !muted; localStorage.setItem('tillo_mute', muted ? '1' : '0'); drawMute(); };
function beep() {
  if (muted) return;
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 1040; g.gain.value = 0.08; o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.09);
  } catch (e) { /* no sound on this phone: the picture and the message still show */ }
}
function scanFeedback(kind, text) { // kind: ok | warn   (green frame, or amber)
  const f = $('scanFrame'), t = $('scanToast');
  f.classList.remove('hit', 'miss'); void f.offsetWidth; f.classList.add(kind === 'ok' ? 'hit' : 'miss');
  setTimeout(() => f.classList.remove('hit', 'miss'), 450);
  t.textContent = text; t.className = `scanToast on ${kind}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = 'scanToast'; }, 2400);
  if (kind === 'ok') { navigator.vibrate?.(60); beep(); } else navigator.vibrate?.([40, 60, 40]);
}
const drawScanCount = () => { $('scanCount').textContent = TilloCart.summary(cart); $('scanDone').textContent = cart.length ? 'Done' : 'Close'; };
async function onDetect(code) {
  if (!gate(code) || busy.has(code)) return; // one scan per label showing
  busy.add(code);
  try {
    const r = addToCart(await fetchItem(code));
    scanFeedback(r.kind === 'added' ? 'ok' : 'warn', r.kind === 'added' && r.warn ? `${r.text} · ${r.warn}` : r.text);
  } catch (e) {
    scanFeedback('warn', /barcode/i.test(e.message) ? 'No item has this barcode' : e.message);
  } finally { busy.delete(code); drawScanCount(); }
}
async function startCamera() {
  drawMute(); drawScanCount(); gate = TilloCart.scanGate(900);
  try {
    if (!reader) {
      // Our labels are Code 128. Looking only for the formats a shop really uses, and trying harder, finds them far more often than the default "look for everything".
      const Z = window.ZXing || ZXingBrowser, hints = new Map();
      hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.ITF]);
      hints.set(Z.DecodeHintType.TRY_HARDER, true);
      reader = new ZXingBrowser.BrowserMultiFormatReader(hints, 120);
    }
    // Ask for a sharp picture: the default is often 640x480, too coarse for a small label.
    const video = { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, advanced: [{ focusMode: 'continuous' }] };
    const c = await reader.decodeFromConstraints({ video }, $('video'), (result) => { if (result) onDetect(result.getText()); });
    if (nav.current() !== 'scan') c.stop(); else controls = c; // the person left while the camera was still opening
  } catch (e) {
    scanFeedback('warn', 'The camera did not open');
    msg($('scanMsg'), `Camera did not open (${esc(e.message)}). The page must be opened over https with camera access allowed. You can still type the number or search by name.`);
    goBack();
  }
}
function stopCamera() { controls?.stop(); controls = null; }
$('camBtn').onclick = () => show('scan');
// A computer (mouse or trackpad) usually has a barcode scanner plugged in, so Bill asks for a scan and the camera steps back.
// A phone keeps the camera first, until a scanner has been used on it once.
function drawScanMode() {
  const scanner = matchMedia('(hover: hover) and (pointer: fine)').matches || localStorage.getItem('tillo_scanner') === '1';
  $('scanReady').hidden = !scanner;
  const b = $('camBtn');
  b.classList.toggle('primary', !scanner); b.classList.toggle('cta', !scanner); b.classList.toggle('ghost', scanner);
  b.style.width = scanner ? '100%' : '';
}
drawScanMode();
$('scanDone').onclick = $('scanClose').onclick = () => goBack();

// Customer lookup as the mobile number is typed
let ctimer;
$('mobile').oninput = () => {
  clearTimeout(ctimer);
  ctimer = setTimeout(async () => {
    const digits = $('mobile').value.replace(/\D/g, '');
    if (digits.length < 10) { $('cInfo').textContent = ''; return; }
    const c = await api('api/customer?mobile=' + digits);
    if (!c) { $('cInfo').textContent = 'New customer'; return; }
    if (!$('cname').value) $('cname').value = c.name;
    $('cInfo').innerHTML = c.balance_paise > 0 ? `<span class="low">Already owes ${rp(c.balance_paise)}</span>`
      : c.balance_paise < 0 ? `<span class="good">Has ${rp(-c.balance_paise)} advance</span>` : 'Existing customer, nothing due';
  }, 250);
};

$('saveBill').onclick = async () => {
  const payments = [['cash', 'payCash'], ['upi', 'payUpi'], ['card', 'payCard']]
    .filter(([, id]) => toPaise($(id).value) > 0).map(([method, id]) => ({ method, amount: $(id).value }));
  $('saveBill').disabled = true; msg($('billMsg'), '');
  try {
    const bill = await api('api/bills', { method: 'POST', body: {
      client_key: billKey, lines: cart.map((l) => ({ item_id: l.item.id, qty: l.qty })), discount: $('disc').value || 0,
      customer: { mobile: $('mobile').value, name: $('cname').value }, interstate: $('inter').checked, payments } });
    finishBill(bill);
  } catch (e) {
    msg($('billMsg'), esc(e.message));
  } finally {
    $('saveBill').disabled = false;
  }
};

function resetBill() {
  cart = []; billKey = crypto.randomUUID(); itemCache.clear(); keepCart(); $('nameQ').value = ''; $('nameResults').innerHTML = ''; $('code').value = '';
  for (const id of ['disc', 'mobile', 'cname', 'payCash', 'payUpi', 'payCard']) $(id).value = '';
  $('inter').checked = false; $('cInfo').textContent = ''; $('billMsg').innerHTML = ''; $('scanMsg').innerHTML = '';
  renderCart();
}
function finishBill(bill) {
  const link = abs('invoice.html?t=' + bill.share_token);
  const text = `Thank you for shopping at ${settings.shop_name || 'our boutique'}.\nInvoice ${bill.invoice_no}: total ${rp(bill.total_paise)}, paid ${rp(bill.paid_paise)}` +
    (bill.due_paise > 0 ? `, balance due ${rp(bill.due_paise)}` : '') + `.\nView your invoice: ${link}`;
  const wa = bill.customer ? `https://wa.me/91${bill.customer.mobile}?text=${encodeURIComponent(text)}` : '';
  const items = bill.lines.map((l) => `<div class="row"><span>${esc(l.name)}${l.descr ? ` <span class="muted">${esc(l.descr)}</span>` : ''} × ${l.qty}</span><strong>${rp(l.gross_paise)}</strong></div>`).join('');
  resetBill();
  showDone({ parent: 'bill', title: `Bill ${bill.invoice_no} saved`, sub: bill.customer ? (bill.customer.name || bill.customer.mobile) : 'Walk-in customer',
    html: `<div class="card donelist">${items}<div class="row price"><span>Total</span><span>${rp(bill.total_paise)}</span></div>
      ${bill.due_paise > 0 ? `<div class="row low"><span>Balance due</span><strong>${rp(bill.due_paise)}</strong></div>` : '<div class="row good"><span>Paid in full</span><strong>✓</strong></div>'}</div>
      ${(bill.warnings || []).map((w) => `<div class="msg">⚠ ${esc(w)}</div>`).join('')}
      ${wa ? '' : '<p class="muted">Add a mobile number next time to send the invoice on WhatsApp.</p>'}`,
    actions: [{ label: 'View invoice', href: inApp('invoice.html?t=' + bill.share_token) },
      ...(wa ? [{ label: 'Send on WhatsApp', href: wa, external: true, cta: true }] : []),
      { label: 'Print receipt', act: 'receipt', ghost: true }, { label: 'New bill', act: 'newBill', ghost: true }] });
  keepReceipt(TilloReceipt.fromInvoice({ ...bill, shop: settings }, link));
}
function keepReceipt(doc) { try { sessionStorage.setItem('tillo_receipt', JSON.stringify(doc)); } catch (e) { /* too big or private mode */ } }
DONE_ACTS.receipt = async () => {
  try { await TilloReceiptPrint.print(JSON.parse(sessionStorage.getItem('tillo_receipt'))); } catch (e) { alert('The receipt could not be printed: ' + e.message); }
};
DONE_ACTS.newBill = () => show('bill');

// ================= STOCK =================
// One card per product (a shop with 50,000 sizes has far fewer products), 40 at a time, with a size list that opens on a tap.
// Everything is fetched a page at a time; the page never holds more than STK_MAX cards, so it stays quick however big the shop is.
const picked = new Map();   // item id -> copies; ticks survive paging, searching and filtering
const STK_MAX = 400;
let stk = { offset: 0, next: null, loading: false, gen: 0, shown: 0 };
const fmtN = (n) => Number(n).toLocaleString('en-IN');
// red = sold out, orange = down to the shop's own "tell me" number, nothing = fine. One pieces are never "low", only sold out.
const stockLevel = (i) => (i.qty <= 0 ? 'out' : i.kind === 'variant' && i.qty <= (i.low_at ?? 3) ? 'run' : 'ok');
const stockPill = (i) => `<span class="${{ out: 'pill-out', run: 'pill-run', ok: 'good' }[stockLevel(i)]}">${stockWord(i)}${stockLevel(i) === 'run' ? ' · running low' : ''}</span>`; // the colour always comes with the words
const stockWord = (i) => (i.kind === 'piece' ? (i.qty > 0 ? 'In stock' : 'Sold out') : i.qty > 0 ? `${i.qty} in stock` : 'Sold out');
const stkQuery = () => `q=${encodeURIComponent($('q').value.trim())}&category=${encodeURIComponent($('stCat').value)}&status=${$('stStatus').value}&sort=${$('stSort').value}`;

let timer;
$('q').oninput = () => { clearTimeout(timer); timer = setTimeout(loadStock, 250); };
for (const id of ['stCat', 'stStatus', 'stSort']) $(id).onchange = loadStock;

async function loadStock() { // a fresh list: new search or filter
  stk = { offset: 0, next: null, loading: false, gen: stk.gen + 1, shown: 0 };
  $('list').innerHTML = ''; $('stkEnd').textContent = ''; $('stkMore').hidden = true;
  if ($('stCat').options.length <= 1) fillStockCategories();
  await loadMoreStock();
  drawPickBar();
}
async function fillStockCategories() {
  try {
    const list = await api('api/categories');
    $('stCat').innerHTML = '<option value="">All categories</option>' + list.filter((c) => c.active || c.products).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('') + '<option value="none">No category</option>';
  } catch (e) { /* the filter just stays on "All" */ }
}
async function loadMoreStock() {
  if (stk.loading || (stk.shown > 0 && stk.next === null) || stk.shown >= STK_MAX) return;
  stk.loading = true; const gen = stk.gen;
  try {
    const r = await api(`api/stock?${stkQuery()}&offset=${stk.offset}`);
    if (gen !== stk.gen) return; // a newer search has started: drop this answer
    $('stkSummary').innerHTML = `<strong>${fmtN(r.totals.products)}</strong> products · <strong>${fmtN(r.totals.pieces)}</strong> pieces · <span class="${r.totals.sold_out ? 'low' : ''}"><strong>${fmtN(r.totals.sold_out)}</strong> sold out</span>`;
    $('list').insertAdjacentHTML('beforeend', r.products.map(productCard).join(''));
    stk.shown += r.products.length; stk.next = r.next; stk.offset = r.next ?? stk.offset;
    $('stkEnd').textContent = !stk.shown ? '' : stk.next === null ? '' : stk.shown >= STK_MAX ? `Showing the first ${STK_MAX}. Search or choose a category to find the rest.` : 'Loading more…';
    $('stkMore').hidden = stk.next === null || stk.shown >= STK_MAX;
    if (stk.next !== null && stk.shown < STK_MAX) setTimeout(() => { if (nearEnd()) loadMoreStock(); }, 0); // a tall screen may still show the end of the list
    if (!stk.shown) $('list').innerHTML = `<p class="muted">${$('q').value || $('stCat').value || $('stStatus').value !== 'all' ? 'Nothing matches. Try fewer words, or clear the filters.' : 'Nothing here yet. Add a product first.'}</p>`;
  } catch (e) { if (gen === stk.gen) $('stkEnd').textContent = e.message; }
  finally { if (gen === stk.gen) stk.loading = false; }
}
const nearEnd = () => $('stock').offsetParent !== null && $('stkSentinel').getBoundingClientRect().top < window.innerHeight + 400;
new IntersectionObserver((e) => { if (e[0].isIntersecting && nearEnd()) loadMoreStock(); }, { rootMargin: '400px' }).observe($('stkSentinel'));
$('stkMore').onclick = loadMoreStock;
window.addEventListener('scroll', () => { if (!stk.loading && nearEnd()) loadMoreStock(); }, { passive: true }); // the observer alone can miss a quick scroll

function productCard(p) {
  const price = p.price_lo_paise === p.price_hi_paise ? rp(p.price_lo_paise) : `${rp(p.price_lo_paise)} – ${rp(p.price_hi_paise)}`;
  // red beats orange: any size sold out makes the card red, a size running low makes it orange
  const lvl = p.sold_out || p.sold_out_sizes ? 'out' : p.low_sizes ? 'run' : 'ok';
  const state = p.sold_out ? '<span class="pill-out">Sold out</span>' : `<span class="${p.low_sizes ? 'run' : 'good'}">${fmtN(p.qty)} in stock</span>${p.low_sizes ? ` · <span class="pill-run">${p.low_sizes} running low</span>` : ''}${p.sold_out_sizes ? ` · <span class="pill-out">${p.sold_out_sizes} sold out</span>` : ''}`;
  return `<div class="card s-${lvl}" data-prod="${p.id}"><div class="row"><div style="min-width:0"><strong>${esc(p.name)}</strong>
    <div class="muted">${esc(p.category || 'No category')}${p.style_code ? ' · ' + esc(p.style_code) : ''}</div></div><div class="price" style="text-align:right">${price}</div></div>
    <div class="row muted" style="margin-top:6px"><span style="white-space:nowrap">${p.has_piece && p.sizes === 1 ? 'One piece' : `${p.sizes} size${p.sizes === 1 ? '' : 's'}`}</span><span>${state}</span></div>
    <div class="row" style="margin-top:8px;justify-content:flex-start;gap:8px;flex-wrap:wrap"><button class="ghost" data-open="${p.id}">Show sizes</button>
      <button class="ghost" data-admin data-lowat="${p.id}" data-cur="${p.low_at ?? 3}">Low-stock number: ${p.low_at ?? 3}</button>
      <button class="ghost" data-admin data-addsize="${p.id}" data-pname="${esc(p.name)}" data-style="${esc(p.style_code || '')}" data-piece="${p.has_piece ? 1 : 0}">+ Add a size</button><button class="ghost" data-admin data-delprod="${p.id}" data-pname="${esc(p.name)}" style="color:var(--bad)">Delete product</button></div>
    <div class="sizes" hidden></div></div>`;
}
function variantRow(i) {
  return `<div class="var s-${stockLevel(i)}" ${i.match ? 'style="background:var(--accent-soft);border-radius:10px;padding:6px 8px"' : ''}><div class="row"><div><strong>${esc(describe(i)) || 'One item'}</strong>
    <div class="muted">Barcode ${esc(i.barcode)}${i.sku ? ' · SKU ' + esc(i.sku) : ''}</div></div><div style="text-align:right"><div class="price" style="font-size:17px">${rupees(i.price)}</div><div class="${{ out: 'pill-out', run: 'pill-run', ok: 'good' }[stockLevel(i)]}">${stockWord(i)}${stockLevel(i) === 'run' ? ' · running low' : ''}</div></div></div>
    <div class="row" data-admin style="margin-top:8px"><label style="margin:0;display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" style="width:22px;height:22px" data-pick="${i.id}" ${picked.has(i.id) ? 'checked' : ''}> Print label</label>
      <input type="number" min="1" max="200" value="${picked.get(i.id) ?? Math.max(i.qty, 1)}" style="width:80px" data-copies="${i.id}" aria-label="How many labels"></div>
    <div class="row" data-admin style="margin-top:6px;justify-content:flex-start;gap:8px;flex-wrap:wrap">
      ${i.kind === 'variant' ? `<button class="ghost" data-adj="${i.id}">Change stock</button>` : ''}
      <button class="ghost" data-price="${i.id}" data-cur="${i.price}">Change price</button><button class="ghost" data-sku="${i.id}" data-cur="${esc(i.sku || '')}">Change SKU</button><button class="ghost" data-delitem="${i.id}" data-what="${esc(describe(i) || 'this item')}" style="color:var(--bad)">Delete</button></div></div>`;
}
async function openSizes(card) {
  const box = card.querySelector('.sizes'), btn = card.querySelector('[data-open]');
  if (!box.hidden) { box.hidden = true; btn.textContent = 'Show sizes'; return; }
  btn.disabled = true;
  try {
    const r = await api(`api/stock/${card.dataset.prod}?q=${encodeURIComponent($('q').value.trim())}`);
    box.innerHTML = r.items.map(variantRow).join('') || '<p class="muted">No sizes.</p>'; box.hidden = false; btn.textContent = 'Hide sizes';
  } catch (e) { alert(e.message); } finally { btn.disabled = false; }
}
async function refreshCard(card) { // after a stock or price change: this product's numbers and its sizes, not the whole list
  const open = !card.querySelector('.sizes').hidden;
  const pid = card.dataset.prod;
  const fresh = await api(`api/stock/${pid}`);
  const sum = fresh.items.reduce((a, i) => ({ qty: a.qty + Math.max(i.qty, 0), lo: Math.min(a.lo, i.price_paise), hi: Math.max(a.hi, i.price_paise), low: a.low + (stockLevel(i) === 'run' ? 1 : 0), out: a.out + (i.qty <= 0 ? 1 : 0) }), { qty: 0, lo: Infinity, hi: 0, low: 0, out: 0 });
  const p = { ...fresh.product, sizes: fresh.items.length, qty: sum.qty, price_lo_paise: sum.lo, price_hi_paise: sum.hi, low_sizes: sum.low, sold_out_sizes: sum.out, has_piece: fresh.items.some((i) => i.kind === 'piece'), sold_out: sum.qty <= 0 };
  const holder = document.createElement('div'); holder.innerHTML = productCard(p);
  card.replaceWith(holder.firstElementChild);
  if (open) openSizes(document.querySelector(`[data-prod="${pid}"]`));
}

$('list').onchange = (e) => {
  const id = Number(e.target.dataset.pick || e.target.dataset.copies);
  if (!id) return;
  const copies = Number(document.querySelector(`[data-copies="${id}"]`).value) || 1;
  if (document.querySelector(`[data-pick="${id}"]`).checked) picked.set(id, copies); else picked.delete(id);
  drawPickBar();
};
function drawPickBar() {
  const n = picked.size;
  $('pickCount').textContent = n ? `${n} label${n === 1 ? '' : 's'} chosen` : 'No labels chosen';
  $('printSel').hidden = !n; $('pickClear').hidden = !n;
  $('printSel').textContent = `Print labels for ${n} ${n === 1 ? 'size' : 'sizes'}`;
}
$('stkBarcodes').onclick = () => downloadBarcodes(0, stkQuery(), (t, ok) => { $('pickNote').textContent = t.replace(/<[^>]*>/g, ''); }).catch((e) => { $('pickNote').textContent = e.message; });
$('pickClear').onclick = () => { picked.clear(); document.querySelectorAll('[data-pick]').forEach((c) => (c.checked = false)); $('pickNote').textContent = ''; drawPickBar(); };
$('pickAll').onclick = async () => {
  try {
    const r = await api(`api/labels/select?${stkQuery()}`);
    for (const i of r.items) picked.set(i.id, Math.max(i.qty, 1));
    document.querySelectorAll('[data-pick]').forEach((c) => (c.checked = picked.has(Number(c.dataset.pick))));
    $('pickNote').textContent = r.capped ? `Chose the first ${r.cap}. Print these, then choose the rest.` : `Chose all ${r.items.length} that match.`;
    drawPickBar();
  } catch (e) { $('pickNote').textContent = e.message; }
};
$('list').onclick = async (e) => {
  const card = e.target.closest('[data-prod]');
  const d = e.target.dataset;
  if (d.open) return openSizes(card);
  if (d.addsize) return openAdd({ product_id: Number(d.addsize), name: d.pname, kind: d.piece === '1' ? 'piece' : 'variant', style_code: d.style });
  try {
    if (d.price) { // a new selling price (with GST); bills already made keep the price they were made at
      const next = prompt('New price with GST (₹)?', d.cur);
      if (next === null || next.trim() === '') return;
      if (!(Number(next) > 0)) return alert('Enter the price as a number, more than zero.');
      await api(`api/items/${d.price}/price`, { method: 'PUT', body: { price: next.trim() } }); return refreshCard(card);
    }
    if (d.delitem || d.delprod) { // a wrong entry: gone for good if it was never sold or bought, otherwise only taken out of stock
      const what = d.delitem ? `${d.what} of this product` : `"${d.pname}" with all its sizes`;
      if (!confirm(`Delete ${what}?\n\nIf it was never sold or entered on a supplier bill, it is removed completely. Otherwise it leaves your stock, and old bills stay as they are. This cannot be undone.`)) return;
      const r = await api(`api/${d.delitem ? 'items' : 'products'}/${d.delitem || d.delprod}/delete`, { method: 'POST', body: {} });
      if (d.delitem) picked.delete(Number(d.delitem)); else picked.clear();
      drawPickBar(); await loadStock();
      return alert(r.hidden ? 'Removed from stock. It is still shown on the old bills it was part of.' : 'Deleted.');
    }
    if (d.lowat) { // the number this product turns orange at; sizes with this many or fewer (but not none) show "running low"
      const next = prompt('Tell me when the quantity is down to (0 to 10000)?', d.cur);
      if (next === null) return;
      if (!/^\d{1,5}$/.test(next.trim()) || Number(next) > 10000) return alert('Enter a whole number from 0 to 10,000.');
      await api(`api/products/${d.lowat}`, { method: 'PUT', body: { low_at: next.trim() } }); return refreshCard(card);
    }
    if (d.sku) {
      const next = prompt('SKU (your own code for this size and colour)?', d.cur);
      if (next === null || next.trim() === '') return;
      await api(`api/items/${d.sku}/sku`, { method: 'PUT', body: { sku: next.trim() } }); return refreshCard(card);
    }
    if (d.adj) {
      const delta = Number(prompt('Add or remove how many? Use a minus sign to remove, e.g. -2'));
      if (!delta) return;
      const reason = prompt('Why? (e.g. New stock from supplier, damaged, counted again)');
      if (!reason) return;
      await api(`api/items/${d.adj}/stock`, { method: 'POST', body: { delta, reason } }); return refreshCard(card);
    }
  } catch (err) { alert(err.message); }
};
$('printSel').onclick = () => {
  if (!picked.size) return alert('Tick the sizes you want labels for.');
  show('labels');
};

// ================= ADD PRODUCT =================
// Type sizes (and colours) with commas; a row appears for each, with its own price, quantity, SKU and (once saved) its own barcode.
const { parseList, skuBase } = TilloList;
let cats = [], addKind = 'variant', addRows = [], addRemoved = new Set(), addTarget = null, styleEdited = false, hsnEdited = false, addFresh = false;
const SIZE_CHIPS = ['S', 'M', 'L', 'XL', 'XXL', 'Free'];
const rowKey = (r) => `${r.size.toLowerCase()}|${r.colour.toLowerCase()}`;
const rowName = (r) => [r.size, r.colour].filter(Boolean).join(' · ') || 'One item (no size or colour)';

async function loadCategories() {
  try { cats = await api('api/categories'); } catch (e) { cats = []; }
  const keep = $('pCat').value;
  $('pCat').innerHTML = '<option value="">No category</option>' + cats.filter((c) => c.active).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('') + '<option value="__new">+ Add new category</option>';
  if ([...$('pCat').options].some((o) => o.value === keep)) $('pCat').value = keep;
}
// Called by every button that starts a new product (or adds sizes to one). `target` is set when adding to a product that exists.
function openAdd(target = null, { noStock = false } = {}) {
  addFresh = true; addTarget = target; addNoStock = noStock;
  show('add');
}
let addNoStock = false;
async function startAdd() {
  if (addFresh) {
    addFresh = false;
    for (const id of ['pName', 'pHsn', 'pStyle', 'pSizes', 'pColours', 'samePrice', 'pCatNew']) $(id).value = '';
    $('pGst').value = '5'; $('pLow').value = '3'; $('pCat').value = ''; $('pGstMode').hidden = true; $('newCatBox').hidden = true; $('pNoStock').checked = addNoStock; msg($('addMsg'), '');
    styleEdited = false; hsnEdited = false; addRows = []; addRemoved = new Set();
    addKind = addTarget?.kind ?? 'variant';
    $('addTop').hidden = !!addTarget;
    $('addTitle').textContent = addTarget ? `Add sizes to ${addTarget.name}` : 'Add product';
    $('save').textContent = addTarget ? 'Save the new sizes' : 'Save and make barcodes';
  }
  await loadCategories();
  if (!addTarget) api('api/tax').then((t) => { $('pGstMode').hidden = !t.default_rule_id && !t.categories.some((c) => c.gst_rule_id); if (!$('pGstMode').hidden) $('pGstMode').value = 'rule'; }).catch(() => {});
  drawKind(); drawSizeChips(); rebuildGrid();
  if (!addTarget && !$('pStyle').value) suggestStyle();
}
async function suggestStyle() {
  if (styleEdited || addTarget) return;
  const id = /^\d+$/.test($('pCat').value) ? $('pCat').value : '';
  try { const r = await api('api/style-code' + (id ? '?category_id=' + id : '')); if (!styleEdited) { $('pStyle').value = r.style_code; refreshSkus(); } } catch (e) { /* the server makes one on save */ }
}
function drawKind() {
  document.querySelectorAll('#pKindPick .choice').forEach((b) => b.classList.toggle('on', b.dataset.kind === addKind));
  $('sizesLbl').textContent = addKind === 'piece' ? 'Sizes (leave empty for a saree)' : 'Sizes';
}
function drawSizeChips() {
  const have = new Set(parseList($('pSizes').value).map((x) => x.toLowerCase()));
  $('sizeChips').innerHTML = SIZE_CHIPS.map((z) => `<button type="button" class="ghost ${have.has(z.toLowerCase()) ? 'chip-on' : ''}" data-chip="${z}">${z}</button>`).join('');
}
function styleNow() { return addTarget ? (addTarget.style_code || '') : $('pStyle').value.trim().toUpperCase().replace(/\s+/g, ''); }
function rebuildGrid() {
  const sizes = parseList($('pSizes').value), colours = parseList($('pColours').value);
  const combos = [];
  for (const sz of sizes.length ? sizes : ['']) for (const co of colours.length ? colours : ['']) combos.push({ size: sz, colour: co });
  const keys = new Set(combos.map(rowKey));
  for (const k of [...addRemoved]) if (!keys.has(k)) addRemoved.delete(k);
  const old = new Map(addRows.map((r) => [rowKey(r), r]));
  addRows = combos.filter((c) => !addRemoved.has(rowKey(c))).slice(0, 100).map((c) => old.get(rowKey(c)) ?? { ...c, price: '', qty: '1', sku: '', skuEdited: false });
  drawGrid();
}
function drawGrid() {
  const piece = addKind === 'piece' && !addTarget || addTarget?.kind === 'piece', later = $('pNoStock').checked;
  $('vars').innerHTML = addRows.length ? addRows.map((r, n) => `<div class="card var">
    <div class="row"><strong>${esc(rowName(r))}</strong><button type="button" class="ghost" data-rm="${n}">Remove</button></div>
    <div class="grid2"><div><label>Price (with GST)</label><input data-n="${n}" data-f="price" inputmode="decimal" placeholder="₹" value="${esc(r.price)}"></div>
      <div ${piece || later ? 'hidden' : ''}><label>Quantity received</label><input data-n="${n}" data-f="qty" inputmode="numeric" value="${esc(r.qty)}"></div></div>
    <label>SKU <span class="muted" style="font-weight:400">(made for you, you can change it)</span></label><input data-n="${n}" data-f="sku" autocapitalize="characters" value="${esc(r.skuEdited ? r.sku : skuBase(styleNow(), r.size, r.colour))}"></div>`).join('')
    : '<p class="muted">All rows were removed. Type a size above to add one again.</p>';
}
function refreshSkus() { // style code changed: rows whose SKU nobody edited follow it
  document.querySelectorAll('#vars [data-f=sku]').forEach((el) => { const r = addRows[el.dataset.n]; if (r && !r.skuEdited) el.value = skuBase(styleNow(), r.size, r.colour); });
}
$('pSizes').oninput = () => { drawSizeChips(); rebuildGrid(); };
$('pColours').oninput = rebuildGrid;
$('sizeChips').onclick = (e) => {
  const z = e.target.dataset.chip; if (!z) return;
  const have = parseList($('pSizes').value), at = have.findIndex((x) => x.toLowerCase() === z.toLowerCase());
  if (at >= 0) have.splice(at, 1); else have.push(z);
  $('pSizes').value = have.join(', '); drawSizeChips(); rebuildGrid();
};
$('pKindPick').onclick = (e) => { const b = e.target.closest('[data-kind]'); if (!b) return; addKind = b.dataset.kind; drawKind(); drawGrid(); };
$('pNoStock').onchange = drawGrid;
$('vars').oninput = (e) => {
  const { n, f } = e.target.dataset; if (n === undefined) return;
  addRows[n][f] = e.target.value; if (f === 'sku') addRows[n].skuEdited = e.target.value.trim() !== '';
};
$('vars').onclick = (e) => { if (e.target.dataset.rm === undefined) return; addRemoved.add(rowKey(addRows[e.target.dataset.rm])); addRows.splice(e.target.dataset.rm, 1); drawGrid(); };
$('samePriceBtn').onclick = () => { if (!$('samePrice').value.trim()) return; for (const r of addRows) r.price = $('samePrice').value.trim(); drawGrid(); };
$('pStyle').oninput = () => { styleEdited = true; refreshSkus(); };
$('pHsn').oninput = () => { hsnEdited = true; };
$('pCat').onchange = () => {
  $('newCatBox').hidden = $('pCat').value !== '__new';
  if ($('pCat').value === '__new') return $('pCatNew').focus();
  const c = cats.find((x) => String(x.id) === $('pCat').value);
  if (c?.hsn && !hsnEdited) $('pHsn').value = c.hsn;
  suggestStyle();
};
$('pCatAdd').onclick = async () => {
  try {
    const c = await api('api/categories', { method: 'POST', body: { name: $('pCatNew').value } });
    $('pCatNew').value = ''; $('newCatBox').hidden = true;
    await loadCategories(); $('pCat').value = String(c.id); suggestStyle(); msg($('addMsg'), '');
  } catch (e) { msg($('addMsg'), esc(e.message)); }
};
$('newProduct').onclick = () => openAdd();

$('save').onclick = async () => {
  const bad = addRows.find((r) => !(Number(r.price) > 0));
  if (!addRows.length) return msg($('addMsg'), 'Add at least one size.');
  if (bad) return msg($('addMsg'), `Enter a price for ${esc(rowName(bad))}.`);
  if (!addTarget && !$('pName').value.trim()) return msg($('addMsg'), 'Enter the product name.');
  if ($('pCat').value === '__new') return msg($('addMsg'), 'Type the new category and tap Add, or choose one from the list.');
  const variants = addRows.map((r) => ({ size: r.size, colour: r.colour, price: r.price, qty: r.qty, ...(r.skuEdited ? { sku: r.sku } : {}) }));
  $('save').disabled = true; msg($('addMsg'), '');
  try {
    const made = addTarget
      ? await api(`api/products/${addTarget.product_id}/items`, { method: 'POST', body: { kind: addTarget.kind, no_stock: $('pNoStock').checked, variants } })
      : await api('api/products', { method: 'POST', body: { name: $('pName').value, category_id: /^\d+$/.test($('pCat').value) ? $('pCat').value : undefined, hsn: $('pHsn').value, ...($('pGstMode').hidden || $('pGstMode').value === 'fixed' ? { gst_rate: $('pGst').value } : { gst_mode: 'rule' }),
        style_code: styleEdited && $('pStyle').value.trim() ? $('pStyle').value : undefined, kind: addKind, low_at: $('pLow').value.trim(), no_stock: $('pNoStock').checked, variants } });
    for (const m of made) picked.set(m.id, Math.max(m.qty, 1)); // the new sizes are ticked for the print center
    addFresh = true; addTarget = null; addNoStock = false;
    showDone({ parent: 'stock', title: `${made[0].name} saved`, sub: `${made.length} ${made.length === 1 ? 'item' : 'items'}, each with its own barcode`,
      html: `<div class="card donelist">${made.map((m) => `<div class="row"><span>${esc(describe(m)) || 'One item'}<div class="muted">Barcode ${esc(m.barcode)}${m.sku ? ' · ' + esc(m.sku) : ''}</div></span><span style="text-align:right"><strong>${rupees(m.price)}</strong><div class="muted">${m.kind === 'piece' ? '1 piece' : m.qty + ' in stock'}</div></span></div>`).join('')}</div>`,
      actions: [{ label: 'Print labels', act: 'printNew', cta: true }, { label: 'Add another product', act: 'addAnother', ghost: true }, { label: 'Back to stock', act: 'toStock', ghost: true }] });
  } catch (e) {
    msg($('addMsg'), esc(e.message));
  } finally { $('save').disabled = false; }
};

DONE_ACTS.newBuy = () => show('buy');
DONE_ACTS.newOrder = () => show('orderNew');
DONE_ACTS.toOrders = () => show('orders');
DONE_ACTS.addAnother = () => openAdd();
DONE_ACTS.printNew = () => { show('labels'); };
DONE_ACTS.printArrived = () => { show('labels'); };
DONE_ACTS.toStock = () => show('stock');

// ================= DUES (customers + bills) =================
let dtimer;
$('cq').oninput = () => { clearTimeout(dtimer); dtimer = setTimeout(loadDues, 200); };
async function loadDues() {
  const adm = isAdmin();
  const [customers, bills, suppliers, purchases] = await Promise.all([api('api/customers?q=' + encodeURIComponent($('cq').value)), api('api/bills'), adm ? api('api/suppliers') : [], adm ? api('api/purchases') : []]);
  if (adm) renderSuppliers(suppliers, purchases);
  $('custList').innerHTML = customers.length ? customers.map((c) => `<div class="card"><div class="row"><div><strong>${esc(c.name || 'No name')}</strong>
    <div class="muted">${esc(c.mobile)}</div></div>
    <div class="price ${c.balance_paise > 0 ? 'low' : c.balance_paise < 0 ? 'good' : ''}">${c.balance_paise > 0 ? 'Owes ' + rp(c.balance_paise) : c.balance_paise < 0 ? 'Advance ' + rp(-c.balance_paise) : 'Clear'}</div></div>
    <div class="row" style="margin-top:8px"><button class="ghost" data-recv="${c.id}">Receive payment</button></div></div>`).join('')
    : '<p class="muted">No customers yet. They are added when you bill with a mobile number.</p>';
  $('billList').innerHTML = bills.length ? bills.map((b) => `<div class="card"><div class="row"><div><strong>${esc(b.invoice_no)}</strong>
    <div class="muted">${esc(b.customer_name || b.mobile || 'Walk-in')} · ${esc(b.created_at.slice(0, 10))}</div></div>
    <div class="price">${rp(b.total_paise)}</div></div>
    <div class="row" style="margin-top:8px"><span class="${b.status === 'cancelled' ? 'low' : 'muted'}">${b.status === 'cancelled' ? 'Cancelled' : b.paid_paise < b.total_paise ? 'Part paid' : 'Paid'}${b.returned_paise ? ` · returned ${rp(b.returned_paise)}` : ''}</span>
    <span><a class="ghost" style="display:inline-block;margin:0;padding:9px 13px" href="invoice.html?t=${b.share_token}&from=app">Invoice</a>
    ${b.status === 'active' ? `<button class="ghost" data-return="${b.id}">Return</button> <button class="ghost" data-admin data-cancel="${b.id}">Cancel</button>` : ''}</span></div></div>`).join('')
    : '<p class="muted">No bills yet.</p>';
}
$('dues').onclick = async (e) => {
  try {
    if (e.target.dataset.recv) {
      const amount = prompt('Amount received (₹)?');
      if (!amount) return;
      const method = (prompt('Paid by? cash, upi or card', 'cash') || '').toLowerCase();
      await api(`api/customers/${e.target.dataset.recv}/payments`, { method: 'POST', body: { amount, method } });
      loadDues();
    } else if (e.target.dataset.return) {
      show('returns'); await selectBill(Number(e.target.dataset.return));
    } else if (e.target.dataset.pay) {
      const amount = prompt('Amount paid to the supplier (₹)?');
      if (!amount) return;
      const method = (prompt('Paid by? cash, upi, card or bank', 'bank') || '').toLowerCase();
      await api(`api/suppliers/${e.target.dataset.pay}/payments`, { method: 'POST', body: { amount, method } });
      loadDues();
    } else if (e.target.dataset.files) {
      openReceipts(Number(e.target.dataset.files), e.target.dataset.title);
    } else if (e.target.dataset.pcancel) {
      const reason = prompt('Why is this supplier bill being cancelled? The stock it added will be removed.');
      if (!reason) return;
      await api(`api/purchases/${e.target.dataset.pcancel}/cancel`, { method: 'POST', body: { reason } });
      loadDues();
    } else if (e.target.dataset.cancel) {
      const reason = prompt('Why is this bill being cancelled? Goods go back into stock.');
      if (!reason) return;
      await api(`api/bills/${e.target.dataset.cancel}/cancel`, { method: 'POST', body: { reason } });
      loadDues();
    }
  } catch (err) { alert(err.message); }
};

// ================= SHOP SETTINGS =================
const shopFields = { shop_name: 'sName', gstin: 'sGstin', state: 'sState', address: 'sAddr', phone: 'sPhone', invoice_prefix: 'sPrefix', return_days: 'sReturnDays', tagline: 'sTagline' };
// Look and feel: the choice previews at once, and is only kept when Save is pressed.
let look = { theme: 'silk', brand_color: '' };
function drawLook() {
  $('themePick').innerHTML = Object.entries(Theme.THEMES).map(([id, t]) =>
    `<button type="button" data-theme-id="${id}" class="${look.theme === id ? 'on' : ''}"><div class="sw"><i style="background:${t.bg}"></i><i style="background:${t.brand}"></i><i style="background:${t.soft}"></i><i style="background:${t.ink}"></i></div><b>${esc(t.name)}</b><small>${esc(t.note)}</small></button>`).join('');
  const t = Theme.resolve(look);
  $('sBrandColor').value = Theme.isHex(look.brand_color) ? look.brand_color : t.brand;
  $('sBrandColor').disabled = t.dark;
  $('brandNote').textContent = t.dark ? 'The dark theme uses its own gold. Pick a light theme to use your own colour.'
    : t.custom ? 'Your colour is made a little darker if needed so white text stays easy to read.' : '';
  Theme.apply({ ...settings, ...look, shop_name: $('sName').value || settings.shop_name, tagline: $('sTagline').value });
}
$('themePick').onclick = (e) => { const b = e.target.closest('[data-theme-id]'); if (!b) return; look.theme = b.dataset.themeId; drawLook(); };
$('sBrandColor').oninput = () => { look.brand_color = $('sBrandColor').value; drawLook(); };
$('clearBrand').onclick = () => { look.brand_color = ''; drawLook(); };
$('sTagline').oninput = () => Theme.apply({ ...settings, ...look, tagline: $('sTagline').value });
async function loadShop() {
  drawSecurity();
  if (isAdmin()) drawUsage();
  settings = await api('api/settings');
  for (const [k, id] of Object.entries(shopFields)) $(id).value = settings[k] ?? '';
  look = { theme: settings.theme || 'silk', brand_color: settings.brand_color || '' };
  drawLook();
  drawLogo();
}
// ---- the shop's logo: shrunk to a small PNG on the phone, then checked again by the server
function drawLogo() {
  const has = !!settings.logo_v;
  $('logoImg').hidden = !has; $('logoNone').hidden = has; $('logoRemove').hidden = !has;
  if (has) $('logoImg').src = 'api/logo?v=' + encodeURIComponent(settings.logo_v); else $('logoImg').removeAttribute('src');
  $('logoPickTxt').textContent = has ? 'Change picture' : 'Choose a picture';
  Theme.remember(settings); Theme.apply({ ...settings, ...look });
}
async function shrink(file) {
  if (!/^image\/(png|jpeg)$/.test(file.type)) throw new Error('Choose a PNG or JPEG picture (photos from the gallery are fine).');
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { throw new Error('That picture could not be opened. Try another one.'); }
  for (const side of [480, 360, 240, 160]) {                       // biggest that fits under the server's limit
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/png');                           // PNG keeps a see-through background
    if (url.length < 230000) return url;
  }
  throw new Error('That picture is too detailed to use as a logo. Try a simpler one.');
}
$('logoFile').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  msg($('logoMsg'), '');
  try {
    const image = await shrink(file);
    const r = await api('api/logo', { method: 'PUT', body: { image } });
    settings = { ...settings, logo_v: r.logo_v }; drawLogo();
    msg($('logoMsg'), 'Logo saved.', true);
  } catch (err) { msg($('logoMsg'), esc(err.message)); }
};
$('logoRemove').onclick = async () => {
  if (!confirm('Remove your logo from invoices and the app?')) return;
  try { await api('api/logo/remove', { method: 'POST', body: {} }); settings = { ...settings, logo_v: '' }; drawLogo(); msg($('logoMsg'), 'Logo removed.', true); }
  catch (err) { msg($('logoMsg'), esc(err.message)); }
};
$('saveShop').onclick = async () => {
  try {
    const body = Object.fromEntries(Object.entries(shopFields).map(([k, id]) => [k, $(id).value]));
    settings = await api('api/settings', { method: 'PUT', body: { ...body, ...look } });
    Theme.remember(settings); Theme.apply(settings);
    msg($('shopMsg'), 'Saved.', true);
  } catch (e) { msg($('shopMsg'), esc(e.message)); }
};

// ---- Dues: customers / suppliers switch
function pane(which) {
  $('custPane').hidden = which !== 'cust'; $('supPane').hidden = which !== 'sup';
  $('segCust').classList.toggle('on', which === 'cust'); $('segSup').classList.toggle('on', which === 'sup');
}
$('segCust').onclick = () => pane('cust');
$('segSup').onclick = () => pane('sup');
pane('cust');

function renderSuppliers(suppliers, purchases) {
  $('supList').innerHTML = suppliers.length ? suppliers.map((s) => `<div class="card"><div class="row"><div><strong>${esc(s.name)}</strong>
    <div class="muted">${esc(s.phone)} ${esc(s.gstin)}</div></div>
    <div class="price ${s.payable_paise > 0 ? 'low' : s.payable_paise < 0 ? 'good' : ''}">${s.payable_paise > 0 ? 'You owe ' + rp(s.payable_paise) : s.payable_paise < 0 ? 'Advance ' + rp(-s.payable_paise) : 'Clear'}</div></div>
    <div class="row" style="margin-top:8px"><button class="ghost" data-pay="${s.id}">Pay supplier</button></div></div>`).join('')
    : '<p class="muted">No suppliers yet. Add one on the Buy screen.</p>';
  $('purchList').innerHTML = purchases.length ? purchases.map((p) => `<div class="card"><div class="row"><div><strong>${esc(p.supplier_name)}</strong>
    <div class="muted">Bill ${esc(p.bill_no)} · ${esc(p.bill_date)}</div></div><div class="price">${rp(p.total_paise)}</div></div>
    <div class="row" style="margin-top:8px"><span class="${p.status === 'cancelled' ? 'low' : 'muted'}">${p.status === 'cancelled' ? 'Cancelled' : p.paid_paise < p.total_paise ? 'Part paid' : 'Paid'}</span>
    <span><button class="ghost" data-files="${p.id}" data-title="${esc(p.supplier_name)} · bill ${esc(p.bill_no)}" aria-label="Photos of this bill">📎 ${p.file_count || 'Add photo'}</button>
    ${p.status === 'active' ? `<button class="ghost" data-pcancel="${p.id}">Cancel</button>` : ''}</span></div></div>`).join('')
    : '<p class="muted">No supplier bills yet.</p>';
}

// ================= BUY (supplier bills) =================
let buyLines = []; // {item, qty, cost, rate}
let buyKey = crypto.randomUUID();

async function loadBuy() {
  const sel = $('bSupplier'), keep = sel.value;
  const suppliers = await api('api/suppliers');
  sel.innerHTML = '<option value="">Choose supplier…</option>' + suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  sel.value = keep;
  if (!$('bDate').value) $('bDate').value = new Date().toLocaleDateString('en-CA');
}
$('newSupBtn').onclick = () => { $('newSup').hidden = !$('newSup').hidden; };
$('nsSave').onclick = async () => {
  try {
    const s = await api('api/suppliers', { method: 'POST', body: { name: $('nsName').value, phone: $('nsPhone').value, gstin: $('nsGstin').value } });
    $('newSup').hidden = true;
    for (const id of ['nsName', 'nsPhone', 'nsGstin']) $(id).value = '';
    await loadBuy();
    $('bSupplier').value = s.id;
  } catch (e) { msg($('buyMsg'), esc(e.message)); }
};
$('bNewProduct').onclick = () => openAdd(null, { noStock: true });

let ftimer;
$('bFind').oninput = () => {
  clearTimeout(ftimer);
  ftimer = setTimeout(async () => {
    const q = $('bFind').value.trim();
    if (!q) { $('bResults').innerHTML = ''; return; }
    const items = (await api('api/items?limit=8&q=' + encodeURIComponent(q))).items;
    $('bResults').innerHTML = items.map((i) => `<div class="card s-${stockLevel(i)}"><div class="row"><div><strong>${esc(i.name)}</strong>
      <div class="muted">${esc(describe(i))} · ${esc(i.barcode)} · ${stockPill(i)}</div></div>
      ${i.kind === 'piece' && i.qty > 0 ? '<span class="muted">Already in stock</span>' : `<button class="ghost" data-add="${i.id}">Add</button>`}</div></div>`).join('')
      || '<p class="muted">No match. Add it as a new product.</p>';
    $('bResults')._items = items;
  }, 200);
};
$('bResults').onclick = (e) => {
  const id = Number(e.target.dataset.add);
  if (!id) return;
  const item = $('bResults')._items.find((i) => i.id === id);
  if (buyLines.some((l) => l.item.id === id)) {
    if (item.kind === 'variant') buyLines.find((l) => l.item.id === id).qty++;
  } else {
    buyLines.push({ item, qty: 1, cost: item.last_cost_paise ? String(item.last_cost_paise / 100) : '', rate: String(item.gst_rate) });
  }
  $('bFind').value = ''; $('bResults').innerHTML = '';
  renderBuyLines();
};

const lineMoney = (l) => {
  const taxable = l.qty * toPaise(l.cost);
  const gst = Math.round((taxable * Number(l.rate || 0)) / 100);
  return { taxable, gst, total: taxable + gst };
};
function renderBuyLines() {
  $('bLines').innerHTML = buyLines.map((l, n) => `<div class="card"><div class="row"><div><strong>${esc(l.item.name)}</strong>
    <div class="muted">${esc(describe(l.item))} · ${esc(l.item.barcode)}</div></div><button class="ghost" data-rm="${n}">Remove</button></div>
    <div class="grid2" style="margin-top:6px">
      <div><label>Quantity</label><input data-i="${n}" data-f="qty" inputmode="numeric" value="${l.qty}" ${l.item.kind === 'piece' ? 'disabled' : ''}></div>
      <div><label>Cost each (no GST)</label><input data-i="${n}" data-f="cost" inputmode="decimal" value="${esc(l.cost)}"></div>
      <div><label>GST %</label><input data-i="${n}" data-f="rate" inputmode="decimal" value="${esc(l.rate)}"></div>
      <div><label>Line total</label><div class="price" id="lt${n}" style="padding-top:8px">${rp(lineMoney(l).total)}</div></div>
    </div></div>`).join('');
  renderBuyTotals();
}
function renderBuyTotals() {
  if (!buyLines.length) { $('bTotals').innerHTML = ''; return; }
  const sum = buyLines.reduce((a, l) => { const m = lineMoney(l); return { t: a.t + m.taxable, g: a.g + m.gst }; }, { t: 0, g: 0 });
  const printed = $('bTotal').value === '' ? null : toPaise($('bTotal').value);
  const diff = printed === null ? 0 : printed - (sum.t + sum.g);
  const paid = ['bCash', 'bUpi', 'bCard', 'bBank'].reduce((a, id) => a + toPaise($(id).value), 0);
  const total = printed ?? sum.t + sum.g;
  $('bTotals').innerHTML = `<div class="card"><div class="row"><span>Items (no GST)</span><span>${rp(sum.t)}</span></div>
    <div class="row"><span>GST</span><span>${rp(sum.g)}</span></div>
    <div class="row price"><span>Items total</span><span>${rp(sum.t + sum.g)}</span></div>
    ${diff ? `<div class="row ${Math.abs(diff) > 10000 ? 'low' : 'muted'}"><span>Difference from printed total</span><span>${rp(diff)}</span></div>` : ''}
    <div class="row ${total - paid > 0 ? 'low' : 'good'}"><span>Left to pay supplier</span><span>${rp(total - paid)}</span></div></div>`;
}
$('bLines').oninput = (e) => {
  const { i, f } = e.target.dataset;
  if (i === undefined) return;
  buyLines[i][f] = e.target.value;
  const t = $('lt' + i); if (t) t.textContent = rp(lineMoney(buyLines[i]).total);
  renderBuyTotals();
};
$('bLines').onclick = (e) => {
  if (e.target.dataset.rm === undefined) return;
  buyLines.splice(e.target.dataset.rm, 1);
  renderBuyLines();
};
for (const id of ['bTotal', 'bCash', 'bUpi', 'bCard', 'bBank']) $(id).oninput = renderBuyTotals;

$('bSave').onclick = async () => {
  $('bSave').disabled = true; msg($('bSaveMsg'), '');
  const payments = [['cash', 'bCash'], ['upi', 'bUpi'], ['card', 'bCard'], ['bank', 'bBank']]
    .filter(([, id]) => toPaise($(id).value) > 0).map(([method, id]) => ({ method, amount: $(id).value }));
  try {
    const pu = await api('api/purchases', { method: 'POST', body: {
      client_key: buyKey, supplier_id: $('bSupplier').value, bill_no: $('bNo').value, bill_date: $('bDate').value,
      bill_total: $('bTotal').value, payments,
      lines: buyLines.map((l) => ({ item_id: l.item.id, qty: l.qty, cost: l.cost, gst_rate: l.rate })) } });
    const failed = await uploadPending(pu.id);
    for (const l of pu.lines) picked.set(l.item_id, l.qty);
    buyLines = []; buyKey = crypto.randomUUID();
    for (const id of ['bNo', 'bTotal', 'bCash', 'bUpi', 'bCard', 'bBank']) $(id).value = '';
    renderBuyLines(); msg($('bSaveMsg'), '');
    showDone({ parent: 'buy', title: `Supplier bill ${pu.bill_no} saved`, sub: `${pu.supplier_name} · ${rp(pu.total_paise)}`,
      html: `<div class="card donelist"><div class="row"><span>Stock updated</span><strong>${pu.lines.length} item${pu.lines.length === 1 ? '' : 's'}</strong></div>
        <div class="row ${pu.due_paise > 0 ? 'low' : 'good'}"><span>${pu.due_paise > 0 ? 'You still owe the supplier' : 'Paid in full'}</span><strong>${pu.due_paise > 0 ? rp(pu.due_paise) : '✓'}</strong></div></div>
        ${(pu.warnings || []).map((w) => `<div class="msg">⚠ ${esc(w)}</div>`).join('')}
        ${failed.length ? `<div class="msg">The bill is saved, but ${failed.length} photo${failed.length === 1 ? '' : 's'} could not be kept (${esc(failed[0])}). Add ${failed.length === 1 ? 'it' : 'them'} again from Dues, under I owe suppliers.</div>` : ''}`,
      actions: [{ label: 'Print labels for what arrived', act: 'printArrived', cta: true },
        { label: 'Enter another supplier bill', act: 'newBuy', ghost: true }, { label: 'Back to stock', act: 'toStock', ghost: true }] });
  } catch (e) {
    msg($('bSaveMsg'), esc(e.message));
  } finally {
    $('bSave').disabled = false;
  }
};

// ================= ORDERS (stitching and embroidery) =================
const TEMPLATES = { // measurement fields per garment, in inches
  'Blouse': ['Bust', 'Waist', 'Shoulder', 'Sleeve length', 'Sleeve round', 'Armhole', 'Blouse length', 'Front neck depth', 'Back neck depth'],
  'Kurti / Salwar': ['Bust', 'Waist', 'Hip', 'Shoulder', 'Kurti length', 'Sleeve length', 'Sleeve round', 'Bottom length'],
  'Lehenga': ['Waist', 'Hip', 'Lehenga length'],
  'Saree fall & pico': [],
  'Other': [],
};
const KIND_NAMES = { stitching: 'Stitching', embroidery: 'Embroidery', alteration: 'Alteration', other: 'Other' };
const STATUS_NAMES = { received: 'Received', cutting: 'Cutting', stitching: 'Stitching', ready: 'Ready', delivered: 'Delivered', cancelled: 'Cancelled' };
let orderScope = 'active';

const dateText = (d) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');
const waLink = (mobile, text) => `https://wa.me/91${mobile}?text=${encodeURIComponent(text)}`;

async function loadOrders() {
  const list = await api(`api/orders?scope=${orderScope}&q=${encodeURIComponent($('oq').value)}`);
  $('orderList').innerHTML = list.length ? list.map((o) => {
    const open = orderScope === 'active';
    return `<div class="card"><div class="row"><div><strong>${esc(o.order_no)}</strong> · ${esc(o.customer_name || 'No name')}
      <div class="muted">${esc(o.mobile)} · ${esc(o.summary)}</div></div>
      <div style="text-align:right"><div class="${o.overdue ? 'low' : ''}"><strong>${o.overdue ? 'Overdue ' : 'Due '}${esc(dateText(o.due_date))}</strong></div>
      <div class="muted">${o.balance_paise > 0 && o.status !== 'cancelled' ? 'Balance ' + rp(o.balance_paise) : ''}</div></div></div>
      ${o.tailor ? `<div class="muted" style="margin-top:4px">Tailor: ${esc(o.tailor)}</div>` : ''}
      ${open ? `<div class="row" style="margin-top:10px"><select data-status="${o.id}" style="width:auto">
        ${['received', 'cutting', 'stitching', 'ready'].map((s) => `<option value="${s}" ${o.status === s ? 'selected' : ''}>${STATUS_NAMES[s]}</option>`).join('')}</select>
        ${o.status === 'ready' ? `<button class="primary cta" style="margin:0;width:auto;padding:10px 14px" data-deliver="${o.id}">Deliver</button>` : ''}</div>
        <div class="row" style="margin-top:8px;flex-wrap:wrap;justify-content:flex-start">
          <a class="ghost" style="display:inline-block;margin:0;padding:9px 13px" href="jobsheet.html?id=${o.id}&from=app">Job sheet</a>
          <button class="ghost" data-tailor="${o.id}">Tailor</button>
          <button class="ghost" data-adv="${o.id}">Advance</button>
          ${o.status === 'ready' ? `<button class="ghost" data-ready-msg="${o.id}">Tell customer</button>` : ''}
          <button class="ghost" data-admin data-ocancel="${o.id}">Cancel</button></div>`
      : `<div class="row" style="margin-top:8px"><span class="${o.status === 'cancelled' ? 'low' : 'good'}">${STATUS_NAMES[o.status]}</span></div>`}</div>`;
  }).join('') : `<p class="muted">${orderScope === 'active' ? 'No open orders.' : 'Nothing delivered or cancelled yet.'}</p>`;
}
let otimer;
$('oq').oninput = () => { clearTimeout(otimer); otimer = setTimeout(loadOrders, 200); };
$('oActive').onclick = () => { orderScope = 'active'; $('oActive').classList.add('on'); $('oDone').classList.remove('on'); $('deliverPanel').innerHTML = ''; loadOrders(); };
$('oDone').onclick = () => { orderScope = 'done'; $('oDone').classList.add('on'); $('oActive').classList.remove('on'); $('deliverPanel').innerHTML = ''; loadOrders(); };
$('newOrderBtn').onclick = () => show('orderNew');

$('orderList').onchange = async (e) => {
  if (!e.target.dataset.status) return;
  try { await api(`api/orders/${e.target.dataset.status}/status`, { method: 'POST', body: { status: e.target.value } }); } catch (err) { alert(err.message); }
  loadOrders();
};
$('orderList').onclick = async (e) => {
  const d = e.target.dataset;
  try {
    if (d.tailor) {
      const name = prompt('Tailor for this order?');
      if (name === null) return;
      const o = await api(`api/orders/${d.tailor}`);
      await api(`api/orders/${d.tailor}/status`, { method: 'POST', body: { status: o.status, tailor: name } });
      loadOrders();
    } else if (d.adv) {
      const amount = prompt('Advance received (₹)?');
      if (!amount) return;
      const method = (prompt('Paid by? cash, upi or card', 'cash') || '').toLowerCase();
      await api(`api/orders/${d.adv}/advance`, { method: 'POST', body: { amount, method } });
      loadOrders();
    } else if (d.ocancel) {
      const reason = prompt('Why is this order being cancelled? Any advance stays as credit for the customer.');
      if (!reason) return;
      await api(`api/orders/${d.ocancel}/cancel`, { method: 'POST', body: { reason } });
      loadOrders();
    } else if (d.readyMsg) {
      const o = await api(`api/orders/${d.readyMsg}`);
      window.open(waLink(o.mobile, `Hello ${o.customer_name || ''}, your order ${o.order_no} is ready at ${settings.shop_name || 'our boutique'}.` +
        (o.balance_paise > 0 ? ` Balance to pay: ${rp(o.balance_paise)}.` : '') + ' Please collect it at your convenience.'), '_blank');
    } else if (d.deliver) {
      openDeliver(await api(`api/orders/${d.deliver}`));
    }
  } catch (err) { alert(err.message); }
};

function openDeliver(o) {
  $('deliverPanel').innerHTML = `<div class="card" style="border-color:var(--brand)"><div class="row"><strong>Deliver ${esc(o.order_no)}</strong><button class="ghost" id="dvClose">Close</button></div>
    <div class="muted">${esc(o.customer_name)} · ${esc(o.mobile)}</div>
    <div class="row" style="margin-top:8px"><span>Order total</span><span>${rp(o.total_paise)}</span></div>
    <div class="row"><span>Advance already paid</span><span>${rp(o.paid_paise)}</span></div>
    <label>Discount (₹)</label><input id="dvDisc" inputmode="decimal" placeholder="0">
    <div class="grid2"><div><label>Cash</label><input id="dvCash" inputmode="decimal"></div><div><label>UPI</label><input id="dvUpi" inputmode="decimal"></div><div><label>Card</label><input id="dvCard" inputmode="decimal"></div></div>
    <div class="row" style="margin-top:8px"><button class="ghost" data-dfull="dvCash">All cash</button><button class="ghost" data-dfull="dvUpi">All UPI</button><button class="ghost" data-dfull="dvCard">All card</button></div>
    <div id="dvTotals" class="row" style="margin-top:10px"></div><div id="dvMsg"></div>
    <button class="primary cta" id="dvConfirm">Make invoice and hand over</button></div>`;
  const toPay = () => Math.max(o.total_paise - toPaise($('dvDisc').value) - o.paid_paise, 0);
  const recalc = () => {
    const left = toPay() - toPaise($('dvCash').value) - toPaise($('dvUpi').value) - toPaise($('dvCard').value);
    $('dvTotals').innerHTML = `<span>To collect now</span><strong class="${left > 0 ? 'low' : left < 0 ? 'low' : 'good'}">${left === 0 ? rp(toPay()) + ' ✓' : left > 0 ? 'Still ' + rp(left) + ' unpaid → stays as a due' : 'Too much by ' + rp(-left)}</strong>`;
  };
  recalc();
  const panel = $('deliverPanel');
  panel.oninput = recalc;
  panel.onclick = async (e) => {
    if (e.target.id === 'dvClose') { panel.innerHTML = ''; return; }
    if (e.target.dataset.dfull) {
      for (const f of ['dvCash', 'dvUpi', 'dvCard']) $(f).value = '';
      $(e.target.dataset.dfull).value = String(toPay() / 100); recalc(); return;
    }
    if (e.target.id !== 'dvConfirm') return;
    const payments = [['cash', 'dvCash'], ['upi', 'dvUpi'], ['card', 'dvCard']].filter(([, id]) => toPaise($(id).value) > 0).map(([method, id]) => ({ method, amount: $(id).value }));
    $('dvConfirm').disabled = true;
    try {
      const done = await api(`api/orders/${o.id}/deliver`, { method: 'POST', body: { discount: $('dvDisc').value || 0, payments } });
      const bill = await api(`api/bills/${done.bill.id}`);
      const link = `${abs('invoice.html?t=' + done.bill.share_token)}`;
      const text = `Thank you for choosing ${settings.shop_name || 'our boutique'}.\nInvoice ${bill.invoice_no}: total ${rp(bill.total_paise)}, paid ${rp(bill.paid_paise)}` +
        (bill.due_paise > 0 ? `, balance due ${rp(bill.due_paise)}` : '') + `.\nView your invoice: ${link}`;
      panel.innerHTML = '';
      showDone({ parent: 'orders', title: `Delivered. Invoice ${bill.invoice_no}`, sub: `${o.customer_name || o.mobile} · ${rp(bill.total_paise)}`,
        html: `<div class="card donelist"><div class="row price"><span>Total</span><span>${rp(bill.total_paise)}</span></div>${bill.due_paise > 0 ? `<div class="row low"><span>Balance due</span><strong>${rp(bill.due_paise)}</strong></div>` : '<div class="row good"><span>Paid in full</span><strong>✓</strong></div>'}</div>`,
        actions: [{ label: 'View invoice', href: inApp('invoice.html?t=' + done.bill.share_token) }, { label: 'Send on WhatsApp', href: waLink(o.mobile, text), external: true, cta: true }, { label: 'Print receipt', act: 'receipt', ghost: true }, { label: 'Back to orders', act: 'toOrders', ghost: true }] });
      keepReceipt(TilloReceipt.fromInvoice({ ...bill, shop: settings }, link));
      loadOrders();
    } catch (err) { msg($('dvMsg'), esc(err.message)); $('dvConfirm').disabled = false; }
  };
  panel.scrollIntoView({ behavior: 'smooth' });
}

// ---- new order form
let onLines = [], onCustomerId = null, onKey = crypto.randomUUID();
const plusDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const newLine = () => ({ kind: 'stitching', garment: 'Blouse', descr: '', qty: 1, price: '', m: {} });

function startOrder() {
  if (!onLines.length) onLines = [newLine()];
  if (!$('onDue').value) $('onDue').value = plusDays(7);
  renderOnLines();
}
function renderOnLines() {
  $('onLines').innerHTML = onLines.map((l, i) => `<div class="card"><div class="row"><strong>Garment ${i + 1}</strong>${onLines.length > 1 ? `<button class="ghost" data-orm="${i}">Remove</button>` : ''}</div>
    <div class="grid2">
      <div><label>Work</label><select data-i="${i}" data-f="kind">${Object.entries(KIND_NAMES).map(([k, v]) => `<option value="${k}" ${l.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div><label>Garment</label><select data-i="${i}" data-f="garment" data-rerender="1">${Object.keys(TEMPLATES).map((g) => `<option ${l.garment === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></div>
      <div><label>Quantity</label><input data-i="${i}" data-f="qty" inputmode="numeric" value="${l.qty}"></div>
      <div><label>Price each (with GST)</label><input data-i="${i}" data-f="price" inputmode="decimal" value="${esc(l.price)}"></div>
    </div>
    <label>Details</label><input data-i="${i}" data-f="descr" value="${esc(l.descr)}" placeholder="e.g. maggam work on sleeves, deep back neck">
    ${TEMPLATES[l.garment].length ? `<div class="row" style="margin-top:12px"><strong>Measurements (inches)</strong><button class="ghost" data-last="${i}">Use last</button></div>
    <div class="grid2">${TEMPLATES[l.garment].map((name) => `<div><label>${esc(name)}</label><input data-i="${i}" data-m="${esc(name)}" inputmode="decimal" value="${esc(l.m[name] ?? '')}"></div>`).join('')}</div>` : ''}</div>`).join('');
  renderOnTotals();
}
function renderOnTotals() {
  const total = onLines.reduce((a, l) => a + toPaise(l.price) * (Number(l.qty) || 0), 0);
  const adv = toPaise($('onCash').value) + toPaise($('onUpi').value) + toPaise($('onCard').value);
  $('onTotals').innerHTML = `<div class="card"><div class="row price"><span>Order total</span><span>${rp(total)}</span></div>
    <div class="row ${total - adv < 0 ? 'low' : ''}"><span>Balance after advance</span><span>${rp(total - adv)}</span></div></div>`;
}
$('onAddLine').onclick = () => { onLines.push(newLine()); renderOnLines(); };
$('onLines').oninput = (e) => {
  const { i, f, m } = e.target.dataset;
  if (i === undefined) return;
  if (m) onLines[i].m[m] = e.target.value; else onLines[i][f] = e.target.value;
  renderOnTotals();
};
$('onLines').onchange = (e) => { if (e.target.dataset.rerender) { onLines[e.target.dataset.i].m = {}; renderOnLines(); } };
$('onLines').onclick = async (e) => {
  if (e.target.dataset.orm !== undefined) { onLines.splice(e.target.dataset.orm, 1); renderOnLines(); }
  if (e.target.dataset.last !== undefined) {
    const l = onLines[e.target.dataset.last];
    if (!onCustomerId) return msg($('onMsg'), 'Enter the customer mobile number first, so we can find their earlier measurements.');
    const m = await api(`api/customers/${onCustomerId}/measurements?garment=${encodeURIComponent(l.garment)}`);
    if (!m) return msg($('onMsg'), `No earlier ${esc(l.garment)} measurements for this customer.`);
    l.m = m; msg($('onMsg'), ''); renderOnLines();
  }
};
for (const id of ['onCash', 'onUpi', 'onCard']) $(id).oninput = renderOnTotals;

let otimer2;
$('onMobile').oninput = () => {
  clearTimeout(otimer2);
  otimer2 = setTimeout(async () => {
    const digits = $('onMobile').value.replace(/\D/g, '');
    onCustomerId = null;
    if (digits.length < 10) { $('onInfo').textContent = ''; return; }
    const c = await api('api/customer?mobile=' + digits);
    if (!c) { $('onInfo').textContent = 'New customer'; return; }
    onCustomerId = c.id;
    if (!$('onName').value) $('onName').value = c.name;
    $('onInfo').textContent = 'Existing customer. "Use last" will fill their earlier measurements.';
  }, 250);
};

$('onSave').onclick = async () => {
  const payments = [['cash', 'onCash'], ['upi', 'onUpi'], ['card', 'onCard']].filter(([, id]) => toPaise($(id).value) > 0).map(([method, id]) => ({ method, amount: $(id).value }));
  $('onSave').disabled = true; msg($('onSaveMsg'), '');
  try {
    const o = await api('api/orders', { method: 'POST', body: {
      client_key: onKey, customer: { mobile: $('onMobile').value, name: $('onName').value }, due_date: $('onDue').value, trial_date: $('onTrial').value,
      tailor: $('onTailor').value, material: $('onMaterial').value, notes: $('onNotes').value, payments,
      lines: onLines.map((l) => ({ kind: l.kind, garment: l.garment, descr: l.descr, qty: l.qty, price: l.price, measurements: l.m })) } });
    const text = `Thank you for choosing ${settings.shop_name || 'our boutique'}.\nOrder ${o.order_no}: ${o.lines.map((l) => `${l.garment} ${l.kind}`).join(', ')}.\nDelivery on ${dateText(o.due_date)}.` +
      `\nTotal ${rp(o.total_paise)}, advance paid ${rp(o.paid_paise)}, balance ${rp(o.balance_paise)}.`;
    onLines = [newLine()]; onCustomerId = null; onKey = crypto.randomUUID();
    for (const id of ['onMobile', 'onName', 'onTrial', 'onTailor', 'onNotes', 'onCash', 'onUpi', 'onCard']) $(id).value = '';
    $('onDue').value = plusDays(7); $('onInfo').textContent = ''; $('onMsg').innerHTML = ''; $('onSaveMsg').innerHTML = '';
    renderOnLines();
    showDone({ parent: 'orders', title: `Order ${o.order_no} saved`, sub: `${o.customer_name || o.mobile} · due ${dateText(o.due_date)}`,
      html: `<div class="card donelist">${o.lines.map((l) => `<div class="row"><span>${esc(l.garment)} <span class="muted">${esc(l.kind)}</span> × ${l.qty}</span></div>`).join('')}
        <div class="row price"><span>Order total</span><span>${rp(o.total_paise)}</span></div><div class="row ${o.balance_paise > 0 ? 'low' : 'good'}"><span>Balance</span><strong>${rp(o.balance_paise)}</strong></div></div>`,
      actions: [{ label: 'Print job sheet', href: inApp('jobsheet.html?id=' + o.id) }, { label: 'Send order details on WhatsApp', href: waLink(o.mobile, text), external: true, cta: true },
        { label: 'New order', act: 'newOrder', ghost: true }, { label: 'Back to orders', act: 'toOrders', ghost: true }] });
  } catch (e) {
    msg($('onSaveMsg'), esc(e.message));
  } finally {
    $('onSave').disabled = false;
  }
};

// ================= RETURNS and EXCHANGES =================
let rtBill = null, rtSel = {}, rtMode = 'refund', rtLate = false, rtKey = crypto.randomUUID(), rtNew = [], rtDone = false;
$('goReturns').onclick = () => show('returns');

let rtTimer;
$('rtQ').oninput = () => { clearTimeout(rtTimer); rtTimer = setTimeout(searchBills, 250); };
async function searchBills() {
  const bills = (await api('api/bills?q=' + encodeURIComponent($('rtQ').value))).filter((b) => b.status === 'active');
  $('rtResults').innerHTML = bills.map((b) => `<div class="card"><div class="row"><div><strong>${esc(b.invoice_no)}</strong>
    <div class="muted">${esc(b.customer_name || b.mobile || 'Walk-in')} · ${esc(b.created_at.slice(0, 10))}</div></div>
    <div style="text-align:right"><div class="price">${rp(b.total_paise)}</div><button class="ghost" data-pick="${b.id}" style="margin-top:6px">Select</button></div></div></div>`).join('')
    || '<p class="muted">No matching bills.</p>';
}
$('rtResults').onclick = (e) => { if (e.target.dataset.pick) selectBill(Number(e.target.dataset.pick)); };
$('rtOther').onclick = () => { rtBill = null; $('rtBill').hidden = true; $('rtFind').hidden = false; $('rtMsg').innerHTML = ''; searchBills(); };

async function selectBill(id) {
  rtBill = await api('api/bills/' + id);
  rtSel = {}; rtNew = []; rtLate = false; rtMode = 'refund'; rtKey = crypto.randomUUID(); rtDone = false;
  for (const f of ['rtReason', 'xpCash', 'xpUpi', 'xpCard', 'rfCash', 'rfUpi', 'rfCard']) $(f).value = '';
  $('rtFind').hidden = true; $('rtBill').hidden = false; $('rtDone').innerHTML = ''; $('rtSave').hidden = false; $('rtMsg').innerHTML = '';
  setMode('refund'); renderReturnLines();
}
function setMode(m) {
  rtMode = m;
  $('rtModeRefund').classList.toggle('on', m === 'refund'); $('rtModeEx').classList.toggle('on', m === 'exchange');
  $('rtExBox').hidden = m !== 'exchange';
  renderReturnSummary();
}
$('rtModeRefund').onclick = () => setMode('refund');
$('rtModeEx').onclick = () => setMode('exchange');

function renderReturnLines() {
  const b = rtBill;
  $('rtHead').innerHTML = `<div class="card"><div class="row"><div><strong>${esc(b.invoice_no)}</strong>
    <div class="muted">${esc(b.customer ? (b.customer.name || b.customer.mobile) : 'Walk-in customer')} · ${esc(b.created_at.slice(0, 10))}</div></div>
    <div style="text-align:right"><div class="price">${rp(b.total_paise)}</div>${b.due_paise > 0 ? `<div class="low">Still owes ${rp(b.due_paise)}</div>` : ''}</div></div></div>`;
  $('rtLines').innerHTML = b.lines.map((l) => {
    const left = l.qty - l.returned_qty;
    const head = `<div class="row"><div><strong>${esc(l.name)}</strong><div class="muted">${esc(l.descr)}</div></div><div class="price">${rp(l.gross_paise)}</div></div>`;
    if (l.item_id === null) return `<div class="card">${head}<div class="muted" style="margin-top:6px">Stitching and embroidery work cannot be returned.</div></div>`;
    if (left <= 0) return `<div class="card">${head}<div class="muted" style="margin-top:6px">Fully returned.</div></div>`;
    return `<div class="card">${head}<div class="muted">Bought ${l.qty}${l.returned_qty ? `, already returned ${l.returned_qty}` : ''}</div>
      <div class="grid2" style="margin-top:6px"><div><label>Return how many?</label><input data-rl="${l.id}" data-f="qty" inputmode="numeric" placeholder="0 to ${left}" value="${rtSel[l.id]?.qty ?? ''}"></div>
      <div><label>Condition (damaged stays off the shelf)</label><select data-rl="${l.id}" data-f="condition"><option value="resalable" ${rtSel[l.id]?.condition !== 'damaged' ? 'selected' : ''}>Resalable</option><option value="damaged" ${rtSel[l.id]?.condition === 'damaged' ? 'selected' : ''}>Damaged</option></select></div></div></div>`;
  }).join('');
  renderReturnSummary();
}
$('rtLines').oninput = (e) => {
  const id = e.target.dataset.rl;
  if (!id) return;
  rtSel[id] = rtSel[id] ?? { qty: '', condition: 'resalable' };
  rtSel[id][e.target.dataset.f] = e.target.value;
  renderReturnSummary();
};

// New items for an exchange
let rtNewTimer;
$('rtFindNew').oninput = () => {
  clearTimeout(rtNewTimer);
  rtNewTimer = setTimeout(async () => {
    const q = $('rtFindNew').value.trim();
    if (!q) { $('rtNewResults').innerHTML = ''; return; }
    const items = (await api('api/items?limit=8&q=' + encodeURIComponent(q))).items;
    $('rtNewResults')._items = items;
    $('rtNewResults').innerHTML = items.map((i) => `<div class="card s-${stockLevel(i)}"><div class="row"><div><strong>${esc(i.name)}</strong>
      <div class="muted">${esc(describe(i))} · ${rupees(i.price)} · ${stockPill(i)}</div></div>
      ${i.kind === 'piece' && i.qty < 1 ? '' : `<button class="ghost" data-xadd="${i.id}">Add</button>`}</div></div>`).join('') || '<p class="muted">No match.</p>';
  }, 200);
};
$('rtNewResults').onclick = (e) => {
  const id = Number(e.target.dataset.xadd);
  if (!id) return;
  const item = $('rtNewResults')._items.find((i) => i.id === id);
  const line = rtNew.find((l) => l.item.id === id);
  if (line) { if (item.kind === 'variant') line.qty++; } else rtNew.push({ item, qty: 1 });
  $('rtFindNew').value = ''; $('rtNewResults').innerHTML = '';
  renderNewLines();
};
function renderNewLines() {
  $('rtNewLines').innerHTML = rtNew.map((l, n) => `<div class="card"><div class="row"><div><strong>${esc(l.item.name)}</strong><div class="muted">${esc(describe(l.item))}</div></div>
    <div class="price">${rp(l.item.price_paise * l.qty)}</div></div>
    <div class="row" style="margin-top:8px"><span class="muted">${rupees(l.item.price)} each</span><span><button class="ghost" data-xdec="${n}">−</button>
    <strong style="padding:0 8px">${l.qty}</strong>${l.item.kind === 'variant' ? `<button class="ghost" data-xinc="${n}">+</button>` : ''}</span></div></div>`).join('');
  renderReturnSummary();
}
$('rtNewLines').onclick = (e) => {
  const d = e.target.dataset;
  if (d.xinc !== undefined) rtNew[d.xinc].qty++;
  else if (d.xdec !== undefined) { if (--rtNew[d.xdec].qty < 1) rtNew.splice(d.xdec, 1); }
  else return;
  renderNewLines();
};

// Working out the money. The server does the real calculation; this is the preview.
function calcReturn() {
  let credit = 0;
  for (const l of rtBill.lines) {
    const q = Number(rtSel[l.id]?.qty);
    if (q > 0 && l.item_id !== null) credit += Math.round((l.gross_paise * q) / l.qty);
  }
  const clears = Math.min(credit, Math.max(0, rtBill.due_paise));
  const remaining = credit - clears;
  const newTotal = rtMode === 'exchange' ? rtNew.reduce((a, l) => a + l.item.price_paise * l.qty, 0) : 0;
  const applied = Math.min(remaining, newTotal);
  return { credit, clears, remaining, newTotal, applied, payNow: newTotal - applied, leftover: remaining - applied };
}
function renderReturnSummary() {
  if (!rtBill) return;
  const c = calcReturn();
  $('rtSummary').innerHTML = c.credit ? `<div class="card"><div class="row"><span>Credit for returned items</span><strong>${rp(c.credit)}</strong></div>
    ${c.clears ? `<div class="row muted"><span>Clears what they still owe</span><span>−${rp(c.clears)}</span></div>` : ''}
    ${rtMode === 'exchange' ? `<div class="row"><span>New items</span><span>${rp(c.newTotal)}</span></div>
      <div class="row muted"><span>Credit used on new items</span><span>−${rp(c.applied)}</span></div>
      <div class="row" style="margin-top:4px"><strong>${c.payNow > 0 ? 'Customer pays' : 'Nothing to pay'}</strong><strong style="font-size:18px">${c.payNow > 0 ? rp(c.payNow) : ''}</strong></div>` : ''}
    ${c.leftover > 0 ? `<div class="row good" style="margin-top:4px"><strong>Owed to the customer</strong><strong style="font-size:18px">${rp(c.leftover)}</strong></div>` : ''}</div>`
    : '<p class="muted">Enter how many of each item are coming back.</p>';
  $('rtPayBox').hidden = !(rtMode === 'exchange' && c.payNow > 0);
  $('rtRefundBox').hidden = !(c.leftover > 0);
  $('rtRefundHint').textContent = rtBill.customer
    ? 'Refund some or all now. Whatever you do not refund stays as store credit on their account.'
    : 'This was a walk-in sale with no customer record, so the full amount must be refunded now.';
}
$('rtRefundBox').onclick = (e) => {
  if (!e.target.dataset.rfull) return;
  for (const f of ['rfCash', 'rfUpi', 'rfCard']) $(f).value = '';
  $(e.target.dataset.rfull).value = String(calcReturn().leftover / 100);
};

const pick = (pairs) => pairs.filter(([, id]) => toPaise($(id).value) > 0).map(([method, id]) => ({ method, amount: $(id).value }));
$('rtSave').onclick = async () => {
  if (rtDone) return; // already saved; a stray tap must not make a second return
  const lines = Object.entries(rtSel).filter(([, v]) => Number(v.qty) > 0).map(([id, v]) => ({ bill_line_id: Number(id), qty: Number(v.qty), condition: v.condition }));
  const base = { client_key: rtKey, bill_id: rtBill.id, reason: $('rtReason').value, lines, late_ok: rtLate,
    refunds: $('rtRefundBox').hidden ? [] : pick([['cash', 'rfCash'], ['upi', 'rfUpi'], ['card', 'rfCard']]) };
  $('rtSave').disabled = true; msg($('rtSaveMsg'), '');
  try {
    let cn, bill = null;
    if (rtMode === 'exchange') {
      if (!rtNew.length) throw new Error('Add the items the customer is taking.');
      const res = await api('api/exchanges', { method: 'POST', body: { ...base,
        new_bill: { lines: rtNew.map((l) => ({ item_id: l.item.id, qty: l.qty })), payments: pick([['cash', 'xpCash'], ['upi', 'xpUpi'], ['card', 'xpCard']]) } } });
      cn = res.credit_note; bill = res.bill;
    } else {
      cn = await api('api/returns', { method: 'POST', body: base });
    }
    finishReturn(cn, bill);
  } catch (e) {
    const late = /return period/.test(e.message);
    msg($('rtSaveMsg'), esc(e.message) + (late ? (isAdmin() ? '<div style="margin-top:8px"><button class="ghost" id="rtLateBtn">Allow this late return</button></div>' : '<div class="muted" style="margin-top:8px">Only an admin can approve a late return. Ask the owner to do it from their own sign-in.</div>') : ''));
    if (late && isAdmin()) $('rtLateBtn').onclick = () => { rtLate = true; $('rtSaveMsg').innerHTML = ''; $('rtSave').click(); };
  } finally {
    $('rtSave').disabled = false;
  }
};

function finishReturn(cn, bill) {
  const cnLink = `${abs('creditnote.html?t=' + cn.share_token)}`;
  const refunded = cn.refunds.reduce((a, r) => a + r.amount_paise, 0);
  const applied = cn.applied.reduce((a, r) => a + r.amount_paise, 0);
  const invLink = bill ? `${abs('invoice.html?t=' + bill.share_token)}` : '';
  const text = `${settings.shop_name || 'Our boutique'}: credit note ${cn.cn_no} for ${rp(cn.total_paise)} against invoice ${cn.invoice_no}.` +
    (refunded ? ` Refunded ${rp(refunded)}.` : '') + (cn.store_credit_paise > 0 ? ` ${rp(cn.store_credit_paise)} is kept as credit on your account.` : '') +
    (bill ? ` New invoice ${bill.invoice_no}: ${invLink}` : '') + `\nCredit note: ${cnLink}`;
  const wa = cn.mobile ? `https://wa.me/91${cn.mobile}?text=${encodeURIComponent(text)}` : '';
  rtBill = null; rtSel = {}; rtNew = []; $('rtBill').hidden = true; $('rtFind').hidden = false; $('rtSaveMsg').innerHTML = '';
  showDone({ parent: 'bill', title: `${cn.cn_no} saved`, sub: `Credit ${rp(cn.total_paise)}`,
    html: `<div class="card donelist">${applied ? `<div class="row"><span>Used against ${esc(cn.applied.map((a) => a.invoice_no).join(', '))}</span><strong>${rp(applied)}</strong></div>` : ''}
      ${refunded ? `<div class="row"><span>Refunded to the customer</span><strong>${rp(refunded)}</strong></div>` : ''}
      ${cn.store_credit_paise > 0 ? `<div class="row"><span>Kept as store credit</span><strong>${rp(cn.store_credit_paise)}</strong></div>` : ''}
      ${bill ? `<div class="row"><span>New invoice ${esc(bill.invoice_no)}</span><strong>${rp(bill.total_paise)}</strong></div>` : ''}</div>`,
    actions: [{ label: 'View credit note', href: inApp('creditnote.html?t=' + cn.share_token) }, ...(bill ? [{ label: 'View new invoice', href: inApp('invoice.html?t=' + bill.share_token) }] : []),
      ...(wa ? [{ label: 'Send on WhatsApp', href: wa, external: true, cta: true }] : []), { label: 'Print receipt', act: 'receipt', ghost: true }, { label: 'Back to billing', act: 'newBill', ghost: true }] });
  keepReceipt(TilloReceipt.fromCreditNote({ ...cn, shop: settings, customer_name: cn.customer_name ?? '' }, cnLink));
  rtDone = true;
}

// ================= REPORTS =================
$('openReports').onclick = () => show('reports');

const ymd = (d) => d.toLocaleDateString('en-CA');
function presetRange(p) {
  const t = new Date(), y = t.getFullYear(), m = t.getMonth();
  if (p === 'today') return [ymd(t), ymd(t)];
  if (p === 'week') { const s = new Date(t); s.setDate(t.getDate() - ((t.getDay() + 6) % 7)); return [ymd(s), ymd(t)]; } // weeks start on Monday
  if (p === 'month') return [ymd(new Date(y, m, 1)), ymd(t)];
  if (p === 'lastmonth') return [ymd(new Date(y, m - 1, 1)), ymd(new Date(y, m, 0))];
  if (p === 'fy') return [ymd(new Date(m >= 3 ? y : y - 1, 3, 1)), ymd(t)]; // Indian financial year starts 1 April
}
let rpPreset = 'month';
document.querySelectorAll('#rpChips button').forEach((btn) => {
  btn.onclick = () => {
    rpPreset = btn.dataset.p;
    document.querySelectorAll('#rpChips button').forEach((x) => x.classList.toggle('on', x === btn));
    $('rpCustom').hidden = rpPreset !== 'custom';
    if (rpPreset !== 'custom') loadReport();
  };
});
$('rpFrom').onchange = $('rpTo').onchange = () => { if ($('rpFrom').value && $('rpTo').value) loadReport(); };

const sec = (title, body, note = '') => `<div class="card"><strong>${title}</strong>${note ? `<div class="muted">${note}</div>` : ''}${body}</div>`;
const trow = (cells, cls = '') => `<tr class="${cls}">${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const thead = (cols) => `<tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr>`;
const dshort = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

async function loadReport() {
  // Reports always show two decimals so the columns line up like an accounts sheet.
  const rp = (p) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let from, to;
  if (rpPreset === 'custom') { from = $('rpFrom').value; to = $('rpTo').value; if (!from || !to) { $('rpBody').innerHTML = '<p class="muted">Choose both dates.</p>'; return; } }
  else [from, to] = presetRange(rpPreset);
  msg($('rpMsg'), '');
  let r;
  try { r = await api(`api/reports?from=${from}&to=${to}`); } catch (e) { $('rpBody').innerHTML = ''; return msg($('rpMsg'), esc(e.message)); }
  const s = r.sales, g = r.gst, ot = g.output_total;
  const maxDay = Math.max(1, ...r.daily.map((d) => Math.abs(d.net_sales_paise)));

  const sales = sec(`Sales, ${esc(dshort(from))} to ${esc(dshort(to))}`, `
    <div class="big">${rp(s.net_sales_paise)}</div><div class="muted">net of returns</div>
    <table class="t">${trow(['Bills', s.bills])}${trow(['Sales before returns', rp(s.sales_paise)])}${trow(['Discounts given', rp(s.discount_paise)])}
      ${trow([`Returns (${s.returns})`, '−' + rp(s.returns_paise)])}${s.cancelled_bills ? trow(['Cancelled bills', s.cancelled_bills]) : ''}</table>`);

  const money = r.money.length ? sec('Money in and out', `<table class="t">${thead(['', 'Received', 'Refunded', 'Paid suppliers'])}
    ${r.money.map((m) => trow([esc(m.method.toUpperCase()), rp(m.received_paise), m.refunded_paise ? rp(m.refunded_paise) : '–', m.paid_to_suppliers_paise ? rp(m.paid_to_suppliers_paise) : '–'])).join('')}</table>`) : '';

  const daily = r.daily.length > 1 ? sec('Day by day', r.daily.map((d) => `<div class="row" style="margin-top:8px;gap:10px"><span style="width:52px" class="muted">${esc(dshort(d.date))}</span>
    <div style="flex:1"><div class="bar" style="width:${Math.max(2, Math.round((Math.abs(d.net_sales_paise) / maxDay) * 100))}%;${d.net_sales_paise < 0 ? 'background:var(--bad)' : ''}"></div></div>
    <strong style="min-width:84px;text-align:right">${rp(d.net_sales_paise)}</strong></div>`).join('')) : '';

  const net = g.net_payable_paise;
  const gst = sec('GST summary', `
    <div class="muted" style="margin-top:6px">Output tax: GST on what you sold, less credit notes</div>
    <table class="t">${thead(['Rate', 'Taxable', 'CGST', 'SGST', 'IGST'])}
      ${g.output_by_rate.map((x) => trow([x.rate + '%', rp(x.taxable_paise), rp(x.cgst_paise), rp(x.sgst_paise), rp(x.igst_paise)])).join('') || trow(['No sales', '', '', '', ''])}
      ${trow(['Total', rp(ot.taxable_paise), rp(ot.cgst_paise), rp(ot.sgst_paise), rp(ot.igst_paise)], 'tot')}</table>
    <div class="muted" style="margin-top:14px">Input tax: GST on supplier bills dated in this period</div>
    <table class="t">${thead(['Rate', 'Taxable', 'GST paid'])}
      ${g.input_by_rate.map((x) => trow([x.rate + '%', rp(x.taxable_paise), rp(x.gst_paise)])).join('') || trow(['No supplier bills', '', ''])}
      ${trow(['Total', rp(g.purchases.taxable_paise), rp(g.purchases.gst_paise)], 'tot')}</table>
    <div class="card" style="background:var(${net > 0 ? '--bad-soft' : '--ok-soft'});margin-top:14px"><div class="row"><span>Output tax</span><span>${rp(g.output_tax_paise)}</span></div>
      <div class="row"><span>Input tax</span><span>−${rp(g.input_tax_paise)}</span></div>
      <div class="row price"><span>${net > 0 ? 'GST to pay' : 'Input tax is higher by'}</span><span>${rp(Math.abs(net))}</span></div></div>
    <p class="muted">A working summary for your accountant, not a GST return. It does not check which input tax you may claim.</p>
    <details><summary>HSN / SAC summary</summary><table class="t">${thead(['HSN', 'Rate', 'Qty', 'Taxable', 'Tax'])}
      ${g.hsn.map((x) => trow([esc(x.hsn), x.rate + '%', x.qty, rp(x.taxable_paise), rp(x.cgst_paise + x.sgst_paise + x.igst_paise)])).join('')}</table></details>`);

  const top = r.top.length ? sec('Best sellers', `<table class="t">${thead(['Item', 'Sold', 'Value'])}
    ${r.top.map((t) => trow([esc(t.name) + (t.descr ? `<div class="muted">${esc(t.descr)}</div>` : ''), t.qty, rp(t.amount_paise)])).join('')}</table>`, 'After returns') : '';
  const cats = r.categories.length ? sec('By category', `<table class="t">${thead(['Category', 'Qty', 'Value'])}
    ${r.categories.map((c) => trow([esc(c.category), c.qty, rp(c.amount_paise)])).join('')}</table>`) : '';
  const dmg = r.damaged.length ? sec('Damaged returns (not back on the shelf)', `<table class="t">${thead(['Item', 'Qty', 'Value'])}
    ${r.damaged.map((d) => trow([esc(d.name) + (d.descr ? `<div class="muted">${esc(d.descr)}</div>` : ''), d.qty, rp(d.amount_paise)])).join('')}</table>`) : '';

  const st = r.stock;
  const stock = sec('Stock right now', `<table class="t">${trow(['Pieces in stock', st.units])}${trow(['Worth at cost', rp(st.cost_paise)])}${trow(['Worth at selling price', rp(st.retail_paise)])}
    ${trow(['Possible margin', rp(st.retail_paise - st.cost_paise)])}</table>
    ${st.items_without_cost ? `<p class="muted">${st.items_without_cost} item(s) have no cost recorded yet, so the cost figure is low. Costs fill in when you receive a supplier bill.</p>` : ''}
    ${st.attention.length ? `<div class="muted" style="margin-top:8px">Needs attention</div><table class="t">${st.attention.map((x) => trow([esc(x.name) + (x.descr ? `<div class="muted">${esc(x.descr)}</div>` : ''), x.qty < 0 ? `<span class="low">${x.qty} · recount</span>` : '<span class="low">Out of stock</span>'])).join('')}</table>` : ''}`,
    'This is as of today, not for the chosen dates');

  const d = r.dues;
  const dues = sec('Owed and owing, as of today', `<table class="t">${trow([`Customers owe you (${d.customers_owing})`, rp(d.customers_owe_paise)])}
    ${trow([`Held for customers (${d.customers_holding})`, rp(d.held_for_customers_paise)])}${trow([`You owe suppliers (${d.suppliers_owed})`, rp(d.owed_to_suppliers_paise)])}</table>`);

  const sw = r.stitching;
  const stitch = sw.open.length ? sec('Stitching orders in progress', `<table class="t">${sw.open.map((x) => trow([esc(x.status), x.orders + ' order(s)', rp(x.value_paise)])).join('')}</table>
    <div class="row muted" style="margin-top:6px"><span>${sw.overdue ? `<span class="low">${sw.overdue} overdue</span>` : 'None overdue'}</span><span>Advances held ${rp(sw.advances_held_paise)}</span></div>`) : '';

  const q = `from=${from}&to=${to}`;
  const daySheet = sec('Day sales', `<p class="muted" style="margin-top:0">Every item sold in the dates chosen above, with its barcode and price, plus bills, totals and what is left in stock.</p>
    <button class="primary" id="rpDaySales" type="button" data-from="${from}" data-to="${to}">Day sales (Excel)</button>`);
  const downloads = sec('Download for your accountant', `<p class="muted">Opens in Excel.</p>
    <div class="row" style="flex-wrap:wrap;gap:8px;justify-content:flex-start">
      <a href="api/reports/gst-summary.csv?${q}"><button class="ghost">GST summary</button></a>
      <a href="api/reports/sales-register.csv?${q}"><button class="ghost">Sales register</button></a>
      <a href="api/reports/purchase-register.csv?${q}"><button class="ghost">Purchase register</button></a>
      <a href="api/reports/profit.csv?${q}"><button class="ghost">Profit on goods</button></a></div>`);

  const staff = r.staff.length ? sec('Sales by person', `<table class="t">${thead(['Person', 'Bills', 'Sales', 'Returns', 'Net'])}
    ${r.staff.map((x) => trow([esc(x.name), x.bills, rp(x.sales_paise), x.returns_paise ? '−' + rp(x.returns_paise) : '–', rp(x.net_paise)])).join('')}</table>`, 'A return counts for the person who handled it') : '';

  // Profit on goods. Costs are what the shop paid, before GST, kept on each bill. Work (stitching, embroidery) has no costs recorded, so it is income only.
  const pf = r.profit, pg = pf.goods, at = pf.attention;
  const pct = (v) => (v === null ? '–' : v + '%');
  const profit = sec('Profit on goods', `
    <div class="big" style="${pg.profit_paise < 0 ? 'color:var(--bad)' : ''}">${rp(pg.profit_paise)}</div><div class="muted">gross profit${pg.margin_pct === null ? '' : `, ${pg.margin_pct}% of sales`}</div>
    <table class="t">${trow(['Sales before GST', rp(pg.revenue_paise)])}${trow(['What the goods cost', '−' + rp(pg.cost_paise)])}${trow(['Pieces sold, after returns', pg.units])}
      ${pf.written_off_paise ? trow(['Cost lost on damaged returns', rp(pf.written_off_paise)]) : ''}</table>
    ${at.revenue_without_cost_paise > 0 ? `<div class="card" style="background:var(--bad-soft);margin-top:10px"><strong>${rp(at.revenue_without_cost_paise)} of sales is not counted</strong><div class="muted">No cost is recorded for ${at.products_without_cost.map(esc).join(', ')}, so its profit cannot be worked out. Enter a supplier bill for it and it counts from the next sale.</div></div>` : ''}
    ${at.estimated_lines ? `<p class="muted">${at.estimated_lines} sale line(s) were billed before costs were kept, so today's cost was used for them.</p>` : ''}
    ${pf.by_product.length ? `<details style="margin-top:10px"><summary>By product (${pf.by_product.length})</summary><table class="t">${thead(['Product', 'Sold', 'Profit', 'Margin'])}
      ${pf.by_product.map((x) => trow([esc(x.name) + (x.partly_uncosted ? '<div class="low">some sales not counted: no cost</div>' : ''), x.units, `<span style="${x.profit_paise < 0 ? 'color:var(--bad)' : ''}">${rp(x.profit_paise)}</span>`, pct(x.margin_pct)])).join('')}</table></details>` : ''}
    ${pf.work_income_paise ? `<div class="row muted" style="margin-top:10px"><span>Stitching and embroidery income (before GST)</span><strong>${rp(pf.work_income_paise)}</strong></div><div class="muted">Not counted as profit: tailor and material costs are not recorded.</div>` : ''}
    <p class="muted">Before rent, salaries and other expenses. Cost is what you last paid for the item when it was sold.</p>`, 'Sales before GST minus what the goods cost');
  $('rpBody').innerHTML = sales + daySheet + profit + staff + gst + money + daily + top + cats + dmg + stock + dues + stitch + downloads;
}


// ================= ACCOUNT, PEOPLE, ACTIVITY =================
function drawAccount() {
  $('meName').textContent = window.me.name;
  $('meRole').textContent = (isAdmin() ? 'Admin' : 'Biller') + ' · ' + window.me.username;
}
$('logout').onclick = async () => { try { await api('api/auth/logout', { method: 'POST', body: {} }); } catch (e) { /* already signed out */ } location.reload(); };
$('savePw').onclick = async () => {
  try {
    await api('api/auth/password', { method: 'POST', body: { current: $('pwCur').value, next: $('pwNew').value } });
    $('pwCur').value = $('pwNew').value = '';
    msg($('pwMsg'), 'Password changed. Other phones you were signed in on are signed out.', true);
  } catch (e) { msg($('pwMsg'), esc(e.message)); }
};
$('openUsers').onclick = () => show('users');
$('openActivity').onclick = () => show('activity');

const ago = (ms) => {
  if (!ms) return 'never signed in';
  const m = Math.round((Date.now() - ms) / 60000);
  return 'last in ' + (m < 2 ? 'just now' : m < 90 ? m + ' min ago' : m < 2160 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago');
};
async function loadUsers() {
  const users = await api('api/users');
  $('userList').innerHTML = users.map((u) => {
    const self = u.id === window.me.id;
    return `<div class="card" style="${u.active ? '' : 'opacity:.6'}"><div class="row"><div><strong>${esc(u.name)}</strong>${self ? ' <span class="muted">(you)</span>' : ''}
      <div class="muted">${esc(u.username)} · ${ago(u.last_login_at)}</div></div>
      <span class="tag">${u.role === 'admin' ? 'Admin' : 'Biller'}${u.active ? '' : ' · off'}</span></div>
      <div class="muted" style="margin-top:4px">${u.totp_enabled ? 'Two-factor: on' : 'Two-factor: off'}</div>
      ${self ? '' : `<div class="row" style="margin-top:8px;justify-content:flex-start;flex-wrap:wrap">
        <button class="ghost" data-role="${u.id}" data-to="${u.role === 'admin' ? 'biller' : 'admin'}">Make ${u.role === 'admin' ? 'biller' : 'admin'}</button>
        <button class="ghost" data-active="${u.id}" data-to="${u.active ? 0 : 1}">${u.active ? 'Switch off' : 'Switch on'}</button>
        ${u.totp_enabled ? `<button class="ghost" data-reset2fa="${u.id}">Reset two-factor</button>` : ''}</div>`}
      <details><summary>Set a new password</summary><input type="password" autocomplete="new-password" placeholder="At least 8 characters" data-pw="${u.id}">
        <button class="ghost" style="margin-top:8px" data-setpw="${u.id}">Save password</button></details></div>`;
  }).join('');
}
$('userList').onclick = async (e) => {
  const d = e.target.dataset;
  try {
    if (d.role) await api(`api/users/${d.role}`, { method: 'PUT', body: { role: d.to } });
    else if (d.active) await api(`api/users/${d.active}`, { method: 'PUT', body: { active: d.to === '1' } });
    else if (d.reset2fa) {
      if (!confirm('Clear this person\'s two-factor sign-in? They will be signed out and must set it up again. Use this if they lost their phone.')) return;
      await api(`api/users/${d.reset2fa}/2fa/reset`, { method: 'POST', body: {} });
    } else if (d.setpw) {
      await api(`api/users/${d.setpw}/password`, { method: 'POST', body: { password: document.querySelector(`[data-pw="${d.setpw}"]`).value } });
      msg($('userMsg'), 'Password changed. They are signed out everywhere and must sign in again.', true);
      return loadUsers();
    } else return;
    msg($('userMsg'), '');
    loadUsers();
  } catch (err) { msg($('userMsg'), esc(err.message)); }
};
$('addUser').onclick = async () => {
  try {
    await api('api/users', { method: 'POST', body: { name: $('uName').value, username: $('uUser').value, password: $('uPass').value, role: $('uRole').value } });
    for (const id of ['uName', 'uUser', 'uPass']) $(id).value = '';
    msg($('userMsg'), 'Added. Give them their username and password; they can change the password themselves under More.', true);
    loadUsers();
  } catch (err) { msg($('userMsg'), esc(err.message)); }
};

const LOG_NAMES = { login: 'Signed in', logout: 'Signed out', login_failed: 'Failed sign-in', login_locked: 'Locked after wrong passwords', setup: 'Shop set up', user_created: 'Person added', user_changed: 'Person changed', password_reset: 'Password reset by admin', password_changed: 'Password changed', export: 'Downloaded', change: 'Changed',
  two_factor_on: 'Two-factor switched on', two_factor_off: 'Two-factor switched off', two_factor_reset: 'Two-factor cleared by an admin',
  two_factor_error: 'Two-factor problem', recovery_codes_renewed: 'New recovery codes made', recovery_code_used: 'Recovery code used',
  recovery_used: 'Locked-out admin recovered', recovery_failed: 'Wrong recovery key tried', recovery_denied: 'Recovery refused', recovery: 'Recovery' };
async function loadActivity() {
  const rows = await api('api/audit?limit=200');
  $('activityList').innerHTML = rows.length ? rows.map((r) => {
    const t = new Date(r.at);
    const bad = ['login_failed', 'login_locked', 'recovery_failed', 'recovery_denied', 'two_factor_error'].includes(r.action);
    return `<div class="card"><div class="row"><strong class="${bad ? 'low' : ''}">${esc(LOG_NAMES[r.action] || r.action)}</strong>
      <span class="muted">${t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span></div>
      <div class="muted">${esc(r.user_name || 'Not signed in')}${r.detail ? ' · ' + esc(r.detail) : ''}</div></div>`;
  }).join('') : '<p class="muted">Nothing yet.</p>';
}

// ================= ADMIN HOME =================
let hmData = null, hmStaffRange = 'today';
const dayName = (iso, opt) => new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', opt);
async function loadHome() {
  try { hmData = await api('api/dashboard'); } catch (e) { return msg($('hmMsg'), esc(e.message)); }
  msg($('hmMsg'), '');
  const d = hmData, t = d.sales.today, y = d.sales.yesterday, w = d.sales.week, m = d.sales.month;
  $('hmDate').textContent = dayName(d.today, { weekday: 'long', day: 'numeric', month: 'short' });
  const bills = (n) => `${n} bill${n === 1 ? '' : 's'}`;

  $('hmToday').innerHTML = `<div class="muted">Sales today</div><div class="big">${rp(t.net_sales_paise)}</div>
    <div class="muted">${bills(t.bills)}${t.returns ? ` · ${rp(t.returns_paise)} returned` : ''}</div>
    <div class="muted" style="margin-top:4px">Yesterday, whole day: ${rp(y.net_sales_paise)} (${bills(y.bills)})</div>`;

  const label = { cash: 'Cash', upi: 'UPI', card: 'Card', bank: 'Bank transfer' };
  const paidOut = d.collected_today.reduce((a, x) => a + x.paid_to_suppliers_paise, 0);
  const inRows = d.collected_today.filter((x) => x.received_paise || x.refunded_paise);
  $('hmCollected').innerHTML = `<div class="muted">Money in today</div>` + (inRows.length
    ? inRows.map((x) => `<div class="row" style="margin-top:6px"><span><i class="dot ${x.method}"></i>${label[x.method]}</span><span><strong>${rp(x.received_paise)}</strong>${x.refunded_paise ? ` <span class="muted">· ${rp(x.refunded_paise)} refunded</span>` : ''}</span></div>`).join('')
    : '<div class="muted" style="margin-top:6px">Nothing yet.</div>')
    + (paidOut ? `<div class="muted" style="margin-top:8px">Paid to suppliers today: ${rp(paidOut)}</div>` : '');

  const max = Math.max(1, ...w.days.map((x) => Math.abs(x.net_sales_paise)));
  $('hmBars').innerHTML = w.days.map((x) => `<div class="col ${x.date === d.today ? 'today' : ''} ${x.net_sales_paise < 0 ? 'neg' : ''}" title="${esc(dayName(x.date, { day: 'numeric', month: 'short' }))}: ${rp(x.net_sales_paise)}">
    <div class="b" style="height:${Math.max(2, Math.round(Math.abs(x.net_sales_paise) / max * 70))}px"></div><div>${esc(dayName(x.date, { weekday: 'narrow' }))}</div></div>`).join('');
  $('hmPeriods').innerHTML = `<div><div class="muted">This week</div><strong>${rp(w.net_sales_paise)}</strong><div class="muted">${bills(w.bills)}</div></div>
    <div><div class="muted">This month</div><strong>${rp(m.net_sales_paise)}</strong><div class="muted">${bills(m.bills)}</div></div>`;

  const a = d.attention, parts = [];
  const late = (due) => Math.max(1, Math.round((new Date(d.today) - new Date(due)) / 86400000));
  if (a.overdue_orders.count) parts.push(`<div class="card att late"><div class="row"><strong class="low">${a.overdue_orders.count} stitching order${a.overdue_orders.count === 1 ? '' : 's'} late</strong><button class="ghost" data-go="orders">Open orders</button></div>
    ${a.overdue_orders.orders.slice(0, 4).map((o) => `<div class="muted" style="margin-top:4px">${esc(o.order_no)} · ${esc(o.customer_name || 'Customer')} · ${late(o.due_date)} day${late(o.due_date) === 1 ? '' : 's'} late</div>`).join('')}</div>`);
  if (a.ready_orders.count) parts.push(`<div class="card att ready"><div class="row"><strong>${a.ready_orders.count} order${a.ready_orders.count === 1 ? '' : 's'} ready for pickup</strong><button class="ghost" data-go="orders">Open orders</button></div>
    ${a.ready_orders.orders.slice(0, 4).map((o) => `<div class="muted" style="margin-top:4px">${esc(o.order_no)} · ${esc(o.customer_name || 'Customer')}${o.balance_paise > 0 ? ' · balance ' + rp(o.balance_paise) : ''}</div>`).join('')}</div>`);
  if (a.out_of_stock.count) parts.push(`<div class="card att stock out"><div class="row"><strong class="low">${a.out_of_stock.count} item${a.out_of_stock.count === 1 ? '' : 's'} out of stock</strong><button class="ghost" data-go="stock">Open stock</button></div>
    ${a.out_of_stock.items.slice(0, 4).map((i) => `<div class="muted" style="margin-top:4px">${esc(i.name)}${i.descr ? ' · ' + esc(i.descr) : ''}${i.qty < 0 ? ' · counted ' + i.qty : ''}</div>`).join('')}</div>`);
  if (a.low_stock?.count) parts.push(`<div class="card att stock run"><div class="row"><strong class="run">${a.low_stock.count} size${a.low_stock.count === 1 ? '' : 's'} running low</strong><button class="ghost" data-go="stock" data-status="low">Open stock</button></div>
    ${a.low_stock.items.slice(0, 4).map((i) => `<div class="muted" style="margin-top:4px">${esc(i.name)}${i.descr ? ' · ' + esc(i.descr) : ''} · ${i.qty} left</div>`).join('')}</div>`);
  if (a.customers_owing.count) parts.push(`<div class="card att dues"><div class="row"><strong>Customers owe ${rp(d.dues.customers_owe_paise)}</strong><button class="ghost" data-go="dues">Open dues</button></div>
    ${a.customers_owing.top.slice(0, 3).map((c) => `<div class="row muted" style="margin-top:4px"><span>${esc(c.name || c.mobile)}</span><span>${rp(c.balance_paise)}</span></div>`).join('')}</div>`);
  if (d.dues.owed_to_suppliers_paise > 0) parts.push(`<div class="card att dues"><div class="row"><strong>You owe suppliers ${rp(d.dues.owed_to_suppliers_paise)}</strong><button class="ghost" data-go="dues-suppliers">Open</button></div></div>`);
  $('hmAttention').innerHTML = parts.join('') || '<p class="muted">All clear: nothing late, nothing out of stock, nobody owing.</p>';

  drawHomeStaff();
  const s = d.stock;
  $('hmStock').innerHTML = `<div class="muted">Stock on the shelf</div><div class="row" style="margin-top:4px"><strong>${s.units} pieces</strong><span class="muted">${s.items} items</span></div>
    <div class="row muted" style="margin-top:4px"><span>At selling price</span><span>${rp(s.retail_paise)}</span></div>
    <div class="row muted"><span>At cost</span><span>${s.cost_paise || !s.items_without_cost ? rp(s.cost_paise) : 'not recorded yet'}</span></div>`;
}
function drawHomeStaff() {
  $('hmStaffToday').classList.toggle('on', hmStaffRange === 'today'); $('hmStaffMonth').classList.toggle('on', hmStaffRange === 'month');
  const rows = hmData ? hmData.staff[hmStaffRange] : [];
  $('hmStaff').innerHTML = rows.length ? rows.map((x) => `<div class="row" style="padding:8px 0"><div class="row" style="justify-content:flex-start;gap:12px"><div class="av">${esc((x.name || '?').trim().charAt(0).toUpperCase())}</div><div>${esc(x.name)}<div class="muted">${x.bills} bill${x.bills === 1 ? '' : 's'}${x.returns ? ` · ${x.returns} return${x.returns === 1 ? '' : 's'}` : ''}</div></div></div><strong>${rp(x.net_paise)}</strong></div>`).join('')
    : `<div class="muted">No sales ${hmStaffRange === 'today' ? 'today' : 'this month'} yet.</div>`;
}
$('hmStaffToday').onclick = () => { hmStaffRange = 'today'; drawHomeStaff(); };
$('hmStaffMonth').onclick = () => { hmStaffRange = 'month'; drawHomeStaff(); };
$('hmReports').onclick = () => show('reports');
$('hmAttention').onclick = (e) => {
  const go = e.target.dataset.go;
  if (!go) return;
  if (go === 'stock') $('stStatus').value = e.target.dataset.status || 'out'; // the red line opens sold out, the orange one opens running low
  if (go === 'dues-suppliers') { show('dues'); pane('sup'); } else show(go);
};

drawAccount();
nav.start((location.hash || '').slice(1)); // an admin lands on how the shop is doing, a biller on the billing screen; a reload keeps the screen you were on


// ================= SECURITY CARD (More) =================
async function drawSecurity() {
  const el = $('secCard');
  let t;
  try { t = (await api('api/auth/me')).two_factor; } catch (e) { return; }
  if (!t) return;
  const e = TwoFA.esc;
  if (!t.available) { el.innerHTML = '<strong>Two-factor sign-in</strong><p class="muted" style="margin:4px 0 0">Not available on this server yet.</p>'; return; }
  const low = t.enabled && t.recovery_left <= 3;
  el.innerHTML = `<div class="row"><div><strong>Two-factor sign-in</strong><div class="muted">${t.enabled ? 'Each sign-in asks for a code from your authenticator app.' : 'Off. Turn it on so a stolen password is not enough.'}</div></div><span class="tag ${t.enabled ? '' : 'lime'}">${t.enabled ? 'On' : 'Off'}</span></div>
    <div id="secBody" style="margin-top:12px">${t.enabled ? `<div class="muted ${low ? 'low' : ''}" style="margin-bottom:8px">${t.recovery_left} recovery code${t.recovery_left === 1 ? '' : 's'} left${low ? ': make new ones soon' : ''}</div>
      <div class="row" style="justify-content:flex-start;gap:8px;flex-wrap:wrap"><button class="ghost" id="secNew">New recovery codes</button>${t.required ? '' : '<button class="ghost" id="secOff">Switch off</button>'}</div>` : '<button class="primary cta" id="secOn" style="margin-top:0">Set up two-factor</button>'}</div>
    ${isAdmin() ? `<label style="margin-top:16px">Who must use two-factor</label><div class="row" style="gap:8px"><select id="secPolicy"><option value="admins" ${t.policy === 'admins' ? 'selected' : ''}>Admins only</option><option value="everyone" ${t.policy === 'everyone' ? 'selected' : ''}>Everyone</option></select><button class="ghost" id="secPolicySave">Save</button></div><div id="secMsg"></div>` : ''}`;
  const body = $('secBody');
  if ($('secOn')) $('secOn').onclick = () => TwoFA.enrol(body, { onDone: drawSecurity });
  // renewing codes and switching off both ask again for the password and a current code
  const confirmThen = (label, path, after) => {
    body.innerHTML = `<div id="scMsg"></div><label>Your password</label><input id="scPw" type="password" autocomplete="current-password"><label>Current 6-digit code from the app</label><input id="scCode" inputmode="numeric" maxlength="7" autocomplete="one-time-code">
      <button class="primary" id="scGo" style="margin-top:12px">${e(label)}</button>`;
    $('scGo').onclick = async () => {
      try { after(await TwoFA.call(path, { password: $('scPw').value, code: $('scCode').value })); } catch (err) { TwoFA.msg($('scMsg'), err.message); }
    };
  };
  if ($('secNew')) $('secNew').onclick = () => confirmThen('Make new codes', 'api/auth/2fa/recovery-codes', (r) => {
    body.innerHTML = `<div class="msg ok">New recovery codes. The old ones no longer work.</div><div class="codes">${r.recovery_codes.map((c) => `<code>${e(c)}</code>`).join('')}</div><button class="ghost" id="scDone">Done</button>`;
    $('scDone').onclick = drawSecurity;
  });
  if ($('secOff')) $('secOff').onclick = () => confirmThen('Switch off', 'api/auth/2fa/disable', drawSecurity);
  if ($('secPolicySave')) $('secPolicySave').onclick = async () => {
    try { await api('api/settings', { method: 'PUT', body: { require_2fa: $('secPolicy').value } }); TwoFA.msg($('secMsg'), 'Saved.', true); }
    catch (err) { TwoFA.msg($('secMsg'), err.message); }
  };
}


// ================= CATEGORIES (More) =================
async function loadCategoryAdmin() {
  const list = await api('api/categories');
  $('catList').innerHTML = list.map((c, n) => `<div class="card" style="${c.active ? '' : 'opacity:.65'}"><div class="row"><div><strong>${esc(c.name)}</strong>
      <div class="muted">${c.products} product${c.products === 1 ? '' : 's'} · codes start ${esc(c.prefix || '-')}${c.hsn ? ' · HSN ' + esc(c.hsn) : ''}${c.active ? '' : ' · hidden'}</div></div>
      <span class="chipset"><button class="ghost" data-up="${c.id}" aria-label="Move up" ${n === 0 ? 'disabled' : ''}>↑</button><button class="ghost" data-down="${c.id}" aria-label="Move down" ${n === list.length - 1 ? 'disabled' : ''}>↓</button></span></div>
    <div class="row" style="margin-top:8px;justify-content:flex-start;gap:8px;flex-wrap:wrap"><button class="ghost" data-rename="${c.id}" data-name="${esc(c.name)}">Rename</button>
      <button class="ghost" data-hsn="${c.id}" data-cur="${esc(c.hsn)}">Default HSN</button>
      <button class="ghost" data-toggle="${c.id}" data-to="${c.active ? 0 : 1}">${c.active ? 'Hide' : 'Show again'}</button></div></div>`).join('');
  $('catList')._ids = list.map((c) => c.id);
}
$('catList').onclick = async (e) => {
  const d = e.target.dataset;
  try {
    if (d.rename) { const name = prompt('New name for this category?', d.name); if (!name) return; await api(`api/categories/${d.rename}`, { method: 'PUT', body: { name } }); }
    else if (d.hsn !== undefined && d.cur !== undefined) { const hsn = prompt('Default HSN code for new products in this category (leave empty for none)?', d.cur); if (hsn === null) return; await api(`api/categories/${d.hsn}`, { method: 'PUT', body: { hsn } }); }
    else if (d.toggle) await api(`api/categories/${d.toggle}`, { method: 'PUT', body: { active: d.to === '1' } });
    else if (d.up || d.down) {
      const ids = [...$('catList')._ids], id = Number(d.up || d.down), at = ids.indexOf(id), to = d.up ? at - 1 : at + 1;
      [ids[at], ids[to]] = [ids[to], ids[at]];
      await api('api/categories/reorder', { method: 'POST', body: { ids } });
    } else return;
    msg($('catMsg'), ''); loadCategoryAdmin();
  } catch (err) { msg($('catMsg'), esc(err.message)); }
};
$('catAdd').onclick = async () => {
  try { await api('api/categories', { method: 'POST', body: { name: $('catNew').value } }); $('catNew').value = ''; msg($('catMsg'), 'Added.', true); loadCategoryAdmin(); }
  catch (err) { msg($('catMsg'), esc(err.message)); }
};
$('openCategories').onclick = () => show('categories');

// ---- the full backup, fetched in parts (a big shop is too much for one request) and put together on the phone
$('dlBackup').onclick = async () => {
  $('dlBackup').disabled = true; $('bkMsg').textContent = 'Collecting your data…';
  try {
    const list = await api('api/backup-parts');
    const total = Math.max(list.tables.reduce((a, t) => a + t.rows, 0), 1), tables = {};
    let done = 0;
    for (const t of list.tables) {
      const rows = []; let after = 0;
      for (;;) {
        const r = await api(`api/backup-part?table=${encodeURIComponent(t.name)}&after=${after}`);
        for (const row of r.rows) rows.push(row);
        done += r.rows.length; $('bkMsg').textContent = `Collecting your data… ${Math.min(99, Math.round((done * 100) / total))}%`;
        if (r.next === null) break;
        after = r.next;
      }
      tables[t.name] = rows;
    }
    const blob = new Blob([JSON.stringify({ app: 'tillo', made_at: list.made_at, tables })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `tillo-backup-${list.made_at.slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    $('bkMsg').textContent = `Saved ${a.download}. Keep it somewhere safe.`;
  } catch (e) { $('bkMsg').textContent = e.message; }
  finally { $('dlBackup').disabled = false; }
};


// ================= TAX AND PRICES (More) =================
const money0 = (paise) => (paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
let taxData = null;
async function loadTax() {
  taxData = await api('api/tax');
  const t = taxData, def = t.rules.find((r) => r.id === t.default_rule_id);
  const ruleBox = (r) => `<div class="card" data-rule="${r.id}"><div class="row"><strong>${esc(r.name)}</strong>${r.id === t.default_rule_id ? '<span class="tag lime">Used by the shop</span>' : ''}</div>
    ${r.slabs.map((s, i) => `<div class="grid2" style="margin-top:6px"><div><label>${s.up_to_paise === null ? 'Above that' : 'Up to (₹, with GST)'}</label><input data-up="${i}" inputmode="decimal" value="${s.up_to_paise === null ? '' : money0(s.up_to_paise)}" ${s.up_to_paise === null ? 'disabled placeholder="no limit"' : ''}></div>
      <div><label>GST %</label><input data-rate="${i}" inputmode="decimal" value="${s.rate}"></div></div>`).join('')}
    <div class="row" style="margin-top:10px;justify-content:flex-start;gap:8px;flex-wrap:wrap"><button class="ghost" data-saverule="${r.id}">Save steps</button>
      ${r.id === t.default_rule_id ? '<button class="ghost" data-nodefault="1">Stop using for the whole shop</button>' : `<button class="ghost" data-usedefault="${r.id}">Use for the whole shop</button>`}</div></div>`;
  $('taxGoods').innerHTML = `<p class="muted" style="margin-top:0">${def ? `Products set to "By the price steps" are taxed by their selling price using <strong>${esc(def.name)}</strong>, so a small size and a large size of the same product can have different GST.` : 'Now: every product keeps the one GST rate it has. You can instead let the price decide (for clothes, a lower rate up to a price limit per piece, and a higher one above it).'}</p>
    ${t.rules.map(ruleBox).join('')}
    ${t.rules.length ? '' : `<button class="primary cta" id="taxTemplate" style="margin-top:0">Add clothes steps: 5% up to ₹2,500 a piece, 18% above</button>
      <p class="muted">From the GST notification 9/2025 (Central Tax Rate) of 17 September 2025. Ask your accountant to confirm, and change the numbers if they say so. Adding it does not change any product: products you already have keep their rate until you choose otherwise.</p>`}
    ${t.rules.length ? `<label for="taxCatPick">Different steps for one category</label><div class="row" style="gap:8px"><select id="taxCatPick">${t.categories.map((c) => `<option value="${c.id}">${esc(c.name)}${c.gst_rule_id ? ' · has its own' : ''}</option>`).join('')}</select>
      <select id="taxCatRule"><option value="">Use the shop's</option>${t.rules.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select></div><button class="ghost" id="taxCatSave" style="margin-top:8px">Save for this category</button>` : ''}`;
  $('taxWork').innerHTML = t.services.map((v) => `<div class="card"><strong>${esc(v.label)}</strong><div class="grid2"><div><label>GST %</label><input data-svc="${v.kind}" data-f="gst_rate" inputmode="decimal" value="${v.gst_rate}"></div>
    <div><label>SAC code</label><input data-svc="${v.kind}" data-f="sac" inputmode="numeric" value="${esc(v.sac)}"></div></div></div>`).join('');
  $('bulkCat').innerHTML = t.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
}
$('openTax').onclick = () => show('tax');
$('taxGoods').onclick = async (e) => {
  const d = e.target.dataset;
  try {
    if (e.target.id === 'taxTemplate') { const r = await api('api/tax/rules', { method: 'POST', body: { name: taxData.template.name, slabs: taxData.template.slabs } }); await api('api/tax/default', { method: 'PUT', body: { rule_id: r.id } }); msg($('taxMsg'), 'Added, and used for the whole shop. Products you add from now on follow it; existing products are unchanged.', true); }
    else if (d.saverule) {
      const box = e.target.closest('[data-rule]'), r = taxData.rules.find((x) => x.id === Number(d.saverule));
      const slabs = r.slabs.map((s, i) => ({ up_to: s.up_to_paise === null ? null : box.querySelector(`[data-up="${i}"]`).value, rate: box.querySelector(`[data-rate="${i}"]`).value }));
      await api(`api/tax/rules/${r.id}`, { method: 'PUT', body: { name: r.name, slabs } }); msg($('taxMsg'), 'Saved. New bills use these steps.', true);
    } else if (d.usedefault) { await api('api/tax/default', { method: 'PUT', body: { rule_id: Number(d.usedefault) } }); msg($('taxMsg'), 'Saved.', true); }
    else if (d.nodefault) { await api('api/tax/default', { method: 'PUT', body: { rule_id: null } }); msg($('taxMsg'), 'Saved. Products that follow the steps use their own rate again.', true); }
    else if (e.target.id === 'taxCatSave') { await api(`api/tax/category/${$('taxCatPick').value}`, { method: 'PUT', body: { rule_id: $('taxCatRule').value || null } }); msg($('taxMsg'), 'Saved.', true); }
    else return;
    loadTax();
  } catch (err) { msg($('taxMsg'), esc(err.message)); }
};
$('taxWorkSave').onclick = async () => {
  const body = {};
  document.querySelectorAll('#taxWork [data-svc]').forEach((i) => { (body[i.dataset.svc] ??= {})[i.dataset.f] = i.value; });
  try { await api('api/tax/services', { method: 'PUT', body }); msg($('taxMsg'), 'Saved. New orders use these.', true); } catch (e) { msg($('taxMsg'), esc(e.message)); }
};
$('bulkGo').onclick = async () => {
  const pct = $('bulkPct').value, name = $('bulkCat').selectedOptions[0]?.textContent;
  if (!pct || !confirm(`Change every price in ${name} by ${pct}%? Bills already made keep their prices.`)) return;
  try { const r = await api(`api/categories/${$('bulkCat').value}/raise-prices`, { method: 'POST', body: { percent: pct } }); msg($('taxMsg'), `Changed ${r.changed} prices.`, true); $('bulkPct').value = ''; } catch (e) { msg($('taxMsg'), esc(e.message)); }
};


// ================= PHOTOS OF SUPPLIER BILLS =================
// A photo is made small on the phone first (longest side about 1600 px, JPEG), so it uploads quickly on mobile data; the server checks it again.
const RC_MAX = 6, RC_TARGET = 500_000, RC_LIMIT = 1_500_000;
async function shrinkReceipt(file) {
  if (file.type === 'application/pdf') {
    if (file.size > RC_LIMIT) throw new Error(`${file.name}: that PDF is too big (1.5 MB at most). Take a photo of the bill instead.`);
    return { blob: file, name: file.name || 'bill.pdf', mime: 'application/pdf' };
  }
  if (!/^image\//.test(file.type)) throw new Error(`${file.name || 'That file'} is not a photo or a PDF.`);
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { throw new Error(`${file.name || 'That picture'} could not be opened. Try another photo.`); }
  let blob;
  for (const [side, q] of [[1600, 0.72], [1600, 0.6], [1280, 0.6], [1024, 0.55], [800, 0.5]]) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= RC_TARGET) break;
  }
  if (!blob || blob.size > RC_LIMIT) throw new Error('That photo is too detailed to keep. Take it again from a little further away.');
  return { blob, name: (file.name || 'bill').replace(/\.\w+$/, '') + '.jpg', mime: 'image/jpeg' };
}
const blobToB64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
async function sendReceipt(purchaseId, item) { return api(`api/purchases/${purchaseId}/files`, { method: 'POST', body: { name: item.name, data: await blobToB64(item.blob) } }); }

let rcPending = [];
function drawPending() {
  $('rcThumbs').innerHTML = rcPending.map((r, n) => `<div class="thumb">${r.mime === 'application/pdf' ? '<div class="pdf">PDF</div>' : `<img src="${r.url}" alt="Photo ${n + 1} of the supplier's bill">`}<button class="ghost" data-rcrm="${n}">Remove</button></div>`).join('');
}
$('rcFile').onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = ''; msg($('rcMsg'), '');
  for (const f of files) {
    if (rcPending.length >= RC_MAX) { msg($('rcMsg'), `A supplier bill can have ${RC_MAX} photos at most.`); break; }
    try { const r = await shrinkReceipt(f); r.url = URL.createObjectURL(r.blob); rcPending.push(r); drawPending(); } catch (err) { msg($('rcMsg'), esc(err.message)); }
  }
};
$('rcThumbs').onclick = (e) => { const n = e.target.dataset.rcrm; if (n === undefined) return; URL.revokeObjectURL(rcPending[n].url); rcPending.splice(n, 1); drawPending(); };
async function uploadPending(purchaseId) { // after the bill is saved; returns the messages of any that failed
  const failed = [];
  for (const r of rcPending) { try { await sendReceipt(purchaseId, r); } catch (err) { failed.push(err.message); } URL.revokeObjectURL(r.url); }
  rcPending = []; drawPending();
  return failed;
}

// the viewer: every photo of one supplier bill, to look at, download, remove, or add to
let rcBill = null;
async function openReceipts(id, title) { rcBill = { id, title }; show('receipts'); }
async function drawReceipts() {
  if (!rcBill) return goBack();
  $('rcTitle').textContent = rcBill.title; msg($('rcViewMsg'), '');
  try {
    const p = await api(`api/purchases/${rcBill.id}`);
    $('rcView').innerHTML = p.files.length ? p.files.map((f) => `<div class="card"><div class="row"><strong style="min-width:0;overflow:hidden;text-overflow:ellipsis">${esc(f.name)}</strong><span class="muted">${Math.round(f.size / 1024)} KB</span></div>
      ${f.mime === 'application/pdf' ? '<p class="muted">A PDF. Tap Download to open it.</p>' : `<div class="zoomwrap"><img src="api/purchases/${p.id}/files/${f.id}" alt="${esc(f.name)}"></div>`}
      <div class="row" style="margin-top:8px;justify-content:flex-start;gap:8px"><a class="ghost" style="display:inline-block;margin:0" href="api/purchases/${p.id}/files/${f.id}" download="${esc(f.name)}">Download</a><button class="ghost" data-rcdel="${f.id}">Remove</button></div></div>`).join('')
      : '<p class="muted">No photos yet for this bill.</p>';
    $('rcAddFile').closest('label').hidden = p.files.length >= RC_MAX;
  } catch (e) { msg($('rcViewMsg'), esc(e.message)); }
}
$('rcView').onclick = async (e) => {
  const id = e.target.dataset.rcdel; if (!id || !confirm('Remove this photo?')) return;
  try { await api(`api/purchases/${rcBill.id}/files/${id}/remove`, { method: 'POST', body: {} }); drawReceipts(); } catch (err) { msg($('rcViewMsg'), esc(err.message)); }
};
$('rcAddFile').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { await sendReceipt(rcBill.id, await shrinkReceipt(f)); drawReceipts(); } catch (err) { msg($('rcViewMsg'), esc(err.message)); }
};
$('rcClose').onclick = () => goBack();
async function drawUsage() {
  try { const u = await api('api/receipts/usage'); $('rcUsage').textContent = `Storage used by supplier-bill photos: ${(u.bytes / 1048576).toFixed(1)} MB (${u.files} ${u.files === 1 ? 'file' : 'files'}).`; } catch (e) { $('rcUsage').textContent = ''; }
}


// ================= IMPORT FROM EXCEL (More) =================
// The file is read and checked in a worker (import-worker.js). Nothing is saved until the preview is accepted; then the rows go to the server a few hundred at a time.
let imWorker = null, imState = null, imLimits = null, imResume = null, imRun = null;
const fmtDur = (s) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} hours`);
const imSay = (html, ok) => msg($('imMsg'), html, ok);
const downloadBytes = (bytes, name, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes], { type })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); };
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function loadImport() {
  $('imStart').hidden = false; $('imWork').hidden = true; imSay('');
  try { imLimits = await api('api/import/limits'); $('imPlan').value = imLimits.plan; } catch (e) { return imSay(esc(e.message)); }
  const batches = await api('api/import/batches');
  const open = batches.filter((b) => ['running', 'paused'].includes(b.status) && b.rows_done < b.rows_total);
  $('imPaused').innerHTML = open.map((b) => `<div class="card" style="border-color:var(--brand)"><strong>Import of "${esc(b.file_name)}" paused at ${fmtN(b.rows_done)} of ${fmtN(b.rows_total)}</strong>
    <div class="muted">${b.status === 'paused' ? 'Choose the same file to carry on where it stopped.' : 'It was interrupted. Choose the same file to carry on.'}</div><button class="primary cta" data-resume="${b.id}" style="margin-top:8px">Resume (choose the same file)</button></div>`).join('');
  $('imHistory').innerHTML = batches.map((b) => `<div class="card"><div class="row"><div style="min-width:0"><strong style="overflow-wrap:anywhere">${esc(b.file_name)}</strong><div class="muted">${esc(b.created_at.slice(0, 10))} · ${fmtN(b.products)} products, ${fmtN(b.items)} sizes · ${b.status === 'done' ? 'finished' : b.status}</div></div></div>
    <div class="row" style="margin-top:8px;justify-content:flex-start;gap:8px;flex-wrap:wrap">${b.items ? `<button class="ghost" data-bc="${b.id}">Download barcodes (Excel)</button>` : ''}${['done', 'stopped', 'paused', 'undoing'].includes(b.status) && b.items ? `<button class="ghost" data-undo="${b.id}">Undo this import</button>` : ''}</div></div>`).join('') || '<p class="muted">None yet.</p>';
}
$('imPlan').onchange = async () => { try { await api('api/settings', { method: 'PUT', body: { cf_plan: $('imPlan').value } }); imLimits = await api('api/import/limits'); imSay('Saved.', true); } catch (e) { imSay(esc(e.message)); } };
$('openImport').onclick = () => show('import');
$('imTemplate').onclick = async () => { // the template with this shop's own categories in the dropdown
  const cats = (await api('api/categories')).filter((c) => c.active).map((c) => c.name);
  downloadBytes(TilloXlsx.write(TilloTemplate.build(cats)), 'tillo-stock-template.xlsx', XLSX_TYPE);
};
$('imPaused').onclick = (e) => { if (e.target.dataset.resume) { imResume = Number(e.target.dataset.resume); $('imFile').click(); } };
$('imHistory').onclick = async (e) => {
  const d = e.target.dataset;
  try {
    if (d.bc) await downloadBarcodes(Number(d.bc));
    else if (d.undo) {
      if (!confirm('Remove every item this import made? This only works if none of them has been sold, returned, bought against or changed by hand.')) return;
      let r; do { r = await api(`api/import/${d.undo}/undo`, { method: 'POST', body: {} }); imSay(`Removing… ${fmtN(r.remaining)} left`, true); } while (!r.done);
      await loadImport(); imSay('The import was undone.', true);
    }
  } catch (err) { imSay(esc(err.message)); }
};

// barcodes of one import (or any list) as an Excel file, fetched a page at a time
async function downloadBarcodes(batch, query = '', say = imSay) {
  say('Collecting the barcodes…', true);
  const rows = [['Style code', 'Product name', 'Size', 'Colour', 'SKU', 'Barcode', 'Price with GST']];
  let after = 0;
  for (;;) {
    const r = await api(`api/export/items?${batch ? 'batch=' + batch + '&' : ''}${query}&after=${after}`);
    for (const i of r.rows) rows.push([i.style_code ?? '', i.name, i.size, i.colour, i.sku ?? '', i.barcode, i.price_paise / 100]);
    if (r.next === null) break; after = r.next; say(`Collecting the barcodes… ${fmtN(rows.length - 1)}`, true);
  }
  downloadBytes(TilloXlsx.write([{ name: 'Barcodes', rows, textCols: [0, 4, 5], widths: [13, 32, 9, 12, 20, 16, 14] }]), batch ? `tillo-barcodes-import-${batch}.xlsx` : 'tillo-barcodes.xlsx', XLSX_TYPE);
  say(`Saved ${fmtN(rows.length - 1)} barcodes.`, true);
}

$('imFile').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  imSay(''); $('imStart').hidden = true; $('imWork').hidden = false;
  $('imWork').innerHTML = `<div class="card"><strong id="imProg">Opening the file…</strong><div class="bar" style="width:30%;margin-top:8px"></div></div>`;
  const cats = (await api('api/categories')).filter((c) => c.active).map((c) => c.name);
  imState = { file, cats, buffer: await file.arrayBuffer(), map: null };
  startWorker();
  imWorker.postMessage({ type: 'read', name: file.name, buffer: imState.buffer, categories: cats }, [imState.buffer]);
};
function startWorker() {
  imWorker?.terminate();
  imWorker = new Worker('import-worker.js');
  imWorker.onmessage = (m) => {
    const d = m.data;
    if (d.type === 'progress') { if ($('imProg')) $('imProg').textContent = d.text; }
    else if (d.type === 'error') { imSay(esc(d.message)); $('imStart').hidden = false; $('imWork').hidden = true; loadImport(); }
    else if (d.type === 'columns') { imState.cols = d; drawColumns(); }
    else if (d.type === 'row') drawRowEditor(d);
    else if (d.type === 'checked') onChecked(d);
    else if (d.type === 'rechecked') { imState.valid = d.valid; drawPreview(); }
    else if (d.type === 'report') downloadBytes(d.bytes, 'tillo-rows-to-fix.xlsx', XLSX_TYPE);
  };
}
// "This is what we understood from your file": each thing Tillo needs, and the column it will be read from. Every one can be changed.
const IM_FIELDS = [['name', 'Product name', true], ['price', 'Selling price (with GST)'], ['qty', 'Quantity in stock'], ['size', 'Size'], ['colour', 'Colour'], ['category', 'Category'], ['barcode', 'Barcode'],
  ['price_excl', 'Price before GST', false, true], ['cost', 'Cost price', false, true], ['gst', 'GST %', false, true], ['hsn', 'HSN', false, true], ['style', 'Style code', false, true], ['sku', 'SKU', false, true], ['type', 'Stock type (Many / One piece)', false, true]];
function drawColumns() {
  const d = imState.cols, map = (imState.map ??= { ...d.map });
  const pick = ([k, label, must]) => {
    const col = d.columns.find((c) => c.i === map[k]);
    return `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><label for="imc_${k}" style="margin:0 0 4px">${label}${must ? ' (needed)' : ''}</label>
      <select id="imc_${k}" data-imcol="${k}"><option value="">Not in my file</option>${d.columns.map((c) => `<option value="${c.i}" ${map[k] === c.i ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <div class="muted" style="margin-top:4px;overflow-wrap:anywhere">${col ? 'For example: ' + esc(col.samples.join(', ') || '(empty)') : ''}</div></div>`;
  };
  const found = IM_FIELDS.filter(([k]) => map[k] !== undefined).length;
  const main = IM_FIELDS.filter((f) => !f[3]), more = IM_FIELDS.filter((f) => f[3]);
  const open = more.some(([k]) => map[k] !== undefined);
  $('imWork').innerHTML = `<div class="card soft"><strong>Check the columns</strong><div class="muted">We matched ${found} column${found === 1 ? '' : 's'} from ${esc(imState.file.name)}. Change any that are wrong.</div></div>
    <div class="card">${main.map(pick).join('')}<details ${open ? 'open' : ''} style="margin-top:8px"><summary>More columns (cost, GST, codes)</summary>${more.map(pick).join('')}</details></div>
    <div id="imColMsg"></div><button class="primary cta" id="imColGo">Looks right, continue</button>
    <button class="ghost" id="imColCancel" style="width:100%;margin-top:10px">Cancel</button>`;
  $('imWork').querySelectorAll('[data-imcol]').forEach((el) => { el.onchange = () => {
    const k = el.dataset.imcol;
    if (el.value === '') delete map[k]; else { for (const o of Object.keys(map)) if (map[o] === Number(el.value)) delete map[o]; map[k] = Number(el.value); } // one column feeds one thing
    const wasOpen = $('imWork').querySelector('details').open; drawColumns(); $('imWork').querySelector('details').open = wasOpen;
  }; });
  $('imColCancel').onclick = () => { imWorker?.terminate(); imResume = null; loadImport(); };
  $('imColGo').onclick = () => {
    if (map.name === undefined) return msg($('imColMsg'), 'Choose the column that has the product name.');
    if (map.price === undefined && map.price_excl === undefined) return msg($('imColMsg'), 'Choose the column that has the price.');
    $('imWork').innerHTML = '<div class="card"><strong id="imProg">Checking your rows…</strong></div>';
    imWorker.postMessage({ type: 'map', map, categories: imState.cats, parse_ms: d.parse_ms });
  };
}
// Fix one row without going back to Excel.
function drawRowEditor({ n, cells }) {
  const shown = TilloImport.KEYS.map((k, i) => ({ k, i })).filter(({ k }) => ['name', 'price', 'qty', 'size', 'colour', 'category'].includes(k) || imState.map?.[k] !== undefined);
  const box = $('imEdit'); if (!box) return;
  box.innerHTML = `<div class="card" style="border-color:var(--brand)"><strong>Row ${fmtN(n)}</strong>${shown.map(({ k, i }) => `<label>${esc(TilloImport.HEADERS[i])}</label><input data-ime="${i}" value="${esc(cells[i] ?? '')}">`).join('')}
    <button class="primary" id="imEditSave">Save this row</button><button class="ghost" id="imEditCancel" style="width:100%;margin-top:8px">Cancel</button></div>`;
  box.scrollIntoView({ block: 'start' });
  $('imEditCancel').onclick = () => { box.innerHTML = ''; };
  $('imEditSave').onclick = () => {
    const next = [...cells]; box.querySelectorAll('[data-ime]').forEach((el) => { next[el.dataset.ime] = el.value; });
    $('imWork').innerHTML = '<div class="card"><strong id="imProg">Checking again…</strong></div>';
    imWorker.postMessage({ type: 'edit', n, cells: next });
  };
}
// Which of these barcodes, SKUs and style codes are already in the shop? Asked 5,000 at a time.
async function checkAgainstShop(valid) {
  const out = [], bad = new Set();
  const ask = async (kind, field, label) => {
    const rows = valid.filter((r) => r[field]); const seen = new Map(rows.map((r) => [r[field], r]));
    const list = [...seen.keys()];
    for (let i = 0; i < list.length; i += 5000) {
      $('imProg') && ($('imProg').textContent = `Checking ${label} against your shop… ${Math.min(i + 5000, list.length)} of ${list.length}`);
      const r = await api('api/import/check', { method: 'POST', body: { [kind]: list.slice(i, i + 5000) } });
      for (const v of r[kind]) for (const row of rows.filter((x) => x[field] === v)) { out.push({ row: row.n, col: label === 'style codes' ? 'Style code' : label === 'SKUs' ? 'SKU' : 'Barcode', level: label === 'style codes' ? 'warn' : 'error',
        why: label === 'style codes' ? `Style code ${v} is already in your shop: these rows are added to that product if the name matches` : `${label === 'SKUs' ? 'SKU' : 'Barcode'} ${v} is already used by another item in your shop` }); if (label !== 'style codes') bad.add(row.n); }
    }
  };
  await ask('barcodes', 'barcode', 'barcodes'); await ask('skus', 'sku', 'SKUs'); await ask('styles', 'style', 'style codes');
  return { problems: out, bad: [...new Set(bad)] };
}
async function onChecked(d) {
  imState.check = d; imState.valid = d.result.valid;
  if (d.result.problems.some((p) => p.row === 1 && p.level === 'error')) { drawPreview(); return; }
  try {
    const { problems, bad } = await checkAgainstShop(d.result.valid);
    if (problems.length) imWorker.postMessage({ type: 'recheck', problems, rows: bad });
    else drawPreview();
  } catch (err) { imSay(esc(err.message)); drawPreview(); }
}
const probLine = (p) => `<div class="row" style="align-items:flex-start;padding:6px 0;border-bottom:1px solid var(--line)"><span class="${p.level === 'error' ? 'low' : 'muted'}" style="flex:none;min-width:76px">Row ${fmtN(p.row)}</span><span style="text-align:left;flex:1;min-width:0;overflow-wrap:anywhere"><strong>${esc(p.col)}:</strong> ${esc(p.why)}</span>${p.row > 1 ? `<button type="button" class="ghost" data-imfix="${p.row}" style="flex:none;margin-left:8px">Edit</button>` : ''}</div>`;
function drawPreview(more = 0) {
  const d = imState.check, r = d.result, valid = imState.valid;
  const errors = r.problems.filter((p) => p.level === 'error'), warns = r.problems.filter((p) => p.level === 'warn');
  const st = { products: new Set(valid.map((x) => x.group)).size, variants: valid.length, pieces: valid.reduce((a, x) => a + x.qty, 0) };
  const value = valid.reduce((a, x) => a + (x.price_paise ?? Math.round((x.price_excl_paise ?? 0) * (1 + (x.gst ?? 5) / 100))) * x.qty, 0);
  const lim = imLimits, perItem = lim.writes_per_item, est = valid.length * perItem;
  const days = lim.plan === 'free' ? Math.max(1, Math.ceil(est / (lim.daily_budget || 1))) : 1;
  const unknown = Object.entries(r.unknown_categories);
  const fatal = r.problems.some((p) => p.row === 1 && p.level === 'error');
  $('imWork').innerHTML = `<div class="card hero"><div class="muted">${esc(imState.file.name)}</div><div class="big">${fmtN(valid.length)} of ${fmtN(d.total_rows)} rows can be imported</div>
      <div class="muted">${fmtN(st.products)} products · ${fmtN(st.variants)} sizes · ${fmtN(st.pieces)} pieces · worth ${rp(value)} at selling price</div></div>
    <div class="muted">Opened in ${(d.parse_ms / 1000).toFixed(1)} s, checked in ${(d.check_ms / 1000).toFixed(1)} s.${r.skipped_examples ? ` ${r.skipped_examples} example rows skipped.` : ''}</div>
    ${fatal ? '' : `<div class="card ${est > (lim.left_today ?? Infinity) ? '' : 'soft'}"><strong>This import writes about ${fmtN(est)} database rows.</strong>
      <div class="muted">${lim.plan === 'free' ? `Your Free plan allows 100,000 a day${lim.used_today ? ` (${fmtN(lim.used_today)} already used by imports today)` : ''}. ${days > 1 ? `So it will take about ${days} days: Tillo imports up to the day's allowance, pauses, and you press Resume tomorrow.` : 'That fits in one day.'}` : 'You said you are on the Paid plan: no daily limit applies. (More in DEPLOY.md.)'}</div></div>`}
    ${unknown.length ? `<div class="card"><strong>${unknown.length} categories are not in your list</strong>
      <div class="muted">${unknown.slice(0, 8).map(([n, c]) => `${esc(n)} (${c} rows)`).join(', ')}${unknown.length > 8 ? '…' : ''}</div>
      <button class="ghost" id="imMakeCats" style="margin-top:8px">Create these categories</button></div>` : ''}
    ${errors.length ? `<h2 style="font-size:19px;margin-top:16px;color:var(--bad)">${fmtN(errors.length)} problems to fix</h2><div class="card">${errors.slice(0, 20 + more).map(probLine).join('')}${errors.length > 20 + more ? `<button class="ghost" id="imMoreErr" style="margin-top:8px">Show more</button>` : ''}</div>
      <button class="ghost" id="imReport" style="width:100%">Download the error report (Excel)</button>` : '<div class="msg ok">No problems found.</div>'}
    ${warns.length ? `<details style="margin-top:10px"><summary>${fmtN(warns.length)} things to look at (they do not stop the import)</summary><div class="card">${warns.slice(0, 50).map(probLine).join('')}</div></details>` : ''}
    <div id="imEdit"></div>
    <button class="ghost" id="imColBack" style="width:100%;margin-top:10px">Change the column matching</button>
    <details style="margin-top:10px"><summary>The first 20 rows as they will be imported</summary><div style="overflow-x:auto"><table class="t"><tr><th>Name</th><th>Size</th><th>Colour</th><th>Price</th><th>Qty</th><th></th></tr>
      ${valid.slice(0, 20).map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.size)}</td><td>${esc(x.colour)}</td><td>${x.price_paise == null ? esc(rp(x.price_excl_paise)) + ' + GST' : esc(rp(x.price_paise))}</td><td>${x.qty}</td><td><button type="button" class="ghost" data-imfix="${x.n}">Edit</button></td></tr>`).join('')}</table></div></details>
    ${valid.length ? `<button class="primary cta" id="imGo">${imResume ? 'Resume the import' : 'Import the valid rows now'} (${fmtN(valid.length)})</button>` : ''}
    <button class="ghost" id="imCancel" style="width:100%;margin-top:10px">${errors.length ? 'Cancel and fix the file first' : 'Cancel'}</button>`;
  $('imMoreErr') && ($('imMoreErr').onclick = () => drawPreview(more + 200));
  $('imWork').querySelectorAll('[data-imfix]').forEach((b) => { b.onclick = () => imWorker.postMessage({ type: 'row', n: Number(b.dataset.imfix) }); });
  $('imColBack').onclick = drawColumns;
  $('imReport') && ($('imReport').onclick = () => imWorker.postMessage({ type: 'report' }));
  $('imCancel').onclick = () => { imWorker?.terminate(); imResume = null; loadImport(); };
  $('imMakeCats') && ($('imMakeCats').onclick = async () => {
    try {
      for (const [name] of unknown) await api('api/categories', { method: 'POST', body: { name } });
      const cats = (await api('api/categories')).filter((c) => c.active).map((c) => c.name); imState.cats = cats;
      $('imWork').innerHTML = '<div class="card"><strong id="imProg">Checking again…</strong></div>'; imWorker.postMessage({ type: 'again', categories: cats });
    } catch (err) { imSay(esc(err.message)); }
  });
  $('imGo') && ($('imGo').onclick = () => runImport());
}

async function runImport() {
  const valid = imState.valid, fp = `${imState.file.name}|${imState.check.total_rows}|${valid.length}`;
  let batch, chunkSize = imLimits.chunk_rows;
  try {
    if (imResume) { batch = await api(`api/import/${imResume}`); chunkSize = batch.chunk_rows; if (batch.fingerprint !== fp) { imResume = null; return imSay('That is not the same file as the one that was paused. Choose the same file, or cancel and start a new import.'); } batch = await api(`api/import/${batch.id}/resume`, { method: 'POST', body: {} }); }
    else batch = await api('api/import/start', { method: 'POST', body: { file_name: imState.file.name, rows_total: valid.length, chunks_total: TilloImport.chunkRows(valid, chunkSize).length, fingerprint: fp, chunk_rows: chunkSize } });
  } catch (err) { return imSay(esc(err.message)); }
  const chunks = TilloImport.chunkRows(valid, chunkSize);
  imResume = null; imLimits = await api('api/import/limits');
  imRun = { stop: false, started: Date.now(), done: new Set(batch.chunks), batch, items: batch.items, products: batch.products, skipped: [], skippedCount: batch.skipped, written: 0, rowsDone: batch.rows_done };
  const t0 = Date.now(), startRows = batch.rows_done;
  $('imWork').innerHTML = `<div class="card"><strong id="imTitle">Importing…</strong><div style="height:14px;background:var(--soft);border-radius:8px;margin-top:10px;overflow:hidden"><div id="imBar" style="height:100%;width:0;background:var(--accent)"></div></div>
    <div class="muted" id="imStats" style="margin-top:8px"></div></div><button class="ghost" id="imStop" style="width:100%">Stop</button>
    <p class="muted">Keep this screen open. If the phone sleeps or the signal drops, nothing is lost: open Import from Excel again and choose the same file to resume.</p>`;
  $('imStop').onclick = () => { imRun.stop = true; $('imStop').disabled = true; $('imTitle').textContent = 'Stopping…'; };
  let budgetLeft = imLimits.left_today, reason = 'done';
  try {
    for (let i = 0; i < chunks.length; i++) {
      if (imRun.done.has(i + 1)) continue;
      if (imRun.stop) { reason = 'stopped'; break; }
      const est = chunks[i].length * imLimits.writes_per_item;
      if (budgetLeft !== null && est > budgetLeft && $('imWork')) { reason = 'budget'; break; }
      const res = await api(`api/import/${batch.id}/chunk`, { method: 'POST', body: { chunk_no: i + 1, rows: chunks[i].map(slimRow) } });
      imRun.done.add(i + 1);
      if (!res.repeat) { imRun.items += res.items; imRun.products += res.products; imRun.skippedCount += res.skipped_count; imRun.skipped.push(...res.skipped); imRun.rowsDone += res.rows; imRun.written += res.rows_written ?? res.items * imLimits.writes_per_item; }
      if (budgetLeft !== null) budgetLeft -= res.rows_written ?? res.items * imLimits.writes_per_item;
      const pct = Math.round((imRun.rowsDone / valid.length) * 100), secs = (Date.now() - t0) / 1000, rate = (imRun.rowsDone - startRows) / Math.max(secs, 0.5);
      $('imBar').style.width = pct + '%';
      $('imStats').textContent = `${pct}% · ${fmtN(imRun.rowsDone)} of ${fmtN(valid.length)} · ${rate.toFixed(0)} items a second · about ${fmtDur((valid.length - imRun.rowsDone) / Math.max(rate, 1))} left`;
    }
    if (reason === 'done' && imRun.done.size >= chunks.length) await api(`api/import/${batch.id}/finish`, { method: 'POST', body: { status: 'done' } });
    else await api(`api/import/${batch.id}/finish`, { method: 'POST', body: { status: 'paused' } });
  } catch (err) { reason = 'error'; imRun.error = err.message; try { await api(`api/import/${batch.id}/finish`, { method: 'POST', body: { status: 'paused' } }); } catch (e) { /* offline: the server still knows how far it got */ } }
  drawImportEnd(reason, batch, valid.length);
}
const slimRow = (r) => ({ n: r.n, group: r.group, style: r.style, name: r.name, category: r.category, kind: r.kind, size: r.size, colour: r.colour, price_paise: r.price_paise, price_excl_paise: r.price_excl_paise, gst: r.gst, hsn: r.hsn, cost_paise: r.cost_paise, qty: r.qty, barcode: r.barcode, sku: r.sku });
function drawImportEnd(reason, batch, total) {
  const r = imRun, finished = reason === 'done';
  const head = finished ? 'The import is finished' : reason === 'budget' ? "Paused for today: you reached today's allowance" : reason === 'stopped' ? 'Stopped' : 'Paused: the connection was lost';
  $('imWork').innerHTML = `<div class="donecard"><div class="tick" aria-hidden="true" style="${finished ? '' : 'background:var(--accent-soft);color:var(--brand)'}">${finished ? '✓' : 'II'}</div><h2>${head}</h2>
    <div class="muted">${fmtN(r.rowsDone)} of ${fmtN(total)} rows done${r.error ? ` · ${esc(r.error)}` : ''}</div></div>
    <div class="card donelist"><div class="row"><span>Products made</span><strong>${fmtN(r.products)}</strong></div><div class="row"><span>Sizes made (each with its own barcode)</span><strong>${fmtN(r.items)}</strong></div>
      <div class="row"><span>Rows skipped</span><strong class="${r.skippedCount ? 'low' : ''}">${fmtN(r.skippedCount)}</strong></div><div class="row"><span>Database rows written</span><strong>${fmtN(r.written)}</strong></div></div>
    ${r.skipped.length ? `<details><summary>Why rows were skipped</summary><div class="card">${r.skipped.slice(0, 50).map((s) => probLine({ row: s.row, col: s.col, why: s.why, level: 'error' })).join('')}</div></details>` : ''}
    ${finished ? '' : reason === 'budget' ? '<p class="muted">Tomorrow, open Import from Excel, choose the same file and press Resume. Everything done so far is saved.</p>' : '<p class="muted">Open Import from Excel again, choose the same file and press Resume.</p>'}
    ${r.items ? `<button class="primary" id="imBc" style="margin-top:12px">Download barcodes (Excel)</button>` : ''}
    <button class="ghost" id="imBack" style="width:100%;margin-top:10px">Back to Import from Excel</button>`;
  $('imBc') && ($('imBc').onclick = () => downloadBarcodes(batch.id).catch((e) => imSay(esc(e.message))));
  $('imBack').onclick = () => loadImport();
}

// ================= PRINT CENTER: labels (More → Print labels) =================
// A label is drawn as a picture at the printer's own dots (labelengine.js lays it out, labelrender.js draws it), so what you preview is what prints.
// Printing is a part at a time (the part size is a setting), never all 50,000 at once.
const LB = TilloLabels, LBR = TilloLabelRender;
let lbCfg = null, lbSel = { p: 0, t: 0 }, lbLogo = null, lbRun = null;
const PROFILE_FIELDS = [
  ['name', 'Name', 'text'], ['dpi', 'Printer sharpness (DPI)', 'select', [[203, '203 (most label printers)'], [300, '300']]], ['width_mm', 'Label width (mm)', 'num'], ['height_mm', 'Label height (mm)', 'num'],
  ['media', 'Label type', 'select', [['gap', 'Labels with a gap between'], ['blackmark', 'Black mark on the back'], ['continuous', 'Continuous roll']]], ['gap_mm', 'Gap between labels (mm)', 'num'],
  ['across', 'Labels across the roll', 'select', [[1, '1'], [2, '2'], [3, '3']]], ['hgap_mm', 'Gap between columns (mm)', 'num'], ['margin_left_mm', 'Left and right margin (mm)', 'num'], ['margin_top_mm', 'Top and bottom margin (mm)', 'num'],
  ['offset_x_mm', 'Fine offset across (mm, can be negative)', 'num'], ['offset_y_mm', 'Fine offset down (mm, can be negative)', 'num'], ['rotation', 'Turn the label', 'select', [[0, 'Not turned'], [90, '90°'], [180, '180°'], [270, '270°']]],
  ['method', 'Printing method', 'select', [['transfer', 'Thermal transfer (with ribbon)'], ['direct', 'Direct thermal (no ribbon)']]], ['darkness', 'Darkness (0 to 15)', 'num'], ['speed', 'Speed (1 to 10)', 'num'], ['max_width_mm', 'Widest the printer prints (mm)', 'num'], ['note', 'How it is connected (a note)', 'text'],
];
const TPL_ELEMENTS = [['shop', 'Shop name'], ['logo', 'Shop logo'], ['name', 'Product name'], ['variant', 'Size and colour'], ['sku', 'SKU'], ['price', 'Price'], ['barcode', 'Barcode'], ['border', 'Border']];

async function loadLabelsScreen() {
  lbMsg('');
  lbCfg = await api('api/print/config');
  lbSel.p = Math.min(lbSel.p, lbCfg.profiles.length - 1); lbSel.t = lbCfg.default_template;
  if (settings.logo_v && !lbLogo) lbLogo = await LBR.loadImage('api/logo?v=' + encodeURIComponent(settings.logo_v));
  const [cats, batches] = await Promise.all([api('api/categories'), api('api/import/batches')]);
  $('lbCat').innerHTML = '<option value="">Every category</option>' + cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  $('lbBatch').innerHTML = batches.filter((b) => b.items).map((b) => `<option value="${b.id}">${esc(b.file_name)} · ${esc(b.created_at.slice(0, 10))} (${fmtN(b.items)})</option>`).join('') || '<option value="">No imports yet</option>';
  $('lbPart').value = lbCfg.part_size; drawReceiptForm();
  // the usual job, already chosen: what was ticked (or else everything still without a label), one label for each piece
  $('lbSource').value = picked.size ? 'picked' : 'unprinted'; $('lbQty').value = 'stock'; $('lbFixedBox').hidden = true; $('lbMore').open = false; $('lbParts').innerHTML = ''; lbRun = null;
  drawLabelForms(); $('lbSource').onchange();
}
const lbMsg = (t, ok) => msg($('lbMsg'), t, ok);
function drawLabelForms() {
  $('lbProfile').innerHTML = lbCfg.profiles.map((p, i) => `<option value="${i}" ${i === lbSel.p ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  $('lbTpl').innerHTML = lbCfg.templates.map((t, i) => `<option value="${i}" ${i === lbSel.t ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  $('lbTemplate').innerHTML = $('lbTpl').innerHTML;
  const p = lbCfg.profiles[lbSel.p], t = lbCfg.templates[lbSel.t];
  $('lbProfileForm').innerHTML = PROFILE_FIELDS.map(([k, label, type, opts]) => `<label>${label}</label>` + (type === 'select'
    ? `<select data-pf="${k}">${opts.map(([v, l]) => `<option value="${v}" ${String(p[k]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`
    : `<input data-pf="${k}" ${type === 'num' ? 'inputmode="decimal"' : ''} value="${esc(p[k])}">`)).join('');
  const sizes = (k, v) => `<select data-tp="${k}.size" aria-label="Size"><option value="S" ${v === 'S' ? 'selected' : ''}>Small</option><option value="M" ${v === 'M' ? 'selected' : ''}>Medium</option><option value="L" ${v === 'L' ? 'selected' : ''}>Large</option></select>`;
  $('lbTplForm').innerHTML = `<label>Design name</label><input data-tp="name" value="${esc(t.name)}"><label>Printer it is made for</label><select data-tp="profile">${lbCfg.profiles.map((q, i) => `<option value="${i}" ${t.profile === i ? 'selected' : ''}>${esc(q.name)}</option>`).join('')}</select>` +
    TPL_ELEMENTS.map(([k, label]) => `<div class="row" style="min-height:44px;margin-top:6px"><label style="margin:0;display:flex;gap:8px;align-items:center"><input type="checkbox" style="width:22px;height:22px" data-tp="${k}.on" ${t[k].on ? 'checked' : ''}> ${label}</label>
      ${k === 'barcode' ? '' : k === 'border' ? '' : k === 'logo' ? `<span class="muted">${t.logo.mm} mm</span>` : sizes(k, t[k].size)}</div>`).join('') +
    `<div class="grid2"><div><label>Logo height (mm)</label><input data-tp="logo.mm" inputmode="decimal" value="${t.logo.mm}"></div><div><label>Logo style</label><select data-tp="logo.mode"><option value="threshold" ${t.logo.mode === 'threshold' ? 'selected' : ''}>Black and white</option><option value="dither" ${t.logo.mode === 'dither' ? 'selected' : ''}>Dotted (for photos)</option></select></div>
      <div><label>Barcode height (mm)</label><input data-tp="barcode.height_mm" inputmode="decimal" value="${t.barcode.height_mm}"></div><div><label>Dots in each bar (2 or more)</label><input data-tp="barcode.module" inputmode="numeric" value="${t.barcode.module}"></div>
      <div><label>Behind the price</label><select data-tp="price.box">${[['none', 'Nothing'], ['frame', 'A frame'], ['shade', 'A dotted shade'], ['inverted', 'Solid black (white price)']].map(([v, l]) => `<option value="${v}" ${t.price.box === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="row" style="align-items:flex-end"><label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" style="width:22px;height:22px" data-tp="price.rupee" ${t.price.rupee ? 'checked' : ''}> Show ₹</label></div></div>
    <label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" style="width:22px;height:22px" data-tp="barcode.text" ${t.barcode.text ? 'checked' : ''}> Show the number under the barcode</label>`;
  drawLbPreview();
}
const SAMPLE = () => ({ shop: settings.shop_name || 'Your shop', name: 'Cotton kurti with a long name', size: 'M', colour: 'Blue', sku: 'KUR-0012-M-BLU', price: 1299, barcode: '10000001', logo: lbLogo ? { w: lbLogo.naturalWidth, h: lbLogo.naturalHeight } : null });
const dataOfRow = (r) => ({ shop: settings.shop_name || '', name: r.name, size: r.size, colour: r.colour, sku: r.sku, price: r.price_paise / 100, barcode: r.barcode, logo: lbLogo ? { w: lbLogo.naturalWidth, h: lbLogo.naturalHeight } : null });
function drawLbPreview() {
  const p = lbCfg.profiles[lbSel.p], t = lbCfg.templates[lbSel.t], lab = LB.layoutLabel(p, t, SAMPLE(), LBR.measure);
  const { canvas, black } = LBR.draw(lab, SAMPLE(), { logoImage: lbLogo, rotation: p.rotation, offsetX: LB.dots(p.offset_x_mm, p.dpi), offsetY: LB.dots(p.offset_y_mm, p.dpi) });
  canvas.style.cssText = `width:${Math.min(canvas.width * 1.6, 560)}px;max-width:100%;image-rendering:pixelated;border:1px dashed #bbb`;
  $('lbPreview').replaceChildren(canvas);
  const warn = LB.checkSetup(p, t, lab); if (black > 0.35) warn.push(`${Math.round(black * 100)}% of the label is black. A big black area wears out the ribbon and can smear.`);
  $('lbWarn').innerHTML = warn.map((w) => `<div class="msg">⚠ ${esc(w)}</div>`).join('');
  $('lbPreviewInfo').textContent = `${canvas.width} × ${canvas.height} dots (${p.width_mm} × ${p.height_mm} mm at ${p.dpi} DPI)${p.across > 1 ? `, ${p.across} across` : ''}`;
}
$('lbProfile').onchange = () => { lbSel.p = Number($('lbProfile').value); drawLabelForms(); };
$('lbTpl').onchange = () => { lbSel.t = Number($('lbTpl').value); lbSel.p = lbCfg.templates[lbSel.t].profile; drawLabelForms(); };
$('lbProfileForm').oninput = $('lbProfileForm').onchange = (e) => { const k = e.target.dataset.pf; if (!k) return; lbCfg.profiles[lbSel.p] = LB.cleanProfile({ ...lbCfg.profiles[lbSel.p], [k]: e.target.value }); lbCfg.profiles[lbSel.p][k] = ['name', 'note'].includes(k) ? e.target.value : lbCfg.profiles[lbSel.p][k]; drawLbPreview(); };
$('lbTplForm').oninput = $('lbTplForm').onchange = (e) => {
  const path = e.target.dataset.tp; if (!path) return;
  const t = JSON.parse(JSON.stringify(lbCfg.templates[lbSel.t])), val = e.target.type === 'checkbox' ? e.target.checked : e.target.value, [a, b] = path.split('.');
  if (b) t[a][b] = val; else t[a] = a === 'profile' ? Number(val) : val;
  lbCfg.templates[lbSel.t] = { ...LB.cleanTemplate(t), profile: t.profile }; if (a === 'name') lbCfg.templates[lbSel.t].name = val;
  if (a === 'profile') { lbSel.p = Number(val); }
  drawLbPreview();
};
$('lbProfileNew').onclick = () => { lbCfg.profiles.push(LB.cleanProfile({ ...lbCfg.profiles[lbSel.p], name: 'New profile' })); lbSel.p = lbCfg.profiles.length - 1; drawLabelForms(); };
$('lbProfileDel').onclick = () => { if (lbCfg.profiles.length < 2) return lbMsg('Keep at least one printer profile.'); lbCfg.profiles.splice(lbSel.p, 1); lbCfg.templates.forEach((t) => { t.profile = Math.min(t.profile, lbCfg.profiles.length - 1); }); lbSel.p = 0; drawLabelForms(); };
$('lbTplNew').onclick = () => { lbCfg.templates.push({ ...JSON.parse(JSON.stringify(lbCfg.templates[lbSel.t])), name: 'New design' }); lbSel.t = lbCfg.templates.length - 1; drawLabelForms(); };
$('lbTplReset').onclick = async () => { if (!confirm('Go back to the ready-made printer profiles and designs? Your changes are lost.')) return; lbCfg = LB.cleanConfig({ profiles: LB.READY.map((r) => r.profile), templates: LB.READY.map((r, i) => ({ ...r.template, profile: i })), part_size: lbCfg.part_size, receipt: lbCfg.receipt }); lbSel = { p: 0, t: 0 }; drawLabelForms(); };
$('lbSave').onclick = async () => {
  lbCfg.part_size = Number($('lbPart').value) || 250; readReceiptForm();
  try { lbCfg = await api('api/print/config', { method: 'PUT', body: lbCfg }); lbMsg('Saved.', true); drawLabelForms(); } catch (e) { lbMsg(esc(e.message)); }
};
$('openLabels').onclick = () => show('labels');
$('stkUpload').onclick = () => show('import');
$('lbSource').onchange = () => { const s = $('lbSource').value; $('lbBatchBox').hidden = s !== 'batch'; $('lbRangeBox').hidden = s !== 'range'; drawLbSummary(); };
$('lbQty').onchange = () => { $('lbFixedBox').hidden = $('lbQty').value !== 'fixed'; drawLbSummary(); };
const lbRunTemplate = () => { const t = lbCfg.templates[Number($('lbTemplate').value)]; return { t, p: lbCfg.profiles[t.profile] }; };
function drawLbSummary() {
  const src = $('lbSource').value, each = { one: 'One label for each size.', stock: 'One label for each piece in stock.', fixed: 'The same number for each size.' }[$('lbQty').value];
  const n = [...picked.values()].reduce((a, c) => a + c, 0);
  $('lbSummary').textContent = src === 'picked' ? (picked.size ? `${fmtN(n)} label${n === 1 ? '' : 's'} for the ${picked.size} size${picked.size === 1 ? '' : 's'} you chose.` : 'Nothing is ticked yet. Tick "Print label" on a size on the Stock screen.')
    : src === 'unprinted' ? `Everything that has no label yet. ${each}` : src === 'batch' ? `One Excel upload. ${each}` : `A range of barcodes. ${each}`;
}

// ---- getting the labels of one part ready, and printing them
const lbQuery = () => {
  const s = $('lbSource').value, q = new URLSearchParams();
  if ($('lbCat').value) q.set('category', $('lbCat').value);
  if (s === 'unprinted') q.set('unprinted', '1'); if (s === 'batch') q.set('batch', $('lbBatch').value);
  if (s === 'range') { if ($('lbFrom').value) q.set('barcode_from', $('lbFrom').value.trim()); if ($('lbTo').value) q.set('barcode_to', $('lbTo').value.trim()); }
  return q;
};
const copiesOf = (row) => { const r = $('lbQty').value; const n = r === 'one' ? 1 : r === 'stock' ? Math.max(row.qty, 1) : Math.max(1, Math.min(200, Number($('lbFixed').value) || 1)); return picked.has(row.id) && $('lbSource').value === 'picked' ? picked.get(row.id) : n; };
$('lbPrepare').onclick = () => {
  const s = $('lbSource').value;
  if (s === 'picked' && !picked.size) return lbMsg('Tick some sizes on the Stock screen first, or choose another source.');
  if (s === 'batch' && !$('lbBatch').value) return lbMsg('Choose an import.');
  lbMsg(''); const { t, p } = lbRunTemplate();
  lbRun = { s, query: lbQuery(), after: 0, ids: s === 'picked' ? [...picked.keys()].sort((a, b) => a - b) : null, idPos: 0, parts: [], ended: false, template: t, profile: p, partSize: Number($('lbPart').value) || lbCfg.part_size };
  $('lbParts').innerHTML = ''; nextPart().then(() => printPart(lbRun.parts[0])); // one tap: the first (usually the only) part goes straight to the printer
};
async function nextPart() {
  if (!lbRun || lbRun.ended) return;
  const part = { no: lbRun.parts.length + 1, rows: [], labels: 0, printed: false };
  $('lbPrepare').disabled = true;
  try {
    lbRun.buffer ??= []; lbRun.more ??= true;
    while (part.labels < lbRun.partSize && (lbRun.buffer.length || lbRun.more)) {
      if (!lbRun.buffer.length) {
        let r;
        if (lbRun.ids) { const slice = lbRun.ids.slice(lbRun.idPos, lbRun.idPos + 100); r = slice.length ? await api(`api/export/items?ids=${slice.join(',')}&limit=100`) : { rows: [], next: null }; lbRun.idPos += 100; if (lbRun.idPos >= lbRun.ids.length) r.next = null; }
        else { const q = new URLSearchParams(lbRun.query); q.set('after', lbRun.after); q.set('limit', '500'); r = await api('api/export/items?' + q); lbRun.after = r.next ?? lbRun.after; }
        lbRun.buffer = r.rows; lbRun.more = r.next !== null;
        if (!r.rows.length) break;
      }
      const row = lbRun.buffer.shift(), copies = copiesOf(row); part.rows.push({ row, copies }); part.labels += copies;   // a size's labels all go in the same part
    }
    lbRun.ended = !lbRun.buffer.length && !lbRun.more;
  } catch (e) { lbMsg(esc(e.message)); }
  $('lbPrepare').disabled = false;
  if (part.rows.length) lbRun.parts.push(part);
  drawParts();
}
function drawParts() {
  const done = lbRun.parts.filter((p) => p.printed).reduce((a, p) => a + p.labels, 0);
  $('lbParts').innerHTML = `<h2 style="font-size:19px;margin-top:18px">Parts</h2><p class="muted" style="margin-top:0">${fmtN(done)} labels marked as printed in this run.</p>` + (lbRun.parts.length ? lbRun.parts.map((p) => `<div class="card"><div class="row"><div><strong>Part ${p.no}</strong><div class="muted">${fmtN(p.labels)} labels · ${p.rows.length} sizes · ${p.printed ? '<span class="good">printed ✓</span>' : 'not printed yet'}</div></div>
    <span class="chipset">${p.sent && !p.printed ? `<button class="primary" data-lbok="${p.no}" style="margin:0">Printed OK</button>` : ''}<button class="ghost" data-lbprint="${p.no}">${p.printed ? 'Reprint' : 'Print'}</button><button class="ghost" data-lbprn="${p.no}">File</button></span></div></div>`).join('') : '<p class="muted">Nothing matches.</p>')
    + (lbRun.ended ? (lbRun.parts.length ? '<p class="muted">That is everything.</p>' : '') : '<button class="primary" id="lbNextPart">Get the next part ready</button>');
  $('lbNextPart') && ($('lbNextPart').onclick = nextPart);
}
async function markPrinted(part) {
  try { await api('api/labels/printed', { method: 'POST', body: { ids: part.rows.map((r) => r.row.id) } }); part.printed = true; } catch (e) { lbMsg(esc(e.message)); }
  drawParts();
}
$('lbParts').onclick = (e) => { const d = e.target.dataset; if (d.lbok) markPrinted(lbRun.parts[d.lbok - 1]); if (d.lbprint) printPart(lbRun.parts[d.lbprint - 1]); if (d.lbprn) downloadTspl(lbRun.parts[d.lbprn - 1]); };

function labelCanvases(part, profile, template) {
  const out = [], cache = new Map();
  for (const { row, copies } of part.rows) {
    const data = dataOfRow(row); let lab = cache.get(row.id);
    if (!lab) { const L1 = LB.layoutLabel(profile, template, data, LBR.measure); lab = LBR.draw(L1, data, { logoImage: lbLogo, rotation: profile.rotation, offsetX: LB.dots(profile.offset_x_mm, profile.dpi), offsetY: LB.dots(profile.offset_y_mm, profile.dpi) }); lab.url = lab.canvas.toDataURL('image/png'); cache.set(row.id, lab); }
    for (let i = 0; i < copies; i++) out.push({ url: lab.url, w: lab.canvas.width, h: lab.canvas.height });
  }
  return out;
}
// Put the labels in a hidden sheet, make the page the size of one label row, and open the print box (printsheet.js).
async function printSheet(images, profile) {
  await TilloPrint.printImages(images, { dpi: profile.dpi, pageWidthMm: profile.width_mm * profile.across + profile.hgap_mm * (profile.across - 1), pageHeightMm: profile.height_mm, across: profile.across, gapMm: profile.hgap_mm });
}
async function printPart(part) {
  if (!part) return;
  const { p, t } = { p: lbRun.profile, t: lbRun.template };
  lbMsg(`Preparing ${fmtN(part.labels)} labels…`, true);
  const images = labelCanvases(part, p, t);
  await printSheet(images, p);
  lbMsg('');
  part.sent = true; // nothing is marked until the owner says they came out (the print box may have been closed)
  drawParts();
}
function downloadTspl(part) {
  const { p, t } = { p: lbRun.profile, t: lbRun.template }, canv = new Map();
  const bitmap = (it, lab, data) => { let c = canv.get(data.barcode); if (!c) { c = LBR.draw(lab, data, { logoImage: lbLogo }).canvas; canv.set(data.barcode, c); } return LBR.bitmapOf(c, it.x - (it.x - Math.max(0, it.x)), it.y, it.w, it.h); };
  const bytes = LB.tspl(p, t, part.rows.map(({ row, copies }) => ({ data: dataOfRow(row), copies })), LBR.measure, bitmap);
  downloadBytes(bytes, `tillo-labels-part-${part.no}.prn`, 'application/octet-stream');
  lbMsg('Saved. Send this file to the printer exactly as it is (see the setup steps). It has not been tried on your printer yet: print one part first.', true);
}
// ---- test labels
$('lbTest').onclick = async () => { const { p, t } = { p: lbCfg.profiles[lbSel.p], t: lbCfg.templates[lbSel.t] }; const lab = LB.layoutLabel(p, t, SAMPLE(), LBR.measure); const r = LBR.draw(lab, SAMPLE(), { logoImage: lbLogo, rotation: p.rotation, offsetX: LB.dots(p.offset_x_mm, p.dpi), offsetY: LB.dots(p.offset_y_mm, p.dpi) }); await printSheet([{ url: r.canvas.toDataURL(), w: r.canvas.width, h: r.canvas.height }], p); };
function alignmentCanvas(p) {
  const W = LB.dots(p.width_mm, p.dpi), H = LB.dots(p.height_mm, p.dpi), mm = p.dpi / 25.4, c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.fillStyle = '#000';
  x.fillRect(0, 0, W, 2); x.fillRect(0, H - 2, W, 2); x.fillRect(0, 0, 2, H); x.fillRect(W - 2, 0, 2, H);                       // the exact edges of the label
  for (let i = 1; i < p.width_mm; i++) x.fillRect(Math.round(i * mm), 2, 1, i % 10 === 0 ? 14 : i % 5 === 0 ? 10 : 5);            // a ruler along the top
  for (let i = 1; i < p.height_mm; i++) x.fillRect(2, Math.round(i * mm), i % 10 === 0 ? 14 : i % 5 === 0 ? 10 : 5, 1);          // and down the side
  x.fillRect(Math.round(W / 2) - 12, Math.round(H / 2), 24, 1); x.fillRect(Math.round(W / 2), Math.round(H / 2) - 12, 1, 24);   // crosshair
  x.font = '700 14px sans-serif'; x.textBaseline = 'top'; x.fillText(`${p.width_mm}×${p.height_mm} mm  ${p.dpi} DPI`, 22, 20); x.font = '16px "Noto Sans Telugu", "Nirmala UI", sans-serif'; x.fillText('తెలుగు పరీక్ష', 22, 40);
  const bc = TilloBarcode.layout('10000001', 2); for (const b of bc.bars) x.fillRect(b.x + Math.max(0, Math.round((W - bc.dots) / 2)), H - 62, b.w, 36);
  LBR.blackWhite(x, W, H); return c;
}
$('lbGrid').onclick = async () => { const p = lbCfg.profiles[lbSel.p], c = alignmentCanvas(p); await printSheet([{ url: c.toDataURL(), w: c.width, h: c.height }], p); };
$('lbPrn').onclick = () => { const p = lbCfg.profiles[lbSel.p], t = lbCfg.templates[lbSel.t], part = { no: 0, rows: [{ row: { id: 0, name: 'Test label', size: 'M', colour: 'Blue', sku: 'TEST-0001', price_paise: 99900, barcode: '10000001', qty: 1 }, copies: 1 }] }; lbRun = { ...(lbRun ?? {}), profile: p, template: t }; downloadTspl(part); };

// ---- the receipt printer settings (in the print center)
function drawReceiptForm() { const r = lbCfg.receipt; $('rcWidth').value = String(r.width_mm); $('rcFooter').value = r.footer; for (const [id, k] of [['rcLogo', 'logo'], ['rcQr', 'qr'], ['rcCut', 'cut'], ['rcDrawer', 'drawer']]) $(id).checked = !!r[k]; }
function readReceiptForm() { lbCfg.receipt = { ...lbCfg.receipt, width_mm: Number($('rcWidth').value), footer: $('rcFooter').value, logo: $('rcLogo').checked, qr: $('rcQr').checked, cut: $('rcCut').checked, drawer: $('rcDrawer').checked }; }
$('rcTest').onclick = async () => { readReceiptForm(); try { await TilloReceiptPrint.printTest(lbCfg.receipt); } catch (e) { lbMsg(esc(e.message)); } };
$('rcFile').onclick = () => {
  readReceiptForm(); const cfg = lbCfg.receipt, qr = (() => { const q = qrcode(0, 'M'); q.addData('https://fawlabs.in/tillo'); q.make(); return { n: q.getModuleCount(), dark: (r, c) => q.isDark(r, c) }; })();
  const canvas = TilloReceipt.render(TilloReceipt.layoutTest(cfg, TilloLabelRender.measure, { qr }), { qr });
  downloadBytes(TilloReceipt.escpos(canvas, cfg), 'tillo-receipt-test.bin', 'application/octet-stream');
  lbMsg('Saved. Send this file to the receipt printer as raw data. It has not been tried on your printer yet.', true);
};


// ================= SCANNER (a barcode gun that types like a keyboard) =================
// Works on Bill, Stock, Returns and Buy without tapping a box first. A scan is told from typing by speed (scanner.js); the camera has its own path.
let flashTimer;
function flash(text, kind = 'ok') {
  const f = $('flash'); f.textContent = text; f.className = `flash on ${kind === 'ok' ? '' : 'warn'}`;
  clearTimeout(flashTimer); flashTimer = setTimeout(() => { f.className = 'flash'; }, 2200);
  if (kind === 'ok') { navigator.vibrate?.(60); beep(); } else navigator.vibrate?.([40, 60, 40]);
}
async function onScanned(code) {
  const screen = nav.current();
  try {
    if (screen === 'bill') { const r = addToCart(await fetchItem(code)); flash(r.kind === 'added' ? r.text + (r.warn ? ' · ' + r.warn : '') : r.text, r.kind === 'added' ? 'ok' : 'warn'); }
    else if (screen === 'scan') { onDetect(code); }
    else if (screen === 'stock') { $('q').value = code; flash('Looking for ' + code); loadStock(); }
    else if (screen === 'buy') {
      const item = await fetchItem(code);
      const line = buyLines.find((l) => l.item.id === item.id);
      if (line) { if (item.kind === 'variant') line.qty++; } else buyLines.push({ item, qty: 1, cost: item.last_cost_paise ? String(item.last_cost_paise / 100) : '', rate: String(item.gst_rate) });
      renderBuyLines(); flash(`Added to the supplier bill: ${TilloCart.label(item)}`);
    } else if (screen === 'returns') {
      if (rtBill && rtMode === 'exchange') { const item = await fetchItem(code); const line = rtNew.find((l) => l.item.id === item.id); if (line) { if (item.kind === 'variant') line.qty++; } else rtNew.push({ item, qty: 1 }); renderNewLines(); flash(`New item: ${TilloCart.label(item)}`); }
      else { $('rtQ').value = code; searchBills(); flash('Looking for ' + code); }
    }
  } catch (e) { flash(/barcode/i.test(e.message) ? `No item has this barcode: ${code}` : e.message, 'warn'); }
}
TilloScanner.listen((code) => { localStorage.setItem('tillo_scanner', '1'); drawScanMode(); onScanned(code); }, { isActive: () => ['bill', 'scan', 'stock', 'returns', 'buy'].includes(nav.current()) });
// ---- the scanner test page
let stEvents = [], stTimer;
document.addEventListener('keydown', (e) => {
  if (nav.current() !== 'scantest') return;
  e.preventDefault();
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
  stEvents.push({ key: e.key, t: performance.now() }); clearTimeout(stTimer);
  const raw = stEvents.map((x) => (x.key.length === 1 ? x.key : `[${x.key}]`)).join('');
  $('stResult').innerHTML = `<div class="muted">Receiving… <code>${esc(raw)}</code></div>`;
  stTimer = setTimeout(showScanTest, e.key === 'Enter' || e.key === 'Tab' ? 150 : 700);
}, true);
function showScanTest() {
  const a = TilloScanner.analyze(stEvents);
  $('stResult').innerHTML = `<div class="row"><strong>${a.recognized ? '✓ Tillo takes this as a scan' : '✗ Tillo takes this as typing'}</strong><span class="tag ${a.recognized ? '' : 'lime'}">${a.recognized ? 'scan' : 'not a scan'}</span></div>
    <div class="key" style="margin-top:8px">${esc(a.text) || '(nothing)'}</div>
    <div class="row muted" style="margin-top:8px"><span>Characters</span><strong>${a.count}</strong></div><div class="row muted"><span>Time between keys (average, slowest)</span><strong>${a.avg_gap} ms, ${a.max_gap} ms</strong></div>
    <div class="row muted"><span>Ends with</span><strong>${a.suffix === 'none' ? 'nothing' : a.suffix}</strong></div>
    <div class="msg ${a.recognized ? 'ok' : ''}" style="margin-top:8px">${esc(a.advice)}</div>`;
  stEvents = [];
}
$('stClear').onclick = () => { stEvents = []; clearTimeout(stTimer); $('stResult').innerHTML = '<div class="muted">Waiting for a scan…</div>'; };
$('openScanTest').onclick = () => show('scantest');


// ---- the day sales workbook (Reports)
$('rpBody').addEventListener('click', async (e) => {
  const b = e.target.closest('#rpDaySales'); if (!b) return;
  b.disabled = true; msg($('rpMsg'), '');
  try {
    const { from, to } = b.dataset;
    const { sheets } = await api(`api/reports/day-sales?from=${from}&to=${to}`);
    downloadBytes(TilloXlsx.write(sheets), `tillo-sales-${from === to ? from : `${from}-to-${to}`}.xlsx`, XLSX_TYPE);
  } catch (err) { msg($('rpMsg'), esc(err.message)); }
  b.disabled = false;
});

// ---- export stock to Excel, and update prices and stock from the edited sheet
$('imExport').onclick = async () => {
  try {
    imSay('Collecting your stock…', true);
    const cats = (await api('api/categories')).filter((c) => c.active).map((c) => c.name), rows = [TilloImport.HEADERS]; let after = 0;
    for (;;) {
      const r = await api(`api/export/items?after=${after}`);
      for (const i of r.rows) rows.push([i.style_code ?? '', i.name, i.category, i.kind === 'piece' ? 'One piece' : 'Many', i.size, i.colour, i.price_paise / 100, '', i.gst_rate, i.hsn, i.last_cost_paise ? i.last_cost_paise / 100 : '', i.qty, i.barcode, i.sku ?? '']);
      if (r.next === null) break; after = r.next; imSay(`Collecting your stock… ${fmtN(rows.length - 1)}`, true);
    }
    const sheets = TilloTemplate.build(cats); sheets[0].rows = rows; sheets[0].lists.forEach((l) => { l.to = rows.length + 1; });
    downloadBytes(TilloXlsx.write(sheets), `tillo-stock-${new Date().toLocaleDateString('en-CA')}.xlsx`, XLSX_TYPE);
    imSay(`Saved ${fmtN(rows.length - 1)} rows. Change prices (Price with GST) or counts (Opening stock) and bring the file back with "Update prices and stock from Excel". Do not change the Barcode or SKU columns: they are how rows are matched.`, true);
  } catch (e) { imSay(esc(e.message)); }
};
$('imUpdateFile').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  imSay(''); $('imStart').hidden = true; $('imWork').hidden = false; $('imWork').innerHTML = '<div class="card"><strong id="imProg">Opening the file…</strong></div>';
  startWorker(); const worker = imWorker, buffer = await file.arrayBuffer();
  worker.onmessage = async (m) => {
    const d = m.data;
    if (d.type === 'error') { imSay(esc(d.message)); loadImport(); return; }
    if (d.type !== 'table') return;
    try { await previewUpdate(file, d.table); } catch (err) { imSay(esc(err.message)); loadImport(); }
  };
  worker.postMessage({ type: 'table', name: file.name, buffer }, [buffer]);
};
async function previewUpdate(file, table) {
  const { map } = TilloImport.mapHeader(table[0] ?? []);
  if (map.barcode === undefined && map.sku === undefined) throw new Error('This sheet has no Barcode or SKU column, so rows cannot be matched. Use the sheet from "Export stock to Excel".');
  if (map.price === undefined && map.qty === undefined) throw new Error('This sheet has neither "Price with GST" nor "Opening stock" to update.');
  const get = (row, k) => (map[k] === undefined ? '' : row[map[k]] ?? '');
  const rows = [], bad = [];
  for (let i = 1; i < table.length; i++) {
    const c = table[i] ?? []; if (!c.some((x) => TilloImport.norm(x) !== '')) continue;
    const p = TilloImport.parseMoney(get(c, 'price')), q = (() => { const t = TilloImport.norm(get(c, 'qty')).replace(/,/g, ''); return t === '' ? { n: null } : /^-?\d+(\.0+)?$/.test(t) ? { n: Math.trunc(Number(t)) } : { error: `"${t}" is not a whole number` }; })();
    if (p.error || q.error) { bad.push({ n: i + 1, status: 'error', why: p.error ? `Price: ${p.error}` : `Stock: ${q.error}` }); continue; }
    rows.push({ n: i + 1, barcode: TilloImport.norm(get(c, 'barcode')).replace(/\.0+$/, ''), sku: TilloImport.norm(get(c, 'sku')).toUpperCase(), price_paise: map.price === undefined ? null : p.paise, qty: map.qty === undefined ? null : q.n });
  }
  const results = [...bad];
  for (let i = 0; i < rows.length; i += 500) { $('imProg') && ($('imProg').textContent = `Comparing with your shop… ${fmtN(Math.min(i + 500, rows.length))} of ${fmtN(rows.length)}`); results.push(...await api('api/update/preview', { method: 'POST', body: { rows: rows.slice(i, i + 500) } })); }
  const changes = results.filter((r) => r.status === 'change'), unmatched = results.filter((r) => r.status === 'unmatched'), errors = results.filter((r) => r.status === 'error');
  const nPrice = changes.filter((r) => r.changes.some((c) => c.field === 'price')).length, nStock = changes.filter((r) => r.changes.some((c) => c.field === 'stock')).length;
  const line = (r) => `<div class="row" style="align-items:flex-start;padding:6px 0;border-bottom:1px solid var(--line)"><span class="muted" style="flex:none;min-width:76px">Row ${fmtN(r.n)}</span><span style="text-align:left;flex:1;min-width:0;overflow-wrap:anywhere"><strong>${esc(r.item || '')}</strong> ${r.changes ? r.changes.map((c) => c.field === 'price' ? `Price ${rp(c.from)} to ${rp(c.to)}` : `Stock ${c.from} to ${c.to}`).join(' · ') : `<span class="low">${esc(r.why)}</span>`}</span></div>`;
  $('imWork').innerHTML = `<div class="card hero"><div class="muted">${esc(file.name)}</div><div class="big">${fmtN(changes.length)} items will change</div><div class="muted">${fmtN(nPrice)} prices · ${fmtN(nStock)} stock counts · ${fmtN(results.filter((r) => r.status === 'same').length)} unchanged</div></div>
    ${changes.length ? `<div class="card">${changes.slice(0, 40).map(line).join('')}${changes.length > 40 ? `<div class="muted" style="padding-top:6px">…and ${fmtN(changes.length - 40)} more</div>` : ''}</div>` : '<div class="msg ok">Nothing is different from what is in the shop.</div>'}
    ${unmatched.length + errors.length ? `<h2 style="font-size:19px;color:var(--bad)">${fmtN(unmatched.length + errors.length)} rows cannot be used</h2><div class="card">${[...unmatched, ...errors].slice(0, 30).map(line).join('')}</div>` : ''}
    ${changes.length ? '<button class="primary cta" id="upGo">Save these changes</button>' : ''}<button class="ghost" id="upCancel" style="width:100%;margin-top:10px">Cancel</button>`;
  $('upCancel').onclick = () => loadImport();
  $('upGo') && ($('upGo').onclick = async () => {
    $('upGo').disabled = true; let prices = 0, stock = 0; const todo = rows.filter((r) => changes.some((c) => c.n === r.n));
    try { for (let i = 0; i < todo.length; i += 200) { const r = await api('api/update/apply', { method: 'POST', body: { rows: todo.slice(i, i + 200) } }); prices += r.prices; stock += r.stock; $('upGo').textContent = `Saving… ${fmtN(Math.min(i + 200, todo.length))} of ${fmtN(todo.length)}`; }
      await loadImport(); imSay(`Done: ${fmtN(prices)} prices and ${fmtN(stock)} stock counts changed. Price changes are in the Activity log.`, true); }
    catch (err) { imSay(esc(err.message)); $('upGo').disabled = false; }
  });
}
