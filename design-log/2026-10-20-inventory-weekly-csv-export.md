# Inventory weekly CSV export

**Date:** 2026-10-20
**Status:** accepted
**Author:** collaborative

## Context

Besides agreement PDFs, the user needs the Retail Analytics **Inventory** report
(`/retail-analytics/dashboard/inventory`) as one CSV per Monday–Sunday week, from the week of
2024-10-14 to the week ending 2026-10-11 (104 weeks), for the US and the Canada accounts.
Doing this by hand means setting a custom date range, exporting, and downloading from the
Download Manager drawer 104 times per market.

The page exports in two steps, both `POST`s on `vendorcentral.amazon.com`:

1. `/api/retail-analytics/v1/request-report-download` with a `reportRequest` (time period,
   view settings, brand codes, currency, metrics), a `fileName` and `fileExtension: "csv"`.
   It answers `{ referenceId }`.
2. `/api/retail-analytics/v1/list-report-download-workflows` lists the Download Manager's
   exports, newest first: `status`, `fileName`, `workflowStartTime`, and a pre-signed S3
   `reportDataUrl` (valid for one hour) once `status` is `COMPLETE`. It does not echo the
   `referenceId`, and the same `fileName` appears once per export.

## Decision

- **A second function in the same popup.** On a `/retail-analytics/` page the popup shows an
  "Inventory weekly CSV export" card (market, first week, last week, Export button) instead
  of the agreements scanner. Other pages are unchanged.
- **Markets.** `src/lib/inventory-report.js` holds the two payloads exactly as the page sends
  them; only these differ:

  | Market | Brand codes (`brandPMC`) | Currency | File name |
  | --- | --- | --- | --- |
  | US | B205B, CA22S, CAMT9, CAMZ9 | USD | `Inventory_ASIN_Manufacturing_Retail_UnitedStates_Custom_MM-DD-YYYY_MM-DD-YYYY` |
  | CA | LE58J | CAD | `Inventory_ASIN_Manufacturing_Retail_Canada_Custom_YYYY-MM-DD_YYYY-MM-DD` |

  The user picks the market; it defaults to CA on `vendorcentral.amazon.ca`, US otherwise.
- **Weeks.** Every Monday–Sunday week from the Monday of the first date's week through the
  last week that ends on or before the last date. Defaults: 2024-10-14 and 2026-10-11.
- **Calls run in the page.** The service worker injects a function into the tab's main
  world, so the user's session cookies apply and nothing is stored by the extension.
- **CSRF token without asking for it.** A new main-world hook
  (`src/content/api-hook.js`, loaded at `document_start` like the print hook) records the
  request headers the dashboard itself sends to `/api/retail-analytics/` (its anti-CSRF
  header among them) and the body of its own Download Manager call. Our calls replay those
  headers. If the page hasn't made such a call yet, a `<meta name="…csrf…">` tag is used as
  the header instead. The token never leaves the page's memory.
- **One week at a time.** Request the report, then poll the workflow list every 3 seconds
  (up to 5 minutes) for the newest workflow with that `fileName` started after the request
  (with 2 minutes of clock tolerance; a matching `referenceId` wins if Amazon ever adds
  one). When it's `COMPLETE`, `chrome.downloads` saves `reportDataUrl` to
  `Downloads/VendorCentral Inventory/<market>/<fileName>.csv`, overwriting an earlier copy of
  the same week so reruns don't create `(1)` duplicates. A failed week is retried once,
  then logged and skipped.
- **Shared run state.** The run uses the existing `run` session record (`mode: 'inventory'`),
  so progress, the log, Cancel and Dismiss work as for agreements, and the two kinds of run
  can't overlap.

## Alternatives Considered

- **Ask for the CSRF token and cookies and store them.** They expire, and storing session
  secrets in the extension is a risk. Replaying what the page sends needs nothing from the
  user except having the dashboard open.
- **Request all 104 weeks first, then download.** Faster, but floods the Download Manager
  and risks throttling; one at a time also makes "which week failed" obvious.
- **Click through the page's own date picker and Export button.** Much slower and brittle
  against UI changes; the API payload is what the button sends anyway.
- **Bundle the CSVs into a ZIP.** Not requested; the user wants the files in Downloads.

## Consequences

- The dashboard has to be (re)loaded after the extension is installed or updated, so the
  hook sees one of its API calls. The error message says so on HTTP 401/403.
- The Canada payload is sent from `vendorcentral.amazon.com` too. If Amazon decides the
  market from the account selected in Vendor Central rather than from the payload, the user
  must switch accounts before exporting Canada. Unverified.
- If the dashboard never calls the workflow list before we do, its body falls back to `{}`.
  Unverified against the real endpoint.
- About 104 sequential exports per market; the duration depends on how fast Amazon builds
  each report.
