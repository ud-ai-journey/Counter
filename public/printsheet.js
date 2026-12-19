// Prints pictures through the browser's own print box at their exact size: every picture is dots / DPI inches wide, so a printer driver set to
// that DPI puts one dot on one dot. The page is made the size of the paper (a label, or a receipt roll); `across` pictures sit side by side.
(function (g) {
  async function printImages(images, { dpi, pageWidthMm, pageHeightMm, across = 1, gapMm = 0, center = false }) {
    const wIn = images[0].w / dpi, hIn = images[0].h / dpi;
    let sheet = document.getElementById('printSheet');
    if (!sheet) { sheet = document.createElement('div'); sheet.id = 'printSheet'; document.body.appendChild(sheet); }
    const style = document.createElement('style'); style.id = 'printStyle';
    style.textContent = `@page { size: ${pageWidthMm}mm ${pageHeightMm}mm; margin: 0 } @media print { #printSheet .lrow { width:${pageWidthMm}mm; height:${pageHeightMm}mm; gap:${gapMm / 25.4}in; ${center ? 'justify-content:center;' : ''} } #printSheet img { width:${wIn}in; height:${hIn}in; } html, body { -webkit-print-color-adjust: exact; print-color-adjust: exact } }`;
    document.head.appendChild(style); sheet.innerHTML = '';
    for (let i = 0; i < images.length; i += across) {
      const row = document.createElement('div'); row.className = 'lrow';
      for (const im of images.slice(i, i + across)) { const el = new Image(); el.src = im.url; row.appendChild(el); }
      sheet.appendChild(row);
    }
    await Promise.all([...sheet.querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
    document.body.classList.add('printing');
    await new Promise((resolve) => { const done = () => { window.removeEventListener('afterprint', done); resolve(); }; window.addEventListener('afterprint', done); setTimeout(() => window.print(), 50); });
    document.body.classList.remove('printing'); sheet.innerHTML = ''; style.remove();
  }
  g.TilloPrint = { printImages };
})(window);
