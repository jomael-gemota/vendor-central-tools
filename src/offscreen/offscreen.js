const files = [];
let zipUrl = null;

function fromBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function release() {
  if (zipUrl) URL.revokeObjectURL(zipUrl);
  zipUrl = null;
  files.length = 0;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('zip-')) return false;
  try {
    switch (msg.type) {
      case 'zip-reset':
        release();
        sendResponse({ ok: true });
        break;
      case 'zip-add':
        files.push({ name: msg.name, data: fromBase64(msg.base64) });
        sendResponse({ ok: true, count: files.length });
        break;
      case 'zip-build': {
        if (zipUrl) URL.revokeObjectURL(zipUrl);
        const zip = globalThis.VcaeZip.createZip(files);
        zipUrl = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
        sendResponse({ ok: true, url: zipUrl, size: zip.length, count: files.length });
        break;
      }
      case 'zip-release':
        release();
        sendResponse({ ok: true });
        break;
      default:
        sendResponse({ ok: false, error: `Unknown message: ${msg.type}` });
    }
  } catch (err) {
    sendResponse({ ok: false, error: err.message });
  }
  return false;
});
