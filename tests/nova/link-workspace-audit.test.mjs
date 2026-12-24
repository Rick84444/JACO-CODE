import test from 'node:test';
import assert from 'node:assert/strict';
import { withLinkWorkspaceAudit } from '../../runtime/src/server/connected/linkWorkspaceAudit.mjs';
import { seerLiveWorkstream } from '../../runtime/src/server/seer/liveWorkstream.ts';

const raw = 'private-raw-path-command-content';
const request = { body: { path: raw, command: raw, actionId: raw, query: raw } };
const generatedActionId = 'action-1797206400000-1a2b3c4d';

test('workspace audit does not advance verified progress for current route results', async () => {
  await withLinkWorkspaceAudit('write', event => seerLiveWorkstream.record(event), () => ({ status: 'PENDING_APPROVAL' }))(request);
  assert.equal(seerLiveWorkstream.snapshot().evidenceState, 'UNVERIFIED');
  assert.equal(seerLiveWorkstream.snapshot().latestVerifiedProgress, null);
  seerLiveWorkstream.record({ actor: 'fixture', type: 'fixture.verified', message: 'Independent fixture evidence', verified: true });
  const emitted = [];
  for (const [tool, result, status] of [
    ['write', { status: 'PENDING_APPROVAL', actionId: generatedActionId, path: raw }, 'PENDING_APPROVAL'],
    ['edit', { status: 'PENDING', actionId: generatedActionId }, 'PENDING'],
    ['run', { status: 'ACCEPTED', actionId: generatedActionId, output: raw }, 'ACCEPTED'],
    ['run', { status: 'DONE', exitCode: 0, output: raw, ranWithoutApproval: true }, 'DONE'],
    ['status', { status: 'RUNNING', path: raw, command: raw }, 'RUNNING'],
    ['status', { status: 'DONE', type: 'write', afterHash: 'a'.repeat(64), output: raw }, 'DONE'],
    ['status', { status: 'UNKNOWN', command: raw }, 'UNKNOWN'],
    ['status', { status: 'VERIFIED', verified: true, command: raw }, 'UNKNOWN'],
    ['status', { status: 'FAILED', output: raw }, 'FAILED'],
    ['status', { status: 'REJECTED' }, 'REJECTED'],
    ['read', { type: 'file', path: raw, content: raw }, 'OBSERVED'],
    ['read', { type: 'directory', path: raw, entries: [raw] }, 'OBSERVED'],
    ['search', { matches: [{ path: raw, text: raw }], query: raw }, 'OBSERVED'],
    ['write', {}, 'UNKNOWN'],
  ]) {
    const route = withLinkWorkspaceAudit(tool, event => {
      emitted.push(event);
      seerLiveWorkstream.record(event);
    }, async req => {
      assert.equal(req, request);
      return result;
    });
    assert.equal(await route(request), result, 'HTTP result is not rewritten');
    const event = emitted.at(-1);
    assert.equal(event.verified, false);
    assert.equal(event.type, 'workspace.' + tool);
    assert.deepEqual(event.receipt, { tool, status, ...(result.actionId ? { actionId: generatedActionId } : {}) });
    assert.doesNotMatch(JSON.stringify(event), new RegExp(raw));
  }
  assert.equal(seerLiveWorkstream.snapshot().latestVerifiedProgress, 'Independent fixture evidence');
});

test('refusals preserve the original error for callers but never put its text into the audit', async () => {
  const eventLog = [];
  const original = Object.assign(new Error(raw), { status: 403, detail: raw });
  const route = withLinkWorkspaceAudit('read', event => eventLog.push(event), async () => { throw original; });
  await assert.rejects(() => route(request), error => error === original);
  assert.deepEqual(eventLog, [{
    actor: 'JACO Link assistant', type: 'workspace.refused', message: 'Workspace request was refused.',
    verified: false, receipt: { tool: 'read', status: 'REFUSED' },
  }]);
});

test('unrecognized status, tool names and action IDs never reach live workstream', async () => {
  const logged = [];
  const fake = { status: raw, actionId: raw };
  const emit = event => logged.push(event);
  const route = withLinkWorkspaceAudit(raw, emit, () => fake);
  assert.equal(await route(request), fake);
  assert.equal(logged[0].type, 'workspace.unknown');
  assert.deepEqual(logged[0].receipt, { tool: 'unknown', status: 'UNKNOWN' });
  assert.doesNotMatch(JSON.stringify(logged), new RegExp(raw));
});
