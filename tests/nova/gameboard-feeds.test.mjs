import test from 'node:test';
import assert from 'node:assert/strict';
import { boardPlanChoiceLabel, createBoardFeedReader, updateBoardFeed } from '../../runtime/src/lib/gameboardFeeds.mjs';

const idle = () => ({ status: 'loading', data: null, error: '' });
const turn = () => new Promise(resolve => setImmediate(resolve));
const source = options => {
  let state = idle();
  const events = [];
  const reader = createBoardFeedReader({ ...options, publish: result => {
    events.push(result);
    state = updateBoardFeed(state, result);
    options.onEvent?.(result);
  } });
  return { ...reader, events, state: () => state };
};

test('a stuck source times out while the other sources complete and publish independently', async t => {
  let timeout;
  const timedOut = new Promise(resolve => { timeout = resolve; });
  let planSignal;
  const plan = source({ timeoutMs: 40, read: signal => { planSignal = signal; return new Promise(() => {}); }, onEvent: timeout });
  let positionDone, approvalsDone;
  const positionRead = new Promise(resolve => { positionDone = resolve; });
  const approvalsRead = new Promise(resolve => { approvalsDone = resolve; });
  const position = source({ read: () => ({ linkReceipts: [{ actionId: 'receipt:1', sha256: 'unchanged' }] }), onEvent: positionDone });
  const approvals = source({ read: () => [{ id: 'tool:1' }], onEvent: approvalsDone });
  t.after(() => [plan, position, approvals].forEach(feed => feed.stop()));
  [plan, position, approvals].forEach(feed => feed.refresh());
  await Promise.all([positionRead, approvalsRead]);
  assert.equal(plan.state().status, 'loading');
  assert.equal(position.state().data.linkReceipts[0].actionId, 'receipt:1');
  assert.equal(approvals.state().data[0].id, 'tool:1');
  await timedOut;
  assert.equal(plan.state().status, 'unavailable');
  assert.equal(plan.state().error, 'GAMEBOARD_FEED_TIMEOUT');
  assert.equal(planSignal.aborted, true);
});

test('burst revisions collapse to a trailing read and the newest state wins', async t => {
  let finish;
  let calls = 0;
  let revision = 1;
  const feed = source({ read: () => {
    const requested = revision;
    calls++;
    return new Promise(resolve => { finish = () => resolve(requested); });
  } });
  t.after(() => feed.stop());
  feed.refresh();
  await turn();
  for (revision = 2; revision <= 20; revision++) feed.refresh();
  assert.equal(calls, 1);
  finish();
  await turn();
  assert.equal(calls, 2);
  assert.equal(feed.state().data, 1);
  finish();
  await turn();
  assert.equal(feed.state().data, 21);
  assert.equal(calls, 2);
});

test('transient failure retains receipts and approvals; real empty and revoked access clear them', () => {
  for (const data of [[{ id: 'approval:1' }], { linkReceipts: [{ actionId: 'r1', mandateId: 'm1' }] }]) {
    const fresh = updateBoardFeed(idle(), { ok: true, data });
    const stale = updateBoardFeed(fresh, { ok: false, error: 'HTTP_503' });
    assert.equal(stale.status, 'stale');
    assert.equal(stale.data, data);
    const empty = Array.isArray(data) ? [] : { linkReceipts: [] };
    assert.deepEqual(updateBoardFeed(stale, { ok: true, data: empty }), { status: 'fresh', data: empty, error: '' });
    assert.deepEqual(updateBoardFeed(stale, { ok: false, dropCache: true, error: 'HTTP_403' }),
      { status: 'unavailable', data: null, error: 'HTTP_403' });
  }
});

test('disposing a reader aborts in-flight reads and publishes nothing from a late result', async () => {
  let finish, seen;
  const feed = source({ read: signal => { seen = signal; return new Promise(resolve => { finish = resolve; }); } });
  feed.refresh();
  await turn();
  feed.refresh();
  feed.stop();
  finish('late');
  await turn();
  assert.equal(seen.aborted, true);
  assert.deepEqual(feed.events, []);
});

test('received goals with null source labels remain selectable without inventing an objective', () => {
  const unknown = 'Goal received (description unavailable)';
  const received = { status: 'RECEIVED_NOT_VERIFIED', intuition: null, objective: null, title: 'Goal received', nodes: [] };
  assert.equal(boardPlanChoiceLabel(received, unknown), 'Goal received');
  assert.equal(boardPlanChoiceLabel({ ...received, title: null }, unknown), unknown);
  assert.equal(boardPlanChoiceLabel({ ...received, intuition: ' ', objective: 'Publish', title: 'old title' }, unknown), 'Publish');
  assert.equal(boardPlanChoiceLabel({ ...received, intuition: 'Revenue', objective: 'Publish' }, unknown), 'Revenue');
  assert.equal(received.objective, null);
  assert.equal(received.status, 'RECEIVED_NOT_VERIFIED');
  // The actual dropdown shortening dereferences .length on the selected label.
  const short = text => text.length > 70 ? text.slice(0, 69) + '.' : text;
  assert.throws(() => short(received.intuition || received.objective), TypeError);
  assert.doesNotThrow(() => short(boardPlanChoiceLabel(received, unknown)));
});

test('null lists from the API never reach the board as null (regression: cannot read length of null)', async () => {
  const { normalizeBoardPlans, normalizeBoardDecisions } = await import('../../runtime/src/lib/gameboardFeeds.mjs');
  const [plan] = normalizeBoardPlans([null, { id: 'p', nodes: [null, { key: 'a', dependencies: null, needs: null, comments: null, evidenceRefs: null }], needsApproval: null, changes: null, comments: null, abilities: { text: 't', missing: null } }]);
  assert.deepEqual([plan.needsApproval, plan.changes, plan.comments, plan.abilities.missing], [[], [], [], []]);
  assert.equal(plan.nodes.length, 1);
  assert.deepEqual([plan.nodes[0].dependencies, plan.nodes[0].needs, plan.nodes[0].comments, plan.nodes[0].evidenceRefs], [[], [], [], []]);
  assert.deepEqual(normalizeBoardPlans(null), []);
  assert.deepEqual(normalizeBoardPlans([{ id: 'x' }])[0].nodes, []);
  assert.deepEqual(normalizeBoardDecisions([{ id: 'd', actions: null }, null])[0].actions, []);
});
