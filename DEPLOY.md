# Putting Tillo on Cloudflare

Tillo runs on Cloudflare as a **Worker** (serves the pages and routes requests) plus one **Durable Object per shop**
(that shop's own SQLite database, plus the app's logic). It is free to start, and a database never "pauses".

Everything below was tested in Cloudflare's own local runtime (`npm run test:worker`). **Nothing has been deployed to a
real Cloudflare account yet**: that needs your login, so you do the first deploy.

## What you need

- A Cloudflare account (free): https://dash.cloudflare.com/sign-up
- For `fawlabs.in` or a subdomain of it: the domain's DNS managed by that Cloudflare account.
- Node 24 or newer on your computer, and this repo with `npm install` done.

## First deploy (about 10 minutes)

```bash
npx wrangler login          # opens your browser; sign in and allow
npx wrangler deploy         # builds and uploads; prints a *.workers.dev address
```

Then set a **setup code**, so that nobody but you can create the first admin account:

```bash
npx wrangler secret put SETUP_CODE      # type a long random code when asked
```

Then set the two keys for **two-factor sign-in** (both free; nothing is sent by SMS or email):

```bash
npx wrangler secret put AUTH_SECRET     # 32+ random characters. Encrypts authenticator secrets. KEEP A COPY.
npx wrangler secret put RECOVERY_KEY    # 24+ random characters. Optional, for a lost admin password (below).
```

Open the `*.workers.dev` address. The first-time setup screen asks for the setup code. After you create the shop and its
admin, the setup screen can never be used again. The admin is then asked to set up two-factor with an authenticator app
(Google Authenticator, Microsoft Authenticator or Authy) and is shown 10 one-time recovery codes.

**Keep `AUTH_SECRET` safe and never change it.** If it is lost or changed, authenticator codes stop working (recovery codes
still do, and an admin can reset someone's two-factor). If `AUTH_SECRET` is not set at all, two-factor is simply unavailable
and nobody is forced to use it, so you can never lock everyone out by forgetting it.

### Lost admin password or phone

If another admin exists, they use More → People → **Reset two-factor** or **Set password** for that person. If the only
admin is locked out, and you set `RECOVERY_KEY`, the operator can reset them from a terminal:

```bash
curl -X POST https://YOUR-ADDRESS/api/auth/recover -H 'content-type: application/json' \
  -d '{"key":"<RECOVERY_KEY>","username":"<admin username>","new_password":"<a temporary password>"}'
```

This clears that person's password, two-factor and sessions; they must choose a new password and set up two-factor again at
next sign-in. It allows 5 tries per 10 minutes and every use is written to the activity log. Without `RECOVERY_KEY` set,
the address does not exist.

## Use your own address

Cloudflare can attach a Worker to an address only if Cloudflare manages that domain's DNS. Two cases:

**If the domain is on Cloudflare**, add a route in `wrangler.jsonc` and deploy again:

```jsonc
"routes": [{ "pattern": "tillo.example.com", "custom_domain": true }]
```

**If the domain is on Vercel (this is the case for `fawlabs.in`)**, your site passes `/tillo` through to the Worker.
Add this to the `fawlabs.in` project and redeploy it. In `vercel.json`:

```json
{
  "rewrites": [
    { "source": "/tillo", "destination": "https://tillo.ud-ai-kumar-dev.workers.dev/tillo" },
    { "source": "/tillo/:path*", "destination": "https://tillo.ud-ai-kumar-dev.workers.dev/tillo/:path*" }
  ]
}
```

or, in a Next.js project's `next.config.js`:

```js
async rewrites() {
  return [
    { source: '/tillo', destination: 'https://tillo.ud-ai-kumar-dev.workers.dev/tillo' },
    { source: '/tillo/:path*', destination: 'https://tillo.ud-ai-kumar-dev.workers.dev/tillo/:path*' },
  ];
}
```

How Tillo copes with being behind another site:

- `BASE_PATH` is `/tillo` and `PUBLIC_HOST` is `fawlabs.in` (both in `wrangler.jsonc`).
- `/tillo` and `/tillo/` both show the app, with no redirect between them. Vercel strips trailing slashes, so a redirect on
  Tillo's side would loop forever.
- Tillo believes the `x-forwarded-host` header only when it says exactly `fawlabs.in`. It uses that to decide whether a
  request really came from a page on `fawlabs.in` (the protection against other websites acting as a signed-in user).
- The sign-in rate limit counts the visitor's own address from `x-forwarded-for`. If that header is missing it counts none,
  so the whole shop is never locked out together; the per-person lockout (5 wrong passwords) still applies.
- **Check after adding the rewrite:** open `fawlabs.in/tillo` and try to sign in. If you see "Request came from another site",
  Vercel is not passing `x-forwarded-host` through; tell me and I will adapt.
- Everything then travels through your Vercel project, so it counts against its bandwidth, and Vercel's free (Hobby) plan is
  for non-commercial use only. Check the plan before real customers rely on it.

If you would rather have no dependency on the Vercel site, put Tillo on its own domain that lives on Cloudflare.

## Camera scanning

The phone camera only works on https. Both options above are https, so scanning works there. It has not been tested on a
real iPhone yet: do that first thing after deploying.

## Before real customers

1. **Check password-hashing speed.** Cloudflare's free plan gives each request 10 ms of CPU. Hashing used about 7 ms in the
   local runtime, but real Cloudflare may differ. After deploying, sign in a few times; if you ever see error 1102 on
   sign-in, either lower `PBKDF2_ITERATIONS` in `wrangler.jsonc` (for example 60000) or move to the Workers Paid plan
   (US$5 a month minimum per account, per Cloudflare's pricing page) and raise it to 600000. Passwords upgrade by themselves at the next sign-in.
2. **Free-plan limits.** Durable Object SQLite on the free plan allows 100,000 rows written and 5 million rows read per day
   across the account, and 5 GB of storage. Measured locally, one bill writes about 12 rows and reads about 35, so roughly
   8,000 bills a day. Past that, writes fail until the next day (00:00 UTC), so move to the paid plan before you grow into it.
3. **Backups.** More → "Download a full backup" saves everything as one file (fetched in small parts, so it works for big shops too; supplier-bill photos are listed but not inside it, they stay in the database). Do it regularly until you automate it.
   Cloudflare can also rewind a shop's database to any moment in the last 30 days (point-in-time recovery, which does not work in the local test runtime). I have **not** built a restore button for it, so using it today means writing a few lines against Cloudflare's API; the downloaded backup file is the safer habit until that is built.
4. **Supplier-bill photos and big shops.** Photos are stored in the shop's database (1.5 MB each, 6 per bill; More shows the total). They count toward the 5 GB limit, and every photo upload writes one large row, so the free plan's 100,000 rows written a day is not a concern for them. Search keeps a trigram index (`items_fts`): creating an item writes a few more index rows than before. A 50,000-item import in one day will reach the free plan's write limit; spread it over days or use the paid plan. After deploying, the first request upgrades the live database (categories, style codes, SKUs, search words and index are made once; nothing about bills, prices or stock changes). Take a backup first.
5. **Watch it.** `npx wrangler tail` shows live errors. Observability is already switched on.

## The big import (50,000 items) and the plan

Measured in Cloudflare's local runtime: **6.9 database rows written per imported size**, so about **350,000 rows for 50,000 items**. The Free plan allows 100,000 a day. Choose before the day:
- **Workers Paid (US$5 a month minimum, per Cloudflare's pricing page): recommended for the import.** It includes 50 million rows written a month and far more CPU per request. Import in one go, then you may go back to Free if the shop's daily use is small (check the limits first).
- **Stay on Free:** Tillo imports up to 90,000 rows a day, pauses, and you press Resume the next day (about 4 days). Set More → Import from Excel → "Your Cloudflare plan" to say which you are on.
Keep the import chunk small on Free (100 rows; about 10 to 16 ms wall time each in the local runtime). Take a backup before importing; **Undo this import** is there if it goes wrong and nothing has been sold.

## First day with the printers (to do when they arrive)

1. **Label printer (TT426B, USB, Windows):** install its driver; set a custom paper size equal to the label (More → Print labels → Printing setup shows the steps); print the **alignment label**; if the border is cut off or shifted, change "Fine offset" in the profile; print the **test label** and scan it with the app's camera and with the scanner.
2. Measure the sticker (width, height, gap), note black mark or gap, ribbon type, and put them in the profile. Print one part of 20 before a part of 250.
3. If the LAN port takes raw jobs on 9100 and you want no print box: download a part **File** (.prn) and run `tools/print-bridge/bridge.mjs` on the PC (see its README). Never run it unless the first test label comes out right.
4. **Receipt printer (HS-KH80UL):** set the paper to the roll width in the driver; More → Print labels → "The receipt printer" → **Print a receipt test page**; check the ruler reaches both edges, the Telugu line, the QR (scan it), and that the cut lands below the cut mark. Try the cash drawer only if one is fitted.
5. **Scanner (HC-710B):** More → Scanner test, scan a label: it should say "takes this as a scan" and show what it ends with. If it sends no Enter, Tillo waits a moment; set an Enter suffix from the scanner's manual if you can.

## Many shops

Each shop is its own Durable Object, named by `tenantFor()` in `worker.mjs`. Today that returns one fixed name, so one
deployment serves one shop. To serve many shops from one deployment, return a name based on the request (for example the
subdomain, `acme.tillo.example` gives `acme`). Each name gets a separate, empty database, which is tested. What is still
missing for that is a sign-up page, a list of shops, billing and a way for you to see them all.

## Wrangler and `cf`

Wrangler prints a notice that Cloudflare now recommends a newer CLI called `cf`. Wrangler still works and is what this
project was built and tested with. You don't need `cf`.

## Settings (in `wrangler.jsonc`, or secrets)

| Name | Meaning |
|---|---|
| `BASE_PATH` | `""` for a domain or subdomain, `"/tillo"` for a path |
| `PUBLIC_HOST` | The public address, when another site (such as `fawlabs.in` on Vercel) passes requests through |
| `COOKIE_SECURE` | `"1"`: the sign-in cookie only travels over https |
| `TRUST_PROXY` | `"1"`: use Cloudflare's visitor address for sign-in rate limits |
| `PBKDF2_ITERATIONS` | Password hashing cost (see above) |
| `SETUP_CODE` (secret) | Needed once, to create the first admin |
| `AUTH_SECRET` (secret) | Encrypts authenticator secrets; turns two-factor on. Keep a copy, never change it |
| `RECOVERY_KEY` (secret) | Optional; 24+ characters; enables operator recovery of a locked-out admin |
| `TENANT_ID` | Name of the shop this deployment serves (default `main`) |

## Trying it on your computer

```bash
cp .dev.vars.example .dev.vars
npm run dev:cloudflare       # the same Cloudflare runtime, on http://localhost:8787
```
