# Start at page

**Date:** 2026-10-19
**Status:** accepted
**Author:** collaborative

## Context

The user had already collected some pages by hand and wanted a run to start partway through
the table, for example at page 30 of 44. Until now a run started on whatever page the table
showed, and called that page "Page 01" in the ZIP and the log.

## Decision

- **Real page numbers.** `pageState()` now reports `pageNumber`, read from the table's own
  pager: the nearest `a-pagination`-style pager that isn't hidden and shows a current number
  (`.a-selected`, `aria-current`, …). Page folders and log lines use that number, and fall
  back to counting from 1 if no number can be read.
- **Start at page field.** It sits in the popup footer next to Download, and shows "Table is
  on page N" after a scan. The Download button reads "Download pages N–last as ZIP". The
  value applies to one run only and isn't saved, so a later run doesn't skip pages by
  surprise. It's hidden when "Go through every page" is off.
- **Navigation.** `goToPage` repeats steps until the table reports the target page. Each step
  clicks the visible page number closest to the target, or Next / Previous when none is
  closer (AUI pagers only show a few numbers, for example `1 2 3 … 44`). It uses a trusted
  click with frame offsets, falls back to a script click, and waits for the page to change
  by Agreement IDs, the same as Next.
- **Out of range.** If no control gets closer, the run stops with "Page N doesn't exist; the
  table ends at page M." No ZIP is created, because nothing was collected.

## Alternatives Considered

- **Tell the user to page there by hand first.** That already worked for the starting point,
  but the folders were numbered from 1. Also, clicking through 30 pages by hand is the kind
  of work the extension is meant to save.
- **"Skip agreements already in a previous ZIP".** That's more precise but needs the old
  ZIP; the user thinks in pages.
- **An end page too.** Not requested; cancelling the run saves what's collected anyway.

## Consequences

- Runs started anywhere name their folders correctly, so ZIPs from separate runs merge
  cleanly.
- Getting to page N takes up to about N page loads when the pager only shows neighbouring
  numbers.
