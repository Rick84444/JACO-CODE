import test from 'node:test';
import assert from 'node:assert/strict';
import { projectTerminalWindows, narrateCommand, nextTerminalTick } from './auraTerminalWindows.mjs';
const T0 = Date.parse('2026-12-13T12:00:00Z');
const ev = (id, phase, extra = {}, at = T0) => ({ id: `${id}-${phase}`, seq: 1, at: new Date(at).toISOString(), missionId: 'm', actionId: id,
  terminal: { command: 'npm test', phase, ...extra } });
test('a running step opens a window', () => {
  const w = projectTerminalWindows([ev('a', 'started')], { now: T0 + 100 });
  assert.equal(w.length, 1); assert.equal(w[0].phase, 'running');
});
test('success lingers, then closes itself', () => {
  const e = [ev('a', 'finished', { exitCode: 0 })];
  assert.equal(projectTerminalWindows(e, { now: T0 + 100 })[0].phase, 'done');
  assert.equal(projectTerminalWindows(e, { now: T0 + 2600 })[0].phase, 'closing');
  assert.equal(projectTerminalWindows(e, { now: T0 + 5000 }).length, 0);
});
test('failure stays until dismissed', () => {
  const e = [ev('a', 'finished', { exitCode: 1 })];
  assert.equal(projectTerminalWindows(e, { now: T0 + 60000 })[0].phase, 'failed');
  const id = projectTerminalWindows(e, { now: T0 })[0].id;
  assert.equal(projectTerminalWindows(e, { now: T0 + 60000, dismissed: new Set([id]) }).length, 0);
});
test('pinned success stays open', () => {
  const e = [ev('a', 'finished', { exitCode: 0 })];
  const id = projectTerminalWindows(e, { now: T0 })[0].id;
  assert.equal(projectTerminalWindows(e, { now: T0 + 60000, pinned: new Set([id]) })[0].phase, 'done');
});
test('at most four windows and narration names the shell', () => {
  const e = ['a', 'b', 'c', 'd', 'e'].map(id => ev(id, 'started'));
  assert.equal(projectTerminalWindows(e, { now: T0 }).length, 4);
  assert.equal(narrateCommand('Get-Process | Select -First 3'), 'Opening PowerShell, running Get-Process | Select -First 3');
  assert.equal(narrateCommand('node server.js'), 'Opening a terminal, running node server.js');
  assert.equal(narrateCommand(''), null);
});
test('next tick is scheduled only for finished steps', () => {
  assert.equal(nextTerminalTick([ev('a', 'started')], { now: T0 }), null);
  assert.ok(nextTerminalTick([ev('a', 'finished', { exitCode: 0 })], { now: T0 + 100 }) > 0);
});
test('a step without a command opens no window', () => {
  assert.equal(projectTerminalWindows([ev('a', 'started', { command: '' })], { now: T0 }).length, 0);
});
