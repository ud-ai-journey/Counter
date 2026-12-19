# Build brief: Tillo, feedback round 1

You are taking over a working product and changing it in response to real user feedback. Read this whole brief, then read the code before you change anything. Work in phases, keep the tests green, and report back in the format at the end. **Do not deploy and do not push to `main`.** Work on a branch called `feedback-round-1`. A reviewer will read your branch afterwards.

---

## 1. The product, in one paragraph

**Tillo** is a billing, inventory and stitching-order app for small fashion shops in India (boutiques selling sarees, kurtis, blouses and doing tailoring). It is used on **phones**, and shop owners add it to the home screen, so it runs as an installed web app (PWA) with **no browser back button and no address bar**. First customer: a boutique called Tara By Triveni, which is **live right now with real data** at `https://fawlabs.in/tillo`. The people using it are small shop owners and their staff, not technical people. **Plain words, big buttons, few steps.**

Two kinds of users: **Admin** (owner or manager) and **Biller** (staff who serve customers). Billers must never see costs or reports, and must never change prices, stock, products or settings. The server enforces this; the screens only hide things.

## 2. How the code is built (so you do not have to guess)

Repo: `/Users/boyaudaykumar/repos/boutique-billing` (git, branch `main`). Plain JavaScript, no framework, no build step for the app itself.

| Area | Files |
|---|---|
| Server core (web-standard `Request`/`Response`), the **route table** with a lock (`public`/`user`/`admin`) per route | `app.mjs` |
| Node wrapper / Cloudflare entry | `server.mjs` / `worker.mjs` + `db-do.mjs` (one Durable Object with SQLite per shop) |
| Schema and migrations (`create table if not exists`, then `addColumn(...)` for new columns on old databases) | `dbcore.mjs` |
| Billing, settings, GST maths | `billing.mjs`, `money.mjs` (all money is **integer paise**; prices are entered **GST-inclusive**) |
| Returns, orders, purchasing, reports | `returns.mjs`, `orders.mjs`, `purchasing.mjs`, `reports.mjs` |
| Sign-in, two-factor, roles, activity log | `auth.mjs`, `twofactor.mjs` |
| Logo upload (the pattern to copy for validated uploads) | `logo.mjs` |
| Link previews for invoice pages | `preview.mjs` |
| The whole phone app: one page, many `<section>`s switched by `show(tab)` | `public/index.html`, `public/app.js` (about 1,200 lines), `public/auth.js`, `public/twofactor.js`, `public/theme.js` |
| Separate printable/customer pages | `public/labels.html`, `invoice.html`, `creditnote.html`, `jobsheet.html` |
| Camera scanning | ZXing in `public/vendor/`, code in `app.js` (`camBtn`, `decodeFromConstraints`) |
| Tests | `test/*.test.mjs` (unit + HTTP), `e2e/worker.test.mjs` (the real Cloudflare runtime) |
| User guide, English and Telugu, generated from one file | `tools/guide-content.mjs` → `node tools/build-guides.mjs`; PDFs via `sh tools/make-pdfs.sh` |

Commands: `npm test` (everything, about 215 tests, must stay green), `node --test e2e/worker.test.mjs` (Cloudflare runtime), `PORT=3200 npm start` (run locally).

### Hard constraints (they have bitten us before)

1. **Live data.** Every migration must be additive and safe on an existing database (`addColumn`, `insert or ignore`). Existing bills, invoices, credit notes, orders and reports must come out **exactly the same** after your change. Write a test that opens an old-shape database and migrates it.
2. **Cloudflare free plan:** about **10 ms CPU per request**, **100,000 rows written per day**, **5 GB** per shop database, **2 MB max per SQLite row**. Keep requests light: paginate, index, never load everything.
3. **Security rules that must keep holding:** every new route goes in the route table with the right lock; the test `every route is locked the way its table says` walks it (update its `concrete()` path helper for any new patterns). Writes must be JSON from the same site (that is the CSRF defence). The page security policy (CSP) allows only same-origin resources: **no CDN scripts, fonts or images.**
4. **Server enforces, screens only hide.** Any rule you add (admin-only, limits) goes in the server first.
5. Plain language in every label and message. The app's screens are English; the guide is English and Telugu.
6. Layouts must fit a **320 px wide phone** without sideways scrolling, and tap targets must be at least 44 px.
7. **Mutation discipline:** for each rule you add, deliberately break it once and confirm a test fails; then restore. (This is how the existing suite was built.)

---

## 3. The feedback (the owner's words, tidied) and what to build

The owner showed the app to one real shop and brought back this feedback. Items are numbered F1 to F9. Build in the phase order in section 4.

### F1. There is no way to go back (most important)

> "Since we make it a home-screen app after opening the web page, the back button is not there and it is causing a lot of issues. The moment we generate the barcode, the redirection link is on top, which is awkward. The moment we generate the bill we cannot see a back button. How to go back has to be figured out on all the pages."

**Today:** there is **no history handling at all**. `show(tab)` swaps sections without touching `history`. Only Reports, People and Activity have a Back button, and it always goes to More. Several actions send the person to another page with no way back: `location.href = 'labels.html?...'` after "Print labels for selected", the "Print labels" link at the top of the page after "Save and make barcodes", and many `<a target="_blank">` links ("View / print invoice", "Job sheet", "Invoice", credit notes). In an installed app these strand the user with no back control.

**Build:**
- **Real history support.** Every screen change pushes a history entry (`history.pushState`), and `popstate` returns to the previous screen. The Android back button, the iPhone edge-swipe and the in-app Back all behave the same. At the root screen (Home for admins, Bill for billers), back leaves the app as normal. Keep deep links and reloads working (the current screen should survive a reload if practical; at worst return to the root).
- **A consistent in-app Back button** at the top of every screen that is not one of the bottom-bar roots (Add product, New order, Return/exchange, Reports, People, Activity, Settings subsections, the new review and receipt screens). Same place, same look, always visible.
- **The separate pages** (`labels.html`, `invoice.html`, `creditnote.html`, `jobsheet.html`) get a top bar with a **Back** button (history back; if there is no history, go to the app) and their action (Print). Hide the bar when printing. For `invoice.html` and `creditnote.html` the bar must **not** appear for customers who open the link from WhatsApp (no app history, referrer not this app); show it when opened from inside the app (use a `?from=app` hint or a same-origin referrer check).
- **Stop using `target="_blank"` for the app's own pages.** Open them in the same window with the Back bar (or as a full-screen in-app overlay with a Close button). External links (WhatsApp, fawlabs.in) may still open outside.
- **Redo the "after saving" moments** so nothing important is a small link at the top: after saving a product show a **success screen** with a summary of what was created (each size with its barcode, price and quantity) and clear buttons: **Print labels**, **Add another product**, **Back to stock**. After a bill is saved: **View invoice**, **Send on WhatsApp**, **New bill**, with Back available. Do the same review for orders, returns, supplier bills.
- **Acceptance:** write a test or script that visits every screen and checks (a) a Back control exists, (b) `history.back()` returns to the right screen and never leaves the app from a sub-screen, (c) no same-origin `target="_blank"` links remain. Describe how you checked "installed app" behaviour (the Chrome DevTools `display-mode: standalone` emulation is acceptable).

### F2. Receipts: upload the supplier's bill (Buy screen)

> "In the Buy page they should have an option to upload the receipt or bill image, because that becomes a history for the small-scale business owners of the receipts they have received from suppliers."

**Build (admin only, since Buy is admin only):**
- On **Receive supplier bill**, an **"Add a photo of the supplier's bill"** control: take a photo with the camera or choose from the gallery (`<input type="file" accept="image/*">`; also allow a PDF). Up to **6 files per supplier bill**, shown as thumbnails with Remove before saving.
- **Compress on the phone first** (longest side about 1600 px, JPEG quality about 0.72, target under 500 KB) so uploads are fast on mobile data. Reject anything the server cannot validate.
- **Store inside the shop's own database** (new table, for example `purchase_files`: id, purchase_id, mime, bytes, size, created_at, created_by). Do not add a paid Cloudflare service. Keep each file under the 2 MB row limit (cap each file at about 1.5 MB after compression; reject larger with a plain message).
- **Server validation like `logo.mjs`:** check the real file signature (JPEG, PNG, WebP, or `%PDF-`), size caps, count cap, serve back with a fixed `content-type` from the validated type, `x-content-type-options: nosniff`, never `text/html`, never SVG. Files are served **only to signed-in admins** (never public) from an authenticated route such as `GET /api/purchases/:id/files/:fileId`.
- **History:** in the supplier-bill list (Dues → I owe suppliers → Recent supplier bills, and the Buy history) show a paperclip with the file count; tapping opens a viewer (pinch-zoom friendly, Back and Close, download). Let an admin **add or remove photos on an existing supplier bill later**.
- Write upload and removal to the **Activity log**. Cancelling a supplier bill keeps its files.
- **Body size:** the API currently refuses request bodies over 1,000,000 bytes (`MAX_BODY` in `app.mjs`). Raise the limit **only for this route**, keep the same-site/JSON protections, and test that oversize and cross-site uploads are refused.
- **JSON backup:** the "full backup" download (`dumpAll`) must **not** balloon with receipt bytes. Include receipt metadata only, say so in the backup help text, and make sure the file-based Node backup (`backup.mjs`) still includes everything.
- Show "Storage used by receipts" (a size figure) in admin settings so a shop can see growth.

### F3. Category should be a dropdown

> "In the category, every time they have to enter category manually; it becomes a tedious process. There should be a drop-down."

**Build:**
- A **categories** list, managed by the admin: a `categories` table (id, name, default HSN, default GST rule link, sort, active). Seed sensible fashion-shop defaults: Saree, Kurti, Blouse, Lehenga, Salwar / Churidar, Dupatta, Dress, Western wear, Kids wear, Men's wear, Fabric / Material, Accessories, Bottom wear.
- **Migrate existing free-text categories** (`products.category`) into the list so nothing is lost and existing products stay in the right category.
- On Add product, the category is a **dropdown** with **"+ Add new category"** at the end (inline, one field, no leaving the screen). Remember nothing else the person must type.
- Admin can rename, hide and reorder categories under settings. Reports ("By category") keep working, including for old products.
- Product search and filters can use the category (see F7).

### F4. A SKU / style code, beyond the HSN

> "The HSN code we are giving is at a holistic level. When we drill down, a cotton kurti may have an HSN, but then size and colour affect pricing. We should also maintain the other code that the clothing industry generally uses."

That "other code" is a **SKU / style code** (the product's own reference, with size and colour in it). Build:
- **Style code on the product** (for example `KUR-0012`), auto-suggested from the category prefix plus a running number, editable by the admin, unique.
- **SKU on each variant**, auto-built as style code + size + colour (for example `KUR-0012-M-BLU`), editable, unique. Existing items get a generated SKU in the migration.
- Show the SKU on stock cards and (as an optional tickbox) on **printed labels**. Searchable everywhere items are searched. Keep the existing 8-digit **barcode** as the scannable number; the SKU is the human reference.
- HSN stays at product level (default from the category, overridable). Do **not** try to give every size its own HSN. The size-and-price effect belongs to GST rules (F8).

### F5. Sizes: one barcode, price and quantity per size

> "We can give sizes like M, L, Free while adding a new product. But if the barcode is generated for the group, there is a very high chance L is priced differently from M. They can enter sizes with commas, but we should generate separate barcodes, and the moment they enter commas they should be asked for the price of each size. 'How is it sold?' should be communicated more easily."

**Today:** the Size box is a free-text field, so typing `M, L, Free` creates **one** item with a size literally called "M, L, Free" and one barcode. That is the bug.

**Build (Add product, redesigned):**
1. Name, category (dropdown, F3), HSN and GST (defaults from the category, F8), style code.
2. **Sizes box that understands commas** (type `S, M, L, XL`, or tap quick-add chips S M L XL XXL Free). Same for **Colours** (optional, also comma separated).
3. The app then shows a **grid with one row per size (and per colour if given)**. Each row has: **Price (with GST)**, **Quantity received**, SKU (auto), and later the barcode. A **"Same price for all"** helper fills every row. Rows can be removed or edited.
4. Saving creates **one item and one barcode per row**, each with its own price and quantity. Show a clear **success screen** (F1) listing each variant with its barcode and price, and the Print labels button.
5. **Rename "How is it sold?"** to something a shopkeeper understands, with a short helper line under each choice, for example:
   - "**Many of the same item**: I have several pieces of this size and colour (kurtis, blouses). I will enter how many."
   - "**Only one piece**: each one is different and sold once (a designer saree)."
   - Keep the stored meaning (`variant` / `piece`). The checkbox "Stock arrives on a supplier bill (don't count it yet)" needs a clearer sentence too, for example "I'll add the quantity later when I record the supplier's bill".
6. Edit later: an admin can **add a size to an existing product**, and edit price per size (the Change price button already exists; keep it).
- **Tests:** comma parsing (spaces, duplicates, empty items, very long lists capped), one barcode per row, different prices stored per size, and that the old "one row" API payload still works.

### F6. Billing: scan many items in one session, then one bill

> "In the bill, the camera opens, and the moment it detects the barcode we should show some notification on the camera that it is detected, so that if there is any other product they can still scan. The moment they are done they click Done, or if there is any other product they can bill another product, so it becomes a group bill. Once they save, the camera should be gone and a new interface shows all the billing items with their prices. For a group, only one time they enter customer mobile, name, cash, card, and then save the bill."

**Today:** one camera toggle on the Bill screen; each detection quietly adds a line; the camera stays open on top of the cart; there is no visible confirmation.

**Build a two-state Bill screen:**
- **Scanning state (full screen camera):** on each detection give **clear feedback on the camera view itself**: a brief green flash or frame, a toast such as "Added: Cotton kurti M Blue ₹999 (×1)", a short vibration (`navigator.vibrate`), optionally a soft beep (with a mute toggle remembered on the phone). A running counter "3 items, ₹2,497". The camera **keeps running** so the next item can be scanned. Scanning the same barcode again after a short pause adds one more (show "×2"); a unique piece already added shows "Already on this bill". Unknown barcode: "No item has this barcode" without stopping the camera. Buttons: **Done** (and Close).
- **Review state (after Done):** the **camera is gone**, and a clean list shows every item with name, size, colour, price, quantity (− / +), remove, the subtotal, and an **Add more items** button that reopens the camera without losing the list. **One** customer mobile and name, discount, IGST tick, payment split (cash / UPI / card), and **one Save bill**. Keep today's rules (double-tap safety through `client_key`, balance-due needs a mobile number, no discount above the bill total).
- Also let staff **add an item by typing its name** (search box with results to tap), not only by barcode: this is the fallback when a label is damaged and it scales with F7.
- Keep the **photo of the barcode** fallback and the typed-number box.
- **Acceptance:** a scripted test of the review state logic (add, repeat, remove, unique piece) and a manual checklist you ran in the browser. State plainly that real-camera behaviour can only be confirmed on a phone.

### F7. Stock: "Sold" becomes "Sold out", and it must scale to 50,000 items

> "In stock we have the word 'Sold' which is dumb. It should be 'Sold out'. And tomorrow when we have 50,000 items in stock, the UI should be able to handle that."

**Today:** `listItems` returns at most **300** rows and the Stock screen renders them all as one long list. Search is `LIKE '%q%'` over several columns. The word "Sold" is used for unique pieces (and in the returns picker).

**Build:**
- Rename the label to **"Sold out"** everywhere it describes stock (Stock cards, returns picker, anywhere else; do not touch the report column that counts units "Sold").
- **Paginate on the server**: `GET /api/items` takes `q`, `category`, `status` (all, in stock, low stock, sold out), `sort`, and a page cursor/offset with a **page size of about 40**, returns `items`, `next`, and totals. Stop silently cutting off at 300.
- **Group by product** in the Stock list: one card per product (name, category, SKU, price range, total stock, number of sizes) that expands to its variants. A shop with 50,000 variants has far fewer products, and it is far easier to scan.
- **Header summary and filters:** "1,248 products · 6,030 pieces · 17 sold out", category chips or a category dropdown, a status filter, and a sort. **Search must be fast and tolerant:** match name, category, colour, size, barcode and SKU, with several words allowed ("blue kurti M"). Use an indexed or FTS approach if it works on both Node's SQLite and Cloudflare Durable Object SQLite; otherwise a lower-cased search column with indexes. Check FTS5 support on both before you rely on it.
- **Infinite scroll or "Load more"** on the phone; keep the DOM small (do not render 50,000 nodes). Debounce the search box. Label selection (tick "Print label") must work across pages, including a "select all in this filter" with a sensible cap.
- Apply the same bounded, paged lookup to every other place that lists items: the Buy "Find items received", the new Bill name search, the Returns bill search, and the labels page.
- **Prove it.** Add a script `tools/seed-large.mjs` that creates **50,000 items** in a scratch database. Measure and record: first page load time, search time, memory, and response size, on Node **and** in the Cloudflare runtime test. Targets: first page under 100 ms server time locally, no response over about 100 KB, and the Cloudflare CPU stays comfortably inside the free limit (state your measured numbers).
- **Also check the other 50,000-item hotspots** and fix or report them: the JSON **full backup** (`dumpAll`, it may blow memory/CPU on Cloudflare at that size; chunk or stream it if so), the **dashboard/report** queries that scan items, and the label print page.

### F8. GST and pricing configuration, fully in the admin's hands

> "A boutique can have GST for stitching separately and for materials separately. GST configuration and pricing can be completely on the admin side."

Today GST is a single number on each **product** (default 5), plus one global GST rate and SAC code for all stitching work. Build an admin **"Tax and prices"** area (under More → Shop details or its own screen) with defaults that need **no setup** for a small shop:

1. **Goods (material, readymade):** a GST **rule** with optional **price slabs**, set per category with a shop-wide default. Example shape: "up to ₹2,500 per piece → 5%, above → 18%". The rate for an item is decided from its **selling price**, so **different sizes of the same product can fall in different slabs** (this is why F5's per-size price matters). Allow a product to **override** with a fixed rate. Store the rule in tables, do not hardcode rates.
2. **Services (stitching, embroidery, alteration, other):** a separate GST % and SAC code **per kind of work**, not one number for all. Billing an order uses the rate for each line's kind.
3. **Materials on a tailoring order** (when the fabric is "From the shop"): allow adding material lines (from stock or a free-text material with its own GST) to the order so the invoice shows **materials and stitching on separate lines with their own GST**. If this is too large for this round, build items 1 and 2 first and report 3 as not done.
4. **Pricing in the admin's hands:** only admins set or change prices, HSN/SAC and GST (billers already cannot change item prices; keep it). Add **bulk price tools** for admins: change all sizes of a product at once, or raise prices by a percentage for a category. Optional **service price list** (default price per garment and kind of work that pre-fills the order form), with a simple switch "Staff cannot change these prices". Keep it simple; the owner has already told us a price-list-with-minimums was too complicated, so **no mandatory setup**: if the admin touches nothing, the app behaves as it does today.
5. **Every bill line keeps a snapshot** of the rate and HSN/SAC it used (bill lines already do; keep that). Changing a rule later must never change an old invoice.
6. **Rounding and discount allocation stay exactly as they are** in `money.mjs`/`billing.mjs`; write hand-worked tests for slab edges (exactly at the limit, one paisa over, with a bill discount), inclusive pricing, interstate (IGST), and mixed bills with materials plus stitching.
7. **Tax-law facts: what has been verified and what has not.** *Verified* (from the PIB factsheet, the GST Council FAQ, a Lok Sabha reply reported by TaxGuru, and Busy's garment guide; see sources below): readymade garments (HSN chapters 61 and 62) are taxed at **5% when the sale value is up to ₹2,500 per piece and 18% above ₹2,500**, from **22 September 2025**, under **CBIC Notification No. 9/2025-Central Tax (Rate), dated 17 September 2025** (earlier: 5% up to ₹1,000, 12% above). *Not verified, and you must not pretend otherwise:* (a) the notification's own wording on **whether "sale value" is the price before GST or the price with GST** (the secondary sources disagree or are silent); (b) how **sets and packs** are judged (a Tamil Nadu appellate ruling reported by Taxscan treated a retail pack as one unit; the reasoning was not available); (c) HSN carve-outs; (d) the GST rates for **stitching and embroidery services**, which were not researched at all (leave the owner's current rate as the default and let the admin set each one). So: put the comparison basis in **one small function** with a **setting** ("Compare the slab against: price before GST / price with GST") and a one-line comment, default to **price before GST** (the taxable value), say so on screen, and list it in your report as a decision for the client's accountant. Handle the edge cases deterministically and document them (an item whose sticker price sits just above the limit, a bill discount that moves an item across the limit, a price that lands exactly on ₹2,500). Never hardcode the numbers: they live in the rules tables with a "last checked" date and source text editable by the admin.
   - Sources: [PIB factsheet](https://pib.gov.in/FactsheetDetails.aspx?Id=150293), [GST Council FAQ (Sept 2025)](https://gstcouncil.gov.in/sites/default/files/2025-09/faq.pdf), [Lok Sabha reply via TaxGuru](https://taxguru.in/?p=1009780), [Busy: GST on readymade clothes](https://busy.in/gst-rates/readymade-clothes/), [Texprocil circular citing the notification](https://texprocil.org/circular/1760162881-Eserve-158_of_2025.pdf). The notification text itself should be fetched from the CBIC / GST Council rate-notification list and quoted in your report if you can reach it.
8. **Existing products keep their current fixed rate** after migration, so the live shop's invoices do not change until the admin opts in to slabs.
9. **Admin types a price and a percentage; the app does the sums (owner's clarification).** Only the admin sets prices, HSN/SAC and GST; billers never do. On Add product, Edit price, bulk edits and the import, the admin can enter **either** "Price with GST" (the sticker price) **or** "Price before GST", plus the **GST %** (pre-filled from the rule, editable). The app shows all three live and always agreeing: *Price before GST ₹952.38 + GST 5% ₹47.62 = Price with GST ₹1,000*. A shop-wide setting says which one the shop usually types (default: with GST, as today). If the admin types the price before GST, the sticker price is rounded to the nearest rupee by default (setting "Round sticker prices to a whole rupee", on by default). What is stored stays the GST-inclusive price in paise, so all existing billing maths is untouched.
10. **Tell the client it is "as per the slab".** Wherever a GST rate comes from a slab, show a small plain-language note, not hidden in a help page: for example under the price box, "GST 5% applied: price up to ₹2,500 per piece. This follows the clothing GST slab (Notification 9/2025-Central Tax (Rate), from 22 Sep 2025). Please confirm with your accountant." When the admin types a price that crosses the limit, say so immediately ("Above ₹2,500, GST is 18%"). Show a small **Slab** badge on items whose rate came from a rule and a **Fixed** badge on items with an override. The Tax and prices screen shows each rule with its source text and "last checked" date. Add the same note to the user guide.

### F9. Small copy and layout fixes that came with the feedback

- "Sold" → "Sold out" (see F7).
- Any success message that is a tiny link at the top of the page should become a proper success card (see F1).
- Everything above in **plain language**: no jargon such as "variant", "SKU" without a one-line explanation the first time.

---

## 4. Order of work (commit after each phase, tests green before the next)

1. **Phase 1, navigation and success screens (F1).** Biggest daily pain and affects every other screen you will add.
2. **Phase 2, categories, add-product redesign, variant grid, SKU, wording (F3, F4, F5).**
3. **Phase 3, stock at scale (F7)** including the large-data script and measurements.
4. **Phase 4, group-bill scan session and review (F6).**
5. **Phase 5, GST and pricing admin (F8).**
6. **Phase 6, receipt uploads (F2).**
7. **Phase 7, cross-checks:** run the full suite and the Cloudflare tests; re-check migrations against an old-shape database; re-run the 320 px sideways-scroll check on every screen.

If you must cut scope, cut the F8 item 3 (materials on orders) and the F8 bulk-price tools first, and **tell me**. Do not cut F1, F5, F6 or F7.

## 5. Tests and documentation you must leave behind

- New tests for every rule (see the "Acceptance" lines above), plus **break-it checks** (break each new rule once, see a test fail, restore).
- A migration test on an **old-shape database**: existing products, items, bills and orders keep working, categories and SKUs are created, no invoice total changes.
- `npm test` and `node --test e2e/worker.test.mjs` both green. The route-lock test updated for every new route.
- Update `README.md` and `DEPLOY.md` where behaviour or settings change (new tables, limits, the receipt storage note, how GST rules work).
- **The user guide depends on screen wording.** `test/guide.test.mjs` fails if a bold button name in `tools/guide-content.mjs` no longer exists in the app, and it requires English and Telugu to stay in step. When you rename a label, **update the text in `tools/guide-content.mjs` in both languages so the tests pass**. You do **not** need to retake screenshots or rebuild the PDFs: instead, list in your report every guide part whose screenshot or steps are now out of date, and I will refresh them. (Telugu: if you are not confident writing Telugu for a changed sentence, keep the English button names and flag the Telugu line for review rather than guessing.)

## 6. Things you must not do

- Do not deploy, do not push to `main`, do not change `wrangler.jsonc` bindings or add paid services, and do not touch the live database or secrets.
- Do not add external scripts, fonts, analytics or CDNs.
- Do not remove the sign-in protections (two-factor, lockouts), the logo, link previews, the profit report, or the profit's `unit_cost_paise` snapshot on bill lines.
- Do not weaken a test to make it pass. If a test is wrong because the behaviour was intentionally changed, change it and say why in the report.

## 7. Decisions already made for you (so you do not stall)

| Question | Decision |
|---|---|
| Where do receipt photos live? | Inside the shop's own SQLite database (compressed), admin-only access. Note the upgrade path to Cloudflare R2 in the README, but do not build it now. |
| Can billers edit prices or GST? | No. Admin only, as today. |
| Can billers add categories? | No (they cannot create products at all). |
| Default GST behaviour for existing products? | Unchanged (their current fixed rate). Slabs apply only where the admin turns them on, or to new products if the admin has configured slabs. |
| How does the admin enter a price? | Either with GST or before GST, plus a GST %; the app calculates the other and shows all three (F8 items 9 and 10). |
| Is the slab verified? | The 5% up to ₹2,500 / 18% above rule and its notification are verified from official-source summaries; the exact basis of "sale value" is not, so it is a setting and a note for the accountant. |
| Stock list shape | Grouped by product, expandable to sizes/colours. |
| Is a Telugu version of the app screens needed? | No. Screens stay English; only the guide is bilingual. |
| Language of the brief's examples | Indian rupee, paise integers, GST-inclusive prices. |

## 8. Companion brief

Bulk Excel import of up to 50,000 products, barcode generation and printing, label and receipt printer configuration, and barcode-scanner support are in **`briefs/round-2-import-barcodes-printing.md`**. Build round 1 first. Where round 2 needs something from round 1 (categories, SKUs, variant rows, GST rules), it is called out there.

## 9. How to report back

When you finish, reply with:
1. **Summary per requirement (F1 to F9):** done / partly done / not done, in one or two lines each.
2. **What changed:** new tables and columns, new routes (and their locks), new screens.
3. **Evidence:** test counts before and after, the break-it checks you ran, the 50,000-item measurements (numbers, on Node and in the Cloudflare runtime), the 320 px check result.
4. **Decisions and doubts:** every place where you had to choose (GST slab source and the cited notification, search approach, upload body limit, back-button design), and anything you are unsure about.
5. **Guide impact:** the list of guide parts and screenshots that are now stale.
6. **Known gaps and risks**, including anything that can only be verified on a real phone (camera detection feedback, installed-app back gesture, upload from a phone camera).
7. The branch name and the final commit hash. Do not merge or deploy.
