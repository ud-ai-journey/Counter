// The 80 mm till receipt, laid out in whole dots (576 across for a 72 mm print area at 203 DPI), black only, drawn by the browser as a picture so
// Telugu names print. layout() works out where everything goes; render() draws it; escpos() wraps the picture in the commands a receipt
// printer understands (initialise, picture, cut, drawer). The ESC/POS bytes are checked against the command set but not yet run on the real printer.
(function (g) {
  const money = (p) => (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // a print head is a whole number of 8-dot groups wide: 72 mm is 576 dots at 203 DPI
  const headDots = (cfg) => Math.round((cfg.width_mm * cfg.dpi) / 25.4 / 8) * 8;
  const day = (s) => String(s ?? '').slice(0, 10).split('-').reverse().join('/');

  // ----- what a receipt says, from an invoice or a credit note as the server sends them
  function fromInvoice(b, link) {
    const lines = (b.lines ?? []).map((l) => ({ name: l.name, descr: l.descr ?? '', qty: l.qty, unit_paise: l.unit_paise, amount_paise: l.gross_paise, rate: l.gst_rate }));
    const by = new Map();
    for (const l of b.lines ?? []) { const r = by.get(l.gst_rate) ?? { rate: l.gst_rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 }; r.taxable += l.taxable_paise; r.cgst += l.cgst_paise; r.sgst += l.sgst_paise; r.igst += l.igst_paise; by.set(l.gst_rate, r); }
    return { title: 'TAX INVOICE', number: b.invoice_no, date: day(b.created_at), shop: b.shop ?? {}, customer: b.customer ? [b.customer.name, b.customer.mobile].filter(Boolean).join(' · ') : '', lines, gst: [...by.values()].sort((a, c) => a.rate - c.rate), interstate: !!b.interstate,
      gross_paise: b.gross_paise, discount_paise: b.discount_paise, total_paise: b.total_paise, payments: (b.payments ?? []).map((p) => ({ label: String(p.method).toUpperCase(), amount_paise: p.amount_paise })).concat((b.credits ?? []).map((c) => ({ label: `Credit note ${c.cn_no}`, amount_paise: c.amount_paise }))),
      due_paise: b.due_paise > 0 ? b.due_paise : 0, link, cancelled: b.status === 'cancelled' };
  }
  function fromCreditNote(c, link) {
    const lines = (c.lines ?? []).map((l) => ({ name: l.name, descr: l.descr ?? '', qty: l.qty, unit_paise: l.qty ? Math.round(l.amount_paise / l.qty) : l.amount_paise, amount_paise: l.amount_paise, rate: l.gst_rate }));
    const by = new Map();
    for (const l of c.lines ?? []) { const r = by.get(l.gst_rate) ?? { rate: l.gst_rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 }; r.taxable += l.taxable_paise; r.cgst += l.cgst_paise; r.sgst += l.sgst_paise; r.igst += l.igst_paise; by.set(l.gst_rate, r); }
    return { title: 'CREDIT NOTE', number: c.cn_no, date: day(c.created_at), shop: c.shop ?? {}, customer: c.customer_name ?? c.name ?? '', ref: c.invoice_no ? `Against invoice ${c.invoice_no}` : '', lines, gst: [...by.values()].sort((a, d) => a.rate - d.rate), interstate: (c.lines ?? []).some((l) => l.igst_paise > 0),
      total_paise: c.total_paise, payments: (c.refunds ?? []).map((r) => ({ label: `Refunded ${String(r.method).toUpperCase()}`, amount_paise: r.amount_paise })), due_paise: 0, link };
  }

  // ----- layout: [{ type: 'text'|'pair'|'rule'|'qr'|'logo'|'space', ... }] at exact dot positions
  // cfg: { width_mm, dpi, footer, logo, qr }.  measure(text, fontDots, bold) -> width.  logo: { w, h } | null.  qr: { n, dark(r, c) } | null
  function layout(doc, cfg, measure, { logo = null, qr = null } = {}) {
    const dpi = cfg.dpi, W = headDots(cfg), k = dpi / 203, f = (n) => Math.round(n * k), pad = f(4), items = [];
    let y = f(6);
    const add = (it, h) => { items.push({ ...it, y }); y += h; };
    const wrap = (text, font, bold, width) => {
      const out = []; let cur = '';
      for (const word of String(text).split(/\s+/)) {
        let w = word; while (measure(w, font, bold) > width && w.length > 1) { let n = w.length - 1; while (n > 1 && measure(w.slice(0, n), font, bold) > width) n--; if (cur) { out.push(cur); cur = ''; } out.push(w.slice(0, n)); w = w.slice(n); }
        const t = cur ? cur + ' ' + w : w; if (measure(t, font, bold) <= width || !cur) cur = t; else { out.push(cur); cur = w; }
      }
      if (cur) out.push(cur); return out;
    };
    const center = (text, font, bold = false) => { for (const l of wrap(text, font, bold, W)) add({ type: 'text', x: Math.round((W - measure(l, font, bold)) / 2), text: l, font, bold }, font + pad); };
    const left = (text, font, bold = false, indent = 0) => { for (const l of wrap(text, font, bold, W - indent)) add({ type: 'text', x: indent, text: l, font, bold }, font + pad); };
    const pair = (a, b, font, bold = false) => { // left text and right text on one line; the left wraps if it must
      const rw = measure(b, font, bold), ls = wrap(a, font, bold, W - rw - f(10));
      ls.forEach((l, i) => { add({ type: 'text', x: 0, text: l, font, bold }, 0); if (i === 0) items.push({ type: 'text', x: W - rw, y, text: b, font, bold }); y += font + pad; });
    };
    const rule = (dash = false) => add({ type: 'rule', x: 0, w: W, dash }, f(8));
    if (cfg.logo !== false && logo) { const lh = f(70), lw = Math.round((lh * logo.w) / logo.h); add({ type: 'logo', x: Math.round((W - lw) / 2), w: lw, h: lh }, lh + f(6)); }
    const s = doc.shop ?? {};
    center(s.shop_name || 'Shop', f(30), true);
    if (s.address) center(s.address, f(19));
    if (s.phone) center(`Phone ${s.phone}`, f(19));
    if (s.gstin) center(`GSTIN ${s.gstin}`, f(19));
    rule(); center(doc.title, f(24), true);
    pair(doc.number, doc.date, f(21), true);
    if (doc.ref) left(doc.ref, f(19));
    if (doc.customer) left(`Customer: ${doc.customer}`, f(19));
    if (doc.cancelled) center('CANCELLED', f(30), true);
    rule();
    for (const l of doc.lines) {
      left(l.name + (l.descr ? ` (${l.descr})` : ''), f(21), true);
      pair(`${l.qty} x ${money(l.unit_paise)}`, money(l.amount_paise), f(21));
    }
    rule();
    if (doc.discount_paise) { pair('Items', money(doc.gross_paise), f(21)); pair('Discount', '-' + money(doc.discount_paise), f(21)); }
    pair('TOTAL', '₹' + money(doc.total_paise), f(30), true);
    for (const p of doc.payments ?? []) pair(p.label, money(p.amount_paise), f(21));
    if (doc.due_paise > 0) pair('BALANCE DUE', '₹' + money(doc.due_paise), f(24), true);
    if (doc.gst?.length) {
      rule(true); left('GST included in the total', f(18), true);
      for (const r of doc.gst) {
        pair(`GST ${r.rate}% taxable`, money(r.taxable), f(18));
        pair(doc.interstate ? 'IGST' : 'CGST + SGST', doc.interstate ? money(r.igst) : `${money(r.cgst)} + ${money(r.sgst)}`, f(18));
      }
    }
    if (cfg.qr !== false && qr && doc.link) {
      rule(true); const target = Math.round((28 * dpi) / 25.4), m = Math.max(2, Math.floor(target / qr.n)), size = m * qr.n;
      add({ type: 'qr', x: Math.round((W - size) / 2), w: size, h: size, module: m, n: qr.n }, size + f(4)); center('Scan to see this bill', f(17));
    }
    if (cfg.footer) { rule(true); center(cfg.footer, f(20)); }
    y += Math.round((8 * dpi) / 25.4);                       // blank paper below, so the cutter does not slice the last line
    if (cfg.cut !== false) add({ type: 'cut', x: 0, w: W }, f(4));
    return { w: W, h: y + f(4), items, dpi };
  }

  // a page for checking the printer: a ruler across the whole width, a barcode, a QR, a Telugu line, a cut mark
  function layoutTest(cfg, measure, { qr = null } = {}) {
    const dpi = cfg.dpi, W = headDots(cfg), mm = dpi / 25.4, items = []; let y = 4;
    items.push({ type: 'text', x: 0, y, text: `Receipt test ${cfg.width_mm} mm = ${W} dots`, font: 22, bold: true }); y += 30;
    items.push({ type: 'ruler', x: 0, y, w: W, mm, h: 40 }); y += 52;
    items.push({ type: 'text', x: 0, y, text: 'తెలుగు పరీక్ష: ధర ₹1,299.00', font: 24, bold: false }); y += 34;
    const bc = g.TilloBarcode.layout('10000001', 2); items.push({ type: 'barcode', x: Math.max(0, Math.round((W - bc.dots) / 2)), y, w: bc.dots, h: 60, bars: bc.bars }); y += 70;
    if (qr) { const m = Math.max(2, Math.floor((28 * mm) / qr.n)); items.push({ type: 'qr', x: Math.round((W - m * qr.n) / 2), y, w: m * qr.n, h: m * qr.n, module: m, n: qr.n }); y += m * qr.n + 8; }
    y += Math.round(8 * mm); items.push({ type: 'cut', x: 0, y, w: W }); y += 8;
    return { w: W, h: y + 8, items, dpi };
  }

  // ----- drawing
  function render(lay, { logoImage = null, qr = null } = {}) {
    const c = document.createElement('canvas'); c.width = lay.w; c.height = lay.h; const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.fillRect(0, 0, lay.w, lay.h); x.fillStyle = '#000'; x.textBaseline = 'top';
    for (const it of lay.items) {
      if (it.type === 'text') { x.font = `${it.bold ? '700' : '400'} ${it.font}px "Noto Sans Telugu", "Nirmala UI", "Segoe UI", system-ui, sans-serif`; x.fillText(it.text, it.x, it.y - Math.round(it.font * 0.1)); }
      else if (it.type === 'rule') { if (it.dash) for (let d = 0; d < it.w; d += 8) x.fillRect(d, it.y + 3, 4, 1); else x.fillRect(0, it.y + 3, it.w, 2); }
      else if (it.type === 'qr' && qr) { for (let r = 0; r < it.n; r++) for (let cc = 0; cc < it.n; cc++) if (qr.dark(r, cc)) x.fillRect(it.x + cc * it.module, it.y + r * it.module, it.module, it.module); }
      else if (it.type === 'barcode') for (const b of it.bars) x.fillRect(it.x + b.x, it.y, b.w, it.h);
      else if (it.type === 'ruler') { for (let i = 0; i * it.mm < it.w; i++) { const px = Math.round(i * it.mm); x.fillRect(px, it.y, 1, i % 10 === 0 ? 30 : i % 5 === 0 ? 20 : 10); if (i % 10 === 0) { x.font = '700 12px sans-serif'; x.fillText(String(i), px + 2, it.y + 30); } } x.fillRect(0, it.y + 40, it.w, 1); x.fillRect(it.w - 2, it.y, 2, 42); }
      else if (it.type === 'cut') { for (let d = 0; d < it.w; d += 14) x.fillRect(d, it.y + 1, 8, 1); x.font = '12px sans-serif'; x.fillText('✂ cut here', it.w - 80, it.y - 14); }
      else if (it.type === 'logo' && logoImage) { const t = document.createElement('canvas'); t.width = it.w; t.height = it.h; const tc = t.getContext('2d', { willReadFrequently: true }); tc.fillStyle = '#fff'; tc.fillRect(0, 0, it.w, it.h); tc.drawImage(logoImage, 0, 0, it.w, it.h); g.TilloLabelRender.blackWhite(tc, it.w, it.h, false); x.drawImage(t, it.x, it.y); }
    }
    g.TilloLabelRender.blackWhite(x, lay.w, lay.h);
    return c;
  }

  // ----- ESC/POS: initialise, print the picture as a raster image (GS v 0), feed, cut, and optionally open the cash drawer.
  // `black(x, y)` says whether a dot is black, so this needs no page (the tests use it directly).
  function escposBytes(w, h, black, { cut = true, drawer = false } = {}) {
    const wb = Math.ceil(w / 8), out = [0x1b, 0x40];                           // ESC @
    if (drawer) out.push(0x1b, 0x70, 0x00, 0x19, 0xfa);                        // ESC p 0 25 250: open the cash drawer
    for (let y0 = 0; y0 < h; y0 += 255) {                                       // a tall picture goes in bands: some printers cannot take it in one go
      const bh = Math.min(255, h - y0), bytes = new Uint8Array(wb * bh);
      for (let r = 0; r < bh; r++) for (let c = 0; c < w; c++) if (black(c, y0 + r)) bytes[r * wb + (c >> 3)] |= 0x80 >> (c & 7);
      out.push(0x1d, 0x76, 0x30, 0x00, wb & 255, wb >> 8, bh & 255, bh >> 8); for (const b of bytes) out.push(b);   // GS v 0
    }
    out.push(0x1b, 0x64, 0x04);                                                 // ESC d 4: feed 4 lines
    if (cut) out.push(0x1d, 0x56, 0x42, 0x00);                                  // GS V 66 0: feed, then a partial cut
    return new Uint8Array(out);
  }
  function escpos(canvas, opts) { const w = canvas.width, h = canvas.height, d = canvas.getContext('2d').getImageData(0, 0, w, h).data; return escposBytes(w, h, (x, y) => d[(y * w + x) * 4] < 128, opts); }
  g.TilloReceipt = { fromInvoice, fromCreditNote, layout, layoutTest, render, escpos, escposBytes, money };
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis);
