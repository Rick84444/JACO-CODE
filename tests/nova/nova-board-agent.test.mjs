// Nova as one agent on the runtime Gameboard: it takes moves like any agent, runs each as one
// Nova mission and reports the durable outcome. Uncertain outcomes fail closed, never retried.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createScheduledAgentBoard } from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';
import { createNovaBoardAgent, classifyNovaMission, novaSpecForMove } from '../../runtime/src/server/connected/novaBoardAgent.mjs';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { NovaMissionControl } from '../../runtime/src/server/connected/novaMissionControl.mjs';
import { projectNodeContract } from '../../gateway/src/seer-project.mjs';
import { withObservedBoardExecutors, boardMissionPlan } from '../../runtime/src/server/connected/auraPlan.mjs';

function boardWith(moves) {
  let seq = 0;
  const board = createScheduledAgentBoard({ db: new DatabaseSync(':memory:'), uid: () => `00000000-0000-0000-0000-${String(++seq).padStart(12, '0')}` });
  const mission = board.createMission({ id: 'goal:g1', title: 'Goal', objective: 'Reach the goal', intuition: 'The operator intuition', moves });
  return { board, mission };
}

function fakeNova() {
  const missions = new Map();
  return {
    missions,
    create(spec) { const id = `nova-${missions.size + 1}`; missions.set(id, { id, status: 'ACTIVE', receipts: [], metadata: { parent: spec.parent }, spec }); return missions.get(id); },
    get(id) { if (!missions.has(id)) throw new Error('NOVA_MISSION_NOT_FOUND'); return missions.get(id); },
    requestCancel(id) { const m = this.get(id); if (m.status !== 'DONE' && m.status !== 'CANCELLED') m.status = 'CANCELLED'; return m; },
  };
}

test('Nova takes a move, runs it as one mission, and a verified mission unlocks the next move', async () => {
  const { board } = boardWith([
    { key: 'a', title: 'A', objective: 'Do A' },
    { key: 'b', title: 'B', objective: 'Do B', dependencies: ['a'] },
  ]);
  const nova = fakeNova();
  const agent = createNovaBoardAgent({ board, novaMissions: nova });
  assert.deepEqual(await agent.tick(), { started: 'nova-1' });
  assert.equal(nova.missions.get('nova-1').spec.parent.nodeKey, 'a');
  assert.equal(nova.missions.get('nova-1').spec.parent.intuitionStatement, 'The operator intuition');
  assert.deepEqual(await agent.tick(), { waiting: 'nova-1' }, 'resumes its own lease, never starts a second mission');
  assert.equal(nova.missions.size, 1);
  Object.assign(nova.missions.get('nova-1'), { status: 'DONE', receipts: [{ ok: true, verified: true, actionId: 'x:1' }], verifiedEvidenceRefs: ['nova:nova-1:receipt:x:1'] });
  assert.deepEqual(await agent.tick(), { verified: 'nova-1' });
  assert.deepEqual(await agent.tick(), { started: 'nova-2' });
  assert.equal(nova.missions.get('nova-2').spec.parent.nodeKey, 'b');
});

test('an uncertain Nova outcome fails the move for replanning instead of running it again', async () => {
  const { board, mission } = boardWith([{ key: 'a', title: 'A', objective: 'Do A' }]);
  const nova = fakeNova();
  const agent = createNovaBoardAgent({ board, novaMissions: nova });
  await agent.tick();
  Object.assign(nova.missions.get('nova-1'), { status: 'BLOCKED', phase: 'INTERRUPTED' });
  assert.deepEqual(await agent.tick(), { failed: 'NOVA_OUTCOME_UNKNOWN_NOT_RETRIED' });
  assert.equal(board.mission(mission.id).status, 'NEEDS_REPLAN');
  assert.deepEqual(await agent.tick(), { idle: 'NO_EXECUTABLE_MOVE' });
  assert.equal(nova.missions.size, 1);
});

test('Nova does not take moves held for the operator, and waits while Nova itself waits on the operator', async () => {
  const { board } = boardWith([{ key: 'pay', title: 'Pay', objective: 'Pay invoice', contract: { consequence: 'FINANCIAL', external_spend: 5 } }]);
  const nova = fakeNova();
  const agent = createNovaBoardAgent({ board, novaMissions: nova });
  assert.deepEqual(await agent.tick(), { idle: 'WAITING_ON_OPERATOR_APPROVAL' });
  assert.equal(classifyNovaMission({ status: 'BLOCKED', spendApprovalPending: true }).action, 'wait');
  assert.equal(classifyNovaMission({ status: 'DONE', verifiedEvidenceRefs: [] }).action, 'fail');
  assert.equal(classifyNovaMission({ status: 'DONE', contract: {}, contractStatus: { machineVerified: false }, verifiedEvidenceRefs: ['r'] }).reason, 'NOVA_CONTRACT_NOT_MACHINE_VERIFIED');
  assert.equal(classifyNovaMission({ status: 'CANCELLED' }).reason, 'NOVA_MISSION_CANCELLED');
});

test('the move spec is accepted by the real Nova mission control', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-nova-board-'));
  const bus = new DurableMissionBus(path.join(root, 'bus'));
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const control = new NovaMissionControl(bus);
  const { board } = boardWith([{ key: 'a', title: 'Read', objective: 'Read the README and summarise it', contract: { acceptance: { summary: true } } }]);
  const blueprint = board.activate({ agent: 'computer:nova', capabilities: ['nova'] });
  const spec = novaSpecForMove(blueprint);
  assert.equal(spec.contract, null, 'board-only keys never reach Nova as a coding contract');
  const created = control.create(spec);
  assert.equal(created.status, 'ACTIVE');
  assert.equal(created.metadata.parent.graphId, 'goal:g1');
  assert.equal(control.create(spec).id, created.id, 'the same assignment never creates a second mission');
});

test('a project coding contract keeps its acceptance criteria and the operator task restriction', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-nova-board-'));
  const bus = new DurableMissionBus(path.join(root, 'bus'));
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const control = new NovaMissionControl(bus);
  const coding = projectNodeContract({ title: 'Fix', objective: 'Fix the failing test', mainGoal: 'Fix the failing test', projectRoot: root });
  const { board } = boardWith([{ key: 'a', title: 'Fix', objective: 'Fix the failing test',
    contract: { ...coding, project_root: root, allowed_tasks: ['repo-read'] } }]);
  const spec = novaSpecForMove(board.activate({ agent: 'computer:nova', capabilities: ['nova'] }));
  assert.ok(spec.contract?.acceptance?.length, 'acceptance criteria reach Nova');
  assert.deepEqual(spec.allowedTasks, ['repo-read']);
  assert.equal(spec.contract.allowed_tasks, undefined);
  const created = control.create(spec);
  assert.deepEqual(created.metadata.allowedTasks, ['repo-read'], 'Nova runs only the operator-restricted tasks');
});

test('cancelling a board mission cancels the Nova mission bound to it', async () => {
  const { board } = boardWith([{ key: 'a', title: 'A', objective: 'Do A' }]);
  const nova = fakeNova();
  const agent = createNovaBoardAgent({ board, novaMissions: nova });
  assert.deepEqual(await agent.tick(), { started: 'nova-1' });
  board.cancelMission('goal:g1', { reason: 'operator' });
  await agent.tick();
  assert.equal(nova.missions.get('nova-1').status, 'CANCELLED');
});

test('a live planning blocker is surfaced without releasing the original reserved mission',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-blocked-planner-'));
  const bus=new DurableMissionBus(path.join(root,'bus'));
  t.after(()=>{bus.close();fs.rmSync(root,{recursive:true,force:true});});
  const original={provider:'gemini',model:'gemini-test',by:'operator'};
  let selected=original;
  const control=new NovaMissionControl(bus,{modelChoice:()=>selected});
  const {board}=boardWith([{key:'a',title:'A',objective:'Inspect runtime'}]);
  const agent=createNovaBoardAgent({board,novaMissions:control});
  const {started}=await agent.tick();
  const {token}=control.claim(started,'nova');
  selected={provider:'gemini',model:'different-test',by:'operator'};
  control.release(started,{owner:'nova',token,error:'PLANNER_BLOCKED:AURA_MISSION_MODEL_CHANGED'});
  const blocked=control.get(started);
  assert.equal(blocked.status,'BLOCKED');
  assert.equal(blocked.planningBlocker?.code,'AURA_MISSION_MODEL_CHANGED');
  assert.match(classifyNovaMission(blocked).summary,/AURA_MISSION_MODEL_CHANGED/);
  assert.deepEqual(await agent.tick(),{waiting:started});
  assert.equal(board.mission('goal:g1').moves[0].status,'RESERVED');
  const observed=withObservedBoardExecutors(board.view(),id=>control.get(id));
  assert.equal(boardMissionPlan(observed[0]).pickup.cause,'WAITING_MODEL');
  assert.equal(boardMissionPlan(observed[0]).nodes[0].blocker,'AURA_MISSION_MODEL_CHANGED');
  assert.equal(board.mission('goal:g1').moves[0].status,'RESERVED','projection never mutates the durable move');
  const wrong=withObservedBoardExecutors(board.view(),id=>({...control.get(id),metadata:{parent:{graphId:'different',nodeKey:'a'}}}));
  assert.equal(wrong[0].moves[0].executorObservation,undefined,'never join merely by a handoff ref');
  assert.deepEqual(control.recoverModelSelection(selected),[],'a different model may not rebind the reserved mission');
  selected=original;
  assert.deepEqual(control.recoverModelSelection(original),[started],'the same explicit pin can recover the same mission');
  assert.equal(control.get(started).planningBlocker,null);
  assert.equal(boardMissionPlan(withObservedBoardExecutors(board.view(),id=>control.get(id))[0]).pickup.cause,'MOVE_RESERVED');
  assert.deepEqual(await agent.tick(),{waiting:started});
  assert.equal(bus.listMissions(10).length,1);
});

test('identical text in distinct Gameboard moves cannot bind the same Nova mission', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-nova-parent-'));
  const bus = new DurableMissionBus(path.join(root, 'bus'));
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const control = new NovaMissionControl(bus);
  const a = { goal: 'Inspect the runtime status and report', source: 'gameboard', idempotencyKey: 'gameboard:assignment-a', parent: { graphId: 'goal:a', nodeKey: 'check', mainGoal: 'A' } };
  const b = { ...a, idempotencyKey: 'gameboard:assignment-b', parent: { graphId: 'goal:b', nodeKey: 'check', mainGoal: 'B' } };
  const first = control.create(a);
  const second = control.create(b);
  assert.notEqual(first.id, second.id, 'same objective text is not the same assignment');
  assert.equal(second.metadata.parent.graphId, 'goal:b');
  assert.equal(control.create(a).id, first.id, 'the exact original request resumes its own mission');
});

test('a stale executor binding cannot complete a different Gameboard move', async () => {
  const { board, mission } = boardWith([{ key: 'a', title: 'A', objective: 'Do A' }]);
  const nova = fakeNova();
  const agent = createNovaBoardAgent({ board, novaMissions: nova });
  const { started } = await agent.tick();
  Object.assign(nova.missions.get(started), { status: 'DONE', metadata: { parent: { graphId: 'goal:other', nodeKey: 'a' } }, verifiedEvidenceRefs: ['nova:foreign:receipt:x'] });
  assert.deepEqual(await agent.tick(), { failed: 'NOVA_BINDING_IDENTITY_MISMATCH' });
  assert.equal(board.mission(mission.id).status, 'NEEDS_REPLAN');
});

test('the same assignment key cannot point to another Gameboard parent', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-nova-key-parent-'));
  const bus = new DurableMissionBus(path.join(root, 'bus'));
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const control = new NovaMissionControl(bus);
  const a = { goal: 'Inspect the runtime status and report', source: 'gameboard', idempotencyKey: 'gameboard:assignment-a', parent: { graphId: 'goal:a', nodeKey: 'check', mainGoal: 'A' } };
  const first = control.create(a);
  assert.throws(() => control.create({ ...a, parent: { ...a.parent, graphId: 'goal:b' } }), /NOVA_ASSIGNMENT_IDENTITY_MISMATCH/);
  assert.equal(control.create(a).id, first.id);
});

test('ending a stale board binding cannot cancel another mission', async () => {
  const { board, mission } = boardWith([{ key: 'a', title: 'A', objective: 'Do A' }]);
  const nova = fakeNova();
  const agent = createNovaBoardAgent({ board, novaMissions: nova });
  const { started } = await agent.tick();
  nova.missions.get(started).metadata.parent.graphId = 'goal:other';
  board.cancelMission(mission.id, { reason: 'operator' });
  await agent.tick();
  assert.equal(nova.missions.get(started).status, 'ACTIVE');
});
