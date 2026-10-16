# Capturing the print tab Vendor Central opens

**Date:** 2026-10-16
**Status:** accepted
**Author:** collaborative

## Context

Refines [print-modal capture](2026-10-16-print-modal-capture.md). On the real page, the
agreement window's **Print** button opens a new `about:blank` tab and writes the agreement
("Promotional Allowance Agreement: Agreement #…") into it. Sometimes that tab shows Chrome's
print dialog and sometimes it doesn't, and the user then has to press Ctrl+P.

## Decision

- **A print tab always wins.** If Print opens a tab, that tab is printed with
  `Page.printToPDF`, whether or not it called `print()`. The extension never relies on the
  dialog appearing.
- **Wait for the content.** The tab starts empty and is filled by script, sometimes after a
  delay. Print only once it has text, `readyState` is `complete`, and its size has stayed the
  same for three polls (about 1.2 s), up to 30 s; then wait (time-limited) for images and
  fonts.
- **Suppress the dialog early.** The print hook moves to `src/content/print-hook.js` and is
  registered as a main-world content script at `document_start` on Vendor Central (all
  frames, including `about:blank`). It wraps `print()` and `open()` before page scripts run,
  so references the page saves at load still go through it. Frames and print tabs created
  after arming defer to whichever parent or opener armed them. The hook is also injected on
  demand for other pages. On the print tab, the debugger additionally replaces `print()` as
  soon as it attaches.
- **Never hang.** Every in-page call, debugger command and mouse click has a time limit. If
  a real print dialog does appear (which pauses the page's timers), the PDF is still taken
  from the tab, and the tab is then closed.

## Alternatives Considered

- Sending Ctrl+P or Enter to the print dialog: extensions can't control Chrome's print
  preview, and the result would land in Downloads rather than the ZIP.
- Using only the HTML snapshot taken when `print()` is called: misses the case where
  `print()` is never called.

## Consequences

- Vendor Central pages now load a small main-world script. It does nothing unless a run has
  armed it.
- A print tab that never gets any text fails that agreement with "The print tab stayed
  empty" after 30 s, and the run continues.
