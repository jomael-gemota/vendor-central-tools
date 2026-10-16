# Vendor Central Agreement PDF Extractor

A Chrome extension (Manifest V3) that collects every PDF agreement from every page of the
Amazon Vendor Central Agreements table you already have open, and saves them all as **one ZIP
file** containing a folder of PDFs.

You log in yourself, so the extension never touches sign-in, 2-step verification, or
captchas. It only reads the page you're looking at, and only after you click its toolbar
button.

## Install (unpacked)

1. Download or clone this folder.
2. Open `chrome://extensions` in Chrome (or Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick this folder (the one containing `manifest.json`).
5. Pin **Vendor Central Agreement PDF Extractor** from the puzzle-piece menu.

No build step and no `npm install` are needed to use it.

## Use

1. Sign in to <https://vendorcentral.amazon.com/vcnext/finance> and open the Agreements list
   on its **first page**. Wait until the rows have loaded.
2. Click the extension icon. On Vendor Central it scans the page automatically; anywhere else,
   click **Scan this page**.
3. Review the list. Each entry shows a name taken from its table row (for example
   `AGR-1001 - Co-op Marketing Agreement 2026 - Active`) and whether it is a direct
   **PDF link** or a **Button** the extension will click for you.
4. Click **Download all pages as ZIP**. The extension downloads every agreement on the
   current page, clicks **Next**, and repeats until it reaches the last page.

When it finishes you get a single file in your Downloads folder:

```
VendorCentral Agreements 2026-10-16.zip
└── VendorCentral Agreements 2026-10-16/
    ├── AGR-1001 - Co-op Marketing Agreement 2026 - Active.pdf
    ├── AGR-1002 - Freight Allowance Terms - Active.pdf
    └── … one PDF per agreement, from every page
```

You can close the popup while it runs; reopen it to see progress. If you cancel, or something
goes wrong partway through, a ZIP of everything collected so far is still saved. Anything that
didn't download is listed in red in the popup's log.

Unticking rows only affects the first page. Every agreement on later pages is always
included.

> Chrome may ask you to **Save as** for the ZIP if "Ask where to save each file before
> downloading" is turned on in Chrome settings. That's one prompt for the whole ZIP.

### Options

| Option | What it does |
| --- | --- |
| Save everything as one ZIP file | On by default. Turn off to save loose PDFs into `Downloads/<name>/` instead (Chrome may then ask to allow multiple downloads). |
| Go through every page | On by default. Clicks the table's **Next** button, waits for the new rows to finish loading, and continues until Next is disabled or the pages stop changing (up to 200 pages). Agreements already collected are skipped. |
| ZIP and folder name | Name of the ZIP and of the folder inside it. |
| Add today's date | Appends `YYYY-MM-DD` so repeated runs don't overwrite each other. |
| Delay between downloads | Pause between files so Vendor Central doesn't throttle you. |
| Custom CSS selector | Point at the exact download element if auto-detection misses it (see below). |
| Only use the custom selector | Skip auto-detection and use only the selector. |

## How detection works

`src/content/scanner.js` walks the page, including the shadow DOM of Amazon's Katal
components (`kat-link`, `kat-button`, `kat-table`, …), and every frame. It collects:

- links whose URL looks like a PDF (`.pdf`, `?format=pdf`, `/pdf/`) or that have a
  `download` attribute or a Download/PDF label;
- buttons labelled Download, PDF, or View agreement (the extension clicks these, catches the
  file the page is about to download, or the PDF tab it opens, and adds it to the ZIP);
- embedded PDFs in `iframe`, `embed`, or `object` elements.

CSV/Excel exports and "Download all" or bulk-export buttons are ignored. File names come
from the table row the control sits in, then the link label, then the URL's file name.

### If an agreement isn't detected

Right-click the agreement's download link or button and choose **Inspect**. Then write a
selector for it in **Options → Custom CSS selector**, for example:

```
kat-link[label="Download"]
a[href*="/agreement/"][href*="download"]
td:last-child kat-button
```

The selector also matches inside shadow DOM.

## Troubleshooting

- **"Response was not a PDF … Are you still signed in?":** your session probably expired, so
  Vendor Central returned a login page instead of the PDF. Those files are left out of the
  ZIP. Refresh the page, sign in again, and rerun.
- **It stopped before the last page:** the log says why. "Next page did not load in time"
  means Vendor Central took more than 15 seconds; rerun from the page where it stopped.
- **"Chrome does not allow extensions on this page":** you're on a `chrome://` page or the
  Web Store. Switch to the Vendor Central tab.
- **Button items fail with "No download started":** that button may open a dialog first.
  Use a custom selector that targets the final download link inside the dialog, or download
  those few by hand.

## Development

Requires Node 18+.

```bash
npm install
npm run check      # lint (ESLint) -> unit tests (node:test + jsdom) -> manifest validation
npm run fixture    # mock Agreements page at http://127.0.0.1:47321/vcnext/finance
npm run package    # dist/vendor-central-agreement-extractor/ (load this) + a .zip of it
```

`npm run check` covers linting, the scanner unit tests, and checking that every file the
manifest references exists. It does not run browser end-to-end tests. For those, load the
extension and use the mock page from `npm run fixture`, which has PDF links, Katal shadow-DOM
links, JS-triggered and `blob:` download buttons, a CSV export that should be ignored, and
three pages of results.

### Layout

```
manifest.json             MV3 manifest
src/background.js         Service worker: scanning, downloads, click capture, pagination
src/content/scanner.js    Injected on demand: detection, naming, clicking, next-page
src/popup/                Toolbar popup UI
src/offscreen/            Hidden page that assembles the ZIP (service workers can't make blob URLs)
src/lib/zip.js            Dependency-free ZIP writer
fixtures/agreements.html  Mock Agreements page (3 pages) for manual testing
scripts/                  Fixture server, packager and manifest validator
tests/                    Scanner and ZIP unit tests
design-log/               Design decisions
```
