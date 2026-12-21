const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  folder: 'VendorCentral Agreements',
  datedSubfolder: true,
  outputMode: 'zip',
  delayMs: 800,
  customSelector: '',
  customOnly: false,
  allPages: true,
};
const OPTIONS_KEY = 'optionsV2';
const INVENTORY_KEY = 'inventoryV1';
const REPORTS_KEY = 'reportsV1';

const INVENTORY_DASHBOARD_URL = 'https://vendorcentral.amazon.com/retail-analytics/dashboard/inventory';

// Opening the popup on one of these pages preselects it in Excel reports.
const REPORT_PAGES = [
  ['coop-audit', /\/hz\/vendor\/members\/coop.*audit/i],
  ['coop-deductions', /\/hz\/vendor\/members\/coop/i],
  ['invoices', /\/invoice-management\//i],
  ['remittance', /\/hz\/vendor\/members\/remittance/i],
  ['disputes', /\/disputes\//i],
  ['chargebacks', /\/scc\/chargebacks|\/kt\/vendor\/members\/(iframe\/)?performance/i],
  ['purchase-orders', /\/po\/vendor\/members\/po-mgmt/i],
];

const state = {
  tab: null,
  items: [],
  selected: new Set(),
  pageNumber: null,
  running: false,
  runView: null,
  onVendorCentral: false,
  onDashboard: false,
  scanned: false,
};

function showError(message) {
  const el = $('error');
  el.textContent = message || '';
  el.hidden = !message;
}

function friendlyError(message) {
  if (/Cannot access|cannot be scripted|chrome:\/\/|extensions gallery/i.test(message)) {
    return 'Chrome does not allow extensions on this page. Open Vendor Central in a normal tab and try again.';
  }
  return message;
}

async function loadOptions() {
  const stored = await chrome.storage.local.get(OPTIONS_KEY);
  const o = { ...DEFAULTS, ...(stored[OPTIONS_KEY] || {}) };
  $('opt-zip').checked = o.outputMode !== 'files';
  $('opt-folder').value = o.folder;
  $('opt-dated').checked = o.datedSubfolder;
  $('opt-delay').value = o.delayMs;
  $('opt-selector').value = o.customSelector;
  $('opt-custom-only').checked = o.customOnly;
  $('opt-all-pages').checked = o.allPages;
  if (o.customSelector) $('options').open = true;
  updateFolderLabel();
}

function updateFolderLabel() {
  $('opt-folder-label').textContent = $('opt-zip').checked
    ? 'ZIP and folder name'
    : 'Download folder (inside your Downloads folder)';
}

function readOptions() {
  return {
    folder: $('opt-folder').value.trim() || DEFAULTS.folder,
    datedSubfolder: $('opt-dated').checked,
    outputMode: $('opt-zip').checked ? 'zip' : 'files',
    delayMs: Math.max(0, Number($('opt-delay').value) || 0),
    customSelector: $('opt-selector').value.trim(),
    customOnly: $('opt-custom-only').checked,
    allPages: $('opt-all-pages').checked,
    startPage: startPage(),
  };
}

function startPage() {
  const n = Math.floor(Number($('opt-start-page').value));
  return Number.isFinite(n) && n > 1 ? n : 0;
}

// The start page is chosen per run, so it isn't remembered.
async function saveOptions() {
  const options = readOptions();
  delete options.startPage;
  await chrome.storage.local.set({ [OPTIONS_KEY]: options });
  updateFolderLabel();
  updateDownloadButton();
}

function send(message) {
  return chrome.runtime.sendMessage(message);
}

function updateDownloadButton(running = false) {
  const btn = $('download');
  const allPages = $('opt-all-pages').checked;
  const zip = $('opt-zip').checked;
  const n = state.selected.size;
  btn.disabled = running || n === 0;
  const from = startPage() || state.pageNumber;
  $('start-page-row').hidden = !allPages;
  const scope = !allPages ? `${n} selected` : from > 1 ? `pages ${from}–last` : 'all pages';
  btn.textContent = running
    ? busyLabel()
    : zip
      ? `Download ${scope} as ZIP`
      : `Download ${scope}`;
  $('count-label').textContent = `${state.items.length} found · ${n} selected`;
  $('select-all').checked = n > 0 && n === state.items.length;
  $('select-all').indeterminate = n > 0 && n < state.items.length;
}

function renderItems() {
  const list = $('item-list');
  list.replaceChildren();
  $('results').hidden = false;
  $('empty').hidden = state.items.length > 0;
  $('copy-links').hidden = !state.items.some((i) => i.url);

  for (const item of state.items) {
    const li = document.createElement('li');
    li.className = 'item';

    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state.selected.has(item.id);
    box.id = `chk-${item.id}`;
    box.addEventListener('change', () => {
      if (box.checked) state.selected.add(item.id);
      else state.selected.delete(item.id);
      updateDownloadButton();
    });

    const body = document.createElement('label');
    body.className = 'item-body';
    body.htmlFor = box.id;

    const name = document.createElement('div');
    name.className = 'item-name';
    name.textContent = item.name;

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    const badge = document.createElement('span');
    badge.className = `badge ${item.kind}`;
    badge.textContent = { link: 'PDF link', print: 'Agreement', click: 'Button' }[item.kind] || item.kind;
    const detail = document.createElement('span');
    detail.textContent = item.kind === 'print' ? item.context : item.url || item.label || item.context;
    detail.title = item.url || item.context || '';
    meta.append(badge, detail);

    body.append(name, meta);
    li.append(box, body);
    list.append(li);
  }
  updateDownloadButton();
}

async function scan() {
  showError('');
  state.scanned = true;
  const btn = $('scan');
  btn.disabled = true;
  btn.classList.add('loading');
  btn.textContent = 'Scanning…';
  try {
    await saveOptions();
    const res = await send({ type: 'scan', tabId: state.tab.id, options: readOptions() });
    if (!res || !res.ok) throw new Error((res && res.error) || 'Scan failed');
    state.items = res.items;
    state.pageNumber = res.pageNumber;
    $('current-page').textContent = res.pageNumber ? `Table is on page ${res.pageNumber}` : '';
    $('opt-start-page').placeholder = String(res.pageNumber || 1);
    state.selected = new Set(res.items.map((i) => i.id));
    renderItems();
  } catch (err) {
    showError(friendlyError(err.message));
  } finally {
    btn.disabled = false;
    btn.classList.remove('loading');
    btn.textContent = state.items.length ? 'Rescan page' : 'Scan this page';
  }
}

// Runs inside each frame of the page. Copying <body> from DevTools misses both
// iframes (Vendor Central loads some agreement lists in one) and shadow DOM.
function collectFrameHtml() {
  const roots = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        roots.push(el.shadowRoot);
        walk(el.shadowRoot);
      }
    }
  };
  walk(document);
  let html;
  try {
    html = document.documentElement.getHTML({ shadowRoots: roots });
  } catch {
    html = document.documentElement.innerHTML;
  }
  html = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '<script></script>')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>');
  return { url: location.href, name: window.name, title: document.title, html };
}

async function saveHtml() {
  showError('');
  const btn = $('save-html');
  btn.disabled = true;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: state.tab.id, allFrames: true },
      func: collectFrameHtml,
    });
    const parts = results
      .filter((r) => r.result)
      .map((r) => {
        const { url, name, title, html } = r.result;
        return `===== Frame ${r.frameId}${name ? ` "${name}"` : ''}: ${url} (${title}) =====\n<html>${html}</html>\n`;
      });
    const blob = new Blob([parts.join('\n')], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    await chrome.downloads.download({ url, filename: 'vendor-central-page-html.txt', saveAs: false });
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    btn.textContent = `Saved ${parts.length} frame(s) to Downloads`;
  } catch (err) {
    showError(friendlyError(err.message));
  } finally {
    btn.disabled = false;
    setTimeout(() => (btn.textContent = 'Save page HTML for support'), 4000);
  }
}

async function download() {
  showError('');
  const items = state.items.filter((i) => state.selected.has(i.id));
  await saveOptions();
  const res = await send({ type: 'download', tabId: state.tab.id, items, options: readOptions() });
  if (!res || !res.ok) showError((res && res.error) || 'Could not start downloads');
}

async function loadInventory(isCanadaSite) {
  const { DEFAULT_RANGE } = globalThis.VcaeInventory;
  const stored = (await chrome.storage.local.get(INVENTORY_KEY))[INVENTORY_KEY] || {};
  $('inv-market').value = stored.market || (isCanadaSite ? 'CA' : 'US');
  $('inv-start').value = stored.start || DEFAULT_RANGE.start;
  $('inv-end').value = stored.end || DEFAULT_RANGE.end;
  updateInventory();
}

function readInventory() {
  return { market: $('inv-market').value, start: $('inv-start').value, end: $('inv-end').value };
}

function updateInventory() {
  const { weeksBetween } = globalThis.VcaeInventory;
  const { start, end } = readInventory();
  const weeks = weeksBetween(start, end);
  $('inv-summary').textContent = weeks.length
    ? `${weeks.length} week(s): ${weeks[0].startDate} to ${weeks[weeks.length - 1].endDate}`
    : 'No full Monday–Sunday week falls between these dates.';
  $('inv-not-dashboard').hidden = state.onDashboard;
  $('inv-open-dashboard').hidden = state.onDashboard;
  $('inv-export').hidden = !state.onDashboard;
  $('inv-export').disabled = state.running || weeks.length === 0;
  $('inv-export').textContent = state.running
    ? busyLabel()
    : `Export ${weeks.length} weekly CSV${weeks.length === 1 ? '' : 's'}`;
}

function busyLabel() {
  return {
    agreements: 'Agreement download in progress…',
    inventory: 'Inventory export in progress…',
    reports: 'Excel export in progress…',
  }[state.runView];
}

function isoToday(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function loadReports(pageReport) {
  const { REPORTS, ISSUE_TYPES } = globalThis.VcaeReports;
  const option = (value, text) => Object.assign(document.createElement('option'), { value, textContent: text });
  $('rep-page').replaceChildren(...Object.entries(REPORTS).map(([id, r]) => option(id, r.menu)));
  $('rep-issue').replaceChildren(...Object.entries(ISSUE_TYPES).map(([id, text]) => option(id, text)));
  const stored = (await chrome.storage.local.get(REPORTS_KEY))[REPORTS_KEY] || {};
  $('rep-page').value = pageReport || (REPORTS[stored.report] ? stored.report : 'coop-deductions');
  $('rep-issue').value = ISSUE_TYPES[stored.issueType] ? stored.issueType : 'ALL';
  $('rep-start').value = stored.start || isoToday(-89);
  $('rep-end').value = stored.end || isoToday();
  $('rep-items').checked = stored.withItems !== false;
  updateReports();
}

function readReports() {
  return {
    report: $('rep-page').value,
    issueType: $('rep-issue').value,
    start: $('rep-start').value,
    end: $('rep-end').value,
    withItems: $('rep-items').checked,
  };
}

function updateReports() {
  const { report, start, end, withItems } = readReports();
  const { describePlan, hasItemFiles } = globalThis.VcaeReports;
  const plan = describePlan(report, start, end);
  const items = withItems && hasItemFiles(report);
  $('rep-issue-row').hidden = report !== 'chargebacks';
  $('rep-items-row').hidden = !hasItemFiles(report);
  $('rep-summary').textContent = items
    ? `${plan.text} Each item is fetched one by one, so large ranges can take a while.`
    : plan.text;
  $('rep-not-vc').hidden = state.onVendorCentral;
  $('rep-export').disabled = state.running || !plan.ok || !state.onVendorCentral;
  $('rep-export').textContent = state.running ? busyLabel() : items ? 'Export to ZIP' : 'Export to Excel';
}

async function saveReports() {
  await chrome.storage.local.set({ [REPORTS_KEY]: readReports() });
  updateReports();
}

async function exportReport() {
  showError('');
  await saveReports();
  const res = await send({ type: 'report-export', tabId: state.tab.id, ...readReports() });
  if (!res || !res.ok) showError((res && res.error) || 'Could not start the export');
}

async function saveInventory() {
  await chrome.storage.local.set({ [INVENTORY_KEY]: readInventory() });
  updateInventory();
}

async function showInventoryFolder() {
  const folder = await globalThis.VcaeFolderStore.get().catch(() => null);
  $('inv-folder').textContent = folder
    ? `Saves into the "${folder.name}" folder (you can change it in the export tab).`
    : "You'll pick the save folder once, in the export tab that opens.";
}

// The export tab writes the files and holds the folder permission, so the run
// starts from there rather than from this popup, which closes on blur.
async function exportInventory() {
  showError('');
  await saveInventory();
  const query = new URLSearchParams({ tab: String(state.tab.id), ...readInventory() });
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`src/export/export.html?${query}`),
    index: state.tab.index + 1,
    openerTabId: state.tab.id,
  });
  window.close();
}

function renderRun(run) {
  const panel = $('progress');
  state.running = Boolean(run && (run.status === 'running' || run.status === 'zipping'));
  state.runView = run ? { inventory: 'inventory', report: 'reports' }[run.mode] || 'agreements' : null;
  updateInventory();
  updateReports();
  if (!run) {
    panel.hidden = true;
    $('progress-error').hidden = true;
    updateDownloadButton(false);
    return;
  }
  panel.hidden = false;
  for (const view of ['inventory', 'agreements', 'reports']) {
    panel.classList.toggle(`view-${view}`, state.runView === view);
  }
  const running = state.running;
  const zip = run.mode === 'zip';
  const inventory = run.mode === 'inventory';
  const report = run.mode === 'report';
  const items = report && run.phase === 'items';
  const reportZip = report && /\.zip$/i.test(run.folder || '');
  const titles = {
    running: inventory
      ? `Exporting week ${run.current || '…'}`
      : items
        ? `Exporting each ${run.reportLabel || 'report'} item…`
        : report
          ? `Reading ${run.reportLabel || 'report'}…`
          : `${zip ? 'Collecting PDFs' : 'Downloading'}… (page ${run.page || 1})`,
    zipping: report && !reportZip ? 'Writing the Excel file…' : 'Creating ZIP…',
    finished: run.failed ? 'Finished with some failures' : 'All done',
    cancelled: run.zipFile ? `Cancelled (partial ${report ? 'file' : 'ZIP'} saved)` : 'Cancelled',
    error: 'Stopped with an error',
  };
  $('progress-title').textContent = titles[run.status] || run.status;
  const processed = (run.done || 0) + (run.failed || 0);
  const verb = zip ? 'collected' : inventory ? 'exported' : 'saved';
  $('progress-count').textContent = items
    ? `${processed} / ${run.total || 0} item(s) · ${run.files || 0} file(s)${run.failed ? ` · ${run.failed} with problems` : ''}`
    : report
      ? `${run.rows || 0} row(s) · ${run.done || 0} / ${run.total || 0} request(s)`
    : `${run.done || 0} ${verb}${run.failed ? ` · ${run.failed} failed` : ''} / ${run.total || 0}`;
  $('bar-fill').style.width = run.total ? `${Math.round((processed / run.total) * 100)}%` : running ? '5%' : '100%';
  const bytes = run.zipBytes || 0;
  const sizeMb = !bytes
    ? ''
    : bytes < 1048576
      ? ` (${Math.max(1, Math.round(bytes / 1024))} KB)`
      : ` (${(bytes / 1048576).toFixed(1)} MB)`;
  $('progress-folder').textContent = report
    ? `${run.zipFile ? 'Saved to' : 'Will save'} Downloads/${run.folder}${run.zipFile ? sizeMb : ''}`
    : zip
      ? run.zipFile
        ? `Saved to Downloads/${run.zipFile}${sizeMb}`
        : `Will save Downloads/${run.folder}.zip${sizeMb}`
      : run.folder
        ? `Saving to ${inventory ? '' : 'Downloads/'}${run.folder}`
        : '';
  $('cancel').hidden = !running;
  $('clear').hidden = running;

  const log = $('log');
  log.replaceChildren(
    ...(run.log || []).slice(-50).map((entry) => {
      const li = document.createElement('li');
      li.textContent = entry.message;
      if (entry.level === 'error') li.className = 'error';
      return li;
    }),
  );
  log.scrollTop = log.scrollHeight;
  const runError = run.status === 'error' ? run.error || '' : '';
  $('progress-error').textContent = runError;
  $('progress-error').hidden = !runError;
  updateDownloadButton(running);
}

function showView(view) {
  document.body.dataset.view = view;
  for (const tab of document.querySelectorAll('.tab')) {
    tab.setAttribute('aria-selected', String(tab.dataset.view === view));
  }
  if (view === 'agreements' && state.onVendorCentral && !state.onDashboard && !state.scanned) scan();
}

async function init() {
  $('app-version').textContent = `v${chrome.runtime.getManifest().version}`;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  state.tab = tab;
  state.onVendorCentral = /^https:\/\/vendorcentral\.amazon\./i.test(tab?.url || '');
  state.onDashboard = state.onVendorCentral && /^https:\/\/[^/]+\/retail-analytics\//i.test(tab.url);
  $('site-warning').hidden = state.onVendorCentral || !tab?.url;

  await loadOptions();
  await loadInventory(/^https:\/\/vendorcentral\.amazon\.ca\//i.test(tab?.url || ''));
  await showInventoryFolder();
  const path = state.onVendorCentral ? new URL(tab.url).pathname : '';
  const pageReport = (REPORT_PAGES.find(([, pattern]) => pattern.test(path)) || [])[0] || null;
  await loadReports(pageReport);
  $('rep-export').addEventListener('click', exportReport);
  for (const id of ['rep-page', 'rep-issue', 'rep-start', 'rep-end', 'rep-items']) {
    $(id).addEventListener('change', saveReports);
  }
  $('inv-export').addEventListener('click', exportInventory);
  $('inv-open-dashboard').addEventListener('click', async () => {
    await chrome.tabs.create({ url: INVENTORY_DASHBOARD_URL });
    window.close();
  });
  for (const tabButton of document.querySelectorAll('.tab')) {
    tabButton.addEventListener('click', () => showView(tabButton.dataset.view));
  }
  for (const id of ['inv-market', 'inv-start', 'inv-end']) {
    $(id).addEventListener('change', saveInventory);
  }
  await send({ type: 'ping' }).catch(() => {});
  const { run } = await chrome.storage.session.get('run');
  renderRun(run);

  $('scan').addEventListener('click', scan);
  $('download').addEventListener('click', download);
  $('save-html').addEventListener('click', saveHtml);
  $('cancel').addEventListener('click', () => send({ type: 'cancel' }));
  $('clear').addEventListener('click', () => send({ type: 'clear' }).then(() => showError('')));
  $('select-all').addEventListener('change', (e) => {
    state.selected = e.target.checked ? new Set(state.items.map((i) => i.id)) : new Set();
    renderItems();
  });
  $('copy-links').addEventListener('click', async () => {
    const urls = state.items.filter((i) => state.selected.has(i.id) && i.url).map((i) => i.url);
    await navigator.clipboard.writeText(urls.join('\n'));
    $('copy-links').textContent = `Copied ${urls.length}`;
    setTimeout(() => ($('copy-links').textContent = 'Copy links'), 1500);
  });
  $('opt-start-page').addEventListener('input', () => updateDownloadButton());
  for (const id of ['opt-zip', 'opt-folder', 'opt-dated', 'opt-delay', 'opt-selector', 'opt-custom-only', 'opt-all-pages']) {
    $(id).addEventListener('change', saveOptions);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.run) renderRun(changes.run.newValue);
  });

  const reportRunning = state.running && state.runView === 'reports';
  showView(state.onDashboard ? 'inventory' : pageReport || reportRunning ? 'reports' : 'agreements');
}

init().catch((err) => showError(friendlyError(err.message)));
