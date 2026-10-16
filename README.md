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
   (for example the **CoOp** tab), and go to its **first page**.
2. Click the extension icon. It lists every agreement in the table, named
   `<Agreement ID> - <Title>`, for example
   `114968885 - Halloween US Kitchen FLEXIBLE_ASIN_BASED LENK9 2026-10-17 to 2026-10-29 USD`.
3. Click **Download all pages as ZIP**.
4. Leave the Vendor Central tab in front while it works. For each agreement you'll see the
   window open and close on its own. No print dialog appears; the PDF is created silently.
   It then clicks **Next** and continues until the last page.

When it finishes you get a single file in your Downloads folder:

```
VendorCentral Agreements 2026-10-16.zip
└── VendorCentral Agreements 2026-10-16/
    ├── 114968885 - Halloween US Kitchen FLEXIBLE_ASIN_BASED LENK9 2026-10-17 to 2026-10-29 USD.pdf
    ├── 114490565 - PBDD Batch 2 US Kitchen FLEXIBLE_ASIN_BASED LENK9 2026-10-06 to 2026-10-07 USD.pdf
    └── … one PDF per agreement, from every page
```

> **About the "started debugging this browser" bar:** Chrome shows this bar while the
> extension is turning Print output into PDFs. It's expected and goes away when the run ends.
> If you click **Cancel** on that bar, the run stops, and a ZIP of what was collected so far
> is still saved.

If you cancel, or something goes wrong partway through, a ZIP of everything collected so far
is still saved. Anything that failed is listed in red in the popup's log. Unticking rows only
affects the first page; every agreement on later pages is always included.

To include the **Purchasing terms** tab too, switch to it after the first run finishes and run
again.

### Options

| Option | What it does |
| --- | --- |
| Save everything as one ZIP file | On by default. Turn off to save loose PDFs into `Downloads/<name>/` instead. |
| Go through every page | On by default. Clicks the table's **Next →**, waits for the new rows to finish loading, and continues until Next is disabled or the pages stop changing (up to 200 pages). Agreement IDs already collected are skipped. |
| ZIP and folder name | Name of the ZIP and of the folder inside it. |
| Add today's date | Appends `YYYY-MM-DD` so repeated runs don't overwrite each other. |
| Delay between downloads | Pause between agreements so Vendor Central doesn't throttle you. |
| Custom CSS selector / Only use the custom selector | Only for pages without the Agreements table (see below). |

## How it works

1. **Find the table.** `src/content/scanner.js` looks for a table whose header has a
   **Title** column and an **Agreement ID** column. Each row's title link becomes one
   agreement.
2. **Open the agreement.** It clicks the title link, then waits until a dialog with a
   **Print** button is visible and its contents have stopped changing (so slow-loading
   agreements aren't printed half-loaded).
3. **Print to PDF.** Just before clicking Print, the extension replaces `window.print()` in
   the page, so Chrome's print dialog never opens. Print is clicked with a real mouse event,
   so a print window it opens isn't blocked as a popup. Then:
   - if the page printed itself, Chrome renders the tab with its print stylesheet
     (`Page.printToPDF`). This is exactly what **Print → Save as PDF** would give you;
   - if Print used a separate print window or a hidden frame, that document is captured and
     rendered to PDF in a temporary background tab.
4. **Close and continue.** It clicks the window's close button (or presses Escape), then moves
   on to the next row, and to the next page after the last row.
5. **Zip.** PDFs are assembled into one ZIP in a hidden extension page (`src/offscreen/`)
   and saved once.

On pages without an Agreements table, it falls back to finding direct PDF links and download
buttons. A custom CSS selector under Options can point it at specific links or buttons there.

## Troubleshooting

- **"The agreement window did not open (no Print button appeared)":** the title link didn't
  open a window with a Print button within 20 seconds. Check that clicking the title by hand
  opens it, then rerun.
- **"Clicking Print did not start printing":** Vendor Central's Print button behaved
  differently than expected. Please send the agreement window's HTML (right-click inside it
  → Inspect → copy the outer HTML of the dialog) so detection can be adjusted.
- **It stopped before the last page:** the log says why. "Next page did not load in time"
  means the table took more than 15 seconds to load.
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
npm run package    # dist/vendor-central-agreement-extractor/ (load this) + a .zip of it
```

`npm run check` covers linting, the scanner and ZIP unit tests, and checking that every file
the manifest references exists. It does not run browser end-to-end tests.

The mock page from `npm run fixture` copies the real table's columns, uses Amazon-style
`Next →` pagination across 3 pages, and has title links that open an agreement window with
Print and close buttons. Its Print button deliberately behaves three different ways (print
the page with a print stylesheet, print a separate window, print a hidden frame) to exercise
every capture path. Open it, click the extension icon, and run it like the real page.

### Layout

```
manifest.json             MV3 manifest
src/background.js         Service worker: run loop, print capture, PDF rendering, pagination, ZIP
src/content/scanner.js    Injected on demand: table/row detection, agreement window, Next page
src/popup/                Toolbar popup UI
src/offscreen/            Hidden page that assembles the ZIP (service workers can't make blob URLs)
src/lib/zip.js            Dependency-free ZIP writer
fixtures/agreements.html  Mock Agreements page for manual testing
scripts/                  Fixture server, packager and manifest validator
tests/                    Scanner and ZIP unit tests
design-log/               Design decisions
```
