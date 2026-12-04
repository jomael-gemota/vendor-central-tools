# Payments and chargeback reports exported to Excel

**Date:** 2026-12-02
**Status:** accepted
**Author:** collaborative

## Context

The user wants six more Vendor Central tables extracted for a date range they choose. Each
run covers one page and produces one Excel file. They pick the page from a dropdown, then set
the range:

| Page | What the page loads (found in the live account) | Limits seen |
| --- | --- | --- |
| Payments › CoOp › CoOp Deductions | `GET /hz/vendor/members/coop?from_date_m/d/y&to_date_m/d/y`: server HTML; all rows are in `kat-data-table#kat-invoice-table[rowdata]` (JSON) | Range ≤ 365 days (inclusive); longer ranges get HTTP 422 / "Date range cannot exceed 365 days". No paging. |
| Payments › CoOp › Audit Postings/Deductions | `GET /hz/vendor/members/coop/resource/audit-claims/list?startDate&endDate` (ISO dates): JSON `{invoices, nextPageStart}` | A three-year range was accepted (90 rows, `nextPageStart` null). |
| Payments › Invoices (Submitted, all statuses) | `POST /invoice-management/api/getSearchTableResult` with the page's own body (`dateRangeQuery` in epoch ms, UTC days) | 15 rows per page whatever `pageSize` says; walk `pageNumber` until a short page. |
| Payments › Remittance | `POST /hz/vendor/members/remittance/home` with the page's `remittanceSearchForm` fields (`date-range-option=CUSTOM`, `from-date`/`to-date` as M/D/YYYY); all rows are in `script#remittanceHeaderTable-melodic-data` | `to − from` ≤ 90 days, else "Please use a valid date range". |
| Payments › Dispute Management | `POST /disputes/api/listDisputes` `{pageNumber, pageSize: 100, searchCriterion: "DISPUTE_CREATION_DATE_RANGE", creationDateRange}`; needs header `anti-csrftoken-a2z` from that page's `<meta>` | Long ranges accepted; walk `pageNumber` while `hasNextPage`. |
| Reports › Operational Performance › Chargebacks List | `POST /kt/vendor/members/performance-api/chargebacks` `{dateFilter: {sourceCreationDate: {startDate, endDate}} (epoch s), fromIndex, pageSize, queryFilter}` | `pageInfo.totalCount` stops at 10,000 (Elasticsearch-style window). November 2026 alone has 7,119 rows. `pageSize: 1000` works. |

All of these are same-origin calls that only need the session cookies (plus the disputes
token, and the remittance form fields that hold their own CSRF token).

## Decision

- **Popup.** A third tab, **Excel reports**, has a page dropdown, an issue-type dropdown
  (chargebacks only, default all), From/To dates and **Export to Excel**. It works from any
  signed-in Vendor Central tab, so the user doesn't have to navigate first. Choices are
  remembered (`reportsV1`).
- **Runs in the page.** The background (`startReportRun`, run `mode: 'report'`) injects one
  self-contained function (`vcPageRequest`) into the tab's main world, the same way the
  inventory export does. It:
  - fetches JSON, or HTML that it parses with `DOMParser` (service workers have no DOM);
  - reads the disputes token by fetching `/disputes/manage-disputes` and reading its meta tag;
  - reads the remittance form by fetching the Remittance page and copying its form fields.

  No navigation and no clicking are needed.
- **Pure logic in `src/lib/payment-reports.js`.** It holds report definitions, range
  splitting, request builders, row mappers and column lists. The background, the popup and
  the unit tests share it.
  - The range is split per page limit: CoOp and Audit into 365-day pieces, Remittance into
    90-day pieces.
  - Chargebacks start with 31-day pieces. A piece whose `totalCount` reaches 10,000 is cut in
    half until it fits. A single day that still hits the cap is kept, and the log warns that
    it may be incomplete.
  - Rows are de-duplicated by their ID.
- **Excel output.** `src/lib/xlsx.js` is a dependency-free SpreadsheetML writer.
  - Sheet 1 holds the data, with a bold, frozen header row, an autofilter and column widths.
  - Dates are real Excel dates (UTC, as Vendor Central's APIs return them). Amounts are
    numbers, with currency in its own column.
  - Sheet 2 ("About") records the page, range, filters, row count and time of export.
  - Chargebacks have per-type attributes, so their columns are the fixed fields plus every
    attribute key found, sorted.
- **Saving.** The offscreen document already zips files into a blob URL, and it packs the
  XLSX parts with the existing ZIP writer. Sheet XML is sent in chunks
  (`zip-add` with `append`) to stay under Chrome's message size limit. Excel builds pass
  `compress: true`: the offscreen page deflates each part with the browser's
  `CompressionStream('deflate-raw')` and the writer stores it as method 8. In testing,
  15,268 chargebacks with 113 columns came to 36 MB uncompressed. Agreement PDF ZIPs stay
  stored, because PDFs barely compress. It is saved as
  `Downloads/VendorCentral <Page> <from> to <to>.xlsx`.
- **Requests.** Calls are at least 400 ms apart. HTTP 429 and 5xx are retried with the
  inventory export's backoff (`throttleDelayMs`). Cancel keeps what was collected and still
  writes the file.

## Alternatives Considered

- **Scraping the rendered tables page by page** (clicking pagers). Slower and fragile, and
  several pages render through web components / iframes. The page's own data calls give the
  same rows with exact values.
- **The pages' own Export buttons.** These aren't available on every page. Where they exist
  (CoOp, Disputes) they run asynchronous report jobs with different columns, and Invoices'
  `isExportAllCall` returns 0 rows.
- **A spreadsheet library (SheetJS).** Adds a dependency and a vendored blob to a no-build
  extension. The subset of XLSX needed is small.
- **CSV.** The user asked for Excel. XLSX also keeps dates and numbers typed.
- **Writing to a picked folder** (as the inventory export does). One file per run means at
  most one Save As window, so the simpler `chrome.downloads` path is enough.

## Consequences

- Column choice follows the API fields, not the on-screen labels word for word. Dispute
  type and status codes are translated with the labels in the disputes bundle, and unknown
  codes are kept as-is.
- If Amazon changes these internal endpoints, the matching report breaks on its own. The
  error names the call and the HTTP status.
- Audit Postings paging (`nextPageStart`) was never seen non-null. The loop sends it back as
  a query parameter and stops when a page adds no new IDs.
- "All Invoices" means the **Submitted** tab with every status, which is what the page
  shows by default. Rejected and draft invoices are not included.
- Very large chargeback ranges (≈85k rows a year) produce a large file and take a few
  minutes.
