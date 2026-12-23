import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readTeamBoard } from '../../runtime/src/server/connected/teamBoard.mjs';
import { createBoardStart, goalsToShow } from '../../runtime/src/server/connected/auraPlan.mjs';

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
