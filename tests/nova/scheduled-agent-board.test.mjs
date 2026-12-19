// Scheduled agent orchestration on the runtime-owned Gameboard: a schedule decides when an agent
// may move, the board decides which move. Real SQLite, a controllable clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createScheduledAgentBoard, moveNeedsOperator } from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';

function fixture({ leaseSeconds = 600 } = {}) {
  const clock = { t: 1_700_000_000 };
  let seq = 0, tok = 0;
  const events = [];
  const board = createScheduledAgentBoard({ db: new DatabaseSync(':memory:'), now: () => clock.t, uid: () => `00000000-0000-0000-0000-${String(++seq).padStart(12, '0')}`,
    token: () => `tok-${++tok}`, leaseSeconds, onChange: e => events.push(e) });
  const m = board.createMission({ title: 'Launch JACO Harness', objective: 'Launch JACO Harness', intuition: 'Ship the harness', moves: [
    { key: 'oauth', title: 'OAuth validation', objective: 'Validate OAuth flow', contract: { acceptance: { tests_passed: true } } },
    { key: 'refresh', title: 'Token refresh', objective: 'Verify token refresh', dependencies: ['oauth'] },
    { key: 'docs', title: 'Docs', objective: 'Write docs' },
  ] });
  return { board, m, clock, events };
}

test('two agents activating get different moves; a third gets idle, never a duplicate', () => {
  const { board } = fixture();
  const a = board.activate({ agent: 'chat:Claude', trigger: 'scheduled' });
  const b = board.activate({ agent: 'chat:Gemini', trigger: 'scheduled' });
  assert.equal(a.assignment.mode, 'next_move');
  assert.equal(b.assignment.mode, 'next_move');
  assert.notEqual(a.assignment.move.key, b.assignment.move.key);
  assert.equal(b.other_agents.length, 1);
  assert.equal(a.intuition, 'Ship the harness');
  assert.equal(board.activate({ agent: 'chat:ChatGPT' }).assignment.reason, 'NO_EXECUTABLE_MOVE');
});

test('the same agent resumes its own lease with a rotated token and its handoff', () => {
  const { board } = fixture();
  const first = board.activate({ agent: 'chat:Claude' });
  board.heartbeat(first.assignment.id, { token: first.lease.token, handoff: { next_step: 'verify_token_refresh', done: ['login'] } });
  const again = board.activate({ agent: 'chat:Claude' });
  assert.equal(again.assignment.mode, 'resume');
  assert.equal(again.assignment.id, first.assignment.id);
  assert.equal(again.assignment.next_move, 'verify_token_refresh');
  assert.throws(() => board.heartbeat(first.assignment.id, { token: first.lease.token }), /LEASE_TOKEN_INVALID/);
});

test('an expired lease is taken over with the handoff and the old token is fenced', () => {
  const { board, clock } = fixture({ leaseSeconds: 60 });
  const claude = board.activate({ agent: 'chat:Claude' });
  board.heartbeat(claude.assignment.id, { token: claude.lease.token, handoff: { summary: 'half done', next_step: 'run tests' } });
  board.activate({ agent: 'chat:Muse' });
  clock.t += 120;
  const gemini = board.activate({ agent: 'chat:Gemini' });
  assert.equal(gemini.assignment.mode, 'takeover');
  assert.equal(gemini.assignment.move.key, claude.assignment.move.key);
  assert.equal(gemini.assignment.handoff.summary, 'half done');
  assert.throws(() => board.submit(claude.assignment.id, { token: claude.lease.token, verified: true, evidence_refs: ['x'] }), /LEASE_NOT_ACTIVE/);
});

test('verified submission unlocks the dependent move, which carries dependency evidence as memory refs', () => {
  const { board, m } = fixture();
  let a = board.activate({ agent: 'chat:Claude' });
  while (a.assignment.move.key !== 'oauth') {
    board.submit(a.assignment.id, { token: a.lease.token, verified: true, evidence_refs: ['receipt:docs'] });
    a = board.activate({ agent: 'chat:Claude' });
  }
  assert.deepEqual(a.assignment.acceptance, { tests_passed: true });
  assert.throws(() => board.submit(a.assignment.id, { token: a.lease.token, verified: true, evidence_refs: [] }), /EVIDENCE_REFS_REQUIRED/);
  assert.throws(() => board.submit(a.assignment.id, { token: a.lease.token, evidence_refs: ['x'] }), /VERIFIED_RECEIPT_REQUIRED/);
  board.submit(a.assignment.id, { token: a.lease.token, verified: true, evidence_refs: ['receipt:oauth-tests'] });
  const next = board.activate({ agent: 'chat:Gemini' });
  assert.equal(next.assignment.move.key, 'refresh');
  assert.deepEqual(next.assignment.memory_refs, ['receipt:oauth-tests']);
  board.submit(next.assignment.id, { token: next.lease.token, verified: true, evidence_refs: ['receipt:refresh'] });
  assert.equal(board.mission(m.id).status, 'VERIFIED');
});

test('an agent that never returns cannot stall the board: the move returns to READY with its handoff', () => {
  const { board, clock } = fixture({ leaseSeconds: 60 });
  const a = board.activate({ agent: 'chat:Claude' });
  board.heartbeat(a.assignment.id, { token: a.lease.token, handoff: { next_step: 'resume from step 3' } });
  board.activate({ agent: 'chat:Muse' });
  clock.t += 61; board.sweep();
  assert.equal(board.assignment(a.assignment.id).state, 'INTERRUPTED');
  clock.t += 121; board.sweep();
  assert.equal(board.assignment(a.assignment.id).state, 'ABANDONED');
  const b = board.activate({ agent: 'computer:claude-cli' });
  assert.equal(b.assignment.mode, 'next_move');
  assert.equal(b.assignment.move.key, a.assignment.move.key);
  assert.equal(b.assignment.next_move, 'resume from step 3');
});

test('no scoring gate can choose "do nothing"; only money or irreversible moves wait for the operator', () => {
  const { board } = fixture();
  const pay = board.createMission({ title: 'Buy domain', objective: 'Own the domain', moves: [
    { key: 'buy', title: 'Buy', objective: 'Pay for the domain', contract: { consequence: 'FINANCIAL', external_spend: 12 } },
  ] });
  assert.equal(moveNeedsOperator({ consequence: 'irreversible' }), true);
  assert.equal(moveNeedsOperator({ risk: 0.9 }), false, 'a risk estimate alone never holds a move');
  const taken = [];
  for (const agent of ['chat:A', 'chat:B', 'chat:C']) taken.push(board.activate({ agent }).assignment);
  assert.deepEqual(taken.slice(0, 2).map(x => x.mode), ['next_move', 'next_move']);
  assert.equal(taken[2].reason, 'WAITING_ON_OPERATOR_APPROVAL');
  board.approveMove(pay.id, 'buy', { operator: 'operator' });
  assert.equal(board.activate({ agent: 'chat:C' }).assignment.move.key, 'buy');
});

test('capabilities filter moves; release hands over; failure needs replanning; cancel closes leases', () => {
  const { board, m } = fixture();
  const gpu = board.createMission({ title: 'GPU', objective: 'Train', moves: [{ key: 'train', title: 'Train', objective: 'Train model', contract: { required_capabilities: ['gpu'] } }] });
  const a = board.activate({ agent: 'chat:A' });
  const b = board.activate({ agent: 'chat:B' });
  assert.ok(![a, b].some(x => x.assignment.move.key === 'train'));
  const g = board.activate({ agent: 'computer:gpu', capabilities: ['gpu'] });
  assert.equal(g.assignment.move.key, 'train');
  board.release(a.assignment.id, { token: a.lease.token, handoff: { next_step: 'continue here' } });
  const c = board.activate({ agent: 'chat:C' });
  assert.equal(c.assignment.mode, 'takeover');
  assert.equal(c.assignment.next_move, 'continue here');
  board.fail(c.assignment.id, { token: c.lease.token, reason: 'provider rejected scope' });
  assert.equal(board.mission(m.id).status, 'NEEDS_REPLAN');
  assert.equal(board.retryMove(m.id, c.assignment.move.key, { objective: 'Retry with narrower scope' }).moves.find(x => x.key === c.assignment.move.key).status, 'READY');
  board.cancelMission(gpu.id, { reason: 'stop' });
  assert.equal(board.assignment(g.assignment.id).state, 'CLOSED');
  assert.ok(!('token_hash' in board.assignment(g.assignment.id)));
});

test('rejects malformed input and survives a restart on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-agent-board-'));
  const file = path.join(dir, 'board.sqlite');
  try {
    const one = createScheduledAgentBoard({ file });
    assert.throws(() => one.activate({ agent: 'bad<name>' }), /INVALID_AGENT/);
    assert.throws(() => one.activate({ agent: 'chat:x', trigger: 'cron-hack' }), /INVALID_TRIGGER/);
    assert.throws(() => one.createMission({ title: 't', objective: 'o', moves: [{ key: 'a', title: 'a', objective: 'a', dependencies: ['a'] }] }), /MISSION_/);
    one.createMission({ title: 'Durable', objective: 'Persist', moves: [{ key: 'x', title: 'X', objective: 'Do x' }] });
    const got = one.activate({ agent: 'chat:Claude' });
    one.close();
    const two = createScheduledAgentBoard({ file });
    const back = two.activate({ agent: 'chat:Claude' });
    assert.equal(back.assignment.mode, 'resume');
    assert.equal(back.assignment.id, got.assignment.id);
    two.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
