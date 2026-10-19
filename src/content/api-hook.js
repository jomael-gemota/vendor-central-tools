// Runs in the page's main world at document_start. Records the headers the
// page itself sends to Retail Analytics APIs (its anti-CSRF token among them)
// and the last body sent to each API path, so the extension's own calls look
// exactly like the page's. Nothing is changed or sent anywhere.
(() => {
  const w = globalThis;
  if (w.__vcaeApiHook) return;

  const API_PREFIX = '/api/retail-analytics/';
  const NOT_REPLAYED = /^(content-type|content-length|accept)$/i;
  const headers = {};
  const bodies = {};

  const apiPath = (url) => {
    try {
      const u = new URL(String(url), w.location.href);
      return u.origin === w.location.origin && u.pathname.startsWith(API_PREFIX) ? u.pathname : null;
    } catch {
      return null;
    }
  };

  const record = (path, pairs, body) => {
    for (const [name, value] of pairs) {
      if (!NOT_REPLAYED.test(name)) headers[String(name).toLowerCase()] = String(value);
    }
    if (typeof body === 'string') bodies[path] = body;
  };

  const nativeFetch = w.fetch;
  if (typeof nativeFetch === 'function') {
    w.fetch = function fetch(input, init) {
      try {
        const isRequest = typeof Request !== 'undefined' && input instanceof Request;
        const path = apiPath(isRequest ? input.url : input);
        if (path) {
          const pairs = new Headers(isRequest ? input.headers : undefined);
          new Headers((init && init.headers) || undefined).forEach((value, name) => pairs.set(name, value));
          record(path, pairs, init && init.body);
        }
      } catch {
        // Never break the page's own request.
      }
      return nativeFetch.apply(this, arguments);
    };
  }

  const XHR = w.XMLHttpRequest && w.XMLHttpRequest.prototype;
  if (XHR) {
    const pending = new WeakMap();
    const { open, setRequestHeader, send } = XHR;
    XHR.open = function (method, url) {
      const path = apiPath(url);
      if (path) pending.set(this, { path, pairs: [] });
      else pending.delete(this);
      return open.apply(this, arguments);
    };
    XHR.setRequestHeader = function (name, value) {
      const entry = pending.get(this);
      if (entry) entry.pairs.push([name, value]);
      return setRequestHeader.apply(this, arguments);
    };
    XHR.send = function (body) {
      const entry = pending.get(this);
      if (entry) record(entry.path, entry.pairs, body);
      return send.apply(this, arguments);
    };
  }

  Object.defineProperty(w, '__vcaeApiHook', {
    value: Object.freeze({
      snapshot: () => ({ headers: { ...headers }, bodies: { ...bodies } }),
    }),
  });
})();
