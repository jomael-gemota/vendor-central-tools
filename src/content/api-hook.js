// Runs in the page's main world at document_start. Records the headers the
// page itself sends to Retail Analytics and Disputes APIs (its anti-CSRF token
// among them) and the last body sent to each API path, so the extension's own
// calls look exactly like the page's. Nothing is changed or sent anywhere.
(() => {
  const w = globalThis;
  if (w.__vcaeApiHook) return;

  const RETAIL_PREFIX = '/api/retail-analytics/';
  const PREFIXES = [RETAIL_PREFIX, '/disputes/api/'];
  const NOT_REPLAYED = /^(content-type|content-length|accept)$/i;
  // Only these pages make the recorded calls. Elsewhere fetch is left untouched,
  // because Chrome lists any page fetch that fails unhandled as this extension's error.
  const HOOKED_PAGES = /^\/(retail-analytics|disputes)(\/|$)/i;
  const stores = Object.fromEntries(PREFIXES.map((prefix) => [prefix, { headers: {}, bodies: {} }]));
  const hooked = (() => {
    try {
      return HOOKED_PAGES.test(w.location.pathname);
    } catch {
      return false;
    }
  })();

  // { prefix, path } for a same-origin call to one of the recorded APIs.
  const apiPath = (url) => {
    try {
      const u = new URL(String(url), w.location.href);
      if (u.origin !== w.location.origin) return null;
      const prefix = PREFIXES.find((p) => u.pathname.startsWith(p));
      return prefix ? { prefix, path: u.pathname } : null;
    } catch {
      return null;
    }
  };

  const record = ({ prefix, path }, pairs, body) => {
    const store = stores[prefix];
    for (const [name, value] of pairs) {
      if (!NOT_REPLAYED.test(name)) store.headers[String(name).toLowerCase()] = String(value);
    }
    if (typeof body === 'string') store.bodies[path] = body;
  };

  const nativeFetch = w.fetch;
  if (hooked && typeof nativeFetch === 'function') {
    w.fetch = function fetch(input, init) {
      try {
        const isRequest = typeof Request !== 'undefined' && input instanceof Request;
        const target = apiPath(isRequest ? input.url : input);
        if (target) {
          const pairs = new Headers(isRequest ? input.headers : undefined);
          new Headers((init && init.headers) || undefined).forEach((value, name) => pairs.set(name, value));
          record(target, pairs, init && init.body);
        }
      } catch {
        // Never break the page's own request.
      }
      const call = nativeFetch.apply(this, arguments);
      // Chrome blames this wrapper for a failed request the page never awaits;
      // the page still gets the same rejection.
      if (call && typeof call.catch === 'function') call.catch(() => {});
      return call;
    };
  }

  const XHR = hooked && w.XMLHttpRequest && w.XMLHttpRequest.prototype;
  if (XHR) {
    const pending = new WeakMap();
    const { open, setRequestHeader, send } = XHR;
    XHR.open = function (method, url) {
      const target = apiPath(url);
      if (target) pending.set(this, { target, pairs: [] });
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
      if (entry) record(entry.target, entry.pairs, body);
      return send.apply(this, arguments);
    };
  }

  const snapshotFor = (prefix) => {
    const store = stores[prefix];
    return store ? { headers: { ...store.headers }, bodies: { ...store.bodies } } : { headers: {}, bodies: {} };
  };

  Object.defineProperty(w, '__vcaeApiHook', {
    value: Object.freeze({
      snapshot: () => snapshotFor(RETAIL_PREFIX),
      snapshotFor,
    }),
  });
})();
