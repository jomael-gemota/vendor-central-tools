# Table-scoped pagination

**Date:** 2026-10-16
**Status:** accepted
**Author:** collaborative

## Context

Refines the pagination part of
[zip-output-and-full-pagination](2026-10-16-zip-output-and-full-pagination.md). On the real
Vendor Central page a run collected page 1 and then stopped with "Next page did not load in
time". Two weaknesses in that design explain it:

- The Next control was the first element in the whole document matching "Next". Vendor
  Central has other widgets with a Next button (tips, carousels), which appear before the
  table, so the click went to the wrong control and the table never changed.
- "The page changed" was judged on a signature of every table row and PDF link on the page.
  Anything else that keeps changing (timestamps, banners) made the state never settle.

## Decision

- **Find Next from the Agreements table outward.** Walk up to 8 ancestor levels from the
  detected table. At each level, rank Next-like controls: inside a pagination bar first, then
  placed after the table, then anything else. If no Next exists, click the page number after
  the current one. If a pagination bar is in scope but none of its controls is clickable, it
  is the last page. Never fall back to a Next elsewhere on the page.
- **Judge page changes by agreement IDs only.** `pageState()` returns `agreementKey` (the
  table's agreement IDs). The next page has loaded when that key is non-empty, differs from
  the previous page and is stable for 3 polls. Pages without the table keep the old
  signature.
- **Click like a user, then retry.** The first click is a trusted mouse click through the
  debugger at the control's position. If the agreements are unchanged after 8 seconds, it
  clicks again with `element.click()` (or the reverse) and waits up to 30 seconds.
- **Survive full page loads.** Polling re-injects the scanner and ignores errors while the tab
  navigates.
- **Diagnostic logs.** Logs which control was clicked and why a page change failed: the same
  agreements, or the table never finished loading.

## Alternatives Considered

- **Keep a document-wide search with a stricter label match.** Unrelated widgets use the same
  "Next" text, so a label alone can't tell them apart.
- **Ignore specific widgets by selector.** Fragile, and unknown widgets on the real page would
  still break it.

## Consequences

- If the real pager uses markup none of the heuristics recognise, the log now names what was
  clicked, and the user can send the pager's outer HTML.
- The mock page now has a ticking clock and an earlier unrelated "Next" button, so end-to-end
  runs cover both failure causes.
