// The rules for a stock spreadsheet: what each column may hold, and what is wrong with a row, in plain words.
// One copy, used three ways: the browser checks the whole file before anything is saved (the preview), the server checks every row
// again when it arrives (a hand-made request cannot skip the rules), and the template maker and tests read HEADERS from here.
(function (g) {
  // The columns, in this order. A test fails if the template and these ever differ.
  const HEADERS = ['Style code', 'Product name', 'Category', 'Stock type', 'Size', 'Colour', 'Price with GST', 'Price before GST', 'GST %', 'HSN', 'Cost price (before GST)', 'Opening stock', 'Barcode', 'SKU'];
  const KEYS = ['style', 'name', 'category', 'type', 'size', 'colour', 'price', 'price_excl', 'gst', 'hsn', 'cost', 'qty', 'barcode', 'sku'];
  const LIMITS = { name: 120, size: 30, colour: 30, style: 24, sku: 40, price_warn_high: 100000000, qty_warn: 100000, usual_gst: [0, 0.25, 3, 5, 12, 18, 28] };
  const norm = (s) => String(s ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const key = (s) => norm(s).toLowerCase().replace(/[^a-z0-9%]/g, '');
  const ALIASES = { stylecode: 'style', productname: 'name', name: 'name', category: 'category', stocktype: 'type', size: 'size', colour: 'colour', color: 'colour', pricewithgst: 'price', price: 'price', mrp: 'price',
    pricebeforegst: 'price_excl', gst: 'gst', hsn: 'hsn', costpricebeforegst: 'cost', costprice: 'cost', cost: 'cost', openingstock: 'qty', stock: 'qty', quantity: 'qty', qty: 'qty', barcode: 'barcode', sku: 'sku' };

  // Which column is which. Returns { map: {key: columnIndex}, problems }.
  function mapHeader(cells) {
    const map = {}, problems = [];
    cells.forEach((c, i) => { const k = ALIASES[key(c)] ?? ALIASES[key(c).replace(/%$/, '')]; if (k && map[k] === undefined) map[k] = i; else if (norm(c) && !k) problems.push({ row: 1, col: norm(c), level: 'warn', why: `The column "${norm(c)}" is not one Tillo knows, so it is ignored.` }); });
    if (map.name === undefined) problems.push({ row: 1, col: 'Product name', level: 'error', why: 'The sheet has no "Product name" column. Use the Tillo template.' });
    if (map.price === undefined && map.price_excl === undefined) problems.push({ row: 1, col: 'Price with GST', level: 'error', why: 'The sheet has no price column ("Price with GST" or "Price before GST"). Use the Tillo template.' });
    return { map, problems };
  }

  // "₹1,299", "Rs. 1299.00", "1,29,900", " 999 " -> paise. Empty -> null. Anything else -> { error }.
  function parseMoney(text) {
    const t = norm(text).replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/,/g, '').replace(/\s/g, '');
    if (t === '') return { paise: null };
    if (!/^-?\d+(\.\d+)?$/.test(t)) return { error: `"${norm(text)}" is not a number` };
    const paise = Math.round(Number(t) * 100);
    return Number.isFinite(paise) ? { paise } : { error: `"${norm(text)}" is not a number` };
  }
  function parseCount(text) {
    const t = norm(text).replace(/,/g, '');
    if (t === '') return { n: null };
    if (!/^-?\d+(\.0+)?$/.test(t)) return { error: `"${norm(text)}" is not a whole number` };
    return { n: Math.trunc(Number(t)) };
  }
  const parseKind = (text) => {
    const t = key(text);
    if (t === '' || ['many', 'variant', 'multiple', 'multi', 'stock'].includes(t)) return 'variant';
    if (['onepiece', 'piece', 'one', 'unique', 'single', '1piece', '1'].includes(t)) return 'piece';
    return null;
  };

  // The closest name in the shop's list, for "Kurtis is not in your list: Kurti?"
  function suggestCategory(name, names) {
    const k = key(name); if (!k) return null;
    for (const n of names) { const c = key(n); if (c === k || c + 's' === k || c === k + 's' || c.startsWith(k) || k.startsWith(c)) return n; }
    let best = null, bestD = 3;
    for (const n of names) { const d = lev(k, key(n)); if (d < bestD) { bestD = d; best = n; } }
    return best;
  }
  function lev(a, b) {
    const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 9;
    let prev = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[n];
  }

  // One row of cells -> a clean row, and what is wrong with it. `ctx.categories`: the shop's category names (a Map of lower-case name -> real name).
  function normalizeRow(cells, map, n, ctx = {}) {
    const get = (k) => (map[k] === undefined ? '' : cells[map[k]] ?? '');
    const row = { n }, problems = [];
    const bad = (col, why, level = 'error') => problems.push({ row: n, col, why, level });
    row.style = norm(get('style')).toUpperCase().replace(/\s+/g, ''); row.name = norm(get('name')); row.category = norm(get('category'));
    row.size = norm(get('size')); row.colour = norm(get('colour')); row.hsn = norm(get('hsn')).replace(/\.0+$/, '');
    row.barcode = norm(get('barcode')).replace(/^'/, ''); row.sku = norm(get('sku')).toUpperCase().replace(/\s+/g, '');
    if (/^example\b[: ]/i.test(row.name)) { row.example = true; bad('Product name', 'This is an example row from the template, so it is skipped.', 'warn'); return { row, problems }; }
    if (!row.name) bad('Product name', 'Product name is missing');
    else if (row.name.length > LIMITS.name) bad('Product name', `Product name is too long (${row.name.length} letters, at most ${LIMITS.name})`);
    const kind = parseKind(get('type')); row.kind = kind ?? 'variant';
    if (!kind) bad('Stock type', `Stock type "${norm(get('type'))}" is not Many or One piece`);
    if (row.style && !/^[A-Z0-9][A-Z0-9._-]{0,23}$/.test(row.style)) bad('Style code', 'Style code can use letters, numbers and dashes, up to 24 characters');
    for (const [col, v, max] of [['Size', row.size, LIMITS.size], ['Colour', row.colour, LIMITS.colour]]) {
      if (/[,;]/.test(v)) bad(col, `${col} "${v}" has a comma. Put each ${col.toLowerCase()} on its own row (${v.split(/[,;]/).map(norm).filter(Boolean).join(', then ')}).`);
      else if (v.length > max) bad(col, `${col} is too long (${max} letters at most)`);
    }
    if (row.category && ctx.categories) {
      const real = ctx.categories.get(key(row.category));
      if (real) row.category = real;
      else { const s = suggestCategory(row.category, [...ctx.categories.values()]); bad('Category', `Category "${row.category}" is not in your list${s ? `: did you mean ${s}?` : ''}`); row.unknown_category = row.category; }
    }
    const p1 = parseMoney(get('price')), p2 = parseMoney(get('price_excl'));
    if (p1.error) bad('Price with GST', `Price: ${p1.error}`); if (p2.error) bad('Price before GST', `Price: ${p2.error}`);
    row.price_paise = p1.paise ?? null; row.price_excl_paise = p2.paise ?? null;
    if (!p1.error && !p2.error) {
      if (row.price_paise === null && row.price_excl_paise === null) bad('Price with GST', 'Price is missing');
      else if (row.price_paise !== null && row.price_excl_paise !== null) bad('Price before GST', 'Fill in only one of the two price columns (with GST, or before GST), not both');
      for (const [col, v] of [['Price with GST', row.price_paise], ['Price before GST', row.price_excl_paise]]) {
        if (v === null) continue;
        if (v < 0) bad(col, 'Price cannot be negative');
        else if (v === 0) bad(col, 'Price is 0: it will be sold for nothing. Check it.', 'warn');
        else if (v > LIMITS.price_warn_high) bad(col, `Price ₹${(v / 100).toLocaleString('en-IN')} is very high. Check it.`, 'warn');
      }
    }
    const g = norm(get('gst')).replace(/%$/, '');
    if (g === '') row.gst = null;
    else if (!/^\d+(\.\d+)?$/.test(g) || Number(g) > 100) { row.gst = null; bad('GST %', `GST % "${norm(get('gst'))}" must be a number from 0 to 100`); }
    else { row.gst = Number(g); if (!LIMITS.usual_gst.includes(row.gst)) bad('GST %', `GST ${row.gst}% is an unusual rate. Check it.`, 'warn'); }
    if (row.hsn && !/^\d{4,8}$/.test(row.hsn)) bad('HSN', 'HSN code is 4 to 8 digits');
    const c = parseMoney(get('cost'));
    if (c.error) bad('Cost price (before GST)', `Cost: ${c.error}`);
    else if (c.paise !== null && c.paise < 0) bad('Cost price (before GST)', 'Cost cannot be negative');
    row.cost_paise = c.error ? null : c.paise;
    const q = parseCount(get('qty'));
    if (q.error) bad('Opening stock', `Opening stock: ${q.error}`);
    else if (q.n !== null && q.n < 0) bad('Opening stock', 'Opening stock cannot be negative');
    else if (q.n !== null && q.n > LIMITS.qty_warn) bad('Opening stock', `Opening stock ${q.n} is very high. Check it.`, 'warn');
    row.qty = row.kind === 'piece' ? 1 : (q.error ? 0 : q.n ?? 0);
    if (row.barcode) {
      if (/^\d(\.\d+)?e\+?\d+$/i.test(row.barcode)) bad('Barcode', `Barcode ${row.barcode} looks like Excel turned it into a short form. Format the Barcode column as Text and type it again.`);
      else if (/^\d+\.0+$/.test(row.barcode)) row.barcode = row.barcode.replace(/\.0+$/, '');
      if (!/^[A-Za-z0-9]{4,20}$/.test(row.barcode) && !problems.some((p) => p.col === 'Barcode')) bad('Barcode', 'Barcode must be 4 to 20 letters or digits, with no spaces or dashes');
    }
    if (row.sku && !/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(row.sku)) bad('SKU', 'SKU can use letters, numbers and dashes, up to 40 characters');
    return { row, problems };
  }

  // The whole sheet. `table` is the list of rows from the file (first row = headings). Returns what the preview shows.
  function checkAll(table, ctx = {}) {
    const { map, problems } = mapHeader(table[0] ?? []);
    const out = { rows: [], valid: [], problems: [...problems], skipped_examples: 0, unknown_categories: {}, stats: { products: 0, variants: 0, pieces: 0, value_paise: 0 } };
    if (problems.some((p) => p.level === 'error')) return out;
    const barcodes = new Map(), skus = new Map(), variants = new Map(), groups = new Map();
    for (let i = 1; i < table.length; i++) {
      const cells = table[i] ?? [];
      if (!cells.some((c) => norm(c) !== '')) continue;                 // a blank line
      const { row, problems: ps } = normalizeRow(cells, map, i + 1, ctx);
      out.problems.push(...ps);
      if (row.example) { out.skipped_examples++; continue; }
      const gk = row.style ? 's:' + row.style : 'n:' + key(row.name) + '|' + key(row.category);
      row.group = gk;
      const bad = (col, why, level = 'error') => out.problems.push({ row: row.n, col, why, level });
      if (row.barcode) { const prev = barcodes.get(row.barcode); if (prev) bad('Barcode', `Barcode ${row.barcode} is used twice in this file (also row ${prev})`); else barcodes.set(row.barcode, row.n); }
      if (row.sku) { const prev = skus.get(row.sku); if (prev) bad('SKU', `SKU ${row.sku} is used twice in this file (also row ${prev})`); else skus.set(row.sku, row.n); }
      const vk = gk + '|' + key(row.size) + '|' + key(row.colour);
      if (row.size || row.colour) { const prev = variants.get(vk); if (prev) bad('Size', `${[row.size, row.colour].filter(Boolean).join(' ')} is listed twice for this product (also row ${prev})`); else variants.set(vk, row.n); }
      const g = groups.get(gk);
      if (!g) groups.set(gk, { name: row.name, category: row.category, n: row.n });
      else {
        if (row.style && key(row.name) !== key(g.name)) bad('Product name', `Style code ${row.style} is used for "${g.name}" in row ${g.n}; this row says "${row.name}". It is imported as "${g.name}".`, 'warn');
        if (row.style && row.category && key(row.category) !== key(g.category)) bad('Category', `Style code ${row.style} is in category ${g.category} in row ${g.n}; this row says ${row.category}. It is imported in ${g.category}.`, 'warn');
      }
      if (row.unknown_category) out.unknown_categories[row.unknown_category] = (out.unknown_categories[row.unknown_category] ?? 0) + 1;
      out.rows.push(row);
    }
    // problems are indexed per row once, so a 50,000-row file does not search the list 50,000 times
    const badRows = new Set(out.problems.filter((p) => p.level === 'error').map((p) => p.row));
    for (const r of out.rows) { r.invalid = badRows.has(r.n); if (!r.invalid) out.valid.push(r); }
    const seen = new Set();
    for (const r of out.valid) {
      out.stats.variants++; seen.add(r.group); out.stats.pieces += r.qty;
      const unit = r.price_paise ?? Math.round((r.price_excl_paise ?? 0) * (1 + (r.gst ?? 5) / 100));
      out.stats.value_paise += unit * r.qty;
    }
    out.stats.products = seen.size;
    return out;
  }

  // Rows in chunks of about `size`, a product's sizes never split between two chunks (so each chunk can be saved on its own).
  function chunkRows(rows, size = 250) {
    const order = [], by = new Map();
    for (const r of rows) { if (!by.has(r.group)) { by.set(r.group, []); order.push(r.group); } by.get(r.group).push(r); }
    const chunks = []; let cur = [];
    for (const k of order) { const g = by.get(k); if (cur.length && cur.length + g.length > size) { chunks.push(cur); cur = []; } cur.push(...g); }
    if (cur.length) chunks.push(cur);
    return chunks;
  }
  // The same checks for a row that arrives at the server (already clean): returns problems, no map needed.
  function recheck(row, ctx) {
    const cells = HEADERS.map((_, i) => ({ style: row.style, name: row.name, category: row.category, type: row.kind === 'piece' ? 'One piece' : 'Many', size: row.size, colour: row.colour,
      price: row.price_paise == null ? '' : String(row.price_paise / 100), price_excl: row.price_excl_paise == null ? '' : String(row.price_excl_paise / 100), gst: row.gst == null ? '' : String(row.gst), hsn: row.hsn,
      cost: row.cost_paise == null ? '' : String(row.cost_paise / 100), qty: String(row.qty ?? 0), barcode: row.barcode, sku: row.sku })[KEYS[i]]);
    const map = Object.fromEntries(KEYS.map((k, i) => [k, i]));
    return normalizeRow(cells, map, row.n, ctx);
  }
  // ---------- any sheet, not only the template ----------
  // Other names shops use for the same things. Only used to GUESS a match, which the owner sees and can change.
  const GUESSES = {
    name: ['item', 'itemname', 'product', 'particulars', 'description', 'productdescription', 'itemdescription', 'article'],
    price: ['mrp', 'rate', 'sellingprice', 'saleprice', 'salesprice', 'sp', 'amount', 'mrpinr', 'price₹', 'retailprice'],
    cost: ['purchaseprice', 'purchaserate', 'buyingprice', 'cp'],
    qty: ['pcs', 'pieces', 'nos', 'closingstock', 'balance', 'availableqty', 'instock', 'opqty'],
    barcode: ['code', 'ean', 'upc', 'itemcode'], style: ['styleno', 'designno', 'design', 'stylenumber'], category: ['group', 'type', 'itemgroup', 'department'],
    size: ['sz'], colour: ['shade'], hsn: ['hsnsac', 'hsnno'], gst: ['tax', 'gstrate', 'taxrate'], sku: ['skucode', 'skuno'],
  };
  const plain = (s) => key(s).replace(/%$/, '');
  function matchHeadings(cells) {
    const map = {}, used = new Set();
    const take = (k, i) => { if (map[k] === undefined && !used.has(i)) { map[k] = i; used.add(i); } };
    cells.forEach((c, i) => { const k = ALIASES[key(c)] ?? ALIASES[plain(c)]; if (k) take(k, i); });   // exact names first
    for (const [k, names] of Object.entries(GUESSES)) cells.forEach((c, i) => { if (names.includes(plain(c))) take(k, i); });
    return map;
  }
  // The headings are not always the first row (a title may sit above): the row, among the first ten, where most cells are known headings.
  function guessColumns(table) {
    let row = 0, map = matchHeadings(table[0] ?? []), best = Object.keys(map).length;
    for (let i = 1; i < Math.min(table.length, 10); i++) { const m = matchHeadings(table[i] ?? []), n = Object.keys(m).length; if (n > best && n >= 2) { row = i; map = m; best = n; } }
    return { header_row: row, map };
  }
  // The sheet rewritten in Tillo's own columns, using the owner's matching. Rows keep their numbers, so "Row 7" is row 7 of their file.
  function remap(table, headerRow, map) {
    const out = [HEADERS.slice()];
    for (let i = 0; i < headerRow; i++) out.push([]);
    for (let i = headerRow + 1; i < table.length; i++) { const c = table[i] ?? []; out.push(KEYS.map((k) => (map[k] === undefined ? '' : String(c[map[k]] ?? '')))); }
    return out;
  }

  g.TilloImport = { matchHeadings, guessColumns, remap, HEADERS, KEYS, LIMITS, mapHeader, normalizeRow, checkAll, chunkRows, recheck, parseMoney, suggestCategory, key, norm };
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis);
