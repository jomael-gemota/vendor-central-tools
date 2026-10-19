# Canada: legacy contracts page in a frame

**Date:** 2026-10-19
**Status:** accepted
**Author:** collaborative

## Context

Follow-up to [non-us-agreements-frame](2026-10-19-non-us-agreements-frame.md). The user
saved the Lenox Canada page with **Save page HTML for support**. The frame
`vendor-central-content` (`/gp/vendor/members/contracts/start`, sandboxed, same origin as
the VC Next shell) holds the same Agreements table as the US page:

- the same columns, but hyphenated: "Agreement-ID", "Related Agreement-ID",
  "Effective-date";
- the same title links (`a.a-link-normal` inside `data-action="view-completed-agreement"`);
- the same AUI modal with a **Print** button;
- the same `ul.a-pagination`, here with `li#CoopAgreementsTable-pagination-next`.

Differences that broke detection or would break the run:

1. The ID column regex required whitespace, so "Agreement-ID" never matched and the table
   was ignored.
2. Every tab (Pending/Completed × Co-op/Purchasing terms/Tax) keeps its table in the page,
   with inactive ones under `.aok-hidden` / `aria-hidden="true"`. The page also has a hidden
   `melodic-templates` copy of the pager containing a "Next→".
3. Trusted debugger clicks were only used in the top frame. In the agreements frame, Print
   and Next fell back to `element.click()`. Without a user gesture, Chrome can block the
   print tab that Print opens.

## Decision

- Header matching allows `-` or `_` between "Agreement" and "ID".
- `scanAgreementTable` tries visible tables first, then hidden ones. A hidden table is
  anything under `[aria-hidden="true"]`, `.aok-hidden` or `[hidden]`.
- `printTarget()` and `nextTarget()` convert their point into top-level viewport coordinates
  by adding each `frameElement`'s position, border and padding up to the top window. If any
  frame up the chain is cross-origin, or the point is outside the viewport, the target is
  reported unreachable and the script click is used, as before.
- The background asks the agreement's own frame for the Print position, and asks every frame
  for the Next position, using the first frame that has one.
- The mock server gains `/vcnext/finance-ca`. It loads the agreements fixture, with
  hyphenated headers, inside a sandboxed `vendor-central-content` frame, the same way as the
  real page.

## Alternatives Considered

- **Open the frame URL in its own tab and run there.** That's an extra step for the user,
  and Vendor Central may redirect a framed-only page.
- **Use `webNavigation.getAllFrames` for frame offsets.** It needs a new permission and still
  doesn't give pixel positions; `frameElement` does, because the frames are same-origin.

## Consequences

- Canada and similar accounts work without any setting. The US flow is unchanged; both mocks
  pass end to end (7/7 PDFs, 3 pages).
- Browser zoom other than 100% isn't accounted for in frame offsets; the script click
  fallback still applies when the point misses.
