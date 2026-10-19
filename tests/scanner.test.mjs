import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const scannerSource = readFileSync(new URL('../src/content/scanner.js', import.meta.url), 'utf8');

function load(html, url = 'https://vendorcentral.amazon.com/vcnext/finance') {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const { window } = dom;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  return window;
}

function inject(window) {
  window.eval(scannerSource);
  const api = window.__vcAgreementExtractor;
  const plain = (fn) => (...args) => JSON.parse(JSON.stringify(fn(...args)));
  return {
    raw: api,
    scan: plain(api.scan),
    clickItem: plain(api.clickItem),
    goNextPage: plain(api.goNextPage),
    modalState: plain(api.modalState),
    clickPrint: plain(api.clickPrint),
    closeModal: plain(api.closeModal),
    pageState: plain(api.pageState),
  };
}

function addShadowLink(window, parent, href, label) {
  const host = window.document.createElement('kat-link');
  host.setAttribute('href', href);
  host.setAttribute('label', label);
  const a = window.document.createElement('a');
  a.href = href;
  a.textContent = label;
  host.attachShadow({ mode: 'open' }).append(a);
  parent.append(host);
  return host;
}

const TABLE = `
  <nav><a href="/vcnext/finance">Payments</a><a href="/vcnext/finance#agreements">Agreements</a><a href="/help">Help</a></nav>
  <button>Export to CSV</button>
  <table><tbody>
    <tr><td>AGR-1</td><td>Co-op Agreement</td><td>Active</td><td><a href="/files/AGR-1.pdf">Download PDF</a></td></tr>
    <tr><td>AGR-2</td><td>Freight Terms</td><td>Active</td><td id="shadow-cell"></td></tr>
    <tr><td>AGR-3</td><td>Damage Allowance</td><td>Expired</td><td><button id="btn3">Download</button></td></tr>
  </tbody></table>`;

test('finds PDF links, shadow DOM links and download buttons, ignoring nav and CSV export', () => {
  const window = load(TABLE);
  addShadowLink(window, window.document.getElementById('shadow-cell'), '/api/agreements/AGR-2/document?format=pdf', 'View agreement');
  const { items } = inject(window).scan();

  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((i) => [i.kind, i.name]),
    [
      ['link', 'AGR-1 - Co-op Agreement - Active'],
      ['link', 'AGR-2 - Freight Terms - Active'],
      ['click', 'AGR-3 - Damage Allowance - Expired'],
    ],
  );
  assert.equal(items[0].url, 'https://vendorcentral.amazon.com/files/AGR-1.pdf');
  assert.equal(items[1].url, 'https://vendorcentral.amazon.com/api/agreements/AGR-2/document?format=pdf');
});

test('de-duplicates repeated URLs', () => {
  const window = load('<a href="/a.pdf">Agreement A</a><a href="/a.pdf">PDF</a>');
  const { items } = inject(window).scan();
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'Agreement A');
});

test('falls back to the URL file name when there is no row or useful label', () => {
  const window = load('<a href="/docs/Master-Vendor-Agreement.pdf">PDF</a>');
  const { items } = inject(window).scan();
  assert.equal(items[0].name, 'Master-Vendor-Agreement');
});

test('custom selector forces matches and can replace auto-detection', () => {
  const window = load('<span class="doc" data-x="1">AGR-9</span><a href="/x.pdf">Download</a>');
  const api = inject(window);
  const only = api.scan({ customSelector: '.doc', customOnly: true }).items;
  assert.equal(only.length, 1);
  assert.equal(only[0].kind, 'click');

  const both = api.scan({ customSelector: '.doc' }).items;
  assert.equal(both.length, 2);
});

test('reports an invalid custom selector', () => {
  const window = load('<a href="/x.pdf">Download</a>');
  const res = inject(window).scan({ customSelector: 'a[' });
  assert.match(res.error, /Invalid CSS selector/);
});

test('clickItem clicks the registered element (inner shadow button for hosts)', () => {
  const window = load(TABLE);
  const api = inject(window);
  let clicked = 0;
  window.document.getElementById('btn3').addEventListener('click', () => clicked++);
  const item = api.scan().items.find((i) => i.kind === 'click');
  assert.deepEqual(api.clickItem(item.id), { ok: true });
  assert.equal(clicked, 1);
  assert.equal(api.clickItem('missing').ok, false);
});

test('goNextPage clicks an enabled Next control and skips disabled ones', () => {
  const window = load('<div class="pagination"><button aria-label="Next page" id="n">›</button></div>');
  const api = inject(window);
  let clicked = 0;
  const next = window.document.getElementById('n');
  next.addEventListener('click', () => clicked++);
  assert.equal(api.goNextPage().ok, true);
  assert.equal(clicked, 1);
  next.disabled = true;
  assert.equal(api.goNextPage().ok, false);
});

test('does not repeat a label that appears in both attributes and text', () => {
  const window = load('<table><tr><td>AGR-7</td><td id="c"></td></tr></table>');
  const host = window.document.createElement('kat-button');
  host.setAttribute('label', 'Download');
  const inner = window.document.createElement('button');
  inner.textContent = 'Download';
  host.attachShadow({ mode: 'open' }).append(inner);
  window.document.getElementById('c').append(host);
  const [item] = inject(window).scan().items;
  assert.equal(item.label, 'Download');
  assert.equal(item.name, 'AGR-7');
});

const AGREEMENTS = `
  <a href="/vcnext/finance#agreements">Agreements</a>
  <table>
    <thead><tr><th>Title</th><th>Agreement ID</th><th>Related Agreement ID</th><th>Effective date</th><th>Status</th></tr></thead>
    <tbody>
      <tr><td><a href="#" class="a-link-normal">Halloween US Kitchen LENK9 USD</a></td><td>114968885</td><td></td><td>Oct 17, 2026</td><td>Accepted</td></tr>
      <tr><td><a href="#" class="a-link-normal">PBDD Batch 2 US Kitchen</a></td><td>114490565</td><td>114968885</td><td>Oct 6, 2026</td><td>Accepted</td></tr>
      <tr><td colspan="5">Loading…</td></tr>
    </tbody>
  </table>
  <div id="modal" class="a-modal-scroller" hidden>
    <div class="a-popover-modal" role="dialog">
      <button class="a-button-close" data-action="a-popover-close" aria-label="Close">×</button>
      <div>Agreement body</div>
      <span class="a-button"><span class="a-button-inner"><input class="a-button-input" type="submit" id="print-input"><span class="a-button-text">Print</span></span></span>
    </div>
  </div>`;

function withLayout(window) {
  window.Element.prototype.getBoundingClientRect = function rect() {
    const hidden = this.closest('[hidden]');
    const size = hidden ? 0 : 200;
    return { left: 0, top: 0, width: size, height: size, right: size, bottom: size, x: 0, y: 0 };
  };
  return window;
}

test('turns the Agreements table into one print item per row, named by ID and title', () => {
  const window = load(AGREEMENTS);
  const { items, mode } = inject(window).scan();
  assert.equal(mode, 'print');
  assert.deepEqual(
    items.map((i) => [i.kind, i.name, i.agreementId]),
    [
      ['print', '114968885 - Halloween US Kitchen LENK9 USD', '114968885'],
      ['print', '114490565 - PBDD Batch 2 US Kitchen', '114490565'],
    ],
  );
  assert.match(items[1].context, /Oct 6, 2026/);
});

test('finds the Print button in the open agreement window and closes it', () => {
  const window = withLayout(load(AGREEMENTS));
  const api = inject(window);
  const modal = window.document.getElementById('modal');
  assert.equal(api.modalState().inModal, false);

  modal.hidden = false;
  const state = api.modalState();
  assert.equal(state.inModal, true);
  assert.equal(state.hasPrint, true);

  let printed = 0;
  window.document.getElementById('print-input').addEventListener('click', () => printed++);
  assert.equal(api.clickPrint().ok, true);
  assert.equal(printed, 1);

  window.document.querySelector('.a-button-close').addEventListener('click', () => (modal.hidden = true));
  assert.equal(api.closeModal().method, 'button');
  assert.equal(api.modalState().inModal, false);
});

test('recognises Amazon-style "Next →" pagination and stops when it is disabled', () => {
  const pager = (last) => `<ul class="a-pagination"><li class="a-selected">1</li>
    ${last ? '<li class="a-disabled a-last">Next<span class="a-letter-space"></span>→</li>' : '<li class="a-last"><a href="#" id="n">Next<span class="a-letter-space"></span>→</a></li>'}</ul>`;
  const api = inject(load(pager(false)));
  assert.equal(api.goNextPage().ok, true);
  assert.equal(inject(load(pager(true))).goNextPage().ok, false);
});

test('page state counts agreement rows without registering them', () => {
  const api = inject(load(AGREEMENTS));
  const state = api.pageState();
  assert.equal(state.agreements, 2);
  assert.equal(state.agreementKey, '114968885|114490565');
});

test('clicks the Next control next to the Agreements table, not an unrelated one earlier on the page', () => {
  const window = load(`
    <div class="carousel"><button id="promo-next">Next</button></div>
    <section id="agreements">${AGREEMENTS}
      <ul class="a-pagination"><li class="a-selected">1</li><li class="a-last"><a href="#" id="table-next">Next→</a></li></ul>
    </section>`);
  const clicked = [];
  for (const id of ['promo-next', 'table-next']) {
    window.document.getElementById(id).addEventListener('click', () => clicked.push(id));
  }
  const result = inject(window).goNextPage();
  assert.equal(result.ok, true);
  assert.deepEqual(clicked, ['table-next']);
  assert.match(result.description, /Next/);
});

test('prefers the pager after the table when an unrelated Next shares the same container', () => {
  const window = load(`<main>
    <div class="banner"><span>Tip 1 of 3</span><button id="tip-next">Next</button></div>
    ${AGREEMENTS}
    <ul class="a-pagination"><li class="a-selected">1</li><li class="a-last"><a href="#" id="table-next">Next→</a></li></ul>
  </main>`);
  const clicked = [];
  for (const id of ['tip-next', 'table-next']) {
    window.document.getElementById(id).addEventListener('click', () => clicked.push(id));
  }
  inject(window).goNextPage();
  assert.deepEqual(clicked, ['table-next']);
});

test('treats a pager with a disabled Next as the last page even if another Next is enabled', () => {
  const window = load(`<main>
    <div class="banner"><button id="tip-next">Next</button></div>
    ${AGREEMENTS}
    <ul class="a-pagination"><li class="a-selected">3</li><li class="a-disabled a-last">Next→</li></ul>
  </main>`);
  let clicked = 0;
  window.document.getElementById('tip-next').addEventListener('click', () => clicked++);
  assert.equal(inject(window).goNextPage().ok, false);
  assert.equal(clicked, 0);
});

test('clicks a title by its Agreement ID after the table is redrawn', () => {
  const window = load(AGREEMENTS);
  const api = inject(window);
  const [, second] = api.scan().items;
  const tbody = window.document.querySelector('tbody');
  tbody.replaceChildren(...[...tbody.children].map((tr) => tr.cloneNode(true)));
  let clicked = '';
  window.document.querySelectorAll('tbody a').forEach((a) =>
    a.addEventListener('click', () => (clicked = a.textContent)),
  );
  assert.equal(api.clickItem(second.id).ok, false);
  assert.equal(api.clickItem(second.id, second.agreementId).ok, true);
  assert.equal(clicked, 'PBDD Batch 2 US Kitchen');
  assert.equal(api.clickItem(second.id, '999').missing, true);
});

test('falls back to the next page number when the pager has no Next control', () => {
  const window = load(`<section>${AGREEMENTS}
    <nav class="pagination"><a href="#" aria-current="page">1</a><a href="#" id="p2">2</a><a href="#">3</a></nav></section>`);
  let clicked = 0;
  window.document.getElementById('p2').addEventListener('click', () => clicked++);
  assert.equal(inject(window).goNextPage().ok, true);
  assert.equal(clicked, 1);
});

test('clicks a Katal-style chevron inside a pagination shadow root', () => {
  const window = load(`<section id="s">${AGREEMENTS}</section>`);
  const host = window.document.createElement('kat-pagination');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<span part="pagination-nav-left" class="nav">‹</span><span part="pagination-nav-right" class="nav" id="right"></span>';
  window.document.getElementById('s').append(host);
  let clicked = 0;
  root.getElementById('right').addEventListener('click', () => clicked++);
  assert.equal(inject(window).goNextPage().ok, true);
  assert.equal(clicked, 1);
});

test('never offers Accept/Sign controls, Action Center cards or footer links', () => {
  const window = load(`
    <div class="action-center-category"><div data-testid="action-card" class="action-card" role="button"
      aria-label="Review Co-op agreements">Review Co-op agreements <b>2</b> agreements await acceptance</div></div>
    <table><tr><td>Co-op 2026</td><td><button>Accept agreement</button> <button>Sign agreement</button>
      <a href="#">View agreement</a></td></tr></table>
    <div id="sc-footer-container"><a href="https://d437nepi28pn7.cloudfront.net/EN/legal/terms.pdf">Site Terms</a></div>`);
  const labels = inject(window).scan().items.map((i) => i.label);
  assert.deepEqual(labels, ['View agreement']);
});

test('recognises Contract Title / Contract Number columns', () => {
  const window = load(`<table>
    <tr><th>Contract Title</th><th>Contract Number</th><th>Status</th></tr>
    <tr><td><a href="#">CA Co-op 2026</a></td><td>CA-1001</td><td>Active</td></tr></table>`);
  const { items, mode } = inject(window).scan();
  assert.equal(mode, 'print');
  assert.deepEqual(items.map((i) => i.name), ['CA-1001 - CA Co-op 2026']);
});

// Shape of the legacy contracts page that Canada accounts load in a frame:
// hyphenated headers, hidden tabs that keep their tables, an AUI pager template.
const CANADA = (activeTab) => {
  const table = (rows) => `<table class="a-bordered mt-table"><tbody>
    <tr id="head-row" class="mt-head"><th><a href="javascript:void(0)" class="mt-sort-link"> Title </a></th>
      <th>Agreement-ID</th><th>Related Agreement-ID</th><th>Effective-date</th></tr>
    ${rows.map(([id, title]) => `<tr class="mt-row"><td><span class="a-declarative" data-action="view-completed-agreement">
      <a class="a-link-normal" href="#">${title}</a></span></td><td>${id}</td><td></td><td>Nov 19, 2026</td></tr>`).join('')}
    </tbody></table>`;
  const pager = (id) => `<div class="mt-foot"><ul class="a-pagination">
    <li class="a-selected"><a href="javascript:;" aria-current="page">1</a></li>
    <li id="${id}-next" class="a-normal"><a href="javascript:;" id="${id}-next-a">Next<span class="a-letter-space"></span>→</a></li></ul></div>`;
  const tab = (name, rows) => `<div class="vft-tab-content${activeTab === name ? '' : ' aok-hidden'}" role="tabpanel"
    aria-hidden="${activeTab !== name}"><div>${table(rows)}</div>${pager(name)}</div>`;
  return `<div class="melodic-templates aok-hidden"><ul class="a-pagination"><li class="a-last"><a href="#next" id="tpl-next">Next→</a></li></ul></div>
    ${tab('coop', [['114845765', 'CA Kitchen LENQ7 CAD'], ['115070995', 'Born to Run Retention Fee']])}
    ${tab('scs', [['200000001', 'Purchasing terms 2026']])}`;
};

test('detects the Canada contracts table with hyphenated headers and clicks its own Next', () => {
  const window = load(CANADA('coop'), 'https://vendorcentral.amazon.com/gp/vendor/members/contracts/start');
  const api = inject(window);
  const { items, mode } = api.scan();
  assert.equal(mode, 'print');
  assert.deepEqual(items.map((i) => i.name), ['114845765 - CA Kitchen LENQ7 CAD', '115070995 - Born to Run Retention Fee']);
  const clicked = [];
  for (const id of ['tpl-next', 'coop-next-a', 'scs-next-a']) {
    window.document.getElementById(id).addEventListener('click', () => clicked.push(id));
  }
  api.goNextPage();
  assert.deepEqual(clicked, ['coop-next-a']);
});

test('uses the visible tab when another tab keeps its table in the page', () => {
  const api = inject(load(CANADA('scs')));
  assert.deepEqual(api.scan().items.map((i) => i.agreementId), ['200000001']);
});

const PAGER = (current, shown, last) => `<section>${AGREEMENTS}
  <div class="aok-hidden"><ul class="a-pagination"><li class="a-selected"><a href="#">9</a></li></ul></div>
  <ul class="a-pagination">
    <li class="${current === 1 ? 'a-disabled' : 'a-normal'}">${current === 1 ? '← Previous' : '<a href="javascript:;" id="prev">← Previous</a>'}</li>
    ${shown.map((n) => (n === current
      ? `<li class="a-selected"><a href="javascript:;" aria-current="page">${n}</a></li>`
      : n === '..' ? '<li class="a-disabled">..</li>' : `<li class="a-normal"><a href="javascript:;" id="p${n}">${n}</a></li>`)).join('')}
    <li class="${current === last ? 'a-disabled' : 'a-normal'}">${current === last ? 'Next →' : '<a href="javascript:;" id="next">Next →</a>'}</li>
  </ul></section>`;

function clicksOn(window) {
  const clicked = [];
  window.document.querySelectorAll('a[id]').forEach((a) => a.addEventListener('click', () => clicked.push(a.id)));
  return clicked;
}

test('reads the current page number from the table pager, ignoring hidden copies', () => {
  const api = inject(load(PAGER(3, [1, 2, 3, 4, '..', 44], 44)));
  assert.equal(api.raw.currentPage(), 3);
  assert.equal(api.pageState().pageNumber, 3);
});

test('steps towards a start page through the closest shown page number', () => {
  const window = load(PAGER(1, [1, 2, 3, '..', 44], 44));
  const clicked = clicksOn(window);
  const api = inject(window);
  assert.equal(api.raw.clickPageStep(3).description, 'page 3');
  assert.equal(api.raw.clickPageStep(40).description, 'page 44');
  assert.deepEqual(clicked, ['p3', 'p44']);
});

test('uses Next or Previous when no shown number is closer, and stops at the end', () => {
  const window = load(PAGER(3, [1, 2, 3, 4, '..', 44], 44));
  const clicked = clicksOn(window);
  const api = inject(window);
  assert.equal(api.raw.clickPageStep(3).done, true);
  window.document.getElementById('p4').remove();
  window.document.getElementById('p44').remove();
  assert.equal(api.raw.clickPageStep(20).description, 'Next');
  window.document.getElementById('p2').remove();
  window.document.getElementById('p1').remove();
  assert.equal(api.raw.clickPageStep(1).description, 'Previous');
  assert.deepEqual(clicked, ['next', 'prev']);

  const end = inject(load(PAGER(44, [1, '..', 43, 44], 44)));
  assert.deepEqual(JSON.parse(JSON.stringify(end.raw.clickPageStep(50))), {
    ok: false,
    error: 'out-of-range',
    current: 44,
  });
});

test('injecting twice keeps a single instance', () => {
  const window = load(TABLE);
  const first = inject(window);
  assert.equal(inject(window).raw, first.raw);
});
