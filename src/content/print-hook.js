// Runs in the page's main world at document_start (and on demand), before the
// page can keep its own references to print() or open(). While the extension
// has armed it, print() on this window, same-origin iframes, and windows it
// opens is recorded instead of opening Chrome's print dialog. Unarmed, every
// call passes straight through.
(() => {
  const w = globalThis;
  if (w.__vcaePrintHook) return;

  const state = { armed: false, caught: null };
  const kindHere = w === w.top ? 'top' : 'frame';

  let api = null;

  // Frames and print tabs created after arming have their own unarmed hook, so
  // they defer to whichever parent or opener window armed theirs.
  const armedHook = () => {
    if (state.armed) return api;
    const seen = new Set();
    let cur = w;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      for (const other of [cur === w ? null : cur, cur.opener]) {
        try {
          const hook = other && other.__vcaePrintHook;
          if (hook && hook.isArmed()) return hook;
        } catch {
          // Cross-origin window.
        }
      }
      let next = null;
      try {
        next = cur.parent !== cur ? cur.parent : cur.opener;
      } catch {
        next = null;
      }
      cur = next;
    }
    return null;
  };
  const isArmed = () => Boolean(armedHook());
  const openerArmed = () => {
    try {
      return Boolean(w.opener && w.opener.__vcaePrintHook && w.opener.__vcaePrintHook.isArmed());
    } catch {
      return false;
    }
  };

  const snapshot = (win) => {
    try {
      const doc = win.document;
      const clone = doc.documentElement.cloneNode(true);
      clone.querySelectorAll('script').forEach((s) => s.remove());
      const live = doc.querySelectorAll('input, textarea, select');
      clone.querySelectorAll('input, textarea, select').forEach((el, i) => {
        const src = live[i];
        if (!src) return;
        if (el.tagName === 'TEXTAREA') el.textContent = src.value;
        else if (el.tagName === 'SELECT') [...el.options].forEach((o, j) => (o.selected = src.options[j]?.selected));
        else if (/checkbox|radio/i.test(src.type)) el.toggleAttribute('checked', src.checked);
        else el.setAttribute('value', src.value);
      });
      let head = clone.querySelector('head');
      if (!head) {
        head = doc.createElement('head');
        clone.prepend(head);
      }
      if (!head.querySelector('base')) {
        const base = doc.createElement('base');
        base.href = doc.baseURI && !/^about:/.test(doc.baseURI) ? doc.baseURI : w.location.href;
        head.prepend(base);
      }
      return `<!DOCTYPE html>${clone.outerHTML}`;
    } catch {
      return '';
    }
  };

  const patch = (win, kind) => {
    try {
      if (!win || win.__vcaePrintPatched) return;
      win.__vcaePrintPatched = true;
      const original = win.print;
      win.print = function print() {
        const owner = armedHook();
        if (!owner) return original.call(win);
        owner.record({ kind, html: kind === 'top' ? '' : snapshot(win) });
      };
    } catch {
      // Cross-origin window: its print() cannot be intercepted.
    }
  };

  patch(w, openerArmed() ? 'popup' : kindHere);

  const nativeOpen = w.open;
  w.open = function open(...args) {
    const popup = nativeOpen.apply(this, args);
    if (popup && isArmed()) patch(popup, 'popup');
    return popup;
  };

  const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
  if (desc && desc.get) {
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      enumerable: desc.enumerable,
      get() {
        const cw = desc.get.call(this);
        if (cw && isArmed()) patch(cw, 'frame');
        return cw;
      },
    });
  }

  api = Object.freeze({
    arm(armed) {
      state.armed = Boolean(armed);
      state.caught = null;
      return true;
    },
    isArmed: () => state.armed,
    record(caught) {
      state.caught = caught;
    },
    caught: () => state.caught || '',
  });
  Object.defineProperty(w, '__vcaePrintHook', { value: api });
})();
