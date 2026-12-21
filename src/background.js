const SCANNER_FILE = 'src/content/scanner.js';
const PRINT_HOOK_FILE = 'src/content/print-hook.js';
const API_HOOK_FILE = 'src/content/api-hook.js';
const INVENTORY_LIB_FILE = 'src/lib/inventory-report.js';
const REPORTS_LIB_FILE = 'src/lib/payment-reports.js';
const XLSX_LIB_FILE = 'src/lib/xlsx.js';
const OFFSCREEN_URL = 'src/offscreen/offscreen.html';

importScripts(`/${INVENTORY_LIB_FILE}`, `/${REPORTS_LIB_FILE}`, `/${XLSX_LIB_FILE}`);
const OPTIONS_KEY = 'optionsV2';
const MAX_PAGES = 200;
const CLICK_CAPTURE_MS = 12000;
const PAGE_CHANGE_TIMEOUT_MS = 30000;
const NEXT_CLICK_WAIT_MS = 8000;

const DEFAULT_OPTIONS = {
  folder: 'VendorCentral Agreements',
  datedSubfolder: true,
  outputMode: 'zip',
  delayMs: 800,
  customSelector: '',
  customOnly: false,
  allPages: true,
  startPage: 0,
};

let pendingClick = null;
let cancelRequested = false;
let runActive = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Chrome stops an idle service worker after ~30 s and timers don't count as
// activity, but extension API calls do, so a run's long waits need a heartbeat.
async function keepAliveWhile(task) {
  runActive = true;
  const heartbeat = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000);
  try {
    return await task();
  } finally {
    clearInterval(heartbeat);
    runActive = false;
  }
}

// A worker that just started can't be running the run that session storage
// says is in progress: the previous worker was stopped mid-run.
const orphanCheck = (async () => {
  const { run } = await chrome.storage.session.get('run');
  if (!runActive && run && (run.status === 'running' || run.status === 'zipping')) {
    const error =
      "The extension's background stopped in the middle of the run (Chrome closed it or the extension was reloaded). Click Export or Download to start again.";
    const log = [...(run.log || []), { message: `Stopped: ${error}`, level: 'error', at: Date.now() }].slice(-300);
    await chrome.storage.session.set({
      run: { ...run, status: 'error', error, current: '', log, finishedAt: Date.now(), updatedAt: Date.now() },
    });
  }
})().catch(() => {});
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
  const results = await withTimeout(
    chrome.scripting.executeScript({ target, func, args, ...(world ? { world } : {}) }),
    25000,
    'The page stopped responding (a print dialog may be open in it).',
  );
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
  // Once a frame shows the Agreements table, other frames (notification banners,
  // widgets) only contribute false matches.
  const tableFound = results.some((r) => r.result.mode === 'print');
  for (const { frameId, result } of results) {
    if (tableFound && result.mode !== 'print') continue;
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

async function armPrintHook(tabId, armed) {
  if (armed) {
    await chrome.scripting
      .executeScript({ target: { tabId, allFrames: true }, files: [PRINT_HOOK_FILE], world: 'MAIN' })
      .catch(() => {});
  }
  await runInFrames(tabId, (a) => globalThis.__vcaePrintHook && globalThis.__vcaePrintHook.arm(a), [armed], undefined, 'MAIN');
}

async function readCaughtPrint(tabId) {
  const results = await runInFrames(
    tabId,
    () => (globalThis.__vcaePrintHook ? globalThis.__vcaePrintHook.caught() : ''),
    [],
    undefined,
    'MAIN',
  ).catch(() => []);
  return (results.find((r) => r.result) || {}).result || null;
}

const debuggerTabs = new Set();
let debuggerStoppedByUser = false;

chrome.debugger.onDetach.addListener((source, reason) => {
  debuggerTabs.delete(source.tabId);
  if (reason === 'canceled_by_user') {
    debuggerStoppedByUser = true;
    cancelRequested = true;
  }
});

async function attachDebugger(tabId) {
  if (debuggerTabs.has(tabId)) return;
  await withTimeout(chrome.debugger.attach({ tabId }, '1.3'), 10000, 'Could not connect to the tab to print it.');
  debuggerTabs.add(tabId);
}

async function detachDebugger(tabId) {
  if (!debuggerTabs.has(tabId)) return;
  debuggerTabs.delete(tabId);
  await chrome.debugger.detach({ tabId }).catch(() => {});
}

const cdp = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)));
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function printTabToPdf(tabId) {
  await attachDebugger(tabId);
  const { data } = await withTimeout(
    cdp(tabId, 'Page.printToPDF', { printBackground: true, preferCSSPageSize: true }),
    60000,
    'Chrome took too long to create the PDF.',
  );
  return data;
}

const DOCUMENT_STATE = `(() => {
  const body = document.body;
  return {
    ready: document.readyState,
    text: body ? body.innerText.trim().length : 0,
    html: document.documentElement ? document.documentElement.outerHTML.length : 0,
  };
})()`;

// The print tab Vendor Central opens starts as about:blank and is filled in by
// script, sometimes after a delay, and does not always call print() itself.
// Wait until it has content that has stopped changing, then print it directly.
async function printPrintTab(tabId) {
  await attachDebugger(tabId);
  const noDialog = 'window.print = function print() {};';
  await withTimeout(cdp(tabId, 'Page.addScriptToEvaluateOnNewDocument', { source: noDialog }), 3000, 'busy').catch(
    () => {},
  );
  await withTimeout(cdp(tabId, 'Runtime.evaluate', { expression: noDialog }), 2000, 'busy').catch(() => {});
  await waitForTabComplete(tabId);
  const deadline = Date.now() + 30000;
  let last = null;
  let stable = 0;
  let unresponsive = 0;
  while (Date.now() < deadline) {
    await sleep(400);
    let state;
    try {
      ({ result: { value: state } } = await withTimeout(
        cdp(tabId, 'Runtime.evaluate', { expression: DOCUMENT_STATE, returnByValue: true }),
        3000,
        'busy',
      ));
      unresponsive = 0;
    } catch {
      if (++unresponsive >= 3) {
        throw new Error("Chrome's print dialog opened in the print tab and blocked the capture.");
      }
      continue;
    }
    if (!state || state.text === 0) {
      last = null;
      stable = 0;
      continue;
    }
    const signature = `${state.ready}:${state.text}:${state.html}`;
    stable = signature === last && state.ready === 'complete' ? stable + 1 : 0;
    last = signature;
    if (stable >= 2) break;
  }
  if (!last) throw new Error('The print tab stayed empty.');
  await withTimeout(cdp(tabId, 'Runtime.evaluate', { expression: WAIT_FOR_ASSETS, awaitPromise: true }), 8000, 'busy').catch(
    () => {},
  );
  return printTabToPdf(tabId);
}

const WAIT_FOR_ASSETS = `new Promise((done) => {
  const images = [...document.images].filter((img) => !img.complete)
    .map((img) => new Promise((r) => { img.onload = img.onerror = r; }));
  const fonts = document.fonts ? document.fonts.ready : Promise.resolve();
  Promise.race([Promise.all([fonts, ...images]), new Promise((r) => setTimeout(r, 5000))])
    .then(() => setTimeout(done, 300));
})`;

async function printHtmlToPdf(html) {
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  try {
    await attachDebugger(tab.id);
    await cdp(tab.id, 'Page.enable');
    const { frameTree } = await cdp(tab.id, 'Page.getFrameTree');
    await cdp(tab.id, 'Page.setDocumentContent', { frameId: frameTree.frame.id, html });
    await withTimeout(cdp(tab.id, 'Runtime.evaluate', { expression: WAIT_FOR_ASSETS, awaitPromise: true }), 8000, 'busy').catch(
      () => {},
    );
    const { data } = await cdp(tab.id, 'Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
    return data;
  } finally {
    await detachDebugger(tab.id);
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, timeoutMs);
    function done() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }
    function onUpdated(id, info) {
      if (id === tabId && info.status === 'complete') done();
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((t) => t.status === 'complete' && done(), done);
  });
}

async function modalState(tabId, frameId) {
  const [res] = await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.modalState(), [], [frameId]);
  return res ? res.result : { open: false, inModal: false, hasPrint: false, signature: '' };
}

async function waitForAgreementWindow(tabId, frameId) {
  const deadline = Date.now() + 20000;
  let last = null;
  let stable = 0;
  while (Date.now() < deadline) {
    await sleep(350);
    const state = await modalState(tabId, frameId).catch(() => null);
    if (!state || !state.hasPrint) {
      last = null;
      stable = 0;
      continue;
    }
    stable = state.signature === last ? stable + 1 : 0;
    last = state.signature;
    if (stable >= 2) return true;
  }
  return false;
}

async function closeAgreementWindow(tabId, frameId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.closeModal(), [], [frameId]).catch(() => {});
    for (let i = 0; i < 8; i++) {
      await sleep(250);
      const state = await modalState(tabId, frameId).catch(() => null);
      if (state && !state.inModal) return true;
    }
    if (debuggerTabs.has(tabId)) {
      for (const type of ['keyDown', 'keyUp']) {
        await cdp(tabId, 'Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {});
      }
    }
  }
  return false;
}

// A trusted mouse click (via the debugger) counts as a user gesture, so a Print
// button that opens a print window is not stopped by Chrome's popup blocker.
async function clickPrintButton(tabId, frameId) {
  const [target] = await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.printTarget(), [], [frameId]);
  if (target && target.result.ok && target.result.reachable) {
    await attachDebugger(tabId);
    const { x, y } = target.result;
    // A click that ends in a real print dialog never acknowledges, so don't wait on it forever.
    const mouse = (params) => withTimeout(cdp(tabId, 'Input.dispatchMouseEvent', { x, y, ...params }), 4000, 'busy');
    await mouse({ type: 'mouseMoved' }).catch(() => {});
    await mouse({ type: 'mousePressed', button: 'left', clickCount: 1 }).catch(() => {});
    await mouse({ type: 'mouseReleased', button: 'left', clickCount: 1 }).catch(() => {});
    return;
  }
  const [printed] = await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.clickPrint(), [], [frameId]);
  if (!printed || !printed.result.ok) throw new Error((printed && printed.result.error) || 'Could not click Print');
}

function watchForPopup(tabId) {
  const watcher = { tabId: null, stop: () => chrome.tabs.onCreated.removeListener(onCreated) };
  function onCreated(tab) {
    if (tab.openerTabId === tabId && watcher.tabId === null) watcher.tabId = tab.id;
  }
  chrome.tabs.onCreated.addListener(onCreated);
  return watcher;
}

async function printAgreement(tabId, item) {
  const frames = [item.frameId];
  await armPrintHook(tabId, true);

  const [opened] = await runInFrames(
    tabId,
    (id, agreementId) => globalThis.__vcAgreementExtractor.clickItem(id, agreementId),
    [item.id, item.agreementId || null],
    frames,
  );
  if (!opened || !opened.result.ok) return { ok: false, error: (opened && opened.result.error) || 'Could not click the title' };
  if (!(await waitForAgreementWindow(tabId, item.frameId))) {
    await closeAgreementWindow(tabId, item.frameId);
    return { ok: false, error: 'The agreement window did not open (no Print button appeared).' };
  }

  const popup = watchForPopup(tabId);
  let pdf = null;
  let error = null;
  try {
    await clickPrintButton(tabId, item.frameId);

    let caught = null;
    for (let waited = 0; waited < 10000 && !caught && popup.tabId === null; waited += 250) {
      await sleep(250);
      caught = await readCaughtPrint(tabId);
    }

    if (popup.tabId !== null) {
      pdf = await printPrintTab(popup.tabId);
    } else if (caught && caught.kind === 'top') {
      pdf = await printTabToPdf(tabId);
    } else if (caught && caught.html) {
      pdf = await printHtmlToPdf(caught.html);
    } else {
      throw new Error('Clicking Print did not start printing.');
    }
  } catch (err) {
    error = err.message;
  } finally {
    popup.stop();
    if (popup.tabId !== null) {
      await detachDebugger(popup.tabId);
      await chrome.tabs.remove(popup.tabId).catch(() => {});
      await chrome.tabs.update(tabId, { active: true }).catch(() => {});
    }
    await armPrintHook(tabId, false).catch(() => {});
    await closeAgreementWindow(tabId, item.frameId);
  }

  if (error) return { ok: false, error };
  if (!isPdf(pdf)) return { ok: false, error: 'Chrome did not produce a PDF for this agreement.' };
  return { ok: true, base64: pdf, size: Math.floor((pdf.length * 3) / 4) };
}

async function saveItemAsFile(tabId, item, folder) {
  if (item.kind === 'print') {
    const result = await printAgreement(tabId, item);
    if (!result.ok) return result;
    return downloadUrl(`data:application/pdf;base64,${result.base64}`, `${folder}/${item.fileBase}.pdf`);
  }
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
  if (item.kind === 'print') return printAgreement(tabId, item);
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
    justification: 'Bundle downloaded agreement PDFs and report files into ZIP files, and build Excel (.xlsx) report files.',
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

// When the Agreements table is found, only its agreement IDs decide whether the
// page changed: the rest of Vendor Central (banners, timers, widgets) keeps
// changing on its own and would otherwise never look "settled".
function pageKey(state) {
  return state.agreementKey || state.signature;
}

// The table usually empties or shows a spinner between pages, so only accept a
// state that has rows and has stayed identical for a few consecutive polls.
// Returns { state } on success, or { timedOut, sameAsBefore } on failure.
async function waitForPageChange(tabId, before, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const beforeKey = pageKey(before);
  let last = null;
  let stableReads = 0;
  let sameAsBefore = true;
  while (Date.now() < deadline) {
    await sleep(400);
    try {
      await injectScanner(tabId);
      const now = await pageState(tabId);
      const key = pageKey(now);
      const loading = (before.rows > 0 && now.rows === 0) || (before.agreements > 0 && now.agreements === 0);
      if (key === beforeKey || loading) {
        if (loading) sameAsBefore = false;
        last = null;
        stableReads = 0;
        continue;
      }
      sameAsBefore = false;
      stableReads = last === key ? stableReads + 1 : 0;
      last = key;
      if (stableReads >= 2) return { state: now };
    } catch {
      // The tab may be mid-navigation if Next does a full page load.
      last = null;
      stableReads = 0;
    }
  }
  return { timedOut: true, sameAsBefore };
}

async function pageState(tabId) {
  const states = await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.pageState());
  return {
    signature: states.map((r) => r.result.signature).join('||'),
    rows: states.reduce((n, r) => n + r.result.rows, 0),
    agreements: states.reduce((n, r) => n + (r.result.agreements || 0), 0),
    agreementKey: states
      .map((r) => r.result.agreementKey || '')
      .filter(Boolean)
      .join('||'),
    pageNumber: (states.find((r) => r.result.pageNumber) || { result: {} }).result.pageNumber || null,
  };
}

// Walks the table's pager to page `target` (clicking the closest shown page
// number each time). Returns { ok, page } or { ok: false, error }.
async function goToPage(tabId, target) {
  for (let step = 0; step < MAX_PAGES; step++) {
    if (cancelRequested) throw new Error('Cancelled');
    await injectScanner(tabId);
    const before = await pageState(tabId);
    if (before.pageNumber === target) return { ok: true, page: target };
    if (!before.pageNumber) return { ok: false, error: "Couldn't read the current page number from the table's pager." };

    const targets = await runInFrames(tabId, (n) => globalThis.__vcAgreementExtractor.pageStepTarget(n), [target]);
    const hit = targets.find((t) => t.result && (t.result.ok || t.result.error === 'out-of-range'));
    if (!hit || !hit.result.ok) {
      const last = hit ? hit.result.current : before.pageNumber;
      return { ok: false, error: `Page ${target} doesn't exist; the table ends at page ${last}.` };
    }
    if (hit.result.reachable) {
      await attachDebugger(tabId);
      const { x, y } = hit.result;
      const mouse = (params) => withTimeout(cdp(tabId, 'Input.dispatchMouseEvent', { x, y, ...params }), 4000, 'busy');
      await mouse({ type: 'mouseMoved' }).catch(() => {});
      await mouse({ type: 'mousePressed', button: 'left', clickCount: 1 }).catch(() => {});
      await mouse({ type: 'mouseReleased', button: 'left', clickCount: 1 }).catch(() => {});
    } else {
      await runInFrames(tabId, (n) => globalThis.__vcAgreementExtractor.clickPageStep(n), [target], [hit.frameId]);
    }
    let changed = await waitForPageChange(tabId, before, NEXT_CLICK_WAIT_MS);
    if (!changed.state && changed.sameAsBefore) {
      await runInFrames(tabId, (n) => globalThis.__vcAgreementExtractor.clickPageStep(n), [target], [hit.frameId]);
      changed = await waitForPageChange(tabId, before, PAGE_CHANGE_TIMEOUT_MS);
    }
    if (!changed.state) return { ok: false, error: `The table didn't move past page ${before.pageNumber}.` };
    await setRun({ page: changed.state.pageNumber || 0 });
  }
  return { ok: false, error: `Gave up before reaching page ${target}.` };
}

// Prefer a trusted mouse click on the table's own Next control: some pagers
// ignore synthetic element.click() calls.
async function clickNextPage(tabId, { trusted }) {
  if (trusted) {
    const targets = await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.nextTarget()).catch(() => []);
    const target = targets.find((t) => t.result && t.result.ok);
    if (target && target.result && target.result.ok && target.result.reachable) {
      await attachDebugger(tabId);
      const { x, y } = target.result;
      const mouse = (params) => withTimeout(cdp(tabId, 'Input.dispatchMouseEvent', { x, y, ...params }), 4000, 'busy');
      await mouse({ type: 'mouseMoved' }).catch(() => {});
      await mouse({ type: 'mousePressed', button: 'left', clickCount: 1 }).catch(() => {});
      await mouse({ type: 'mouseReleased', button: 'left', clickCount: 1 }).catch(() => {});
      return { ok: true, description: target.result.description, method: 'mouse' };
    }
  }
  const results = await runInFrames(tabId, () => globalThis.__vcAgreementExtractor.goNextPage());
  const hit = results.find((r) => r.result && r.result.ok);
  return hit ? { ok: true, description: hit.result.description, method: 'script' } : { ok: false };
}

async function goToNextPage(tabId, page) {
  const before = await pageState(tabId);
  const first = await clickNextPage(tabId, { trusted: true });
  if (!first.ok) return { last: true };
  await logRun(`Opening page ${page + 1} (clicked ${first.description || 'Next'})…`);
  let result = await waitForPageChange(tabId, before, NEXT_CLICK_WAIT_MS);
  if (result.state) return result;

  if (result.sameAsBefore) {
    await injectScanner(tabId).catch(() => {});
    const retry = await clickNextPage(tabId, { trusted: first.method !== 'mouse' });
    if (!retry.ok) return { last: true };
    await logRun(`Page ${page + 1} did not appear yet; clicking ${retry.description || 'Next'} again.`);
    result = await waitForPageChange(tabId, before, PAGE_CHANGE_TIMEOUT_MS);
    if (result.state) return result;
  } else {
    result = await waitForPageChange(tabId, before, PAGE_CHANGE_TIMEOUT_MS);
    if (result.state) return result;
  }
  return { ...result, description: first.description, before };
}

function pageFolderName(page) {
  return `Page ${String(page).padStart(2, '0')}`;
}

async function startRun(tabId, selectedItems, options) {
  cancelRequested = false;
  debuggerStoppedByUser = false;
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

  const handled = new Set();
  const keyOf = (item) => item.url || (item.agreementId ? `agreement:${item.agreementId}` : null);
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
    let page = (await pageState(tabId)).pageNumber || 1;
    const startPage = options.allPages ? Math.floor(Number(options.startPage) || 0) : 0;
    if (startPage > 0 && startPage !== page) {
      await logRun(`Going to page ${startPage} (the table is on page ${page})…`);
      const moved = await goToPage(tabId, startPage);
      if (!moved.ok) throw new Error(moved.error);
      page = startPage;
      items = await scanTab(tabId, options);
    }
    seenPages.add(pageKey(await pageState(tabId)));

    const processItem = async (item, pageFolder) => {
      try {
        if (zipMode) {
          const result = await collectItemForZip(tabId, item);
          if (result.ok) {
            await zipCall({ type: 'zip-add', name: `${pageFolder}/${item.fileBase}.pdf`, base64: result.base64 });
            zipBytes += result.size;
          }
          return result;
        }
        return await saveItemAsFile(tabId, item, pageFolder);
      } catch (err) {
        return { ok: false, error: err.message };
      }
    };

    for (let visited = 0; visited < MAX_PAGES; visited++) {
      const pageFolder = options.allPages ? `${folder}/${pageFolderName(page)}` : folder;
      const where = options.allPages ? `${pageFolderName(page)}/` : '';
      const fresh = uniqueNames(
        items.filter((i) => !keyOf(i) || !handled.has(keyOf(i))),
        new Map(),
      );
      total += fresh.length;
      await setRun({ total, page });
      if (options.allPages) await logRun(`Page ${page}: ${fresh.length} agreement(s) found`);

      let retry = [];
      for (const item of fresh) {
        if (cancelRequested) throw new Error('Cancelled');
        const result = await processItem(item, pageFolder);
        if (result.ok) {
          if (keyOf(item)) handled.add(keyOf(item));
          done++;
          await logRun(`${zipMode ? 'Added' : 'Saved'} ${where}${item.fileBase}`);
          await setRun({ done, zipBytes });
        } else {
          retry.push({ item, error: result.error });
        }
        await sleep(Math.max(0, Number(options.delayMs) || 0));
      }

      // One more attempt against a fresh scan of the same page, so rows Vendor
      // Central redrew mid-page are clicked through their new elements.
      if (retry.length) {
        await logRun(`Retrying ${retry.length} agreement(s) on page ${page}…`);
        await closeAgreementWindow(tabId, retry[0].item.frameId).catch(() => {});
        await sleep(1500);
        const current = new Map((await scanTab(tabId, options).catch(() => [])).map((i) => [keyOf(i), i]));
        for (const { item, error } of retry) {
          if (cancelRequested) throw new Error('Cancelled');
          const again = keyOf(item) && current.get(keyOf(item));
          const result = again ? await processItem({ ...again, fileBase: item.fileBase }, pageFolder) : { ok: false, error };
          if (result.ok) {
            if (keyOf(item)) handled.add(keyOf(item));
            done++;
            await logRun(`${zipMode ? 'Added' : 'Saved'} ${where}${item.fileBase} (on retry)`);
          } else {
            failed++;
            await logRun(`Failed ${where}${item.fileBase}: ${result.error}`, 'error');
          }
          await setRun({ done, failed, zipBytes });
          await sleep(Math.max(0, Number(options.delayMs) || 0));
        }
      }

      if (!options.allPages) break;
      if (cancelRequested) throw new Error('Cancelled');
      await injectScanner(tabId);
      const next = await goToNextPage(tabId, page);
      if (next.last) {
        await logRun(`Reached the last page (${page}).`);
        break;
      }
      if (!next.state) {
        const detail = next.sameAsBefore
          ? `the table still shows the same ${next.before.agreements} agreement(s) after clicking ${next.description || 'Next'}`
          : 'the table never finished loading';
        await logRun(`Page ${page + 1} did not load: ${detail}. Stopping here.`, 'error');
        break;
      }
      const key = pageKey(next.state);
      if (seenPages.has(key)) {
        await logRun(`Reached the last page (${page}).`);
        break;
      }
      seenPages.add(key);
      page = next.state.pageNumber || page + 1;
      items = await scanTab(tabId, options);
    }
  } catch (err) {
    const message = debuggerStoppedByUser
      ? 'Stopped because the "debugging this browser" bar was cancelled.'
      : err.message;
    outcome = { status: err.message === 'Cancelled' ? 'cancelled' : 'error', error: message };
    await logRun(
      outcome.status === 'cancelled' ? 'Stopped by you; saving what was collected.' : `Stopped: ${message}`,
      'error',
    );
  }
  await detachDebugger(tabId);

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

const REQUEST_REPORT_PATH = '/api/retail-analytics/v1/request-report-download';
const LIST_WORKFLOWS_PATH = '/api/retail-analytics/v1/list-report-download-workflows';
const WORKFLOW_TIMEOUT_MS = 900000;
const MAX_LIST_ERRORS = 5;
const WEEK_RETRY_DELAYS_MS = [5000, 20000, 60000];
const FINAL_PASS_DELAY_MS = 30000;
const BETWEEN_WEEKS_MS = 5000;
const MAX_THROTTLE_STRIKES = 6;
const MIN_CALL_GAP_MS = 2000;
const MAX_CALL_GAP_MS = 30000;

let callGapMs = MIN_CALL_GAP_MS;
let lastCallAt = 0;

async function waitOrCancel(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (cancelRequested) throw new Error('Cancelled');
    await sleep(Math.min(1000, until - Date.now()));
  }
}
const SESSION_WAIT_MS = 30000;
const SESSION_SETTLE_MS = 8000;
const SESSION_ERRORS = [400, 401, 403];

// Runs in the page's main world, so the session cookies and the headers that
// api-hook.js recorded from the page's own calls apply. Must stay
// self-contained. A null body replays the page's last body for that path.
async function callRetailAnalytics(path, body) {
  const hook = globalThis.__vcaeApiHook;
  const captured = hook ? hook.snapshot() : { headers: {}, bodies: {} };
  const headers = { ...captured.headers };
  let tokenSource = Object.keys(headers).some((name) => /csrf/i.test(name)) ? 'page' : '';
  if (!tokenSource) {
    const meta = document.querySelector('meta[name*="csrf" i]');
    if (meta && meta.content) {
      headers[meta.getAttribute('name')] = meta.content;
      tokenSource = 'meta';
    }
  }
  try {
    const res = await fetch(path, {
      method: 'POST',
      credentials: 'include',
      headers: { ...headers, accept: 'application/json', 'content-type': 'application/json' },
      body: body === null ? captured.bodies[path] || '{}' : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    const detail = res.ok
      ? ''
      : (json && (json.message || json.errorMessage || (json.error && json.error.message) || json.error)) ||
        (json ? JSON.stringify(json) : text);
    return {
      ok: res.ok,
      status: res.status,
      json,
      detail: String(detail || '').slice(0, 300),
      retryAfter: res.headers.get('retry-after') || '',
      tokenSource,
    };
  } catch (err) {
    return { ok: false, status: 0, error: err.message, tokenSource };
  }
}

// Amazon answers HTTP 429 when calls come too fast, so calls are spaced out,
// and a 429 waits and repeats the same call rather than failing it.
async function retailAnalytics(tabId, path, body = null) {
  const call = path.split('/').pop();
  let result;
  for (let strikes = 1; ; strikes++) {
    await waitOrCancel(lastCallAt + callGapMs - Date.now());
    lastCallAt = Date.now();
    const [res] = await runInFrames(tabId, callRetailAnalytics, [path, body], [0], 'MAIN');
    result = res ? res.result : { ok: false, status: 0, error: 'No response from the page' };
    if (result.ok) {
      callGapMs = Math.max(MIN_CALL_GAP_MS, Math.round(callGapMs * 0.9));
      return result.json || {};
    }
    if (result.status !== 429 || strikes >= MAX_THROTTLE_STRIKES) break;
    callGapMs = Math.min(MAX_CALL_GAP_MS, callGapMs * 2);
    const wait = globalThis.VcaeInventory.throttleDelayMs(strikes, result.retryAfter);
    await logRun(`Amazon is limiting how fast requests can be sent (HTTP 429 on ${call}); waiting ${Math.round(wait / 1000)} s…`);
    await waitOrCancel(wait);
  }
  const err = new Error(
    result.error
      ? `${call}: ${result.error}`
      : `${call} returned HTTP ${result.status}${result.detail ? `: ${result.detail}` : ''}` +
          (result.tokenSource ? '' : ' (no security token captured from the page yet)'),
  );
  err.status = result.status;
  throw err;
}

function apiSessionState() {
  const hook = globalThis.__vcaeApiHook;
  if (!hook) return { hook: false, headers: 0, csrf: false };
  const names = Object.keys(hook.snapshot().headers);
  return { hook: true, headers: names.length, csrf: names.some((name) => /csrf/i.test(name)) };
}

async function readApiSession(tabId) {
  const [res] = await runInFrames(tabId, apiSessionState, [], [0], 'MAIN').catch(() => []);
  return res ? res.result : { hook: false, headers: 0, csrf: false };
}

// The dashboard only sends its security headers on its own API calls, and
// api-hook.js only sees calls made after it loaded (an already-open tab missed
// them when the extension was installed or reloaded), so reload the dashboard
// and wait for it to make one.
async function ensureApiSession(tabId, { force = false } = {}) {
  let state = await readApiSession(tabId);
  if (state.headers && !force) return state;
  await logRun('Reloading the dashboard so the extension can pick up its security headers…');
  await chrome.tabs.reload(tabId);
  await sleep(1000);
  await waitForTabComplete(tabId, 30000);
  const reloadedAt = Date.now();
  while (Date.now() < reloadedAt + SESSION_WAIT_MS) {
    if (cancelRequested) throw new Error('Cancelled');
    state = await readApiSession(tabId);
    if (state.headers && (state.csrf || Date.now() > reloadedAt + SESSION_SETTLE_MS)) return state;
    await sleep(1000);
  }
  await logRun("The dashboard didn't make any API calls after reloading; trying anyway.", 'error');
  return state;
}

async function exportWeekWithRetries(tabId, writerTabId, market, week, range) {
  let error = null;
  for (let attempt = 0; attempt <= WEEK_RETRY_DELAYS_MS.length; attempt++) {
    if (cancelRequested) throw new Error('Cancelled');
    try {
      return { ok: true, ...(await exportInventoryWeek(tabId, writerTabId, market, week)) };
    } catch (err) {
      if (err.fatal || err.message === 'Cancelled') throw err;
      if (err.timedOut) return { ok: false, timedOut: true, target: err.target, error: err.message };
      if (err.status === 429) return { ok: false, error: err.message };
      error = err;
      if (attempt === WEEK_RETRY_DELAYS_MS.length) break;
      await logRun(`Week ${range} failed (${err.message}); retrying…`);
      if (SESSION_ERRORS.includes(err.status)) await ensureApiSession(tabId, { force: true });
      await sleep(WEEK_RETRY_DELAYS_MS[attempt]);
    }
  }
  if (error.status === 401 || error.status === 403) {
    error.message =
      `${error.message}. Vendor Central keeps refusing the requests: make sure you're signed in ` +
      'to the right account, then click Export again.';
    error.fatal = true;
    throw error;
  }
  return { ok: false, error: error.message };
}

// Chrome shows a Save As window for every chrome.downloads call while "Ask where
// to save each file" is on, so the export tab writes the CSVs into the folder
// the user picked instead.
async function writeInventoryCsv(writerTabId, market, saveAs, url) {
  const res = await chrome.runtime
    .sendMessage({ type: 'fs-write-csv', writerTabId, market, saveAs, url })
    .catch(() => null);
  if (!res || res.fatal) {
    const err = new Error(
      (res && res.error) || "The export tab was closed, so the CSVs can't be saved. Click Export in the extension to start again.",
    );
    err.fatal = true;
    throw err;
  }
  if (!res.ok) throw new Error(`Saving the CSV failed: ${res.error}`);
}

async function exportInventoryWeek(tabId, writerTabId, marketId, week) {
  const { buildReportRequest, savedFileNameFor, pickWorkflow, workflowState, pollDelayMs } = globalThis.VcaeInventory;
  const request = buildReportRequest(marketId, week);
  const saveAs = savedFileNameFor(marketId, week);
  const requestedAt = Date.now();
  const { referenceId } = await retailAnalytics(tabId, REQUEST_REPORT_PATH, request);
  const target = { fileName: request.fileName, referenceId, requestedAt };
  let listErrors = 0;
  for (let polls = 0; Date.now() < requestedAt + WORKFLOW_TIMEOUT_MS; polls++) {
    await waitOrCancel(pollDelayMs(polls));
    let workflows;
    try {
      ({ workflows } = await retailAnalytics(tabId, LIST_WORKFLOWS_PATH));
      listErrors = 0;
    } catch (err) {
      // Requesting the report again would only add load while Amazon throttles.
      if (err.status === 429) continue;
      if (err.fatal || err.message === 'Cancelled' || ++listErrors >= MAX_LIST_ERRORS) throw err;
      continue;
    }
    const workflow = pickWorkflow(workflows, target);
    const state = workflowState(workflow);
    if (state === 'failed') throw new Error(`Amazon reported the export as ${workflow.status}.`);
    if (state === 'complete') {
      await writeInventoryCsv(writerTabId, marketId, saveAs, workflow.reportDataUrl);
      return { saveAs };
    }
  }
  const err = new Error(`The report wasn't ready after ${WORKFLOW_TIMEOUT_MS / 60000} minutes`);
  err.timedOut = true;
  err.target = target;
  throw err;
}

// Skipped weeks keep building in the Download Manager, so one more listing at
// the end can still save the ones that finished. Returns the weeks saved.
async function saveFinishedSkippedWeeks(tabId, writerTabId, marketId, skipped) {
  const { pickWorkflow, workflowState, savedFileNameFor } = globalThis.VcaeInventory;
  const { workflows } = await retailAnalytics(tabId, LIST_WORKFLOWS_PATH);
  const saved = [];
  for (const { week, target } of skipped) {
    if (cancelRequested) throw new Error('Cancelled');
    const workflow = pickWorkflow(workflows, target);
    if (workflowState(workflow) !== 'complete') continue;
    const saveAs = savedFileNameFor(marketId, week);
    try {
      await writeInventoryCsv(writerTabId, marketId, saveAs, workflow.reportDataUrl);
      saved.push({ week, saveAs });
    } catch (err) {
      if (err.fatal) throw err;
    }
  }
  return saved;
}

async function startInventoryRun(tabId, { writerTabId, folderName, market, weeks }) {
  cancelRequested = false;
  callGapMs = MIN_CALL_GAP_MS;
  const { MARKETS } = globalThis.VcaeInventory;
  const folder = `${folderName}/${market}`;
  await chrome.storage.session.set({
    run: {
      status: 'running',
      mode: 'inventory',
      tabId,
      folder,
      total: weeks.length,
      done: 0,
      failed: 0,
      current: '',
      log: [],
      startedAt: Date.now(),
    },
  });

  let done = 0;
  let failed = 0;
  let failedWeeks = [];
  let skipped = [];
  let outcome = { status: 'finished' };
  const range = (week) => `${week.startDate} to ${week.endDate}`;
  const skip = async (week, result) => {
    failed++;
    skipped.push({ week, target: result.target });
    await logRun(`Skipped week ${range(week)}: ${result.error}; moving on to the next week.`, 'error');
  };
  try {
    await chrome.scripting
      .executeScript({ target: { tabId }, files: [API_HOOK_FILE], world: 'MAIN' })
      .catch(() => {});
    await logRun(
      `Exporting ${weeks.length} week(s) of ${MARKETS[market].label} inventory, ` +
        `${weeks[0].startDate} to ${weeks[weeks.length - 1].endDate}.`,
    );
    await ensureApiSession(tabId);

    for (const week of weeks) {
      if (cancelRequested) throw new Error('Cancelled');
      await setRun({ current: range(week) });
      const result = await exportWeekWithRetries(tabId, writerTabId, market, week, range(week));
      if (result.ok) {
        done++;
        await logRun(`Saved ${folder}/${result.saveAs}`);
      } else if (result.timedOut) {
        await skip(week, result);
      } else {
        failed++;
        failedWeeks.push(week);
        await logRun(`Failed week ${range(week)}: ${result.error}`, 'error');
      }
      await setRun({ done, failed });
      await sleep(BETWEEN_WEEKS_MS);
    }

    if (failedWeeks.length) {
      await logRun(`Trying the ${failedWeeks.length} failed week(s) once more…`);
      await sleep(FINAL_PASS_DELAY_MS);
      await ensureApiSession(tabId, { force: true });
      const stillFailed = [];
      for (const week of failedWeeks) {
        if (cancelRequested) throw new Error('Cancelled');
        await setRun({ current: range(week) });
        const result = await exportWeekWithRetries(tabId, writerTabId, market, week, range(week));
        if (result.ok) {
          done++;
          failed--;
          await logRun(`Saved ${folder}/${result.saveAs} (on the final pass)`);
        } else if (result.timedOut) {
          failed--;
          await skip(week, result);
        } else {
          stillFailed.push(week);
          await logRun(`Failed week ${range(week)} again: ${result.error}`, 'error');
        }
        await setRun({ done, failed });
        await sleep(BETWEEN_WEEKS_MS);
      }
      failedWeeks = stillFailed;
    }

    if (skipped.length) {
      await logRun(`Checking whether the ${skipped.length} skipped week(s) have finished since…`);
      await setRun({ current: '' });
      const saved = await saveFinishedSkippedWeeks(tabId, writerTabId, market, skipped).catch((err) => {
        if (err.fatal || err.message === 'Cancelled') throw err;
        return [];
      });
      for (const { saveAs } of saved) {
        done++;
        failed--;
        await logRun(`Saved ${folder}/${saveAs} (finished after it was skipped)`);
      }
      await setRun({ done, failed });
      skipped = skipped.filter(({ week }) => !saved.some((s) => s.week === week));
    }
  } catch (err) {
    outcome = { status: err.message === 'Cancelled' ? 'cancelled' : 'error', error: err.message };
    await logRun(outcome.status === 'cancelled' ? 'Stopped by you.' : `Stopped: ${err.message}`, 'error');
  }
  const missing = [...new Map([...failedWeeks, ...skipped.map((s) => s.week)].map((w) => [w.startDate, w])).values()].sort(
    (a, b) => a.startDate.localeCompare(b.startDate),
  );
  if (missing.length) await logRun(`Weeks to export again: ${missing.map(range).join(', ')}`, 'error');
  await setRun({ ...outcome, current: '', finishedAt: Date.now() });
}

const REPORT_CALL_GAP_MS = 400;
const REPORT_MAX_STRIKES = 5;
const REPORT_CALL_TIMEOUT_MS = 120000;
const MAX_REPORT_PAGES = 5000;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

let lastReportCallAt = 0;

// Runs in the page's main world so the session cookies apply. Must stay
// self-contained. HTML answers are parsed here because the service worker
// has no DOMParser.
async function vcPageRequest(req) {
  const readText = async (url, init) => {
    const res = await fetch(url, { credentials: 'include', ...init });
    return { res, text: await res.text() };
  };
  const htmlDoc = (text) => new DOMParser().parseFromString(text, 'text/html');
  const pageError = (doc) => {
    const alert = doc.querySelector(
      '.a-alert-error .a-alert-content, .a-alert-warning .a-alert-content, kat-alert[variant="danger"]',
    );
    const text = alert ? alert.textContent || alert.getAttribute('description') || '' : '';
    return text.replace(/\s+/g, ' ').trim().slice(0, 300);
  };
  try {
    if (req.op === 'meta-token') {
      const { res, text } = await readText(req.url);
      if (!res.ok) return { ok: false, status: res.status, detail: 'Could not open the page to read its security token' };
      const meta = htmlDoc(text).querySelector(`meta[name="${req.name}"]`);
      return meta && meta.content
        ? { ok: true, status: res.status, data: meta.content }
        : { ok: false, status: res.status, detail: 'The page has no security token (signed out?)' };
    }
    if (req.op === 'form-fields') {
      const { res, text } = await readText(req.url);
      if (!res.ok) return { ok: false, status: res.status, detail: 'Could not open the page to read its search form' };
      const doc = htmlDoc(text);
      const form = doc.getElementById(req.formId) || doc.querySelector(`form[name="${req.formId}"]`);
      if (!form) return { ok: false, status: res.status, detail: `The page has no ${req.formId} form (signed out?)` };
      const fields = [];
      for (const el of form.querySelectorAll('input[name], select[name], textarea[name]')) {
        if (!el.name || el.disabled || el.type === 'submit' || el.type === 'button') continue;
        if ((el.type === 'checkbox' || el.type === 'radio') && !el.checked) continue;
        fields.push([el.name, el.value]);
      }
      return { ok: true, status: res.status, data: { fields, action: form.getAttribute('action') || req.url } };
    }
    if (req.parse === 'binary') {
      const res = await fetch(req.url, { credentials: 'include', method: req.method || 'GET', headers: req.headers || {} });
      const contentType = res.headers.get('content-type') || '';
      const disposition = res.headers.get('content-disposition') || '';
      const retryAfter = res.headers.get('retry-after') || '';
      // A web page or a JSON error where a file was expected usually means signed out or no such file.
      const notFile = /application\/json/i.test(contentType) || (!req.allowHtml && /text\/html/i.test(contentType));
      if (!res.ok || notFile) {
        const text = await res.text().catch(() => '');
        let detail = '';
        try {
          const json = JSON.parse(text);
          detail = json.message || json.errorMessage || (json.failureModel && JSON.stringify(json.failureModel)) || '';
        } catch {
          detail = pageError(htmlDoc(text)) || text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
        if (res.ok) detail = `Got ${/json/i.test(contentType) ? 'a message' : 'a web page'} instead of a file${detail ? `: ${detail}` : ' (signed out?)'}`;
        return { ok: false, status: res.ok ? 200 : res.status, retryAfter, detail: String(detail).slice(0, 300) };
      }
      const blob = await res.blob();
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return { ok: true, status: res.status, data: { base64, size: blob.size, contentType, disposition } };
    }

    const headers = { accept: req.parse === 'json' ? 'application/json' : 'text/html', ...(req.headers || {}) };
    let body;
    if (req.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(req.json);
    } else if (req.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(req.form).toString();
    }
    const { res, text } = await readText(req.url, { method: req.method || 'GET', headers, body });
    const retryAfter = res.headers.get('retry-after') || '';
    if (req.parse === 'json') {
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      if (!res.ok || !json) {
        const detail =
          (json && (json.message || json.errorMessage || (json.failureModel && JSON.stringify(json.failureModel)))) ||
          text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() ||
          (res.ok ? 'The answer was not JSON (signed out?)' : '');
        return { ok: false, status: res.status, retryAfter, detail: String(detail).slice(0, 300) };
      }
      return { ok: true, status: res.status, data: json };
    }
    const doc = htmlDoc(text);
    if (req.parse === 'coop') {
      const table = doc.querySelector('#kat-invoice-table');
      if (!res.ok || !table) {
        const detail = pageError(doc) || (res.ok ? 'No CoOp invoice table in the answer (signed out?)' : '');
        return { ok: false, status: res.status, retryAfter, detail };
      }
      return { ok: true, status: res.status, data: JSON.parse(table.getAttribute('rowdata') || '[]') };
    }
    if (req.parse === 'remittance') {
      const script = doc.getElementById('remittanceHeaderTable-melodic-data');
      if (!res.ok || !script) {
        const detail = pageError(doc) || (res.ok ? 'No remittance table in the answer (signed out?)' : '');
        return { ok: false, status: res.status, retryAfter, detail };
      }
      return { ok: true, status: res.status, data: JSON.parse(script.textContent || '{}').records || [] };
    }
    return { ok: false, status: 0, fatal: true, detail: `Unknown parse mode ${req.parse}` };
  } catch (err) {
    return { ok: false, status: 0, detail: err.message };
  }
}

// Spaces calls out, and retries throttling (429), server errors and dropped
// connections; anything else (401/403/404/422…) fails at once.
async function pageRequest(tabId, req, what) {
  for (let strikes = 1; ; strikes++) {
    await waitOrCancel(lastReportCallAt + REPORT_CALL_GAP_MS - Date.now());
    lastReportCallAt = Date.now();
    let result;
    try {
      const [res] = await withTimeout(
        chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: vcPageRequest, args: [req], world: 'MAIN' }),
        REPORT_CALL_TIMEOUT_MS,
        'Vendor Central took more than 2 minutes to answer',
      );
      result = (res && res.result) || { ok: false, status: 0, detail: 'No response from the page' };
    } catch (err) {
      if (/Cannot access|No tab with id|cannot be scripted/i.test(err.message)) {
        throw new Error('The Vendor Central tab was closed or moved to another site. Reopen it and export again.');
      }
      result = { ok: false, status: 0, detail: err.message };
    }
    if (result.ok) return result.data;
    if (cancelRequested) throw new Error('Cancelled');
    const reason = `HTTP ${result.status || 'error'}${result.detail ? ` (${result.detail})` : ''}`;
    const retryable = !result.fatal && (result.status === 0 || result.status === 429 || result.status >= 500);
    if (!retryable || strikes >= REPORT_MAX_STRIKES) {
      const signIn = result.status === 401 || result.status === 403 ? ". Make sure you're signed in to Vendor Central" : '';
      throw new Error(`${what} failed: ${reason}${signIn}`);
    }
    const wait =
      result.status === 429 ? globalThis.VcaeInventory.throttleDelayMs(strikes, result.retryAfter) : 3000 * strikes;
    await logRun(`${what}: ${reason}; trying again in ${Math.round(wait / 1000)} s…`);
    await waitOrCancel(wait);
  }
}

function utf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

// XLSX is a ZIP of XML parts; the offscreen page zips them into a blob URL.
// Sheet XML goes over in pieces to stay under Chrome's message size limit.
async function addWorkbookParts(sheets) {
  for (const part of globalThis.VcaeXlsx.workbookParts(sheets)) {
    for (let i = 0; i < part.chunks.length; i++) {
      await zipCall({ type: 'zip-add', name: part.name, base64: utf8Base64(part.chunks[i]), append: i > 0 });
    }
  }
}

// Base64 length per message; a multiple of 4 so every piece decodes on its own.
const ZIP_CHUNK_CHARS = 4 * 1024 * 1024;

async function addZipFile(name, base64, store) {
  let i = 0;
  do {
    await zipCall({ type: 'zip-add', name, base64: base64.slice(i, i + ZIP_CHUNK_CHARS), append: i > 0, store });
    i += ZIP_CHUNK_CHARS;
  } while (i < base64.length);
}

async function saveWorkbook(sheets, fileName) {
  await ensureOffscreen();
  try {
    await zipCall({ type: 'zip-reset' });
    await addWorkbookParts(sheets);
    const built = await zipCall({ type: 'zip-build', mimeType: XLSX_MIME, compress: true });
    const outcome = await downloadUrl(built.url, fileName);
    if (!outcome.ok) throw new Error(`Saving the Excel file failed: ${outcome.error}`);
    return built;
  } finally {
    await zipCall({ type: 'zip-release' }).catch(() => {});
    await closeOffscreen();
  }
}

const range = (piece) => `${piece.start} to ${piece.end}`;

const REPORT_COLLECTORS = {
  async 'coop-deductions'(ctx) {
    const { splitRange, coopRequest, REPORTS } = globalThis.VcaeReports;
    const pieces = splitRange(ctx.start, ctx.end, REPORTS['coop-deductions'].chunkDays);
    ctx.plan(pieces.length);
    for (const piece of pieces) {
      const rows = await ctx.request(coopRequest(piece), `CoOp deductions ${range(piece)}`);
      ctx.add(rows);
      await ctx.step(`${range(piece)}: ${rows.length} invoice(s)`);
    }
  },

  async 'coop-audit'(ctx) {
    const { splitRange, auditRequest, REPORTS } = globalThis.VcaeReports;
    const pieces = splitRange(ctx.start, ctx.end, REPORTS['coop-audit'].chunkDays);
    ctx.plan(pieces.length);
    for (const piece of pieces) {
      let next = null;
      let found = 0;
      const seen = new Set();
      for (let page = 1; page <= MAX_REPORT_PAGES; page++) {
        const data = await ctx.request(auditRequest(piece, next), `Audit postings ${range(piece)}`);
        const list = data.invoices || [];
        found += list.length;
        const added = ctx.add(list);
        next = data.nextPageStart;
        if (next === null || next === undefined || next === '' || !added || seen.has(String(next))) break;
        seen.add(String(next));
        ctx.plan(1);
        await ctx.step();
      }
      await ctx.step(`${range(piece)}: ${found} posting(s)`);
    }
  },

  async invoices(ctx) {
    const { invoicesRequest, INVOICE_PAGE_ROWS } = globalThis.VcaeReports;
    const piece = { start: ctx.start, end: ctx.end };
    let expected = null;
    try {
      const count = { ...invoicesRequest(piece, 1), url: '/invoice-management/api/getApplicableTabsWithValues' };
      const tabs = await ctx.request(count, 'Counting invoices');
      expected = Number(tabs && tabs.tabsData && tabs.tabsData[0] && tabs.tabsData[0].count);
      if (!Number.isFinite(expected)) expected = null;
    } catch (err) {
      if (err.message === 'Cancelled') throw err;
    }
    const pages = expected === null ? 1 : Math.max(1, Math.ceil(expected / INVOICE_PAGE_ROWS));
    ctx.plan(pages);
    if (expected !== null) await logRun(`${expected} invoice(s) to read, ${INVOICE_PAGE_ROWS} per page.`);
    for (let page = 1; page <= MAX_REPORT_PAGES; page++) {
      const data = await ctx.request(invoicesRequest(piece, page), `Invoices page ${page}`);
      const list = data.invoiceHeadersList || [];
      const added = ctx.add(list);
      await ctx.step(page % 20 === 0 ? `Read ${page} page(s) of invoices…` : '');
      if (list.length < INVOICE_PAGE_ROWS || !added) break;
      if (page >= pages) ctx.plan(1);
    }
  },

  async remittance(ctx) {
    const { splitRange, remittanceRequest, REMITTANCE_FORM, REPORTS } = globalThis.VcaeReports;
    const pieces = splitRange(ctx.start, ctx.end, REPORTS.remittance.chunkDays);
    ctx.plan(pieces.length);
    for (const piece of pieces) {
      // The form carries a fresh security token, so read it again for each search.
      const form = await ctx.request({ op: 'form-fields', ...REMITTANCE_FORM }, 'Opening the Remittance search form');
      const market = form.fields.find(([name]) => name === 'marketplaceIds');
      if (market && market[1]) ctx.shared.marketplaceId = market[1];
      const records = await ctx.request(remittanceRequest(form, piece), `Remittance ${range(piece)}`);
      ctx.add(records);
      await ctx.step(`${range(piece)}: ${records.length} payment(s)`);
    }
  },

  async disputes(ctx) {
    const R = globalThis.VcaeReports;
    const piece = { start: ctx.start, end: ctx.end };
    const token = await ctx.request({ op: 'meta-token', ...R.DISPUTES_TOKEN }, 'Reading the Disputes security token');
    ctx.shared.token = token;
    const scope = R.pageDisputeScope(await readDisputesHook(ctx.tabId));
    ctx.shared.disputeScope = scope;
    let fromContext = false;
    ctx.plan(1);
    for (let page = 1; page <= MAX_REPORT_PAGES; page++) {
      let data;
      try {
        data = await ctx.request(R.disputesRequest(piece, page, token, scope), `Disputes page ${page}`);
      } catch (err) {
        // A marketplace without a default vendor group (e.g. Canada) answers 400
        // unless the request names the marketplace and vendor group itself.
        if (fromContext || !/HTTP 400/.test(err.message)) throw err;
        fromContext = true;
        const context = await disputeContext(ctx);
        const picked = R.disputeScopeFromContext(context, R.marketForOrigin(ctx.origin));
        if (!picked) throw err;
        scope.fields = { ...scope.fields, ...picked };
        await logRun(`Using marketplace ${picked.marketplace}, vendor group ${picked.vendorGroupId} for disputes.`);
        data = await ctx.request(R.disputesRequest(piece, page, token, scope), `Disputes page ${page}`);
      }
      const list = data.disputes || [];
      const added = ctx.add(list);
      await ctx.step(page % 10 === 0 ? `Read ${page} page(s) of disputes…` : '');
      if (!data.hasNextPage || !list.length || !added) break;
      ctx.plan(1);
    }
  },

  async chargebacks(ctx) {
    const { splitRange, halveRange, chargebacksRequest, REPORTS, CHARGEBACK_PAGE_SIZE, CHARGEBACK_WINDOW } =
      globalThis.VcaeReports;
    const queue = splitRange(ctx.start, ctx.end, REPORTS.chargebacks.chunkDays);
    ctx.plan(queue.length);
    while (queue.length) {
      const piece = queue.shift();
      const first = await ctx.request(chargebacksRequest(piece, 0, ctx.issueType), `Chargebacks ${range(piece)}`);
      const info = first.pageInfo || {};
      const total = Number(info.totalCount) || 0;
      if (total >= CHARGEBACK_WINDOW) {
        const halves = halveRange(piece);
        if (halves) {
          queue.unshift(...halves);
          ctx.plan(2);
          await ctx.step(`${range(piece)} has 10,000+ chargebacks (the most one search returns); splitting it.`);
          continue;
        }
        ctx.note(`${piece.start} has 10,000+ chargebacks; only the first 10,000 could be read.`);
        await logRun(`${piece.start} alone has 10,000+ chargebacks; only the first 10,000 can be read.`, 'error');
      }
      let list = first.chargebacks || [];
      ctx.add(list);
      const limit = Math.min(total || CHARGEBACK_WINDOW, CHARGEBACK_WINDOW);
      const pages = Math.ceil(limit / CHARGEBACK_PAGE_SIZE);
      if (pages > 1) ctx.plan(pages - 1);
      let more = Boolean(info.hasNextPage) && list.length > 0;
      for (let from = CHARGEBACK_PAGE_SIZE; more && from < limit; from += CHARGEBACK_PAGE_SIZE) {
        const data = await ctx.request(chargebacksRequest(piece, from, ctx.issueType), `Chargebacks ${range(piece)}`);
        list = data.chargebacks || [];
        ctx.add(list);
        more = Boolean(data.pageInfo && data.pageInfo.hasNextPage) && list.length > 0;
        await ctx.step();
      }
      await ctx.step(`${range(piece)}: ${total} chargeback(s)`);
    }
  },

  async 'purchase-orders'(ctx) {
    const { purchaseOrdersRequest, PO_PAGE_SIZE } = globalThis.VcaeReports;
    const piece = { start: ctx.start, end: ctx.end };
    let cursor = null;
    let found = 0;
    let pages = 1;
    const seen = new Set();
    ctx.plan(1);
    for (let page = 1; page <= MAX_REPORT_PAGES; page++) {
      const data = (await ctx.request(purchaseOrdersRequest(piece, cursor), `Purchase orders page ${page}`)) || {};
      const list = data.payload || [];
      found += list.length;
      const added = ctx.add(list);
      const total = Number(data.totalRecords);
      if (page === 1 && !data.done && Number.isFinite(total) && total > list.length) {
        pages = Math.ceil(total / PO_PAGE_SIZE);
        ctx.plan(pages - 1);
        await logRun(`About ${total} purchase order(s) to read, ${PO_PAGE_SIZE} per page.`);
      }
      await ctx.step(`Read ${found} purchase order(s)…`);
      cursor = data.lastEvaluatedKey;
      if (data.done || !cursor || !list.length || !added || seen.has(String(cursor))) break;
      seen.add(String(cursor));
      if (page >= pages) ctx.plan(1);
    }
  },
};

// Runs in each frame's main world: what api-hook.js saw the Disputes page send.
// A hook left by an older extension version has no snapshotFor.
function disputesHookSnapshot() {
  const hook = globalThis.__vcaeApiHook;
  return hook && typeof hook.snapshotFor === 'function' ? hook.snapshotFor('/disputes/api/') : null;
}

async function readDisputesHook(tabId) {
  const results = await runInFrames(tabId, disputesHookSnapshot, [], undefined, 'MAIN').catch(() => []);
  const snaps = results.map((r) => r.result);
  return (
    snaps.find((s) => s.bodies && s.bodies['/disputes/api/listDisputes']) ||
    snaps.find((s) => Object.keys(s.headers || {}).length) ||
    null
  );
}

// getVendorContext, read once per export and shared with the item phase.
async function disputeContext(ctx) {
  if (!ctx.shared.disputeContext) {
    ctx.shared.disputeContext = await ctx.request(globalThis.VcaeReports.DISPUTE_CONTEXT_REQUEST, 'Reading the Disputes vendor groups');
  }
  return ctx.shared.disputeContext;
}

// One row's file(s), added to the ZIP through `io` (see exportItems).
const ITEM_FETCHERS = {
  async 'coop-deductions'(row, io) {
    await io.file(globalThis.VcaeReports.coopItemRequest(row, io.origin), '.csv');
  },
  async 'coop-audit'(row, io) {
    const R = globalThis.VcaeReports;
    const list = await io.request(R.auditReportsRequest(row));
    const names = (list && list.backupReports) || [];
    if (!names.length) io.skip('Vendor Central lists no backup report for this posting');
    for (const name of names) await io.file(R.auditReportRequest(row, name), '.xlsx', name);
  },
  async invoices(row, io) {
    await io.file(globalThis.VcaeReports.invoiceItemRequest(row), '.pdf');
  },
  async remittance(row, io) {
    await io.file(globalThis.VcaeReports.remittanceItemRequest(row, io.shared.marketplaceId || 'ATVPDKIKX0DER'), '.xlsx');
  },
  async disputes(row, io) {
    const R = globalThis.VcaeReports;
    const scope = io.shared.disputeScope || { fields: {}, headers: {} };
    const scoped = (req) => ({ ...req, headers: { ...scope.headers, ...req.headers } });
    const market = row.orgId || scope.fields.marketplace || 'US';
    const target = { ...row, orgId: market };
    const group =
      scope.fields.vendorGroupId !== undefined && scope.fields.marketplace === market
        ? scope.fields.vendorGroupId
        : await io.vendorGroup(market);
    const detail = await io.request(scoped(R.disputeDetailRequest(target, group, io.shared.token)));
    await io.text(R.itemPath('disputes', row, '.csv'), R.disputeCsv((detail && detail.dispute) || detail));
    const docs = await io.request(scoped(R.disputeDocumentsRequest(target, group, io.shared.token)));
    for (const doc of (docs && docs.documents) || []) {
      await io.file(scoped(R.disputeAttachmentRequest(target, doc, group)), '', doc.fileName);
    }
  },
};

// Stop the item phase when this many rows in a row fail (signed out, page changed…).
const ITEM_FAIL_STREAK = 10;

// Fetches each row's file(s) into the open offscreen ZIP. Throws only 'Cancelled'
// (files added so far stay in the ZIP); returns { files, ok, failed, failures, stopped }.
async function exportItems(tabId, report, rows, ctx) {
  const R = globalThis.VcaeReports;
  const used = new Set();
  const failures = [];
  const result = { files: 0, ok: 0, failed: 0, failures, stopped: '' };
  let streak = 0;

  const unique = (path) => {
    let name = path;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = path.replace(/(\.[^./]+)?$/, ` (${n})$1`);
    used.add(name.toLowerCase());
    return name;
  };
  const progress = () =>
    setRun({ done: result.ok, failed: result.failed, total: rows.length, files: result.files, rows: rows.length });

  await setRun({ status: 'running', phase: 'items', done: 0, failed: 0, total: rows.length, files: 0 });
  await logRun(`Exporting each row's file (${rows.length} row(s))…`);

  for (const row of rows) {
    const label = R.itemLabel(report, row);
    let rowFailed = false;
    const fail = (error, path = '') => {
      failures.push({ label, path, error });
      rowFailed = true;
    };
    const io = {
      origin: ctx.origin,
      shared: ctx.shared,
      // One extra try per request; a stale disputes token is read again first.
      async request(req) {
        try {
          return await pageRequest(tabId, req, label);
        } catch (err) {
          if (err.message === 'Cancelled' || /tab was closed/.test(err.message)) throw err;
          let retry = req;
          if (req.headers && req.headers['anti-csrftoken-a2z'] && /HTTP (401|403)/.test(err.message)) {
            ctx.shared.token = await pageRequest(tabId, { op: 'meta-token', ...R.DISPUTES_TOKEN }, 'Reading the Disputes security token');
            retry = { ...req, headers: { ...req.headers, 'anti-csrftoken-a2z': ctx.shared.token } };
          }
          await waitOrCancel(2000);
          return pageRequest(tabId, retry, label);
        }
      },
      async vendorGroup(marketplace) {
        if (!ctx.shared.disputeContext) ctx.shared.disputeContext = await io.request(R.DISPUTE_CONTEXT_REQUEST);
        const group = R.vendorGroupFor(ctx.shared.disputeContext, marketplace);
        if (group === null || group === undefined) throw new Error(`No vendor group for marketplace ${marketplace}`);
        return group;
      },
      async file(req, fallbackExt, name) {
        try {
          const got = await io.request(req);
          if (!got.size) throw new Error('Vendor Central sent an empty file');
          const ext = R.extFor(got.contentType, got.disposition, fallbackExt);
          await addZipFile(unique(R.itemPath(report, row, ext, name)), got.base64, R.isCompressed(ext));
          result.files++;
        } catch (err) {
          if (err.message === 'Cancelled' || /tab was closed/.test(err.message)) throw err;
          fail(err.message, name || '');
        }
      },
      async text(path, text) {
        await addZipFile(unique(path), utf8Base64(text), false);
        result.files++;
      },
      skip(reason) {
        failures.push({ label, path: '', error: reason });
      },
    };

    try {
      await ITEM_FETCHERS[report](row, io);
    } catch (err) {
      if (err.message === 'Cancelled' || /tab was closed/.test(err.message)) throw err;
      fail(err.message);
    }
    if (rowFailed) {
      result.failed++;
      streak++;
      await logRun(`${label}: ${failures[failures.length - 1].error}`, 'error');
    } else {
      result.ok++;
      streak = 0;
    }
    const n = result.ok + result.failed;
    await progress();
    if (n % 25 === 0) await logRun(`${n} / ${rows.length} rows, ${result.files} file(s)…`);
    if (streak >= ITEM_FAIL_STREAK) {
      result.stopped = `${ITEM_FAIL_STREAK} rows in a row failed, so the rest were skipped. Check that you're still signed in, then export again.`;
      await logRun(result.stopped, 'error');
      break;
    }
  }
  return result;
}

async function startReportRun(tabId, { report, start, end, issueType, withItems }) {
  cancelRequested = false;
  const R = globalThis.VcaeReports;
  const def = R.REPORTS[report];
  const items = Boolean(withItems) && R.hasItemFiles(report);
  const listName = R.fileNameFor(report, start, end, issueType);
  const fileName = items ? R.fileNameFor(report, start, end, issueType, 'zip') : listName;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const origin = tab && tab.url ? new URL(tab.url).origin : 'https://vendorcentral.amazon.com';
  await chrome.storage.session.set({
    run: {
      status: 'running',
      mode: 'report',
      report,
      reportLabel: def.label,
      tabId,
      folder: fileName,
      total: 0,
      done: 0,
      failed: 0,
      rows: 0,
      current: range({ start, end }),
      log: [],
      startedAt: Date.now(),
    },
  });

  const rows = new Map();
  const unkeyed = [];
  const notes = [];
  let total = 0;
  let done = 0;
  const ctx = {
    start,
    end,
    issueType,
    origin,
    tabId,
    shared: {},
    request: (req, what) => pageRequest(tabId, req, what),
    // Returns how many of `list` were new.
    add(list) {
      let added = 0;
      for (const raw of list || []) {
        const key = R.rowKey(report, raw);
        if (key === null) {
          unkeyed.push(raw);
          added++;
        } else if (!rows.has(key)) {
          rows.set(key, raw);
          added++;
        }
      }
      return added;
    },
    plan(n) {
      total += n;
    },
    async step(message) {
      done++;
      await setRun({ done, total: Math.max(total, done), rows: rows.size + unkeyed.length });
      if (message) await logRun(message);
    },
    note(message) {
      notes.push(message);
    },
  };

  let outcome = { status: 'finished' };
  try {
    await logRun(`Exporting ${def.menu}, ${start} to ${end}…`);
    await REPORT_COLLECTORS[report](ctx);
  } catch (err) {
    outcome = { status: err.message === 'Cancelled' ? 'cancelled' : 'error', error: err.message };
    await logRun(outcome.status === 'cancelled' ? 'Stopped by you.' : `Stopped: ${err.message}`, 'error');
  }

  const all = [...rows.values(), ...unkeyed];
  if (all.length || outcome.status === 'finished') {
    const listDone = outcome.status === 'finished';
    if (!listDone) notes.push('The export was stopped early, so this file is incomplete.');
    if (items && all.length) {
      notes.push(listDone ? "Each row's own file is in the items folder of the ZIP." : 'Row files were not exported because the list is incomplete.');
    }
    try {
      await setRun({ status: 'zipping', rows: all.length });
      await logRun(`Writing ${all.length} row(s) to ${listName}…`);
      const sheet = R.buildSheet(report, all);
      const about = R.aboutSheet(report, { start, end, issueType, rowCount: all.length, exportedAt: Date.now(), notes });
      if (!items) {
        await saveWorkbook([sheet, about], fileName);
      } else {
        await ensureOffscreen();
        try {
          await zipCall({ type: 'zip-reset' });
          await addWorkbookParts([sheet, about]);
          await zipCall({ type: 'zip-pack', name: listName, compress: true });
          if (listDone && all.length) {
            let got = null;
            try {
              got = await exportItems(tabId, report, all, ctx);
            } catch (err) {
              if (err.message !== 'Cancelled') throw err;
              outcome = { status: 'cancelled' };
              await logRun('Stopped by you; saving what was exported so far.', 'error');
            }
            const failures = got ? got.failures : [];
            if (failures.length) {
              await addZipFile('items/_not exported.csv', utf8Base64(R.failuresCsv(failures)), false);
            }
            if (got) {
              await logRun(
                `Row files: ${got.files} file(s) for ${got.ok} row(s)${got.failed ? `; ${got.failed} row(s) had problems (see items/_not exported.csv)` : ''}.`,
                got.failed ? 'error' : 'info',
              );
              if (got.stopped) outcome = { status: 'error', error: got.stopped };
            }
            await setRun({ status: 'zipping', phase: '' });
          }
          await logRun(`Writing ${fileName}…`);
          const built = await zipCall({ type: 'zip-build', compress: true });
          await setRun({ zipBytes: built.size });
          const saved = await downloadUrl(built.url, fileName);
          if (!saved.ok) throw new Error(`Saving the ZIP failed: ${saved.error}`);
        } finally {
          await zipCall({ type: 'zip-release' }).catch(() => {});
          await closeOffscreen();
        }
      }
      await setRun({ zipFile: fileName });
      await logRun(`Saved ${fileName} to your Downloads folder.`);
    } catch (err) {
      outcome = { status: 'error', error: err.message };
      await logRun(`Stopped: ${err.message}`, 'error');
    }
  }
  await setRun({ ...outcome, current: '', finishedAt: Date.now() });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || msg.type.startsWith('zip-')) return false;
  (async () => {
    await orphanCheck;
    switch (msg.type) {
      case 'scan': {
        const options = { ...(await getOptions()), ...(msg.options || {}) };
        const items = await scanTab(msg.tabId, options);
        const { pageNumber } = await pageState(msg.tabId).catch(() => ({}));
        return { ok: true, items, pageNumber: pageNumber || null };
      }
      case 'download': {
        const { run } = await chrome.storage.session.get('run');
        if (run && (run.status === 'running' || run.status === 'zipping')) {
          return { ok: false, error: 'A download run is already in progress.' };
        }
        const options = { ...(await getOptions()), ...(msg.options || {}) };
        keepAliveWhile(() => startRun(msg.tabId, msg.items, options));
        return { ok: true };
      }
      case 'inventory-export': {
        const { run } = await chrome.storage.session.get('run');
        if (run && (run.status === 'running' || run.status === 'zipping')) {
          return { ok: false, error: 'A run is already in progress.' };
        }
        const { MARKETS, weeksBetween } = globalThis.VcaeInventory;
        if (!MARKETS[msg.market]) return { ok: false, error: `Unknown market: ${msg.market}` };
        const weeks = weeksBetween(msg.start, msg.end);
        if (!weeks.length) return { ok: false, error: 'No full Monday–Sunday week falls between those dates.' };
        if (!sender.tab || !msg.folderName) return { ok: false, error: 'Start the export from the export tab.' };
        keepAliveWhile(() =>
          startInventoryRun(msg.tabId, { writerTabId: sender.tab.id, folderName: msg.folderName, market: msg.market, weeks }),
        );
        return { ok: true, weeks: weeks.length };
      }
      case 'report-export': {
        const { run } = await chrome.storage.session.get('run');
        if (run && (run.status === 'running' || run.status === 'zipping')) {
          return { ok: false, error: 'A run is already in progress.' };
        }
        const { validateRange, ISSUE_TYPES } = globalThis.VcaeReports;
        const invalid = validateRange(msg.report, msg.start, msg.end);
        if (invalid) return { ok: false, error: invalid };
        if (msg.issueType && !ISSUE_TYPES[msg.issueType]) return { ok: false, error: `Unknown issue type: ${msg.issueType}` };
        const tab = await chrome.tabs.get(msg.tabId).catch(() => null);
        if (!tab || !/^https:\/\/vendorcentral\.amazon\./i.test(tab.url || '')) {
          return { ok: false, error: 'Switch to a Vendor Central tab where you are signed in, then export again.' };
        }
        const options = {
          report: msg.report,
          start: msg.start,
          end: msg.end,
          issueType: msg.issueType || 'ALL',
          withItems: msg.withItems !== false,
        };
        keepAliveWhile(() => startReportRun(msg.tabId, options));
        return { ok: true };
      }
      case 'cancel':
        cancelRequested = true;
        return { ok: true };
      case 'ping':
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
