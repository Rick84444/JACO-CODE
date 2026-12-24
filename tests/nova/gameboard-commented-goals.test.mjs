import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readTeamBoard } from '../../runtime/src/server/connected/teamBoard.mjs';
import { createBoardStart, createGoalIntake, awaitingPlans, goalsToShow, boardMissionPlan } from '../../runtime/src/server/connected/auraPlan.mjs';
import { boundPlanResponse } from '../../site/jacocode.com/link-protocol.mjs';

const graphs = Array.from({ length: 12 }, (_, i) => ({ id: `g${i}`, updated_at: 1000 - i }));

test('an order written on an old goal brings it into the list the operator sees', () => {
  assert.ok(!goalsToShow(graphs, []).some(g => g.id === 'g11'));
  const shown = goalsToShow(graphs, [{ graphId: 'g11', at: new Date(2000 * 1000).toISOString() }]);
  assert.equal(shown[0].id, 'g11');
  assert.equal(shown.length, 10);
});

test('an old comment or a broken date never moves a goal, and the input keeps its order', () => {
  const before = graphs.map(g => g.id);
  const shown = goalsToShow(graphs, [{ graphId: 'g11', at: new Date(1000).toISOString() }, { graphId: 'g10', at: 'x' }]);
  assert.deepEqual(shown.map(g => g.id), before.slice(0, 10));
  assert.deepEqual(graphs.map(g => g.id), before);
});

test('starting over hides every earlier goal, keeps later ones and can be undone', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'board-start-')), 'state', 'board-start.json');
  let clock = 50_000_400;
  const board = createBoardStart({ file, now: () => clock });
  assert.equal(board.read(), 0);
  const goals = [{ id: 'old', created_at: 50_000, updated_at: 90_000 }, { id: 'new', created_at: 50_002, updated_at: 50_002 }];
  board.start();
  const talk = [{ graphId: 'old', at: new Date(99_000_000).toISOString() }];
  assert.deepEqual(goalsToShow(goals, talk, 10, board.read()).map(g => g.id), ['new']);
  board.undo();
  assert.equal(goalsToShow(goals, talk, 10, board.read()).length, 2);
});

test('the team list shows who holds what, and reading it never changes it', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), 'team.db');
  assert.equal(readTeamBoard(file).connected, false);
  assert.equal(fs.existsSync(file), false);
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE items(id TEXT, target TEXT, kind TEXT, subject TEXT, priority INTEGER, status TEXT, holder TEXT, note TEXT, proof TEXT, updated INTEGER, at INTEGER, sender TEXT, body TEXT, reply_to TEXT);
    CREATE TABLE settings(key TEXT, value TEXT);
    INSERT INTO settings VALUES('paused','true');
    INSERT INTO items VALUES('a','|muse|chatgpt|','task','Open',1,'OPEN',NULL,NULL,NULL,1000,1000,'claude','{}',NULL),('b','|claude|','task','Taken',5,'TAKEN','claude','n',NULL,2000,2000,'muse','{}',NULL),('c','|muse|','message','Mail',1,'OPEN',NULL,NULL,NULL,1,3000,'claude','{"text":"Hej"}','a');`);
  db.close();
  const team = readTeamBoard(file);
  assert.equal(team.paused, true);
  assert.deepEqual(team.talk.map(m => [m.from, m.to, m.subject, m.text, m.on]), [['claude', ['muse'], 'Mail', 'Hej', 'Open']]);
  assert.deepEqual(team.tasks.map(t => [t.id, t.who, t.status]), [['b', ['claude'], 'TAKEN'], ['a', ['muse', 'chatgpt'], 'OPEN']]);
});

import { createMissionGraph } from '../../gateway/src/seer-mission-graph.mjs';
import { randomUUID } from 'node:crypto';

test('an active graph survives a full history window and polling preserves activity', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let clock = 100;
  const store = createMissionGraph({ db, uid: randomUUID, now: () => clock });
  for (let i = 0; i <= 10; i++) {
    const id = 'graph-' + i;
    store.create({ id, title: id, objective: id, nodes: [{ key: 'read', objective: 'Read' }] });
    if (i < 10) {
      db.prepare("UPDATE mission_graph_nodes SET status='VERIFIED' WHERE graph_id=?").run(id);
      store.get(id);
    }
  }
  clock = 200;
  const rows = store.list();
  assert.equal(rows[0].id, 'graph-10');
  assert.equal(store.get('graph-10').updated_at, 100);
  const historyFirst = [...rows].reverse();
  assert.equal(goalsToShow(historyFirst, [])[0].id, 'graph-10');
  assert.equal(goalsToShow(historyFirst, [], 10, Math.max(...rows.map(g => g.created_at)) * 1000 + 1).length, 0);
});

test('an admitted goal with no mission graph yet is visible with the exact pickup cause', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'intake-')), 'state', 'goal-intake.json');
  let clock = Date.parse('2026-12-23T21:50:00Z');
  const intake = createGoalIntake({ file, now: () => clock });
  intake.record({ id: 'chat-active1', title: 'Intelligens Connect', objective: 'heart', requestId: 'r1', engine: 'seer' });
  clock += 20 * 60_000;
  const rows = awaitingPlans([{ id: 'old', status: 'VERIFIED' }], intake.list(), [], { now: clock });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'chat-active1');
  assert.equal(rows[0].status, 'RECEIVED_NOT_VERIFIED');
  assert.equal(rows[0].pickup.cause, 'NO_MISSION_GRAPH_YET');
  assert.equal(rows[0].pickup.stale, true);
  // Once the graph exists it wins; the intake row never duplicates it.
  assert.equal(awaitingPlans([{ id: 'chat-active1', status: 'ACTIVE' }], intake.list(), [], { now: clock }).length, 0);
  assert.equal(awaitingPlans([{ id: 'g1', policy: { strategic_goal_id: 'chat-active1' } }], intake.list(), [], { now: clock }).length, 0);
});

test('a recent order on a graph-less goal shows it; a stale comment does not resurrect one', () => {
  const now = Date.parse('2026-12-23T22:00:00Z');
  const fresh = [{ graphId: 'chat-live', at: new Date(now - 60_000).toISOString(), text: 'order', nodeKey: null }];
  const rows = awaitingPlans([], [], fresh, { now });
  assert.equal(rows[0].id, 'chat-live');
  assert.equal(rows[0].pickup.source, 'comment');
  const stale = [{ graphId: 'chat-old', at: new Date(now - 8 * 86400_000).toISOString(), text: 'x', nodeKey: null }];
  assert.equal(awaitingPlans([], [], stale, { now }).length, 0);
  assert.equal(awaitingPlans([], [], fresh, { now, since: now }).length, 0);
});

test('plan truncation never cuts the active mission behind verified history', () => {
  const plans = Array.from({ length: 12 }, (_, i) => ({ id: `done${i}`, title: 'x'.repeat(400), objective: 'y'.repeat(2000), status: 'VERIFIED', nodes: [] }));
  plans.push({ id: 'chat-active1', title: 'active', objective: 'now', status: 'RECEIVED_NOT_VERIFIED', nodes: [] });
  const out = boundPlanResponse({ success: true, plans }, 4000);
  assert.ok(out.plans.some(p => p.id === 'chat-active1'));
  assert.equal(out.plans[0].id, 'chat-active1');
});

test('a graph beyond the shown window does not suppress the awaiting row', () => {
  const now = Date.parse('2026-12-23T22:00:00Z');
  const intake = [{ id: 'chat-active1', title: 'x', admittedAt: new Date(now - 60_000).toISOString() }];
  const shown = [{ id: 'done1', status: 'VERIFIED' }];
  // Judged against shown goals the mission appears; against every graph it would vanish.
  assert.equal(awaitingPlans(shown, intake, [], { now })[0].id, 'chat-active1');
  assert.equal(awaitingPlans([{ id: 'g9', policy: { strategic_goal_id: 'chat-active1' } }], intake, [], { now }).length, 0);
});

test('intake and a goal:-prefixed comment are one mission, and truncation keeps pickup', () => {
  const now = Date.parse('2026-12-23T22:00:00Z');
  const intake = [{ id: 'chat-x1', title: 'x', admittedAt: new Date(now - 60_000).toISOString() }];
  const comments = [{ graphId: 'goal:chat-x1', at: new Date(now - 30_000).toISOString(), text: 'o', nodeKey: null }];
  assert.equal(awaitingPlans([], intake, comments, { now }).length, 1);
  const plans = [{ id: 'chat-x1', title: 'x', status: 'RECEIVED_NOT_VERIFIED', admittedAt: new Date(now).toISOString(),
    pickup: { state: 'AURA_PICKUP_PENDING', cause: 'NO_MISSION_GRAPH_YET', ageSeconds: 60, stale: false, next: 'wait' },
    objective: 'y'.repeat(3000), nodes: [] }];
  const out = boundPlanResponse({ success: true, plans }, 1200);
  assert.equal(out.plans[0].pickup.cause, 'NO_MISSION_GRAPH_YET');
});

test('a planned board mission is the graph: no NO_MISSION_GRAPH_YET, pickup tells the truth', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  const intake = [{ id: 'chat-board1', title: 'x', admittedAt: new Date(now - 60_000).toISOString() }];
  const mission = { id: 'goal:chat-board1', title: 'Verify model', objective: 'verify', intuition: 'verify', status: 'ACTIVE',
    created_at: now / 1000 - 60, updated_at: now / 1000 - 60,
    moves: [{ key: 'implement', title: 'Verify', objective: 'verify', status: 'READY', dependencies: [], evidence_refs: [], failure_reason: null, updated_at: now / 1000 - 60 }] };
  assert.equal(awaitingPlans([mission], intake, [], { now }).length, 0);
  const row = boardMissionPlan(mission);
  assert.equal(row.id, 'chat-board1');
  assert.equal(row.status, 'ACTIVE');
  assert.deepEqual(row.progress, { done: 0, total: 1 });
  assert.equal(row.pickup.cause, 'QUEUED_FOR_EXECUTOR');
  const running = boardMissionPlan({ ...mission, moves: [{ ...mission.moves[0], status: 'RESERVED' }] });
  assert.equal(running.nodes[0].status, 'RUNNING');
  assert.equal(running.pickup.state, 'AURA_PICKED_UP');
  const done = boardMissionPlan({ ...mission, status: 'VERIFIED', moves: [{ ...mission.moves[0], status: 'VERIFIED', evidence_refs: ['nova:m1:receipt'] }] });
  assert.deepEqual(done.progress, { done: 1, total: 1 });
  assert.deepEqual(done.nodes[0].evidenceRefs, ['nova:m1:receipt']);
  assert.equal(done.pickup, undefined);
});
