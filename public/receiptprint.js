// "Print receipt" for a saved bill or credit note: used by the app and by the invoice and credit-note pages.
// Needs: qrcode.js, barcode.js, labelrender.js, receipt.js, printsheet.js. The receipt settings come from the shop (signed-in staff); a customer's browser gets sensible ones.
(function (g) {
  const DEFAULT = { width_mm: 72, dpi: 203, footer: 'Thank you! Visit again.', cut: true, drawer: false, logo: true, qr: true };
  async function config() { try { const r = await fetch('api/print/config'); return r.ok ? (await r.json()).receipt : DEFAULT; } catch (e) { return DEFAULT; } }
  const loadImage = (src) => g.TilloLabelRender.loadImage(src);
  function qrOf(link) { try { const q = qrcode(0, 'M'); q.addData(link); q.make(); return { n: q.getModuleCount(), dark: (r, c) => q.isDark(r, c) }; } catch (e) { return null; } }
  async function build(doc, cfg) {
    const logoUrl = doc.shop?.logo_v ? 'api/logo?v=' + encodeURIComponent(doc.shop.logo_v) : null, logoImage = cfg.logo !== false && logoUrl ? await loadImage(logoUrl) : null, qr = cfg.qr !== false && doc.link ? qrOf(doc.link) : null;
    const lay = g.TilloReceipt.layout(doc, cfg, g.TilloLabelRender.measure, { logo: logoImage ? { w: logoImage.naturalWidth, h: logoImage.naturalHeight } : null, qr });
    return { canvas: g.TilloReceipt.render(lay, { logoImage, qr }), lay };
  }
  // Paper is 80 mm for a 72 mm print area (the printer leaves a margin each side), 58 for 58.
  const paperMm = (cfg) => (cfg.width_mm === 58 ? 58 : 80);
  async function print(doc, cfg) {
    cfg ??= await config();
    const { canvas } = await build(doc, cfg);
    await g.TilloPrint.printImages([{ url: canvas.toDataURL('image/png'), w: canvas.width, h: canvas.height }], { dpi: cfg.dpi, pageWidthMm: paperMm(cfg), pageHeightMm: Math.ceil((canvas.height / cfg.dpi) * 25.4) + 1, center: true });
  }
  async function printTest(cfg) {
    cfg ??= await config();
    const lay = g.TilloReceipt.layoutTest(cfg, g.TilloLabelRender.measure, { qr: qrOf('https://fawlabs.in/tillo') }), canvas = g.TilloReceipt.render(lay, { qr: qrOf('https://fawlabs.in/tillo') });
    await g.TilloPrint.printImages([{ url: canvas.toDataURL('image/png'), w: canvas.width, h: canvas.height }], { dpi: cfg.dpi, pageWidthMm: paperMm(cfg), pageHeightMm: Math.ceil((canvas.height / cfg.dpi) * 25.4) + 1, center: true });
  }
  g.TilloReceiptPrint = { print, printTest, build, config, DEFAULT };
})(window);
