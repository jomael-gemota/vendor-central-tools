import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const hookSource = readFileSync(new URL('../src/content/print-hook.js', import.meta.url), 'utf8');

function load() {
  const dom = new JSDOM('<body></body>', { url: 'https://vendorcentral.amazon.com/vcnext/finance', runScripts: 'outside-only' });
  const { window } = dom;
  let nativePrints = 0;
  window.print = () => nativePrints++;
  const opened = [];
  window.open = () => {
    const popup = { print: () => nativePrints++, document: window.document };
    opened.push(popup);
    return popup;
  };
  window.eval(hookSource);
  return { window, hook: window.__vcaePrintHook, opened, nativePrints: () => nativePrints };
}

test('passes print() through while unarmed', () => {
  const { window, hook, nativePrints } = load();
  window.print();
  assert.equal(nativePrints(), 1);
  assert.equal(hook.caught(), '');
});

test('records print() instead of opening the dialog while armed', () => {
  const { window, hook, nativePrints } = load();
  hook.arm(true);
  window.print();
  assert.equal(nativePrints(), 0);
  assert.equal(hook.caught().kind, 'top');
  hook.arm(false);
  assert.equal(hook.caught(), '');
});

test('also intercepts print() on windows opened while armed, even via a saved open()', () => {
  const { window, hook, opened, nativePrints } = load();
  const savedOpen = window.open;
  hook.arm(true);
  const popup = savedOpen('', '_blank');
  popup.print();
  assert.equal(opened.length, 1);
  assert.equal(nativePrints(), 0);
  assert.equal(hook.caught().kind, 'popup');
});

test('installs once and cannot be overwritten by the page', () => {
  const { window, hook } = load();
  window.eval(hookSource);
  assert.throws(() => {
    window.__vcaePrintHook = null;
  }, TypeError);
  assert.equal(window.__vcaePrintHook, hook);
});
