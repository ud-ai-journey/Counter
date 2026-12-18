# Tillo

Billing, stock and stitching-order software for boutiques. Works on a phone: scan a barcode with the camera,
see the item and price, bill it, and send the invoice on WhatsApp. Built for Indian shops (GST, ₹, April–March
financial year, CGST/SGST or IGST).

## Run it

Needs Node 24 or newer. Running the app needs nothing installed; `npm install` adds Cloudflare's tools, which only the Cloudflare tests and deploy use.

```bash
npm start            # http://localhost:3000   (PORT=3200 npm start to use another port)
npm test             # the unit and HTTP tests (fast)
npm run test:worker  # the same app inside Cloudflare's own runtime (slower, needs no account)
npm run dev:cloudflare  # run it the way it will run on Cloudflare, on http://localhost:8787
npm run backup       # safe copy of the database into data/backups (keeps the newest 30)
```

The first time you open it, it asks you to set up the shop and create the admin account.
Data lives in `data/shop.db` (not committed). To start again from nothing, stop the app and delete the `data` folder.

On an iPhone on the same Wi-Fi, open `http://<your-computer's-address>:3000`. Typed barcodes and billing work there;
**the camera only works on https**, so scanning needs the hosted version.

## Where it runs

- **On your computer and in tests:** Node with its built-in SQLite (`server.mjs`, `db.mjs`).
- **On Cloudflare:** a Worker plus one Durable Object per shop, each with its own SQLite database (`worker.mjs`, `db-do.mjs`).
  See [DEPLOY.md](DEPLOY.md). The billing logic is identical in both: one scripted day in a shop is run against both and must give the same hand-worked numbers.
- `app.mjs` is the app itself (routes, permissions, sign-in). It speaks standard web requests, so it does not care which of the two it is in.

## Who can do what

| | Admin | Biller |
|---|---|---|
| Bill, look up items, find customers, take payments | ✓ | ✓ |
| Stitching orders: create, update, deliver | ✓ | ✓ |
| Returns and exchanges inside the return period | ✓ | ✓, up to the refund limits below |
| Give a discount on a bill or a delivered order | ✓ | ✓, up to the discount limit below |
| Returns after the return period | ✓ | |
| Cancel a bill, an order or a supplier bill | ✓ | |
| Add products, change prices and stock, print labels | ✓ | |
| See what the shop paid for goods | ✓ | |
| Suppliers, purchases, reports, GST summary, CSV downloads | ✓ | |
| **Home** (today at a glance, needs-attention list, sales by person) | ✓ | |
| Shop settings and look and feel | ✓ | |
| Add people, reset passwords, see the activity log | ✓ | |

**Biller limits** (More → Shop details → "What billers may do"; the server enforces them, and admins are never limited):
- *Discount:* at most a percentage of the bill (default 10%). Over it, the bill is refused and nothing is saved.
- *Money handed back:* at most an amount per return or exchange (default ₹2,000) and per biller per day (default ₹10,000, counted from midnight India time). Cash, UPI and card are added together, so splitting a refund across methods does not get round it. Credit left on the customer's account is not counted, as no money leaves.
- A blocked attempt is written to the activity log with the person's name. For more than a limit allows, the admin does it signed in on their own phone. There is no way to approve from the biller's phone.
- *Lowest prices for work:* the owner lists a lowest price per kind of work and garment (or "Any" garment). A biller can charge that much or more when taking a stitching, embroidery, alteration or other order, never less. A garment listed on its own wins over "Any". Billers see their lowest price on the order form; a refused order saves nothing. With no lowest prices listed, billers can charge any price, and the settings screen says so.
- Billers cannot pick a GST rate for work (it is always the shop's rate), and nobody can bill work or an order's advance by a hand-made request to the bill route: work is billed only by delivering its order.
- *Not covered:* the lowest price is the one control on what a biller charges for work; there is no cap per day, and an admin's own prices are never checked.

The server enforces this. Every route is listed in `server.mjs` with who may use it; a route that is not listed does not exist.
A test walks that table and checks each route for each kind of user.

## Profit report (admin only)

More → Reports → "Profit on goods", and a download ("Profit on goods") for your accountant.

- **Gross profit on goods = sales before GST − what the goods cost (before GST).** Discounts lower it. Cancelled bills are left out.
- **Cost** is what the shop last paid for the item when it was sold (from the supplier bill), kept on the bill line. A later, dearer supplier bill changes new sales only, never old profit. Bills made before this was added use today's cost and say so.
- **Returns:** goods that go back on the shelf take their cost back; a *damaged* return keeps its cost, which is shown as "cost lost". A return counts on the day it is made.
- **Goods with no cost recorded** (never entered on a supplier bill) are **not** counted in the profit, and the screen says how much sales that is. Otherwise they would look like 100% profit.
- **Stitching and embroidery** are shown as income only. Tailor and material costs are not recorded, so no profit is claimed for them.
- This is *gross* profit: it does not subtract rent, salaries, electricity or other expenses, and it is not an accounting profit and loss.

## Settings you can change (environment variables)

| Name | Meaning |
|---|---|
| `PORT` | Port to listen on (default 3000) |
| `BASE_PATH` | Where the app lives on its domain, e.g. `/tillo` for `fawlabs.in/tillo`. Leave empty to serve from the root. |
| `PUBLIC_HOST` | Set when another site passes requests through to this app (fawlabs.in on Vercel): the address visitors really use. See DEPLOY.md. |
| `SETUP_CODE` | If set, the first-time setup form needs this code. **Set it on any server reachable from the internet**, otherwise the first visitor becomes the admin. |
| `COOKIE_SECURE=1` | Mark the sign-in cookie https-only. Set it when served over https. |
| `TRUST_PROXY=1` | Use the client address sent by a proxy (Cloudflare) for sign-in rate limits. Only set this behind a proxy you trust. |
| `DB_FILE` | Database path for `npm run backup` (default `data/shop.db`) |

## Landing page

`public/welcome.html` is Tillo's own page for people who have not used it yet: what it does, how it works (with screenshots of the real app),
how to set up a shop, who can do what, and common questions. It is plain HTML and CSS with no scripts (its headings use the open-licence Plus Jakarta Sans font, shipped in `public/fonts/` with its licence), and it is served at
`/welcome` (so `fawlabs.in/tillo/welcome`). The sign-in and set-up screens link to it. Its screenshots are in `public/brand/shots/`
(taken from a demo shop, never a real customer's); retake them when the screens change.

## Look and feel

Eight themes (Tillo's own deep green, lime and teal is the default) and an optional own brand colour, set per shop under More → Look and feel. All colours come from CSS
variables set in `public/theme.js`; adding a theme is one entry there and one line in `billing.mjs`
(a test fails if the two lists disagree, or if any theme has text that is hard to read).
The home-screen name and colour follow the shop (`/manifest.webmanifest`).

## Money and tax rules (so nobody has to guess)

- Money is stored as whole **paise**, never as decimals.
- Shelf prices include GST. Tax is split out per line; odd paise go to SGST.
- Invoice numbers run `PREFIX/26-27/00001`, in order within each financial year. Bills are never edited, only cancelled
  (and not once they have a return). Returns make credit notes `CN/26-27/00001`.
- GST rates and the stitching service rate/SAC are **placeholders until an accountant confirms them.** The GST
  summary is a working summary, not a GST return.

## Security notes

- Passwords: PBKDF2-SHA256 with a random salt per password; minimum 8 characters; five wrong tries lock that account for
  five minutes, and each repeat lock doubles (up to 6 hours); 30 sign-in attempts per ten minutes per device address.
- Two-factor (free, authenticator app, RFC 6238): admins must set it up by default (More → Security lets an owner require
  it of everyone, never switch it off). The server enforces it, not just the screen. A code can be used once. Secrets are
  AES-256-GCM encrypted with `AUTH_SECRET` (locally `data/auth.key`, created automatically). 10 recovery codes are stored
  only as hashes. Backups never contain secrets. Lost phone: another admin resets it, or the operator uses `RECOVERY_KEY`.
- Sessions: a random token in an HttpOnly, SameSite cookie; only a hash of the token is stored; 30 days of use, extended
  each day; switching someone off, or changing their password, signs them out everywhere.
- Writes must be JSON from the same site (blocks other websites acting as a signed-in user).
- The activity log records sign-ins, failed sign-ins, who changed prices/stock/settings, cancellations, late returns,
  supplier payments, downloads and changes to people. It never records passwords.
- Invoice and credit-note links (sent on WhatsApp) work without signing in, by design; each link is an unguessable
  token for that one document.
- Known limits: the page security policy still allows inline scripts (the printable pages use them); sign-in throttling
  by device address is held in memory and resets when the app restarts.

## Not done yet

- The first real deploy to Cloudflare (needs your login; see [DEPLOY.md](DEPLOY.md)). Everything is tested in Cloudflare's local runtime, not yet on the live service.
- Many shops from one deployment: each shop already gets its own database, but there is no sign-up page, shop list or billing yet.
- Spending a customer's advance or store credit as a payment at the counter (it is tracked and shown, but only settles in the ledger).
- A discount limit for billers; a profit report.
- Proper forms instead of pop-up prompts for a few actions (cancel reasons, supplier payment, stock change).
- Camera scanning has not been tested on a real iPhone.
