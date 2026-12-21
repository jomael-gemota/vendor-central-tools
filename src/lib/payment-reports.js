(() => {
  const DAY_MS = 86400000;
  const CHARGEBACK_PAGE_SIZE = 1000;
  // The chargebacks search never reports (or returns) more than this many rows per query.
  const CHARGEBACK_WINDOW = 10000;
  const INVOICE_PAGE_ROWS = 15;
  const DISPUTE_PAGE_SIZE = 100;
  const PO_PAGE_SIZE = 1000;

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
    'purchase-orders': {
      label: 'Purchase Orders',
      menu: 'Orders › Purchase Orders › Manage POs (All)',
      dateField: 'order date (your time zone)',
      chunkDays: 0,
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

  const DISPUTE_LIST_PATH = '/disputes/api/listDisputes';
  const DISPUTE_SCOPE_KEY = /market|vendor|group|org|scope|account/i;

  // `scope` ({ fields, headers }) picks the marketplace and vendor group when
  // the signed-in marketplace has no default one (e.g. Canada).
  function disputesRequest(piece, pageNumber, token, scope) {
    const { fields = {}, headers = {} } = scope || {};
    return {
      method: 'POST',
      url: DISPUTE_LIST_PATH,
      parse: 'json',
      headers: { ...headers, 'anti-csrftoken-a2z': token },
      json: {
        ...fields,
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

  // Manage POs filters on the browser's local days, not UTC ones.
  function localDayStartMs(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }
  function localDayEndMs(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d + 1).getTime() - 1;
  }

  // The All sub-tab's search; the server rejects fields it doesn't know.
  function purchaseOrdersRequest(piece, lastEvaluatedKey) {
    const json = {
      getTotalNumOfResults: true,
      pageSize: PO_PAGE_SIZE,
      sortOrder: 'DESC',
      vcpoHeaderSortField: 'OrderDateUTC',
      vcpoHeaderSearchCriteria: {
        cancellationDeadlineFrom: null,
        cancellationDeadlineTo: null,
        consolidationIdList: [],
        fcIds: [],
        handoffWindowStartFrom: null,
        handoffWindowStartTo: null,
        handoffWindowEndFrom: null,
        handoffWindowEndTo: null,
        orderDateFrom: localDayStartMs(piece.start),
        orderDateTo: localDayEndMs(piece.end),
        orderIds: [],
        vendorList: [],
        vendorFacingStatus: [],
      },
      vcpoItemSearchCriteria: { externalIdList: [], fnskuList: [], vendorSkuList: [], merchantSkuList: [], itemOpen: null },
      fetchCancellationData: false,
      fetchCompleteItemData: false,
      fetchPriorityData: true,
      needsAttentionReasons: [],
    };
    if (lastEvaluatedKey) json.lastEvaluatedKey = lastEvaluatedKey;
    return { method: 'POST', url: '/po-api/vendor/members/po-mgmt/search/search-po-headers', parse: 'json', json };
  }

  // Epoch ms -> the local calendar day as UTC midnight, so Excel shows the day the grid shows.
  function localDay(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  }

  const PO_CODE_LABELS = {
    po_app_cancellation_state_not_cancelled: 'Not cancelled',
    po_app_cancellation_state_partially: 'Partially cancelled',
    po_app_cancellation_state_fully: 'Fully cancelled',
  };

  // "po_app_vendor_facing_status_confirmed" -> "Confirmed", "po_app_freight_collect" -> "Collect".
  function poLabel(code) {
    if (!code) return '';
    if (PO_CODE_LABELS[code]) return PO_CODE_LABELS[code];
    const words = String(code)
      .replace(/^po_app_(?:vendor_facing_status|condition|freight|cancellation_state)_/, '')
      .replace(/_/g, ' ')
      .trim();
    return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
  }

  const stage = (r, name) => (r && r[name]) || {};
  const count = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

  // Matches the grid: cases net of received and cancelled, units net of received only.
  function remainingCases(r) {
    return Math.max(0, count(stage(r, 'accepted').quantity) - count(stage(r, 'received').quantity) - count(stage(r, 'cancelled').quantity));
  }
  function remainingUnits(r) {
    return Math.max(0, count(stage(r, 'accepted').inventoryQty) - count(stage(r, 'received').inventoryQty));
  }

  function addressText(a) {
    if (!a || typeof a !== 'object') return '';
    const cityLine = [a.city, [a.stateOrRegion, a.zipCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return [a.addressName, a.addressLine1, a.addressLine2, cityLine, a.districtOrCountry].filter(Boolean).join(', ');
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
    'purchase-orders': {
      key: (r) => r.poId || r.id,
      columns: [
        ['PO', 'text', (r) => r.poId || r.id],
        ['Status', 'text', (r) => poLabel(r.vendorStatus)],
        ['Vendor code', 'text', (r) => r.vendor],
        ['PO items', 'int', (r) => r.totalQuantity],
        ['Order date', 'date', (r) => localDay(r.orderDate)],
        ['Ship to location', 'text', (r) => r.shipLocation],
        ['SAN', 'text', (r) => r.fcSanCode],
        ['Freight terms', 'text', (r) => poLabel(r.freightTerms)],
        ['Window start', 'date', (r) => localDay(r.handOffStart)],
        ['Window end', 'date', (r) => localDay(r.handOffEnd)],
        ['Requested quantity (cases)', 'int', (r) => stage(r, 'submitted').quantity],
        ['Requested quantity (units)', 'int', (r) => stage(r, 'submitted').inventoryQty],
        ['Accepted quantity (cases)', 'int', (r) => stage(r, 'accepted').quantity],
        ['Accepted quantity (units)', 'int', (r) => stage(r, 'accepted').inventoryQty],
        ['ASN quantity (units)', 'int', (r) => stage(r, 'asn').inventoryQty],
        ['Received quantity (cases)', 'int', (r) => stage(r, 'received').quantity],
        ['Received quantity (units)', 'int', (r) => stage(r, 'received').inventoryQty],
        ['Cancelled quantity (cases)', 'int', (r) => stage(r, 'cancelled').quantity],
        ['Cancelled quantity (units)', 'int', (r) => stage(r, 'cancelled').inventoryQty],
        ['Remaining quantity (cases)', 'int', remainingCases],
        ['Remaining quantity (units)', 'int', remainingUnits],
        ['Currency', 'text', (r) => r.foreignCurrencyCode],
        ['Total requested cost', 'money', (r) => stage(r, 'submitted').totalCost],
        ['Total accepted cost', 'money', (r) => stage(r, 'accepted').totalCost],
        ['Total received cost', 'money', (r) => stage(r, 'received').totalCost],
        ['Total cancelled cost', 'money', (r) => stage(r, 'cancelled').totalCost],
        ['Cancellation deadline', 'date', (r) => localDay(r.cancellationDeadline)],
        ['Cancellation status', 'text', (r) => poLabel(r.cancellationState)],
        ['Purchasing entity', 'text', (r) => r.purchasingEntity],
        ['Ship-to address', 'text', (r) => addressText(r.shippingAddress)],
      ],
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

  function fileNameFor(reportId, start, end, issueType, ext = 'xlsx') {
    const type = reportId === 'chargebacks' && issueType && issueType !== 'ALL' ? ` ${ISSUE_TYPES[issueType] || issueType}` : '';
    return `VendorCentral ${REPORTS[reportId].label}${type} ${start} to ${end}.${ext}`;
  }

  // ---- Per-row files ("Also export each item") ----

  const ITEM_PAGES = new Set(['coop-deductions', 'coop-audit', 'invoices', 'remittance', 'disputes']);
  const hasItemFiles = (reportId) => ITEM_PAGES.has(reportId);

  // Safe as one path segment on Windows, macOS and inside a ZIP.
  function safeName(text, max = 120) {
    const clean = String(text ?? '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '');
    return (clean || 'file').slice(0, max).trim();
  }

  function splitExt(name) {
    const m = /^(.*?)(\.[A-Za-z0-9]{1,6})?$/.exec(String(name));
    return { base: m[1], ext: m[2] || '' };
  }

  const remittancePaymentId = (row) => String(cell(row, 'header-payment-id').value || row.key || '');

  function coopItemRequest(row, origin) {
    const query = new URLSearchParams({
      invoiceNumber: row.INVOICE_NUMBER,
      agreementNumber: row.AGREEMENT_NUMBER,
      fileType: 'CSV',
      currentURL: `${origin}/hz/vendor/members/coop`,
    });
    return { url: `/hz/vendor/members/coop/resource/invoice/download?${query}`, parse: 'binary' };
  }

  function auditReportsRequest(row) {
    const query = new URLSearchParams({ invoiceNumber: row.invoiceId, vendorId: row.vendorId });
    return { url: `/hz/vendor/members/coop/resource/audit-claims/backup-reports/list?${query}`, parse: 'json' };
  }

  function auditReportRequest(row, reportPath) {
    const query = new URLSearchParams({ reportPath, vendorId: row.vendorId, invoiceNumber: row.invoiceId });
    return { url: `/hz/vendor/members/coop/resource/audit-claims/backup-report?${query}`, parse: 'binary' };
  }

  function invoiceItemRequest(row) {
    const query = new URLSearchParams({
      invoiceNumber: row.vendorInvoiceNumber,
      payeeCode: row.payeeCode,
      marketscopeId: row.marketplaceId || 'US',
    });
    return { url: `/invoice-management/api/viewPrintableInvoice?${query}`, parse: 'binary' };
  }

  function remittanceItemRequest(row, marketplaceId) {
    const query = new URLSearchParams({ marketplaceId, paymentIds: remittancePaymentId(row) });
    return { url: `/hz/vendor/members/remittance/resource/download?${query}`, parse: 'binary' };
  }

  const DISPUTE_CONTEXT_REQUEST = { url: '/disputes/api/getVendorContext', parse: 'json' };

  // The group flagged `default`, else the first one.
  const pickGroup = (list) => (list.find((g) => g && g.default) || list[0]).vendorGroupId;

  function vendorGroupFor(context, marketplace) {
    const groups = (context && context.vendorContextDataMap) || context || {};
    const byMarket = groups.marketscopeToVendorGroups || {};
    const list = byMarket[marketplace] || Object.values(byMarket)[0] || [];
    return list.length ? pickGroup(list) : null;
  }

  // The marketplace and vendor-group fields and the headers the Disputes page
  // sent with its own last listDisputes call (an api-hook.js snapshot).
  function pageDisputeScope(snapshot) {
    const scope = { fields: {}, headers: {} };
    if (!snapshot) return scope;
    for (const [name, value] of Object.entries(snapshot.headers || {})) {
      if (!/csrf/i.test(name)) scope.headers[name] = value;
    }
    let body = null;
    try {
      body = JSON.parse((snapshot.bodies || {})[DISPUTE_LIST_PATH] || 'null');
    } catch {
      body = null;
    }
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      for (const [key, value] of Object.entries(body)) {
        if (DISPUTE_SCOPE_KEY.test(key) && value !== null && value !== undefined && value !== '') scope.fields[key] = value;
      }
    }
    return scope;
  }

  const MARKET_BY_HOST = {
    'amazon.com': 'US',
    'amazon.ca': 'CA',
    'amazon.com.mx': 'MX',
    'amazon.com.br': 'BR',
    'amazon.co.uk': 'UK',
    'amazon.de': 'DE',
    'amazon.fr': 'FR',
    'amazon.it': 'IT',
    'amazon.es': 'ES',
    'amazon.nl': 'NL',
    'amazon.co.jp': 'JP',
    'amazon.com.au': 'AU',
    'amazon.in': 'IN',
  };

  function marketForOrigin(origin) {
    try {
      return MARKET_BY_HOST[new URL(origin).hostname.replace(/^vendorcentral\./, '')] || '';
    } catch {
      return '';
    }
  }

  // { marketplace, vendorGroupId } from getVendorContext: `preferred` if it has
  // a vendor group, else the first marketplace that has one; null if none does.
  function disputeScopeFromContext(context, preferred) {
    const groups = ((context && context.vendorContextDataMap) || context || {}).marketscopeToVendorGroups || {};
    const markets = Object.keys(groups).filter((m) => Array.isArray(groups[m]) && groups[m].length);
    const marketplace = markets.includes(preferred) ? preferred : markets[0];
    return marketplace ? { marketplace, vendorGroupId: pickGroup(groups[marketplace]) } : null;
  }

  function disputeBody(row, vendorGroupId) {
    return { disputeId: row.disputeId, marketplace: row.orgId || 'US', vendorGroupId };
  }

  function disputeDetailRequest(row, vendorGroupId, token) {
    return {
      method: 'POST',
      url: '/disputes/api/getDispute',
      parse: 'json',
      headers: { 'anti-csrftoken-a2z': token },
      json: disputeBody(row, vendorGroupId),
    };
  }

  function disputeDocumentsRequest(row, vendorGroupId, token) {
    return { ...disputeDetailRequest(row, vendorGroupId, token), url: '/disputes/api/getDocuments' };
  }

  function disputeAttachmentRequest(row, doc, vendorGroupId) {
    const query = new URLSearchParams({
      fileKey: doc.fileKey,
      fileName: doc.fileName,
      disputeId: row.disputeId,
      fileSource: doc.fileSource || 'VC',
      marketplace: row.orgId || 'US',
      vendorGroupId: String(vendorGroupId),
    });
    return { url: `/disputes/api/downloadAttachment?${query}`, parse: 'binary', allowHtml: true };
  }

  // Path inside the ZIP for a row's file (extra = Audit report name / attachment name).
  function itemPath(reportId, row, ext, extra) {
    const name = {
      'coop-deductions': () => `CoOp ${row.INVOICE_NUMBER}`,
      'coop-audit': () => `Audit ${row.invoiceId} ${splitExt(extra).base}`,
      invoices: () => `Invoice ${row.vendorInvoiceNumber}`,
      remittance: () => `Remittance ${remittanceNumber(row) || 'payment'} (${remittancePaymentId(row)})`,
      disputes: () => `Dispute ${row.disputeId}`,
    }[reportId]();
    if (reportId === 'disputes' && extra) {
      const { base, ext: own } = splitExt(extra);
      return `items/${safeName(name)} attachments/${safeName(base)}${own || ext}`;
    }
    return `items/${safeName(name)}${ext}`;
  }

  // What a row is called in logs and in "_not exported.csv".
  function itemLabel(reportId, row) {
    return {
      'coop-deductions': () => `CoOp invoice ${row.INVOICE_NUMBER}`,
      'coop-audit': () => `Audit posting ${row.invoiceId}`,
      invoices: () => `Invoice ${row.vendorInvoiceNumber}`,
      remittance: () => `Payment ${remittanceNumber(row) || remittancePaymentId(row)}`,
      disputes: () => `Dispute ${row.disputeId}`,
    }[reportId]();
  }

  const EXT_BY_TYPE = [
    [/pdf/i, '.pdf'],
    [/spreadsheetml|excel/i, '.xlsx'],
    [/csv/i, '.csv'],
    [/png/i, '.png'],
    [/jpe?g/i, '.jpg'],
    [/zip/i, '.zip'],
    [/text\/plain/i, '.txt'],
  ];

  // Extension from Content-Disposition, then Content-Type, else the fallback.
  function extFor(contentType, disposition, fallback) {
    const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition || '');
    if (named) {
      const { ext } = splitExt(decodeURIComponent(named[1]).trim());
      if (ext) return ext.toLowerCase();
    }
    const hit = EXT_BY_TYPE.find(([re]) => re.test(contentType || ''));
    return hit ? hit[1] : fallback;
  }

  // Already-compressed formats are stored as-is in the ZIP.
  const isCompressed = (ext) => /^\.(pdf|xlsx|docx|pptx|zip|png|jpe?g|gif|webp)$/i.test(ext);

  function csvCell(v) {
    if (v === null || v === undefined) return '';
    const text = String(v);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  // UTF-8 BOM so Excel reads accents and dashes correctly.
  function toCsv(lines) {
    return `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
  }

  const DISPUTE_TYPE_NAMES = {
    SI: 'Quantity Variance',
    PC: 'Price Variance',
    CC: 'CoOp',
    VR: 'Vendor Returns',
    CB: 'Chargebacks',
    SIRedispute: 'PQV Redispute',
    GRN: 'Goods Receipt Note',
  };

  const day = (v) => {
    const ms = toMs(v);
    return ms === null ? null : isoDate(ms);
  };
  const num = (v) => (v && typeof v === 'object' ? amount(v) : v);
  const pick = (a, b) => (a !== null && a !== undefined && a !== '' ? a : b);

  // [header, (line, item) => value]; columns empty on every row are dropped.
  const DISPUTE_LINE_COLUMNS = [
    ['Invoice ID', (l) => l.invoiceId],
    ['Invoice Number', (l, i) => pick(i.invoiceNumber, l.invoiceNumber)],
    ['Return ID', (l) => l.returnId],
    ['Shipment Request ID', (l) => l.shipmentRequestId],
    ['Vendor Code', (l) => l.vendorCode],
    ['Payee Code', (l) => l.payeeCode],
    ['Invoice Date', (l) => day(l.invoiceDate)],
    ['Processed Date', (l) => day(l.processedDate)],
    ['Warehouse', (l) => l.warehouseId],
    ['Shipped To FC', (l) => l.shippedToFc],
    ['Appointment ID', (l) => l.appointmentId],
    ['Appointment Date', (l) => day(l.appointmentDate)],
    ['Agreement Number', (l) => l.agreementNumber],
    ['CCOGS Invoice ID', (l) => l.ccogsInvoiceId],
    ['Payment Term', (l) => l.paymentTerm],
    ['Payment Type', (l) => l.paymentType],
    ['PO', (l, i) => i.poId],
    ['ASIN', (l, i) => i.asin],
    ['UPC/EAN/SKU/GTIN', (l, i) => i.shippedUpcEanSkuGtin],
    ['Shipped Date', (l, i) => day(i.shippedDate)],
    ['Unit Cost', (l, i) => i.unitPrice],
    ['Invoice Cost', (l, i) => num(i.invoiceCost)],
    ['Amazon Paid Cost', (l, i) => num(i.amazonPaidCost)],
    ['Resolution Cost', (l, i) => num(i.disputeResolutionCost)],
    ['Qty', (l, i) => i.quantity],
    ['Invoiced Qty', (l, i) => pick(i.invoicedQuantity, l.invoicedQuantity)],
    ['Invoiced Amount', (l, i) => num(i.invoicedAmount)],
    ['Received Qty', (l, i) => pick(i.receivedQuantity, l.receivedQuantity)],
    ['Returned Qty', (l, i) => i.returnedQuantity],
    ['Shortage Qty', (l, i) => i.shortageQuantity],
    ['Shortage Amount', (l, i) => num(i.shortageAmount)],
    ['Gap From Invoiced Qty', (l, i) => i.gapFromInvoicedQuantity],
    ['Total Amount', (l, i) => num(i.totalAmount)],
    ['Disputed Qty', (l, i) => pick(i.disputeQuantity, l.disputeQuantity)],
    ['Disputed Amount', (l, i) => pick(num(i.disputeAmount), num(l.disputeAmount))],
    ['Approved Qty', (l, i) => pick(i.approvedQuantity, l.approvedQuantity)],
    ['Approved Amount', (l, i) => pick(num(i.approvedAmount), num(l.approvedAmount))],
    ['Decision', (l, i) => i.disputeDecision],
    ['Reason', (l, i) => i.disputeReason],
    ['Dispute Comment', (l, i) => i.disputeComments],
  ];

  // Same layout as the Download button on a dispute: a summary block, then line items.
  function disputeCsv(dispute) {
    const d = dispute || {};
    const currency = (d.disputeAmount && d.disputeAmount.currency) || (d.approvedAmount && d.approvedAmount.currency) || '';
    const lines = [
      ['Dispute Summary'],
      ['Dispute ID', d.disputeId],
      ['Dispute Type', label(DISPUTE_TYPE_NAMES, d.disputeType)],
      ['Dispute Status', label(DISPUTE_STATUSES, d.disputeStatus)],
      ['Dispute Sub-status', label(DISPUTE_SUB_STATUSES, d.disputeSubStatus)],
      ['Dispute Reason Code', d.reasonCode],
      ['Marketplace', d.orgId],
      ['Currency', currency],
      ['Total Dispute Amount', amount(d.disputeAmount)],
      ['Approved Amount', amount(d.approvedAmount)],
      ['Created On', day(d.creationDate)],
      ['Resolved On', day(d.resolutionDate)],
    ];
    if (d.isRedispute) lines.push(['Re-dispute Of', join(d.initialDisputeIds)]);
    lines.push(['Title', d.disputeTitle], ['Justification', d.disputeJustification]);

    const rows = [];
    for (const line of d.disputeLines || []) {
      const items = line.disputeLineItems && line.disputeLineItems.length ? line.disputeLineItems : [{}];
      for (const item of items) rows.push(DISPUTE_LINE_COLUMNS.map(([, get]) => get(line, item || {}) ?? null));
    }
    const keep = DISPUTE_LINE_COLUMNS.map((_, c) => rows.some((r) => r[c] !== null && r[c] !== ''));
    lines.push(
      [],
      ['Line Items'],
      DISPUTE_LINE_COLUMNS.filter((_, c) => keep[c]).map(([h]) => h),
      ...rows.map((r) => r.filter((_, c) => keep[c])),
    );
    return toCsv(lines);
  }

  function failuresCsv(failures) {
    return toCsv([['Item', 'File', 'Error'], ...failures.map((f) => [f.label, f.path || '', f.error])]);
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
    PO_PAGE_SIZE,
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
    purchaseOrdersRequest,
    poLabel,
    toMs,
    parseMoney,
    rowKey,
    columnsFor,
    buildSheet,
    aboutSheet,
    fileNameFor,
    describePlan,
    hasItemFiles,
    safeName,
    coopItemRequest,
    auditReportsRequest,
    auditReportRequest,
    invoiceItemRequest,
    remittanceItemRequest,
    DISPUTE_CONTEXT_REQUEST,
    vendorGroupFor,
    pageDisputeScope,
    marketForOrigin,
    disputeScopeFromContext,
    disputeDetailRequest,
    disputeDocumentsRequest,
    disputeAttachmentRequest,
    itemPath,
    itemLabel,
    extFor,
    isCompressed,
    disputeCsv,
    failuresCsv,
  });
})();
