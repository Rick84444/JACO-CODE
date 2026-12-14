import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { HANDS_OFF_GUEST_PIN, readHandsOffGuest } from '../../agents/lib/hands-off-guest-reader.mjs';

const request = Object.freeze({ operation: 'session.status', requestId: 'fixture-12' });
const at = Date.parse('2026-12-14T00:00:00.000Z');
function fixture(overrides = {}) {
  const calls = [];
  const raw = { schema: 'jaco.desktop-session/v1', ok: true, verified: true,
    interactive: true, inputDesktop: 'Default', sessionId: 7, foregroundHwnd: 102345, hidden: 'untrusted' };
  const makeGrant = scope => ({ ...scope, verified: true, id: 'grant-1', issuedAt: at - 5, expiresAt: at + 5_000 });
  const deps = {
    enabled: true, release: HANDS_OFF_GUEST_PIN, operatorId: 'owner-1', now: () => at,
    guest: { id: 'fixture-guest', platform: 'win32', mode: 'virtualbox-guest',
      wmi: { schema: 'jaco.windows-wmi-read/v1', query: 'computer', source: 'windows-cim',
        ok: true, verified: true, data: [{ Manufacturer: 'innotek GmbH', Model: 'VirtualBox' }] } },
    resolveMandate: async scope => { calls.push('auth'); return makeGrant(scope); },
    readSession: async () => { calls.push('read'); return raw; },
    ...overrides,
  };
  return { deps, calls, raw, makeGrant };
}

test('disabled by default and access does not leak to unapproved operations or extra args', async () => {
  const { deps, calls } = fixture({ enabled: undefined });
  assert.equal((await readHandsOffGuest(request, deps)).reason, 'DISABLED');
  deps.enabled = true;
  for (const operation of ['shell', 'GET', 'desktop.click', 'open.url', 'screenshot', 'payment']) {
    assert.equal((await readHandsOffGuest({ ...request, operation }, deps)).reason, 'OPERATION_NOT_ALLOWED');
  }
  for (const params of [{ url: 'https://test.invalid' }, { guestId: 'other' }, { args: [] }]) {
    assert.equal((await readHandsOffGuest({ ...request, ...params }, deps)).reason, 'OPERATION_NOT_ALLOWED');
  }
  assert.deepEqual(calls, []);
});

test('release pin and real guest evidence are required before contacting authority or native reader', async () => {
  const { deps, calls } = fixture();
  for (const key of Object.keys(HANDS_OFF_GUEST_PIN)) {
    assert.equal((await readHandsOffGuest(request, { ...deps, release: { ...deps.release, [key]: 'other' } })).reason, 'RELEASE_PIN_MISMATCH');
  }
  for (const diff of [{ mode: 'host-operator' }, { mode: 'constructor' }, { mode: 'hyperv-guest' },
    { platform: 'linux' }, { wmi: { ...deps.guest.wmi, verified: false } }]) {
    assert.equal((await readHandsOffGuest(request, { ...deps, guest: { ...deps.guest, ...diff } })).reason, 'GUEST_UNVERIFIED');
  }
  assert.deepEqual(calls, []);
});

test('unverified, overlong, expired and wrong-scope mandates never read', async () => {
  const { deps, calls, makeGrant } = fixture();
  for (const diff of [{ verified: false }, { id: null }, { requestId: 'replay' }, { operation: 'shell' },
    { guestId: 'other' }, { operatorId: 'other' }, { expiresAt: at }, { expiresAt: at + 360_000 }, { issuedAt: at + 1 }]) {
    deps.resolveMandate = async scope => ({ ...makeGrant(scope), ...diff });
    assert.equal((await readHandsOffGuest(request, deps)).reason, 'MANDATE_DENIED');
  }
  assert.deepEqual(calls, []);
});

test('healthy fresh result returns minimal projection and hashed evidence after mandate recheck', async () => {
  const { deps, calls } = fixture();
  const result = await readHandsOffGuest(request, deps);
  assert.deepEqual(calls, ['auth','read','auth']);
  assert.deepEqual(result.observation, { interactive: true });
  assert.equal(result.verified, true);
  assert.equal(result.receipt.sourceCommit, HANDS_OFF_GUEST_PIN.sourceCommit);
  const { sha256, ...receipt } = result.receipt;
  assert.equal(sha256, createHash('sha256').update(JSON.stringify(receipt)).digest('hex'));
  assert.doesNotMatch(JSON.stringify(result), /foregroundHwnd|fixture-guest|owner-1|102345|untrusted/);
});

test('never returns receipt after lost mandate or stale observation', async () => {
  const { deps, makeGrant } = fixture();
  let n = 0;
  deps.resolveMandate = async scope => ++n === 1 ? makeGrant(scope) : null;
  assert.deepEqual(await readHandsOffGuest(request, deps), { ok: false, verified: false, reason: 'MANDATE_LOST' });
  n = 0;
  deps.resolveMandate = async scope => ({ ...makeGrant(scope), expiresAt: at + 60_000 });
  deps.now = () => ++n < 3 ? at : at + 6_000;
  assert.deepEqual(await readHandsOffGuest(request, deps), { ok: false, verified: false, reason: 'OBSERVATION_STALE' });
});

test('malformed native output and errors fail closed without diagnostics leakage', async () => {
  const { deps, raw } = fixture();
  for (const diff of [{ schema: 'v0' }, { sessionId: 0 }, { foregroundHwnd: 0 }, { inputDesktop: 'locked' }, { verified: false }]) {
    deps.readSession = async () => ({ ...raw, ...diff });
    assert.equal((await readHandsOffGuest(request, deps)).reason, 'SESSION_UNVERIFIED');
  }
  deps.readSession = async () => { throw new Error('private diagnostics'); };
  assert.deepEqual(await readHandsOffGuest(request, deps), { ok: false, verified: false, reason: 'READ_UNAVAILABLE' });
});
