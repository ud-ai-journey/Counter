// Sends Tillo's print files to a label or receipt printer, with no browser dialog in between.
//   node tools/print-bridge/bridge.mjs --watch "C:\Users\You\Downloads" --label 192.168.1.50:9100 --receipt 192.168.1.60:9100
//   node tools/print-bridge/bridge.mjs --watch ~/Downloads --label \\localhost\LabelPrinter      (a shared Windows printer)
// In Tillo: Print labels → "File" on a part (or Printing setup → test file). The browser saves it to Downloads; this script sees it, checks it is
// exactly what Tillo makes (validate.mjs), sends it to the printer, and renames it ".sent". It does not listen on any network port, so nothing else
// on the network or in a web page can talk to it. NOT yet tried on the real printers.
import { readdirSync, readFileSync, renameSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import net from 'node:net';
import { validate, kindOf } from './validate.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const dir = args.watch;
if (!dir || (!args.label && !args.receipt)) { console.log('Use: node bridge.mjs --watch <folder> [--label host:9100 | \\\\computer\\printer] [--receipt host:9100 | \\\\computer\\printer]'); process.exit(1); }

export function send(target, bytes) {
  return new Promise((resolve, reject) => {
    if (/^[\w.-]+:\d+$/.test(target)) { const [host, port] = target.split(':'); const s = net.connect({ host, port: Number(port), timeout: 8000 }, () => s.end(Buffer.from(bytes))); s.on('close', resolve); s.on('error', reject); s.on('timeout', () => { s.destroy(); reject(new Error('The printer did not answer')); }); }
    else { try { appendFileSync(target, Buffer.from(bytes)); resolve(); } catch (e) { reject(e); } } // a shared Windows printer or a device file
  });
}
async function sweep() {
  for (const name of readdirSync(dir)) {
    const kind = kindOf(name); if (!kind) continue;
    const file = join(dir, name), age = Date.now() - statSync(file).mtimeMs; if (age < 1500) continue;      // still being saved
    const bytes = new Uint8Array(readFileSync(file)), why = validate(name, bytes);
    if (why) { console.log(`Refused ${name}: ${why}`); renameSync(file, file + '.refused'); continue; }
    const target = kind === 'tspl' ? args.label : args.receipt;
    if (!target) { console.log(`No ${kind === 'tspl' ? 'label' : 'receipt'} printer set for ${name}`); continue; }
    try { await send(target, bytes); renameSync(file, file + '.sent'); console.log(`Sent ${name} (${bytes.length} bytes) to ${target}`); }
    catch (e) { console.log(`Could not send ${name}: ${e.message}`); }
  }
}
if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) { console.log(`Watching ${dir} ...`); setInterval(() => sweep().catch((e) => console.log(e.message)), 1500); }
