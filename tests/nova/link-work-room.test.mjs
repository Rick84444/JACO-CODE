import assert from 'node:assert/strict';
import test from 'node:test';
import { planTree, missionControls, workOverview } from '../../site/jacocode.com/public/link/gameboard-evidence.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';
import { linkOverview } from '../../runtime/src/server/connected/linkOverview.mjs';
import { reverseGoalLayout, verifiedPlanProgress, REVERSE_GOAL_ROOT } from '../../runtime/src/lib/reverseGoalLayout.mjs';

const step = (key, dependencies = [], extra = {}) => ({ key, title: key, status: 'READY', dependencies, evidenceRefs: [], ...extra });
const plan = { id: 'g', status: 'ACTIVE', intuition: 'Sell it', nodes: [
  step('ship', ['build', 'docs']), step('build', ['base'], { status: 'VERIFIED', evidenceRefs: ['r1'] }),
  step('docs', ['base']), step('base'), step('old', [], { status: 'SUPERSEDED' }),
] };

test('the web tree starts where the desktop tree starts, and opens a shared step once', () => {
  const desktop = reverseGoalLayout(plan).edges.filter(e => e.from === REVERSE_GOAL_ROOT).map(e => e.to);
  const tree = planTree(plan);
  assert.deepEqual(tree.map(r => r.node.key), desktop);
  const flat = rows => rows.flatMap(r => [[r.node.key, r.repeat], ...flat(r.children)]);
  assert.deepEqual(flat(tree), [['ship', false], ['build', false], ['base', false], ['docs', false], ['base', true]]);
});

test('a circular graph still shows every step', () => {
  const keys = planTree({ nodes: [step('a', ['b']), step('b', ['a'])] }).map(r => r.node.key);
  assert.equal(keys[0], 'a');
});

test('overview counts like the desktop and says when something was not read', () => {
  assert.deepEqual(
    (({ verified, total }) => ({ verified, total }))(workOverview({ plans: [plan], approvals: [], overview: null }).goal),
    verifiedPlanProgress(plan.nodes));
  const unread = workOverview();
  assert.equal(unread.goal.read, false);
  assert.equal(unread.team.read, false);
  assert.equal(unread.waiting.read, false);
  assert.equal(unread.money.value, 'Unknown');
  assert.equal(workOverview({ overview: linkOverview() }).team.read, false);
});

test('test payments and unreadable Stripe are never shown as money', () => {
  const money = value => workOverview({ overview: linkOverview({ money: value }) }).money.value;
  const paid = { configured: true, mode: 'live', last30Days: { revenue: { SEK: 100 }, complete: true } };
  assert.equal(money(paid), '100,00 SEK');
  assert.equal(money({ ...paid, mode: 'test' }), 'Unknown');
  assert.equal(money({ ...paid, error: 'x' }), 'Unknown');
});

test('pause and resume follow the mission state', () => {
  const can = m => missionControls({ status: 'ACTIVE', ...m });
  assert.deepEqual([can().pause, can().resume], [true, false]);
  assert.deepEqual([can({ paused: true }).pause, can({ paused: true }).resume], [false, true]);
  assert.equal(can({ cancelRequested: true }).stop, false);
  assert.equal(can({ status: 'COMPLETED' }).pause, false);
});

test('the overview passes on only bounded fields and live missions', () => {
  const out = linkOverview({
    missions: [{ id: 'mission:1', goal: 'g', status: 'ACTIVE', metadata: { secret: 1 } }, { id: 'mission:2', status: 'COMPLETED' }],
    team: { paused: false, talk: [{ text: 'private' }], tasks: [{ status: 'TAKEN', who: ['claude'], subject: 's', proof: 'p' }] },
    money: { configured: true, mode: 'live', customers: ['x'], last30Days: { revenue: {}, complete: true } },
  });
  assert.deepEqual(out.missions.map(m => m.id), ['mission:1']);
  assert.doesNotMatch(JSON.stringify(out), /secret|private|proof|customers/);
});

test('Link allows the new read and pause/resume, nothing wider', () => {
  assert.equal(permittedRemoteCall('GET', '/api/aura/workbench/link/overview'), true);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/missions/mission:1/pause'), true);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/missions/mission:1/resume'), true);
  assert.equal(permittedRemoteCall('GET', '/api/revenue/stripe'), false);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/missions/mission:1/review'), false);
});


test('a deferred or known READY mission is not counted as executing or waiting for operator approval',()=>{
 const planned=linkOverview({missions:[{id:'one',goal:'Wait',status:'ACTIVE',phase:'READY',planningDeferral:{waiting:true,code:'NO_PLANNER_AVAILABLE',retryAt:123456,secret:'fixture'}},{id:'two',goal:'Queue',status:'ACTIVE',phase:'READY'}],team:{tasks:[]}});
 assert.deepEqual(planned.missions[0].planningDeferral,{code:'NO_PLANNER_AVAILABLE',retryAt:123456});
 assert.equal(missionControls(planned.missions[0]).state,'waiting');assert.equal(missionControls(planned.missions[1]).state,'waiting');
 assert.equal(missionControls(planned.missions[0]).pause,true);
 const overview=workOverview({plans:[],approvals:[],overview:planned});assert.equal(overview.team.rows.length,0);assert.equal(overview.waiting.items.length,0);
});
