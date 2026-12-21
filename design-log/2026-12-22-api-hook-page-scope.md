# API hook only on the pages it records

**Date:** 2026-12-22
**Status:** accepted
**Author:** collaborative

## Context

`src/content/api-hook.js` ([Inventory weekly CSV export](2026-10-20-inventory-weekly-csv-export.md),
[Disputes vendor-group scope](2026-12-08-disputes-vendor-group-scope.md)) wrapped `fetch` and
XHR on every Vendor Central page. On Orders › Purchase Orders › Manage POs, one of the page's
own requests failed ("Failed to fetch"), and the page didn't handle the rejection. Chrome put
it on the extension's Errors page, because the wrapper was the only frame in the stack.
Adding a no-op `catch` to the wrapper's promise didn't help: the page chains its own
`.then()`, and that derived promise is the one left unhandled.

## Decision

The hook wraps `fetch` and XHR only on pages whose path starts with `/retail-analytics/` or
`/disputes/`. Those are the only pages that call the recorded APIs
(`/api/retail-analytics/`, `/disputes/api/`). `__vcaeApiHook` is still defined everywhere, so
readers get an empty snapshot elsewhere, as before. The no-op `catch` stays, for requests the
page never awaits on the hooked pages.

## Alternatives Considered

- **Keep wrapping everywhere and swallow rejections.** Not possible without changing what the
  page's own code receives.
- **Narrow the manifest `matches` instead.** It would work, but `__vcaeApiHook` would no longer
  exist on other pages, and the readers would need their own checks.

## Consequences

- Page errors on other Vendor Central pages are no longer listed as extension errors.
- On the Dashboard and Disputes pages, a failed page request that the page chains but doesn't
  handle can still show up under the extension. That's cosmetic.
- If either app ever moves to another path, update `HOOKED_PAGES`.
