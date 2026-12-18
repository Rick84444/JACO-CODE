import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { NovaMissionControl } from '../../runtime/src/server/connected/novaMissionControl.mjs';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-approval-stale-'));
  const bus = new DurableMissionBus(dir);
  const control = new NovaMissionControl(bus, { allowedTasks: ['health-check'] });
  t.after(() => { bus.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { bus, control };
}

// Live 2026-12-18: Link offered Resume for a stopped mission, the operator
// approved, and applying died with NOVA_MISSION_NOT_FOUND. The durable
// mission (with its goal payload) existed; only the Nova session row was
// gone. The same decision must apply after idempotent recreation.
test('operator resume recreates a missing Nova session from the saved mission and applies', t => {
  const { bus, control } = setup(t);
  const mission = control.create({ goal: 'Stabilisera systemet', idempotencyKey: 'stale-resume-1' });
  control.db.prepare('DELETE FROM nova_sessions WHERE mission_id=?').run(mission.id);
  control.db.prepare("UPDATE missions SET status='BLOCKED' WHERE id=?").run(mission.id);
  assert.throws(() => control.get(mission.id), /NOVA_MISSION_NOT_FOUND/);
  const resolved = control.resolve(mission.id, { decision: 'resume', note: 'Operator explicitly confirmed resume in JACO Link' });
  assert.equal(resolved.status, 'ACTIVE');
  assert.equal(resolved.phase, 'READY');
  assert.ok(bus.lastMissionEvent(mission.id, 'NOVA_SESSION_RECREATED'));
  assert.ok(bus.lastMissionEvent(mission.id, 'NOVA_OPERATOR_RESOLUTION'));
  // Idempotent: resolving again while ACTIVE does not recreate or reset.
  const again = control.resolve(mission.id, { decision: 'resume', note: 'Operator explicitly confirmed resume in JACO Link' });
  assert.equal(again.status, 'ACTIVE');
});

test('stale mission without saved payload is an exact error, never silent success', t => {
  const { control } = setup(t);
  assert.throws(
    () => control.resolve('mission-does-not-exist', { decision: 'resume', note: 'Operator explicitly confirmed resume' }),
    /NOVA_MISSION_NOT_FOUND/,
  );
});

test('another executor mission is never taken over by session recreation', t => {
  const { bus, control } = setup(t);
  const mission = bus.createMission({
    goal: 'Desktop task', source: 'operator',
    metadata: { executor: 'desktop-agentos', allowedTasks: [] },
  });
  bus.db.prepare("UPDATE missions SET status='BLOCKED' WHERE id=?").run(mission.id);
  assert.throws(
    () => control.resolve(mission.id, { decision: 'resume', note: 'Operator explicitly confirmed resume' }),
    /MISSION_EXECUTOR_NOT_NOVA/,
  );
  assert.equal(control.db.prepare('SELECT COUNT(*) AS n FROM nova_sessions WHERE mission_id=?').get(mission.id).n, 0);
});
