# Tillo

Billing, stock and stitching-order software for boutiques. Works on a phone: scan a barcode with the camera,
see the item and price, bill it, and send the invoice on WhatsApp. Built for Indian shops (GST, ₹, April–March
financial year, CGST/SGST or IGST).

## Run it

Needs Node 24 or newer. There is nothing to install for the app itself.

```bash
npm start            # http://localhost:3000   (PORT=3200 npm start to use another port)
npm test             # runs every test
npm run backup       # safe copy of the database into data/backups (keeps the newest 30)
```

The first time you open it, it asks you to set up the shop and create the admin account.
Data lives in `data/shop.db` (not committed). To start again from nothing, stop the app and delete the `data` folder.

On an iPhone on the same Wi-Fi, open `http://<your-computer's-address>:3000`. Typed barcodes and billing work there;
**the camera only works on https**, so scanning needs the hosted version.

## Who can do what

| | Admin | Biller |
|---|---|---|
| Bill, look up items, find customers, take payments | ✓ | ✓ |
| Stitching orders: create, update, deliver | ✓ | ✓ |
| Returns and exchanges inside the return period | ✓ | ✓ |
| Returns after the return period | ✓ | |
| Cancel a bill, an order or a supplier bill | ✓ | |
| Add products, change prices and stock, print labels | ✓ | |
| See what the shop paid for goods | ✓ | |
| Suppliers, purchases, reports, GST summary, CSV downloads | ✓ | |
| Shop settings and look and feel | ✓ | |
| Add people, reset passwords, see the activity log | ✓ | |

The server enforces this. Every route is listed in `server.mjs` with who may use it; a route that is not listed does not exist.
A test walks that table and checks each route for each kind of user.

## Settings you can change (environment variables)

| Name | Meaning |
|---|---|
| `PORT` | Port to listen on (default 3000) |
| `BASE_PATH` | Where the app lives on its domain, e.g. `/tillo` for `fawlabs.in/tillo`. Leave empty to serve from the root. |
| `SETUP_CODE` | If set, the first-time setup form needs this code. **Set it on any server reachable from the internet**, otherwise the first visitor becomes the admin. |
| `COOKIE_SECURE=1` | Mark the sign-in cookie https-only. Set it when served over https. |
| `TRUST_PROXY=1` | Use the client address sent by a proxy (Cloudflare) for sign-in rate limits. Only set this behind a proxy you trust. |
| `DB_FILE` | Database path for `npm run backup` (default `data/shop.db`) |

## Look and feel

Eight themes (Tillo's own deep green is the default) and an optional own brand colour, set per shop under More → Look and feel. All colours come from CSS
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
  five minutes; 30 sign-in attempts per ten minutes per device address.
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

- Hosting on Cloudflare (needs the data layer moved from SQLite to Cloudflare D1, and a deploy account).
- Spending a customer's advance or store credit as a payment at the counter (it is tracked and shown, but only settles in the ledger).
- A discount limit for billers; a "sales by person" report; profit report.
- Proper forms instead of pop-up prompts for a few actions (cancel reasons, supplier payment, stock change).
- Camera scanning has not been tested on a real iPhone.
