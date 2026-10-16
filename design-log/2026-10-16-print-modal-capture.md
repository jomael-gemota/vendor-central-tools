# Capture agreements from the title modal's Print output

**Date:** 2026-10-16
**Status:** accepted
**Author:** collaborative

## Context

Supersedes the detection approach in
[the extractor design](2026-10-16-vendor-central-agreement-extractor.md); keeps the ZIP and
pagination behaviour from [ZIP output](2026-10-16-zip-output-and-full-pagination.md).

A screenshot of the real page showed the Agreements table (columns Title, Agreement ID,
Related Agreement ID, Effective date, Expiry date, Vendor code, Funding Type, Status, …,
with CoOp / Purchasing terms tabs). The agreements are not PDF files. Clicking a **title link**
opens a modal, and the modal's **Print** button is what the user saves as PDF.

## Decision

- **Row detection:** find a table whose header has a "Title" column and an "Agreement ID"
  column. Each body row becomes an item whose action is "open the title link". Names are
  `<Agreement ID> - <Title>`. When no such table exists, the earlier PDF-link heuristics
  still run as a fallback.
- **Per agreement:** click the title link, wait until a visible dialog with a Print control
  appears and its text stops changing, then click Print.
- **Print capture:** before clicking Print, a main-world hook replaces `window.print` (top
  window, same-origin iframes, and windows opened with `window.open`) so no print dialog
  appears. The hook records which window asked to print, plus an HTML snapshot of it.
  - Top window printed: `chrome.debugger` → `Page.printToPDF` on the tab. This applies the
    page's print stylesheet, so the output matches Print → Save as PDF.
  - An iframe or popup window printed: its HTML snapshot (with a `<base>` for relative URLs)
    is loaded into a temporary background tab via `Page.setDocumentContent` and printed
    there.
  - A popup that prints itself before the hook can attach: that tab is printed directly
    once loaded, then closed.
- Then the modal is closed (close button, else Escape) and the next row follows. Pagination
  and ZIP assembly are unchanged.
- The debugger is attached once per run and detached at the end. Chrome shows its
  "started debugging this browser" bar meanwhile; dismissing it cancels the run, and a
  partial ZIP is still saved.

## Alternatives Considered

- Client-side HTML→PDF (html2canvas + jsPDF): image-based, blurry text, no print CSS, adds a
  large dependency.
- Letting the real print dialog open: the extension can't drive Chrome's print preview.
- Always printing an HTML snapshot: loses state the live page has; used only when the print
  happens outside the top window.

## Consequences

- Adds the `debugger` permission (an install-time warning).
- If Vendor Central's Print handler changes the page and undoes it straight after `print()`
  returns, the top-window capture may miss that state. Needs checking on the real page.
- Only the currently selected tab (CoOp or Purchasing terms) is processed per run.
