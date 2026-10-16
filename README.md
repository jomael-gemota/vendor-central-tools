# Vendor Central Agreement PDF Extractor

A Chrome extension (Manifest V3) that finds every PDF agreement on the Amazon Vendor Central
page you already have open and downloads them all in one go.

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

1. Sign in to <https://vendorcentral.amazon.com/vcnext/finance> and open the Agreements list.
   Wait until the rows have loaded.
2. Click the extension icon. On Vendor Central it scans the page automatically; anywhere else,
   click **Scan this page**.
3. Review the list. Each entry shows a name taken from its table row (for example
   `AGR-1001 - Co-op Marketing Agreement 2026 - Active`) and whether it is a direct
   **PDF link** or a **Button** the extension will click for you.
4. Untick anything you don't want and click **Download**.

Files are saved to `Downloads/VendorCentral Agreements/<YYYY-MM-DD>/`. You can close the popup
while it runs; reopen it to see progress.

> If Chrome asks "This site is trying to download multiple files", click **Allow**.
> If **Ask where to save each file before downloading** is on in Chrome settings, you'll get
> a save dialog per file. Turn it off for unattended bulk downloads.

### Options

| Option | What it does |
| --- | --- |
| Download folder | Subfolder inside your Downloads folder. |
| Dated subfolder | Adds a `YYYY-MM-DD` folder so repeated runs don't mix. |
| Go through every page | After the current page, clicks the list's **Next** button, waits for new rows, and downloads them too (up to 50 pages). Already-downloaded links are skipped. |
| Delay between downloads | Pause between files so Vendor Central doesn't throttle you. |
| Custom CSS selector | Point at the exact download element if auto-detection misses it (see below). |
| Only use the custom selector | Skip auto-detection and use only the selector. |

## How detection works

`src/content/scanner.js` walks the page, including the shadow DOM of Amazon's Katal
components (`kat-link`, `kat-button`, `kat-table`, …), and every frame. It collects:

- links whose URL looks like a PDF (`.pdf`, `?format=pdf`, `/pdf/`) or that have a
  `download` attribute or a Download/PDF label;
- buttons labelled Download, PDF, or View agreement (the extension clicks these and catches the
  resulting download, or the PDF tab they open);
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

- **Downloaded files won't open, or are tiny:** your session probably expired, so Vendor
  Central returned a login page instead of the PDF. Refresh the page, sign in again, and
  rerun.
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
links, JS-triggered download buttons, a CSV export that should be ignored, and two pages
of results.

### Layout

```
manifest.json             MV3 manifest
src/background.js         Service worker: scanning, downloads, click capture, pagination
src/content/scanner.js    Injected on demand: detection, naming, clicking, next-page
src/popup/                Toolbar popup UI
fixtures/agreements.html  Mock Agreements page for manual testing
scripts/                  Fixture server and manifest validator
tests/                    Scanner unit tests
design-log/               Design decisions
```
