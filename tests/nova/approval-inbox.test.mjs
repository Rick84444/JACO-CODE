import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approvalDecisions, missionNeedsOperatorDecision, operatorApprovalSnapshot,
} from '../../runtime/src/lib/operatorApproval.mjs';

const item = (id, kind, status, actions, details = {}) => ({ id, kind, status, actions, details });

test('technical stops remain discoverable for recovery without asking for permission', () => {
  const technical = item('mission:failed', 'MISSION', 'BLOCKER', ['resume', 'cancel']);
  const missing = item('mandate:missing', 'MANDATE', 'BLOCKER', []);
  const snapshot = operatorApprovalSnapshot([technical, missing]);
  assert.equal(snapshot.count, 0);
  assert.equal(snapshot.actionRequired, false);
  assert.deepEqual(approvalDecisions(snapshot), []);
  assert.deepEqual(snapshot.blockers, [technical, missing]);
  assert.deepEqual(snapshot.items, [technical, missing]); // existing detail and recovery endpoint
  assert.deepEqual(approvalDecisions({ items: [technical] }), [technical]); // older runtime
});

test('one mandate needing a decision appears once with every affected mission', () => {
  const signing = id => item('mandate:one', 'MANDATE', 'REVIEW', ['approve', 'reject'], { missionId: id });
  const unrelated = item('mandate:two', 'MANDATE', 'REVIEW', ['approve', 'reject']);
  const { count, decisions, actionRequired } = operatorApprovalSnapshot([signing('a'), signing('b'), signing('a'), unrelated]);
  assert.equal(count, 2);
  assert.equal(actionRequired, true);
  assert.deepEqual(decisions.map(d => d.id), ['mandate:one', 'mandate:two']);
  assert.deepEqual(decisions[0].details.missionIds, ['a', 'b']);
  assert.equal(decisions[0].details.missionId, 'a'); // backwards compatibility
  assert.deepEqual(decisions[0].actions, ['approve', 'reject']);
});

test('a pending action, unknown outcome or confirmable result stays visible', () => {
  assert.equal(missionNeedsOperatorDecision({}), false);
  assert.equal(missionNeedsOperatorDecision({ pendingAction: { scope: 'one action' } }), true);
  assert.equal(missionNeedsOperatorDecision({ uncertain: true }), true);
  assert.equal(missionNeedsOperatorDecision({ confirmable: true }), true);
});
