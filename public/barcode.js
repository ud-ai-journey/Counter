// Barcodes drawn in whole printer dots. A thermal print head has fixed dots (8 to the millimetre at 203 DPI), so a bar that is 2.4 dots wide
// is printed as 2 or 3 dots, unevenly, and scanners fail to read it. These encoders return bar widths in modules, and `layout` turns them
// into bars at a whole number of dots per module with the empty margin (quiet zone) the scanner needs. Nothing is scaled afterwards.
// Code 128 for the numbers Tillo makes; EAN-13 for a shop's own valid EAN-13 numbers.
(function (g) {
  const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112').split(' ').map((s) => [...s].map(Number));
  const START_B = 104, START_C = 105, CODE_B = 100, CODE_C = 99, STOP = 106;

  // text -> list of code values (start, data, checksum, stop). Digits go in pairs (subset C), anything else one character at a time (subset B).
  function code128Values(text) {
    text = String(text);
    if (!text) throw new Error('A barcode needs some text');
    for (const ch of text) if (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) > 126) throw new Error('Code 128 here holds letters, digits and common signs only');
    const vals = []; let set = null, i = 0;
    const digitsAt = (k) => { let n = 0; while (k + n < text.length && text[k + n] >= '0' && text[k + n] <= '9') n++; return n; };
    while (i < text.length) {
      const run = digitsAt(i), allDigits = run === text.length;
      const useC = run >= 4 || (run >= 2 && (allDigits || i + run === text.length));
      if (useC) {
        let take = run - (run % 2);
        if (set === null && run % 2 === 1) { vals.push(START_B, text.charCodeAt(i) - 32, CODE_C); set = 'C'; i += 1; take = run - 1; } // an odd run: its first digit goes in B, the rest in pairs
        else if (set === null) { vals.push(START_C); set = 'C'; }
        else if (set !== 'C') { vals.push(CODE_C); set = 'C'; }
        for (let k = 0; k < take; k += 2) vals.push(Number(text.slice(i + k, i + k + 2)));
        i += take;
      } else {
        if (set === null) { vals.push(START_B); set = 'B'; } else if (set !== 'B') { vals.push(CODE_B); set = 'B'; }
        vals.push(text.charCodeAt(i) - 32); i++;
      }
    }
    let sum = vals[0];
    for (let k = 1; k < vals.length; k++) sum += vals[k] * k;
    vals.push(sum % 103, STOP);
    return vals;
  }
  // bar and space widths in modules, starting with a bar
  const code128 = (text) => code128Values(text).flatMap((v) => C128[v]);

  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const G = L.map((p) => [...p].reverse().map((b) => (b === '1' ? '0' : '1')).join(''));
  const R = L.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''));
  const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const eanCheckDigit = (d12) => { let s = 0; for (let i = 0; i < 12; i++) s += Number(d12[i]) * (i % 2 ? 3 : 1); return (10 - (s % 10)) % 10; };
  const ean13Valid = (t) => /^\d{13}$/.test(t) && eanCheckDigit(t.slice(0, 12)) === Number(t[12]);
  function ean13(text) {
    if (!ean13Valid(text)) throw new Error('That is not a valid EAN-13 number (13 digits, correct last digit)');
    const par = PARITY[Number(text[0])];
    let bits = '101';
    for (let i = 0; i < 6; i++) bits += (par[i] === 'L' ? L : G)[Number(text[i + 1])];
    bits += '01010';
    for (let i = 0; i < 6; i++) bits += R[Number(text[i + 7])];
    bits += '101';
    const runs = []; let cur = bits[0], n = 0;
    for (const b of bits) { if (b === cur) n++; else { runs.push(n); cur = b; n = 1; } }
    runs.push(n);
    return runs;                                                                     // starts with a bar (the guard is 101)
  }

  // Which symbology prints a number: a valid 13-digit EAN-13 is printed as EAN-13, everything else as Code 128.
  const kindOf = (text) => (ean13Valid(String(text)) ? 'ean13' : 'code128');
  const widths = (text) => (kindOf(text) === 'ean13' ? ean13(String(text)) : code128(text));

  // Bars in whole dots: { dots: total width including quiet zones, bars: [{ x, w }] (x from the left edge, in dots), module }.
  function layout(text, moduleDots = 2, quietModules = 10) {
    if (!Number.isInteger(moduleDots) || moduleDots < 1) throw new Error('Dots per module must be a whole number');
    const w = widths(text), q = Math.max(quietModules, 10) * moduleDots, bars = [];
    let x = q;
    w.forEach((m, i) => { if (i % 2 === 0) bars.push({ x, w: m * moduleDots }); x += m * moduleDots; });
    return { dots: x + q, bars, module: moduleDots, kind: kindOf(text), modules: w.reduce((a, b) => a + b, 0) };
  }
  g.TilloBarcode = { code128, code128Values, ean13, ean13Valid, eanCheckDigit, kindOf, widths, layout, PATTERNS: C128 };
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis);
