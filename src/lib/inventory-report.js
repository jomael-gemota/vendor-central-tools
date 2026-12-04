(() => {
  const DAY_MS = 86400000;
  const CLOCK_TOLERANCE_MS = 120000;

  const METRICS = [
    'ASIN',
    'ITEM_NAME',
    'BRAND',
    'SOURCEABLE_PRODUCT_OOS_PERCENTAGE',
    'VENDOR_CONFIRMATION_RATE',
    'NET_RECEIVED',
    'NET_RECEIVED_UNITS',
    'OPEN_PO_QTY',
    'RECEIVE_FILL_RATE',
    'OVERALL_VENDOR_LEAD_TIME',
    'UNFILLED_CUST_ORDERED_UNITS',
    'AGED_90_DAYS_SELLABLE_INVENTORY',
    'AGED_90_DAYS_SELLABLE_UNITS',
    'SELLABLE_ON_HAND_INVENTORY',
    'SELLABLE_ON_HAND_UNITS',
    'UNSELLABLE_ON_HAND_INVENTORY',
    'UNSELLABLE_ON_HAND_UNITS',
  ];

  const MARKETS = {
    US: {
      label: 'United States',
      brandPMC: ['B205B', 'CA22S', 'CAMT9', 'CAMZ9'],
      currency: 'USD',
      fileCountry: 'UnitedStates',
      fileDate: 'mdy',
    },
    CA: {
      label: 'Canada',
      brandPMC: ['LE58J'],
      currency: 'CAD',
      fileCountry: 'Canada',
      fileDate: 'iso',
    },
  };

  const DEFAULT_RANGE = { start: '2024-10-14', end: '2026-10-11' };

  function parseDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return null;
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return new Date(ms).toISOString().slice(0, 10) === iso ? ms : null;
  }

  const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

  // Monday–Sunday weeks from the Monday of `start`'s week through the last week
  // ending on or before `end`.
  function weeksBetween(start, end) {
    const from = parseDate(start);
    const to = parseDate(end);
    if (from === null || to === null) return [];
    const daysSinceMonday = (new Date(from).getUTCDay() + 6) % 7;
    const weeks = [];
    for (let monday = from - daysSinceMonday * DAY_MS; monday + 6 * DAY_MS <= to; monday += 7 * DAY_MS) {
      weeks.push({ startDate: isoDate(monday), endDate: isoDate(monday + 6 * DAY_MS) });
    }
    return weeks;
  }

  function fileDate(iso, format) {
    if (format !== 'mdy') return iso;
    const [y, m, d] = iso.split('-');
    return `${m}-${d}-${y}`;
  }

  function fileNameFor(marketId, week) {
    const market = MARKETS[marketId];
    const from = fileDate(week.startDate, market.fileDate);
    const to = fileDate(week.endDate, market.fileDate);
    return `Inventory_ASIN_Manufacturing_Retail_${market.fileCountry}_Custom_${from}_${to}`;
  }

  // The name the CSV is saved under; fileNameFor() stays the name Amazon's
  // Download Manager knows the report by.
  function savedFileNameFor(marketId, week) {
    if (!MARKETS[marketId]) throw new Error(`Unknown market: ${marketId}`);
    return `${marketId}_Inventory_${week.startDate}_to_${week.endDate}.csv`;
  }

  function buildReportRequest(marketId, week) {
    const market = MARKETS[marketId];
    if (!market) throw new Error(`Unknown market: ${marketId}`);
    return {
      reportRequest: {
        reportId: 'inventory',
        dimensionSelections: [
          {
            rootParentDimensionId: 'time-period',
            dimensionId: 'custom-period',
            value: { timePeriod: 'CUSTOM', startDate: week.startDate, endDate: week.endDate },
          },
          { dimensionId: 'viewBy', value: 'asin' },
          { dimensionId: 'distributorView', value: 'manufacturing' },
          { dimensionId: 'programView', value: 'retail' },
          { dimensionId: 'brandPMC', value: [...market.brandPMC] },
          { dimensionId: 'currencySelector', value: market.currency },
        ],
        comparisons: [],
        limit: 101,
        offset: 0,
        metrics: METRICS.map((id) => ({ id })),
        aggregations: ['ASIN'],
        orderBy: { metricId: 'NET_RECEIVED', comparison: 'NONE', ascending: false },
      },
      fileName: fileNameFor(marketId, week),
      fileExtension: 'csv',
    };
  }

  // The workflow list doesn't echo the referenceId and repeats a fileName once
  // per export, so take the newest one with our name started after our request.
  function pickWorkflow(workflows, { fileName, referenceId, requestedAt }) {
    const list = Array.isArray(workflows) ? workflows : [];
    const byRef = referenceId && list.find((w) => w && String(w.referenceId) === String(referenceId));
    if (byRef) return byRef;
    return (
      list
        .filter(
          (w) =>
            w &&
            w.fileName === fileName &&
            (!w.fileExtension || w.fileExtension === 'csv') &&
            Number(w.workflowStartTime) >= requestedAt - CLOCK_TOLERANCE_MS,
        )
        .sort((a, b) => Number(b.workflowStartTime) - Number(a.workflowStartTime))[0] || null
    );
  }

  function workflowState(workflow) {
    if (!workflow) return 'pending';
    const status = String(workflow.status || '').toUpperCase();
    if (status === 'COMPLETE' && workflow.reportDataUrl) return 'complete';
    if (/FAIL|ERROR|CANCEL/.test(status)) return 'failed';
    return 'pending';
  }

  // Waits between Download Manager checks: 10 s, 15 s, 20 s, then every 30 s.
  function pollDelayMs(attempt) {
    return Math.min(30000, 10000 + Math.max(0, attempt) * 5000);
  }

  // Wait after the `strikes`-th HTTP 429 in a row: what Retry-After asks for
  // (seconds or an HTTP date), else 30 s doubling each time, up to 5 minutes.
  function throttleDelayMs(strikes, retryAfter, now = Date.now()) {
    const fallback = Math.min(300000, 30000 * 2 ** Math.max(0, strikes - 1));
    const value = String(retryAfter || '').trim();
    if (!value) return fallback;
    const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
    return Number.isFinite(ms) && ms > 0 ? Math.min(600000, Math.max(5000, ms)) : fallback;
  }

  globalThis.VcaeInventory = Object.freeze({
    MARKETS,
    DEFAULT_RANGE,
    parseDate,
    weeksBetween,
    fileNameFor,
    savedFileNameFor,
    buildReportRequest,
    pickWorkflow,
    workflowState,
    pollDelayMs,
    throttleDelayMs,
  });
})();
