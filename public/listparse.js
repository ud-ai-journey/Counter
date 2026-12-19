// Typing "S, M, L" into the sizes box: the same rules as parseList / skuBase in catalog.mjs on the server (a test keeps the two identical).
(function (g) {
  const MAX_LIST = 30;
  function parseList(text, max) {
    max = max || MAX_LIST;
    const out = [], seen = new Set();
    for (const part of String(text == null ? '' : text).split(/[,;\n]/)) {
      const v = part.replace(/\s+/g, ' ').trim().slice(0, 30);
      if (!v || seen.has(v.toLowerCase())) continue;
      seen.add(v.toLowerCase()); out.push(v);
      if (out.length >= max) break;
    }
    return out;
  }
  const alnum = (s) => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  function skuBase(style, size, colour) { return [style, alnum(size).slice(0, 8), alnum(colour).slice(0, 3)].filter(Boolean).join('-'); }
  g.TilloList = { parseList, skuBase, MAX_LIST };
})(typeof window !== 'undefined' ? window : globalThis);
