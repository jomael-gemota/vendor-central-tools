const files = [];
let zipUrl = null;

function fromBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(parts) {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function buildZip(msg) {
  const entries = [];
  for (const f of files) {
    const data = concat(f.parts);
    entries.push({ name: f.name, data, deflated: msg.compress ? await deflateRaw(data) : undefined });
  }
  if (zipUrl) URL.revokeObjectURL(zipUrl);
  const zip = globalThis.VcaeZip.createZip(entries);
  zipUrl = URL.createObjectURL(new Blob([zip], { type: msg.mimeType || 'application/zip' }));
  return { ok: true, url: zipUrl, size: zip.length, count: files.length };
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
      case 'zip-add': {
        const last = files[files.length - 1];
        const data = fromBase64(msg.base64);
        if (msg.append && last && last.name === msg.name) last.parts.push(data);
        else files.push({ name: msg.name, parts: [data] });
        sendResponse({ ok: true, count: files.length });
        break;
      }
      case 'zip-build':
        buildZip(msg).then(sendResponse, (err) => sendResponse({ ok: false, error: err.message }));
        return true;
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
