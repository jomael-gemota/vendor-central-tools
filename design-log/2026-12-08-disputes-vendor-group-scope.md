# Disputes: name the marketplace and vendor group when there's no default

**Date:** 2026-12-08
**Status:** accepted
**Author:** collaborative

## Context

[Per-item report exports](2026-12-02-report-item-exports.md) and
[the Excel report export](2026-12-02-payments-reports-excel-export.md) send `listDisputes`
with only paging and the date range. The server then uses the vendor group of the signed-in
marketplace. That works for Lenox US (Cambridge). For Lenox Canada, page 1 fails:

> HTTP 400 (Authenticated vendor has no vendor group for the logged-in marketplace)

Findings from the live Lenox Canada session (DevTools, 2026-12-08):

- The site is `vendorcentral.amazon.com` with the "CA - Lenox" account selected. It is not
  `.ca`, so the site address alone doesn't give the marketplace.
- The page's own `listDisputes` body is
  `{pageNumber, pageSize, searchCriterion, disputeStatus, marketplace: "CA", vendorGroupId: 3140870}`.
  The only extra request header is `anti-csrftoken-a2z`.
- `getVendorContext` → `marketscopeToVendorGroups` is
  `{"CA": [{vendorGroupId: 3140870, default: true, …}]}`, with no US entry.
- The extension's date-range body plus `marketplace: "CA", vendorGroupId: 3140870` answered
  200: 100 rows, `hasNextPage: true`, and rows with `orgId: "CA"`. `getDispute` and
  `getDocuments` with the same pair also answered 200.

## Decision

- `api-hook.js` also records calls to `/disputes/api/`, kept apart from the Retail Analytics
  headers. The new method is `snapshotFor(prefix)`; `snapshot()` is unchanged.
- Before listing, the background reads that snapshot from every frame. From the page's last
  `listDisputes` body it keeps only the scope fields: keys matching
  market/vendor/group/org/scope/account. Filters and paging are left out. It also keeps the
  page's non-CSRF headers. These go into every list and item request.
- If page 1 still answers HTTP 400, `getVendorContext` is read once. The marketplace is the
  site's own (`.ca` → CA, `.com` → US…) when it has a vendor group, otherwise the first
  marketplace that has one. Within it, the group flagged `default` is used, else the first.
  The request is retried once with `{marketplace, vendorGroupId}`, and the choice is logged.
- The item phase uses the same marketplace and vendor group. It reuses the vendor context
  read for the list, and falls back to the list's marketplace when a row has no `orgId`.

## Alternatives Considered

- **Always send `marketplace` and `vendorGroupId`.** This might change the US request, which
  already works. Keeping the plain request first leaves US exactly as it is.
- **Only replay the page's captured body.** That needs the page to have loaded after the
  extension. The vendor-context fallback covers tabs opened before that, or exports started
  from another page.

## Consequences

- US exports send the same request as before, unless the page itself sends extra scope
  fields, in which case they match the page.
- If a marketplace has several vendor groups, the `default` one is used (items too).
- After the extension is reloaded, an open Vendor Central tab keeps the old hook until that
  tab is reloaded. The vendor-context fallback covers that case.
