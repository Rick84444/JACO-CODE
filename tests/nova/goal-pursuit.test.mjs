// Goals must reach a verified end: replan on a stop, newest operator request first, budgets that
// measure work, and "done" only when it is shown. Real board, real mission control and real SQLite
// stores; only the planner's model call is injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createScheduledAgentBoard, moveNeedsOperator } from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';
import { classifyNovaMission, createNovaBoardAgent, novaSpecForMove } from '../../runtime/src/server/connected/novaBoardAgent.mjs';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { NovaMissionControl } from '../../runtime/src/server/connected/novaMissionControl.mjs';
import { boardMissionPlan, withObservedBoardExecutors } from '../../runtime/src/server/connected/auraPlan.mjs';
import { auraArtifactContract } from '../../gateway/src/aura-artifact-contract.mjs';
import { autoResolution } from '../../agents/lib/approval-policy.mjs';
import { checkClaims } from '../../agents/lib/claim-check.mjs';
const pursuitModule = await import('../../runtime/src/server/connected/goalPursuit.mjs').catch(() => ({}));

const MIN = 60_000;
const artifact = objective => auraArtifactContract({ goal: 'Reach the goal', objective, nodeTitle: objective });
const step = (key, extra = {}) => ({ key, title: key.toUpperCase(), objective: `Do ${key}`, contract: artifact(`Do ${key}`), ...extra });

function fixture(t, { planner = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-goal-pursuit-'));
  const f = { root, now: Date.now(), model: { provider: 'gemini', model: 'first', by: 'operator' }, events: [] };
  const file = path.join(root, 'board.sqlite');
  const open = () => {
    f.board = createScheduledAgentBoard({ file, now: () => Math.floor(f.now / 1000) });
    f.bus = new DurableMissionBus(path.join(root, 'bus'));
    f.control = new NovaMissionControl(f.bus, { now: () => f.now, modelChoice: () => f.model, allowedTasks: ['repo-list', 'repo-read', 'repo-write', 'web-fetch', 'shell'] });
    f.agent = createNovaBoardAgent({ board: f.board, novaMissions: f.control, now: () => f.now, onEvent: e => f.events.push(e) });
    f.pursuit = pursuitModule.createGoalPursuit?.({ board: f.board, now: () => f.now, observationTasks: ['web-fetch', 'repo-read', 'repo-list'],
      plan: planner.plan || (async () => { throw new Error('PLANNER_PROVIDER_UNAVAILABLE'); }),
      revise: planner.revise || (async () => { throw new Error('PLANNER_PROVIDER_UNAVAILABLE'); }) });
  };
  open();
  f.restart = () => { f.board.close(); f.bus.close(); open(); };
  t.after(() => { f.board.close(); f.bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  f.goal = (id, moves, extra = {}) => f.board.createMission({ id: `goal:${id}`, title: id, objective: `Reach ${id}`, intuition: `Operator wants ${id}`, moves, operatorRequested: true, ...extra });
  f.move = (id, key) => f.board.mission(`goal:${id}`).moves.find(m => m.key === key);
  // One real Nova step: claim, begin, finish with a receipt.
  f.act = (id, receipt = { ok: true, verified: true, result: { output: 'found it' } }, task = { type: 'web-fetch', data: { url: 'https://example.com/' } }) => {
    const { token } = f.control.claim(id, 'nova');
    const action = f.control.begin(id, { owner: 'nova', token, task });
    return f.control.finish(id, { owner: 'nova', token, actionId: action.id, receipt });
  };
  f.release = (id, body) => { const { token } = f.control.claim(id, 'nova'); return f.control.release(id, { owner: 'nova', token, ...body }); };
  f.complete = async id => {
    f.act(id);
    f.release(id, { completionProposed: true, completionReason: 'The page was read and it says found it [#1].' });
    f.control.resolve(id, { decision: 'confirm', note: 'operator checked' });
    return f.agent.tick();
  };
  return f;
}

test('RC2: a mission stopped by its budget frees the board and says why', async t => {
  const f = fixture(t);
  f.goal('old', [step('a')]);
  const { started } = await f.agent.tick();
  f.release(started, { error: 'CODING_CONTRACT_DURATION_EXCEEDED' });
  const result = await f.agent.tick();
  assert.match(String(result.failed), /^NOVA_BUDGET_EXHAUSTED/);
  assert.equal(f.move('old', 'a').status, 'FAILED');
  assert.equal(f.control.get(started).status, 'CANCELLED', 'the ended attempt cannot be resumed beside its replacement');
  f.goal('new', [step('b')]);
  assert.ok((await f.agent.tick()).started);
});

test('RC2: a step the planner cannot do is failed for replanning, not waited for', async t => {
  const f = fixture(t);
  f.goal('g', [step('a')]);
  const { started } = await f.agent.tick();
  f.release(started, { error: 'PLANNER_BLOCKED:no allowed tool can edit this site' });
  assert.match(String((await f.agent.tick()).failed), /^NOVA_PLANNER_BLOCKED:no allowed tool/);
});

test('RC2: waiting for the operator parks the step and the next goal starts', async t => {
  const f = fixture(t);
  f.goal('old', [step('a')]);
  const { started } = await f.agent.tick();
  f.control.pause(started);
  assert.equal((await f.agent.tick()).deferred, started);
  assert.equal(f.move('old', 'a').status, 'RESERVED', 'a paused step is neither failed nor given away');
  f.goal('new', [step('b')]);
  assert.ok((await f.agent.tick()).started);
  assert.ok(f.control.get(started).paused, 'nothing resumes it for the operator');
});

test('RC2: a policy refusal waits for the operator and is never replanned around', async t => {
  const f = fixture(t);
  f.goal('g', [step('a')]);
  const { started } = await f.agent.tick();
  f.release(started, { error: 'PLANNER_BLOCKED:OPERATOR_APPROVAL_REQUIRED for this action' });
  assert.equal((await f.agent.tick()).deferred, started);
  assert.equal(f.move('g', 'a').status, 'RESERVED');
  assert.equal(f.control.get(started).status, 'BLOCKED');
});

test('RC2: a step Nova refuses to create fails once instead of throwing on every tick', async t => {
  const f = fixture(t);
  f.goal('bad', [step('a', { contract: { ...artifact('x'), allowed_tasks: ['no-such-task'] } })]);
  assert.match(String((await f.agent.tick()).failed), /^NOVA_CREATE_REFUSED:INVALID_MISSION_ALLOWED_TASKS/);
});

test('RC3: the newest operator goal starts first, also when an older goal has the same score', async t => {
  const f = fixture(t);
  f.goal('old', [step('a')]); f.now += 5000;
  f.goal('new', [step('b')]);
  const { started } = await f.agent.tick();
  assert.equal(f.control.get(started).metadata.parent.graphId, 'goal:new');
});

test('RC3: work an agent submits does not pass the operator goal', async t => {
  const f = fixture(t);
  f.goal('mine', [step('a')]); f.now += 5000;
  f.board.createMission({ id: 'agent-work', title: 'x', objective: 'x', source: 'planner', moves: [step('b')] });
  const { started } = await f.agent.tick();
  assert.equal(f.control.get(started).metadata.parent.graphId, 'goal:mine');
});

test('RC3: running old work yields between steps to a newer goal and resumes afterwards with its receipts', async t => {
  const f = fixture(t);
  f.goal('old', [step('a')]);
  const old = (await f.agent.tick()).started;
  f.act(old);
  f.now += 5000; f.goal('new', [step('b')]);
  assert.equal((await f.agent.tick()).yielded, old);
  assert.throws(() => f.control.claim(old, 'nova'), /MISSION_NOT_CURRENT/, 'the running loop hears that it lost the queue');
  const next = (await f.agent.tick()).started;
  assert.equal(f.control.get(next).metadata.parent.graphId, 'goal:new');
  f.now += 3 * MIN;
  assert.equal((await f.agent.tick()).waiting, next, 'an elapsed retry does not take the lane back');
  await f.complete(next);
  assert.equal((await f.agent.tick()).waiting, old);
  assert.equal(f.control.current('nova').id, old);
  assert.equal(f.control.get(old).receipts.length, 1);
});

test('RC3: yielding while a step executes keeps the receipt and never repeats the step', async t => {
  const f = fixture(t);
  f.goal('old', [step('a')]);
  const old = (await f.agent.tick()).started;
  const { token } = f.control.claim(old, 'nova');
  const action = f.control.begin(old, { owner: 'nova', token, task: { type: 'web-fetch', data: { url: 'https://example.com/' } } });
  f.now += 5000; f.goal('new', [step('b')]);
  assert.equal((await f.agent.tick()).yielded, old);
  f.control.finish(old, { owner: 'nova', token, actionId: action.id, receipt: { ok: true, verified: true } });
  assert.equal(f.control.current('nova'), null, 'the finished step does not put old work back at the head');
  assert.ok((await f.agent.tick()).started);
});

test('RC4: standing back for a newer goal uses no working time, also after a restart; resumed work does', async t => {
  const f = fixture(t);
  f.goal('old', [step('a')]);
  const old = (await f.agent.tick()).started, left = () => f.control.get(old).remainingBudget.max_duration_ms;
  f.act(old);
  f.now += 5000; f.goal('new', [step('b')]);
  assert.equal((await f.agent.tick()).yielded, old);
  const at = left();
  f.now += 3 * MIN; assert.equal(left(), at);
  f.restart(); f.now += 7 * MIN; assert.equal(left(), at);
  await f.complete((await f.agent.tick()).started);
  assert.equal((await f.agent.tick()).waiting, old);
  assert.equal(left(), at, 'waiting in the queue was not charged on resuming either');
  const { token } = f.control.claim(old, 'nova'); f.now += 2000;
  assert.equal(left(), at - 2000, 'work is charged again');
  f.control.release(old, { owner: 'nova', token });
});

test('RC2: three steps from before the working-time budget cannot close the lane', async t => {
  const f = fixture(t), stuck = [];
  // As found on an installed 0.25.30: parked before any step ran, wall-clock budget long gone, model replaced since.
  for (const id of ['one', 'two', 'three']) {
    f.goal(id, [step('a')]);
    const { started } = await f.agent.tick(); stuck.push(started);
    f.control.db.prepare('UPDATE nova_sessions SET budget_started_at=?,budget_active_ms=NULL,budget_touched_at=NULL WHERE mission_id=?').run(f.now, started);
    f.bus.event('NOVA_PLANNING_DEFERRED', { missionId: started, payload: { code: 'RUNTIME_PREFLIGHT_UNAVAILABLE', attempt: 1, retryAt: f.now + 2 * MIN } });
    assert.equal((await f.agent.tick()).deferred, started);
  }
  f.goal('fresh', [step('b')]);
  assert.equal((await f.agent.tick()).idle, 'WAITING_PLANNING_RECOVERY', 'the reported state: nothing new starts');
  f.model = { provider: 'chatgpt-plan', model: 'second', by: 'operator' };
  f.now += 3 * 24 * 60 * MIN; f.restart();
  let started = null;
  for (let i = 0; i < 5 && !started; i++) started = (await f.agent.tick()).started;
  assert.equal(f.control.get(started).metadata.parent.graphId, 'goal:fresh');
  for (const id of stuck) assert.equal(f.control.get(id).receipts.length, 0, 'nothing was run on their behalf');
});

test('RC4: sleep and restarts do not use the duration budget; work does', t => {
  const f = fixture(t);
  const m = f.control.create({ goal: 'Work', idempotencyKey: 'dur', contract: artifact('Work') });
  f.act(m.id);
  f.now += 9 * 60 * MIN; // the night
  f.restart();
  f.act(m.id);
  assert.ok(f.control.get(m.id).remainingBudget.max_duration_ms > 59 * MIN);
  for (let i = 0; i < 7; i++) { f.now += 9 * MIN; if (f.control.get(m.id).status === 'ACTIVE') { try { f.act(m.id); } catch (e) { assert.match(e.message, /DURATION_EXCEEDED/); } } }
  assert.equal(f.control.get(m.id).status, 'BLOCKED', 'an hour of actual work still ends the budget');
});

test('RC5: after the operator changes model the step starts again on the new choice', async t => {
  const f = fixture(t);
  f.goal('g', [step('a')]);
  const first = (await f.agent.tick()).started;
  f.model = { provider: 'gemini', model: 'second', by: 'operator' };
  f.release(first, { error: 'PLANNER_BLOCKED:AURA_MISSION_MODEL_CHANGED' });
  assert.equal((await f.agent.tick()).deferred, first, 'a short change back is still possible');
  f.now += 11 * MIN;
  assert.equal((await f.agent.tick()).restarted, first);
  const second = (await f.agent.tick()).started;
  assert.deepEqual(f.control.get(second).metadata.modelPin, { provider: 'gemini', model: 'second' });
  assert.equal(f.control.get(first).status, 'CANCELLED');
});

test('RC1: a failed step is replaced by new subgoals, dependents follow, intuition and proof stay', async t => {
  const calls = [];
  const f = fixture(t, { planner: { revise: async input => { calls.push(input); return { goal_met: false, reason: 'Use the public API instead', steps: [
    { key: 'find', title: 'Find the API', objective: 'Find the API' }, { key: 'use', title: 'Use the API', objective: 'Use the API', dependencies: ['find'] }] }; } } });
  f.goal('g', [step('a'), step('b', { dependencies: ['a'] }), step('c', { dependencies: ['b'] })]);
  await f.complete((await f.agent.tick()).started);
  const { started } = await f.agent.tick();
  f.release(started, { error: 'PLANNER_BLOCKED:the page needs a script' });
  await f.agent.tick();
  await f.pursuit.tick();
  assert.match(calls[0].failed.reason, /the page needs a script/);
  assert.equal(calls[0].moves.find(m => m.key === 'a').status, 'VERIFIED');
  const m = f.board.mission('goal:g');
  assert.equal(m.status, 'ACTIVE');
  assert.equal(m.intuition, 'Operator wants g');
  assert.equal(f.move('g', 'a').status, 'VERIFIED');
  assert.equal(f.move('g', 'b').status, 'SUPERSEDED');
  const find = m.moves.find(x => x.title === 'Find the API'), use = m.moves.find(x => x.title === 'Use the API');
  assert.deepEqual(find.dependencies, ['a']); assert.deepEqual(use.dependencies, [find.key]);
  assert.deepEqual(f.move('g', 'c').dependencies, [use.key]);
  assert.deepEqual(find.contract.scope, artifact('x').scope, 'scope is inherited');
  assert.match(find.contract.objective, /^Find the API/);
  assert.equal(f.control.get((await f.agent.tick()).started).metadata.parent.nodeKey, find.key);
  assert.equal(boardMissionPlan(m).changes[0].reason, 'Use the public API instead');
});

test('RC1: Nova itself can ask for a new approach with subgoals', async t => {
  const f = fixture(t);
  f.goal('g', [step('a')]);
  const { started } = await f.agent.tick();
  f.release(started, { replanRequest: { reason: 'Two parts', subgoals: [{ title: 'One', objective: 'First part' }, { title: 'Two', objective: 'Second part' }] } });
  await f.agent.tick(); await f.pursuit.tick();
  assert.deepEqual(f.board.mission('goal:g').moves.map(m => m.title), ['A', 'One', 'Two'], 'its own split needs no second model call');
});

test('RC1: an unknown outcome is observed read-only first and never repeated blindly', async t => {
  const f = fixture(t);
  f.goal('g', [step('a')]);
  const { started } = await f.agent.tick();
  f.act(started, { ok: false, verified: false, outcomeUnknown: true, error: 'LOST' });
  assert.equal((await f.agent.tick()).failed, 'NOVA_OUTCOME_UNKNOWN_NOT_RETRIED');
  await f.pursuit.tick();
  const [, look, finish] = f.board.mission('goal:g').moves;
  assert.deepEqual(look.contract.allowed_tasks, ['web-fetch', 'repo-read', 'repo-list']);
  assert.deepEqual(finish.dependencies, [look.key]);
  assert.match(finish.objective, /only what is missing/i);
  const seen = (await f.agent.tick()).started;
  assert.throws(() => f.act(seen, undefined, { type: 'repo-write', data: { path: 'artifacts/aura/x.md', content: 'x' } }), /NOT_ALLOWED/);
});

test('RC1: replacement steps keep the operator hold and lose an old approval', async t => {
  const f = fixture(t, { planner: { revise: async () => ({ goal_met: false, reason: 'r', steps: [{ key: 'x', title: 'X', objective: 'X' }] }) } });
  f.goal('g', [step('pay', { contract: { ...artifact('pay'), consequence: 'FINANCIAL', external_spend: 5 } })]);
  f.board.approveMove('goal:g', 'pay');
  const bp = f.board.activate({ agent: 'chat:Claude' });
  f.board.fail(bp.assignment.id, { token: bp.lease.token, reason: 'the shop was closed' });
  await f.pursuit.tick();
  const x = f.board.mission('goal:g').moves.find(m => m.title === 'X');
  assert.equal(moveNeedsOperator(x.contract), true);
  assert.equal(x.status, 'HELD');
});

test('RC1: a step the operator cancelled is not brought back', async t => {
  let asked = 0;
  const f = fixture(t, { planner: { revise: async () => { asked++; return { goal_met: false, steps: [{ title: 'X', objective: 'X' }] }; } } });
  f.goal('g', [step('a')]);
  const { started } = await f.agent.tick();
  f.control.requestCancel(started);
  await f.agent.tick(); await f.pursuit.tick(); f.now += 60 * MIN; await f.pursuit.tick();
  assert.equal(asked, 0);
  assert.equal(boardMissionPlan(f.board.mission('goal:g')).pickup.cause, 'WAITING_OPERATOR');
});

test('RC1: replanning is bounded, survives a restart and then asks the operator', async t => {
  let n = 0;
  const f = fixture(t, { planner: { revise: async () => ({ goal_met: false, reason: 'again', steps: [{ key: 'again', title: `Try ${++n}`, objective: `Try ${n}` }] }) } });
  f.goal('g', [step('a')]);
  for (let i = 0; i < 12; i++) {
    const { started } = await f.agent.tick();
    if (!started) break;
    f.release(started, { error: 'PLANNER_BLOCKED:still not possible' });
    await f.agent.tick(); await f.pursuit.tick();
    if (i === 3) f.restart();
  }
  assert.equal(n, 8);
  const plan = boardMissionPlan(f.board.mission('goal:g'));
  assert.equal(plan.pickup.cause, 'WAITING_OPERATOR');
});

test('RC6: a goal whose planning failed is planned later, also after a restart', async t => {
  let up = false;
  const f = fixture(t, { planner: { plan: async id => { if (!up) throw new Error('PLANNER_PROVIDER_UNAVAILABLE'); return { title: id, objective: 'o', intuition: 'i', moves: [step('a')] }; } } });
  await assert.rejects(f.pursuit.planGoal('g1'), /UNAVAILABLE/);
  await f.pursuit.tick();
  f.restart(); up = true; f.now += 2 * MIN;
  await f.pursuit.tick();
  assert.equal(f.board.mission('goal:g1').status, 'ACTIVE');
  assert.equal((await f.pursuit.tick()).idle, true, 'planned once');
});

test('RC3: a slow planner does not move an older request past a newer one, also after a restart', async t => {
  const gate = {}; let up = false;
  const f = fixture(t, { planner: { plan: id => up ? Promise.resolve({ title: id, objective: 'o', intuition: 'i', moves: [step('a')] })
    : id === 'A' ? Promise.reject(new Error('PLANNER_PROVIDER_UNAVAILABLE')) : new Promise(r => { gate[id] = r; }) } });
  await assert.rejects(f.pursuit.planGoal('A'));
  f.now += 2000;
  const b = f.pursuit.planGoal('B');
  gate.B({ title: 'B', objective: 'o', intuition: 'i', moves: [step('a')] }); await b;
  f.restart(); up = true; f.now += 5 * MIN;
  await f.pursuit.tick();
  const at = id => f.board.mission(`goal:${id}`).requested_at;
  assert.ok(at('A') < at('B'), `${at('A')} < ${at('B')}`);
  assert.equal(f.control.get((await f.agent.tick()).started).metadata.parent.graphId, 'goal:B');
  f.board.prioritizeMission('goal:A');
  assert.ok(at('A') > at('B'), 'asking for it again does');
});

test('RC6: a goal the operator ended is not planned again', async t => {
  let calls = 0;
  const f = fixture(t, { planner: { plan: async () => { calls++; throw new Error('PLAN_GOAL_NOT_ACTIVE'); } } });
  await assert.rejects(f.pursuit.planGoal('g1'));
  f.now += 60 * MIN; await f.pursuit.tick();
  assert.equal(calls, 1);
});

test('RC7: all steps done is not goal done; missing steps are added until the goal is met', async t => {
  let met = false;
  const f = fixture(t, { planner: { revise: async input => { assert.equal(input.failed, null); assert.match(input.moves[0].result, /found it/);
    return met ? { goal_met: true, reason: 'The report exists', steps: [] } : { goal_met: false, reason: 'No report yet', steps: [{ key: 'r', title: 'Write report', objective: 'Write report' }] }; } } });
  f.goal('g', [step('a')], { verifyGoal: true });
  await f.complete((await f.agent.tick()).started);
  assert.equal(f.board.mission('goal:g').status, 'ACTIVE');
  assert.equal(boardMissionPlan(f.board.mission('goal:g')).pickup.cause, 'VERIFYING_GOAL');
  await f.pursuit.tick();
  assert.equal(f.board.mission('goal:g').moves.length, 2);
  met = true;
  await f.complete((await f.agent.tick()).started);
  await f.pursuit.tick();
  assert.equal(f.board.mission('goal:g').status, 'VERIFIED');
  assert.equal(f.board.mission('goal:g').goal_check_reason, 'The report exists');
});

test('RC7: "done" without steps from the planner is not accepted as an answer either way', async t => {
  const f = fixture(t, { planner: { revise: async () => ({ goal_met: false, reason: 'no', steps: [] }) } });
  f.goal('g', [step('a')], { verifyGoal: true });
  await f.complete((await f.agent.tick()).started);
  await f.pursuit.tick();
  assert.equal(f.board.mission('goal:g').status, 'ACTIVE');
});

const cited = { cited: [1], ok: true }, okReceipt = { ok: true, verified: true, type: 'web-fetch', actionId: 'm:turn:1', result: { output: 'Version 3 released' } };
const awaiting = { id: 'm', source: 'gameboard', status: 'AWAITING_VERIFICATION', goal: 'Read the page', receipts: [okReceipt] };

test('RC7: a board step is not confirmed on an uncited or unmet answer', () => {
  const run = (extra) => autoResolution(awaiting, { level: 5, evidence: cited, claimCheck: { ok: true, objective: { verdict: 'met' } }, ...extra });
  assert.equal(run({}).decision, 'confirm');
  assert.equal(run({ evidence: { cited: [], ok: false }, claimCheck: { ok: false, uncited: true } }).decision, 'resume');
  assert.equal(run({ evidence: null, claimCheck: null }).decision, 'resume');
  assert.equal(run({ claimCheck: { ok: false, objective: { verdict: 'not_met', why: 'no file' } } }).decision, 'resume');
  assert.equal(run({ claimCheck: { ok: false, objective: { verdict: 'not_met' } }, claimResumes: 2 }), null);
});

test('RC7: the judge is asked whether the objective is met, and its absence is reported', async () => {
  const env = { JACO_CLAIM_JUDGE_URL: 'http://judge', JACO_CLAIM_JUDGE_MODEL: 'j' };
  let asked;
  const fetchImpl = verdict => async (_url, init) => { asked = JSON.parse(init.body).messages[1].content;
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ verdicts: [{ id: 'C0', verdict: 'supported' }], objective: verdict }) } }] }) }; };
  const check = verdict => checkClaims('Version 3 was released today [#1].', [okReceipt], { env, objective: 'Publish version 4', fetchImpl: fetchImpl(verdict) });
  const no = await check({ verdict: 'not_met', why: 'only version 3' });
  assert.match(asked, /Publish version 4/);
  assert.equal(no.ok, false); assert.equal(no.objective.why, 'only version 3');
  assert.equal((await check({ verdict: 'met' })).ok, true);
  assert.equal((await check(undefined)).ok, false, 'a judge that does not answer the question has not shown it');
  const none = await checkClaims('Version 3 was released today [#1].', [okReceipt], { env, objective: 'Read', fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(none.objective.verdict, 'unjudged');
  const uncited = await checkClaims('I did everything you asked for.', [okReceipt], { env, objective: 'Read', fetchImpl: fetchImpl({ verdict: 'met' }) });
  assert.equal(uncited.ok, false); assert.equal(uncited.uncited, true);
});

test('RC7: a board step nobody could judge waits for the operator instead of being confirmed', async () => {
  const goal = 'Create report.pdf with the yearly totals', answer = 'I looked at the file. [#1]';
  const env = { JACO_CLAIM_JUDGE_URL: 'http://judge', JACO_CLAIM_JUDGE_MODEL: 'j' };
  const reply = verdict => async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ verdicts: [], objective: { verdict } }) } }] }) });
  const decide = async (fetchImpl, level) => autoResolution({ ...awaiting, goal }, { level, evidence: cited,
    claimCheck: await checkClaims(answer, [okReceipt], { env, objective: goal, fetchImpl }) })?.decision ?? null;
  for (const level of [1, 3, 5]) {
    assert.equal(await decide(async () => { throw new Error('down'); }, level), null, `level ${level}`);
    assert.equal(await decide(reply('met'), level), 'confirm');
    assert.equal(await decide(reply('not_met'), level), 'resume');
  }
});

test('RC7: a check without an explicit verdict on the objective never confirms a board step', async () => {
  const partial = await checkClaims('I looked at the file. [#1]', [okReceipt], { env: {}, fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(partial.ok, true); assert.equal(partial.objective, undefined);
  for (const claimCheck of [partial, { ok: true }, { ok: true, objective: null }, { ok: true, objective: { verdict: 'MET?' } }])
    for (const level of [1, 3, 5]) assert.equal(autoResolution(awaiting, { level, evidence: cited, claimCheck }), null);
  // Only Gameboard steps carry an objective; other missions keep their rule.
  assert.equal(autoResolution({ ...awaiting, source: 'operator' }, { level: 5, evidence: cited, claimCheck: { ok: true } }).decision, 'confirm');
});

test('RC7: the operator sees why an unjudged step waits', () => {
  const now = Date.now(), at = new Date(now - 600_000).toISOString();
  const next = classifyNovaMission({ id: 'm', status: 'AWAITING_VERIFICATION', receipts: [okReceipt],
    completion: { at, answered: true, corrections: 0, check: { ok: true, objective: { verdict: 'unjudged' } } } }, { now });
  assert.equal(next.action, 'wait'); assert.equal(next.park, 'WAITING_OPERATOR'); assert.match(next.summary, /No independent model/);
});

test('RC7: a result that stays unproven after two corrections is replanned', async t => {
  const f = fixture(t);
  f.goal('g', [step('a')]);
  const { started } = await f.agent.tick();
  f.act(started);
  for (let i = 0; i < 3; i++) {
    f.release(started, { completionProposed: true, completionReason: 'Everything is done and works.' });
    const seq = f.bus.lastMissionEvent(started, 'NOVA_PLANNING_RESULT').seq;
    f.bus.event('NOVA_CLAIM_CHECK', { missionId: started, payload: { planSeq: seq, ok: false, uncited: true } });
    if (i < 2) { assert.ok((await f.agent.tick()).waiting);
      f.control.resolveAutomatic(started, { decision: 'resume', note: 'auto-resumed: answer contradicted by its own evidence: 1' });
      assert.match(f.control.get(started).answerReview.rejected[0].problem, /cite/i); }
  }
  assert.match(String((await f.agent.tick()).failed), /^NOVA_RESULT_NOT_PROVEN/);
});

test('a later step receives the verified result of the steps it depends on', async t => {
  const f = fixture(t);
  f.goal('g', [step('a'), step('b', { dependencies: ['a'] })]);
  await f.complete((await f.agent.tick()).started);
  const spec = novaSpecForMove(f.board.activate({ agent: 'computer:nova' }));
  assert.match(spec.parent.dependencyResults[0].result, /found it/);
});

test('a step parked for the operator is shown as waiting for the operator', async t => {
  const f = fixture(t);
  f.goal('g', [step('a')]);
  const { started } = await f.agent.tick();
  f.release(started, { error: 'PLANNER_BLOCKED:OPERATOR_APPROVAL_REQUIRED' });
  await f.agent.tick();
  const [m] = withObservedBoardExecutors(f.board.view(), id => f.control.get(id), { now: f.now });
  assert.equal(boardMissionPlan(m, { now: f.now }).pickup.cause, 'WAITING_EXECUTOR_OPERATOR');
});
