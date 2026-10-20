# Slower polling and backoff on HTTP 429

**Date:** 2026-10-20
**Status:** accepted
**Author:** collaborative

## Context

Runs started logging `list-report-download-workflows returned HTTP 429: You are sending too many
requests` and retrying weeks. The causes, from
[Inventory weekly CSV export](2026-10-20-inventory-weekly-csv-export.md) and
[Longer report wait](2026-10-20-inventory-report-wait-and-scoped-progress.md):

- The Download Manager list is polled every 3 seconds: 20 calls a minute, up to 300 per week
  now that a week may wait 15 minutes.
- A 429 counted as an ordinary error: 5 in a row (about 15 s) failed the week, which was then
  **requested again** 5 s later. That adds load while Amazon is already throttling, and leaves
  duplicate reports in the Download Manager.

## Decision

- **Poll less often.** First check after 10 s, then 15 s, 20 s, and every 30 s after that. A
  report that takes minutes is found at most 30 s late.
- **Back off on 429 instead of failing.** Any Retail Analytics call that gets HTTP 429 waits
  and tries the same call again: as long as `Retry-After` asks, otherwise 30 s, doubling per
  429 in a row up to 5 minutes, at most 6 tries. The wait is logged and Cancel still works
  during it.
- **Never re-request because of throttling.** A list call still throttled after its tries
  just means another poll later; the week can only end by finishing or by the 15-minute skip
  (and the end-of-run check for skipped weeks). A report request still throttled after its
  tries fails the week without the quick 5/20/60 s retries; it gets the final pass.
- **Pace the whole run.** At least 2 s between any two calls; each 429 doubles that gap (up
  to 30 s) and each success shrinks it by 10% back towards 2 s. 5 s between weeks instead of 1 s.
- The delay rules (`pollDelayMs`, `throttleDelayMs`) live in `src/lib/inventory-report.js` so
  they're unit-tested.

## Alternatives Considered

- **Selling Partner Data Kiosk API**, which the 429 message suggests. It's the official route
  for scripted reports, but it needs a registered SP-API app, OAuth credentials and a
  different report format: a separate project, not a fix for this one.
- **Only lengthen the fixed poll interval.** Fewer 429s, but one would still fail and
  re-request the week.

## Consequences

- Amazon's limit isn't published, so 429s can still happen (for example if the dashboard's
  own Download Manager drawer is open and polling too); they now cost a wait instead of a
  re-requested week.
- Each week finishes up to about 30 s later than with 3 s polling. When Amazon throttles hard,
  a run can pause for several minutes.
