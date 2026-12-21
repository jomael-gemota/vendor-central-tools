import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../src/lib/payment-reports.js');
const R = globalThis.VcaeReports;

const header = (sheet) => sheet.columns.map((c) => c.header);
const value = (sheet, row, name) => sheet.rows[row][header(sheet).indexOf(name)];

test('ranges split into inclusive pieces no longer than the page allows', () => {
  assert.deepEqual(R.splitRange('2026-01-01', '2026-01-10', 4), [
    { start: '2026-01-01', end: '2026-01-04' },
    { start: '2026-01-05', end: '2026-01-08' },
    { start: '2026-01-09', end: '2026-01-10' },
  ]);
  assert.deepEqual(R.splitRange('2026-01-01', '2026-12-31', 0), [{ start: '2026-01-01', end: '2026-12-31' }]);
  assert.deepEqual(R.splitRange('2026-02-01', '2026-01-01', 30), []);
  assert.deepEqual(R.splitRange('2026-02-30', '2026-03-01', 30), []);
});

test('CoOp pieces stay within 365 days and remittance pieces within 90', () => {
  const coop = R.splitRange('2024-01-01', '2026-12-02', R.REPORTS['coop-deductions'].chunkDays);
  const remittance = R.splitRange('2024-01-01', '2026-12-02', R.REPORTS.remittance.chunkDays);
  for (const piece of coop) assert.ok(R.daysBetween(piece.start, piece.end) <= 365);
  for (const piece of remittance) assert.ok(R.daysBetween(piece.start, piece.end) <= 90);
  for (const pieces of [coop, remittance]) {
    assert.equal(pieces[0].start, '2024-01-01');
    assert.equal(pieces.at(-1).end, '2026-12-02');
    for (let i = 1; i < pieces.length; i++) {
      assert.equal(R.daysBetween(pieces[i - 1].end, pieces[i].start), 2, 'pieces touch without overlapping');
    }
  }
  assert.equal(coop.length, 3);
});

test('a crowded chargeback range is halved down to single days', () => {
  assert.deepEqual(R.halveRange({ start: '2026-11-01', end: '2026-11-30' }), [
    { start: '2026-11-01', end: '2026-11-15' },
    { start: '2026-11-16', end: '2026-11-30' },
  ]);
  assert.deepEqual(R.halveRange({ start: '2026-11-01', end: '2026-11-03' }), [
    { start: '2026-11-01', end: '2026-11-02' },
    { start: '2026-11-03', end: '2026-11-03' },
  ]);
  assert.equal(R.halveRange({ start: '2026-11-01', end: '2026-11-01' }), null);
});

test('range validation explains what is wrong', () => {
  assert.equal(R.validateRange('invoices', '2026-01-01', '2026-02-01'), '');
  assert.match(R.validateRange('invoices', '', '2026-02-01'), /From and a To/);
  assert.match(R.validateRange('invoices', '2026-03-01', '2026-02-01'), /after/);
  assert.match(R.validateRange('nope', '2026-01-01', '2026-02-01'), /Unknown page/);
});

test('requests match what the Vendor Central pages send', () => {
  const piece = { start: '2026-11-17', end: '2026-12-02' };
  const coop = R.coopRequest({ start: '2025-12-03', end: '2026-12-02' });
  assert.equal(
    coop.url,
    '/hz/vendor/members/coop?from_date_m=12&from_date_d=3&from_date_y=2025&to_date_m=12&to_date_d=2&to_date_y=2026&searchText=',
  );
  assert.equal(R.auditRequest(piece).url, '/hz/vendor/members/coop/resource/audit-claims/list?startDate=2026-11-17&endDate=2026-12-02');
  assert.match(R.auditRequest(piece, 'abc').url, /&nextPageStart=abc$/);

  const inv = R.invoicesRequest(piece, 3);
  assert.equal(inv.json.searchQuery.dateRangeQuery.startDate, 1794873600000);
  assert.equal(inv.json.searchQuery.dateRangeQuery.endDate, 1796255999999);
  assert.equal(inv.json.searchQuery.tableResultQuery.pageNumber, 3);
  assert.equal(inv.json.searchQuery.tabId, 'SUBMITTED');

  const disputes = R.disputesRequest(piece, 2, 'tok');
  assert.equal(disputes.headers['anti-csrftoken-a2z'], 'tok');
  assert.deepEqual(disputes.json, {
    pageNumber: 2,
    pageSize: 100,
    searchCriterion: 'DISPUTE_CREATION_DATE_RANGE',
    creationDateRange: { startDate: 1794873600000, endDate: 1796255999999 },
  });

  const all = R.chargebacksRequest(piece, 2000, 'ALL');
  assert.deepEqual(all.json.dateFilter.sourceCreationDate, { startDate: 1794873600, endDate: 1796256000 });
  assert.equal(all.json.fromIndex, 2000);
  assert.equal(all.json.pageSize, R.CHARGEBACK_PAGE_SIZE);
  assert.deepEqual(all.json.queryFilter.infractionTypes, []);
  assert.deepEqual(R.chargebacksRequest(piece, 0, 'packaging').json.queryFilter.infractionTypes, ['packaging']);
});

test('remittance search reuses the page form with a custom range and no row checkboxes', () => {
  const form = {
    action: '/hz/vendor/members/remittance/home',
    fields: [
      ['anti-csrftoken-a2z', 'tok'],
      ['marketplaceIds', 'ATVPDKIKX0DER'],
      ['remittance-search-key', 'PAYMENT_NUMBER'],
      ['date-range-option', 'FIFTEEN_DAYS'],
      ['r422004758-header-payment-checkbox-input', 'false'],
      ['', 'unnamed'],
    ],
  };
  const req = R.remittanceRequest(form, { start: '2026-09-03', end: '2026-12-02' });
  assert.equal(req.method, 'POST');
  assert.deepEqual(req.form, [
    ['anti-csrftoken-a2z', 'tok'],
    ['marketplaceIds', 'ATVPDKIKX0DER'],
    ['remittance-search-key', 'DATE_RANGE'],
    ['date-range-option', 'CUSTOM'],
    ['from-date', '9/3/2026'],
    ['to-date', '12/2/2026'],
  ]);
  assert.equal(form.fields.length, 6, 'the original form is not changed');
});

test('dates and money in every shape the pages use', () => {
  assert.equal(R.toMs('9/4/2026'), Date.UTC(2026, 8, 4));
  assert.equal(R.toMs('2025-08-21'), Date.UTC(2025, 7, 21));
  assert.equal(R.toMs([2026, 9, 3]), Date.UTC(2026, 8, 3));
  assert.equal(R.toMs(1796219860.344), 1796219860344);
  assert.equal(R.toMs(1796083200000), 1796083200000);
  assert.equal(R.toMs(null), null);
  assert.equal(R.parseMoney('$11,890.85'), 11890.85);
  assert.equal(R.parseMoney('-$5.00'), -5);
  assert.equal(R.parseMoney('($5.00)'), -5);
  assert.equal(R.parseMoney(''), null);
});

test('CoOp deductions rows', () => {
  const sheet = R.buildSheet('coop-deductions', [
    {
      AGREEMENT_NUMBER: 109341075,
      INVOICE_DATE: '9/4/2026',
      ORIGINAL_INVOICE_AMOUNT: '$11,890.85',
      AGREEMENT_TITLE: 'Lenox - 0.65% - Accrual',
      INVOICE_NUMBER: '2700-1513118210',
      FUNDING_TYPE: 'Accrual',
    },
  ]);
  assert.deepEqual(sheet.rows[0], ['2700-1513118210', Date.UTC(2026, 8, 4), 109341075, 'Lenox - 0.65% - Accrual', 'Accrual', 'USD', 11890.85]);
});

test('audit postings rows, newest first', () => {
  const sheet = R.buildSheet('coop-audit', [
    { invoiceId: 'A1', vendorId: '489745', description: 'Freight on Returns', billedAmount: 3795.25, billedCurrency: 'USD', billedDate: '2025-08-21' },
    { invoiceId: 'A2', vendorId: '489745', description: 'Handling', billedAmount: 6985.65, billedCurrency: 'USD', billedDate: '2025-10-23' },
  ]);
  assert.deepEqual(sheet.rows.map((r) => r[0]), ['A2', 'A1']);
  assert.equal(value(sheet, 1, 'Billed amount'), 3795.25);
});

test('invoice rows', () => {
  const money = (amount) => ({ currencySymbol: 'USD', amount });
  const sheet = R.buildSheet('invoices', [
    {
      vendorInvoiceNumber: '6GOHTG2HSPSOVER1',
      payeeCode: 'LENK9',
      poNumbers: ['6GOHTG2H', '7ABC'],
      invoiceDate: 1796083200000,
      invoiceCreationDate: 1796145180000,
      invoicePaymentDueDate: 1798761599000,
      invoiceAmount: money(41),
      paidAmount: money(0),
      invoiceStatusList: ['Queued for payment'],
      units: 4,
      marketplaceId: 'US',
    },
  ]);
  assert.equal(value(sheet, 0, 'PO numbers'), '6GOHTG2H, 7ABC');
  assert.equal(value(sheet, 0, 'Invoice date'), 1796083200000);
  assert.equal(value(sheet, 0, 'Currency'), 'USD');
  assert.equal(value(sheet, 0, 'Invoice amount'), 41);
  assert.equal(value(sheet, 0, 'Paid amount'), 0);
  assert.equal(value(sheet, 0, 'Approved amount'), null);
  assert.equal(value(sheet, 0, 'Status'), 'Queued for payment');
});

test('remittance rows', () => {
  const record = {
    key: '417637290',
    cells: {
      'header-payment-status': { value: 'Successful' },
      'header-payment-number': {
        value: { linkText: { string: '369254095' }, url: '/hz/vendor/members/remittance/detail?paymentId=417637290' },
      },
      'header-payment-id': { value: '417637290' },
      'header-payment-date': { value: [2026, 9, 3], formatted: '9/3/2026' },
      'header-payment-amount': { value: 1234.5, fieldId: 'header-payment-amount-currency-USD', formatted: '$1,234.50' },
    },
  };
  const sheet = R.buildSheet('remittance', [record]);
  assert.deepEqual(sheet.rows[0], [
    '369254095',
    '417637290',
    Date.UTC(2026, 8, 3),
    'USD',
    1234.5,
    'Successful',
    'https://vendorcentral.amazon.com/hz/vendor/members/remittance/detail?paymentId=417637290',
  ]);
  assert.equal(R.rowKey('remittance', record), '417637290');
});

test('dispute rows translate type and status codes', () => {
  const sheet = R.buildSheet('disputes', [
    {
      disputeId: 'DSPT10590390111',
      orgId: 'US',
      disputeType: 'PC',
      reasonCode: 'PRVAR',
      creationDate: 1796174378000,
      disputeStatus: 'PAA',
      disputeSubStatus: 'INQUE',
      disputeSource: 'VC',
      resolutionDate: null,
      isRedispute: false,
      disputeAmount: { amount: 48, currency: 'USD' },
      approvedAmount: null,
      disputeTitle: 'Dispute against price discrepancy',
      actions: ['CANCEL'],
    },
  ]);
  assert.equal(value(sheet, 0, 'Type'), 'PPV');
  assert.equal(value(sheet, 0, 'Status'), 'Pending Amazon action');
  assert.equal(value(sheet, 0, 'Sub-status'), 'In queue');
  assert.equal(value(sheet, 0, 'Dispute amount'), 48);
  assert.equal(value(sheet, 0, 'Approved amount'), null);
  assert.equal(value(sheet, 0, 'Re-dispute'), 'No');
  assert.equal(value(sheet, 0, 'Available actions'), 'CANCEL');
});

test('chargeback rows add a column per attribute found', () => {
  const sheet = R.buildSheet('chargebacks', [
    {
      attributes: { asin: 'B0GVSL2YGV', poId: '4YZB1MJQ', fc: 'DCA6' },
      chargebackAmount: 2.4,
      chargebackId: '102646006862',
      chargebackStatus: 'CHARGED',
      creationDate: 1796219860.344,
      currency: 'USD',
      infractionSubType: 'SIOC',
      infractionType: 'packaging',
      invoices: [],
      marketplace: 'us',
      quantity: 1,
      sourceCreationDate: 1795651200,
      vendorCode: 'LENK9',
    },
    { attributes: { siocRate: '2.4' }, chargebackId: '2', infractionType: 'ordering', invoices: [{ invoiceNumber: 'I-1' }] },
  ]);
  const cols = header(sheet);
  assert.deepEqual(cols.slice(-4), ['Attr: Asin', 'Attr: Fc', 'Attr: Po Id', 'Attr: Sioc Rate']);
  assert.equal(value(sheet, 0, 'Issue type'), 'Packaging');
  assert.equal(value(sheet, 0, 'Issue date (UTC)'), 1795651200000);
  assert.equal(value(sheet, 0, 'Marketplace'), 'US');
  assert.equal(value(sheet, 0, 'Attr: Po Id'), '4YZB1MJQ');
  assert.equal(value(sheet, 0, 'Attr: Sioc Rate'), null);
  assert.equal(value(sheet, 1, 'Invoices'), 'I-1');
});

test('file names say what and when', () => {
  assert.equal(R.fileNameFor('invoices', '2026-01-01', '2026-03-31'), 'VendorCentral Invoices 2026-01-01 to 2026-03-31.xlsx');
  assert.equal(
    R.fileNameFor('chargebacks', '2026-11-01', '2026-11-30', 'packaging'),
    'VendorCentral Chargebacks Packaging 2026-11-01 to 2026-11-30.xlsx',
  );
  assert.equal(R.fileNameFor('chargebacks', '2026-11-01', '2026-11-30', 'ALL'), 'VendorCentral Chargebacks 2026-11-01 to 2026-11-30.xlsx');
});

test('every page but chargebacks has per-row files, and the ZIP is named like the list', () => {
  assert.deepEqual(
    Object.keys(R.REPORTS).filter(R.hasItemFiles),
    ['coop-deductions', 'coop-audit', 'invoices', 'remittance', 'disputes'],
  );
  assert.equal(R.fileNameFor('disputes', '2026-01-01', '2026-01-31', 'ALL', 'zip'), 'VendorCentral Disputes 2026-01-01 to 2026-01-31.zip');
});

test('per-row requests match what the pages download', () => {
  const coop = R.coopItemRequest({ INVOICE_NUMBER: '2700-1513118210', AGREEMENT_NUMBER: 109341075 }, 'https://vendorcentral.amazon.com');
  assert.equal(coop.parse, 'binary');
  assert.equal(
    coop.url,
    '/hz/vendor/members/coop/resource/invoice/download?invoiceNumber=2700-1513118210&agreementNumber=109341075&fileType=CSV&currentURL=https%3A%2F%2Fvendorcentral.amazon.com%2Fhz%2Fvendor%2Fmembers%2Fcoop',
  );

  const audit = { invoiceId: 'A1', vendorId: '489745' };
  assert.equal(R.auditReportsRequest(audit).url, '/hz/vendor/members/coop/resource/audit-claims/backup-reports/list?invoiceNumber=A1&vendorId=489745');
  assert.equal(R.auditReportsRequest(audit).parse, 'json');
  assert.equal(
    R.auditReportRequest(audit, 'X 1.xlsx').url,
    '/hz/vendor/members/coop/resource/audit-claims/backup-report?reportPath=X+1.xlsx&vendorId=489745&invoiceNumber=A1',
  );

  assert.equal(
    R.invoiceItemRequest({ vendorInvoiceNumber: '6GOHTG2HSPSOVER1', payeeCode: 'LENK9', marketplaceId: 'US' }).url,
    '/invoice-management/api/viewPrintableInvoice?invoiceNumber=6GOHTG2HSPSOVER1&payeeCode=LENK9&marketscopeId=US',
  );

  const payment = { key: '422045456', cells: { 'header-payment-id': { value: '422045456' } } };
  assert.equal(
    R.remittanceItemRequest(payment, 'ATVPDKIKX0DER').url,
    '/hz/vendor/members/remittance/resource/download?marketplaceId=ATVPDKIKX0DER&paymentIds=422045456',
  );

  const dispute = { disputeId: 'DSPT10036738911', orgId: 'US' };
  const detail = R.disputeDetailRequest(dispute, 360720, 'tok');
  assert.equal(detail.method, 'POST');
  assert.equal(detail.url, '/disputes/api/getDispute');
  assert.equal(detail.headers['anti-csrftoken-a2z'], 'tok');
  assert.deepEqual(detail.json, { disputeId: 'DSPT10036738911', marketplace: 'US', vendorGroupId: 360720 });
  assert.equal(R.disputeDocumentsRequest(dispute, 360720, 'tok').url, '/disputes/api/getDocuments');
  assert.equal(
    R.disputeAttachmentRequest(dispute, { fileKey: 'k-1', fileName: 'shipment 1.png', fileSource: 'VC' }, 360720).url,
    '/disputes/api/downloadAttachment?fileKey=k-1&fileName=shipment+1.png&disputeId=DSPT10036738911&fileSource=VC&marketplace=US&vendorGroupId=360720',
  );
});

test('the vendor group comes from the disputes vendor context', () => {
  const context = { vendorContextDataMap: { marketscopeToVendorGroups: { US: [{ vendorGroupId: 360720 }], CA: [{ vendorGroupId: 9 }] } } };
  assert.equal(R.vendorGroupFor(context, 'US'), 360720);
  assert.equal(R.vendorGroupFor(context, 'CA'), 9);
  assert.equal(R.vendorGroupFor({ vendorContextDataMap: {} }, 'US'), null);
});

test('without a scope, the disputes list request is unchanged', () => {
  const req = R.disputesRequest({ start: '2025-01-01', end: '2025-01-31' }, 2, 'tok');
  assert.deepEqual(req.headers, { 'anti-csrftoken-a2z': 'tok' });
  assert.deepEqual(Object.keys(req.json), ['pageNumber', 'pageSize', 'searchCriterion', 'creationDateRange']);
});

test('a disputes scope names the marketplace and vendor group in the list request', () => {
  const scope = { fields: { marketplace: 'CA', vendorGroupId: 9, pageNumber: 99 }, headers: { 'x-a': '1', 'anti-csrftoken-a2z': 'old' } };
  const req = R.disputesRequest({ start: '2025-01-01', end: '2025-01-31' }, 1, 'tok', scope);
  assert.deepEqual(req.headers, { 'x-a': '1', 'anti-csrftoken-a2z': 'tok' });
  assert.equal(req.json.marketplace, 'CA');
  assert.equal(req.json.vendorGroupId, 9);
  assert.equal(req.json.pageNumber, 1);
});

test('the page’s own listDisputes call gives the scope fields, not its filters or paging', () => {
  const snapshot = {
    headers: { 'anti-csrftoken-a2z': 'page-token', 'x-vendor-group': '9' },
    bodies: {
      '/disputes/api/listDisputes': JSON.stringify({
        pageNumber: 3,
        pageSize: 25,
        searchCriterion: 'DISPUTE_ID',
        disputeStatus: 'OPEN',
        marketplace: 'CA',
        vendorGroupId: 9,
        vendorCode: '',
      }),
    },
  };
  assert.deepEqual(R.pageDisputeScope(snapshot), { fields: { marketplace: 'CA', vendorGroupId: 9 }, headers: { 'x-vendor-group': '9' } });
  assert.deepEqual(R.pageDisputeScope(null), { fields: {}, headers: {} });
  assert.deepEqual(R.pageDisputeScope({ headers: {}, bodies: { '/disputes/api/listDisputes': 'not json' } }).fields, {});
});

test('the disputes scope comes from the vendor context, preferring the site’s marketplace', () => {
  const both = { vendorContextDataMap: { marketscopeToVendorGroups: { US: [{ vendorGroupId: 1 }], CA: [{ vendorGroupId: 9 }] } } };
  assert.deepEqual(R.disputeScopeFromContext(both, 'CA'), { marketplace: 'CA', vendorGroupId: 9 });
  assert.deepEqual(R.disputeScopeFromContext(both, 'US'), { marketplace: 'US', vendorGroupId: 1 });
  const canada = { vendorContextDataMap: { marketscopeToVendorGroups: { US: [], CA: [{ vendorGroupId: 9 }] } } };
  assert.deepEqual(R.disputeScopeFromContext(canada, 'US'), { marketplace: 'CA', vendorGroupId: 9 });
  assert.equal(R.disputeScopeFromContext({ vendorContextDataMap: {} }, 'US'), null);
  // Lenox Canada on vendorcentral.amazon.com: the only marketplace is CA.
  const lenoxCa = {
    failureModel: null,
    vendorContextDataMap: {
      isVendorDoREligibleMap: { CA: false },
      marketscopeToVendorGroups: { CA: [{ vendorGroupId: 3140870, businessName: 'Lenox', default: true }] },
      vendorGroupToVendorCodes: { 3140870: ['HX87M', 'Y5834', 'LENQ7', 'TC88T'] },
    },
  };
  assert.deepEqual(R.disputeScopeFromContext(lenoxCa, R.marketForOrigin('https://vendorcentral.amazon.com')), {
    marketplace: 'CA',
    vendorGroupId: 3140870,
  });
  const twoGroups = { marketscopeToVendorGroups: { CA: [{ vendorGroupId: 1 }, { vendorGroupId: 2, default: true }] } };
  assert.equal(R.disputeScopeFromContext(twoGroups, 'CA').vendorGroupId, 2);
  assert.equal(R.vendorGroupFor(twoGroups, 'CA'), 2);
  assert.equal(R.marketForOrigin('https://vendorcentral.amazon.ca'), 'CA');
  assert.equal(R.marketForOrigin('https://vendorcentral.amazon.com'), 'US');
  assert.equal(R.marketForOrigin('not a url'), '');
});

test('row files get safe, readable paths', () => {
  assert.equal(R.itemPath('invoices', { vendorInvoiceNumber: 'A/B:1' }, '.pdf'), 'items/Invoice A-B-1.pdf');
  assert.equal(R.itemPath('coop-audit', { invoiceId: 'A1' }, '.xlsx', 'Backup_1.xlsx'), 'items/Audit A1 Backup_1.xlsx');
  const payment = { cells: { 'header-payment-id': { value: '422045456' }, 'header-payment-number': { value: { linkText: { string: '373376253' } } } } };
  assert.equal(R.itemPath('remittance', payment, '.xlsx'), 'items/Remittance 373376253 (422045456).xlsx');
  const dispute = { disputeId: 'DSPT1' };
  assert.equal(R.itemPath('disputes', dispute, '.csv'), 'items/Dispute DSPT1.csv');
  assert.equal(R.itemPath('disputes', dispute, '', 'shipment-1.png'), 'items/Dispute DSPT1 attachments/shipment-1.png');
  assert.equal(R.safeName('  a?b*.  '), 'a-b-');
  assert.equal(R.safeName(''), 'file');
});

test('file type comes from the download headers', () => {
  assert.equal(R.extFor('application/octet-stream', 'attachment; filename="Remit 1.XLSX"', '.bin'), '.xlsx');
  assert.equal(R.extFor('application/pdf', '', '.bin'), '.pdf');
  assert.equal(R.extFor('text/csv; charset=UTF-8', '', '.bin'), '.csv');
  assert.equal(R.extFor('', '', '.xlsx'), '.xlsx');
  assert.ok(R.isCompressed('.pdf') && R.isCompressed('.PNG') && !R.isCompressed('.csv'));
});

test('a dispute CSV has the summary, then line items without empty columns', () => {
  const csv = R.disputeCsv({
    disputeId: 'DSPT10036738911',
    orgId: 'US',
    disputeType: 'VR',
    reasonCode: 'SHORT2',
    creationDate: 1796145257000,
    disputeStatus: 'PAA',
    disputeSubStatus: 'RESRC',
    disputeAmount: { amount: 5289.65, currency: 'USD' },
    approvedAmount: null,
    disputeTitle: 'Dispute against vendor returns – return IDs - 1,2',
    disputeJustification: 'Greetings,\r\n"never received"',
    disputeLines: [
      {
        invoiceId: '365967596970551',
        vendorCode: 'LENK9',
        returnId: '365967596970551',
        shipmentRequestId: 'VRET7702341574531',
        warehouseId: 'TUS1',
        processedDate: 1788307200000,
        disputeQuantity: 1,
        disputeAmount: { amount: 179.97, currency: 'USD' },
        disputeLineItems: [{ disputeQuantity: 1, disputeAmount: { amount: 179.97, currency: 'USD' }, asin: null }],
      },
      { invoiceId: 'X', disputeQuantity: 2, disputeAmount: { amount: 5, currency: 'USD' }, disputeLineItems: [] },
    ],
  });
  assert.ok(csv.startsWith('\uFEFFDispute Summary\r\n'));
  const lines = csv.slice(1).split('\r\n');
  assert.ok(lines.includes('Dispute Type,Vendor Returns'));
  assert.ok(lines.includes('Dispute Status,Pending Amazon action'));
  assert.ok(lines.includes('Created On,2026-12-01'));
  assert.ok(lines.includes('Total Dispute Amount,5289.65'));
  assert.ok(csv.includes('Title,"Dispute against vendor returns – return IDs - 1,2"'));
  assert.ok(csv.includes('Justification,"Greetings,\r\n""never received"""'));
  const at = lines.indexOf('Line Items');
  assert.equal(lines[at + 1], 'Invoice ID,Return ID,Shipment Request ID,Vendor Code,Processed Date,Warehouse,Disputed Qty,Disputed Amount');
  assert.equal(lines[at + 2], '365967596970551,365967596970551,VRET7702341574531,LENK9,2026-09-02,TUS1,1,179.97');
  assert.equal(lines[at + 3], 'X,,,,,,2,5');
});

test('the not-exported list names the row and the reason', () => {
  const csv = R.failuresCsv([{ label: 'Invoice 1', path: '', error: 'HTTP 404 (Not found, sorry)' }]);
  assert.equal(csv, '\uFEFFItem,File,Error\r\nInvoice 1,,"HTTP 404 (Not found, sorry)"\r\n');
});

test('the plan mentions when a range takes several searches', () => {
  assert.match(R.describePlan('remittance', '2026-01-01', '2026-12-31').text, /90 days per search, so it runs 5 searches/);
  assert.doesNotMatch(R.describePlan('invoices', '2026-01-01', '2026-12-31').text, /searches/);
  assert.equal(R.describePlan('invoices', '2026-12-31', '2026-01-01').ok, false);
});

test('purchase orders search the All sub-tab by local order days and page on the cursor', () => {
  const piece = { start: '2026-12-01', end: '2026-12-21' };
  const first = R.purchaseOrdersRequest(piece);
  assert.equal(first.method, 'POST');
  assert.equal(first.url, '/po-api/vendor/members/po-mgmt/search/search-po-headers');
  const criteria = first.json.vcpoHeaderSearchCriteria;
  assert.equal(criteria.orderDateFrom, new Date(2026, 11, 1).getTime());
  assert.equal(criteria.orderDateTo, new Date(2026, 11, 22).getTime() - 1);
  assert.deepEqual(criteria.vendorFacingStatus, []);
  assert.equal(first.json.pageSize, R.PO_PAGE_SIZE);
  assert.equal(first.json.vcpoHeaderSortField, 'OrderDateUTC');
  assert.equal('lastEvaluatedKey' in first.json, false, 'the first page sends no cursor');
  const key = '[1775023427000,"2RDMOQTX"]';
  assert.equal(R.purchaseOrdersRequest(piece, key).json.lastEvaluatedKey, key);
});

test('purchase order rows match the Manage POs grid', () => {
  const order = Date.UTC(2026, 11, 21, 6, 45);
  const local = new Date(order);
  const po = {
    poId: '2KYMG7LE',
    vendorStatus: 'po_app_vendor_facing_status_closed',
    vendor: 'P199Z',
    totalQuantity: 3,
    orderDate: order,
    shipLocation: 'MGE3 - Jefferson, GA',
    fcSanCode: '9904689',
    freightTerms: 'po_app_freight_collect',
    handOffStart: order,
    handOffEnd: order,
    cancellationDeadline: order,
    cancellationState: 'po_app_cancellation_state_partially',
    foreignCurrencyCode: 'USD',
    purchasingEntity: 'Amazon.com Services LLC',
    shippingAddress: { addressName: 'Amazon.com Services, Inc.', addressLine1: '1 Main St', city: 'Jefferson', stateOrRegion: 'GA', zipCode: '30549', districtOrCountry: 'US' },
    submitted: { items: 3, quantity: 42, inventoryQty: 42, totalCost: 756 },
    accepted: { items: 3, quantity: 42, inventoryQty: 42, totalCost: 756 },
    asn: { inventoryQty: 39 },
    received: { quantity: 39, inventoryQty: 39, totalCost: 702 },
    cancelled: { quantity: 3, inventoryQty: 3, totalCost: 54 },
  };
  const sheet = R.buildSheet('purchase-orders', [po, { poId: '1OPEN', accepted: { quantity: 1, inventoryQty: 1 } }]);
  assert.equal(sheet.name, 'Purchase Orders');
  assert.deepEqual(header(sheet).slice(0, 10), [
    'PO', 'Status', 'Vendor code', 'PO items', 'Order date', 'Ship to location', 'SAN', 'Freight terms', 'Window start', 'Window end',
  ]);
  assert.equal(value(sheet, 0, 'Status'), 'Closed');
  assert.equal(value(sheet, 0, 'Freight terms'), 'Collect');
  assert.equal(value(sheet, 0, 'Order date'), Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()));
  assert.equal(value(sheet, 0, 'Requested quantity (cases)'), 42);
  assert.equal(value(sheet, 0, 'ASN quantity (units)'), 39);
  assert.equal(value(sheet, 0, 'Remaining quantity (cases)'), 0);
  assert.equal(value(sheet, 0, 'Remaining quantity (units)'), 3, 'the grid shows "0 cases (3 units)" for this PO');
  assert.equal(value(sheet, 0, 'Total cancelled cost'), 54);
  assert.equal(value(sheet, 0, 'Cancellation status'), 'Partially cancelled');
  assert.equal(value(sheet, 0, 'Ship-to address'), 'Amazon.com Services, Inc., 1 Main St, Jefferson, GA 30549, US');
  assert.equal(value(sheet, 1, 'Remaining quantity (cases)'), 1);
  assert.equal(value(sheet, 1, 'Status'), '');
  assert.equal(R.rowKey('purchase-orders', po), '2KYMG7LE');
  assert.equal(R.hasItemFiles('purchase-orders'), false);
  assert.equal(R.poLabel('po_app_cancellation_state_not_cancelled'), 'Not cancelled');
  assert.equal(R.poLabel('po_app_vendor_facing_status_unconfirmed'), 'Unconfirmed');
  assert.equal(R.fileNameFor('purchase-orders', '2026-12-01', '2026-12-21'), 'VendorCentral Purchase Orders 2026-12-01 to 2026-12-21.xlsx');
});

test('purchase orders search the All sub-tab by local order days and page on the cursor', () => {
  const piece = { start: '2026-12-01', end: '2026-12-21' };
  const first = R.purchaseOrdersRequest(piece);
  assert.equal(first.method, 'POST');
  assert.equal(first.url, '/po-api/vendor/members/po-mgmt/search/search-po-headers');
  const criteria = first.json.vcpoHeaderSearchCriteria;
  assert.equal(criteria.orderDateFrom, new Date(2026, 11, 1).getTime());
  assert.equal(criteria.orderDateTo, new Date(2026, 11, 22).getTime() - 1);
  assert.deepEqual(criteria.vendorFacingStatus, []);
  assert.equal(first.json.pageSize, R.PO_PAGE_SIZE);
  assert.equal(first.json.vcpoHeaderSortField, 'OrderDateUTC');
  assert.equal('lastEvaluatedKey' in first.json, false, 'the first page sends no cursor');
  const key = '[1775023427000,"2RDMOQTX"]';
  assert.equal(R.purchaseOrdersRequest(piece, key).json.lastEvaluatedKey, key);
});

test('purchase order rows match the Manage POs grid', () => {
  const order = Date.UTC(2026, 11, 21, 6, 45);
  const local = new Date(order);
  const po = {
    poId: '2KYMG7LE',
    vendorStatus: 'po_app_vendor_facing_status_closed',
    vendor: 'P199Z',
    totalQuantity: 3,
    orderDate: order,
    shipLocation: 'MGE3 - Jefferson, GA',
    fcSanCode: '9904689',
    freightTerms: 'po_app_freight_collect',
    handOffStart: order,
    handOffEnd: order,
    cancellationDeadline: order,
    cancellationState: 'po_app_cancellation_state_partially',
    foreignCurrencyCode: 'USD',
    purchasingEntity: 'Amazon.com Services LLC',
    shippingAddress: { addressName: 'Amazon.com Services, Inc.', addressLine1: '1 Main St', city: 'Jefferson', stateOrRegion: 'GA', zipCode: '30549', districtOrCountry: 'US' },
    submitted: { items: 3, quantity: 42, inventoryQty: 42, totalCost: 756 },
    accepted: { items: 3, quantity: 42, inventoryQty: 42, totalCost: 756 },
    asn: { inventoryQty: 39 },
    received: { quantity: 39, inventoryQty: 39, totalCost: 702 },
    cancelled: { quantity: 3, inventoryQty: 3, totalCost: 54 },
  };
  const sheet = R.buildSheet('purchase-orders', [po, { poId: '1OPEN', accepted: { quantity: 1, inventoryQty: 1 } }]);
  assert.equal(sheet.name, 'Purchase Orders');
  assert.deepEqual(header(sheet).slice(0, 10), [
    'PO', 'Status', 'Vendor code', 'PO items', 'Order date', 'Ship to location', 'SAN', 'Freight terms', 'Window start', 'Window end',
  ]);
  assert.equal(value(sheet, 0, 'Status'), 'Closed');
  assert.equal(value(sheet, 0, 'Freight terms'), 'Collect');
  assert.equal(value(sheet, 0, 'Order date'), Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()));
  assert.equal(value(sheet, 0, 'Requested quantity (cases)'), 42);
  assert.equal(value(sheet, 0, 'ASN quantity (units)'), 39);
  assert.equal(value(sheet, 0, 'Remaining quantity (cases)'), 0);
  assert.equal(value(sheet, 0, 'Remaining quantity (units)'), 3, 'the grid shows "0 cases (3 units)" for this PO');
  assert.equal(value(sheet, 0, 'Total cancelled cost'), 54);
  assert.equal(value(sheet, 0, 'Cancellation status'), 'Partially cancelled');
  assert.equal(value(sheet, 0, 'Ship-to address'), 'Amazon.com Services, Inc., 1 Main St, Jefferson, GA 30549, US');
  assert.equal(value(sheet, 1, 'Remaining quantity (cases)'), 1);
  assert.equal(value(sheet, 1, 'Status'), '');
  assert.equal(R.rowKey('purchase-orders', po), '2KYMG7LE');
  assert.equal(R.hasItemFiles('purchase-orders'), false);
  assert.equal(R.poLabel('po_app_cancellation_state_not_cancelled'), 'Not cancelled');
  assert.equal(R.poLabel('po_app_vendor_facing_status_unconfirmed'), 'Unconfirmed');
  assert.equal(R.fileNameFor('purchase-orders', '2026-12-01', '2026-12-21'), 'VendorCentral Purchase Orders 2026-12-01 to 2026-12-21.xlsx');
});
