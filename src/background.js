const SCANNER_FILE = 'src/content/scanner.js';
const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
const OPTIONS_KEY = 'optionsV2';
const MAX_PAGES = 200;
const CLICK_CAPTURE_MS = 12000;
const PAGE_CHANGE_TIMEOUT_MS = 15000;

const DEFAULT_OPTIONS = {
  folder: 'VendorCentral Agreements',
  datedSubfolder: true,
  outputMode: 'zip',
  delayMs: 800,
  customSelector: '',
  customOnly: false,
  allPages: true,
};

let pendingClick = null;
let cancelRequested = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const today = () => new Date().toISOString().slice(0, 10);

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
  return `${base}/${today()}`;
}

function zipNameFor(options) {
  const base = sanitize(String(options.folder || '').replace(/[\\/]+/g, ' '), DEFAULT_OPTIONS.folder);
  return options.datedSubfolder ? `${base} ${today()}` : base;
}

async function getOptions() {
  const stored = await chrome.storage.local.get(OPTIONS_KEY);
  return { ...DEFAULT_OPTIONS, ...(stored[OPTIONS_KEY] || {}) };
}

async function setRun(patch) {
  const { run } = await chrome.storage.session.get('run');
  const next = { ...(run || {}), ...patch, updatedAt: Date.now() };
  await chrome.storage.session.set({ run: next });
  return next;
}

async function logRun(message, level = 'info') {
  const { run } = await chrome.storage.session.get('run');
  const log = [...((run && run.log) || []), { message, level, at: Date.now() }].slice(-300);
  await setRun({ log });
}

async function injectScanner(tabId) {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [SCANNER_FILE] });
}

async function runInFrames(tabId, func, args = [], frameIds, world) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  const results = await chrome.scripting.executeScript({ target, func, args, ...(world ? { world } : {}) });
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

function uniqueNames(items, counts = new Map()) {
  return items.map((item) => {
    const base = sanitize(item.name);
    const key = base.toLowerCase();
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    return { ...item, fileBase: n > 1 ? `${base} (${n})` : base };
  });
}

// Runs both injected into the page (so the user's session cookies apply) and
// directly in the service worker as a fallback, so it must stay self-contained.
async function fetchAsBase64(url) {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return { ok: true, base64: btoa(binary), size: bytes.length, contentType: res.headers.get('content-type') || '' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Runs in the page's main world. While armed, anchor-based downloads (the usual
// "create <a download>, click it" pattern) are recorded instead of handed to
// Chrome, which would otherwise block repeated page-initiated downloads.
function armDownloadCatcher(armed) {
  const w = globalThis;
  if (!w.__vcaeCatcher) {
    w.__vcaeCatcher = { armed: false, caught: null };
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => setTimeout(() => revoke(url), 120000);
    const isFileLink = (a) => a && a.href && (a.hasAttribute('download') || /^blob:/i.test(a.href));
    const nativeClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click() {
      if (w.__vcaeCatcher.armed && isFileLink(this)) {
        w.__vcaeCatcher.caught = this.href;
        return;
      }
      return nativeClick.call(this);
    };
    document.addEventListener(
      'click',
      (event) => {
        if (!w.__vcaeCatcher.armed) return;
        const a = event.composedPath().find((n) => n instanceof HTMLAnchorElement);
        if (isFileLink(a)) {
          event.preventDefault();
          w.__vcaeCatcher.caught = a.href;
        }
      },
      true,
    );
  }
  w.__vcaeCatcher.armed = armed;
  w.__vcaeCatcher.caught = null;
  return true;
}

function readCaughtDownload() {
  return (globalThis.__vcaeCatcher && globalThis.__vcaeCatcher.caught) || '';
}

function isPdf(base64) {
  try {
    return atob(base64.slice(0, 1368)).includes('%PDF');
  } catch {
    return false;
  }
}

async function fetchPdf(tabId, frameId, url) {
  let result;
  try {
    const [res] = await runInFrames(tabId, fetchAsBase64, [url], [frameId ?? 0]);
    result = res ? res.result : { ok: false, error: 'No response from page' };
  } catch (err) {
    result = { ok: false, error: err.message };
  }
  if (!result.ok && /^https?:/.test(url)) {
    const direct = await fetchAsBase64(url);
    result = direct.ok ? direct : { ok: false, error: `${result.error}; retry: ${direct.error}` };
  }
  if (!result.ok) return result;
  if (!isPdf(result.base64)) {
    const type = result.contentType.split(';')[0] || 'unknown type';
    return { ok: false, error: `Response was not a PDF (${type}). Are you still signed in?` };
  }
  return result;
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

function waitForClickResult(tabId, filename, mode) {
  return new Promise((resolve) => {
    const finish = (result) => {
      clearTimeout(timer);
      chrome.tabs.onCreated.removeListener(onTabCreated);
      chrome.downloads.onDeterminingFilename.removeListener(renameClickDownload);
      chrome.downloads.onCreated.removeListener(captureClickDownload);
      pendingClick = null;
      resolve(result);
    };

    const onTabCreated = (tab) => {
      if (tab.openerTabId !== tabId) return;
      const onUpdated = (updatedId, info, updated) => {
        if (updatedId !== tab.id || (!info.url && info.status !== 'complete')) return;
        const url = info.url || updated.url;
        if (!url || !/^https?:/.test(url)) return;
        chrome.tabs.onUpdated.removeListener(onUpdated);
        finish({ ok: true, via: 'tab', url, tabToClose: tab.id });
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
    };

    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          error:
            'No download started after clicking. If Chrome asked to "download multiple files", click Allow and run again.',
        }),
      CLICK_CAPTURE_MS,
    );
    chrome.tabs.onCreated.addListener(onTabCreated);
    pendingClick = { filename, finish };
    if (mode === 'zip') chrome.downloads.onCreated.addListener(captureClickDownload);
    else chrome.downloads.onDeterminingFilename.addListener(renameClickDownload);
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
  const { filename, finish } = pendingClick;
  suggest({ filename: `${filename}${ext}`, conflictAction: 'uniquify' });
  finish({ ok: true, via: 'download', downloadId: item.id });
}

function captureClickDownload(item) {
  if (!pendingClick || item.byExtensionId === chrome.runtime.id) return;
  const url = item.finalUrl || item.url;
  chrome.downloads
    .cancel(item.id)
    .then(() => chrome.downloads.erase({ id: item.id }))
    .catch(() => {});
  pendingClick.finish({ ok: true, via: 'captured', url });
}

async function clickAndWait(tabId, item, filename, mode) {
  const frames = [item.frameId];
  const zip = mode === 'zip';
  if (zip) await runInFrames(tabId, armDownloadCatcher, [true], frames, 'MAIN').catch(() => {});
  const waiter = waitForClickResult(tabId, filename, mode);
  const [clicked] = await runInFrames(tabId, (id) => globalThis.__vcAgreementExtractor.clickItem(id), [item.id], frames);
  if (!clicked || !clicked.result.ok) {
    if (pendingClick) pendingClick.finish({ ok: false });
    await waiter;
    if (zip) await runInFrames(tabId, armDownloadCatcher, [false], frames, 'MAIN').catch(() => {});
    return { ok: false, error: (clicked && clicked.result.error) || 'Could not click element' };
  }

  let settled = false;
  waiter.then(() => (settled = true));
  while (zip && !settled) {
    await sleep(250);
    const [caught] = await runInFrames(tabId, readCaughtDownload, [], frames, 'MAIN').catch(() => []);
    if (caught && caught.result && pendingClick) pendingClick.finish({ ok: true, via: 'captured', url: caught.result });
  }
  const result = await waiter;
  if (zip) await runInFrames(tabId, armDownloadCatcher, [false], frames, 'MAIN').catch(() => {});
  return result;
}

async function saveItemAsFile(tabId, item, folder) {
  const filename = `${folder}/${item.fileBase}`;
  if (item.kind === 'link' && item.url) return downloadUrl(item.url, `${filename}.pdf`);
  const result = await clickAndWait(tabId, item, filename, 'files');
  if (!result.ok) return result;
  if (result.via === 'download') return trackDownload(result.downloadId);
  const outcome = await downloadUrl(result.url, `${filename}.pdf`);
  if (outcome.ok) await chrome.tabs.remove(result.tabToClose).catch(() => {});
  return outcome;
}

async function collectItemForZip(tabId, item) {
  let url = item.kind === 'link' ? item.url : null;
  let tabToClose = null;
  if (!url) {
    const result = await clickAndWait(tabId, item, item.fileBase, 'zip');
    if (!result.ok) return result;
    url = result.url;
    tabToClose = result.tabToClose;
  }
  const pdf = await fetchPdf(tabId, item.frameId, url);
  if (tabToClose) await chrome.tabs.remove(tabToClose).catch(() => {});
  if (!pdf.ok) return pdf;
  if (!item.url) item.url = url;
  return { ok: true, base64: pdf.base64, size: pdf.size };
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['BLOBS'],
    justification: 'Bundle the downloaded agreement PDFs into a single ZIP file.',
  });
}

async function zipCall(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res || !res.ok) throw new Error((res && res.error) || 'ZIP builder did not respond');
  return res;
}

async function closeOffscreen() {
  await chrome.offscreen.closeDocument().catch(() => {});
}

async function saveZip(zipName) {
  const built = await zipCall({ type: 'zip-build' });
  const outcome = await downloadUrl(built.url, `${zipName}.zip`);
  await zipCall({ type: 'zip-release' }).catch(() => {});
  await closeOffscreen();
  if (!outcome.ok) throw new Error(`Saving the ZIP failed: ${outcome.error}`);
  return built;
}

// The table usually empties or shows a spinner between pages, so only accept a
// state that has rows and has stayed identical for a few consecutive polls.
async function waitForPageChange(tabId, before) {
  const deadline = Date.now() + PAGE_CHANGE_TIMEOUT_MS;
  let last = null;
  let stableReads = 0;
  while (Date.now() < deadline) {
    await sleep(400);
    try {
      await injectScanner(tabId);
      const now = await pageState(tabId);
      if (now.signature === before.signature || (before.rows > 0 && now.rows === 0)) {
        last = null;
        stableReads = 0;
        continue;
      }
      stableReads = last === now.signature ? stableReads + 1 : 0;
      last = now.signature;
      if (stableReads >= 2) return now;
    } catch {
      last = null;
      stableReads = 0;
    }
  }
  return null;
}

async function pageState(tabId) {
  const states = await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.pageState());
  return {
    signature: states.map((r) => r.result.signature).join('||'),
    rows: states.reduce((n, r) => n + r.result.rows, 0),
  };
}

async function startRun(tabId, selectedItems, options) {
  cancelRequested = false;
  const zipMode = options.outputMode !== 'files';
  const folder = zipMode ? zipNameFor(options) : folderFor(options);
  await chrome.storage.session.set({
    run: {
      status: 'running',
      mode: zipMode ? 'zip' : 'files',
      tabId,
      folder,
      total: 0,
      done: 0,
      failed: 0,
      page: 1,
      log: [],
      startedAt: Date.now(),
    },
  });

  const handledUrls = new Set();
  const nameCounts = new Map();
  const seenPages = new Set();
  let total = 0;
  let done = 0;
  let failed = 0;
  let zipBytes = 0;
  let items = selectedItems;
  let outcome = { status: 'finished' };

  try {
    if (zipMode) {
      await ensureOffscreen();
      await zipCall({ type: 'zip-reset' });
    }
    await injectScanner(tabId);
    seenPages.add((await pageState(tabId)).signature);

    for (let page = 1; page <= MAX_PAGES; page++) {
      const fresh = uniqueNames(
        items.filter((i) => !i.url || !handledUrls.has(i.url)),
        nameCounts,
      );
      total += fresh.length;
      await setRun({ total, page });
      if (options.allPages) await logRun(`Page ${page}: ${fresh.length} agreement(s) found`);

      for (const item of fresh) {
        if (cancelRequested) throw new Error('Cancelled');
        let result;
        try {
          if (zipMode) {
            result = await collectItemForZip(tabId, item);
            if (result.ok) {
              await zipCall({ type: 'zip-add', name: `${folder}/${item.fileBase}.pdf`, base64: result.base64 });
              zipBytes += result.size;
            }
          } else {
            result = await saveItemAsFile(tabId, item, folder);
          }
        } catch (err) {
          result = { ok: false, error: err.message };
        }
        if (item.url) handledUrls.add(item.url);
        if (result.ok) {
          done++;
          await logRun(`${zipMode ? 'Added' : 'Saved'} ${item.fileBase}`);
        } else {
          failed++;
          await logRun(`Failed ${item.fileBase}: ${result.error}`, 'error');
        }
        await setRun({ done, failed, zipBytes });
        await sleep(Math.max(0, Number(options.delayMs) || 0));
      }

      if (!options.allPages) break;
      if (cancelRequested) throw new Error('Cancelled');
      const before = await pageState(tabId);
      const moved = (await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.goNextPage())).some(
        (r) => r.result.ok,
      );
      if (!moved) {
        await logRun(`Reached the last page (${page}).`);
        break;
      }
      const after = await waitForPageChange(tabId, before);
      if (!after) {
        await logRun('Next page did not load in time; stopping here.', 'error');
        break;
      }
      if (seenPages.has(after.signature)) {
        await logRun(`Reached the last page (${page}).`);
        break;
      }
      seenPages.add(after.signature);
      items = await scanTab(tabId, options);
    }
  } catch (err) {
    outcome = { status: err.message === 'Cancelled' ? 'cancelled' : 'error', error: err.message };
  }

  if (zipMode) {
    try {
      if (done > 0) {
        await setRun({ status: 'zipping' });
        await logRun(`Creating ${folder}.zip with ${done} PDF(s)…`);
        await saveZip(folder);
        await setRun({ zipFile: `${folder}.zip` });
        await logRun(`Saved ${folder}.zip to your Downloads folder.`);
      } else {
        await closeOffscreen();
        if (outcome.status === 'finished') {
          outcome = { status: 'error', error: 'No PDFs could be downloaded, so no ZIP was created.' };
        }
      }
    } catch (err) {
      outcome = { status: 'error', error: err.message };
    }
  }
  await setRun({ ...outcome, finishedAt: Date.now() });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || msg.type.startsWith('zip-')) return false;
  (async () => {
    switch (msg.type) {
      case 'scan': {
        const options = { ...(await getOptions()), ...(msg.options || {}) };
        const items = await scanTab(msg.tabId, options);
        return { ok: true, items };
      }
      case 'download': {
        const { run } = await chrome.storage.session.get('run');
        if (run && (run.status === 'running' || run.status === 'zipping')) {
          return { ok: false, error: 'A download run is already in progress.' };
        }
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

globalThis.__vcae = { sanitize, folderFor, zipNameFor, uniqueNames, DEFAULT_OPTIONS };
