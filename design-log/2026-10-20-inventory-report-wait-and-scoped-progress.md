# Longer report wait, skip slow weeks, progress per tab

**Date:** 2026-10-20
**Status:** accepted
**Author:** collaborative

## Context

[Inventory weekly CSV export](2026-10-20-inventory-weekly-csv-export.md) polls the Download
Manager for up to 5 minutes per week. Some weeks take Amazon longer than that to build, so they
time out, get retried (re-requested) up to three times and once more at the end, each time
waiting another 5 minutes for a report that is still building.

The popup has one progress card for both kinds of run, and it isn't tied to a tab, so an
Inventory export's progress also shows under **Agreement PDFs** (and the reverse).

## Decision

- **Wait up to 15 minutes** for each week's report.
- **A week still not ready after 15 minutes is skipped**: no retry, no new request; the run
  moves on to the next week. It counts as failed and is logged as skipped. Other errors keep
  the existing retries and final pass.
- **Last look for skipped weeks.** At the end of the run, the Download Manager is listed once
  more; a skipped week whose original export has finished by then is saved. Nothing is
  re-requested. Weeks still missing are listed in "Weeks to export again".
- **Progress per tab.** In the popup the progress card is shown only under the tab matching the
  run (`mode: 'inventory'` → **Inventory CSVs**, otherwise **Agreement PDFs**). The other tab's
  start button stays disabled and says which kind of run is in progress, since there is still
  a single run at a time.

## Alternatives Considered

- **Keep retrying timed-out weeks.** Each retry re-requests the report and waits again, which
  is what made slow weeks cost 20+ minutes. Not chosen.
- **Two progress cards / allow both runs at once.** Would need separate run records and cancel
  flags in the service worker; not asked for.

## Consequences

- A run with many slow weeks can take up to 15 minutes per such week.
- Skipped weeks that Amazon finishes later are picked up at the end only if the Download
  Manager still lists them; otherwise they have to be exported again with a shorter range.
