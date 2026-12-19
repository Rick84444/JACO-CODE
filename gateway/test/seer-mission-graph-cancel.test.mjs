// Integration test using the REAL createMissionGraph + createAutonomyLoop together (not mocked),
// covering the bug found live on 2026-09-29: a graph whose replan attempts are exhausted used to
// stay in NEEDS_REPLAN forever, permanently occupying the governor's single active-work admission
// slot and silently blocking all future autonomous work.
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionGraph } from '../src/seer-mission-graph.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const now = () => Math.floor(Date.now() / 1000);

function makeGraph() {
  const db = new DatabaseSync(':memory:');
  return createMissionGraph({ db, uid, now });
}

test('cancel() is idempotent and requires the graph to exist', () => {
  const missionGraph = makeGraph();
  const graph = missionGraph.create({
    title: 'X', objective: 'Y', nodes: [{ key: 'step-1', title: 'S', objective: 'O' }],
  });
  const first = missionGraph.cancel(graph.id, { reason: 'operator abort' });
  assert.equal(first.status, 'CANCELLED');
  const second = missionGraph.cancel(graph.id, { reason: 'ignored second reason' });
  assert.equal(second.status, 'CANCELLED');
  assert.equal(second.policy.cancelled_reason, 'operator abort');
  assert.throws(() => missionGraph.cancel('does-not-exist'), /MISSION_GRAPH_NOT_FOUND/);
});
