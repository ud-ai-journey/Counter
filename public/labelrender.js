// Draws a label (from TilloLabels.layoutLabel) onto a canvas at the printer's own dot size, then turns every pixel black or white,
// because that is all a thermal head can do: what you see in the preview is what is printed. Telugu and other text is drawn by the
// browser's fonts, so it prints like any other picture.
(function (g) {
  const FONT_STACK = '"Noto Sans Telugu", "Nirmala UI", "Segoe UI", system-ui, -apple-system, sans-serif';
  const fontOf = (px, bold) => `${bold ? '700 ' : '400 '}${px}px ${FONT_STACK}`;
  const scratch = () => (scratch.c ??= document.createElement('canvas').getContext('2d'));
  const measure = (text, px, bold) => { const c = scratch(); c.font = fontOf(px, bold); return Math.ceil(c.measureText(text).width); };

  // 4x4 ordered-dither matrix: a light "shade" and a photo-like logo when thresholding loses too much
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  function blackWhite(ctx, w, h, dither = false) {
    const im = ctx.getImageData(0, 0, w, h), d = im.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, a = d[i + 3] / 255, lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * a + 255 * (1 - a);
      const black = dither ? lum < (BAYER[(y % 4) * 4 + (x % 4)] + 0.5) * 16 : lum < 140;
      d[i] = d[i + 1] = d[i + 2] = black ? 0 : 255; d[i + 3] = 255;
    }
    ctx.putImageData(im, 0, 0);
  }

  // Draws one label. Returns { canvas, black } (black = share of dots that are black, for the "too much ink" warning).
  function draw(label, data, { logoImage = null, rotation = 0, offsetX = 0, offsetY = 0 } = {}) {
    const W = label.w, H = label.h, swap = rotation === 90 || rotation === 270;
    const canvas = document.createElement('canvas'); canvas.width = swap ? H : W; canvas.height = swap ? W : H;
    const out = canvas.getContext('2d', { willReadFrequently: true });
    const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); ctx.textBaseline = 'top'; ctx.fillStyle = '#000';
    for (const it of label.items) {
      if (it.type === 'text') {
        ctx.font = fontOf(it.font, it.bold); ctx.fillStyle = it.inverted ? '#fff' : '#000'; ctx.fillText(it.text, it.x, it.y - Math.round(it.font * 0.12)); ctx.fillStyle = '#000';
      } else if (it.type === 'barcode') {
        ctx.fillStyle = '#000'; for (const b of it.bars) ctx.fillRect(it.x + b.x, it.y, b.w, it.h);
      } else if (it.type === 'box') {
        if (it.style === 'frame') { const t = it.width ?? 2; ctx.fillRect(it.x, it.y, it.w, t); ctx.fillRect(it.x, it.y + it.h - t, it.w, t); ctx.fillRect(it.x, it.y, t, it.h); ctx.fillRect(it.x + it.w - t, it.y, t, it.h); }
        else if (it.style === 'inverted') ctx.fillRect(it.x, it.y, it.w, it.h);
        else if (it.style === 'shade') { const t = document.createElement('canvas'); t.width = it.w; t.height = it.h; const tc = t.getContext('2d'); tc.fillStyle = '#c4c4c4'; tc.fillRect(0, 0, it.w, it.h); blackWhite(tc, it.w, it.h, true); ctx.drawImage(t, it.x, it.y); }
      } else if (it.type === 'logo' && logoImage) {
        const t = document.createElement('canvas'); t.width = it.w; t.height = it.h; const tc = t.getContext('2d', { willReadFrequently: true });
        tc.fillStyle = '#fff'; tc.fillRect(0, 0, it.w, it.h); tc.drawImage(logoImage, 0, 0, it.w, it.h); blackWhite(tc, it.w, it.h, it.mode === 'dither'); ctx.drawImage(t, it.x, it.y);
      }
    }
    // the printer's fine offset moves everything; the empty edge stays white
    const moved = document.createElement('canvas'); moved.width = W; moved.height = H; const mc = moved.getContext('2d', { willReadFrequently: true });
    mc.fillStyle = '#fff'; mc.fillRect(0, 0, W, H); mc.drawImage(c, offsetX, offsetY);
    blackWhite(mc, W, H);
    out.fillStyle = '#fff'; out.fillRect(0, 0, canvas.width, canvas.height);
    out.save(); out.translate(canvas.width / 2, canvas.height / 2); out.rotate((rotation * Math.PI) / 180); out.drawImage(moved, -W / 2, -H / 2); out.restore();
    const px = out.getImageData(0, 0, canvas.width, canvas.height).data; let black = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] === 0) black++;
    return { canvas, black: black / (canvas.width * canvas.height) };
  }
  // 1 bit per dot for TSPL's BITMAP (a set bit is a white dot), rows padded to whole bytes
  function bitmapOf(canvas, x, y, w, h) {
    const wb = Math.ceil(w / 8), bytes = new Uint8Array(wb * h).fill(0xff), d = canvas.getContext('2d').getImageData(Math.max(0, x), Math.max(0, y), w, h).data;
    for (let r = 0; r < h; r++) for (let cc = 0; cc < w; cc++) if (d[(r * w + cc) * 4] < 128) bytes[r * wb + (cc >> 3)] &= ~(0x80 >> (cc & 7));
    return { widthBytes: wb, height: h, bytes };
  }
  const loadImage = (src) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
  g.TilloLabelRender = { draw, bitmapOf, measure, loadImage, blackWhite };
})(window);
