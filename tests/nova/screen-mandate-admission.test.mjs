import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createScreenViewGrants, screenViewTargetMatches } from '../../runtime/src/server/screen/screenViewGrants.mjs';
import { createScreenMandateAdmission, SCREEN_MANDATE_ID } from '../../runtime/src/server/screen/screenMandateAdmission.mjs';
import { createScreenSession } from '../../runtime/src/server/screen/screenSession.mjs';
import { createLinkWorkspace } from '../../runtime/src/server/connected/linkWorkspace.mjs';
import { AutonomyMandateStore } from '../../runtime/src/server/autonomy/autonomyMandate.ts';

const DENIED = /SCREEN_ACTIVE_VIEW_NOT_GRANTED/;
const holder = 'a'.repeat(32), device = 'fixture-device';
const win = { name: 'Test', hwnd: 123, processId: 1, processName: 'chrome', processBirth: '2026-01-01T00:00:00.000Z',
  windowRuntimeId: '1,2', className: 'Test', rect: { x: 0, y: 0, width: 400, height: 300 } };

// A mandate store with the real store's semantics over one mutable record, so a test can
// revoke, unsign or re-scope the mandate between mint and use.
function fakeMandates(overrides = {}) {
  const record = { id: SCREEN_MANDATE_ID, enabled: true, signedByOperator: true, validity: 'STANDING', expiresAt: null,
    replacedAfterStateLoss: false, decisions: { READ: 'ALLOW', LOCAL_MUTATION: 'ALLOW', FINANCIAL: 'REVIEW' }, ...overrides };
  const active = () => Boolean(record.enabled && record.signedByOperator &&
    ((record.validity === 'STANDING' && record.expiresAt === null) ||
     (typeof record.expiresAt === 'string' && Date.parse(record.expiresAt) > Date.now())));
  return { record, mandates: {
    get: id => id === record.id ? record : null,
    isActive: id => id === record.id && active(),
    evaluate: (id, consequence) => {
      if (id !== record.id || !active()) return { allowed: false, decision: 'DENY' };
      const stored = record.decisions[consequence] || 'DENY';
      const decision = consequence === 'FINANCIAL' && stored !== 'DENY' ? 'REVIEW' : stored;
      return { allowed: decision === 'ALLOW', decision };
    },
  } };
}
const mint = (admission, extra = {}) => admission.approveTask({ holder, device, selectedWindow: win, actions: ['click', 'type'], actionLimit: 2, ...extra });

test('the admission service is bound to the standing operator mandate by default', () => {
  assert.equal(SCREEN_MANDATE_ID, 'operator-level5-default');
});

test('a valid standing mandate mints a task grant with the owner task bounds intact', () => {
  const grants = createScreenViewGrants();
  const admission = createScreenMandateAdmission({ mandates: fakeMandates().mandates, grants });
  const id = mint(admission, { image: true });
  const auth = { id, holder, device, image: true };
  assert.equal(grants.reader.authorize(auth).target.hwnd, win.hwnd);
  assert.equal(grants.reader.reserveAction({ ...auth, action: 'click' }).remaining, 1);
  // Actions outside the minted set and past the budget are refused exactly as for an owner task.
  assert.throws(() => grants.reader.authorize({ ...auth, action: 'scroll_up' }), DENIED);
  assert.equal(grants.reader.reserveAction({ ...auth, action: 'type' }).remaining, 0);
  assert.throws(() => grants.reader.reserveAction({ ...auth, action: 'click' }), DENIED);
  // The mint itself enforces the shared task bounds: unknown actions and oversized budgets.
  assert.throws(() => mint(admission, { actions: ['hover'] }), DENIED);
  assert.throws(() => mint(admission, { actionLimit: 33 }), DENIED);
  assert.throws(() => mint(admission, { actionLimit: 0 }), DENIED);
});

test('no mandate record admits nothing', () => {
  const grants = createScreenViewGrants();
  const admission = createScreenMandateAdmission({
    mandates: { get: () => null, isActive: () => false, evaluate: () => ({ allowed: false, decision: 'DENY' }) }, grants });
  assert.throws(() => mint(admission), DENIED);
});

for (const [name, overrides] of [
  ['unsigned', { signedByOperator: false }],
  ['disabled', { enabled: false }],
  ['timed instead of standing', { validity: 'TIMED', expiresAt: new Date(Date.now() + 3600_000).toISOString() }],
  ['recreated after state loss', { replacedAfterStateLoss: true }],
]) {
  test(`a mandate that is ${name} admits nothing`, () => {
    const grants = createScreenViewGrants();
    const admission = createScreenMandateAdmission({ mandates: fakeMandates(overrides).mandates, grants });
    assert.throws(() => mint(admission), DENIED);
  });
}

test('a mandate that puts a screen consequence under review admits nothing', () => {
  const grants = createScreenViewGrants();
  const admission = createScreenMandateAdmission({
    mandates: fakeMandates({ decisions: { READ: 'ALLOW', LOCAL_MUTATION: 'REVIEW', FINANCIAL: 'REVIEW' } }).mandates, grants });
  assert.throws(() => mint(admission), DENIED);
});

test('revoking the mandate ends a minted grant at the next check', () => {
  const grants = createScreenViewGrants();
  const { record, mandates } = fakeMandates();
  const admission = createScreenMandateAdmission({ mandates, grants });
  const id = mint(admission);
  assert.ok(grants.reader.authorize({ id, holder, device }));
  record.enabled = false; // the operator revokes the mandate
  assert.throws(() => grants.reader.authorize({ id, holder, device }), DENIED);
  assert.throws(() => grants.reader.authorize({ id, holder, device }), DENIED, 'a denied grant is gone, not dormant');
  assert.throws(() => mint(admission), DENIED);
});

test('a mandate task grant renews past its technical lifetime while the mandate stands', () => {
  let t = 1_000_000;
  const grants = createScreenViewGrants({ now: () => t });
  const admission = createScreenMandateAdmission({ mandates: fakeMandates().mandates, grants });
  const id = mint(admission, { ttlMs: 1000 });
  const auth = { id, holder, device };
  t += 1500; // past the 1000 ms lifetime, inside the renewal grace
  assert.equal(grants.reader.authorize(auth).expiresAt, t + 1000, 'use under a standing mandate renews the lifetime');
  t += 900; // inside the renewed lifetime
  assert.ok(grants.reader.authorize(auth));
  t += 2500; // past expiry and past the grace with no check in between: no longer an ongoing task
  assert.throws(() => grants.reader.authorize(auth), DENIED);
});

test('an expired mandate grant does not renew once the mandate is revoked', () => {
  let t = 1_000_000;
  const grants = createScreenViewGrants({ now: () => t });
  const { record, mandates } = fakeMandates();
  const admission = createScreenMandateAdmission({ mandates, grants });
  const id = mint(admission, { ttlMs: 1000 });
  t += 1500;
  record.enabled = false;
  assert.throws(() => grants.reader.authorize({ id, holder, device }), DENIED);
});

test('owner-selected grants are unchanged: no renewal past their lifetime', () => {
  let t = 1_000_000;
  const grants = createScreenViewGrants({ now: () => t });
  const id = grants.operator.approveLocalTask({ holder, device, selectedWindow: win, ttlMs: 1000, admission: () => {}, actions: ['click'], actionLimit: 1 });
  assert.ok(grants.reader.authorize({ id, holder, device }));
  t += 1500;
  assert.throws(() => grants.reader.authorize({ id, holder, device }), DENIED);
});

test('window identity stays exact for mandate grants', () => {
  const grants = createScreenViewGrants();
  const admission = createScreenMandateAdmission({ mandates: fakeMandates().mandates, grants });
  assert.throws(() => mint(admission, { selectedWindow: { ...win, processBirth: undefined } }), DENIED);
  assert.throws(() => mint(admission, { selectedWindow: { ...win, hwnd: 0 } }), DENIED);
  const id = mint(admission);
  const { target } = grants.reader.authorize({ id, holder, device });
  assert.equal(screenViewTargetMatches(target, win), true);
  assert.equal(screenViewTargetMatches(target, { ...win, hwnd: 999 }), false, 'another window is not the granted window');
  assert.equal(screenViewTargetMatches(target, { ...win, rect: { ...win.rect, x: 5 } }), false, 'a moved window is not the granted window');
  assert.equal(screenViewTargetMatches(target, { ...win, name: 'Other title' }), false, 'a retitled window is not the granted window');
});

test('the real mandate store admits while standing and signed, and stops at revoke', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-screen-mandate-'));
  try {
    const store = new AutonomyMandateStore(root);
    const created = store.create({ name: 'Screen admission fixture', mission: 'Verify standing-mandate screen admission.' });
    store.sign(created.id);
    // The store itself keeps money at REVIEW; admission never evaluates FINANCIAL.
    assert.equal(store.evaluate(created.id, 'FINANCIAL', true).allowed, false);
    const grants = createScreenViewGrants();
    const admission = createScreenMandateAdmission({ mandates: store, grants, mandateId: created.id });
    const id = mint(admission);
    assert.ok(grants.reader.authorize({ id, holder, device }));
    store.revoke(created.id);
    assert.throws(() => grants.reader.authorize({ id, holder, device }), DENIED);
    assert.throws(() => mint(admission), DENIED);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a mandate record lost with the state is restored from the saved standing decision and admits again', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-screen-mandate-loss-'));
  try {
    new AutonomyMandateStore(root); // first install writes the bootstrap marker
    fs.rmSync(path.join(root, '.jaco', 'state', 'autonomy', 'mandates.json'));
    const store = new AutonomyMandateStore(root); // state loss: the record is restored, signed
    const restored = store.get(SCREEN_MANDATE_ID);
    assert.equal(restored?.replacedAfterStateLoss, undefined);
    assert.equal(restored?.restoredAfterStateLoss, true, 'the record says honestly that it was restored');
    assert.equal(store.isActive(SCREEN_MANDATE_ID), true);
    const grants = createScreenViewGrants();
    const admission = createScreenMandateAdmission({ mandates: store, grants });
    assert.ok(mint(admission), 'the restored standing mandate admits screen tasks again');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('with standing access off, a record recreated after state loss still admits nothing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-screen-mandate-loss-off-'));
  const before = process.env.JACO_LINK_STANDING_ACCESS;
  process.env.JACO_LINK_STANDING_ACCESS = '0';
  try {
    new AutonomyMandateStore(root);
    fs.rmSync(path.join(root, '.jaco', 'state', 'autonomy', 'mandates.json'));
    const store = new AutonomyMandateStore(root);
    assert.equal(store.get(SCREEN_MANDATE_ID)?.replacedAfterStateLoss, true);
    assert.equal(store.isActive(SCREEN_MANDATE_ID), false);
    const grants = createScreenViewGrants();
    const admission = createScreenMandateAdmission({ mandates: store, grants });
    assert.throws(() => mint(admission), DENIED);
  } finally {
    if (before === undefined) delete process.env.JACO_LINK_STANDING_ACCESS; else process.env.JACO_LINK_STANDING_ACCESS = before;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// End to end through the workspace seam an agent flow actually calls: candidates come from the
// runtime's own observation, the mandate mints, and the scoped view/act path runs on the grant.
const button = (name, extra = {}) => ({ name, automationId: '', controlType: 'Button', className: 'Button', enabled: true, offscreen: false, patterns: ['Invoke'], rect: { x: 110, y: 120, width: 60, height: 20 }, ...extra });
const field = (name, extra = {}) => ({ ...button(name), controlType: 'Edit', className: 'Edit', patterns: ['Value'], value: '', ...extra });

function seamFixture() {
  const registry = createScreenViewGrants();
  const window = { hwnd: 7, processId: 70, processName: 'notepad', name: 'Notes', processBirth: '2026-12-27T18:00:00.1234567Z',
    windowRuntimeId: '42,7', className: 'Notepad', rect: { x: 100, y: 100, width: 640, height: 360 }, children: [button('Save'), field('Body')] };
  const session = createScreenSession({
    activeViewGrants: registry.reader, taskEnabled: () => true, frameWaitMs: 100, imagesAllowed: () => false,
    observe: async hwnd => { const w = [window].find(x => x.hwnd === hwnd) || window; const { children, ...rest } = w;
      return structuredClone({ window: rest, root: { name: w.name, controlType: 'Window', children } }); },
    listWindows: async () => ({ ok: true, data: { windows: [{ ...window, children: undefined }].map(({ children, ...w }) => w),
      stack: [{ hwnd: window.hwnd, processId: window.processId, rect: window.rect }] } }),
    execute: async () => ({ success: true, verified: true, after_hash: 'sha256:x', action_id: 'receipt-1' }),
    grant: () => ({ enabled: true, allowed_processes: ['notepad'], allow_invoke: true, allow_value_set: true, allow_toggle: true, allow_select: true, allow_scroll: true, expires_at: '2099-01-01T00:00:00Z' }),
    frame: () => ({ state: 'MISSING', error: 'WITNESS_STREAM_MISSING' }),
  });
  return { registry, session, window };
}

test('workspace seam: mandate mints from a runtime-observed candidate and the scoped task runs', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-screen-mandate-seam-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project'); fs.mkdirSync(project);
  const { registry, session } = seamFixture();
  const { record, mandates } = fakeMandates();
  const admission = createScreenMandateAdmission({ mandates, grants: registry });
  const base = { file: path.join(dir, 'state', 'ws.json'), root: () => project, protectedRoots: [path.join(dir, 'state')],
    queue: () => {}, find: () => null, standingAccess: () => true, screen: session };
  const ws = createLinkWorkspace({ ...base, screenMandateAdmission: admission });
  const { candidates } = await ws.activeViewCandidates({ image: false });
  assert.equal(candidates.length, 1);
  const { grantId } = await ws.screenMandateTask({ holder, device, selectedWindow: candidates[0], image: false, actions: ['click', 'type'], actionLimit: 2 });
  assert.equal(typeof grantId, 'string');
  const view = await ws.screenSeeActiveView({ holder, device, grantId, image: false });
  assert.equal(view.scope, 'EXPLICIT_ACTIVE_TASK');
  assert.equal(view.control, 'ACTIVE_VIEW_TASK');
  assert.equal(view.remainingActions, 2);
  const body = view.elements.find(e => e.label === 'Body');
  const acted = await ws.screenActActiveView({ holder, device, grantId, viewId: view.viewId, element: body.n, action: 'type', text: 'Hej', image: false });
  assert.equal(acted.status, 'DONE');
  // Revocation reaches the already-minted grant through the workspace seam too.
  record.enabled = false;
  await assert.rejects(ws.screenSeeActiveView({ holder, device, grantId, image: false }), DENIED);
  // Without the runtime admission service wired, the seam does not exist.
  const bare = createLinkWorkspace(base);
  await assert.rejects(bare.screenMandateTask({ holder, device, selectedWindow: candidates[0], actions: ['click'], actionLimit: 1 }), /SCREEN_NOT_AVAILABLE/);
});
