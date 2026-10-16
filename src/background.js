const SCANNER_FILE = 'src/content/scanner.js';
const MAX_PAGES = 50;
const CLICK_CAPTURE_MS = 12000;
const PAGE_CHANGE_TIMEOUT_MS = 15000;

const DEFAULT_OPTIONS = {
  folder: 'VendorCentral Agreements',
  datedSubfolder: true,
  delayMs: 800,
  customSelector: '',
  customOnly: false,
  allPages: false,
};

let pendingClick = null;
let cancelRequested = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sanitize(part, fallback = 'agreement') {
  const cleaned = String(part || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s_]+|[.\s_]+$/g, '')
    .slice(0, 120);
  return cleaned || fallback;
}

function folderFor(options) {
  const base = String(options.folder || DEFAULT_OPTIONS.folder)
    .split(/[\\/]+/)
    .map((p) => sanitize(p, ''))
    .filter(Boolean)
    .join('/') || DEFAULT_OPTIONS.folder;
  if (!options.datedSubfolder) return base;
  return `${base}/${new Date().toISOString().slice(0, 10)}`;
}

async function getOptions() {
  const { options } = await chrome.storage.local.get('options');
  return { ...DEFAULT_OPTIONS, ...(options || {}) };
}

async function setRun(patch) {
  const { run } = await chrome.storage.session.get('run');
  const next = { ...(run || {}), ...patch, updatedAt: Date.now() };
  await chrome.storage.session.set({ run: next });
  return next;
}

async function logRun(message, level = 'info') {
  const { run } = await chrome.storage.session.get('run');
  const log = [...((run && run.log) || []), { message, level, at: Date.now() }].slice(-200);
  await setRun({ log });
}

async function injectScanner(tabId) {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [SCANNER_FILE] });
}

async function runInFrames(tabId, func, args = [], frameIds) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  const results = await chrome.scripting.executeScript({ target, func, args });
  return results.filter((r) => r && r.result !== undefined && r.result !== null);
}

async function scanTab(tabId, options) {
  await injectScanner(tabId);
  const results = await runInFrames(tabId, (opts) => globalThis.__vcAgreementExtractor.scan(opts), [
    { customSelector: options.customSelector, customOnly: options.customOnly },
  ]);
  const error = results.map((r) => r.result.error).find(Boolean);
  if (error) throw new Error(error);
  const seen = new Set();
  const items = [];
  for (const { frameId, result } of results) {
    for (const item of result.items || []) {
      if (item.url && seen.has(item.url)) continue;
      if (item.url) seen.add(item.url);
      items.push({ ...item, frameId });
    }
  }
  return items;
}

function uniqueNames(items) {
  const counts = new Map();
  return items.map((item) => {
    const base = sanitize(item.name);
    const n = (counts.get(base) || 0) + 1;
    counts.set(base, n);
    return { ...item, fileBase: n > 1 ? `${base} (${n})` : base };
  });
}

function trackDownload(downloadId) {
  return new Promise((resolve) => {
    const listener = (delta) => {
      if (delta.id !== downloadId || !delta.state) return;
      if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
        chrome.downloads.onChanged.removeListener(listener);
        resolve(delta.state.current === 'complete' ? { ok: true } : { ok: false, error: 'Download interrupted' });
      }
    };
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.search({ id: downloadId }).then(([item]) => {
      if (item && (item.state === 'complete' || item.state === 'interrupted')) {
        chrome.downloads.onChanged.removeListener(listener);
        resolve(item.state === 'complete' ? { ok: true } : { ok: false, error: item.error || 'Download interrupted' });
      }
    });
  });
}

async function downloadUrl(url, filename) {
  const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
  return trackDownload(id);
}

function waitForClickResult(tabId, filename) {
  return new Promise((resolve) => {
    const finish = (result) => {
      clearTimeout(timer);
      chrome.tabs.onCreated.removeListener(onTabCreated);
      chrome.downloads.onDeterminingFilename.removeListener(renameClickDownload);
      pendingClick = null;
      resolve(result);
    };

    const onTabCreated = (tab) => {
      if (tab.openerTabId !== tabId) return;
      const onUpdated = async (updatedId, info, updated) => {
        if (updatedId !== tab.id || !info.url && info.status !== 'complete') return;
        const url = info.url || updated.url;
        if (!url || !/^https?:/.test(url)) return;
        chrome.tabs.onUpdated.removeListener(onUpdated);
        finish({ ok: true, via: 'tab', url, tabToClose: tab.id });
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
    };

    const timer = setTimeout(() => finish({ ok: false, error: 'No download started after clicking' }), CLICK_CAPTURE_MS);
    chrome.tabs.onCreated.addListener(onTabCreated);
    pendingClick = { filename, onCaptured: (downloadId) => finish({ ok: true, via: 'download', downloadId }) };
    chrome.downloads.onDeterminingFilename.addListener(renameClickDownload);
  });
}

// Registered only while a click is pending: suggest() with no arguments would
// discard the filename passed to chrome.downloads.download for link items.
function renameClickDownload(item, suggest) {
  if (!pendingClick || item.byExtensionId === chrome.runtime.id) {
    suggest();
    return;
  }
  const ext = (item.filename.match(/\.[a-z0-9]{1,5}$/i) || ['.pdf'])[0];
  const { filename, onCaptured } = pendingClick;
  suggest({ filename: `${filename}${ext}`, conflictAction: 'uniquify' });
  onCaptured(item.id);
}

async function processItem(tabId, item, folder) {
  const filename = `${folder}/${item.fileBase}`;
  if (item.kind === 'link' && item.url) {
    return downloadUrl(item.url, `${filename}.pdf`);
  }
  const waiter = waitForClickResult(tabId, filename);
  const [clicked] = await runInFrames(tabId, (id) => globalThis.__vcAgreementExtractor.clickItem(id), [item.id], [item.frameId]);
  if (!clicked || !clicked.result.ok) {
    if (pendingClick) pendingClick.onCaptured(null);
    await waiter;
    return { ok: false, error: (clicked && clicked.result.error) || 'Could not click element' };
  }
  const result = await waiter;
  if (!result.ok) return result;
  if (result.via === 'download') return result.downloadId ? trackDownload(result.downloadId) : result;
  const outcome = await downloadUrl(result.url, `${filename}.pdf`);
  if (outcome.ok) await chrome.tabs.remove(result.tabToClose).catch(() => {});
  return outcome;
}

async function waitForPageChange(tabId, before) {
  const deadline = Date.now() + PAGE_CHANGE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(500);
    try {
      await injectScanner(tabId);
      const sigs = await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.signature());
      const now = sigs.map((r) => r.result).join('||');
      if (now && now !== before) {
        await sleep(400);
        return true;
      }
    } catch {
      // Page may be mid-render; keep polling.
    }
  }
  return false;
}

async function startRun(tabId, selectedItems, options) {
  cancelRequested = false;
  const folder = folderFor(options);
  await chrome.storage.session.set({
    run: { status: 'running', tabId, folder, total: 0, done: 0, failed: 0, page: 1, log: [], startedAt: Date.now() },
  });

  const downloadedUrls = new Set();
  let total = 0;
  let done = 0;
  let failed = 0;
  let items = selectedItems;

  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const fresh = uniqueNames(items.filter((i) => !i.url || !downloadedUrls.has(i.url)));
      total += fresh.length;
      await setRun({ total, page });
      if (options.allPages) await logRun(`Page ${page}: ${fresh.length} agreement(s) found`);

      for (const item of fresh) {
        if (cancelRequested) throw new Error('Cancelled');
        let result;
        try {
          result = await processItem(tabId, item, folder);
        } catch (err) {
          result = { ok: false, error: err.message };
        }
        if (item.url) downloadedUrls.add(item.url);
        if (result.ok) {
          done++;
          await logRun(`Saved ${item.fileBase}`);
        } else {
          failed++;
          await logRun(`Failed ${item.fileBase}: ${result.error}`, 'error');
        }
        await setRun({ done, failed });
        await sleep(Math.max(0, Number(options.delayMs) || 0));
      }

      if (!options.allPages) break;
      const before = (await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.signature()))
        .map((r) => r.result)
        .join('||');
      const moved = (await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.goNextPage())).some(
        (r) => r.result.ok,
      );
      if (!moved) {
        await logRun('No further pages.');
        break;
      }
      if (!(await waitForPageChange(tabId, before))) {
        await logRun('Next page did not load in time; stopping.', 'error');
        break;
      }
      items = await scanTab(tabId, options);
    }
    await setRun({ status: 'finished', finishedAt: Date.now() });
  } catch (err) {
    await setRun({ status: err.message === 'Cancelled' ? 'cancelled' : 'error', error: err.message, finishedAt: Date.now() });
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case 'scan': {
        const options = { ...(await getOptions()), ...(msg.options || {}) };
        const items = await scanTab(msg.tabId, options);
        return { ok: true, items };
      }
      case 'download': {
        const { run } = await chrome.storage.session.get('run');
        if (run && run.status === 'running') return { ok: false, error: 'A download run is already in progress.' };
        const options = { ...(await getOptions()), ...(msg.options || {}) };
        startRun(msg.tabId, msg.items, options);
        return { ok: true };
      }
      case 'cancel':
        cancelRequested = true;
        return { ok: true };
      case 'clear':
        await chrome.storage.session.remove('run');
        return { ok: true };
      default:
        return { ok: false, error: `Unknown message: ${msg.type}` };
    }
  })()
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true;
});

globalThis.__vcae = { sanitize, folderFor, uniqueNames, DEFAULT_OPTIONS };
