// A tiny way to drive a real Chrome from a test: start it, open a page, run code in it, wait for things.
// Uses the DevTools protocol over the WebSocket that Node already has. No extra packages. Tests that need it skip themselves when Chrome is not installed.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
export const chromePath = () => CANDIDATES.find((p) => existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome() {
  const exe = chromePath();
  if (!exe) throw new Error('Chrome is not installed');
  const dir = mkdtempSync(join(tmpdir(), 'tillo-chrome-'));
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try { port = Number(readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { /* not written yet */ }
  }
  if (!port) { proc.kill(); throw new Error('Chrome did not start'); }
  const close = async () => { proc.kill(); await new Promise((r) => { proc.once('exit', r); setTimeout(r, 1500); }); try { rmSync(dir, { recursive: true, force: true }); } catch { /* still closing */ } };
  const newPage = async () => {
    const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    return new Page(ws, t.id, port);
  };
  return { newPage, close };
}

export class Page {
  constructor(ws, id, port) {
    this.ws = ws; this.id = id; this.port = port; this.n = 0; this.waiting = new Map(); this.logs = [];
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.waiting.has(msg.id)) { const { res, rej } = this.waiting.get(msg.id); this.waiting.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
      else if (msg.method === 'Runtime.exceptionThrown') this.logs.push('exception: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
      else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') this.logs.push('console.error: ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
    };
  }
  send(method, params = {}) { const id = ++this.n; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => this.waiting.set(id, { res, rej })); }
  async init({ width = 390, height = 844 } = {}) {
    await this.send('Page.enable'); await this.send('Runtime.enable'); await this.send('Network.enable');
    await this.viewport(width, height);
    return this;
  }
  viewport(width, height) { return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true }); }
  // Pretend the app was started from the home screen (no browser bar), as an installed app is.
  standalone() { return this.send('Emulation.setEmulatedMedia', { features: [{ name: 'display-mode', value: 'standalone' }] }); }
  // choose a file in a file box, as if the person had picked it
  async setFiles(selector, files) { const { root } = await this.send('DOM.getDocument'); const { nodeId } = await this.send('DOM.querySelector', { nodeId: root.nodeId, selector }); await this.send('DOM.setFileInputFiles', { nodeId, files }); }
  // real key presses, `gap` ms apart (a scanner is about 5 ms, a person over 100); `end` is a key like Enter pressed after
  async keys(text, { gap = 5, end = null } = {}) {
    const press = async (key, text) => { await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text, unmodifiedText: text }); await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key }); };
    for (const ch of text) { await press(ch, ch); if (gap) await new Promise((r) => setTimeout(r, gap)); }
    if (end) await press(end, end === 'Enter' ? '\r' : undefined);
  }
  cookie(name, value, url) { return this.send('Network.setCookie', { name, value, url }); }
  async goto(url) { const loaded = this.once('Page.loadEventFired'); await this.send('Page.navigate', { url }); await loaded; }
  once(event) { return new Promise((res) => { const prev = this.ws.onmessage; this.ws.onmessage = (m) => { prev(m); const d = JSON.parse(m.data); if (d.method === event) { this.ws.onmessage = prev; res(d.params); } }; }); }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('in page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async waitFor(expr, what = expr, ms = 10000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { try { if (await this.eval(expr)) return true; } catch { /* page still loading */ } await sleep(50); }
    throw new Error('timed out waiting for ' + what);
  }
  async close() { try { await fetch(`http://127.0.0.1:${this.port}/json/close/${this.id}`); } catch { /* gone */ } try { this.ws.close(); } catch { /* gone */ } }
}
