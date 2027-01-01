// Nova as one agent on the runtime Gameboard: it takes moves like any agent, runs each as one
// Nova mission and reports the durable outcome. Uncertain outcomes fail closed, never retried.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createScheduledAgentBoard } from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';
import { createNovaBoardAgent, classifyNovaMission, novaSpecForMove, novaBoardTickMs } from '../../runtime/src/server/connected/novaBoardAgent.mjs';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { NovaMissionControl } from '../../runtime/src/server/connected/novaMissionControl.mjs';
import { projectNodeContract } from '../../gateway/src/seer-project.mjs';
import { withObservedBoardExecutors, boardMissionPlan } from '../../runtime/src/server/connected/auraPlan.mjs';

function boardWith(moves, now) {
  let seq = 0;
  const board = createScheduledAgentBoard({ db: new DatabaseSync(':memory:'), ...(now ? {now} : {}), uid: () => `00000000-0000-0000-0000-${String(++seq).padStart(12, '0')}` });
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

test('a stale model pin parks the original reserved mission without starving independent work',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-blocked-planner-'));
  const bus=new DurableMissionBus(path.join(root,'bus'));
  t.after(()=>{bus.close();fs.rmSync(root,{recursive:true,force:true});});
  const original={provider:'gemini',model:'gemini-test',by:'operator'};
  let selected=original, now=Date.now();
  const control=new NovaMissionControl(bus,{modelChoice:()=>selected,now:()=>now});
  const {board}=boardWith([{key:'a',title:'A',objective:'Inspect runtime'}],()=>Math.floor(now/1000));
  const agent=createNovaBoardAgent({board,novaMissions:control,now:()=>now});
  const {started}=await agent.tick();
  const assignment=board.view().assignments[0].id;
  const {token}=control.claim(started,'nova');
  selected={provider:'gemini',model:'different-test',by:'operator'};
  control.release(started,{owner:'nova',token,error:'PLANNER_BLOCKED:AURA_MISSION_MODEL_CHANGED'});
  const blocked=control.get(started);
  assert.equal(blocked.status,'BLOCKED');
  assert.equal(blocked.planningBlocker?.code,'AURA_MISSION_MODEL_CHANGED');
  assert.match(classifyNovaMission(blocked).summary,/AURA_MISSION_MODEL_CHANGED/);
  assert.equal(control.parkBoardModelMismatch(started,{assignmentId:'wrong',graphId:'goal:g1',moveKey:'a'}),null);
  assert.equal((await agent.tick()).deferred,started);
  assert.equal(board.assignment(assignment).state,'INTERRUPTED');
  assert.equal(board.mission('goal:g1').moves[0].status,'RESERVED');
  const observed=withObservedBoardExecutors(board.view(),id=>control.get(id),{now});
  assert.equal(boardMissionPlan(observed[0],{now}).pickup.cause,'WAITING_MODEL');
  assert.equal(boardMissionPlan(observed[0],{now}).nodes[0].blocker,'AURA_MISSION_MODEL_CHANGED');
  const wrong=withObservedBoardExecutors(board.view(),id=>({...control.get(id),metadata:{parent:{graphId:'different',nodeKey:'a'}}}),{now});
  assert.notEqual(wrong[0].moves[0].executorObservation?.code,'AURA_MISSION_MODEL_CHANGED','never join merely by a handoff ref');
  assert.deepEqual(control.recoverModelSelection(selected),[],'a different model may not rebind the reserved mission');
  board.createMission({id:'goal:g2',title:'Independent',objective:'Inspect second runtime',moves:[{key:'b',title:'B',objective:'Inspect second runtime'}]});
  const second=(await agent.tick()).started;
  assert.ok(second&&second!==started);
  assert.equal(control.current('nova').id,second);
  assert.equal(control.get(started).turn,0);
  assert.equal(control.get(started).receipts.length,0);
  // Restore the original pin while the original board assignment is still parked.
  // Recovery must not leak eligibility through the controller before board resume.
  selected=original;
  assert.deepEqual(control.recoverModelSelection(original),[started]);
  assert.equal(control.get(started).planningBlocker,null);
  assert.equal(control.get(started).planningDeferral?.waiting,true);
  assert.throws(()=>control.claim(started,'nova','nova'),/MISSION_NOT_CURRENT/);
  board.cancelMission('goal:g2',{reason:'fixture closes independent test'});
  await agent.tick();
  assert.equal(control.current('nova'),null);
  // The model can change again before the board resumes; never dispatch under it.
  selected={provider:'gemini',model:'third-test',by:'operator'};
  now+=121000;
  assert.equal((await agent.tick()).deferred,started);
  assert.equal(board.assignment(assignment).state,'INTERRUPTED');
  assert.equal(control.current('nova'),null);
  assert.equal(control.get(started).turn,0);
  selected=original;
  now+=121000;
  assert.equal((await agent.tick()).waiting,started);
  assert.equal(board.assignment(assignment).state,'ACTIVE');
  assert.equal(control.current('nova').id,started);
  assert.equal(control.get(started).planningDeferral,null);
  assert.equal(bus.listMissions(10).length,2);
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

test('after Nova creates a mission but loses its handoff, lease expiry cannot create another mission', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-nova-start-gap-'));
  const bus = new DurableMissionBus(path.join(root, 'bus'));
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const control = new NovaMissionControl(bus);
  let now = 1700000000;
  const board = createScheduledAgentBoard({ db: new DatabaseSync(':memory:'), now: () => now, leaseSeconds: 30, abandonSeconds: 60 });
  board.createMission({ id: 'goal:gap', title: 'Gap', objective: 'Inspect the runtime', moves: [{ key: 'check', title: 'Check', objective: 'Inspect runtime status' }] });
  const interrupted = board.activate({ agent: 'computer:nova', capabilities: ['nova'] });
  const original = control.create(novaSpecForMove(interrupted)); // Process dies before heartbeat stores executor_ref.
  now += 31; board.sweep();
  now += 61; board.sweep();
  const recovered = await createNovaBoardAgent({ board, novaMissions: control }).tick();
  assert.equal(recovered.started || recovered.waiting, original.id);
  assert.equal(bus.listMissions(500).length, 1, 'one durable mission is retained after restart');
  assert.throws(() => board.heartbeat(interrupted.assignment.id, { token: interrupted.lease.token }), /LEASE_TOKEN_INVALID|LEASE_NOT_ACTIVE/);
});

test('other agents cannot steal an interrupted Nova execution with unknown handoff', () => {
  let now = 1700000000;
  const board = createScheduledAgentBoard({ db: new DatabaseSync(':memory:'), now: () => now, leaseSeconds: 30, abandonSeconds: 60 });
  board.createMission({ id: 'goal:gap', title: 'Gap', objective: 'Inspect runtime', moves: [{ key: 'check', title: 'Check', objective: 'Inspect runtime status' }] });
  const initial = board.activate({ agent: 'computer:nova', capabilities: ['nova'] });
  now += 31; board.sweep();
  now += 61; board.sweep();
  assert.equal(board.activate({ agent: 'chat:Claude' }).assignment.mode, 'idle');
  assert.equal(board.activate({ agent: 'computer:nova', capabilities: ['nova'] }).assignment.id, initial.assignment.id);
});

test('cancelling the board after mission creation but before the handoff does not leave an orphan', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-nova-cancel-gap-'));
  const bus = new DurableMissionBus(path.join(root, 'bus'));
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const control = new NovaMissionControl(bus);
  const { board, mission } = boardWith([{ key: 'check', title: 'Check', objective: 'Inspect runtime status' }]);
  const assignment = board.activate({ agent: 'computer:nova', capabilities: ['nova'] });
  const original = control.create(novaSpecForMove(assignment));
  board.cancelMission(mission.id, { reason: 'operator' });
  await createNovaBoardAgent({ board, novaMissions: control }).tick();
  assert.equal(control.get(original.id).status, 'CANCELLED');
  assert.equal(bus.listMissions(500).length, 1, 'reconcile never creates a mission when cancelling');
});

test('both durable stores reopen after loss of the first handoff and independent work remains available', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-reopen-start-gap-'));
  let now = 1700000000;
  const opts = { file: path.join(root,'board.sqlite'), now: () => now, leaseSeconds: 30, abandonSeconds: 60 };
  let board = createScheduledAgentBoard(opts);
  let bus = new DurableMissionBus(path.join(root,'bus'));
  t.after(() => { board.close(); bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const control = new NovaMissionControl(bus);
  board.createMission({ id: 'goal:reopen', title: 'Reopen', objective: 'Inspect runtime', moves: [
    { key: 'check', title: 'Check', objective: 'Inspect runtime status', contract: { required_capabilities: ['nova'] } },
    { key: 'docs', title: 'Docs', objective: 'Read docs', contract: { required_capabilities: ['docs'] } }
  ] });
  const initial = board.activate({ agent: 'computer:nova', capabilities: ['nova'] });
  const original = control.create(novaSpecForMove(initial));
  board.close(); bus.close();
  now += 120;
  board = createScheduledAgentBoard(opts);
  bus = new DurableMissionBus(path.join(root,'bus'));
  const other = board.activate({ agent: 'chat:Claude', capabilities: ['docs'] });
  assert.equal(other.assignment.move.key, 'docs', 'unrelated work is not blocked by the old Nova lease');
  const recovered = await createNovaBoardAgent({ board, novaMissions: new NovaMissionControl(bus) }).tick();
  assert.equal(recovered.started || recovered.waiting, original.id);
  assert.equal(bus.listMissions(500).length, 1);
  assert.equal(board.assignment(initial.assignment.id).handoff.executor_ref, 'nova:'+original.id);
});

test('interrupted Nova lease is visibly waiting for reconciliation, not running', () => {
  let now = 1700000000;
  const board = createScheduledAgentBoard({ db: new DatabaseSync(':memory:'), now: () => now, leaseSeconds: 30 });
  board.createMission({ id: 'goal:gap', title: 'Gap', objective: 'Inspect runtime', moves: [{ key: 'check', title: 'Check', objective: 'Inspect runtime status' }] });
  board.activate({ agent: 'computer:nova', capabilities: ['nova'] });
  now += 31; board.sweep();
  const [m] = withObservedBoardExecutors(board.view(), () => { throw new Error('NO_LOOKUP_NEEDED'); });
  const result = boardMissionPlan(m);
  assert.equal(result.nodes[0].status, 'BLOCKED');
  assert.equal(result.nodes[0].blocker, 'NOVA_LEASE_RECONCILIATION_REQUIRED');
  assert.equal(result.pickup.cause, 'EXECUTOR_BLOCKED');
});

test('recovering the exact durable Nova mission never invokes create again', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-nova-lookup-first-'));
  const bus = new DurableMissionBus(path.join(root, 'bus'));
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const control = new NovaMissionControl(bus);
  const { board } = boardWith([{ key: 'check', title: 'Check', objective: 'Inspect runtime status' }]);
  const assignment = board.activate({ agent: 'computer:nova', capabilities: ['nova'] });
  const original = control.create(novaSpecForMove(assignment));
  // New capabilities/selection could reject create even though old durable mission remains valid.
  const recovery = Object.create(control);
  recovery.create = () => { throw new Error('DUPLICATE_CREATE_FORBIDDEN'); };
  const result = await createNovaBoardAgent({ board, novaMissions: recovery }).tick();
  assert.equal(result.waiting || result.started || result.recovered, original.id);
  assert.equal(board.assignment(assignment.assignment.id).handoff.executor_ref, 'nova:'+original.id);
  assert.equal(bus.listMissions(500).length, 1);
});

test('ready move for another capability is observable without taking it or changing its mandate',async()=>{
  const {board}=boardWith([{key:'a',title:'A',objective:'Do A',contract:{required_capabilities:['docs']}}]);
  const nova=fakeNova();const agent=createNovaBoardAgent({board,novaMissions:nova,now:()=>1700000000000});
  assert.deepEqual(agent.status(),{state:'NEVER_RUN',reason:null,observedAt:null});
  assert.deepEqual(await agent.tick(),{idle:'WAITING_FOR_CAPABLE_EXECUTOR'});
  assert.deepEqual(agent.status(),{state:'IDLE',reason:'WAITING_FOR_CAPABLE_EXECUTOR',observedAt:1700000000000});
  assert.equal(nova.missions.size,0);
  assert.equal(board.activate({agent:'chat:other',capabilities:[]}).assignment.reason,'NO_EXECUTABLE_MOVE');
  assert.equal(board.mission('goal:g1').moves[0].status,'READY');
  assert.equal(board.activate({agent:'chat:docs',capabilities:['docs']}).assignment.move.key,'a');
  assert.deepEqual(await agent.tick(),{idle:'NO_EXECUTABLE_MOVE'});
});
test('Nova board clock distinguishes disabled, never-run, started, waiting and failures without publishing raw errors',async()=>{
  const {board}=boardWith([{key:'a',title:'A',objective:'Do A'}]);const nova=fakeNova();
  const disabled=createNovaBoardAgent({board,novaMissions:nova,enabled:false});
  assert.deepEqual(disabled.status(),{state:'DISABLED',reason:null,observedAt:null});
  let now=1700000000000;
  const agent=createNovaBoardAgent({board,novaMissions:nova,now:()=>now});
  assert.equal(agent.status().state,'NEVER_RUN');await agent.tick();
  assert.deepEqual(agent.status(),{state:'STARTED',reason:null,observedAt:now});
  now+=15000;await agent.tick();assert.deepEqual(agent.status(),{state:'WAITING',reason:null,observedAt:now});
  const bad=createNovaBoardAgent({board:{view:()=>({assignments:[]}),activate:()=>{throw Error('private token and payload');}},novaMissions:nova,now:()=>now});
  await assert.rejects(bad.tick(),/private token and payload/);
  assert.deepEqual(bad.status(),{state:'FAILED',reason:'TICK_EXCEPTION',observedAt:now});
});

test('the tick setting changes the pace and can never switch the board agent off', () => {
  for (const value of [undefined, '', '0', '-5', 'off', 'NaN']) assert.equal(novaBoardTickMs(value), 15000, String(value));
  assert.equal(novaBoardTickMs('30000'), 30000);
  assert.equal(novaBoardTickMs('10'), 2000);
});
