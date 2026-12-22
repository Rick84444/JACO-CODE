// Desktop init truth (c-6608ec46): a dead or slow backend must end in an exact cause
// with one retry, never in silent "Connecting to Aura\u2026" beside "Aura \u00b7 Redo".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DESKTOP_INIT_TIMEOUT_MS, desktopInitView, runDesktopInit } from '../../runtime/src/lib/desktopInit.mjs';

const read = rel => fs.readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');

test('negative: a backend that never answers times out into error + retry, never silence', async () => {
  const result = await runDesktopInit(() => new Promise(() => {}), { timeoutMs: 20 });
  assert.equal(result.state, 'error');
  assert.equal(result.code, 'DESKTOP_INIT_TIMEOUT');
  assert.match(result.cause, /inget svar inom 20 ms/);
  const view = desktopInitView(result.state, result.cause);
  assert.equal(view.showRetry, true);
  assert.equal(view.controlsDisabled, true);
  assert.equal(view.auraLabel, 'Aura \u00b7 Fel');
  assert.doesNotMatch(view.statusText, /Connecting/);
  assert.ok(view.explanation.length > 0);
});

test('negative: a failing backend keeps its exact cause', async () => {
  const result = await runDesktopInit(async () => { throw new Error('GET /api/aura/model svarade HTTP 500'); });
  assert.equal(result.state, 'error');
  assert.match(result.cause, /HTTP 500/);
  assert.equal(desktopInitView(result.state, result.cause).showRetry, true);
});

test('connecting never claims ready, and ready re-enables controls', async () => {
  const connecting = desktopInitView('connecting');
  assert.equal(connecting.auraLabel, 'Aura \u00b7 Ansluter\u2026');
  assert.equal(connecting.controlsDisabled, true);
  assert.ok(connecting.explanation.length > 0);
  const result = await runDesktopInit(async () => 'ok');
  assert.equal(result.state, 'ready');
  const ready = desktopInitView('ready');
  assert.equal(ready.auraLabel, 'Aura \u00b7 Redo');
  assert.equal(ready.controlsDisabled, false);
  assert.equal(ready.showRetry, false);
  assert.ok(DESKTOP_INIT_TIMEOUT_MS >= 1000 && DESKTOP_INIT_TIMEOUT_MS <= 15000);
});

test('the page starts connecting (not Redo) and the guard watchdog owns a dead start', () => {
  const html = read('runtime/operator-stage/index.html');
  assert.match(html, /id="auraCameraStatus" role="status">Aura \u00b7 Ansluter\u2026</);
  assert.doesNotMatch(html, /id="auraCameraStatus"[^>]*>Aura \u00b7 Redo</);
  assert.match(html, /id="initBanner" role="alert" hidden/);
  assert.match(html, /id="initRetry">F\u00f6rs\u00f6k igen</);
  assert.ok(html.indexOf('/init-guard.js') < html.indexOf('id="stageScript"'), 'guard loads before the stage module');
  const guard = read('runtime/operator-stage/initGuard.js');
  assert.match(guard, /TIMEOUT_MS = 12000/);
  assert.match(guard, /location\.reload\(\)/);
  assert.match(guard, /initDisabled/);
  const stage = read('runtime/operator-stage/stage.js');
  assert.match(stage, /runDesktopInit/);
  assert.match(stage, /AbortSignal\.timeout\(DESKTOP_INIT_TIMEOUT_MS\)/);
  assert.match(stage, /header\(\{init:true\}\)/);
  assert.match(stage, /__jacoDesktopRetry/);
  assert.match(read('runtime/operator-stage/assets.mjs'), /desktopInit\.mjs/);
  assert.match(read('runtime/operator-stage/assets.mjs'), /init-guard\.js/);
  assert.match(read('runtime/scripts/build-operator-stage.mjs'), /init-guard\.js/);
  assert.match(read('runtime/operator-stage/stage.css'), /\.init-banner/);
  assert.match(read('runtime/server.ts'), /'\/init-guard\.js'/);
});
