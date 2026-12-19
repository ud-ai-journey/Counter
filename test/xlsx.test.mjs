import test from 'node:test';
import assert from 'node:assert/strict';
import * as fflate from 'fflate';
globalThis.fflate = fflate; // the browser gets the same library from public/vendor/fflate.min.js
await import('../public/xlsx.js');
const X = globalThis.TilloXlsx;

test('a sheet written is a sheet read back: text, numbers, Telugu, leading zeros, symbols and blank cells', () => {
  const rows = [['Style code', 'Product name', 'Price'], ['KUR-1', 'కుర్తీ & <b>"q"</b>', 1299.5], ['', "Men's  shirt", 0], ['0012345', 'x', '₹1,299']];
  const back = X.read(X.write([{ name: 'Stock', rows }, { name: 'Categories', rows: [['Name'], ['Saree']] }]));
  assert.deepEqual(back.names, ['Stock', 'Categories']);
  assert.deepEqual(back.sheets.Stock, [['Style code', 'Product name', 'Price'], ['KUR-1', 'కుర్తీ & <b>"q"</b>', '1299.5'], ['', "Men's  shirt", '0'], ['0012345', 'x', '₹1,299']]);
  assert.deepEqual(back.sheets.Categories, [['Name'], ['Saree']]);
});

test('a file saved by Excel is read: shared strings, numbers, skipped cells and rows, booleans', () => {
  const { zipSync, strToU8 } = globalThis.fflate;
  const f = {
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Stock" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8('<sst><si><t>Name</t></si><si><r><t>Cot</t></r><r><t>ton &amp; co</t></r></si></sst>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>0</v></c></row><row r="3"><c r="B3" t="s"><v>1</v></c><c r="C3"><v>1299</v></c><c r="D3" t="b"><v>1</v></c><c r="E3" s="4"/></row></sheetData></worksheet>'),
  };
  assert.deepEqual(X.read(zipSync(f)).sheets.Stock, [['Name', '', 'Name'], [], ['', 'Cotton & co', '1299', 'TRUE', '']]);
  assert.throws(() => X.read(zipSync({ 'a.txt': strToU8('hi') })), /Excel/);
});

test('csv: commas or semicolons, quotes, a byte-order mark, and line breaks inside quotes', () => {
  assert.deepEqual(X.parseCsv('\uFEFFa,b\r\n"x, y","he said ""hi"""\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
  assert.deepEqual(X.parseCsv('a;b\n1,5;2\n'), [['a', 'b'], ['1,5', '2']]);
  assert.deepEqual(X.parseCsv('a,b\n"line1\nline2",2'), [['a', 'b'], ['line1\nline2', '2']]);
  assert.equal(X.toCsv([['a', 'b,c'], ['1', '"q"']]), '\uFEFFa,"b,c"\r\n1,"""q"""');
});

// ---- the stock template
import { readFileSync } from 'node:fs';
import { DEFAULT_CATEGORIES } from '../catalog.mjs';
await import('../public/importcheck.js');
await import('../public/importtemplate.js');
const file = (f) => new Uint8Array(readFileSync(new URL('../public/' + f, import.meta.url)));

test('the template: its headings are exactly the ones the importer reads, and it is up to date', () => {
  const t = X.read(file('tillo-stock-template.xlsx'));
  assert.deepEqual(t.names, ['Stock', 'Instructions', 'Categories', 'Telugu notes']);
  assert.deepEqual(t.sheets.Stock[0], globalThis.TilloImport.HEADERS, 'a changed column must change both');
  assert.deepEqual(t.sheets.Categories.slice(1).map((r) => r[0]), DEFAULT_CATEGORIES);
  assert.deepEqual(t.sheets.Stock.slice(1), globalThis.TilloTemplate.EXAMPLES.map((r) => { const x = r.map(String); while (x.length && x.at(-1) === '') x.pop(); return x; }), 'run: node tools/make-import-template.mjs');
  assert.match(t.sheets['Telugu notes'][0][0], /[\u0C00-\u0C7F]/);
  assert.deepEqual(X.parseCsv(readFileSync(new URL('../public/tillo-stock-template.csv', import.meta.url), 'utf8'))[0], globalThis.TilloImport.HEADERS);
  // dropdowns and frozen heading are really in the file
  const { unzipSync, strFromU8 } = fflate; const sheet = strFromU8(unzipSync(file('tillo-stock-template.xlsx'))['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /state="frozen"/); assert.match(sheet, /type="list"[^>]*sqref="C2:C100000"[^>]*><formula1>Categories!\$A\$2:\$A\$300/); assert.match(sheet, /<formula1>&quot;Many,One piece&quot;<\/formula1>/);
});

test('the example rows in the template are skipped, and a filled-in template imports with no problems', () => {
  const t = X.read(file('tillo-stock-template.xlsx')).sheets.Stock;
  const cats = new Map(DEFAULT_CATEGORIES.map((c) => [globalThis.TilloImport.key(c), c]));
  const c = globalThis.TilloImport.checkAll(t, { categories: cats });
  assert.equal(c.skipped_examples, 3); assert.equal(c.valid.length, 0);
  const real = X.read(X.write([{ name: 'Stock', rows: [t[0], ['', 'Plain kurti', 'Kurti', 'Many', 'M', 'Red', 499, '', '', '', '', 4, '', '']] }])).sheets.Stock;
  assert.equal(globalThis.TilloImport.checkAll(real, { categories: cats }).valid.length, 1);
});
