import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { guideState } from '../../site/jacocode.com/public/link/guide-state.mjs';

const dir = 'site/jacocode.com/public/link/';
const pc = online => ({ label: 'PC', online });

test('the guide shows the first step the account has not confirmed', () => {
  assert.equal(guideState({ signedIn: false, hosts: null }).now, 'signin');
  assert.equal(guideState({ signedIn: true, hosts: [] }).now, 'install');
  assert.equal(guideState({ signedIn: true, hosts: [], pending: 1 }).now, 'approve');
  assert.equal(guideState({ signedIn: true, hosts: [], installed: true }).now, 'approve');
  assert.equal(guideState({ signedIn: true, hosts: [], installed: true }).done.approve, false);
  assert.equal(guideState({ signedIn: true, hosts: [pc(true)] }).now, 'chat');
  assert.equal(guideState({ signedIn: true, hosts: [pc(true)], chats: 1 }).now, null);
});

test('a computer that is off is never shown as connected, and signing out clears every step', () => {
  const off = guideState({ signedIn: true, hosts: [pc(false)], chats: 1 });
  assert.equal(off.done.approve, false);
  assert.equal(off.now, 'approve');
  assert.deepEqual(Object.values(guideState({ signedIn: false, hosts: [pc(true)], pending: 1, chats: 1 }).done), [false, false, false, false]);
});

test('every Link page has the same name in its header, loads files that exist, and keeps scripts and styles in files', () => {
  for (const page of ['live', 'install', 'assistants', 'health', 'terms', 'connect', 'remote']) {
    const html = readFileSync(`${dir}${page}.html`, 'utf8');
    assert.match(html, /jaco-logo-wide\.png" alt="JACO IDE/, page);
    assert.doesNotMatch(html, / style="|<script>|<style/, page);
    for (const [, file] of html.matchAll(/(?:href|src)="\/link\/([\w.-]+\.(?:css|js|mjs|svg))"/g)) assert.ok(readdirSync(dir).includes(file), `${page}: ${file}`);
  }
});

test('signing in from a Link page returns to that page', async () => {
  const { safeAuthReturn } = await import('../../site/jacocode.com/auth.mjs');
  for (const page of ['install', 'assistants', 'health', 'terms', 'connect', 'remote']) assert.equal(safeAuthReturn(`/link/${page}.html`), `/link/${page}.html`);
  assert.equal(safeAuthReturn('/link/unknown.html'), '/');
});
