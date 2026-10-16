(() => {
  if (globalThis.__vcAgreementExtractor) return;

  const PDF_URL = /\.pdf(?:$|[?#])|[?&](?:format|type|contenttype|filetype|mimetype)=(?:application(?:%2f|\/))?pdf\b|\/pdf(?:\/|$|\?)/i;
  const ACTION_LABEL = /\b(download|pdf)\b/i;
  const AGREEMENT_LABEL = /\b(agreements?|contracts?|view (?:agreement|contract|document|pdf))\b/i;
  const EXCLUDED_LABEL = /\b(csv|xlsx?|excel|spreadsheet|template)\b/i;
  const GENERIC_LABEL = /^(download|download pdf|pdf|view|view pdf|open|link|agreement|contract|details|file|document)$/i;
  const NEXT_LABEL = /^(?:next(?: page)?\s*[→›»>]?|›|»|>|→)$/i;
  const PRINT_LABEL = /^print\b/i;
  const CLOSE_LABEL = /^(close|×|✕|✖|x|done|ok|cancel)$/i;
  const MODAL_SELECTOR =
    '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], kat-modal[visible], ' +
    '.a-popover-modal, .a-popover, .a-modal-scroller, .modal, [class*="modal" i], [class*="dialog" i]';
  const CONTROL_SELECTOR =
    'button, a, input[type="button"], input[type="submit"], [role="button"], kat-button, .a-button, .a-button-text';

  const LINK_SELECTOR = 'a[href], kat-link[href], area[href]';
  const BUTTON_SELECTOR = 'button, [role="button"], kat-button, input[type="button"], input[type="submit"]';
  const EMBED_SELECTOR = 'iframe[src], embed[src], object[data]';
  const ROW_SELECTOR = 'tr, [role="row"], kat-table-row, li';
  const CELL_SELECTOR = 'td, th, [role="cell"], [role="gridcell"], kat-table-cell';

  const registry = new Map();
  let nextId = 1;

  function* walk(root) {
    const walker = (root.ownerDocument || root).createTreeWalker(root, 1);
    let node = walker.currentNode;
    while (node) {
      if (node.nodeType === 1) {
        yield node;
        if (node.shadowRoot) yield* walk(node.shadowRoot);
      }
      node = walker.nextNode();
    }
  }

  function deepQueryAll(root, selector) {
    const out = [];
    for (const el of walk(root)) {
      try {
        if (el.matches(selector)) out.push(el);
      } catch {
        return out;
      }
    }
    return out;
  }

  function parentDeep(el) {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode && el.getRootNode();
    return root && root.host ? root.host : null;
  }

  function closestDeep(el, selector) {
    for (let cur = el; cur; cur = parentDeep(cur)) {
      if (cur.matches && cur.matches(selector)) return cur;
    }
    return null;
  }

  function clean(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function deepText(el) {
    if (!el) return '';
    let text = el.innerText !== undefined && el.isConnected && typeof el.innerText === 'string'
      ? el.innerText
      : el.textContent;
    if (!clean(text) && el.shadowRoot) text = el.shadowRoot.textContent;
    return clean(text);
  }

  function labelOf(el) {
    const candidates = [
      el.getAttribute('aria-label'),
      el.getAttribute('label'),
      el.getAttribute('title'),
      el.getAttribute('download'),
      el.tagName === 'INPUT' ? el.value : '',
      deepText(el),
    ];
    for (const icon of deepQueryAll(el, 'kat-icon[name], [data-icon]')) {
      candidates.push(icon.getAttribute('name') || icon.getAttribute('data-icon'));
    }
    const unique = [];
    for (const part of candidates.map(clean).filter(Boolean)) {
      if (!unique.some((u) => u.toLowerCase().includes(part.toLowerCase()))) unique.push(part);
    }
    return unique.join(' ');
  }

  function isDisabled(el) {
    if (el.hasAttribute('disabled')) return true;
    if (el.getAttribute('aria-disabled') === 'true') return true;
    return /\bdisabled\b/i.test(el.getAttribute('class') || '');
  }

  function resolveUrl(raw) {
    if (!raw) return null;
    try {
      return new URL(raw, document.baseURI);
    } catch {
      return null;
    }
  }

  function rowInfo(el) {
    const row = closestDeep(el, ROW_SELECTOR);
    if (!row) return { name: '', context: '' };
    const cells = deepQueryAll(row, CELL_SELECTOR)
      .filter((cell) => !cell.contains(el) && closestDeep(cell, ROW_SELECTOR) === row)
      .map(deepText)
      .filter((t) => t && !GENERIC_LABEL.test(t) && !ACTION_LABEL.test(t) && t.length < 120);
    const context = deepText(row).slice(0, 200);
    return { name: cells.slice(0, 3).join(' - '), context };
  }

  function fileNameFromUrl(url) {
    if (!url) return '';
    const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
    return last.replace(/\.pdf$/i, '');
  }

  function buildName(el, label, url) {
    const { name: rowName, context } = rowInfo(el);
    const shortLabel = clean(label.replace(/\b(download|pdf)\b/gi, ''));
    let name = rowName;
    if (!name && shortLabel && !GENERIC_LABEL.test(shortLabel) && shortLabel.length < 120) name = shortLabel;
    if (!name) name = fileNameFromUrl(url);
    return { name, context };
  }

  function register(el, kind, url, label, source) {
    const id = `vcae-${nextId++}`;
    registry.set(id, el);
    const { name, context } = buildName(el, label, url);
    return {
      id,
      kind,
      url: url ? url.href : null,
      label: label.slice(0, 120),
      name,
      context,
      source,
    };
  }

  function classifyLink(el, { force = false } = {}) {
    const label = labelOf(el);
    if (!force && EXCLUDED_LABEL.test(label)) return null;
    const rawHref = clean(el.getAttribute('href'));
    const url = resolveUrl(rawHref);
    const scripted = !rawHref || rawHref === '#' || /^(javascript|blob|data):/i.test(rawHref);
    const samePageAnchor = !scripted && url && url.hash && url.href.split('#')[0] === location.href.split('#')[0];
    const usable = !scripted && !samePageAnchor && url && /^https?:$/.test(url.protocol);
    const looksPdf = usable && PDF_URL.test(url.href);
    const hasDownloadAttr = el.hasAttribute('download');

    if (usable && (force || looksPdf || hasDownloadAttr || ACTION_LABEL.test(label))) {
      return register(el, 'link', url, label, looksPdf ? 'pdf-url' : 'labelled-link');
    }
    const inRow = Boolean(closestDeep(el, ROW_SELECTOR));
    if (scripted && (force || ACTION_LABEL.test(label) || (inRow && AGREEMENT_LABEL.test(label)))) {
      return register(el, 'click', null, label, 'scripted-link');
    }
    return null;
  }

  function classifyButton(el, { force = false } = {}) {
    if (isDisabled(el)) return null;
    const label = labelOf(el);
    if (!force && (EXCLUDED_LABEL.test(label) || !(ACTION_LABEL.test(label) || AGREEMENT_LABEL.test(label)))) {
      return null;
    }
    if (!force && /\b(all|export|bulk)\b/i.test(label)) return null;
    return register(el, 'click', null, label, 'button');
  }

  function classifyEmbed(el) {
    const url = resolveUrl(el.getAttribute('src') || el.getAttribute('data'));
    if (!url || !/^https?:$/.test(url.protocol) || !PDF_URL.test(url.href)) return null;
    return register(el, 'link', url, el.getAttribute('title') || 'Embedded PDF', 'embed');
  }

  function isInsideOwnControl(el, seen) {
    for (let cur = parentDeep(el); cur; cur = parentDeep(cur)) {
      if (seen.has(cur)) return true;
    }
    return false;
  }

  function scan(options = {}) {
    registry.clear();
    const items = [];
    const seenEls = new Set();
    const seenUrls = new Set();

    const push = (el, item) => {
      if (!item) return;
      if (item.url) {
        if (seenUrls.has(item.url)) {
          registry.delete(item.id);
          return;
        }
        seenUrls.add(item.url);
      }
      seenEls.add(el);
      items.push(item);
    };

    const custom = clean(options.customSelector);
    if (custom) {
      let matches = [];
      try {
        matches = deepQueryAll(document, custom);
        document.querySelector(custom);
      } catch {
        return { items: [], error: `Invalid CSS selector: ${custom}` };
      }
      for (const el of matches) {
        const item = el.matches(LINK_SELECTOR) ? classifyLink(el, { force: true }) : classifyButton(el, { force: true });
        push(el, item);
      }
      if (options.customOnly) return { items, url: location.href, title: document.title };
    }

    if (!custom) {
      const rows = scanAgreementTable();
      if (rows.length) return { items: rows, url: location.href, title: document.title, mode: 'print' };
    }

    for (const el of deepQueryAll(document, `${LINK_SELECTOR}, ${BUTTON_SELECTOR}, ${EMBED_SELECTOR}`)) {
      if (seenEls.has(el) || isInsideOwnControl(el, seenEls)) continue;
      let item;
      if (el.matches(EMBED_SELECTOR)) item = classifyEmbed(el);
      else if (el.matches(LINK_SELECTOR)) item = classifyLink(el);
      else item = classifyButton(el);
      push(el, item);
    }

    items.forEach((item, i) => {
      if (!item.name) item.name = `agreement-${i + 1}`;
    });
    return { items, url: location.href, title: document.title };
  }

  function cellsOf(row) {
    return [...row.children].filter((c) => c.matches('td, th, [role="cell"], [role="gridcell"], [role="columnheader"]'));
  }

  function headerTexts(table) {
    let cells = [...table.querySelectorAll('thead th, thead td, [role="columnheader"]')];
    if (!cells.length) {
      const first = table.querySelector('tr, [role="row"]');
      cells = first ? cellsOf(first) : [];
    }
    return cells.map(deepText);
  }

  // The Agreements table: a "Title" column whose links open the agreement in a
  // modal, and an "Agreement ID" column used for file names.
  function scanAgreementTable({ register = true } = {}) {
    for (const table of deepQueryAll(document, 'table, [role="table"], [role="grid"]')) {
      const headers = headerTexts(table);
      const titleIdx = headers.findIndex((h) => /^(agreement\s+)?(title|name)$/i.test(h));
      const idIdx = headers.findIndex((h) => /agreement\s*(id|number|no\.?|#)/i.test(h) && !/related/i.test(h));
      if (titleIdx < 0 || idIdx < 0) continue;

      const items = [];
      const rows = [...table.querySelectorAll('tr, [role="row"]')].filter(
        (r) => closestDeep(r.parentElement, 'table, [role="table"], [role="grid"]') === table &&
          r.querySelector('td, [role="cell"], [role="gridcell"]'),
      );
      for (const row of rows) {
        const cells = cellsOf(row);
        const titleCell = cells[titleIdx];
        if (!titleCell) continue;
        const link = deepQueryAll(titleCell, 'a, [role="link"], kat-link, button, [role="button"]')[0];
        if (!link) continue;
        const title = deepText(titleCell);
        const agreementId = deepText(cells[idIdx]);
        const id = register ? `vcae-${nextId++}` : '';
        if (register) registry.set(id, link);
        const context = cells
          .map((c, i) => (i === titleIdx || i === idIdx ? '' : deepText(c)))
          .filter(Boolean)
          .join(' · ')
          .slice(0, 200);
        items.push({
          id,
          kind: 'print',
          url: null,
          label: title.slice(0, 160),
          name: [agreementId, title].filter(Boolean).join(' - ') || `agreement-${items.length + 1}`,
          agreementId,
          context,
          source: 'agreement-table',
        });
      }
      if (items.length) return items;
    }
    return [];
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function activate(el) {
    el.scrollIntoView({ block: 'center' });
    const aui = el.closest && el.closest('.a-button');
    const target =
      (aui && aui.querySelector('input.a-button-input, button, a')) ||
      (el.shadowRoot && el.shadowRoot.querySelector('button, a')) ||
      el;
    target.click();
  }

  function findControl(root, test) {
    return deepQueryAll(root, CONTROL_SELECTOR).find((el) => isVisible(el) && !isDisabled(el) && test(el)) || null;
  }

  function findPrintControl(root) {
    return findControl(root, (el) => PRINT_LABEL.test(labelOf(el)));
  }

  function openModals() {
    return deepQueryAll(document, MODAL_SELECTOR).filter((el) => {
      if (!isVisible(el)) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 80 && rect.height > 60;
    });
  }

  function currentModal() {
    let best = null;
    for (const modal of openModals()) {
      if (!findPrintControl(modal)) continue;
      const rect = modal.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (!best || area < best.area) best = { modal, area };
    }
    return best ? best.modal : null;
  }

  function modalState() {
    const modal = currentModal();
    if (modal) {
      const text = deepText(modal);
      return { open: true, inModal: true, hasPrint: true, size: text.length, signature: text.slice(0, 4000) };
    }
    const anyOpen = openModals().length > 0;
    const pagePrint = !anyOpen && findPrintControl(document);
    return { open: anyOpen, inModal: false, hasPrint: Boolean(pagePrint), size: 0, signature: '' };
  }

  function clickPrint() {
    const control = findPrintControl(currentModal() || document);
    if (!control) return { ok: false, error: 'Could not find the Print button in the agreement window.' };
    activate(control);
    return { ok: true, label: labelOf(control) };
  }

  function printTarget() {
    const control = findPrintControl(currentModal() || document);
    if (!control) return { ok: false, error: 'Could not find the Print button in the agreement window.' };
    const aui = control.closest && control.closest('.a-button');
    const target = aui || control;
    target.scrollIntoView({ block: 'center' });
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    const reachable = Boolean(hit && (target.contains(hit) || hit.contains(target) || (aui && aui.contains(hit))));
    return { ok: true, x, y, reachable };
  }

  function closeModal() {
    const modal = currentModal() || openModals().pop();
    if (!modal) return { ok: true, method: 'none' };
    const close = findControl(modal, (el) => {
      const aria = clean(el.getAttribute('aria-label'));
      const action = el.getAttribute('data-action') || '';
      const cls = el.getAttribute('class') || '';
      return /close/i.test(action) || /\b(a-button-close|close)\b/i.test(cls) || /^close\b/i.test(aria) || CLOSE_LABEL.test(labelOf(el));
    });
    if (close) {
      activate(close);
      return { ok: true, method: 'button' };
    }
    const target = document.activeElement || document.body;
    for (const type of ['keydown', 'keyup']) {
      target.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    }
    return { ok: true, method: 'escape' };
  }

  function clickItem(id) {
    const el = registry.get(id);
    if (!el || !el.isConnected) return { ok: false, error: 'Element is no longer on the page. Rescan and try again.' };
    el.scrollIntoView({ block: 'center' });
    const inner = el.shadowRoot && el.shadowRoot.querySelector('button, a[href]');
    (inner || el).click();
    return { ok: true };
  }

  function isDisabledControl(el) {
    if (isDisabled(el)) return true;
    const parent = parentDeep(el);
    return Boolean(parent && parent.matches && parent.matches('li, span') && isDisabled(parent));
  }

  function findNextControl() {
    const controls = deepQueryAll(
      document,
      `${BUTTON_SELECTOR}, a, [class*="next" i], [part*="next" i], [data-testid*="next" i], [aria-label*="next" i]`,
    );
    for (const el of controls) {
      if (isDisabledControl(el)) continue;
      const aria = clean(el.getAttribute('aria-label'));
      const text = deepText(el);
      const hints = ['class', 'part', 'data-testid'].map((a) => el.getAttribute(a) || '').join(' ');
      const inPager = closestDeep(el, 'kat-pagination, [class*="pagination" i], [class*="pager" i], [role="navigation"], nav');
      if (
        NEXT_LABEL.test(text) ||
        /^next( page)?$/i.test(aria) ||
        (inPager && (/\bnext\b/i.test(`${hints} ${aria}`) || /\bnext\b/i.test(hints.replace(/[-_]/g, ' '))))
      ) {
        return el;
      }
    }
    return null;
  }

  function goNextPage() {
    const el = findNextControl();
    if (!el) return { ok: false };
    el.scrollIntoView({ block: 'center' });
    el.click();
    return { ok: true };
  }

  function pageState() {
    const rows = deepQueryAll(document, ROW_SELECTOR).slice(0, 200).map(deepText).filter(Boolean);
    const links = deepQueryAll(document, LINK_SELECTOR)
      .map((el) => el.getAttribute('href'))
      .join('|');
    const agreements = scanAgreementTable({ register: false }).length;
    return { signature: `${links}#${rows.join('\n')}`, rows: rows.length, agreements };
  }

  function signature() {
    return pageState().signature;
  }

  globalThis.__vcAgreementExtractor = {
    scan,
    clickItem,
    goNextPage,
    signature,
    pageState,
    modalState,
    clickPrint,
    printTarget,
    closeModal,
    deepQueryAll,
  };
})();
