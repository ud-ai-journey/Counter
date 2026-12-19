// The print bridge only passes on files that are exactly what Tillo makes, never anything else. These checks walk the whole file:
// TSPL (labels): a short list of commands, one per line, with picture data of exactly the size the BITMAP line says.
// ESC/POS (receipts): reset, optional cash drawer, raster pictures of the stated size, feed, cut.
export const MAX_BYTES = 8_000_000;
const TSPL_WORDS = new Set(['SIZE', 'GAP', 'BLINE', 'DIRECTION', 'REFERENCE', 'DENSITY', 'SPEED', 'CLS', 'BITMAP', 'BAR', 'BOX', 'BARCODE', 'PRINT']);

export function validateTspl(bytes) {
  if (bytes.length > MAX_BYTES) return 'The file is too big.';
  let i = 0, lines = 0;
  const dec = new TextDecoder('latin1');
  while (i < bytes.length) {
    lines++;
    const head = dec.decode(bytes.slice(i, i + 60));
    if (head.startsWith('BITMAP ')) {                       // a picture: the header, then exactly width x height bytes, then a line break
      const m = /^BITMAP (-?\d+),(-?\d+),(\d+),(\d+),(\d),/.exec(head);
      if (!m) return `Line ${lines} is not a picture line Tillo makes.`;
      const size = Number(m[3]) * Number(m[4]); i += m[0].length;
      if (Number(m[3]) > 64 || Number(m[4]) > 4000 || i + size + 2 > bytes.length || bytes[i + size] !== 13 || bytes[i + size + 1] !== 10) return `The picture on line ${lines} is not the size it says.`;
      i += size + 2; continue;
    }
    let j = i; while (j < bytes.length && !(bytes[j] === 13 && bytes[j + 1] === 10)) j++;
    if (j >= bytes.length) return 'The file ends in the middle of a line.';
    const line = dec.decode(bytes.slice(i, j)); i = j + 2;
    if (line === '') continue;
    const word = line.split(/[ ,]/, 1)[0];
    if (!TSPL_WORDS.has(word) || word === 'BITMAP') return `Line ${lines} is not a label command Tillo makes (${word.slice(0, 20).replace(/[^\x20-\x7e]/g, '?')}).`;
    if (/[\x00-\x1f\x7f-\xff]/.test(line)) return `Line ${lines} has characters Tillo never writes.`;
    if (!/^[A-Z]+( [-\w .,"/]*)?$/.test(line)) return `Line ${lines} has something Tillo never writes.`;
  }
  return lines ? null : 'The file is empty.';
}
export function validateEscpos(bytes) {
  if (bytes.length > MAX_BYTES) return 'The file is too big.';
  if (bytes[0] !== 0x1b || bytes[1] !== 0x40) return 'A receipt file must start with the printer reset (ESC @).';
  let i = 2;
  while (i < bytes.length) {
    const a = bytes[i], b = bytes[i + 1];
    if (a === 0x1b && b === 0x70) { if (i + 5 > bytes.length) return 'Cut short.'; i += 5; }                                            // cash drawer pulse
    else if (a === 0x1b && b === 0x64) i += 3;                                                                                          // feed lines
    else if (a === 0x1d && b === 0x56) { if (bytes[i + 2] !== 0x42 && bytes[i + 2] !== 0x41 && bytes[i + 2] !== 0 && bytes[i + 2] !== 1) return 'Unknown cut command.'; i += bytes[i + 2] >= 0x41 ? 4 : 3; }
    else if (a === 0x1d && b === 0x76 && bytes[i + 2] === 0x30) {                                                                       // raster picture
      const wb = bytes[i + 4] + bytes[i + 5] * 256, h = bytes[i + 6] + bytes[i + 7] * 256;
      if (!wb || !h || wb > 80 || i + 8 + wb * h > bytes.length) return 'A picture in the receipt is not the size it says.';
      i += 8 + wb * h;
    } else return `Byte ${i} is not a receipt command Tillo makes.`;
  }
  return null;
}
export const kindOf = (name) => (/^tillo-labels?.*\.prn$/i.test(name) ? 'tspl' : /^tillo-receipt.*\.bin$/i.test(name) ? 'escpos' : null);
export const validate = (name, bytes) => { const k = kindOf(name); return k === 'tspl' ? validateTspl(bytes) : k === 'escpos' ? validateEscpos(bytes) : 'This file name is not one Tillo makes.'; };
