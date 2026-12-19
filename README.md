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
| Returns and exchanges inside the return period | ✓ | ✓ |
| Give a discount on a bill or a delivered order | ✓ | ✓ |
| Returns after the return period | ✓ | |
| Cancel a bill, an order or a supplier bill | ✓ | |
| Add products, change prices and stock, print labels | ✓ | |
| See what the shop paid for goods | ✓ | |
| Suppliers, purchases, reports, GST summary, CSV downloads | ✓ | |
| **Home** (today at a glance, needs-attention list, sales by person) | ✓ | |
| Shop settings and look and feel | ✓ | |
| Add people, reset passwords, see the activity log | ✓ | |

**Money rules.** Discounts and refunds are the shop's own choice, so billers are not limited on either (a discount can never be more than the bill, and a refund never more than the credit owed). The activity log records who made each bill and return, and the Home screen shows sales by person, so the owner can look. Two protections need no setup: billers cannot pick a GST rate for work (it is always the shop's rate), and nobody can bill work or an order's advance by a hand-made request to the bill route: work is billed only by delivering its order.

The server enforces this. Every route is listed in `server.mjs` with who may use it; a route that is not listed does not exist.
A test walks that table and checks each route for each kind of user.

## Shop logo (admin uploads it)

More → Shop details → "Your logo". Pick a PNG or JPEG from the phone; it is shrunk on the phone (to at most 480 pixels) before it is sent. It then shows on invoices and credit notes (including the WhatsApp links customers open), on the sign-in screen, and at the top of the app. "Remove logo" takes it off again.

- Only an admin can change it. Anyone can see it, because customers open invoices without signing in.
- The server checks the file for real, not just its name: the start and end bytes of a PNG or JPEG, its size in pixels (at most 2000 a side) and its size in bytes (at most 180 KB). SVG, GIF and anything else is refused, since an SVG can carry scripts. It is served back as a fixed picture type, so it can never run as a page.
- It is kept in the shop's settings, so it is in the normal backup file. It is left out of the ordinary settings the pages read, so it does not slow every screen down.
- The icon on the phone's home screen is not changed by this (it follows the theme colour).

## Guides for shop owners (English and Telugu)

Public pages, no sign-in needed (also linked under the sign-in form): `/guide` and `/guide-te` (the full guide, 14 parts with screenshots), `/features` and `/features-te` (a one-page sheet of what the app does). Each page has a **Download the PDF** button, and the four PDFs are in `public/download/` ready to send on WhatsApp. They include a QR code for `fawlabs.in/tillo`.

- The words live in one file, `tools/guide-content.mjs`, with English and Telugu side by side. **Edit that file, never the HTML.** Then run `node tools/build-guides.mjs` (rebuilds the four pages and the QR) and `sh tools/make-pdfs.sh` (reprints the PDFs with Chrome; needs Google Chrome on the Mac).
- Screenshots are in `public/guide-img/` (taken from a demo shop on a phone-size screen). If a screen changes, retake its picture. `node tools/take-guide-shots.mjs [names]` retakes them from a throw-away demo shop with made-up data on this computer (it never touches a real shop); then `node tools/build-guides.mjs` and `sh tools/make-pdfs.sh`.
- **The QR code** (`public/guide-qr.svg`, made by `tools/qr.mjs`) carries the Tillo mark in the middle. It uses the highest error-correction level, and the logo covers about 6% of the code (a code can lose 30% and still scan). A test decodes it with the logo area blanked out.
- **Link previews:** every public page has Open Graph tags so a pasted link shows a picture, title and text in WhatsApp and similar apps. The pictures (1200 x 630, English and Telugu) are in `public/og/`; remake them with `sh tools/make-og.sh` (Chrome and macOS needed). Tags use full `https://fawlabs.in/tillo/...` addresses, as WhatsApp requires. **Invoice and credit-note links** show the shop's own preview instead: the shop's name, the document number, the total (or "cancelled") and, if the shop uploaded one, its logo as the picture (no picture if there is no logo, so the shop's invoice never advertises anyone else). The server fills these tags in when the link is opened (`preview.mjs`; on Cloudflare the Worker asks the shop's object for the document), because WhatsApp does not run a page's scripts. They use only what the link already shows to its holder. A wrong link gets no preview and tells nothing about any shop. These pages are also marked "do not index" (a tag and an `X-Robots-Tag` header), so search engines never list them, and are never cached (`no-store`). Addresses in the tags are the public ones (`fawlabs.in/tillo/...`) when the request came through the front site, otherwise the server's own.
- Tests (`test/guide.test.mjs`) fail if: English and Telugu drift apart, a button name in bold is not in the app, a page is out of date with the content file, a page loads anything from outside, a picture is missing or unused, the QR is not the sign-in address, or a PDF is missing. The app's screens stay in English; the Telugu guide keeps the button names in English and translates the explanation.
- The Telugu was written carefully but should be read once by a native Telugu speaker before wide use.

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

## Going back (installed home-screen app)

The installed app has no browser back button or address bar, so the app keeps its own screen history (`public/nav.js`). Every screen change adds a history entry, so the Android back button, the iPhone edge-swipe and the **Back** bar at the top of every screen that is not a bottom tab all do the same thing: return to the screen you came from. At the first screen (Home for admins, Bill for billers) Back leaves the app as normal. A reload keeps the screen you were on; the camera screen and the success screens fall back to their parent if their details are gone.

- Things that were small links ("Print labels", "View invoice") are now **success screens** after saving a product, bill, order, return, delivery or supplier bill: a summary, then big buttons.
- Invoice, credit note, job sheet and label pages open in the same window with a **Back / Print** bar (`public/pagebar.js`). An invoice link opened from WhatsApp never shows the bar: only links the app builds carry `?from=app`. Only addresses outside the app (WhatsApp, fawlabs.in) open in a new window.
- Tests: `test/browser-nav.test.mjs` drives a real Chrome (set `CHROME_PATH` if it is not in the usual place; the tests skip without Chrome).

## Catalogue: categories, style codes, SKUs, sizes

- **Categories** are a list the admin manages (More → Categories): add, rename (the products follow), hide, reorder, and a default HSN. The first time a shop gets this, the categories it had typed become the list and the usual boutique categories are added. `products.category` keeps the name as text, so reports do not change.
- **Style code** (per product, e.g. `KUR-0012`) is suggested from the category's letters and the next number; **SKU** (per size and colour, e.g. `KUR-0012-M-BLU`) is built from it. Both are unique and editable by the admin; old items got one when the shop was upgraded. The 8-digit barcode is still what is scanned.
- **Add product** takes sizes (and colours) typed with commas and shows one row per size with its own price, quantity and SKU. Each row gets its own barcode. A row holding "M, L, Free" is refused by the server.

## Stock at scale

- `GET /api/stock` is one card per product, 40 at a time, with `q`, `category`, `status` (`in`, `low`, `out`), `sort` and `offset`; `GET /api/stock/:id` gives its sizes; `GET /api/items` is the one-page-at-a-time item list used by pickers (never more than 100 rows).
- **Search** uses `items.search` (lower-case name, category, style code, size, colour, barcode, SKU) with an SQLite FTS5 *trigram* index (`items_fts`), kept in step by triggers. Any 3 letters inside a word match. One or two letter words match a size or colour exactly ("M", "XL"), or the start of a word once a longer word is given ("kurti 07"). FTS5 with the trigram tokenizer was checked on Node's SQLite and in Cloudflare's local runtime (workerd); it is not separately verified on the live Cloudflare service.
- **Low** means a many-of-the-same size with 1 to 3 left (`LOW_STOCK` in `stock.mjs`). Labels: "select all shown" stops at 300; one print job at 1,000 labels.
- Try a big shop: `node tools/seed-large.mjs data/scratch-large.db` (50,000 items), `node tools/measure-large.mjs`, and `TILLO_BIG=1 node --test e2e/worker.test.mjs` for the Cloudflare runtime.
- The backup is fetched in slices of about 80 KB (`/api/backup-parts`, `/api/backup-part`) and put together on the phone; `/api/backup.json` still works for small shops and refuses big ones.

## GST rules and prices (More → Tax and prices)

Nothing is switched on by default: every existing product keeps its fixed rate and all work keeps the one rate it had.
- **Price steps** (`gst_rules`, `gst_slabs`): "up to ₹2,500 a piece: 5%, above: 18%". The rate comes from the item's **shelf price (with GST, before any bill discount)**, so different sizes of one product can have different rates. A shop-wide default and a different rule per category are possible; a product can be set to a fixed rate instead. The clothes template (5% up to ₹2,500, 18% above) is from CBIC Notification 9/2025-Central Tax (Rate) dated 17 Sep 2025, in force from 22 Sep 2025 (HS 61 and 62); the screen says to ask the accountant.
- **Work**: GST % and SAC code per kind (stitching, embroidery, alteration, other) in `service_rates`.
- Every bill line keeps the rate and HSN/SAC it was made with, so changing a rule never changes an old invoice. Rounding and discount sharing are unchanged (`money.mjs`).
- Admin only: change all sizes of a product (`POST /api/products/:id/prices`) and raise or lower a category by a percentage (`POST /api/categories/:id/raise-prices`).

## Photos of supplier bills

Buy → "Add a photo of the supplier's bill" (up to 6 photos or PDFs per bill, from camera or gallery); later from Dues → I owe suppliers, the 📎 button opens, downloads, removes or adds. The phone shrinks each photo first (longest side about 1600 px, JPEG, under about 500 KB).
- Stored inside the shop's own database (`purchase_files`), not a paid service. The server checks the real file signature (JPEG, PNG, WebP or `%PDF-`; never SVG or HTML), 1.5 MB per file (a Cloudflare row is 2 MB at most), 6 per bill, and serves it back with a type chosen from what it checked, `nosniff` and `private, no-store`, to signed-in admins only (`GET /api/purchases/:id/files/:fileId`).
- Only this upload route accepts a body over 1 MB (`MAX_UPLOAD`, 2.2 MB); it still must be JSON from the same site. Uploads and removals are in the Activity log. Cancelling a supplier bill keeps its photos.
- The JSON backup lists the photos without their bytes (it would be huge); the database copy made by `npm run backup` includes them. More shows the storage they use.
- **Growth path:** if receipts ever outgrow the 5 GB database limit, move the bytes to Cloudflare R2 and keep `purchase_files` as the index. Not built.

## Bulk import from Excel (More → Import from Excel)

For a shop that arrives with tens of thousands of items. The admin downloads the **template** (`public/tillo-stock-template.xlsx` and `.csv`, or the button on the screen, which puts the shop's own categories in the dropdown), fills one row per size and colour, and chooses the file.

- **Columns** (the importer and the template read the same list, `HEADERS` in `public/importcheck.js`; a test fails if they drift): Style code, Product name, Category, Stock type (Many / One piece), Size, Colour, Price with GST, Price before GST, GST %, HSN, Cost price (before GST), Opening stock, Barcode, SKU. Sheets: Stock (3 example rows, skipped on import), Instructions, Categories (feeds the dropdown), Telugu notes (**needs a native-speaker check**).
- **Parsed in the browser**, in a worker (`public/import-worker.js`): `.xlsx` through our own small reader (`public/xlsx.js`) on top of **fflate 0.8.4 (MIT licence, `public/vendor/fflate.min.js`)**, and `.csv` (UTF-8 with or without BOM, commas, semicolons or tabs). Prices like `₹1,299` or `1,29,900` are understood. Nothing is guessed: an ambiguous cell becomes a flagged row.
- **Preview before saving:** counts (products, sizes, pieces, value), the first 20 rows, and every problem with the **row number, column and a plain reason** ("Row 482: Price is missing"; "Category 'Kurtis' is not in your list: did you mean Kurti?"). Barcodes, SKUs and style codes already in the shop are checked 5,000 at a time. Unknown categories can be created from the preview. "Download the error report" gives the failed rows with a Why column as Excel.
- **Chunked, resumable import:** rows go to the server in chunks (100 rows on the Free plan, 250 on Paid; `import_batches`, `import_chunks`), each chunk in one transaction and safe to send twice. Chunks never split a product. The server checks every row again. If the phone sleeps, open Import from Excel and **Resume** with the same file. **Undo this import** removes the batch in steps, but only if nothing from it was sold, returned, bought against or changed by hand.
- **Barcodes:** a shop's own barcode (4 to 20 letters/digits) is kept; the rest get consecutive 8-digit numbers from the shop's counter, skipping any number already used. No stock-movement row is written per item: the batch keeps one opening-stock total (`import_batches.opening_units`).
- **Writes (Cloudflare free plan = 100,000 rows written a day, index entries count):** measured **6.9 database rows written per imported size** (344,666 for 49,996 sizes, products and every index entry included). So 50,000 items is about 350,000 writes: **about 4 days on the Free plan** (Tillo imports up to 90,000 a day, pauses, and resumes), or one afternoon on Paid. The screen shows "This import writes about N database rows" and has a setting "My Cloudflare plan: Free / Paid". **Recommendation: move the Worker to the Workers Paid plan (US$5 a month minimum) before the big import.** It is the owner's decision and a cost.
- Make a test file and measure: `node tools/make-large-import.mjs` then `node tools/measure-import.mjs` (Node), and `TILLO_BIG=1 node --test --test-name-pattern="50,000-row" e2e/worker.test.mjs` (Cloudflare runtime).
- **Changing prices and stock later:** "Export stock to Excel" gives the same columns with barcode and SKU; "Update prices and stock from Excel" matches rows by barcode, then SKU, shows exactly what will change, never creates items, writes stock changes as movements "Excel update" and one Activity-log line.

## Barcodes

Code 128 (subset C for digits, B for letters) encoded by our own `public/barcode.js` into **bar widths in whole printer dots** with a quiet zone of at least 10 modules, never scaled. A shop's own valid EAN-13 numbers are printed as EAN-13. The Code 128 table is tested against the table inside ZXing (the reader the camera uses), and drawn codes are read back by ZXing in the tests. "Download barcodes (Excel)" is on every import and on the Stock screen (for the current search and filters).

## Printing labels and receipts

**More → Print labels.** A **printer profile** holds everything machine-specific (DPI 203/300, label size, gap or black mark or continuous, labels across, margins, fine offsets, rotation, darkness, speed, widest print width, a connection note); defaults are the Buvvas TT426B at 203 DPI. A **label design** chooses what goes on (shop name, logo, product name, size and colour, SKU, price with optional frame/shade/solid box, barcode, border), with a preview drawn at the printer's real dots, in pure black and white (what a thermal head can do), and warnings (bars under 2 dots, text too long, too tall, wider than the printer, too much black). Four ready designs work with no setup.
- **Path A, through the printer's Windows driver:** exact-size pages, every label a picture of dots/DPI inches, 100% scale, no margins. Printing setup has the 5-step checklist, a **test label**, an **alignment label** (edges, millimetre rulers, crosshair, barcode, Telugu) and the list of things to measure on the real machines.
- **Path B, raw TSPL** (`TilloLabels.tspl`): SIZE, GAP/BLINE, DIRECTION, REFERENCE, DENSITY, SPEED, CLS, BITMAP (text, logo, Telugu), BAR/BOX, native BARCODE, PRINT. Downloaded as a `.prn` per part. `tools/print-bridge/` can send it to the printer: it **watches a folder** instead of listening on a port (no web page can reach it, and the app's security policy stays as it is) and refuses anything that is not exactly what Tillo makes.
- **In parts:** choose a source (ticked sizes, items with no label printed yet, one import, a barcode range; optional category), a quantity rule, a part size (default 250 labels). Print, confirm it came out right, and those items are marked (`items.labels_printed_at`).
- **Receipts (80 mm):** "Print receipt" beside View invoice on a saved bill, a delivery, a credit note, and on the invoice and credit-note pages. 72 mm print area = 576 dots (58 / 72 / 80 selectable), logo, GSTIN, items, GST summary, total, payments, balance, QR of the invoice link, footer, blank paper below for the cutter. ESC/POS bytes (reset, picture bands, feed, partial cut, cash-drawer pulse) can be downloaded as a test file.
- **Scanner:** keyboard-style scanners are recognised by speed (keys under 50 ms apart, ended by Enter, Tab or a pause), without tapping a box; text that landed in a box is put back. Works on Bill, Stock, Returns and Buy. **More → Scanner test** shows exactly what a scanner sends.

**Not tried on the real machines:** the TT426B, the HS-KH80UL and the HC-710B were not available. Everything above is tested as drawn pictures, text and bytes, and in Chrome, not on the printers. See "First day with the printers" in `DEPLOY.md`.

## Money and tax rules (so nobody has to guess)

- Money is stored as whole **paise**, never as decimals.
- Shelf prices include GST. Tax is split out per line; odd paise go to SGST.
- Invoice numbers run `PREFIX/26-27/00001`, in order within each financial year. Bills are never edited, only cancelled
  (and not once they have a return). Returns make credit notes `CN/26-27/00001`.
- GST rates, the price steps and the SAC codes are **placeholders until an accountant confirms them.** The GST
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
  token for that one document. They are not listed by search engines, are never cached, and their link previews show only the shop's name, the document number and the total.
- Known limits: the page security policy still allows inline scripts (the printable pages use them); sign-in throttling
  by device address is held in memory and resets when the app restarts.

## Not done yet

- The first real deploy to Cloudflare (needs your login; see [DEPLOY.md](DEPLOY.md)). Everything is tested in Cloudflare's local runtime, not yet on the live service.
- Many shops from one deployment: each shop already gets its own database, but there is no sign-up page, shop list or billing yet.
- Spending a customer's advance or store credit as a payment at the counter (it is tracked and shown, but only settles in the ledger).
- Proper forms instead of pop-up prompts for a few actions (cancel reasons, supplier payment, stock change).
- Camera scanning has not been tested on a real iPhone.
