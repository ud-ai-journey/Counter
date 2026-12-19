# Build brief: Tillo, round 2: bulk import, barcodes and printing

Read `briefs/feedback-round-1.md` first. Its sections 1, 2 and 6 (what the product is, how the code is built, the hard constraints, and what you must not do) apply here too. **Build round 1 first.** This round builds on it (categories, SKUs, variant rows, GST rules, the paged stock list). Work on a branch called `feedback-round-2` cut from the finished round-1 branch. **Do not deploy and do not push to `main`.**

---

## 1. Why this exists

The first client (a boutique, live now) will arrive at launch with **about 50,000 products** already in stock. Typing 50,000 items into the Add product screen is not possible. They will give us an **Excel file**. We must turn it into stock **with barcodes**, let them **print the barcode labels** on their own label printer, **print receipts** on their receipt printer, and **scan** with their scanner. Pricing and GST stay in the admin's hands (see round 1, F8).

So this round is: **(B1) an Excel template and a safe, resumable bulk import; (B2) barcode generation and export; (B3) label printing that is configurable to the printer and label size; (B4) 80 mm receipt printing; (B5) scanner support; (B6) updating prices and stock from Excel later.** Plus a hard look at what 50,000 rows does to our free Cloudflare plan.

## 2. The client's machines (what is known, and what is not)

The client supplied these three product descriptions. Treat everything marked *unconfirmed* as an assumption to design around, not a fact. **Nobody on this project has the machines in hand yet**, so you cannot test on them. Build so that every machine-specific number is a **setting with a sensible default**, and say clearly in your report what could not be tested.

| Machine | Known (client's listing and public sources) | Unconfirmed / to find out |
|---|---|---|
| **Label printer, Buvvas TT426B** (USB + LAN) | Thermal transfer **and** direct thermal. **203 DPI** (8 dots per mm). Paper width **2 to 4 inch** (about 50 to 108 mm). Speed 127 mm/s. 32-bit CPU. It is the same hardware family as the **Xprinter XP-TT426B**, whose listings give: max print width **108 mm**, media width about **25.4 to 118 mm**, ribbon **110 mm wide, 300 m** long, command languages **TSPL, EPL, ZPL, DPL**, 8 MB RAM / 8 MB flash. | Exact minimum label width; which sensor types (gap and black-mark); Windows driver name; whether the LAN port accepts raw jobs on port **9100**; label-length limits; default darkness. A Buvvas datasheet exists but could not be opened. |
| **Receipt printer, Buvvas HS-KH80UL** | **72 mm print width** (so 80 mm paper), 300 mm/s, auto-cutter rated 2 million cuts, print head life 150 km, 2-year warranty. A sibling Buvvas model (HS-J80, with a USB+LAN "UL" variant) is documented as 576 dots wide at 203 DPI, USB, with a cash-drawer port, Windows drivers. | ESC/POS support (very likely, not stated); whether this model has LAN; which drivers; cutter control through the driver. |
| **Scanner, Buvvas HC-710B** (USB + Bluetooth + 2.4 GHz) | Reads **1D, 2D and QR**. 640 x 480 sensor. Automatic (no trigger) scanning. Three connection modes. Almost certainly behaves as a **keyboard** (it types the code, then usually Enter) in USB and 2.4 GHz modes, and as a Bluetooth keyboard (HID) or serial (SPP) in Bluetooth mode. | Default **suffix** (Enter / Tab / none) and prefix; whether Bluetooth is HID or SPP by default; which symbologies are on by default; the configuration barcodes in its manual. |

Public sources used: [Xprinter XP-TT426B specification page](https://www.regard.ru/product/75813/printer-etiketok-xprinter-xp-tt426b/description), search results quoting the Buvvas TT426B datasheet (203 DPI, thermal transfer and direct thermal, Eltron/Zebra emulation), the Buvvas HS-J80 datasheet (576 dots / 72 mm), and general descriptions of keyboard-emulating wireless scanners.

**Rule for you:** never hardcode a printer model. Everything is a **printer profile** (section B3) the admin can edit, with these machines' defaults pre-filled.

## 3. What to build

### B1. Excel template and bulk import (the most important part)

**The template** (a real `.xlsx` the admin downloads from **More → Stock → Import from Excel → Download the template**, and a `.csv` alternative):
- One **row per size/colour** (a variant). Rows that share a **Style code** become one product with several sizes.
- Columns, in this order, with a frozen header and **dropdowns (data validation)** for Category and Stock type:

| Column | Rules |
|---|---|
| `Style code` | groups rows into one product; if blank, rows are grouped by Product name + Category |
| `Product name` | required |
| `Category` | must match the shop's category list (dropdown); an unknown name is flagged, with "create this category" offered on the preview screen |
| `Stock type` | `Many` (default) or `One piece` (unique pieces such as sarees; quantity is forced to 1) |
| `Size` | optional text (`M`, `XL`, `Free`) |
| `Colour` | optional text |
| `Price with GST` | the sticker price in rupees |
| `Price before GST` | optional alternative: exactly one of the two price columns per row; the app computes the other (round 1, F8) |
| `GST %` | optional; blank means "use the rule for this category and price" (round 1, F8) |
| `HSN` | optional; blank means the category's default |
| `Cost price (before GST)` | optional; without it the profit report leaves the item out |
| `Opening stock` | whole number of pieces (ignored for `One piece`) |
| `Barcode` | optional; blank means generate one; if filled, the shop's **existing barcode** is used as is (4 to 20 letters/digits, unique) |
| `SKU` | optional; blank means generate (round 1, F4) |

- Sheets: **Stock** (the data, with 3 example rows), **Instructions** (plain English, short, with the dropdown values listed), **Categories** (the current list, feeding the dropdown), and **Telugu notes** (the instructions in Telugu; write carefully and flag it for native-speaker review). Generate the file with a script, `tools/make-import-template.mjs`, and commit the generated file in `public/`. Test that it opens and that its headers match the importer's expected headers exactly (a test must fail if they drift).
- Accept `.xlsx` and `.csv` (UTF-8 with or without BOM; commas and semicolons). Tolerate rupee signs and thousands separators in prices (`₹1,299`, `1299.00`), stray spaces, upper/lower case in Stock type, and Excel numbers stored as text. **Never silently guess:** anything ambiguous becomes a flagged row.

**Parsing runs in the browser** (so the server is not asked to open a 50,000-row spreadsheet in 10 ms). Vendor a spreadsheet-reading library into `public/vendor/` (no CDN; check the licence is permissive, name it and its version in your report). 50,000 rows must parse without freezing the phone or laptop for more than a few seconds (read in a worker or in slices, with a progress indicator).

**Validate before anything is saved,** with a **preview screen**: counts (products, variants, pieces, stock value at selling price), the first 20 rows as they will be imported, and an **errors and warnings list** with the **row number, the column, and a plain-language reason** ("Row 482: Price is missing", "Row 910: Barcode 10000345 is used twice in this file", "Row 3,004: Category 'Kurtis' is not in your list: Kurti?"). Check: required fields, numbers and ranges, duplicate barcodes and SKUs **inside the file and against the database**, categories, GST % sanity, sizes like `M,L` (a comma in one cell: suggest splitting, do not import it as one size), very long text, and absurd values (price of 0 or over ₹10,00,000 as warnings). Offer **Download the error report** (the failed rows plus a "Why" column, as Excel) so they fix it and re-upload only those. Let them choose **Import the valid rows now** or **Cancel and fix the file first**.

**Importing runs as a resumable job:**
- The browser sends the rows to the server in **chunks** (start with about 250 rows per request; tune by measuring CPU time on Cloudflare), each chunk inside **one transaction**.
- **Idempotent and resumable:** an import has a **batch id**; each chunk has a number; sending the same chunk twice must not duplicate anything. If the phone sleeps, the tab closes, or the signal drops, the admin can reopen **Import from Excel** and see "Import of 'stock.xlsx' paused at 18,250 of 50,000: Resume (choose the same file)". Keep a table `import_batches` (id, file name, rows total, rows done, status, created_by, created_at, counts) and a column `items.import_batch_id`.
- **Progress** (percentage, items per second, time left), a **Stop** button, and a final **summary** (products and variants created, skipped, errors).
- **Barcode allocation:** reserve a **contiguous block of numbers per chunk** inside the transaction from the existing counter, so two chunks can never collide and numbers stay unique. Keep the existing 8-digit numeric scheme (room for about 90 million items); rows that bring their own barcode skip allocation.
- **Undo:** **Undo this import** removes every item of a batch **only if none has been sold, returned or bought against**; otherwise it explains why and removes nothing. Audit-log the import, the resume and the undo.
- **Keep the writes small.** The Cloudflare free plan allows **100,000 rows written per day, and every index update counts as an extra row** (Cloudflare's published rule). Per imported variant you write at least: the item row, its unique-barcode index entry, the product row (shared by its sizes), and (today) a stock-movement row, plus entries for any new indexes round 1 adds. That is **roughly 4 to 8 writes per item, so about 200,000 to 400,000 writes for 50,000 items.** So: (a) for an import, **do not write one stock-movement row per item**; record one **import-batch opening stock** record and mark the items, and prove the stock history still reads correctly; (b) add only the indexes you can justify; (c) **count the writes** (the Durable Object SQL cursor exposes `rowsWritten`) during your Cloudflare-runtime test and report the real number per item; (d) show an **estimate before the import starts**: "This import writes about N database rows. Your plan allows 100,000 a day." with an admin setting **"My Cloudflare plan: Free / Paid"** that changes the message. On Free, offer **"Spread this import over several days"**: import up to the day's budget, pause, and resume tomorrow.
- **Recommendation to put in your report and in `DEPLOY.md`:** the client should move the Worker to the **Workers Paid plan (US$5 a month minimum)** before the big import. It includes 50 million written rows a month and a far larger CPU allowance per request. Say so plainly; it is the owner's call and a cost.

**Proof required:** generate a **50,000-row Excel file** with `tools/make-large-import.mjs` (realistic mix: 8,000 products, 1 to 8 sizes, colours, some own barcodes, some deliberate errors). Run the whole import **on Node and in the Cloudflare-runtime test**, and report: parse time, validation time, total import time, rows written, CPU per chunk, peak memory, and that the resulting stock list, search, labels and reports still respond quickly (round 1, F7).

### B2. Barcodes: generate, export, map

- Every imported variant gets its barcode (or keeps the one supplied). After the import, **"Download barcodes (Excel)"** gives, for that batch or for any filter of the stock list: `Style code, Product name, Size, Colour, SKU, Barcode, Price with GST`. This is the sheet the client may feed to other label software.
- **Barcode type:** keep **Code 128**. Write our **own Code 128 encoder** (subset C for all-digit codes, switching to B for letters) that returns **bar widths in whole printer dots**, instead of scaling an SVG: scaling to non-integer dots blurs bars on a thermal head and is the main cause of "the scanner can't read it". Test it against known Code 128 vectors (start code, checksum, stop pattern) including odd-length numbers and mixed text.
- If a shop brings **EAN-13 / UPC** barcodes in its own column, keep them and print them as **EAN-13** (valid check digit) rather than Code 128; flag invalid check digits in the preview.
- **Lookup** still works for typed, camera and scanner input, for generated and supplied barcodes alike.

### B3. Label printing, configurable to the printer and the label

Replace the current `labels.html` (which draws every label into the page and uses a fixed 50 x 30 mm layout) with a **print center** under **More → Stock → Print labels**.

**Printer profiles** (stored in shop settings; several allowed; one is the default; defaults pre-filled for the TT426B on 203 DPI): name; **DPI** (203 default, 300 selectable); **label width and height in mm**; **media type** (gap labels / black-mark / continuous); **gap height in mm**; **labels across** (1, 2 or 3 up) and the **horizontal gap** between them; **left and top margins**; **fine offset X and Y** (mm, can be negative); **rotation** (0, 90, 180, 270); **print method** (thermal transfer / direct thermal; informational plus darkness hint); **darkness** and **speed** (used in the TSPL output); **connection note** (free text such as "USB, Windows PC" or "LAN 192.168.1.50:9100").

**Label templates** (several allowed, each tied to a profile size): a **designer with a live preview drawn at the printer's real dot resolution**. Elements, each with on/off and size choices: **shop name**; **shop logo** (converted to a 1-bit image with a threshold or dither choice and preview; size in mm); **product name** (auto-shrinks or wraps; Telugu product names must render, which means **render text as bitmap**, never rely on printer fonts); **size and colour**; **SKU**; **price** (large, with or without the rupee sign); **barcode** (height in mm, module width in dots, human-readable text on/off, **quiet zone of at least 10 modules** each side, enforced); **border**; **a shaded box behind the price** (pattern fill: thermal printers have no grey, so this is a dither pattern). **"Backgrounds" on a thermal printer means three honest things:** a pre-printed label stock colour (preview only), a printed border or shaded box, and a light logo watermark. Explain this in one sentence on the screen. Large solid black areas wear the ribbon and smear: warn above a coverage percentage.
- Ship **four ready templates** (clothing tag 50 x 30 mm; small tag 38 x 25 mm; large 75 x 50 mm; two-across 2 x 38 x 25 mm) that work with zero setup, and a **Reset to default** button.
- **Validation in the designer:** warn when the barcode is narrower than **2 dots per module** (unscannable on 203 DPI), when text overflows, when elements leave the printable width (108 mm maximum on the TT426B), or when the template is larger than the profile.

**Two ways to print (build A now, B as far as can be verified without hardware):**
- **A. Through the browser and the printer's Windows driver.** Output exact-size pages (`@page { size: <w>mm <h>mm; margin: 0 }`, one label per page, or N across), exact dot geometry, no scaling, `print-color-adjust: exact`. A **Printing setup** panel gives the 5-step checklist (choose the driver, set a custom paper size equal to the label, scale 100%, margins none, headers off) and a **test label** and an **alignment grid label** (a border at the exact label edges, millimetre rulers, crosshairs, a barcode, and a line of Telugu) so the owner can see how far off the offsets are and correct them in the profile.
- **B. Raw TSPL.** Generate **TSPL** (the TT426B's native language: `SIZE`, `GAP` or `BLINE`, `DIRECTION`, `REFERENCE`, `OFFSET`, `DENSITY`, `SPEED`, `CLS`, `TEXT`, `BARCODE`, `BITMAP` for logo and Telugu text, `BOX`, `PRINT n,1`) from the same template, as a downloadable **`.prn` file** with instructions to send it to the printer (a shared-printer raw copy on Windows; a raw socket to port 9100 over LAN). Provide a small, separate **local print bridge** in `tools/print-bridge/` (a single script run on the shop's PC that accepts a job from the app on `127.0.0.1` and forwards it to a USB or LAN printer) **only if you can do it cleanly and securely**: it must bind to localhost only, require a per-install token, accept only our own format, and be documented. **Unit-test the TSPL text** against the published TSPL command set, and state plainly in your report that **it has not been printed on the real machine**.
- **Bulk printing at scale:** printing 50,000 labels must **never** put 50,000 labels in the page. Choose a **source** (an import batch, the current stock filter, a manual selection, or a range of barcode numbers), a **quantity rule** (one each, or as many as the stock count, or a fixed number), and print in **parts** (for example 250 labels per part), with a progress list, **Print next part**, **Reprint part**, and **Resume later** that remembers where it stopped. Track **"labels printed"** per item (a flag or timestamp) so "print only items that have no label yet" is one tick. Never generate a single PDF or page group larger than a few hundred labels. The part size is a setting.
- Round 1's Stock screen "Print label" ticks feed this center instead of opening `labels.html` directly. Keep `labels.html` working for old links or redirect it with a Back bar (round 1, F1).

### B4. Receipt printing (80 mm thermal)

Add **Print receipt** next to **View / print invoice** on a saved bill, order delivery, credit note, and the customer's invoice page. The A4-style invoice stays as it is.
- **Layout for a 72 mm print area on 80 mm paper** (576 dots at 203 DPI; make the width a setting: 58 / 72 / 80 mm): black only; shop **logo** (1-bit) and **shop name, address, phone, GSTIN**; invoice number and date; customer; **item lines** (name, qty x price, amount) that wrap cleanly; a compact **GST summary** (rate, taxable value, CGST/SGST or IGST); **total, discount, payments, balance due**; a **QR code** of the invoice link (about 25 to 30 mm); a footer message the admin can edit; generous bottom margin so the **auto-cutter** does not cut through the last line.
- **Print with `@page { size: 80mm auto; margin: 0 }`** through the driver, exact widths, no colours or grey backgrounds. Telugu text works because the browser prints it as an image; do not use raw ESC/POS text for Telugu.
- Optional, as far as you can verify: **ESC/POS** output (initialise, align, bold, QR, partial cut, cash-drawer pulse) as a downloadable file, same unit-tested approach and same "not tested on the real machine" honesty.
- A **receipt test page** (a ruler across the full width, a barcode, a QR, a Telugu line, and a cut mark) in the printing setup.

### B5. Barcode scanner support (keyboard-style scanners)

The HC-710B (and most scanners) **type the code like a keyboard**, usually followed by Enter. Build:
- A **scanner listener** on the Bill, Stock, Returns and Buy screens that recognises a **burst of fast keystrokes** (characters about 5 to 40 ms apart, ending in Enter, Tab, or a 60 to 80 ms pause) and treats it as a scan, **without** the person having to tap an input first, and **without stealing characters from a text box they are typing into** (a human types slower; judge by speed). Same feedback as the camera in round 1, F6 (toast, vibrate, optional beep). Works for the same barcode lookup and the same group-bill review flow.
- **Handle both** Code 128 and the codes the shop brings (EAN-13, UPC, Code 39). Strip whitespace and control characters; ignore a trailing Enter so it does not submit a form.
- On a phone with a Bluetooth scanner the on-screen keyboard stays hidden: the app must **not depend on the virtual keyboard** being up.
- A **Scanner test** page under settings: "Scan anything": shows the exact characters received, the timing between keys, the detected suffix, and whether it was recognised as a scan, with advice if it looks wrong ("Your scanner sends no Enter; set a suffix in its manual, or the app will detect the end by pause"). This is how the owner checks the real machine without us.
- Keep the **camera and photo scanning** from round 1 as the fallback.

### B6. Update stock and prices from Excel later (do this last; cut it first if time is short)

- **Export stock to Excel** (current filter or all), in the same column layout as the import template plus the barcode and SKU, so the admin can edit prices and counts offline.
- **Import to update:** rows matched by **barcode, then SKU**; the preview shows exactly what will change ("Price ₹999 to ₹1,049", "Stock 12 to 15") before anything is saved; price changes write to the Activity log; stock changes write a **stock movement with the reason "Excel update"**. Never create duplicates when a row does not match: list it as unmatched.

## 4. Order of work (commit after each phase, tests green before the next)

1. **Phase A, import core:** template, parser, validation and preview, chunked resumable import, batch records, undo, barcode allocation, write counting and the budget estimate.
2. **Phase B, proof at scale:** `make-large-import.mjs`, the 50,000-row runs on Node and Cloudflare, tune the chunk size, report the numbers. If the free plan cannot do it in a day, implement "spread over days" and say so.
3. **Phase C, barcodes:** own Code 128 / EAN-13 encoder with tests, barcode export, "labels printed" tracking.
4. **Phase D, print center and profiles:** profiles, templates, designer preview, browser printing (path A) with the setup and test labels, bulk printing in parts.
5. **Phase E, receipts (B4).**
6. **Phase F, scanner support (B5).**
7. **Phase G, TSPL and ESC/POS output and the local bridge** (only what can be built cleanly and verified by tests).
8. **Phase H, update by Excel (B6)** if time allows.

## 5. What the client still has to measure or tell us (put this checklist into the app's Printing setup help)

Build with the defaults below, and make every item an editable setting. Report which defaults you used.

| What | Why it matters | Default if unknown |
|---|---|---|
| Each label type they will use: **width x height in mm** (measure the sticker or tag itself) | sets the page and the layout | 50 x 30 mm |
| **Gap between labels** (mm) and **media type** (gap / black mark / continuous / hang-tag with a hole) | feeds, positioning, calibration | gap, 3 mm |
| **Labels across** the roll (1, 2, 3) and the gap between columns | multi-up printing | 1 |
| **Label material** (paper sticker, synthetic, fabric care label, card hang-tag) and **ribbon** (wax, wax-resin, resin) and its width | smearing, durability, darkness setting | paper, wax |
| **Printing method** (thermal transfer with ribbon, or direct thermal) | darkness and speed | transfer |
| **Computer used at the counter** (Windows version?), how the printer connects (**USB or LAN**), and the **printer's driver name** | which printing path works | Windows, USB |
| **Receipt paper width** (80 mm roll, 72 mm print area) and whether they want a **cash drawer** and **auto-cut** | receipt layout | 72 mm, cut |
| **Scanner mode** they will use (USB, 2.4 GHz or Bluetooth) and whether it **sends Enter** after a code | scanner listener | Enter |
| **How many labels at once** they will print (for example all 50,000 in one week) and who prints | decides part size and the "labels printed" flag | 250 per part |
| Whether their **existing 50,000 items already have barcodes** (and which type, EAN-13?) | import and printing path | no |

## 6. Tests, documents, and what not to do

- Every rule gets a test, and every rule gets a **break-it check** (break it, see a test fail, restore). Include: template headers match the importer; the importer's parsing of messy prices, sizes, categories; duplicate detection in the file and against the database; chunk idempotency (send a chunk twice); resume after an interrupted import; undo refuses when something was sold; barcode allocation never collides under parallel chunks; Code 128 / EAN-13 known vectors; dot-exact label geometry; TSPL and ESC/POS text against known good samples; scanner-burst detector against typed text; a migration test on an old-shape database (round 1's rule).
- `npm test` and `node --test e2e/worker.test.mjs` both green; route-lock test updated for every new route (all admin-only).
- Update `README.md` and `DEPLOY.md`: the import, the write-budget table, the **Workers Paid recommendation**, the printing paths, the printer profile settings, and the honest list of what is untested on hardware.
- **Guide:** as in round 1, keep `tools/guide-content.mjs` valid for the tests; list stale screenshots and the new sections the guide needs (Import from Excel; Printing setup) in your report. Do **not** regenerate the PDFs.
- Do not deploy, do not push to `main`, do not add paid services, do not use CDNs, do not touch the live database, and do not weaken a test to make it pass.

## 7. Decisions already made for you

| Question | Decision |
|---|---|
| Where does the spreadsheet get parsed? | In the browser, then sent in chunks. |
| Do we accept the client's own barcodes? | Yes, from the `Barcode` column; otherwise we generate 8-digit numbers. |
| Barcode type | Code 128 for our own numbers; EAN-13 only when the client supplies valid EAN-13 numbers. |
| Raw printing needs hardware we do not have | Build the browser path fully; build raw TSPL / ESC/POS output as tested text with an honest "not run on the real printer" note; the local bridge is optional. |
| Telugu on labels and receipts | Rendered as images by the browser (never printer fonts). |
| Cost of the Cloudflare plan | The client's decision; we recommend Workers Paid before the big import and say why. |

## 8. How to report back

1. Per requirement (B1 to B6): done / partly / not done, one or two lines each.
2. What changed: tables and columns, routes (and locks), screens, new files in `tools/` and `public/`.
3. **Evidence:** test counts before and after; the break-it checks; the 50,000-row import numbers on Node **and** in the Cloudflare runtime (time, rows written per item, CPU per chunk, memory); the label and receipt geometry checks; the scanner burst detector results.
4. **Decisions and doubts**, especially the spreadsheet library and its licence, the chunk size, the index choices, and every printer assumption.
5. **What can only be verified on the real machines**, as a short checklist for the owner to run when the printers arrive.
6. Guide impact (stale screenshots, new sections needed).
7. The branch name and the final commit hash. Do not merge or deploy.
