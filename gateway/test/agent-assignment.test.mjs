import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createMissionGraph } from '../src/seer-mission-graph.mjs';
import { createAgentAssignments } from '../src/agent-assignment.mjs';

function fixture({ leaseSeconds = 600 } = {}) {
  const db = new DatabaseSync(':memory:');
  let seq = 0;
  const clock = { t: 1_700_000_000 };
  const now = () => clock.t;
  const uid = () => `id-${++seq}`;
  const events = [];
  const emit = (type, payload) => events.push({ type, payload });
  const graph = createMissionGraph({ db, uid, now, emit });
  let tokenSeq = 0;
  const agents = createAgentAssignments({ db, missionGraph: graph, emit, now, uid, token: () => `tok-${++tokenSeq}`, leaseSeconds });
  const g = graph.create({
    title: 'Launch JACO Harness', objective: 'Launch JACO Harness',
    nodes: [
      { key: 'oauth', title: 'OAuth validation', objective: 'Validate OAuth flow', contract: { acceptance: { tests_passed: true } } },
      { key: 'refresh', title: 'Token refresh', objective: 'Verify token refresh', dependencies: ['oauth'] },
      { key: 'docs', title: 'Docs', objective: 'Write docs' },
    ],
  });
  return { db, graph, agents, g, clock, events };
}

test('two agents activating get different moves, never the same node', () => {
  const { agents } = fixture();
  const a = agents.activate({ agent: 'Claude', trigger: 'scheduled' });
  const b = agents.activate({ agent: 'Gemini', trigger: 'scheduled' });
  assert.equal(a.assignment.mode, 'next_move');
  assert.equal(b.assignment.mode, 'next_move');
  assert.notEqual(a.assignment.node.key, b.assignment.node.key);
  assert.ok(a.lease.token);
  assert.equal(b.other_agents.length, 1);
  const c = agents.activate({ agent: 'ChatGPT', trigger: 'scheduled' });
  assert.equal(c.assignment.mode, 'idle');
  assert.equal(c.assignment.reason, 'NO_EXECUTABLE_MOVE');
});

test('the same agent resumes its own lease with a rotated token and its handoff', () => {
  const { agents } = fixture();
  const first = agents.activate({ agent: 'Claude' });
  agents.heartbeat(first.assignment.id, { token: first.lease.token, handoff: { next_step: 'verify_token_refresh', done: ['login'] } });
  const again = agents.activate({ agent: 'Claude', trigger: 'scheduled' });
  assert.equal(again.assignment.mode, 'resume');
  assert.equal(again.assignment.id, first.assignment.id);
  assert.equal(again.assignment.next_move, 'verify_token_refresh');
  assert.equal(again.assignment.status, 'in_progress');
  assert.throws(() => agents.heartbeat(first.assignment.id, { token: first.lease.token }), /AGENT_LEASE_TOKEN_INVALID/);
});

test('an expired lease is taken over by the next agent with the handoff, and the old token is fenced', () => {
  const { agents, clock } = fixture({ leaseSeconds: 60 });
  const claude = agents.activate({ agent: 'Claude' });
  agents.heartbeat(claude.assignment.id, { token: claude.lease.token, handoff: { summary: 'half done', next_step: 'run tests' } });
  agents.activate({ agent: 'Muse' }); // takes the other ready node
  clock.t += 120;
  const gemini = agents.activate({ agent: 'Gemini' });
  assert.equal(gemini.assignment.mode, 'takeover');
  assert.equal(gemini.assignment.node.key, claude.assignment.node.key);
  assert.equal(gemini.assignment.handoff.summary, 'half done');
  assert.throws(() => agents.submit(claude.assignment.id, { token: claude.lease.token, verified: true, evidence_refs: ['x'] }), /AGENT_LEASE_NOT_ACTIVE/);
});

test('verified submission unlocks the dependent move, which carries dependency evidence as memory refs', () => {
  const { agents, g, graph } = fixture();
  let a = agents.activate({ agent: 'Claude' });
  while (a.assignment.node.key !== 'oauth') {
    agents.submit(a.assignment.id, { token: a.lease.token, verified: true, evidence_refs: ['receipt:docs'] });
    a = agents.activate({ agent: 'Claude' });
  }
  assert.deepEqual(a.assignment.acceptance, { tests_passed: true });
  assert.throws(() => agents.submit(a.assignment.id, { token: a.lease.token, verified: true, evidence_refs: [] }), /EVIDENCE_REFS_REQUIRED/);
  agents.submit(a.assignment.id, { token: a.lease.token, verified: true, evidence_refs: ['receipt:oauth-tests'] });
  const next = agents.activate({ agent: 'Gemini' });
  assert.equal(next.assignment.node.key, 'refresh');
  assert.deepEqual(next.assignment.memory_refs, ['receipt:oauth-tests']);
  agents.submit(next.assignment.id, { token: next.lease.token, verified: true, evidence_refs: ['receipt:refresh'] });
  assert.equal(graph.get(g.id).status, 'VERIFIED');
});

test('voluntary release hands the move to the next agent; failure goes to replanning', () => {
  const { agents, g, graph } = fixture();
  const a = agents.activate({ agent: 'Claude' });
  agents.release(a.assignment.id, { token: a.lease.token, handoff: { next_step: 'continue here' } });
  const b = agents.activate({ agent: 'Aura' });
  assert.equal(b.assignment.mode, 'takeover');
  assert.equal(b.assignment.next_move, 'continue here');
  agents.fail(b.assignment.id, { token: b.lease.token, reason: 'provider rejected scope' });
  assert.equal(graph.get(g.id).status, 'NEEDS_REPLAN');
});

test('capability requirements filter moves and cancelled graphs close open leases', () => {
  const { db, agents, graph } = fixture();
  const cg = graph.create({ title: 'GPU', objective: 'Train', nodes: [
    { key: 'train', title: 'Train', objective: 'Train model', contract: { required_capabilities: ['gpu'] } },
  ] });
  const seen = [];
  for (const name of ['A1', 'A2']) seen.push(agents.activate({ agent: name }).assignment.node?.key);
  assert.ok(!seen.includes('train'));
  const gpu = agents.activate({ agent: 'GPU1', capabilities: ['gpu'] });
  assert.equal(gpu.assignment.node.key, 'train');
  graph.cancel(cg.id, { reason: 'stop' });
  agents.sweep();
  assert.equal(agents.get(gpu.assignment.id).state, 'CLOSED');
  assert.ok(!('token_hash' in agents.get(gpu.assignment.id)));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_assignments').get().n, 3);
});

test('rejects malformed activation input', () => {
  const { agents } = fixture();
  assert.throws(() => agents.activate({ agent: 'bad name!' }), /INVALID_AGENT/);
  assert.throws(() => agents.activate({ agent: 'Claude', trigger: 'cron-hack' }), /INVALID_TRIGGER/);
});

test('an agent that never returns does not stall SEER: the node goes back to READY with its handoff', () => {
  const { agents, graph, g, clock } = fixture({ leaseSeconds: 60 });
  const a = agents.activate({ agent: 'Claude' });
  const key = a.assignment.node.key;
  agents.heartbeat(a.assignment.id, { token: a.lease.token, handoff: { next_step: 'resume from step 3' } });
  agents.activate({ agent: 'Muse' }); // holds the other ready node so nobody takes over
  clock.t += 61; agents.sweep();      // lease expires -> INTERRUPTED
  assert.equal(agents.get(a.assignment.id).state, 'INTERRUPTED');
  clock.t += 121; agents.sweep();     // no takeover within 2x lease -> ABANDONED, node READY
  assert.equal(agents.get(a.assignment.id).state, 'ABANDONED');
  const node = graph.get(g.id).nodes.find(item => item.key === key);
  assert.equal(node.status, 'READY');
  assert.equal(node.agent_assignment_id, null);
  assert.ok(graph.ready(g.id).some(item => item.key === key), 'SEER autonomy can dispatch it again');
  const b = agents.activate({ agent: 'Gemini' });
  assert.equal(b.assignment.node.key, key);
  assert.equal(b.assignment.next_move, 'resume from step 3');
});
