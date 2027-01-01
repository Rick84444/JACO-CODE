import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EconomicGovernor } from '../../runtime/src/server/continuum/economicGovernor.mjs';
import { AutonomyMandateStore } from '../../runtime/src/server/autonomy/autonomyMandate.ts';

// Gate: a policy the operator changes must reach every already-running process
// without a restart. The 2026-12-31 failure was a governor that read the policy
// file once in its constructor: the raised cap never reached the planner.
const dir = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-reread-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const events = { append() {} };
// Another process writing the policy file: mtime must visibly move.
const writePolicy = (root, policy) => {
  const file = path.join(root, 'economic-policy.json');
  fs.writeFileSync(file, JSON.stringify(policy));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
};

test('a second governor sees a policy update made through the first, without restart', t => {
  const root = dir(t);
  writePolicy(root, { monthlyCloudUsd: 1, dailyCloudUsd: 1 });
  const writer = new EconomicGovernor(root, events);
  const reader = new EconomicGovernor(root, events);
  assert.equal(reader.authorizeCloud({ estimatedUsd: 2, purpose: 'reasoning' }).reason, 'DAILY_BUDGET_LIMIT');
  writer.updatePolicy({ monthlyCloudUsd: 50, dailyCloudUsd: 50 });
  const after = reader.authorizeCloud({ estimatedUsd: 2, purpose: 'reasoning' });
  assert.equal(after.allowed, true, 'the raised cap reaches the running reader');
  reader.releaseReservation(after.reservationId, 'test cleanup');
});

test('a policy file changed by another process is re-read on the next decision', t => {
  const root = dir(t);
  const reader = new EconomicGovernor(root, events);
  assert.equal(reader.authorizeCloud({ estimatedUsd: 0.5, purpose: 'reasoning' }).allowed, true);
  writePolicy(root, { cloudEnabled: false });
  assert.equal(reader.authorizeCloud({ estimatedUsd: 0.5, purpose: 'reasoning' }).reason, 'CLOUD_DISABLED_BY_POLICY',
    'the operator switch turned off elsewhere applies here at once');
  assert.equal(reader.snapshot().policy.cloudEnabled, false);
});

test('an unreadable or partial policy file never replaces the last good policy', t => {
  const root = dir(t);
  const reader = new EconomicGovernor(root, events);
  reader.updatePolicy({ monthlyCloudUsd: 7 });
  const file = path.join(root, 'economic-policy.json');
  fs.writeFileSync(file, '{not json');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  assert.equal(reader.snapshot().policy.monthlyCloudUsd, 7, 'corrupt content is ignored, the decision path never throws');
  assert.equal(reader.authorizeCloud({ estimatedUsd: 1, purpose: 'reasoning' }).allowed, true);
});

test('the mandate store reads the file on every call, so a revocation elsewhere is seen at once', t => {
  const root = dir(t);
  const a = new AutonomyMandateStore(root);
  const b = new AutonomyMandateStore(root);
  const created = a.create({ mission: 'reread check mission' });
  assert.ok(b.get(created.id), 'a mandate created by one store is visible to the other');
  const current = a.get(created.id);
  a.save({ ...current, enabled: false, signedByOperator: false, signedAt: null });
  assert.equal(b.get(created.id).enabled, false, 'no cached copy: the second store reads the current file');
});
