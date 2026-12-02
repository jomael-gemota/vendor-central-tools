# Excel reports: also export each item, packed in one ZIP per export

**Date:** 2026-12-02
**Status:** accepted
**Author:** collaborative

## Context

[Payments and chargeback reports exported to Excel](2026-12-02-payments-reports-excel-export.md)
gives one `.xlsx` per export that lists the rows of a page's table. The user also wants the
file behind each row: each invoice, remittance, CoOp deduction, audit posting and dispute.
CSV or Excel is preferred, and PDF is fine where it's the only format. Chargebacks have no
per-row file, so they stay list-only.

The user chose:

- **Packaging.** One ZIP per export, holding the list `.xlsx` and an `items/` folder.
- **Option.** An **Also export each item** checkbox, on by default, so a quick list-only
  export is still possible.
- **Dispute attachments.** Include each dispute's uploaded attachments as well.

Per-row downloads found in the live account. All are same-origin requests that use the session
cookies, so they can run in the page the same way as the list requests:

| Page | Request per row | Format |
| --- | --- | --- |
| CoOp Deductions | `GET /hz/vendor/members/coop/resource/invoice/download?invoiceNumber=<INVOICE_NUMBER>&agreementNumber=<AGREEMENT_NUMBER>&fileType=CSV&currentURL=<coop page url>` | CSV (the row menu's "Download invoice CSV") |
| Audit Postings | `GET …/audit-claims/backup-reports/list?invoiceNumber=<invoiceId>&vendorId=<vendorId>` returns `{backupReports: [names]}`, then `GET …/audit-claims/backup-report?reportPath=<name>&vendorId=…&invoiceNumber=…` for each name | XLSX backup reports (0..n per row) |
| All Invoices | `GET /invoice-management/api/viewPrintableInvoice?invoiceNumber=<vendorInvoiceNumber>&payeeCode=<payeeCode>&marketscopeId=<marketplace>` | PDF (the only per-invoice format offered) |
| Remittance | `GET /hz/vendor/members/remittance/resource/download?marketplaceId=<id>&paymentIds=<Payment ID>` | XLSX ("Remittance payments": the payment header and the invoices it paid) |
| Manage Disputes | `POST /disputes/api/getDispute {disputeId, marketplace, vendorGroupId}` (token header as for the list). `vendorGroupId` comes from `GET /disputes/api/getVendorContext` → `marketscopeToVendorGroups[<marketplace>][0].vendorGroupId` | JSON. The page's own **Download** button builds a CSV from it in the browser |
| Dispute attachments | `POST /disputes/api/getDocuments` (same body) returns `{documents: [{fileName, fileKey, fileSource}]}`, then `GET /disputes/api/downloadAttachment?fileKey&fileName&disputeId&fileSource&marketplace&vendorGroupId` for each file | As uploaded (PNG, PDF, XLSX…) |
| Chargebacks | none | — |

## Decision

- **Popup.** Add an **Also export each item** checkbox under the date range on the Excel
  reports tab. It's on by default, hidden for Chargebacks, and remembered in `reportsV1`.
- **Output.**
  - Checkbox off, or Chargebacks: unchanged, `VendorCentral <Page> <from> to <to>.xlsx`.
  - Checkbox on: `VendorCentral <Page> <from> to <to>.zip`, containing:
    - `VendorCentral <Page> <from> to <to>.xlsx`, the same list workbook as today;
    - `items/`, one file per row (Audit can have several per row):
      - `CoOp <invoice number>.csv`
      - `Audit <invoice id> <report name>.xlsx`
      - `Invoice <invoice number>.pdf`
      - `Remittance <payment number> (<payment id>).xlsx`
      - `Dispute <dispute id>.csv`, plus `Dispute <dispute id> attachments/<file name>` for
        each attachment
    - `items/_not exported.csv`, only when something failed: one line per row with the
      error.
- **Disputes CSV.** It's built in the background from `getDispute` in the same layout as the
  page's Download: a "Dispute Summary" block (ID, type, status, reason, marketplace,
  currency, amounts, created on, title, justification), then a "Line Items" table with one
  row per `disputeLineItems` entry, repeating its parent line's fields (invoice/return ID,
  shipment request, vendor code, dates, warehouse, PO, ASIN, cost, quantities, amounts,
  reason, comment). Columns that are empty for every row are left out, because the fields
  differ by dispute type. Type and status are translated with the existing label maps.
  Reason codes stay as codes, because the API doesn't send their text.
- **Dispute attachments** are downloaded too (user decision). They're fetched as-is, with
  one request per file.
- **Flow.** The list is collected first, exactly as today. Then each row's file is fetched
  one at a time through the injected `vcPageRequest`. A new `parse: 'binary'` mode returns
  base64 plus the content type. Progress shows "Items 120 / 1,966". The same pacing rules
  apply: at least 400 ms between calls, backoff on 429 and 5xx, and the 5-strike stop.
- **Item-level failure.** A row whose file fails (an HTTP error, or HTML where a file was
  expected, such as a sign-in page) is retried once. If it fails again it's listed in
  `_not exported.csv` and the run moves on. Cancel, or the strike limit, still saves the ZIP
  with what was done so far.
- **Packing.**
  - A new `zip-pack` message makes the offscreen document zip the workbook parts it holds
    into one `.xlsx` entry. That entry stays in the outer ZIP instead of being downloaded.
  - Item files are streamed in with `zip-add` (chunked, as before).
  - `zip-add` accepts `store: true` for files that are already compressed (PDF, XLSX,
    images). With `compress: true`, every other entry is deflated, and the deflated copy is
    kept only if it's smaller.
  - The finished ZIP is saved with `chrome.downloads`.
- **Code layout.**
  - `src/lib/payment-reports.js` gets pure helpers, shared with the tests:
    - `itemRequests(reportId, row, ctx)`
    - `itemFileName(...)`
    - `disputeCsv(dispute)`
    - the safe-filename logic
  - `src/background.js` runs the item phase and feeds the offscreen ZIP.

## Alternatives Considered

- **A separate ZIP of items next to the list `.xlsx`.** Rejected by the user; one file per
  export.
- **Clicking each row's own export link in the page.** Slow, opens Save As windows, and
  depends on the rendered table. The links resolve to the same GET requests used here.
- **Disputes as XLSX.** Would keep numbers typed, but the page's own per-dispute export is
  CSV. Matching it keeps the file familiar.
- **CoOp invoice PDF or backup report instead of CSV.** The user prefers CSV/Excel. The CSV
  is the invoice itself.
- **Batching remittance downloads** (`paymentIds` takes a list). Gives one combined file,
  not one per payment.
- **Leaving out dispute attachments.** The vendor already has these files, but the user
  wants each export to be complete.

## Consequences

- **Exports take much longer.** Roughly one request per row (Audit: 1 + n; Disputes: 2 plus
  one per attachment), about 0.5–1.5 s each. A month of invoices (~2,000 rows) is about 20–45 minutes. The list-only checkbox
  keeps the quick path.
- **ZIPs can be large.** Invoice PDFs are the main cost. The ZIP is built in the offscreen
  document's memory, as agreement ZIPs already are.
- **Breakage is per page.** If Amazon changes one of these endpoints, that page's items end
  up in `_not exported.csv` while the list workbook still exports.
- **Vendor groups.** If a marketplace has more than one vendor group, disputes use the first
  one listed.
- **Remittance filename.** The remittance file name uses Payment ID as well as the payment
  number, because the download endpoint takes the ID.
