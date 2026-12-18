// Cloudflare entry point.
//   Worker      : answers every request first. Pages, scripts and images are served here (no database needed).
//   ShopDO      : one Durable Object per shop. It owns that shop's SQLite database and runs the whole app for it,
//                 so one shop's data can never be reached from another shop's object.
import { DurableObject } from 'cloudflare:workers';
import { createApp, serveStatic, stripBase, cleanBase } from './app.mjs';
import { configureAuth } from './auth.mjs';
import { migrate } from './dbcore.mjs';
import { DoDb } from './db-do.mjs';

export class ShopDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = new DoDb(ctx.storage);
    configureAuth({ iterations: env.PBKDF2_ITERATIONS });
    ctx.blockConcurrencyWhile(async () => { migrate(this.db); }); // create or upgrade the tables before the first request
    this.app = createApp(this.db, { env });
  }

  fetch(request) {
    return this.app.handle(request, { ip: request.headers.get('cf-connecting-ip') ?? '' });
  }
}

// Which shop is this request for? Today every request belongs to one shop. To serve many shops from one deployment,
// return a different name here (for example from the subdomain: acme.tillo.example gives "acme"); each name gets its own database.
export function tenantFor(request, env) {
  return String(env.TENANT_ID || 'main');
}

const assetReader = (env) => async (rel) => {
  const r = await env.ASSETS.fetch(new Request('http://assets' + rel));
  return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const base = cleanBase(env.BASE_PATH);
    const s = stripBase(url, base);
    if (s.redirect) return s.redirect;
    if (s.path.startsWith('/api/') || s.path === '/manifest.webmanifest') {
      return env.SHOP.get(env.SHOP.idFromName(tenantFor(request, env))).fetch(request);
    }
    return serveStatic(url, { base, readAsset: assetReader(env) });
  },
};
