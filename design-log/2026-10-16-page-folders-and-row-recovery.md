# Page folders and row recovery

**Date:** 2026-10-16
**Status:** accepted
**Author:** collaborative

## Context

A 49-page run on the real Vendor Central page produced 453 PDFs, but its log showed three
problems:

- Every page had a bogus item, "Review Co-op agreements … CRITICAL 2 agreements await
  acceptance", which failed with "No download started". It is a notification banner in
  another frame. That frame has no Agreements table, so the scanner's generic PDF heuristics
  ran there and picked up the banner as a button.
- From the middle of page 47 onwards, every agreement failed with "Element is no longer on
  the page". Vendor Central had redrawn the table, so every stored link element was gone.
  Failed agreements were also marked as handled, so they were never tried again.
- The run ended on page 49 without a "Reached the last page" line. The reason for stopping
  was only in the popup status, not in the log.

The user also asked for the ZIP to group PDFs into one folder per page.

## Decision

- **Only table rows when the table exists.** In `scanTab`, if any frame reports the
  Agreements table (`mode: 'print'`), items from every other frame are dropped.
- **Re-find rows by Agreement ID.** `clickItem(id, agreementId)` falls back to rescanning the
  table and clicking the row with the same Agreement ID when the stored element is
  disconnected. If the ID is no longer in the table, it returns `missing`.
- **Retry once per page.** Failed agreements are collected during the page. After the last
  row, the extension closes any open agreement window and rescans the page. It then retries
  each failed agreement once through its fresh element. Only successes are marked handled, so
  an agreement that failed can still be collected if it appears again.
- **Page folders.** With "Go through every page" on, files go to
  `<folder>/Page NN/<Agreement ID> - <Title>.pdf`, both in the ZIP and in individual-file
  mode. File-name de-duplication is per page folder. Log lines include the page folder.
- **Log why a run stopped.** Errors and cancellations are written to the log before the ZIP
  is built.

## Alternatives Considered

- **Rescan before every row.** That is one more script round-trip per agreement, and it
  doesn't help when a redraw happens between the scan and the click. Re-finding only when the
  element is gone is cheaper and covers the same case.
- **One flat folder with a page prefix in each file name.** The user asked for folders.

## Consequences

- The mock page redraws its table after every agreement window closes, and has a
  notification banner in an iframe, so end-to-end runs exercise both fixes.
- Page numbers are padded to 2 digits. With more than 99 pages, "Page 100" sorts by name
  between "Page 10" and "Page 11", though Windows Explorer's natural sort still orders it
  correctly.
