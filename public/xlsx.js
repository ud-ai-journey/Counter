// Reading and writing the few spreadsheet formats Tillo needs (.xlsx and .csv), with no outside service.
// It uses fflate (public/vendor/fflate.min.js, MIT licence) only to open and make the zip file an .xlsx is.
// Everything is plain text in, plain text out: a sheet is a list of rows, a row is a list of cells (text or numbers).
// Used in the browser (a worker, so a 50,000-row file does not freeze the page), by the template maker and by the tests.
(function (g) {
  const F = () => g.fflate;
  const dec = (u8) => new TextDecoder('utf-8').decode(u8);
  const enc = (s) => new TextEncoder().encode(s);
  const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
  const xml = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const colNum = (letters) => { let n = 0; for (const c of letters) n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };
  const colName = (i) => { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

  // ---------- read ----------
  // Returns { names: [sheet names], sheets: { name: [[cell, ...], ...] } }. Every cell is text (numbers keep exactly the digits the file holds).
  function read(bytes) {
    const files = F().unzipSync(bytes, { filter: (f) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(f.name) });
    const text = (name) => (files[name] ? dec(files[name]) : '');
    const wb = text('xl/workbook.xml');
    if (!wb) throw new Error('This does not look like an Excel (.xlsx) file.');
    const rels = {};
    for (const m of text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /\bId="([^"]*)"/.exec(m[0])?.[1], target = /\bTarget="([^"]*)"/.exec(m[0])?.[1];
      if (id && target) rels[id] = target.replace(/^\/?(xl\/)?/, 'xl/');
    }
    const shared = [];
    for (const m of text('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      let s = ''; for (const t of m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) s += unxml(t[1]); shared.push(s);
    }
    const names = [], sheets = {};
    for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
      const name = unxml(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? ''), rid = /\br:id="([^"]*)"/.exec(m[0])?.[1];
      const body = text(rels[rid] ?? '');
      names.push(name); sheets[name] = body ? cells(body, shared) : [];
    }
    return { names, sheets };
  }
  function cells(xmlText, shared) {
    const rows = [];
    for (const rm of xmlText.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rIndex = /\br="(\d+)"/.exec(rm[1]); const r = rIndex ? +rIndex[1] - 1 : rows.length;
      const row = rows[r] ?? (rows[r] = []);
      if (!rm[2]) continue;
      let next = 0;
      for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /\br="([A-Z]+)\d+"/.exec(cm[1]); const c = ref ? colNum(ref[1]) : next; next = c + 1;
        const t = /\bt="([^"]*)"/.exec(cm[1])?.[1], inner = cm[2] ?? '';
        let v = '';
        if (t === 'inlineStr') { for (const x of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) v += unxml(x[1]); }
        else { const vv = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner); v = vv ? unxml(vv[1]) : ''; if (t === 's') v = shared[+v] ?? ''; else if (t === 'b') v = v === '1' ? 'TRUE' : 'FALSE'; }
        row[c] = v;
      }
    }
    for (let i = 0; i < rows.length; i++) rows[i] = Array.from(rows[i] ?? [], (v) => v ?? '');
    return rows;
  }

  // ---------- write ----------
  // sheets: [{ name, rows: [[...]], widths: [chars], freezeHeader: true, lists: [{ col, values?: [..], ref?: 'Categories!$A$2:$A$300' }], boldFirstRow: true }]
  function write(sheets) {
    const files = {};
    const safe = (n) => String(n).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
    files['[Content_Types].xml'] = enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
    files['_rels/.rels'] = enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
    files['xl/workbook.xml'] = enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(safe(s.name))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
    files['xl/_rels/workbook.xml.rels'] = enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
    // style 0 normal, 1 bold on a light fill (header), 2 text (so a barcode like 0012345 keeps its zeros), 3 wrap text
    files['xl/styles.xml'] = enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE3EFED"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs></styleSheet>');
    sheets.forEach((s, i) => {
      const rows = s.rows ?? [], width = Math.max(1, ...rows.map((r) => r.length));
      let sd = '';
      rows.forEach((row, r) => {
        let cs = '';
        row.forEach((v, c) => {
          if (v === '' || v === null || v === undefined) return;
          const ref = colName(c) + (r + 1), style = r === 0 && s.boldFirstRow !== false ? ' s="1"' : s.wrap ? ' s="3"' : (s.textCols ?? []).includes(c) ? ' s="2"' : '';
          cs += typeof v === 'number' && Number.isFinite(v) ? `<c r="${ref}"${style}><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
        });
        sd += `<row r="${r + 1}">${cs}</row>`;
      });
      const last = Math.max(rows.length, 1), listXml = (s.lists ?? []).map((l) => `<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorTitle="Not in the list" error="${xml(l.error ?? 'Choose a value from the list.')}" sqref="${colName(l.col)}2:${colName(l.col)}${l.to ?? 100000}"><formula1>${xml(l.ref ?? '"' + l.values.join(',') + '"')}</formula1></dataValidation>`).join('');
      files[`xl/worksheets/sheet${i + 1}.xml`] = enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${colName(width - 1)}${last}"/><sheetViews><sheetView workbookViewId="0"${i === 0 ? ' tabSelected="1"' : ''}>${s.freezeHeader === false ? '' : '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${s.widths ? `<cols>${s.widths.map((w, k) => `<col min="${k + 1}" max="${k + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : ''}<sheetData>${sd}</sheetData>${listXml ? `<dataValidations count="${s.lists.length}">${listXml}</dataValidations>` : ''}</worksheet>`);
    });
    return F().zipSync(files, { level: 6 });
  }

  // ---------- csv ----------
  function parseCsv(text) {
    text = String(text).replace(/^\uFEFF/, '');
    const head = text.split(/\r?\n/, 1)[0] ?? '';
    const delim = (head.match(/;/g) || []).length > (head.match(/,/g) || []).length ? ';' : (head.match(/\t/g) || []).length > (head.match(/,/g) || []).length ? '\t' : ',';
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; rows.push(row); row = []; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  const toCsv = (rows) => '\uFEFF' + rows.map((r) => r.map((v) => { const s = String(v ?? ''); return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n');

  g.TilloXlsx = { read, write, parseCsv, toCsv, colName };
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis);
