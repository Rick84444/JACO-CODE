import assert from 'node:assert/strict';
import test from 'node:test';
import { projectStartupChecklist } from '../../runtime/src/server/connected/startupChecklist.mjs';
test('local READY is not connected Link and private fields never leave the projection', () => {
  const report = projectStartupChecklist({ schema: 'jaco.local-startup/v1', state: 'READY', observedAt: '2026-12-14T12:00:00Z', services: [{id:'runtime',state:'READY',url:'PRIVATE'}, {id:'workplace',state:'FAILED'}, {id:'PRIVATE',state:'READY'}] }, {state:'NOT_PAIRED', pairing:'PRIVATE'});
  assert.equal(report.launcher.state, 'READY');
  assert.equal(report.link.state, 'NOT_PAIRED');
  assert.deepEqual(report.launcher.services, [{id:'workplace',state:'FAILED'},{id:'runtime',state:'READY'}]);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});
test('unreadable launcher evidence does not erase live Link, and disabled overrides stale connection', () => {
  assert.equal(projectStartupChecklist(null, {state:'CONNECTED'}).launcher.state, 'UNKNOWN');
  assert.equal(projectStartupChecklist(null, {state:'CONNECTED'}).link.state, 'CONNECTED');
  assert.equal(projectStartupChecklist(null, {state:'CONNECTED'}, true).link.state, 'DISABLED');
  assert.equal(projectStartupChecklist(null, null).link.state, 'UNAVAILABLE');
});

test('startup route is local-only, no-store and the Desktop uses read-only refresh', async () => {
  const { readFile } = await import('node:fs/promises');
  const server = await readFile(new URL('../../runtime/server.ts', import.meta.url), 'utf8');
  const view = await readFile(new URL('../../runtime/src/components/JacoStartupChecklist.tsx', import.meta.url), 'utf8');
  assert.match(server, /app\.get\('\/api\/aura\/workbench\/startup-checklist', requireLocalUiSameOrigin/);
  assert.match(server, /res\.setHeader\('Cache-Control', 'private, no-store'\);\s+res\.json\(await readStartupChecklist/);
  assert.match(view, /'_?\/api\/aura\/workbench\/startup-checklist'/);
  assert.doesNotMatch(view, /method:\s*['"]POST|\/link\/start|\/link\/stop/);
});
