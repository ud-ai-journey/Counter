// Makes public/tillo-stock-template.xlsx and .csv (the copy anyone can download; the app also builds one with the shop's own categories).
//   node tools/make-import-template.mjs
import { writeFileSync } from 'node:fs';
import * as fflate from 'fflate';
import { DEFAULT_CATEGORIES } from '../catalog.mjs';
globalThis.fflate = fflate;
await import('../public/xlsx.js');
await import('../public/importcheck.js');
await import('../public/importtemplate.js');

export const build = () => globalThis.TilloTemplate.build(DEFAULT_CATEGORIES);
if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  const sheets = build();
  writeFileSync(new URL('../public/tillo-stock-template.xlsx', import.meta.url), globalThis.TilloXlsx.write(sheets));
  writeFileSync(new URL('../public/tillo-stock-template.csv', import.meta.url), globalThis.TilloXlsx.toCsv(sheets[0].rows));
  console.log('wrote public/tillo-stock-template.xlsx and .csv');
}
