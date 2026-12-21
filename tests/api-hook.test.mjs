import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const hookSource = readFileSync(new URL('../src/content/api-hook.js', import.meta.url), 'utf8');

function load(respond = () => Promise.resolve('response'), url = 'https://vendorcentral.amazon.com/retail-analytics/dashboard/inventory') {
  const dom = new JSDOM('<body></body>', {
    url,
    runScripts: 'outside-only',
  });
  const { window } = dom;
  const calls = [];
  window.Headers = Headers;
  window.Request = Request;
  window.fetch = (input, init) => {
    calls.push({ input, init });
    return respond();
  };
  const nativeFetch = window.fetch;
  const nativeOpen = window.XMLHttpRequest.prototype.open;
  window.eval(hookSource);
  return { window, hook: window.__vcaeApiHook, calls, nativeFetch, nativeOpen };
}

test('pages that make no recorded calls keep the native fetch and XHR', () => {
  const po = 'https://vendorcentral.amazon.com/po/vendor/members/po-mgmt/managepos?tabId=all';
  const { window, hook, nativeFetch, nativeOpen } = load(undefined, po);
  assert.equal(window.fetch, nativeFetch);
  assert.equal(window.XMLHttpRequest.prototype.open, nativeOpen);
  assert.deepEqual({ ...hook.snapshotFor('/disputes/api/').headers }, {});
  assert.notEqual(load(undefined, 'https://vendorcentral.amazon.com/disputes/manage-disputes').window.fetch, nativeFetch);
});

test('records headers and body of the page’s Retail Analytics fetch calls and passes them through', async () => {
  const { window, hook, calls } = load();
  const body = '{"pageSize":10}';
  const res = await window.fetch('/api/retail-analytics/v1/list-report-download-workflows', {
    method: 'POST',
    headers: { 'anti-csrftoken-a2z': 'token-1', 'Content-Type': 'application/json' },
    body,
  });
  assert.equal(res, 'response');
  assert.equal(calls.length, 1);
  const { headers, bodies } = hook.snapshot();
  assert.deepEqual({ ...headers }, { 'anti-csrftoken-a2z': 'token-1' });
  assert.equal(bodies['/api/retail-analytics/v1/list-report-download-workflows'], body);
});

test('records Disputes calls separately from Retail Analytics', async () => {
  const { window, hook } = load();
  const body = '{"pageNumber":1,"marketplace":"CA","vendorGroupId":9}';
  await window.fetch('/disputes/api/listDisputes', { method: 'POST', headers: { 'x-a': '1' }, body });
  assert.deepEqual({ ...hook.snapshot().headers }, {});
  const disputes = hook.snapshotFor('/disputes/api/');
  assert.deepEqual({ ...disputes.headers }, { 'x-a': '1' });
  assert.equal(disputes.bodies['/disputes/api/listDisputes'], body);
  assert.deepEqual({ ...hook.snapshotFor('/unknown/').headers }, {});
});

test('ignores other endpoints and other origins', async () => {
  const { window, hook } = load();
  await window.fetch('/api/other', { headers: { 'x-a': '1' } });
  await window.fetch('https://example.com/api/retail-analytics/v1/x', { headers: { 'x-b': '1' } });
  assert.deepEqual({ ...hook.snapshot().headers }, {});
});

test('a failed page fetch still rejects for the page but is not reported as unhandled', async () => {
  const { window } = load(() => Promise.reject(new TypeError('Failed to fetch')));
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    window.fetch('/po-api/beacon');
    await assert.rejects(window.fetch('/po-api/other'), /Failed to fetch/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('records headers set on XMLHttpRequest calls', () => {
  const { window, hook } = load();
  const xhr = new window.XMLHttpRequest();
  xhr.open('POST', 'https://vendorcentral.amazon.com/api/retail-analytics/v1/request-report-download');
  xhr.setRequestHeader('anti-csrftoken-a2z', 'token-2');
  try {
    xhr.send('{}');
  } catch {
    // jsdom has no network; only the recording matters.
  }
  xhr.abort();
  assert.equal(hook.snapshot().headers['anti-csrftoken-a2z'], 'token-2');
});

test('installs once and cannot be overwritten by the page', () => {
  const { window, hook } = load();
  window.eval(hookSource);
  assert.throws(() => {
    window.__vcaeApiHook = null;
  }, TypeError);
  assert.equal(window.__vcaeApiHook, hook);
});
