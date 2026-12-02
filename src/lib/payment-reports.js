(() => {
  const DAY_MS = 86400000;
  const CHARGEBACK_PAGE_SIZE = 1000;
  // The chargebacks search never reports (or returns) more than this many rows per query.
  const CHARGEBACK_WINDOW = 10000;
  const INVOICE_PAGE_ROWS = 15;
  const DISPUTE_PAGE_SIZE = 100;

  // chunkDays: longest range (inclusive days) one request may cover.
  const REPORTS = {
    'coop-deductions': {
      label: 'CoOp Deductions',
      menu: 'Payments › CoOp › CoOp Deductions',
      dateField: 'invoice date',
      chunkDays: 365,
    },
    'coop-audit': {
      label: 'CoOp Audit Postings',
      menu: 'Payments › CoOp › Audit Postings/Deductions',
      dateField: 'billed date',
      chunkDays: 365,
    },
    invoices: {
      label: 'Invoices',
      menu: 'Payments › Invoices › All Invoices (Submitted)',
      dateField: 'invoice date',
      chunkDays: 0,
    },
    remittance: {
      label: 'Remittance',
      menu: 'Payments › Remittance › Remittance payments',
      dateField: 'payment date',
      chunkDays: 90,
    },
    disputes: {
      label: 'Disputes',
      menu: 'Payments › Dispute Management › Manage Disputes',
      dateField: 'dispute creation date',
      chunkDays: 0,
    },
    chargebacks: {
      label: 'Chargebacks',
      menu: 'Reports › Operational Performance › Chargebacks List',
      dateField: 'issue date (source creation date)',
      chunkDays: 31,
    },
  };

  const ISSUE_TYPES = {
    ALL: 'All issue types',
    asn_visibility: 'ASN visibility',
    carton_compliance: 'Carton compliance',
    carton_information_compliance: 'Carton information compliance',
    efficient_receive: 'Efficient receive',
    load_safety: 'Load safety',
    on_time_rate: 'On-time rate',
    ordering: 'Ordering',
    packaging: 'Packaging',
    preparation: 'Preparation',
    shipment: 'Shipment',
    ship_in_own_container: 'Ship in own container',
  };

  const DISPUTE_TYPES = {
    SI: 'PQV',
    PC: 'PPV',
    CC: 'CoOp',
    VR: 'Returns',
    CB: 'Chargebacks',
    SIRedispute: 'PQV Redispute',
    GRN: 'Goods Receipt Note',
  };
  const DISPUTE_STATUSES = {
    UNA: 'Unassigned',
    AAD: 'Awaiting Amazon decision',
    PAA: 'Pending Amazon action',
    PVA: 'Pending your action',
    RES: 'Resolved',
    DFT: 'Draft',
  };
  const DISPUTE_SUB_STATUSES = {
    RESRC: 'Researching',
    INQUE: 'In queue',
    INTFL: 'Internal failure',
    PNDMR: 'Pending manual research',
    PNDMA: 'Pending manual approval',
    PNDIT: 'Pending internal team',
    REOPN: 'Reopened',
    PNDVA: 'Pending vendor action',
    APPRV: 'Approved',
    DENID: 'Denied',
    PAPRV: 'Partially approved',
    MERGD: 'Merged',
    WDRWN: 'Withdrawn',
  };

  function parseDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return null;
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return new Date(ms).toISOString().slice(0, 10) === iso ? ms : null;
  }

  const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
  const daysBetween = (start, end) => Math.round((parseDate(end) - parseDate(start)) / DAY_MS) + 1;

  function mdy(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return { m, d, y, text: `${m}/${d}/${y}` };
  }

  // Inclusive { start, end } pieces of at most `days` days; 0 means one piece.
  function splitRange(start, end, days) {
    const from = parseDate(start);
    const to = parseDate(end);
    if (from === null || to === null || from > to) return [];
    if (!days) return [{ start, end }];
    const pieces = [];
    for (let s = from; s <= to; s += days * DAY_MS) {
      pieces.push({ start: isoDate(s), end: isoDate(Math.min(to, s + (days - 1) * DAY_MS)) });
    }
    return pieces;
  }

  function halveRange({ start, end }) {
    const from = parseDate(start);
    const days = daysBetween(start, end);
    if (days < 2) return null;
    const mid = from + (Math.ceil(days / 2) - 1) * DAY_MS;
    return [
      { start, end: isoDate(mid) },
      { start: isoDate(mid + DAY_MS), end },
    ];
  }

  function validateRange(reportId, start, end) {
    if (!REPORTS[reportId]) return `Unknown page: ${reportId}`;
    const from = parseDate(start);
    const to = parseDate(end);
    if (from === null || to === null) return 'Pick both a From and a To date.';
    if (from > to) return 'The From date is after the To date.';
    if (to - from > 20 * 366 * DAY_MS) return 'Pick a range of 20 years or less.';
    return '';
  }

  const dayStartMs = (iso) => parseDate(iso);
  const dayEndMs = (iso) => parseDate(iso) + DAY_MS - 1;

  function coopRequest(piece) {
    const f = mdy(piece.start);
    const t = mdy(piece.end);
    const query = new URLSearchParams({
      from_date_m: f.m,
      from_date_d: f.d,
      from_date_y: f.y,
      to_date_m: t.m,
      to_date_d: t.d,
      to_date_y: t.y,
      searchText: '',
    });
    return { url: `/hz/vendor/members/coop?${query}`, parse: 'coop' };
  }

  function auditRequest(piece, nextPageStart) {
    const query = new URLSearchParams({ startDate: piece.start, endDate: piece.end });
    if (nextPageStart !== null && nextPageStart !== undefined && nextPageStart !== '') {
      query.set('nextPageStart', String(nextPageStart));
    }
    return { url: `/hz/vendor/members/coop/resource/audit-claims/list?${query}`, parse: 'json' };
  }

  function invoicesRequest(piece, pageNumber) {
    return {
      method: 'POST',
      url: '/invoice-management/api/getSearchTableResult',
      parse: 'json',
      json: {
        searchQuery: {
          inputSearchCriteria: { inputSearchType: 'INVOICE_NUMBER', inputQuery: '' },
          invoiceStatusFilter: 'Submitted',
          payeeCode: '',
          dateRangeQuery: { startDate: dayStartMs(piece.start), endDate: dayEndMs(piece.end) },
          tableResultQuery: { pageNumber, sortByColumn: 'invoiceDate', sortByType: 'DESC' },
          marketplaceId: '',
          tabId: 'SUBMITTED',
          businessGroup: 'RETAIL',
        },
        isPaginationCall: true,
        pageSize: 0,
        isExportAllCall: false,
      },
    };
  }

  const REMITTANCE_FORM = { url: '/hz/vendor/members/remittance/home', formId: 'remittanceSearchForm' };

  // The page's own form (it carries the CSRF token, vendor codes and
  // marketplace), with the row checkboxes dropped and a custom range set.
  function remittanceRequest(form, piece) {
    const fields = form.fields.filter(
      ([name]) => name && !/header-payment-checkbox|paymentStatusCheckboxFilter|remittanceHeaderTable-JSON/.test(name),
    );
    const set = (name, value) => {
      const i = fields.findIndex(([n]) => n === name);
      if (i >= 0) fields[i] = [name, value];
      else fields.push([name, value]);
    };
    set('remittance-search-key', 'DATE_RANGE');
    set('date-range-option', 'CUSTOM');
    set('from-date', mdy(piece.start).text);
    set('to-date', mdy(piece.end).text);
    return { method: 'POST', url: form.action || REMITTANCE_FORM.url, form: fields, parse: 'remittance' };
  }

  const DISPUTES_TOKEN = { url: '/disputes/manage-disputes', name: 'anti-csrftoken-a2z' };

  function disputesRequest(piece, pageNumber, token) {
    return {
      method: 'POST',
      url: '/disputes/api/listDisputes',
      parse: 'json',
      headers: { 'anti-csrftoken-a2z': token },
      json: {
        pageNumber,
        pageSize: DISPUTE_PAGE_SIZE,
        searchCriterion: 'DISPUTE_CREATION_DATE_RANGE',
        creationDateRange: { startDate: dayStartMs(piece.start), endDate: dayEndMs(piece.end) },
      },
    };
  }

  function chargebacksRequest(piece, fromIndex, issueType) {
    const types = issueType && issueType !== 'ALL' ? [issueType] : [];
    return {
      method: 'POST',
      url: '/kt/vendor/members/performance-api/chargebacks',
      parse: 'json',
      json: {
        dateFilter: {
          sourceCreationDate: {
            startDate: Math.round(dayStartMs(piece.start) / 1000),
            endDate: Math.round(dayEndMs(piece.end) / 1000),
          },
        },
        fromIndex,
        pageSize: CHARGEBACK_PAGE_SIZE,
        queryFilter: { infractionTypes: types, infractionSubtypes: [], attributeFilters: [], includeLegacyPrepSioc: true },
      },
    };
  }

  // Epoch seconds or ms, "YYYY-MM-DD[...]", "M/D/YYYY" or [y, m, d] -> epoch ms (UTC).
  function toMs(value) {
    if (value === null || value === undefined || value === '') return null;
    if (Array.isArray(value) && value.length >= 3) return Date.UTC(value[0], value[1] - 1, value[2]);
    if (typeof value === 'number') return Number.isFinite(value) ? (Math.abs(value) < 1e11 ? value * 1000 : value) : null;
    const text = String(value).trim();
    let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (m) return Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
    m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : null;
  }

  // "$11,890.85", "-$5.00", "($5.00)", "1.234,56 €" (not supported: treated as text).
  function parseMoney(value) {
    if (typeof value === 'number') return value;
    const text = String(value ?? '').trim();
    if (!text) return null;
    const negative = /^\(.*\)$/.test(text) || /^-|^[^\d]*-/.test(text);
    const digits = text.replace(/[^\d.]/g, '');
    if (!/^\d+(\.\d+)?$/.test(digits)) return null;
    return negative ? -Number(digits) : Number(digits);
  }

  const amount = (money) => (money && money.amount !== undefined && money.amount !== null ? Number(money.amount) : null);
  const join = (list) => (Array.isArray(list) ? list.filter((v) => v !== null && v !== undefined && v !== '').join(', ') : list ?? '');
  const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : '');
  const label = (map, code) => (code ? map[code] || code : '');

  function currencyOfSymbol(text) {
    const t = String(text || '');
    if (/C\$|CA\$/.test(t)) return 'CAD';
    if (/MX\$/.test(t)) return 'MXN';
    if (/\$/.test(t)) return 'USD';
    if (/€/.test(t)) return 'EUR';
    if (/£/.test(t)) return 'GBP';
    if (/¥/.test(t)) return 'JPY';
    return '';
  }

  // columns: [header, type, (raw) => value]
  const DEFINITIONS = {
    'coop-deductions': {
      key: (r) => `${r.INVOICE_NUMBER}|${r.AGREEMENT_NUMBER}`,
      columns: [
        ['Invoice number', 'text', (r) => r.INVOICE_NUMBER],
        ['Invoice date', 'date', (r) => toMs(r.INVOICE_DATE)],
        ['Agreement ID', 'text', (r) => r.AGREEMENT_NUMBER],
        ['Agreement title', 'text', (r) => r.AGREEMENT_TITLE],
        ['Funding type', 'text', (r) => r.FUNDING_TYPE],
        ['Currency', 'text', (r) => currencyOfSymbol(r.ORIGINAL_INVOICE_AMOUNT)],
        ['Original invoice amount', 'money', (r) => parseMoney(r.ORIGINAL_INVOICE_AMOUNT)],
      ],
    },
    'coop-audit': {
      key: (r) => r.invoiceId,
      columns: [
        ['Invoice ID', 'text', (r) => r.invoiceId],
        ['Billed date', 'date', (r) => toMs(r.billedDate)],
        ['Description', 'text', (r) => r.description],
        ['Currency', 'text', (r) => r.billedCurrency],
        ['Billed amount', 'money', (r) => r.billedAmount],
        ['Vendor ID', 'text', (r) => r.vendorId],
      ],
    },
    invoices: {
      key: (r) => `${r.vendorInvoiceNumber}|${r.payeeCode}|${r.invoiceDate}`,
      columns: [
        ['Invoice number', 'text', (r) => r.vendorInvoiceNumber],
        ['Payee', 'text', (r) => r.payeeCode],
        ['PO numbers', 'text', (r) => join(r.poNumbers)],
        ['Invoice date', 'date', (r) => toMs(r.invoiceDate)],
        ['Created (UTC)', 'datetime', (r) => toMs(r.invoiceCreationDate)],
        ['Payment due date', 'date', (r) => toMs(r.invoicePaymentDueDate)],
        ['Status', 'text', (r) => join(r.invoiceStatusList)],
        ['Currency', 'text', (r) => (r.invoiceAmount && r.invoiceAmount.currencySymbol) || ''],
        ['Invoice amount', 'money', (r) => amount(r.invoiceAmount)],
        ['Paid amount', 'money', (r) => amount(r.paidAmount)],
        ['Queued for payment', 'money', (r) => amount(r.queuedForPaymentAmount)],
        ['Approved amount', 'money', (r) => amount(r.approvedAmount)],
        ['Matching in progress', 'money', (r) => amount(r.matchingInProgressAmount)],
        ['Quantity variance', 'money', (r) => amount(r.quantityVarianceAmount)],
        ['Price variance', 'money', (r) => amount(r.priceVarianceAmount)],
        ['Quick pay discount', 'money', (r) => amount(r.quickPayDiscountAmount)],
        ['Amount settled', 'money', (r) => amount(r.amountSettled)],
        ['Amount settled %', 'number', (r) => r.amountSettledPercentage],
        ['Units', 'int', (r) => r.units],
        ['Marketplace', 'text', (r) => r.marketplaceId],
        ['Source', 'text', (r) => r.invoiceSource],
      ],
    },
    remittance: {
      key: (r) => cell(r, 'header-payment-id').value || r.key,
      columns: [
        ['Payment number', 'text', (r) => remittanceNumber(r)],
        ['Payment ID', 'text', (r) => cell(r, 'header-payment-id').value],
        ['Payment date', 'date', (r) => toMs(cell(r, 'header-payment-date').value) ?? toMs(cell(r, 'header-payment-date').formatted)],
        ['Currency', 'text', (r) => (/currency-([A-Z]{3})$/.exec(cell(r, 'header-payment-amount').fieldId || '') || [])[1] || currencyOfSymbol(cell(r, 'header-payment-amount').formatted)],
        ['Amount', 'money', (r) => { const c = cell(r, 'header-payment-amount'); return typeof c.value === 'number' ? c.value : parseMoney(c.formatted); }],
        ['Status', 'text', (r) => cell(r, 'header-payment-status').value],
        ['Details link', 'text', (r) => remittanceLink(r)],
      ],
    },
    disputes: {
      key: (r) => r.disputeId,
      columns: [
        ['Dispute ID', 'text', (r) => r.disputeId],
        ['Title', 'text', (r) => r.disputeTitle],
        ['Type', 'text', (r) => label(DISPUTE_TYPES, r.disputeType)],
        ['Reason code', 'text', (r) => r.reasonCode],
        ['Status', 'text', (r) => label(DISPUTE_STATUSES, r.disputeStatus)],
        ['Sub-status', 'text', (r) => label(DISPUTE_SUB_STATUSES, r.disputeSubStatus)],
        ['Created (UTC)', 'datetime', (r) => toMs(r.creationDate)],
        ['Resolved (UTC)', 'datetime', (r) => toMs(r.resolutionDate)],
        ['Currency', 'text', (r) => (r.disputeAmount && r.disputeAmount.currency) || (r.approvedAmount && r.approvedAmount.currency) || ''],
        ['Dispute amount', 'money', (r) => amount(r.disputeAmount)],
        ['Approved amount', 'money', (r) => amount(r.approvedAmount)],
        ['Marketplace', 'text', (r) => r.orgId],
        ['Source', 'text', (r) => r.disputeSource],
        ['Process', 'text', (r) => r.disputeProcessName],
        ['Re-dispute', 'text', (r) => yesNo(r.isRedispute)],
        ['Re-dispute ID', 'text', (r) => r.reDisputeId],
        ['Initial dispute IDs', 'text', (r) => join(r.initialDisputeIds)],
        ['Reopen count', 'int', (r) => r.reopenCount],
        ['Available actions', 'text', (r) => join(r.actions)],
      ],
    },
    chargebacks: {
      key: (r) => r.chargebackId,
      columns: [
        ['Chargeback ID', 'text', (r) => r.chargebackId],
        ['Chargeback group ID', 'text', (r) => r.chargebackGroupId],
        ['Issue type', 'text', (r) => label(ISSUE_TYPES, r.infractionType)],
        ['Issue sub-type', 'text', (r) => r.infractionSubType],
        ['Chargeback status', 'text', (r) => r.chargebackStatus],
        ['Dispute status', 'text', (r) => r.disputeStatus],
        ['Disputable', 'text', (r) => yesNo(r.disputable)],
        ['Issue date (UTC)', 'date', (r) => toMs(r.sourceCreationDate)],
        ['Created (UTC)', 'datetime', (r) => toMs(r.creationDate)],
        ['Dispute by (UTC)', 'datetime', (r) => toMs(r.disputeByDate)],
        ['Vendor code', 'text', (r) => r.vendorCode],
        ['Marketplace', 'text', (r) => String(r.marketplace || '').toUpperCase()],
        ['Quantity', 'number', (r) => r.quantity],
        ['Currency', 'text', (r) => r.currency],
        ['Chargeback amount', 'money', (r) => r.chargebackAmount],
        ['Waived amount', 'money', (r) => r.waivedAmount],
        ['Reversed amount', 'money', (r) => r.reversedAmount],
        ['Invoices', 'text', (r) => join((r.invoices || []).map(invoiceText))],
        ['Data source', 'text', (r) => r.dataSource],
      ],
      // Each issue type carries its own attributes (ASIN, PO, FC, dimensions, …).
      extraColumns: (rows) => {
        const keys = new Set();
        for (const r of rows) for (const k of Object.keys(r.attributes || {})) keys.add(k);
        return [...keys].sort().map((k) => [attributeHeader(k), 'text', (r) => (r.attributes || {})[k]]);
      },
    },
  };

  function cell(record, name) {
    return (record && record.cells && record.cells[name]) || {};
  }

  function remittanceNumber(record) {
    const v = cell(record, 'header-payment-number').value;
    if (v && typeof v === 'object') return (v.linkText && v.linkText.string) || '';
    return v ?? '';
  }

  function remittanceLink(record) {
    const v = cell(record, 'header-payment-number').value;
    const url = v && typeof v === 'object' ? v.url : '';
    return url ? new URL(url, 'https://vendorcentral.amazon.com').href : '';
  }

  function invoiceText(inv) {
    if (inv === null || inv === undefined) return '';
    if (typeof inv !== 'object') return String(inv);
    return inv.invoiceNumber || inv.invoiceId || inv.id || JSON.stringify(inv);
  }

  function attributeHeader(key) {
    const words = String(key)
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .trim();
    return `Attr: ${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  }

  function columnsFor(reportId, rows) {
    const def = DEFINITIONS[reportId];
    return [...def.columns, ...(def.extraColumns ? def.extraColumns(rows) : [])];
  }

  function rowKey(reportId, raw) {
    const key = DEFINITIONS[reportId].key(raw);
    return key === undefined || key === null || key === '' ? null : String(key);
  }

  // -> { name, columns: [{ header, type }], rows: [[…]] } for VcaeXlsx, newest
  // first by the first date column (separate searches come back in their own order).
  function buildSheet(reportId, rawRows) {
    const columns = columnsFor(reportId, rawRows);
    const rows = rawRows.map((raw) =>
      columns.map(([, , get]) => {
        try {
          const v = get(raw);
          return v === undefined ? null : v;
        } catch {
          return null;
        }
      }),
    );
    const dateCol = columns.findIndex(([, type]) => type === 'date' || type === 'datetime');
    if (dateCol >= 0) {
      const at = (row) => (typeof row[dateCol] === 'number' ? row[dateCol] : -8.64e15);
      rows.sort((a, b) => at(b) - at(a));
    }
    return { name: REPORTS[reportId].label, columns: columns.map(([header, type]) => ({ header, type })), rows };
  }

  function aboutSheet(reportId, { start, end, issueType, rowCount, exportedAt, notes = [] }) {
    const report = REPORTS[reportId];
    const rows = [
      ['Page', report.menu],
      ['From', start],
      ['To', end],
      ['Dates filter on', report.dateField],
    ];
    if (reportId === 'chargebacks') rows.push(['Issue type', ISSUE_TYPES[issueType || 'ALL'] || issueType]);
    rows.push(['Rows', rowCount], ['Exported (UTC)', new Date(exportedAt).toISOString().replace('T', ' ').slice(0, 19)]);
    for (const note of notes) rows.push(['Note', note]);
    return {
      name: 'About',
      // 'number' still writes the non-numeric values as text.
      columns: [{ header: 'Field', width: 18 }, { header: 'Value', type: 'number', width: 80 }],
      rows,
      autoFilter: false,
    };
  }

  function fileNameFor(reportId, start, end, issueType) {
    const type = reportId === 'chargebacks' && issueType && issueType !== 'ALL' ? ` ${ISSUE_TYPES[issueType] || issueType}` : '';
    return `VendorCentral ${REPORTS[reportId].label}${type} ${start} to ${end}.xlsx`;
  }

  // How the popup describes a range before the run.
  function describePlan(reportId, start, end) {
    const report = REPORTS[reportId];
    const error = validateRange(reportId, start, end);
    if (error) return { ok: false, text: error };
    const days = daysBetween(start, end);
    const pieces = splitRange(start, end, report.chunkDays).length;
    const split = report.chunkDays && pieces > 1 ? `; Vendor Central allows ${report.chunkDays} days per search, so it runs ${pieces} searches` : '';
    return { ok: true, text: `${days} day(s) by ${report.dateField}${split}.` };
  }

  globalThis.VcaeReports = Object.freeze({
    REPORTS,
    ISSUE_TYPES,
    CHARGEBACK_PAGE_SIZE,
    CHARGEBACK_WINDOW,
    INVOICE_PAGE_ROWS,
    REMITTANCE_FORM,
    DISPUTES_TOKEN,
    parseDate,
    daysBetween,
    splitRange,
    halveRange,
    validateRange,
    coopRequest,
    auditRequest,
    invoicesRequest,
    remittanceRequest,
    disputesRequest,
    chargebacksRequest,
    toMs,
    parseMoney,
    rowKey,
    columnsFor,
    buildSheet,
    aboutSheet,
    fileNameFor,
    describePlan,
  });
})();
