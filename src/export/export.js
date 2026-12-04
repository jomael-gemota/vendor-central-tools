const $ = (id) => document.getElementById(id);
const MODE = { mode: 'readwrite' };

const params = new URLSearchParams(location.search);
const job = {
  tabId: Number(params.get('tab')) || 0,
  market: params.get('market') || '',
  start: params.get('start') || '',
  end: params.get('end') || '',
};

let folder = null;
let started = false;
let ownTabId = null;

function showError(message) {
  $('error').textContent = message || '';
  $('error').hidden = !message;
}

async function refresh() {
  folder = await globalThis.VcaeFolderStore.get();
  const permission = folder ? await folder.queryPermission(MODE) : 'none';
  $('folder-name').textContent = folder
    ? `CSVs are saved in "${folder.name}", inside a US or CA subfolder.`
    : 'No folder chosen yet.';
  const hint = !folder
    ? 'Pick or create a folder, for example Downloads\\VendorCentral Inventory. Every weekly CSV is written there directly, with no Save As window.'
    : permission !== 'granted'
      ? 'Chrome needs you to confirm access to this folder. Choose "Allow on every visit" so later exports start without asking.'
      : '';
  $('folder-hint').textContent = hint;
  $('folder-hint').hidden = started || !hint;
  $('grant').textContent = folder ? `Allow access to "${folder.name}" and start` : 'Choose a folder and start';
  $('grant').hidden = started || permission === 'granted';
  $('change').hidden = started || !folder;
  return permission;
}

async function pickFolder() {
  try {
    const handle = await showDirectoryPicker({ id: 'vcae-inventory', mode: 'readwrite', startIn: 'downloads' });
    await globalThis.VcaeFolderStore.set(handle);
    folder = handle;
    return true;
  } catch (err) {
    if (err.name !== 'AbortError') showError(err.message);
    return false;
  }
}

async function grant() {
  showError('');
  if (!folder) {
    if (await pickFolder()) await start();
    return;
  }
  if ((await folder.requestPermission(MODE)) === 'granted') await start();
  else showError("Access to the folder wasn't allowed, so nothing can be saved.");
}

async function changeFolder() {
  showError('');
  if (await pickFolder()) await start();
}

async function start() {
  if (started) return;
  if (!job.tabId || !job.market) {
    await refresh();
    showError('Start the export from the extension popup on the Vendor Central Inventory dashboard.');
    return;
  }
  started = true;
  // A reload must not silently start a second export.
  history.replaceState(null, '', location.pathname);
  await refresh();
  const res = await chrome.runtime
    .sendMessage({ type: 'inventory-export', ...job, folderName: folder.name })
    .catch((err) => ({ ok: false, error: err.message }));
  if (!res || !res.ok) {
    started = false;
    job.tabId = 0;
    await refresh();
    showError((res && res.error) || 'Could not start the export.');
  }
}

async function writeCsv({ market, saveAs, url }) {
  if (!folder || (await folder.queryPermission(MODE)) !== 'granted') {
    return { ok: false, fatal: true, error: 'Access to the save folder was lost. Click Export in the extension to start again.' };
  }
  const res = await fetch(url);
  if (!res.ok) return { ok: false, error: `Downloading the report failed (HTTP ${res.status}).` };
  const data = await res.blob();
  const dir = await folder.getDirectoryHandle(market, { create: true });
  const file = await dir.getFileHandle(saveAs, { create: true });
  const writable = await file.createWritable();
  await writable.write(data);
  await writable.close();
  return { ok: true, bytes: data.size };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'fs-write-csv' || msg.writerTabId !== ownTabId) return false;
  writeCsv(msg).then(sendResponse, (err) => sendResponse({ ok: false, error: err.message }));
  return true;
});

function renderRun(run) {
  if (!run || run.mode !== 'inventory') {
    $('progress').hidden = true;
    return;
  }
  $('progress').hidden = false;
  const running = run.status === 'running';
  const titles = {
    running: `Exporting week ${run.current || '…'}`,
    finished: run.failed ? 'Finished with some failures' : 'All done',
    cancelled: 'Cancelled',
    error: 'Stopped with an error',
  };
  $('progress-title').textContent = titles[run.status] || run.status;
  document.title = running ? `Exporting ${run.done || 0}/${run.total || 0} · Inventory CSV` : 'Inventory CSV export';
  $('progress-count').textContent = `${run.done || 0} saved${run.failed ? ` · ${run.failed} failed` : ''} / ${run.total || 0}`;
  const processed = (run.done || 0) + (run.failed || 0);
  $('bar-fill').style.width = run.total ? `${Math.round((processed / run.total) * 100)}%` : '5%';
  $('cancel').hidden = !running;
  $('log').replaceChildren(
    ...(run.log || []).slice(-200).map((entry) => {
      const li = document.createElement('li');
      li.textContent = entry.message;
      if (entry.level === 'error') li.className = 'error';
      return li;
    }),
  );
  $('log').scrollTop = $('log').scrollHeight;
  if (run.status === 'error' && run.error) showError(run.error);
}

async function init() {
  ownTabId = (await chrome.tabs.getCurrent())?.id ?? null;
  await chrome.runtime.sendMessage({ type: 'ping' }).catch(() => {});
  $('grant').addEventListener('click', grant);
  $('change').addEventListener('click', changeFolder);
  $('cancel').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'cancel' }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.run && started) renderRun(changes.run.newValue);
  });
  if ((await refresh()) === 'granted') await start();
}

init().catch((err) => showError(err.message));
