# Brief: fix the Add product screen, add a low-stock number, colour the stock list, refresh the guide

Repo: `/Users/boyaudaykumar/repos/boutique-billing`. Live at https://fawlabs.in/tillo (a real shop, Tara By Triveni, uses it now).
Read `briefs/feedback-round-1.md` for the constraints (live data is never wiped, migrations only add, the server enforces every rule,
320 px wide must fit, 44 px touch targets, plain words for shop owners). They all still apply.

Branch: `fix-add-product-and-stock-colours`, cut from the current `low-stock-colours` branch (see "State of the work" below). Do not push to `main`. Do not deploy.

## URGENT bug, live right now

On **Add product**, the owner sees no price boxes and no quantity boxes. `public/index.html` has `<div id="gridBox" hidden>` around the
"Price for each size" grid (the `#vars` rows with price, quantity and SKU) and nothing in `public/app.js` ever un-hides it. So a product
cannot be priced from this screen. It came in with the round 1 work (commit `2475b00`) and no test caught it, because the tests call the
server, not the screen.

## What to build

1. **Show the price and quantity grid** (remove the `hidden`). With no size typed there is one row, so a one-size product still gets a
   price and a quantity box. For "Only one piece" the quantity box stays hidden (it is always 1). When "I'll add the quantity later" is
   ticked, quantity boxes stay hidden, as the code already does.
2. **A low-stock number per product**, in plain words: "Tell me when the quantity is down to [3]". Default 3 (what every product used
   before, so nothing already in the shop changes). A whole number from 0 to 10,000; anything else gives a friendly message.
   - New column `products.low_at integer not null default 3`, added with `addColumn` in `dbcore.mjs`.
   - A size is **low** when `kind = 'variant'` and `1 <= qty <= low_at`. A size is **sold out** when `qty <= 0`. One-of-a-kind pieces are
     never "low", only sold out.
   - Server: `createProduct` and `updateProduct` accept `low_at`; the stock list's low filter and counts use each product's own number.
   - The admin must be able to **change it later for an existing product** (an edit control on the product's stock screen). The Add screen
     alone is not enough.
3. **Colours the owner can read at a glance** in the Stock list, the product's size rows, and the Bill search results:
   - **Red** = sold out (qty 0, or below 0).
   - **Orange** = low (at or under the product's own number, but not zero).
   - Normal/green = fine.
   Use a left border on the card or row plus a pill with words ("Sold out", "Running low"), never colour alone, so it is readable by
   someone who cannot tell the colours apart. A product with some sizes sold out and some low shows both pills. Red beats orange on the card border.
   Also make the home screen's "needs attention" stock line and the Stock filter chips (Low / Sold out) use the same two colours.

## State of the work (uncommitted, untested, started by me)

The branch `low-stock-colours` has my unfinished edits in the working tree. They were written but **never run**; assume nothing works until
you have run `npm test` and looked at the screen yourself. Read them with `git diff` before building on them:

- `dbcore.mjs`: `low_at` column added.
- `stock.mjs`: the `low` condition now compares to the product's own `low_at` (a subquery). Check this against the `items_stock` index
  and the 50,000-item speed (run `tools/seed-large.mjs` and `tools/measure-large.mjs`); if the subquery is slow, join instead.
- `app.mjs`: `cleanLow()`, `low_at` added to `itemSelect`, `createProduct`, `updateProduct`.
- `public/index.html`: the grid un-hidden, the new "Tell me when..." field, and the new CSS (`.pill-out`, `.pill-run`, `.s-out`, `.s-run`).
- `public/app.js`: `stockLevel()`, coloured `productCard`, `variantRow`, `itemCard`, and `low_at` sent on save.

Things I have not checked and you must: that `productItems` and every other item query return `low_at` (the client falls back to 3 if
it is missing, which would silently ignore the owner's number); the Bill screen's search results and the scan result; the Returns and
Buy screens' item lists; `reports.mjs` `ATTENTION_WHERE` (it only counts sold out); the label-printing item picker.

## Tests (the part that was missing)

- A **browser test of the Add product screen** (the repo has Chrome-driven tests, `tools/cdp.mjs`): open Add product, assert the price
  and quantity inputs are visible and enabled, type sizes `S, M`, fill prices, save, and assert the products exist with the right price,
  quantity and `low_at`. This test must fail if `gridBox` is hidden again (prove it by putting the `hidden` back and watching it fail).
- Server tests for `low_at` (default 3, custom, 0, negative, text, decimal, over 10,000, update later), and for the low filter and
  counts with two products that have different numbers.
- A test that the colours/pills follow the rules (red at 0, orange at the number, nothing above it, one-of-a-kind never orange).
- Break-it checks as before: make each rule wrong on purpose, see a test fail, restore.
- Migration check: take a copy of the current live-shaped database (a pre-change copy, not the live one), open it with the new code,
  and prove every product has `low_at = 3` and all bills, balances and reports are byte-for-byte unchanged.
- `npm test` and `node --test e2e/*.test.mjs` both pass. Check 320 px wide on the Add screen and the Stock list: no sideways scroll.

## Guide and PDFs (do this after the code works)

The user guide and the one-page feature sheet, in English and Telugu, are built by `tools/build-guides.mjs` from
`tools/guide-content.mjs`. They have screenshots in `public/guide-img/` and PDFs in `public/download/`.

- Add the missing guide sections (the earlier agent left these out): **Import from Excel**, **Printing setup (labels and receipts)**,
  **Scanner test**, **Update prices and stock from Excel**, and this round's **low-stock number and red/orange colours**. Write them
  in plain words for a shop owner, in English and Telugu. `test/guide.test.mjs` checks the two languages stay in step: read it first.
- Retake the stale screenshots (More screen, add-product screen and its success page, Stock list with the colours, anything about label printing).
  Use a demo shop with made-up data, never the real shop's data, and sign in as a test admin on a local server only.
- Rebuild the pages with `node tools/build-guides.mjs`, the PDFs with `sh tools/make-pdfs.sh`, the link-preview pictures with
  `sh tools/make-og.sh` only if their text changed.
- Telugu: write it, and list every Telugu string you added so a native speaker can check it. Do not claim it was proofread.

## Do not

- Do not deploy, push to `main`, or touch the live shop's data or the Cloudflare account.
- Do not change how GST is worked out, bill totals, or any existing balance.
- Do not add a setting where a plain number will do. The owner wants this simple.

## Report back

Reply with: what you built and what you did not; the exact test counts; the evidence that the Add screen test fails when the grid is hidden;
the 50,000-item stock list timing before and after (Stock list, Low filter, Sold out filter); the screenshots you retook; the Telugu
strings that need a native read; anything you were unsure about.
