// Reads and checks a stock spreadsheet away from the page, so a 50,000-row file never freezes the phone.
importScripts('vendor/fflate.min.js', 'xlsx.js', 'importcheck.js');
const X = self.TilloXlsx, I = self.TilloImport;
let table = [], result = null, ctx = null;
const say = (m) => postMessage(m);

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'table') { // just open the file (for "update from Excel"): the main page matches rows itself
      const name = String(m.name || '');
      if (/\.csv$/i.test(name)) table = X.parseCsv(new TextDecoder('utf-8').decode(new Uint8Array(m.buffer)));
      else { const book = X.read(new Uint8Array(m.buffer)); const sheet = book.names.find((n) => n.toLowerCase() === 'stock') ?? book.names[0]; if (!sheet) throw new Error('That file has no sheets.'); table = book.sheets[sheet]; }
      say({ type: 'table', table });
    } else if (m.type === 'read') {
      const t0 = performance.now();
      say({ type: 'progress', text: 'Opening the file…' });
      const name = String(m.name || '');
      if (/\.csv$/i.test(name)) table = X.parseCsv(new TextDecoder('utf-8').decode(new Uint8Array(m.buffer)));
      else {
        const book = X.read(new Uint8Array(m.buffer));
        const sheet = book.names.find((n) => n.toLowerCase() === 'stock') ?? book.names[0];
        if (!sheet) throw new Error('That file has no sheets.');
        table = book.sheets[sheet];
      }
      const parseMs = performance.now() - t0;
      say({ type: 'progress', text: `Checking ${table.length - 1} rows…` });
      ctx = { categories: new Map(m.categories.map((c) => [I.key(c), c])) };
      const t1 = performance.now();
      result = I.checkAll(table, ctx);
      say({ type: 'checked', parse_ms: parseMs, check_ms: performance.now() - t1, total_rows: table.length - 1, header: table[0], result });
    } else if (m.type === 'again') { // new categories were made: check the same table again
      ctx = { categories: new Map(m.categories.map((c) => [I.key(c), c])) };
      result = I.checkAll(table, ctx);
      say({ type: 'checked', parse_ms: 0, check_ms: 0, total_rows: table.length - 1, header: table[0], result });
    } else if (m.type === 'recheck') { // the browser found more problems (items that already exist): count them out of the valid rows
      const bad = new Set(m.rows);
      for (const p of m.problems) result.problems.push(p);
      result.valid = result.valid.filter((r) => !bad.has(r.n));
      say({ type: 'rechecked', valid: result.valid });
    } else if (m.type === 'report') { // the rows that cannot be imported, with the reason beside each, as an Excel file to fix and send again
      const why = new Map();
      for (const p of result.problems) if (p.level === 'error') why.set(p.row, (why.get(p.row) ? why.get(p.row) + ' | ' : '') + `${p.col}: ${p.why}`);
      const rows = [[...table[0], 'Why it was not imported (row in the original file)']];
      for (const [n, w] of [...why].sort((a, b) => a[0] - b[0])) rows.push([...(table[n - 1] ?? []), `Row ${n}: ${w}`]);
      say({ type: 'report', bytes: X.write([{ name: 'Fix these', rows, widths: [...table[0].map(() => 16), 70] }]) });
    }
  } catch (err) { say({ type: 'error', message: err.message || String(err) }); }
};
