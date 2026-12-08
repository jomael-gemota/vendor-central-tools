import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const hookSource = readFileSync(new URL('../src/content/api-hook.js', import.meta.url), 'utf8');

function load() {
  const dom = new JSDOM('<body></body>', {
    url: 'https://vendorcentral.amazon.com/retail-analytics/dashboard/inventory',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  const calls = [];
  window.Headers = Headers;
  window.Request = Request;
  window.fetch = (input, init) => {
    calls.push({ input, init });
    return Promise.resolve('response');
  };
  window.eval(hookSource);
  return { window, hook: window.__vcaeApiHook, calls };
}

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
