import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createScreenControl } from '../../runtime/src/server/screen/screenControl.mjs';
import { createScreenSession } from '../../runtime/src/server/screen/screenSession.mjs';
import { createLinkWorkspace } from '../../runtime/src/server/connected/linkWorkspace.mjs';
import { desktopGrantRequest } from '../../runtime/src/server/desktop/grantAtStart.mjs';
import { buildOperatorConfirmation, operatorApprovalSnapshot, validateOperatorConfirmation } from '../../runtime/src/lib/operatorApproval.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

const HOUR = 3_600_000, ENV = { JACO_DESKTOP_GRANT_VALUE_SET: '1' };
// Same grant contract as DesktopHandsOffClient: 8-hour ceiling, expired reads as disabled, off clears the programs.
function grantStore() {
  let saved = null;
  return { getGrant: () => saved && (Date.parse(saved.expires_at) <= Date.now() ? { ...saved, enabled: false } : saved),
    configureGrant(input) {
      if (input.enabled === false) return saved = { enabled: false, allowed_processes: [], expires_at: new Date().toISOString() };
      const until = Date.parse(input.expires_at); if (until <= Date.now() || until > Date.now() + 8 * HOUR) throw new Error('GRANT_EXPIRY');
      return saved = { ...input };
    } };
}
function setup(t, env = ENV) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-control-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-21T20:00:00Z') });
  const desktop = grantStore(), first = desktopGrantRequest(env), started = first && desktop.configureGrant(first);
  const control = createScreenControl({ desktop, standing: () => desktopGrantRequest(env), onApproval: () => desktopGrantRequest({ ...env, JACO_DESKTOP_GRANT_AT_START: '1' }), standingExpiry: started?.expires_at || null });
  return { dir, desktop, control, later: ms => t.mock.timers.tick(ms) };
}

test('the standing grant goes on for days without anyone at the computer', t => {
  const s = setup(t);
  for (let i = 0; i < 12; i++) { s.later(8 * HOUR + 1); assert.equal(s.desktop.getGrant().enabled, false); const g = s.control.grant(); assert.equal(g.enabled, true); assert.ok(Date.parse(g.expires_at) - Date.now() <= 8 * HOUR); }
});

test('what the operator turned off or limited by hand is not renewed', t => {
  const off = setup(t); off.desktop.configureGrant({ enabled: false }); off.later(9 * HOUR);
  assert.equal(off.control.grant().enabled, false); assert.equal(off.desktop.getGrant().allowed_processes.length, 0);
  const short = desktopGrantRequest(ENV); short.allowed_processes = ['notepad']; short.expires_at = new Date(Date.now() + HOUR).toISOString();
  off.desktop.configureGrant(short); off.later(2 * HOUR); assert.equal(off.control.grant().enabled, false, 'a one-hour grant ends after one hour');
});

test('one decision on the phone gives control; a no is respected; a request expires', t => {
  const s = setup(t, { ...ENV, JACO_DESKTOP_GRANT_AT_START: '0' });
  assert.equal(s.control.grant(), null); assert.deepEqual(s.control.approvals(), []);
  const asked = s.control.ask('ChatGPT'); assert.equal(s.control.ask('Claude').id, asked.id, 'several chats share one question');
  const [item] = s.control.approvals(); assert.match(item.title, /ChatGPT/);
  assert.equal(operatorApprovalSnapshot([item]).count, 1, 'the phone lists it as a decision');
  assert.equal(permittedRemoteCall('POST', `/api/aura/workbench/approvals/${item.id}/decision`), true, 'the phone may send it');
  assert.ok(validateOperatorConfirmation(buildOperatorConfirmation(item.id, 'approve', true, 'I allow desktop control.'), item.id, 'approve'));
  assert.throws(() => s.control.decide('other', 'approve'), /NOT_PENDING/);
  assert.equal(s.control.decide(asked.id, 'approve').state, 'GRANTED'); assert.equal(s.control.grant().enabled, true); assert.deepEqual(s.control.approvals(), []);
  s.later(9 * HOUR); assert.equal(s.control.grant().enabled, false, 'an approval lasts 8 hours when the standing grant is off');
  const again = s.control.ask('Muse'); s.control.decide(again.id, 'reject'); assert.equal(s.control.ask('Muse').state, 'DECLINED');
  s.later(11 * 60_000); assert.equal(s.control.ask('Muse').state, 'WAITING_FOR_USER'); s.later(16 * 60_000); assert.deepEqual(s.control.approvals(), []);
});

test('chat to phone to action: refused, approved, looked again, done', async t => {
  const s = setup(t, { ...ENV, JACO_DESKTOP_GRANT_AT_START: '0' }); let pressed = 0;
  const window = { hwnd: 7, processId: 70, processName: 'notepad', name: 'Notes' }, root = { children: [{ name: 'Save', controlType: 'Button', enabled: true, patterns: ['Invoke'] }] };
  const screen = createScreenSession({ taskEnabled: () => true, observe: async () => ({ window, root }), listWindows: async () => ({ ok: true, data: { windows: [window] } }), execute: async () => { pressed++; return { success: true, verified: true, after_hash: 'sha256:x' }; }, grant: () => s.control.grant(), frame: () => null, imagesAllowed: () => false, askForControl: label => s.control.ask(label) });
  const project = path.join(s.dir, 'p'); fs.mkdirSync(project);
  const ws = createLinkWorkspace({ file: path.join(s.dir, 'state', 'a.json'), root: () => project, protectedRoots: [path.join(s.dir, 'state')], queue: () => {}, find: () => null, standingAccess: true, screen });
  const act = v => ws.screenAct({ holder: 'a', viewId: v.viewId, element: 1, action: 'click', chat: 'Gemini' });
  const first = await ws.screenSee({ holder: 'a' }); assert.equal(first.control, 'NOT_GRANTED');
  const asked = await act(first); assert.equal(asked.status, 'NEEDS_APPROVAL'); assert.equal(pressed, 0);
  s.control.decide(asked.request.id, 'approve');
  assert.equal((await act(await ws.screenSee({ holder: 'a' }))).status, 'DONE'); assert.equal(pressed, 1);
});
