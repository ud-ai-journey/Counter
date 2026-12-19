import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';
import { createApp, cleanBase, createApi, MAX_UPLOAD } from './app.mjs';

export { cleanBase, createApi };

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const readAsset = async (rel) => { try { return new Uint8Array(await readFile(join(root, rel))); } catch (e) { if (e.code === 'ENOENT' || e.code === 'EISDIR') return null; throw e; } };
const FORWARD = ['cookie', 'origin', 'content-type', 'content-length', 'x-forwarded-proto', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'cf-connecting-ip', 'user-agent'];

// Local server: turns Node's request into a standard Request, runs the app, and writes the Response back.
export function createServer(db, options = {}) {
  const app = createApp(db, { env: process.env, readAsset, ...options });
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size <= MAX_UPLOAD + 1) chunks.push(c); } // an oversized body is read and thrown away, never kept (the app then refuses anything over its own limit for that route)
      const headers = new Headers();
      for (const h of FORWARD) if (req.headers[h]) headers.set(h, String(req.headers[h]));
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks);
      const request = new Request(`http://${req.headers.host ?? 'localhost'}${req.url}`, { method: req.method, headers, body });
      const response = await app.handle(request, { ip: req.socket.remoteAddress });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"error":"Something went wrong on the server"}');
    }
  });
  server.routes = app.routes;
  return server;
}

// For running on your own computer: the key that encrypts authenticator secrets is made once and kept in data/auth.key
// (never committed). On a real server, set the AUTH_SECRET setting instead.
function localAuthSecret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  const file = 'data/auth.key';
  mkdirSync('data', { recursive: true });
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(file, 'utf8').trim();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  const base = cleanBase(process.env.BASE_PATH);
  createServer(openDb(), { authSecret: localAuthSecret() }).listen(port, '0.0.0.0', () => console.log(`Tillo on http://localhost:${port}${base}/`));
}
