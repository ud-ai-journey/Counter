import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.mjs';
import { createServer } from '../server.mjs';
import { previewTags } from '../preview.mjs';

const open = new Set();
after(async () => { for (const close of [...open]) await close(); });

// A real server, a signed-in owner, one product and a shop name of our choosing.
async function shop({ name = 'Test Boutique', env = {} } = {}) {
  const db = openDb(':memory:');
  const server = createServer(db, { env });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const prefix = env.BASE_PATH ?? '';
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + prefix + path, { method, redirect: 'manual', headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  const close = () => { open.delete(close); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); };
  open.add(close);
  assert.equal((await call('POST', '/api/auth/setup', { name: 'Owner', username: 'owner', password: 'correct horse', shop_name: name })).status, 201);
  const item = (await call('POST', '/api/products', { name: 'Silk saree', kind: 'variant', variants: [{ price: 2000, qty: 9, size: 'Free', colour: 'Red' }] })).data[0];
  const bill = async (extra = {}) => (await call('POST', '/api/bills', { client_key: crypto.randomUUID(), lines: [{ item_id: item.id, qty: 1 }], customer: { mobile: '9848012345', name: 'Lakshmi' }, payments: [{ method: 'cash', amount: 2000 }], ...extra })).data;
  return { call, bill, close, base, prefix, db, item };
}
const page = (s, path, headers = {}) => fetch(s.base + s.prefix + path, { redirect: 'manual', headers });
const tag = (html, prop) => (html.match(new RegExp(`<meta (?:property|name)="${prop}" content="([^"]*)"`)) ?? [])[1];
// a tiny but structurally real PNG, big enough to pass the logo checks
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 20, 8, 6, 0, 0, 0, 1, 2, 3, 4, ...new Array(60).fill(5), 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

test('an invoice link shows the shop\'s name, the invoice number and what it is for, and is kept out of search engines', async () => {
  const s = await shop();
  const b = await s.bill();
  const res = await page(s, `/invoice.html?t=${b.share_token}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const html = await res.text();
  assert.match(tag(html, 'og:title'), /^Invoice INV\/\d\d-\d\d\/00001 from Test Boutique$/);
  assert.equal(tag(html, 'og:description'), 'Total ₹2,000. Tap to see your GST invoice.');
  assert.equal(tag(html, 'og:site_name'), 'Test Boutique');
  assert.equal(tag(html, 'og:url'), `${s.base}/invoice?t=${b.share_token}`);
  assert.equal(tag(html, 'twitter:title'), tag(html, 'og:title'));
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.equal(tag(html, 'og:image'), undefined, 'with no logo uploaded, no picture is shown (the invoice is not an advert for anyone else)');
  assert.match(html, /<base href="\/">/, 'the page still learns where it lives');
  assert.match(html, /<title>Tax invoice<\/title>/);
  await s.close();
});

test('the same works for the clean address, for credit notes, and for part-paid and cancelled documents', async () => {
  const s = await shop();
  const owing = await s.bill({ payments: [{ method: 'cash', amount: 1500 }] });
  const html = await (await page(s, `/invoice?t=${owing.share_token}`)).text();
  assert.equal(tag(html, 'og:description'), 'Total ₹2,000. Balance due ₹500. Tap to see your GST invoice.');
  // a credit note
  const full = await s.bill({ customer: { mobile: '9000000001', name: 'Another customer' } });   // not the customer who still owes ₹500
  const made = await s.call('POST', '/api/returns', { client_key: crypto.randomUUID(), bill_id: full.id, reason: 'Size', lines: [{ bill_line_id: full.lines[0].id, qty: 1, condition: 'resalable' }], refunds: [{ method: 'cash', amount: 2000 }] });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const cn = made.data;
  for (const path of [`/creditnote.html?t=${cn.share_token}`, `/creditnote?t=${cn.share_token}`]) {
    const h = await (await page(s, path)).text();
    assert.match(tag(h, 'og:title'), /^Credit note CN\/\d\d-\d\d\/00001 from Test Boutique$/, path);
    assert.equal(tag(h, 'og:description'), '₹2,000 credited. Tap to see your credit note.');
    assert.equal(tag(h, 'og:url'), `${s.base}/creditnote?t=${cn.share_token}`);
  }
  // a cancelled invoice says so, and shows no amount
  const gone = await s.bill();
  assert.equal((await s.call('POST', `/api/bills/${gone.id}/cancel`, { reason: 'mistake' })).status, 200);
  const g = await (await page(s, `/invoice?t=${gone.share_token}`)).text();
  assert.match(tag(g, 'og:title'), /^Cancelled invoice /); assert.equal(tag(g, 'og:description'), 'This invoice was cancelled.');
  await s.close();
});

test('with a logo, the shop\'s own logo is the preview picture, at an address anyone can fetch', async () => {
  const s = await shop();
  const saved = await s.call('PUT', '/api/logo', { image: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}` });
  assert.equal(saved.status, 200);
  const b = await s.bill();
  const html = await (await page(s, `/invoice?t=${b.share_token}`)).text();
  assert.equal(tag(html, 'og:image'), `${s.base}/api/logo?v=${saved.data.logo_v}`);
  assert.equal(tag(html, 'twitter:image'), tag(html, 'og:image'));
  assert.equal(tag(html, 'og:image:alt'), 'Test Boutique');
  const img = await fetch(tag(html, 'og:image'));
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
  await s.close();
});

test('a shop name built to inject code is made harmless in every tag', async () => {
  const nasty = `Bad "Shop" <script>alert(1)</script> & 'Co' --><img src=x onerror=alert(2)>`;
  const s = await shop({ name: nasty });
  const b = await s.bill();
  const html = await (await page(s, `/invoice?t=${b.share_token}`)).text();
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(!head.includes('<script>alert(1)'), 'raw script in the head');
  assert.ok(!head.includes('<img src=x'), 'raw tag in the head');
  assert.match(tag(html, 'og:site_name'), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(tag(html, 'og:site_name'), /&quot;Shop&quot; /);
  // every preview tag is still well formed, on its own line
  const lines = head.split('\n').filter((l) => l.startsWith('<meta property="og:') || l.startsWith('<meta name="twitter:'));
  assert.ok(lines.length >= 8);
  for (const line of lines) assert.match(line, /^<meta (property|name)="[^"]+" content="[^"]*">$/, line);
  await s.close();
});

test('a wrong, missing or odd link gets no preview and tells nothing about any shop, but is still kept out of search engines', async () => {
  const s = await shop({ name: 'Secret Shop Name' });
  const b = await s.bill();
  const bodies = [];
  for (const q of ['', '?t=', '?t=not-a-real-token', `?t=${b.share_token.slice(0, -1)}x`, '?t=%00', '?t=' + 'a'.repeat(500), `?t=${b.share_token}%27%20OR%201=1`, '?x=1']) {
    const res = await page(s, `/invoice${q}`);
    assert.equal(res.status, 200, q);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow', q);
    const html = await res.text();
    assert.equal(tag(html, 'og:title'), undefined, `${q} must not show a preview`);
    assert.ok(!html.includes('Secret Shop Name'), `${q} leaked the shop name`);
    bodies.push(html);
  }
  assert.equal(new Set(bodies.map((h) => h.replace(/\s+/g, ' '))).size, 1, 'every wrong link looks exactly the same');
  // an invoice link does not open a credit-note preview
  const cnPage = await (await page(s, `/creditnote?t=${b.share_token}`)).text();
  assert.equal(tag(cnPage, 'og:title'), undefined);
  await s.close();
});

test('other pages are untouched: the guide and the landing page stay indexable and have their own tags', async () => {
  const s = await shop();
  for (const p of ['/guide', '/welcome', '/']) {
    const res = await page(s, p); const html = await res.text();
    assert.equal(res.headers.get('x-robots-tag'), null, p);
    assert.ok(!html.includes('noindex'), p);
    assert.match(tag(html, 'og:image'), /^https:\/\/fawlabs\.in\/tillo\/og\//, p);
  }
  await s.close();
});

test('behind fawlabs.in and under /tillo, the preview addresses are the public ones (and not the proxy\'s)', async () => {
  const s = await shop({ env: { BASE_PATH: '/tillo', PUBLIC_HOST: 'fawlabs.in', TRUST_PROXY: '1' } });
  const via = { origin: 'https://fawlabs.in', 'x-forwarded-host': 'fawlabs.in', 'x-forwarded-for': '203.0.113.9' };
  const saved = await s.call('PUT', '/api/logo', { image: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}` }, via);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const b = (await s.call('POST', '/api/bills', { client_key: crypto.randomUUID(), lines: [{ item_id: s.item.id, qty: 1 }], payments: [{ method: 'cash', amount: 2000 }] }, via)).data;
  const proxied = await (await page(s, `/invoice?t=${b.share_token}`, { 'x-forwarded-host': 'fawlabs.in', 'x-forwarded-for': '203.0.113.9' })).text();
  assert.equal(tag(proxied, 'og:url'), `https://fawlabs.in/tillo/invoice?t=${b.share_token}`);
  assert.equal(tag(proxied, 'og:image'), `https://fawlabs.in/tillo/api/logo?v=${saved.data.logo_v}`);
  // someone merely claiming another address, without the proxy's say-so, does not get it
  const direct = await (await page(s, `/invoice?t=${b.share_token}`, { 'x-forwarded-host': 'evil.example' })).text();
  assert.equal(tag(direct, 'og:url'), `${s.base}/tillo/invoice?t=${b.share_token}`);
  assert.ok(!direct.includes('evil.example'));
  await s.close();
});

test('the tag builder: long shop names are shortened, odd characters in a link code are encoded, and a document with no shop name gives nothing', () => {
  const long = 'A'.repeat(200);
  const t = previewTags('invoice', { status: 'active', invoice_no: 'INV/26-27/00001', total_paise: 150000, due_paise: 0, shop: { shop_name: long } }, { origin: 'https://x.test', token: 'a b&c"d' });
  assert.ok(tag(t, 'og:title').length <= 90 && tag(t, 'og:title').endsWith('…'));
  assert.equal(tag(t, 'og:url'), 'https://x.test/invoice?t=a%20b%26c%22d');
  assert.equal(tag(t, 'og:description'), 'Total ₹1,500. Tap to see your GST invoice.');
  assert.equal(previewTags('invoice', { shop: { shop_name: '  ' }, invoice_no: 'X' }, { origin: 'https://x.test', token: 't' }), '');
  assert.equal(previewTags('invoice', null, { origin: 'https://x.test', token: 't' }), '');
});
