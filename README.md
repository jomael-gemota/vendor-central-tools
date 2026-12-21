# Vendor Central Agreement PDF Extractor

A Chrome extension (Manifest V3) for the Amazon Vendor Central **Agreements** table. For every
row on every page, it opens the agreement's title link, takes what the agreement window's
**Print** button would print, saves it as a PDF, and closes the window. Everything ends up in
**one ZIP file** containing a folder of PDFs.

You log in yourself, so the extension never touches sign-in, 2-step verification, or
captchas. It only acts on the tab you're looking at, and only after you click its toolbar
button.

## Install (unpacked)

1. Download or clone this folder.
2. Open `chrome://extensions` in Chrome (or Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick this folder (the one containing `manifest.json`).
5. Pin **Vendor Central Agreement PDF Extractor** from the puzzle-piece menu.

No build step and no `npm install` are needed to use it.

## Use

1. Sign in to <https://vendorcentral.amazon.com/vcnext/finance>, open the Agreements table
   (for example the **CoOp** tab). This works the same for US
   and Canada accounts; on Canada accounts the table is shown inside an embedded frame, which
   the extension handles for you.
2. Click the extension icon. It lists every agreement in the table, named
   `<Agreement ID> - <Title>`, for example
   `114968885 - Halloween US Kitchen FLEXIBLE_ASIN_BASED LENK9 2026-10-17 to 2026-10-29 USD`.
3. Optional: to skip pages you already have, type a number in **Start at page** (next to the
   Download button, which then reads **Download pages N–last as ZIP**). The extension jumps
   there through the table's page numbers before collecting. Leave it empty to start at the
   page the table is showing (the popup says which, for example "Table is on page 1").
4. Click **Download all pages as ZIP**.
5. Leave Chrome alone while it works. For each agreement you'll see the agreement window
   open, the print tab (the "Promotional Allowance Agreement" page) open and close, and the
   window close again. You never need to press Ctrl+P: the extension saves the print tab as a
   PDF whether or not Chrome's print dialog shows up. It then clicks **Next** and continues
   until the last page.

When it finishes you get a single file in your Downloads folder:

```
VendorCentral Agreements 2026-10-16.zip
└── VendorCentral Agreements 2026-10-16/
    ├── Page 01/
    │   ├── 114968885 - Halloween US Kitchen FLEXIBLE_ASIN_BASED LENK9 2026-10-17 to 2026-10-29 USD.pdf
    │   └── 114490565 - PBDD Batch 2 US Kitchen FLEXIBLE_ASIN_BASED LENK9 2026-10-06 to 2026-10-07 USD.pdf
    ├── Page 02/
    │   └── …
    └── … one folder per table page, one PDF per agreement
```

Page folders use the table's real page numbers, so a run started at page 30 produces
`Page 30/`, `Page 31/`, … and can be merged with an earlier ZIP without clashes.

Each log line shows the page folder, for example `Added Page 47/77098550 - …`, so a failure
in the log tells you which page folder to check. An agreement that fails is retried once
before the extension moves to the next page.

> **About the "started debugging this browser" bar:** Chrome shows this bar while the
> extension is turning Print output into PDFs. It's expected and goes away when the run ends.
> If you click **Cancel** on that bar, the run stops, and a ZIP of what was collected so far
> is still saved.

If you cancel, or something goes wrong partway through, a ZIP of everything collected so far
is still saved. Anything that failed is listed in red in the popup's log. Unticking rows only
affects the page you scanned; every agreement on later pages is always included (and with a
start page set, every agreement from that page on).

To include the **Purchasing terms** tab too, switch to it after the first run finishes and run
again.

### Options

| Option | What it does |
| --- | --- |
| Save everything as one ZIP file | On by default. Turn off to save loose PDFs into `Downloads/<name>/` instead. |
| Go through every page | On by default. Clicks the **Next →** of the table's own pager (never an unrelated Next elsewhere on the page), waits until the table shows a new, stable set of agreement IDs, and continues until Next is disabled or the pages stop changing (up to 200 pages). Agreement IDs already collected are skipped. |
| ZIP and folder name | Name of the ZIP and of the folder inside it. |
| Add today's date | Appends `YYYY-MM-DD` so repeated runs don't overwrite each other. |
| Delay between downloads | Pause between agreements so Vendor Central doesn't throttle you. |
| Custom CSS selector / Only use the custom selector | Only for pages without the Agreements table (see below). |

## Inventory weekly CSV export

A second function, for Retail Analytics:

1. Open <https://vendorcentral.amazon.com/retail-analytics/dashboard/inventory> and let it
   load. After installing or updating the extension, reload this page once.
2. Click the extension icon. The popup has two tabs, **Agreement PDFs** and **Inventory
   CSVs**; it opens on Inventory CSVs on Retail Analytics pages and on Agreement PDFs
   everywhere else. On other pages, Inventory CSVs has an **Open the Inventory dashboard**
   button.
3. Pick the market (**United States** or **Canada**) and the range. The defaults, first week
   2024-10-14 and last week ending 2026-10-11, give 104 Monday–Sunday weeks.
4. Click **Export 104 weekly CSVs**. An export tab opens next to the dashboard:
   - The first time, click **Choose a folder and start** and pick or create a folder, for
     example `Downloads\VendorCentral Inventory`.
   - Later runs start on their own. If Chrome asks to confirm access to the folder again,
     click the button once and choose **Allow on every visit** so it stops asking.
5. Leave both tabs open until the export tab says **All done**. They can stay in the
   background.

For each week it requests the export (the same request the page's Export button sends), waits
in the Download Manager for that report to finish, and writes the CSV straight into
`<your folder>/<US|CA>/` as `US_Inventory_2026-10-05_to_2026-10-11.csv` or
`CA_Inventory_2026-10-05_to_2026-10-11.csv` (Amazon's own name, such as
`Inventory_ASIN_Manufacturing_Retail_UnitedStates_Custom_10-05-2026_10-11-2026`, is only
used to find the report in the Download Manager). There is no
Save As window, even with Chrome's "Ask where to save each file" setting on, because the files
don't go through Chrome's downloads (so they don't appear in `chrome://downloads` either).
Running a week again replaces its file. The log ends with any weeks that still couldn't be
exported.

The extension never asks for your cookies or security token: the requests run inside the
page, using the headers the dashboard itself sends. If it hasn't seen those yet (for example
right after the extension was reloaded), it reloads the dashboard tab first; it does the same
before retrying a week that got HTTP 400, 401 or 403. A failing week is retried up to three
times (after 5 s, 20 s and 60 s), and weeks that still failed get one more pass at the end.
Each report gets up to 15 minutes to finish in the Download Manager. A week that still isn't
ready is skipped (not requested again) and the next week starts; at the end the Download
Manager is checked once more, and skipped weeks that have finished by then are saved.

The Download Manager is checked after 10 s, 15 s and 20 s, then every 30 s, with at least 2 s
between any two requests. If Amazon answers **HTTP 429 (too many requests)**, the extension
waits (as long as Amazon asks, otherwise 30 s, doubling up to 5 minutes) and repeats the same
request instead of requesting the week again; the log shows each wait. Keep the dashboard's
own Download Manager drawer closed during a run, since it polls the same list.

While a run is going, its progress shows only under its own tab in the popup (**Inventory
CSVs**, **Agreement PDFs** or **Excel reports**). Only one run can go at a time.

## Excel reports (payments, purchase orders and chargebacks)

A third function exports one Excel file (`.xlsx`) per page and date range:

| Page | Date range filters on | Searches split into |
| --- | --- | --- |
| Payments › CoOp › CoOp Deductions | invoice date | 365-day pieces |
| Payments › CoOp › Audit Postings/Deductions | billed date | 365-day pieces |
| Payments › Invoices › All Invoices (Submitted tab, all statuses) | invoice date | one search |
| Payments › Remittance › Remittance payments | payment date | 90-day pieces |
| Payments › Dispute Management › Manage Disputes | dispute creation date | one search |
| Reports › Operational Performance › Chargebacks List | issue date (source creation date) | 31-day pieces, halved again where a piece has 10,000+ chargebacks |
| Orders › Purchase Orders › Manage POs (All sub-tab, every status) | order date, in your computer's time zone | one search, 1,000 POs per page |

1. Sign in to Vendor Central and stay on any Vendor Central tab (it doesn't have to be the
   page you're exporting).
2. Click the extension icon and open **Excel reports**. On one of the pages above, that page
   is already picked; otherwise choose it under **Page**. For Chargebacks you can also pick
   one issue type, or leave **All issue types**.
3. Set **From** and **To** (the default is the last 90 days) and click **Export to Excel**
   (**Export to ZIP** when each item is exported too; see below).

The extension reads every row with the same requests the pages themselves make (no clicking
through table pages), splitting long ranges into the pieces Vendor Central accepts. It waits
0.4 s between requests and retries throttled or failed requests up to 5 times. The file is
saved to Downloads as, for example, `VendorCentral Chargebacks 2026-09-04 to 2026-12-02.xlsx`.
It has the data sheet, with a frozen header row, filters, real dates and numbers, and newest rows
first, plus an **About** sheet with the page, range and row count. Dates are in UTC, as Vendor
Central shows them, except on Purchase Orders, where that page filters and shows days in your
computer's time zone and the export does the same. Chargebacks get an extra `Attr: …` column
for every issue-type-specific detail. Purchase Orders has the All grid's columns, with quantities split into cases and
units and costs as numbers, plus cancellation status, purchasing entity and ship-to address. If a run fails partway through, what was read so far is still saved, and the About
sheet says the file is incomplete.

### Each item's own file

On every page except Chargebacks and Purchase Orders, **Also export each item** (on by default) also downloads
each row's own file, the same one its row action gives you on Vendor Central. Everything goes
into one ZIP per export, for example `VendorCentral Disputes 2026-12-01 to 2026-12-02.zip`:

```
VendorCentral Disputes 2026-12-01 to 2026-12-02.xlsx   the list, as above
items/Dispute DSPT10036738911.csv                      one file per row
items/Dispute DSPT10036738911 attachments/<file>        the dispute's attachments
items/_not exported.csv                                only if some items failed
```

| Page | Each item's file |
| --- | --- |
| CoOp Deductions | `CoOp <invoice>.csv` (the invoice's CSV download) |
| Audit Postings/Deductions | `Audit <invoice> <report>.xlsx`, one per backup report |
| All Invoices | `Invoice <invoice>.pdf` (the printable invoice; PDF is the only format) |
| Remittance payments | `Remittance <number> (<payment ID>).xlsx` |
| Manage Disputes | `Dispute <ID>.csv` (summary and line items) plus its attachments |

Items are fetched one at a time with the same pacing as the list, so large ranges take a while.
An item that keeps failing is listed in `items/_not exported.csv` with the error, and the run
moves on; after 10 failures in a row it stops fetching items and saves what it has. Cancelling
during the item phase still saves a ZIP with the items fetched so far. Untick the box (or pick
Chargebacks or Purchase Orders) to get just the `.xlsx`, as before.

## How it works

1. **Find the table.** `src/content/scanner.js` looks for a table whose header has a
   **Title** column and an **Agreement ID** column. Each row's title link becomes one
   agreement.
2. **Open the agreement.** It clicks the title link, then waits until a dialog with a
   **Print** button is visible and its contents have stopped changing (so slow-loading
   agreements aren't printed half-loaded).
3. **Print to PDF.** A small hook (`src/content/print-hook.js`) loads with every Vendor
   Central page, before the page's own scripts. During a run it stops `print()` from opening
   Chrome's print dialog. Print is clicked with a real mouse event, so the print tab it
   opens isn't blocked as a popup. Then:
   - **if Print opens a new tab** (Vendor Central's usual behaviour), the extension waits
     until that tab's agreement content has finished loading and stopped changing, saves the
     tab as a PDF (`Page.printToPDF`, the same output as **Save as PDF**), and closes it.
     This works whether or not the tab ever asks to print, so no Ctrl+P is needed;
   - if the page prints itself, the tab is rendered with its print stylesheet;
   - if Print uses a hidden frame, that frame's document is rendered to PDF in a temporary
     background tab.
4. **Close and continue.** It clicks the window's close button (or presses Escape), then moves
   on to the next row, and to the next page after the last row.
5. **Zip.** PDFs are assembled into one ZIP in a hidden extension page (`src/offscreen/`)
   and saved once.

On pages without an Agreements table, it falls back to finding direct PDF links and download
buttons. A custom CSS selector under Options can point it at specific links or buttons there.

## Troubleshooting

- **The list shows buttons and links instead of your agreements**: that account's agreements
  table isn't recognised yet (US and Canada layouts are supported). Open the
  Agreements page, click **Save page HTML for support** in the popup, and send the downloaded
  `vendor-central-page-html.txt`. It contains the page and every frame inside it (Vendor
  Central loads some agreement lists inside an embedded frame, which "Copy element" in
  DevTools leaves out). Scripts and styles are removed; the agreement titles and IDs on screen
  are included. The extension never clicks Accept, Sign, Approve or Decline controls, the
  Action Center cards, or footer links.

- **"The agreement window did not open (no Print button appeared)":** the title link didn't
  open a window with a Print button within 20 seconds. Check that clicking the title by hand
  opens it, then rerun.
- **"The print tab stayed empty":** the tab Print opened had no content after 30 seconds.
  Try that agreement by hand; if it's also blank there, Vendor Central is having trouble.
- **"Clicking Print did not start printing":** Vendor Central's Print button behaved
  differently than expected. Please send the agreement window's HTML (right-click inside it
  → Inspect → copy the outer HTML of the dialog) so detection can be adjusted.
- **It stopped before the last page:** the log names the control it clicked, for example
  `Opening page 2 (clicked a "Next→")…`. If it then says "the table still shows the same
  agreements", that click didn't change the page (it clicks twice, once with a real mouse
  click and once from the page script). Please send the pagination control's HTML
  (right-click **Next** → Inspect → right-click the highlighted element → Copy → Copy
  outerHTML) together with that log line. "The table never finished loading" means the new
  rows took more than 30 seconds to appear.
- **"Chrome does not allow extensions on this page":** you're on a `chrome://` page or the
  Web Store. Switch to the Vendor Central tab.
- **The run stopped by itself:** the debugging bar was dismissed, or the tab was closed or
  navigated away. Keep the tab open until the popup says **All done**.

## Development

Requires Node 18+.

```bash
npm install
npm run check      # lint (ESLint) -> unit tests (node:test + jsdom) -> manifest validation
npm run fixture    # mock Agreements page at http://127.0.0.1:47321/vcnext/finance
                   # Canada-style (table inside a frame): http://127.0.0.1:47321/vcnext/finance-ca
npm run package    # dist/vendor-central-agreement-extractor/ (load this) + a .zip of it
```

`npm run check` covers linting, the unit tests (scanner, ZIP, Excel writer, report requests and rows), and checking that every file
the manifest references exists. It does not run browser end-to-end tests.

The mock page from `npm run fixture` copies the real table's columns, uses Amazon-style
`Next →` pagination across 3 pages, has an unrelated "Next" button and a ticking clock above
the table (to make sure neither confuses pagination), and has title links that open an agreement window with
Print and close buttons. Its Print button deliberately behaves four different ways to exercise
every capture path: open a print tab that calls `print()`, open a print tab that fills in
after a delay and never calls `print()`, print the page with a print stylesheet, and print a
hidden frame. The print tabs use a saved reference to `window.open` and contain a
Promotional Allowance Agreement with a 16-row product table, like the real one. Open it, click the extension icon, and run it like the real page.

### Layout

```
manifest.json             MV3 manifest
src/background.js         Service worker: run loop, print capture, PDF rendering, pagination, ZIP
src/content/scanner.js    Injected on demand: table/row detection, agreement window, Next page
src/content/print-hook.js Main-world hook loaded at page start: suppresses print dialogs during a run
src/content/api-hook.js   Main-world hook loaded at page start: records Retail Analytics request headers
src/lib/inventory-report.js Inventory export: weeks, payloads, file names, Download Manager matching
src/lib/payment-reports.js Excel reports: date pieces, request bodies, row mapping, columns, file names
src/lib/xlsx.js           Dependency-free Excel (.xlsx) sheet writer
src/popup/                Toolbar popup UI
src/export/               Inventory export tab: save-folder access, writes the CSVs, shows progress
src/lib/folder-store.js   Remembers the chosen save folder (IndexedDB)
src/offscreen/            Hidden page that assembles the ZIP (service workers can't make blob URLs)
src/lib/zip.js            Dependency-free ZIP writer (stored, or deflated for Excel files)
fixtures/agreements.html  Mock Agreements page for manual testing
scripts/                  Fixture server, packager and manifest validator
tests/                    Scanner, print hook, ZIP, Excel writer and report unit tests
design-log/               Design decisions
```
