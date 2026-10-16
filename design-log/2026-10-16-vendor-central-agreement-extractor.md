# Vendor Central Agreement PDF Extractor (Chrome extension)

**Date:** 2026-10-16
**Status:** accepted
**Author:** ai

## Context

The user wants a Chrome extension that bulk-downloads every PDF agreement listed on
`https://vendorcentral.amazon.com/vcnext/finance`. The user opens and logs into the page
themselves, so the extension never deals with sign-in, 2FA, or captchas. The sample HTML
the user captured was not available to the agent, so the page structure is unknown.

## Decision

- **Manifest V3**, plain JavaScript, no bundler. Loaded unpacked via `chrome://extensions`.
- **Injected-on-demand scanner** (`src/content/scanner.js`) via `chrome.scripting` into all
  frames of the active tab. Uses `activeTab` plus Vendor Central host permissions, so it
  only runs when the user clicks the toolbar button.
- **Heuristic detection** that walks the DOM including open shadow roots (Amazon's Katal
  web components such as `kat-link`, `kat-button`, `kat-table`):
  - links whose URL looks like a PDF (`.pdf`, `format=pdf`, `/pdf/`), have a `download`
    attribute, or are labelled download/PDF/agreement;
  - buttons labelled download/PDF/view agreement (downloads triggered by page JS);
  - embedded `iframe`/`embed`/`object` PDFs;
  - an optional user-supplied CSS selector that always wins, as an escape hatch for
    markup the heuristics miss.
  Spreadsheet exports (CSV/XLS) are excluded.
- **File naming** from the surrounding table row (first few cell texts), falling back to
  the link label, then the URL file name.
- **Two download paths** in the service worker:
  - URL items: `chrome.downloads.download` (browser sends the user's session cookies).
  - Button items: click in-page, then catch the resulting download via
    `downloads.onDeterminingFilename` (renamed into the target folder) or a newly opened
    PDF tab (downloaded and closed).
- **Optional pagination walk**: find an enabled "Next" control, click it, wait for the
  list to change, rescan, repeat (max 50 pages), de-duplicating by URL.
- Run state lives in `chrome.storage.session` so the popup can close and reopen mid-run.

## Alternatives Considered

- Calling Vendor Central's internal APIs directly: undocumented, likely to change, and
  needs CSRF tokens. DOM scanning tolerates layout changes better and is what the user sees.
- `fetch` + Blob in the content script: duplicates what `chrome.downloads` already does
  with cookies, and loses the native download UI.
- TypeScript + bundler: unnecessary build weight for a small unpacked extension.

## Consequences

- Heuristics may need tuning against real markup; the custom selector covers the gap.
- If the session expires, a "PDF" may actually be an HTML login page. The user must stay
  logged in during the run.
- Pagination detection is generic; unusual pagers may need a selector in a follow-up.
