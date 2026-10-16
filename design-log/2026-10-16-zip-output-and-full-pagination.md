# ZIP output and walking every page by default

**Date:** 2026-10-16
**Status:** accepted
**Author:** collaborative

## Context

Builds on [the extractor design](2026-10-16-vendor-central-agreement-extractor.md). The user
wants every agreement PDF from every page of the Agreements table, delivered as a single ZIP
containing one folder of PDFs, instead of loose files in the Downloads folder.

## Decision

- **Output mode `zip` is the default**; the earlier one-file-per-agreement behaviour stays
  available as an option (`outputMode: 'files'`).
- **"Go through every page" is on by default.** The pagination walk also stops when a page's
  contents repeat, so a "Next" control that never disables cannot loop.
- **Fetching bytes:** each PDF is fetched from inside the Vendor Central frame
  (`chrome.scripting` with `credentials: 'include'`), so it uses the user's session exactly
  like the page does. If that fails (e.g. CORS on a cross-origin file host), the service
  worker retries the fetch using its host permissions.
- **Button-triggered downloads:** the browser download the button starts is caught with
  `downloads.onCreated`, cancelled and erased, and its URL fetched instead. A small hook in
  the page's main world delays `URL.revokeObjectURL` so `blob:` downloads can still be read.
  PDFs opened in a new tab are fetched the same way and the tab is closed.
- **Validation:** content that does not start with `%PDF` is rejected (usually an expired
  session returning a login page) and logged as a failure rather than zipped.
- **ZIP creation** happens in an offscreen document (`chrome.offscreen`, reason `BLOBS`)
  because service workers cannot create blob URLs. A dependency-free "stored" ZIP writer
  (`src/lib/zip.js`) is used; PDFs are already compressed, so deflate would gain little.
- The ZIP is named `<folder name> <YYYY-MM-DD>.zip` and contains a folder of the same name.
  If the run is cancelled or errors, a partial ZIP of what was collected is still saved.
- Saved options move to a new storage key so earlier saved values do not override the new
  defaults.

## Alternatives Considered

- JSZip or fflate: adds a vendored dependency for something a ~100-line store-only writer
  covers.
- `data:` URL download from the service worker: avoids the offscreen document but is fragile
  for large archives.
- Building the ZIP in the page: lost if pagination triggers a full page load.

## Consequences

- All PDFs are held in memory until the ZIP is written; fine for hundreds of typical
  agreements, not for many gigabytes. ZIP64 is not supported (4 GB limit).
- Requires Chrome 116+ (`runtime.getContexts`).
