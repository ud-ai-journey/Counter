// Labels, worked out in whole printer dots. A printer profile says what the printer and the roll are; a template says what goes on the label;
// layoutLabel() turns both plus one item into a list of boxes (text, barcode, logo, frame) at exact dot positions. The same list is
// drawn in the preview, printed through the browser, and written as TSPL for the printer's own language, so all three agree.
// No page in here (tests run it as it is). Text is always drawn as a picture by the browser, so Telugu names print too.
(function (g) {
  const dots = (mm, dpi) => Math.round((mm * dpi) / 25.4);
  const MAX_PRINT_WIDTH_MM = 108;   // the TT426B family's widest print (Xprinter XP-TT426B listing); an editable guess for the real machine

  const PROFILE = { name: 'TT426B, 50 x 30 mm', dpi: 203, width_mm: 50, height_mm: 30, media: 'gap', gap_mm: 3, across: 1, hgap_mm: 2, margin_left_mm: 2, margin_top_mm: 1.5,
    offset_x_mm: 0, offset_y_mm: 0, rotation: 0, method: 'transfer', darkness: 8, speed: 4, max_width_mm: MAX_PRINT_WIDTH_MM, note: 'USB, Windows PC' };
  const TEMPLATE = { name: 'Clothing tag 50 x 30', shop: { on: true, size: 'S' }, logo: { on: false, mm: 6, mode: 'threshold' }, name: { on: true, size: 'M' }, variant: { on: true, size: 'S' }, sku: { on: false, size: 'S' },
    price: { on: true, size: 'L', rupee: true, box: 'none' }, barcode: { on: true, height_mm: 8, module: 2, text: true }, border: { on: false } };
  // ready to use with no setup
  const READY = [
    { profile: { ...PROFILE }, template: { ...TEMPLATE } },
    { profile: { ...PROFILE, name: 'Small tag 38 x 25 mm', width_mm: 38, height_mm: 25, margin_left_mm: 1.5, margin_top_mm: 1 }, template: { ...TEMPLATE, name: 'Small tag 38 x 25', shop: { on: false, size: 'S' }, name: { on: true, size: 'S' }, price: { on: true, size: 'M', rupee: true, box: 'none' }, barcode: { on: true, height_mm: 7, module: 2, text: true } } },
    { profile: { ...PROFILE, name: 'Large 75 x 50 mm', width_mm: 75, height_mm: 50, margin_left_mm: 3, margin_top_mm: 2.5 }, template: { ...TEMPLATE, name: 'Large 75 x 50', sku: { on: true, size: 'S' }, name: { on: true, size: 'L' }, price: { on: true, size: 'L', rupee: true, box: 'frame' }, barcode: { on: true, height_mm: 12, module: 3, text: true } } },
    { profile: { ...PROFILE, name: 'Two across, 2 x 38 x 25 mm', width_mm: 38, height_mm: 25, across: 2, hgap_mm: 3, margin_left_mm: 1.5, margin_top_mm: 1 }, template: { ...TEMPLATE, name: 'Two across 38 x 25', shop: { on: false, size: 'S' }, name: { on: true, size: 'S' }, price: { on: true, size: 'M', rupee: true, box: 'none' }, barcode: { on: true, height_mm: 7, module: 2, text: true } } },
  ];
  const FONT = { S: 14, M: 19, L: 28 };                       // dots at 203 DPI; scaled for other DPI
  const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : d; };
  const pickOf = (v, list, d) => (list.includes(v) ? v : d);

  // Whatever arrives (from a form or from storage) becomes a safe profile / template: every number inside sensible limits.
  function cleanProfile(p = {}) {
    return { name: String(p.name ?? PROFILE.name).slice(0, 60) || PROFILE.name, dpi: p.dpi === 300 ? 300 : 203, width_mm: num(p.width_mm, 15, 118, 50), height_mm: num(p.height_mm, 10, 300, 30),
      media: pickOf(p.media, ['gap', 'blackmark', 'continuous'], 'gap'), gap_mm: num(p.gap_mm, 0, 20, 3), across: Math.round(num(p.across, 1, 3, 1)), hgap_mm: num(p.hgap_mm, 0, 20, 2),
      margin_left_mm: num(p.margin_left_mm, 0, 20, 2), margin_top_mm: num(p.margin_top_mm, 0, 20, 1.5), offset_x_mm: num(p.offset_x_mm, -10, 10, 0), offset_y_mm: num(p.offset_y_mm, -10, 10, 0),
      rotation: pickOf(Number(p.rotation), [0, 90, 180, 270], 0), method: pickOf(p.method, ['transfer', 'direct'], 'transfer'), darkness: Math.round(num(p.darkness, 0, 15, 8)), speed: Math.round(num(p.speed, 1, 10, 4)),
      max_width_mm: num(p.max_width_mm, 20, 220, MAX_PRINT_WIDTH_MM), note: String(p.note ?? '').slice(0, 120) };
  }
  function cleanTemplate(t = {}) {
    const el = (k, d, extra = () => ({})) => ({ on: t[k]?.on === undefined ? d.on : !!t[k].on, size: pickOf(t[k]?.size, ['S', 'M', 'L'], d.size), ...extra(t[k] ?? {}) });
    return { name: String(t.name ?? TEMPLATE.name).slice(0, 60) || TEMPLATE.name,
      shop: el('shop', TEMPLATE.shop), logo: { on: !!t.logo?.on, mm: num(t.logo?.mm, 3, 30, 6), mode: pickOf(t.logo?.mode, ['threshold', 'dither'], 'threshold') }, name: el('name', TEMPLATE.name), variant: el('variant', TEMPLATE.variant), sku: el('sku', TEMPLATE.sku),
      price: el('price', TEMPLATE.price, (x) => ({ rupee: x.rupee !== false, box: pickOf(x.box, ['none', 'frame', 'shade', 'inverted'], 'none') })),
      barcode: { on: t.barcode?.on !== false, height_mm: num(t.barcode?.height_mm, 4, 40, 8), module: Math.round(num(t.barcode?.module, 1, 6, 2)), text: t.barcode?.text !== false }, border: { on: !!t.border?.on } };
  }
  function cleanConfig(c = {}) {
    const profiles = (Array.isArray(c.profiles) && c.profiles.length ? c.profiles : READY.map((r) => r.profile)).slice(0, 12).map(cleanProfile);
    const templates = (Array.isArray(c.templates) && c.templates.length ? c.templates : READY.map((r) => r.template)).slice(0, 12).map((t, i) => ({ ...cleanTemplate(t), profile: Math.min(Math.max(Math.round(Number(t.profile ?? i)) || 0, 0), profiles.length - 1) }));
    const receipt = { width_mm: pickOf(Number(c.receipt?.width_mm), [58, 72, 80], 72), dpi: c.receipt?.dpi === 300 ? 300 : 203, footer: String(c.receipt?.footer ?? 'Thank you! Visit again.').slice(0, 120), cut: c.receipt?.cut !== false, drawer: !!c.receipt?.drawer, logo: c.receipt?.logo !== false, qr: c.receipt?.qr !== false };
    return { profiles, templates, default_template: Math.min(Math.max(Math.round(Number(c.default_template)) || 0, 0), templates.length - 1), part_size: Math.round(num(c.part_size, 10, 1000, 250)), receipt };
  }

  // One label cell. `data`: { shop, name, size, colour, sku, price (rupees), barcode, logo: {w, h} | null }. `measure(text, fontDots, bold)` gives text width in dots.
  function layoutLabel(profile, tpl, data, measure) {
    const p = cleanProfile(profile), t = cleanTemplate(tpl), dpi = p.dpi, k = dpi / 203, mm = (v) => dots(v, dpi);
    const W = mm(p.width_mm), H = mm(p.height_mm), ml = mm(p.margin_left_mm), mt = mm(p.margin_top_mm), innerW = W - 2 * ml, items = [], warnings = [];
    const font = (s) => Math.round(FONT[s] * k);
    let y = mt;
    const warn = (w) => { if (!warnings.includes(w)) warnings.push(w); };
    // a line of text, shrunk to fit one line (never below 10 dots), then cut with "…" with a warning
    const line = (text, size, opts = {}) => {
      text = String(text ?? ''); if (!text) return;
      let f = font(size), maxW = opts.w ?? innerW;
      while (f > Math.round(10 * k) && measure(text, f, opts.bold) > maxW) f--;
      let shown = text;
      if (measure(shown, f, opts.bold) > maxW) { while (shown.length > 1 && measure(shown + '…', f, opts.bold) > maxW) shown = shown.slice(0, -1); shown += '…'; warn('Some text is too long for the label and is cut short.'); }
      const w = measure(shown, f, opts.bold), x = (opts.x ?? ml) + (opts.align === 'center' ? Math.round(((opts.w ?? innerW) - w) / 2) : opts.align === 'right' ? (opts.w ?? innerW) - w : 0);
      items.push({ type: 'text', x, y, w, h: f, text: shown, font: f, bold: !!opts.bold }); y += f + Math.round(2 * k);
    };
    if (t.border.on) items.push({ type: 'box', x: 0, y: 0, w: W, h: H, style: 'frame', width: Math.max(1, Math.round(k)) });
    let headX = ml, headW = innerW;
    if (t.logo.on && data.logo) {
      const lh = mm(t.logo.mm), lw = Math.max(1, Math.round((lh * data.logo.w) / data.logo.h));
      items.push({ type: 'logo', x: ml, y, w: lw, h: lh, mode: t.logo.mode }); headX = ml + lw + mm(1.5); headW = innerW - lw - mm(1.5);
      if (t.shop.on) { const before = y; line(data.shop, t.shop.size, { x: headX, w: headW, bold: true }); y = Math.max(before + lh, y) + Math.round(2 * k); } else y += lh + Math.round(2 * k);
    } else if (t.shop.on) line(data.shop, t.shop.size, { bold: true });
    if (t.name.on && data.name) { // product name: up to two lines, shrunk until it fits
      let f = font(t.name.size), words = String(data.name).split(/\s+/), lines;
      const wrap = (fs) => { const out = []; let cur = ''; for (const w of words) { const tryS = cur ? cur + ' ' + w : w; if (measure(tryS, fs, true) <= innerW || !cur) cur = tryS; else { out.push(cur); cur = w; } } out.push(cur); return out; };
      lines = wrap(f); while ((lines.length > 2 || lines.some((l) => measure(l, f, true) > innerW)) && f > Math.round(11 * k)) { f--; lines = wrap(f); }
      if (lines.length > 2) { lines = [lines[0], lines.slice(1).join(' ')]; warn('The product name is too long for the label and is cut short.'); }
      for (const l of lines) { let shown = l; while (measure(shown, f, true) > innerW && shown.length > 1) shown = shown.slice(0, -2) + '…'; items.push({ type: 'text', x: ml, y, w: measure(shown, f, true), h: f, text: shown, font: f, bold: true }); y += f + Math.round(2 * k); }
    }
    if (t.variant.on) line([data.size, data.colour].filter(Boolean).join(' · '), t.variant.size);
    if (t.sku.on) line(data.sku, t.sku.size);
    if (t.price.on && data.price !== undefined && data.price !== null) {
      const f = font(t.price.size), txt = (t.price.rupee ? '₹' : '') + Number(data.price).toLocaleString('en-IN'), pad = Math.round(3 * k);
      const w = measure(txt, f, true);
      if (t.price.box !== 'none') items.push({ type: 'box', x: ml, y, w: Math.min(w + 2 * pad, innerW), h: f + 2 * pad, style: t.price.box });
      items.push({ type: 'text', x: ml + (t.price.box !== 'none' ? pad : 0), y: y + (t.price.box !== 'none' ? pad : 0), w, h: f, text: txt, font: f, bold: true, inverted: t.price.box === 'inverted' });
      if (w + (t.price.box !== 'none' ? 2 * pad : 0) > innerW) warn('The price is wider than the label.');
      y += f + (t.price.box !== 'none' ? 2 * pad : 0) + Math.round(2 * k);
    }
    if (t.barcode.on && data.barcode) {
      const B = g.TilloBarcode, textH = t.barcode.text ? Math.round(FONT.S * k) + Math.round(2 * k) : 0, bh = mm(t.barcode.height_mm);
      let m = t.barcode.module, lay = B.layout(data.barcode, m);
      while (lay.dots > innerW && m > 1) lay = B.layout(data.barcode, --m);
      if (m < t.barcode.module) warn(`The barcode was made narrower (${m} dots a bar) to fit the label.`);
      if (lay.dots > innerW) warn('The barcode is wider than the label. Use a wider label or a shorter number.');
      if (m < 2) warn('The barcode bars are 1 dot wide: scanners cannot read that on a 203 DPI printer.');
      else if (t.barcode.module < 2) warn('The barcode bars are 1 dot wide: scanners cannot read that on a 203 DPI printer.');
      const by = Math.max(y, H - mt - bh - textH);
      items.push({ type: 'barcode', x: ml + Math.round((innerW - lay.dots) / 2), y: by, w: lay.dots, h: bh, bars: lay.bars, module: m, kind: lay.kind, text: data.barcode });
      if (t.barcode.text) { const f = Math.round(FONT.S * k), w = measure(String(data.barcode), f, false); items.push({ type: 'text', x: ml + Math.round((innerW - w) / 2), y: by + bh + Math.round(2 * k), w, h: f, text: String(data.barcode), font: f, bold: false }); }
      y = by + bh + textH;
    }
    if (y > H - Math.round(0.5 * mt) + 1) warn('Everything does not fit in the label height. Turn something off, use smaller sizes, or a taller label.');
    return { w: W, h: H, items, warnings, profile: p };
  }
  // Checks that need the whole picture (the sheet of labels across the roll, the printer's width, the barcode).
  function checkSetup(profile, tpl, label) {
    const p = cleanProfile(profile), t = cleanTemplate(tpl), out = [...(label?.warnings ?? [])];
    const total = p.width_mm * p.across + p.hgap_mm * (p.across - 1);
    if (total > p.max_width_mm) out.push(`The labels across are ${total.toFixed(1)} mm wide in all; this printer prints at most ${p.max_width_mm} mm.`);
    if (t.barcode.on && t.barcode.module < 2) out.push('A barcode needs at least 2 dots for each bar to be read by a scanner.');
    if (p.dpi === 203 && t.barcode.on && t.barcode.module === 2 && p.width_mm < 25) out.push('This label is very narrow for a barcode.');
    return [...new Set(out)];
  }

  // ---------- TSPL: the printer's own language (TSC command set, as spoken by the Xprinter/Buvvas TT426B family). NOT yet run on the real printer. ----------
  // labels: [{ data, copies }]. bitmap(item, label) -> { bytes: Uint8Array of 1 bit per dot (1 = white as TSPL wants), widthBytes, height } for text and logos.
  function tspl(profile, tpl, labels, measure, bitmap) {
    const p = cleanProfile(profile), enc = new TextEncoder(), parts = [];
    const text = (s) => parts.push(enc.encode(s + '\r\n'));
    const mm = (v) => `${Number(v.toFixed(2))} mm`, cell = dots(p.width_mm, p.dpi), gapDots = dots(p.hgap_mm, p.dpi), rowW = p.width_mm * p.across + p.hgap_mm * (p.across - 1);
    text(`SIZE ${mm(rowW)},${mm(p.height_mm)}`);
    text(p.media === 'blackmark' ? `BLINE ${mm(p.gap_mm)},0 mm` : p.media === 'continuous' ? 'GAP 0 mm,0 mm' : `GAP ${mm(p.gap_mm)},0 mm`);
    text(`DIRECTION ${p.rotation === 180 ? 1 : 0}`);
    text(`REFERENCE ${dots(p.offset_x_mm + 0, p.dpi)},${dots(p.offset_y_mm, p.dpi)}`);
    text(`DENSITY ${p.darkness}`); text(`SPEED ${p.speed}`);
    // every label is put in a row of `across`: a row is one TSPL label. Copies of one item fill rows; a row may mix items.
    const flat = []; for (const l of labels) for (let i = 0; i < Math.max(1, l.copies ?? 1); i++) flat.push(l.data);
    for (let r = 0; r < flat.length; r += p.across) {
      text('CLS');
      flat.slice(r, r + p.across).forEach((data, col) => {
        const lab = layoutLabel(p, tpl, data, measure), dx = col * (cell + gapDots);
        for (const it of lab.items) {
          const x = it.x + dx, y = it.y;
          if (it.type === 'box') {
            if (it.style === 'frame') text(`BOX ${x},${y},${x + it.w},${y + it.h},${it.width ?? 2}`);
            else if (it.style === 'inverted') text(`BAR ${x},${y},${it.w},${it.h}`);
            else if (it.style === 'shade') { const bm = bitmap?.({ ...it, x, y }, lab, data); if (bm) { parts.push(enc.encode(`BITMAP ${x},${y},${bm.widthBytes},${bm.height},0,`)); parts.push(bm.bytes); text(''); } }
          } else if (it.type === 'barcode') {
            if (p.rotation === 0 || p.rotation === 180) text(`BARCODE ${x + it.bars[0].x},${y},"${it.kind === 'ean13' ? 'EAN13' : '128'}",${it.h},0,0,${it.module},${it.module * 2},"${String(it.text).replace(/"/g, '')}"`);
          } else { const bm = bitmap?.({ ...it, x, y }, lab, data); if (bm) { parts.push(enc.encode(`BITMAP ${x},${y},${bm.widthBytes},${bm.height},0,`)); parts.push(bm.bytes); text(''); } }
        }
      });
      text('PRINT 1,1');
    }
    const len = parts.reduce((a, b) => a + b.length, 0), out = new Uint8Array(len); let o = 0; for (const b of parts) { out.set(b, o); o += b.length; }
    return out;
  }
  g.TilloLabels = { dots, PROFILE, TEMPLATE, READY, FONT, MAX_PRINT_WIDTH_MM, cleanProfile, cleanTemplate, cleanConfig, layoutLabel, checkSetup, tspl };
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis);
