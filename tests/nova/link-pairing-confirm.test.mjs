import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = name => fs.readFileSync(new URL('../../site/jacocode.com/public/link/' + name, import.meta.url), 'utf8');

// A small stand-in for the page: only what connect.js touches when a valid code is in the address.
async function openPage() {
  const elements = new Map();
  const element = () => ({ hidden: false, disabled: false, checked: false, textContent: '', dataset: {}, listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; }, append() {} });
  for (const [, id] of read('connect.html').matchAll(/\sid="([^"]+)"/g)) elements.set(id, element());
  elements.get('authorize').disabled = true;
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => url.endsWith('/terms') ? { accepted: true } : { email: 'a@example.test' } };
  };
  const document = { documentElement: {}, getElementById: id => elements.get(id), querySelectorAll: () => [], createElement: element };
  new Function('document', 'location', 'fetch', 'navigator', 'globalThis', read('connect.js'))(
    document, { search: '?code=' + 'c'.repeat(24) }, fetch, { language: 'en' }, {});
  await new Promise(resolve => setImmediate(resolve));
  return { $: id => elements.get(id), calls };
}

test('a computer cannot be approved until the person confirms they started the pairing', async () => {
  const { $, calls } = await openPage();
  assert.ok(calls.includes('/link/v1/terms'), 'the page loaded the account');
  assert.equal($('authorize').disabled, true, 'a sent link must not be approvable with one click');
  $('confirm').checked = true; $('confirm').listeners.change();
  assert.equal($('authorize').disabled, false);
  $('confirm').checked = false; $('confirm').listeners.change();
  assert.equal($('authorize').disabled, true);
});
