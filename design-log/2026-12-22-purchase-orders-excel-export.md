# Purchase Orders (Manage POs › All) exported to Excel

**Date:** 2026-12-22
**Status:** accepted
**Author:** collaborative

## Context

The user wants the **Orders › Purchase Orders** page added to the Excel reports tab
([Payments and chargeback reports exported to Excel](2026-12-02-payments-reports-excel-export.md)).
The export covers the **Manage POs** tab's **All** sub-tab, for an order date range the user
picks.

Findings from the live Shurhold Industries (US) session in DevTools on 2026-12-22. The page
is `/po/vendor/members/po-mgmt/manageposs?tabId=all` (the "new experience" AG Grid page).

- The grid loads from `POST /po-api/vendor/members/po-mgmt/search/search-po-headers`, sent
  with JSON and only the session cookies (no CSRF header). The All sub-tab's body is:

  ```json
  {"getTotalNumOfResults": true, "pageSize": 1000, "sortOrder": "DESC",
   "vcpoHeaderSortField": "OrderDateUTC",
   "vcpoHeaderSearchCriteria": {"cancellationDeadlineFrom": null, "cancellationDeadlineTo": null,
     "consolidationIdList": [], "fcIds": [], "handoffWindowStartFrom": null,
     "handoffWindowStartTo": null, "handoffWindowEndFrom": null, "handoffWindowEndTo": null,
     "orderDateFrom": 1796054400000, "orderDateTo": 1797868799999, "orderIds": [],
     "vendorList": [], "vendorFacingStatus": []},
   "vcpoItemSearchCriteria": {"externalIdList": [], "fnskuList": [], "vendorSkuList": [],
     "merchantSkuList": [], "itemOpen": null},
   "fetchCancellationData": false, "fetchCompleteItemData": false,
   "fetchPriorityData": true, "needsAttentionReasons": []}
  ```

  The Confirmed and Closed sub-tabs send the same body with `vendorFacingStatus` set to
  `["CONFIRMED"]` or `["CLOSED"]`. All sends `[]`.
- `orderDateFrom`/`orderDateTo` are epoch ms for **local** midnight and local 23:59:59.999 in
  the browser's time zone (UTC+8 in this session): 12/01/2026 → `1796054400000`.
- The answer is `{payload: [...], lastEvaluatedKey, nextPageNumber, totalRecords, done}`.
  Beyond 1,000 rows, `done` is `false` and `lastEvaluatedKey` is a cursor string such as
  `"[1775023427000,\"2RDMOQTX\"]"` (order date, PO). Sending it back as a top-level
  `lastEvaluatedKey` gives the next page. Two years (2,193 POs) came back as
  1,000 + 1,000 + 193 rows, all unique. The server rejects unknown body fields with HTTP 400.
- No range limit was found: 31, 92, 183, 365 and 731 days were all accepted.
- Row fields used: `poId`, `vendorStatus`, `vendor`, `totalQuantity` (the "PO items" column
  is the number of line items), `orderDate`, `shipLocation`, `fcSanCode`, `freightTerms`,
  `handOffStart`/`handOffEnd` (window), `cancellationDeadline`, `cancellationState`,
  `foreignCurrencyCode`, `purchasingEntity`, `shippingAddress`, and the per-stage counts
  `submitted`, `accepted`, `asn`, `received`, `cancelled`, each
  `{items, quantity (cases), inventoryQty (units), totalCost}`.
- Status values are codes (`po_app_vendor_facing_status_confirmed`/`_closed`,
  `po_app_freight_collect`, `po_app_cancellation_state_not_cancelled`/`_partially`/`_fully`).
  The grid shows them as words ("Confirmed", "Collect").
- The grid's "Remaining quantity" uses different math for cases and units. Cases are
  `max(0, accepted − received − cancelled)` and units are `max(0, accepted − received)`.
  For example, PO 2KYMG7LE (accepted 42, received 39, cancelled 3) shows "0 cases (3 units)".

## Decision

- **New page `purchase-orders`** in `REPORTS`, labelled
  `Orders › Purchase Orders › Manage POs (All)`. The date range filters on order date. It
  runs as one search (`chunkDays: 0`) and pages on `lastEvaluatedKey` until `done`, an empty
  page, or a page that adds no new PO. It uses the page's own `pageSize` (1,000).
- **Dates follow the browser's time zone, like the page.** The request turns From/To into
  local midnight and local end of day. In the sheet, order date, window start/end and
  cancellation deadline are written as the local calendar day, so they match the grid.
  (The other reports use UTC, because their pages do.)
- **Columns** follow the All grid, in its order. Quantities are split into numeric
  cases and units columns, and costs are numbers with a Currency column. Codes become the
  grid's words. Extra columns not in the grid: cancellation status, purchasing entity and the
  ship-to address. "Remaining quantity" copies the grid's math (see above).
- **No per-item files.** There is no per-PO download to bundle, so the "Also export each item"
  checkbox is hidden for this page, as it is for Chargebacks.
- Opening the popup on a `/po/vendor/members/po-mgmt` page preselects Purchase Orders.

## Alternatives Considered

- **The page's "Export PO to Excel" button.** It exports only what the grid has loaded, which
  is capped at 1,000 rows ("1,000+ hidden"), and it goes through the page's own download flow.
- **`pageSize: 5000` in one call.** This returned all 2,193 rows in testing. Paging at the
  page's own size is closer to what the page does and keeps each answer small.
- **Calling Confirmed and Closed separately.** All (`vendorFacingStatus: []`) already
  includes every status, Unconfirmed too.

## Consequences

- Exports from a machine in another time zone filter and show order days in that time zone,
  just as the page does there.
- If Amazon changes this internal endpoint, only this report breaks, and the error names the
  call and the HTTP status.
- PO line items (ASINs per PO) are not exported. That's the "PO items" view, a separate
  request that could be a later addition.
