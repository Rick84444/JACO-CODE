// Contract: a step blocked on an operator decision is shown as exactly one visible
// decision that names what it concerns. Before this, the plan showed
// WAITING_EXECUTOR_OPERATOR while needsApproval (the harness surface's
// waitingForApproval) stayed empty, so the stop was invisible as a decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withObservedBoardExecutors, boardMissionPlan } from '../../runtime/src/server/connected/auraPlan.mjs';

const REASON = 'write a file outside the project: C:\\Users\\dickj\\diagnosprov.txt (5 bytes, starts: "hello")';

const view = {
  assignments: [{ state: 'ACTIVE', agent: 'computer:nova', mission_id: 'goal:g1', move_key: 'a', handoff: { executor_ref: 'nova:mission-1' } }],
  missions: [{ id: 'goal:g1', title: 'Write the note', objective: 'Write the note', status: 'ACTIVE',
    moves: [{ key: 'a', title: 'Write', objective: 'Write the file', status: 'RESERVED', dependencies: [], evidence_refs: [], updated_at: 1767225600 }] }],
};

const execution = (overrides = {}) => ({
  id: 'mission-1', status: 'BLOCKED', phase: 'BLOCKED',
  metadata: { parent: { graphId: 'goal:g1', nodeKey: 'a' } },
  paused: null, pendingOperatorAction: { id: 'mission-1:h:2027', reason: REASON, requestedAt: '2027-01-02T00:19:00.000Z' },
  spendApprovalPending: false, hasUncertainOutcome: false, planningDeferral: null, executionLeaseActive: true,
  ...overrides,
});

test('an executor step blocked on the operator shows exactly one visible decision, naming what it concerns', () => {
  const [m] = withObservedBoardExecutors(view, () => execution());
  assert.equal(m.moves[0].executorObservation.kind, 'OPERATOR');
  assert.equal(m.moves[0].executorObservation.code, 'NOVA_OPERATOR_DECISION_REQUIRED');
  assert.equal(m.moves[0].executorObservation.detail, REASON);
  const plan = boardMissionPlan(m);
  assert.equal(plan.pickup.cause, 'WAITING_EXECUTOR_OPERATOR');
  assert.equal(plan.needsApproval.length, 1, 'exactly one visible decision');
  assert.equal(plan.needsApproval[0].kind, 'operator');
  assert.match(plan.needsApproval[0].label, /write a file outside the project/);
});

test('a spend-blocked step also names its decision instead of an empty approval list', () => {
  const [m] = withObservedBoardExecutors(view, () => execution({ pendingOperatorAction: null, spendApprovalPending: true }));
  assert.equal(m.moves[0].executorObservation.detail, 'an outgoing spend is waiting for approval');
  const plan = boardMissionPlan(m);
  assert.equal(plan.pickup.cause, 'WAITING_EXECUTOR_OPERATOR');
  assert.equal(plan.needsApproval.length, 1);
  assert.match(plan.needsApproval[0].label, /outgoing spend/);
});

test('a step that is merely queued shows no operator decision', () => {
  const [m] = withObservedBoardExecutors(view, () => execution({ status: 'ACTIVE', phase: 'READY', pendingOperatorAction: null, executionLeaseActive: false }));
  const plan = boardMissionPlan(m);
  assert.equal(plan.pickup.cause, 'WAITING_EXECUTOR');
  assert.deepEqual(plan.needsApproval, []);
});
