import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../src/lib/inventory-report.js');
const {
  weeksBetween,
  fileNameFor,
  savedFileNameFor,
  buildReportRequest,
  pickWorkflow,
  workflowState,
  pollDelayMs,
  throttleDelayMs,
  DEFAULT_RANGE,
} = globalThis.VcaeInventory;

test('default range is 104 Monday–Sunday weeks from 2024-10-14 to 2026-10-11', () => {
  const weeks = weeksBetween(DEFAULT_RANGE.start, DEFAULT_RANGE.end);
  assert.equal(weeks.length, 104);
  assert.deepEqual(weeks[0], { startDate: '2024-10-14', endDate: '2024-10-20' });
  assert.deepEqual(weeks[1], { startDate: '2024-10-21', endDate: '2024-10-27' });
  assert.deepEqual(weeks.at(-1), { startDate: '2026-10-05', endDate: '2026-10-11' });
  for (const w of weeks) {
    assert.equal(new Date(`${w.startDate}T00:00:00Z`).getUTCDay(), 1, `${w.startDate} is a Monday`);
    assert.equal(new Date(`${w.endDate}T00:00:00Z`).getUTCDay(), 0, `${w.endDate} is a Sunday`);
  }
});

test('weeks snap to the Monday of the first date and drop a partial last week', () => {
  const weeks = weeksBetween('2024-10-16', '2024-10-26');
  assert.deepEqual(weeks, [{ startDate: '2024-10-14', endDate: '2024-10-20' }]);
  assert.deepEqual(weeksBetween('2024-10-14', '2024-10-19'), []);
  assert.deepEqual(weeksBetween('2024-02-30', '2024-03-31'), []);
  assert.deepEqual(weeksBetween('', '2024-03-31'), []);
});

test('file names follow each market’s Vendor Central format', () => {
  const week = { startDate: '2024-10-14', endDate: '2024-10-20' };
  assert.equal(fileNameFor('US', week), 'Inventory_ASIN_Manufacturing_Retail_UnitedStates_Custom_10-14-2024_10-20-2024');
  assert.equal(fileNameFor('CA', week), 'Inventory_ASIN_Manufacturing_Retail_Canada_Custom_2024-10-14_2024-10-20');
});

test('saved CSVs are named <market>_Inventory_<start>_to_<end>.csv', () => {
  const week = { startDate: '2026-10-05', endDate: '2026-10-11' };
  assert.equal(savedFileNameFor('US', week), 'US_Inventory_2026-10-05_to_2026-10-11.csv');
  assert.equal(savedFileNameFor('CA', week), 'CA_Inventory_2026-10-05_to_2026-10-11.csv');
  assert.throws(() => savedFileNameFor('MX', week), /Unknown market/);
});

test('US payload matches the one the dashboard sends', () => {
  const sample = {
    reportRequest: {
      reportId: 'inventory',
      dimensionSelections: [
        { rootParentDimensionId: 'time-period', dimensionId: 'custom-period', value: { timePeriod: 'CUSTOM', startDate: '2024-10-14', endDate: '2024-10-20' } },
        { dimensionId: 'viewBy', value: 'asin' },
        { dimensionId: 'distributorView', value: 'manufacturing' },
        { dimensionId: 'programView', value: 'retail' },
        { dimensionId: 'brandPMC', value: ['B205B', 'CA22S', 'CAMT9', 'CAMZ9'] },
        { dimensionId: 'currencySelector', value: 'USD' },
      ],
      comparisons: [],
      limit: 101,
      offset: 0,
      metrics: [
        'ASIN', 'ITEM_NAME', 'BRAND', 'SOURCEABLE_PRODUCT_OOS_PERCENTAGE', 'VENDOR_CONFIRMATION_RATE',
        'NET_RECEIVED', 'NET_RECEIVED_UNITS', 'OPEN_PO_QTY', 'RECEIVE_FILL_RATE', 'OVERALL_VENDOR_LEAD_TIME',
        'UNFILLED_CUST_ORDERED_UNITS', 'AGED_90_DAYS_SELLABLE_INVENTORY', 'AGED_90_DAYS_SELLABLE_UNITS',
        'SELLABLE_ON_HAND_INVENTORY', 'SELLABLE_ON_HAND_UNITS', 'UNSELLABLE_ON_HAND_INVENTORY', 'UNSELLABLE_ON_HAND_UNITS',
      ].map((id) => ({ id })),
      aggregations: ['ASIN'],
      orderBy: { metricId: 'NET_RECEIVED', comparison: 'NONE', ascending: false },
    },
    fileName: 'Inventory_ASIN_Manufacturing_Retail_UnitedStates_Custom_10-14-2024_10-20-2024',
    fileExtension: 'csv',
  };
  assert.deepEqual(buildReportRequest('US', { startDate: '2024-10-14', endDate: '2024-10-20' }), sample);
});

test('CA payload differs only in brand, currency and file name', () => {
  const week = { startDate: '2024-10-14', endDate: '2024-10-20' };
  const us = buildReportRequest('US', week);
  const ca = buildReportRequest('CA', week);
  const dims = (r) => Object.fromEntries(r.reportRequest.dimensionSelections.map((d) => [d.dimensionId, d.value]));
  assert.deepEqual(dims(ca).brandPMC, ['LE58J']);
  assert.equal(dims(ca).currencySelector, 'CAD');
  assert.equal(ca.fileName, 'Inventory_ASIN_Manufacturing_Retail_Canada_Custom_2024-10-14_2024-10-20');
  assert.deepEqual(ca.reportRequest.metrics, us.reportRequest.metrics);
  assert.throws(() => buildReportRequest('MX', week), /Unknown market/);
});

test('picks the newest workflow for our file started after the request', () => {
  const fileName = 'Inventory_ASIN_Manufacturing_Retail_Canada_Custom_2024-10-14_2024-10-20';
  const requestedAt = 1792441430000;
  const workflows = [
    { status: 'IN_PROGRESS', fileName: 'Other', fileExtension: 'csv', workflowStartTime: requestedAt + 5000 },
    { status: 'COMPLETE', fileName, fileExtension: 'csv', workflowStartTime: requestedAt + 2806, reportDataUrl: 'https://s3/new' },
    { status: 'COMPLETE', fileName, fileExtension: 'csv', workflowStartTime: requestedAt - 600000, reportDataUrl: 'https://s3/old' },
  ];
  const picked = pickWorkflow(workflows, { fileName, requestedAt });
  assert.equal(picked.reportDataUrl, 'https://s3/new');
  assert.equal(workflowState(picked), 'complete');
  assert.equal(pickWorkflow(workflows.slice(2), { fileName, requestedAt }), null);
  assert.equal(pickWorkflow(undefined, { fileName, requestedAt }), null);
});

test('a matching referenceId wins, and statuses map to pending / failed / complete', () => {
  const workflows = [
    { status: 'COMPLETE', fileName: 'x', workflowStartTime: 1, reportDataUrl: 'https://s3/a', referenceId: '110537020745' },
  ];
  assert.equal(pickWorkflow(workflows, { fileName: 'y', referenceId: 110537020745, requestedAt: Date.now() }), workflows[0]);
  assert.equal(workflowState(null), 'pending');
  assert.equal(workflowState({ status: 'IN_PROGRESS' }), 'pending');
  assert.equal(workflowState({ status: 'COMPLETE' }), 'pending');
  assert.equal(workflowState({ status: 'FAILED' }), 'failed');
});

test('Download Manager checks start at 10 s and settle at every 30 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 50].map(pollDelayMs), [10000, 15000, 20000, 25000, 30000, 30000]);
  const fifteenMinutes = 900000;
  let polls = 0;
  for (let waited = 0; waited < fifteenMinutes; polls++) waited += pollDelayMs(polls);
  assert.ok(polls <= 35, `${polls} checks in 15 minutes`);
});

test('a 429 waits for Retry-After, else 30 s doubling up to 5 minutes', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => throttleDelayMs(n, '')), [30000, 60000, 120000, 240000, 300000, 300000]);
  assert.equal(throttleDelayMs(1, '90'), 90000);
  assert.equal(throttleDelayMs(1, '1'), 5000);
  assert.equal(throttleDelayMs(1, '0'), 30000);
  assert.equal(throttleDelayMs(1, '99999'), 600000);
  const now = Date.parse('2026-10-20T13:00:00Z');
  assert.equal(throttleDelayMs(2, 'Tue, 20 Oct 2026 13:02:00 GMT', now), 120000);
  assert.equal(throttleDelayMs(2, 'not a date', now), 60000);
});
