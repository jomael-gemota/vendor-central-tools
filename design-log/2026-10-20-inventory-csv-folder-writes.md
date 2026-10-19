# Inventory CSVs written to a chosen folder (no Save As)

**Date:** 2026-10-20
**Status:** accepted
**Author:** collaborative

## Context

[Inventory weekly CSV export](2026-10-20-inventory-weekly-csv-export.md) saved each week with
`chrome.downloads.download({ saveAs: false })`. With Chrome's **Ask where to save each file
before downloading** setting on, Chrome still opens a Save As window for every file (Chromium
bug 417112): the user setting beats `saveAs: false`, and extensions can neither read nor change
it. With 104 weeks per market, that's 104 clicks. The user wants no clicks.

The debugger route doesn't work either: Chrome rejects `Page.setDownloadBehavior` and
`Browser.setDownloadBehavior` sent through `chrome.debugger`.

## Decision

Skip Chrome's download system and write the files with the File System Access API.

- **Export tab.** Export in the popup opens `src/export/export.html` next to the dashboard
  (the popup closes on blur, so it can't hold a file picker or a running job). That tab:
  - the first time, asks for a folder with `showDirectoryPicker` (starting in Downloads)
    and keeps the handle in IndexedDB (`src/lib/folder-store.js`);
  - starts with **no click** when Chrome still grants access to that folder;
  - otherwise shows one button that asks Chrome for access again. Chrome 122+ offers
    "Allow on every visit", which makes later runs start without asking.
- **Writer.** The background still requests reports and polls the Download Manager. For a
  finished week it sends `fs-write-csv` (with the export tab's id, so only that tab
  answers). The tab fetches the pre-signed S3 URL (allowed by the `*.amazonaws.com` host
  permission) and writes `<folder>/<US|CA>/<fileName>.csv`, replacing an earlier copy.
- **Lifetime.** Access given "this time" only lasts while an extension tab is open, so the
  export tab stays open for the whole run and shows progress, the log and Cancel. If it's
  closed, or access is lost, the run stops with a message to click Export again.
- A reload of the export tab doesn't start a second export: the job parameters are removed
  from its URL once the export starts.

## Alternatives Considered

- **Tell the user to turn off "Ask where to save".** One-time and simple, but it changes a
  browser-wide setting the user may rely on. Offered; not chosen.
- **One ZIP of all weeks.** Still one Save As per run.
- **Writing from the offscreen document.** Without "Allow on every visit", folder access
  ends when the last extension tab closes, so writes would fail partway through.

## Consequences

- The first run takes one folder pick. Later runs need no clicks if "Allow on every visit" was
  chosen; otherwise one click per browser session.
- The files no longer go through Chrome's downloads list, so they don't show up in
  `chrome://downloads`.
- The export tab must stay open during the run (it can stay in the background).
