// The QR code for the sign-in address, with the Tillo mark in the middle.
// A QR code can lose up to 30% of itself at the highest error-correction level ("H") and still scan. The logo covers about 6%.
// The picture is embedded in the SVG itself, because an SVG shown through <img> cannot load other files.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const CELL = 8;

export function qrMatrix(text) {
  const ctx = {}; runInNewContext(readFileSync(join(here, '../public/vendor/qrcode.js'), 'utf8'), ctx);
  const q = ctx.qrcode(0, 'H'); q.addData(text); q.make();
  const n = q.getModuleCount();
  return { n, dark: (r, c) => q.isDark(r, c), svg: q.createSvgTag({ cellSize: CELL, margin: 0, scalable: true }) };
}

// How many modules (squares) wide the logo's white square is, always odd or even like the code itself so it sits exactly in the middle.
export const logoModules = (n) => { const k = Math.round(n * 0.24); return k % 2 === n % 2 ? k : k + 1; };

export function qrWithLogo(text) {
  const { n, svg } = qrMatrix(text);
  const W = n * CELL, k = logoModules(n), box = k * CELL, at = (W - box) / 2, pad = CELL * 0.6, img = box - 2 * pad;
  const mark = readFileSync(join(here, 'qr-mark.png')).toString('base64');
  const overlay = `<rect x="${at}" y="${at}" width="${box}" height="${box}" rx="${CELL}" fill="white"/>` +
    `<clipPath id="lg"><rect x="${at + pad}" y="${at + pad}" width="${img}" height="${img}" rx="${CELL * 0.6}"/></clipPath>` +
    `<image x="${at + pad}" y="${at + pad}" width="${img}" height="${img}" clip-path="url(#lg)" preserveAspectRatio="xMidYMid slice" href="data:image/png;base64,${mark}"/>`;
  return svg.replace('</svg>', `${overlay}</svg>`);
}
