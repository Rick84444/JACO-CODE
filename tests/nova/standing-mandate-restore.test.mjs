import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutonomyMandateStore } from '../../runtime/src/server/autonomy/autonomyMandate.ts';

// The standing mandate is the default state of a bootstrapped computer, not a
// grant that dies with its file. Contract (Del B §2): the mandate follows the
// operator's saved decision; it does not die of a restart, a process change or
// a lost state file. What startup may never do is resurrect a record the
// operator acted on: revoked stays revoked.
const ID = 'operator-level5-default';
const root = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mandate-restore-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const fileOf = d => path.join(d, '.jaco', 'state', 'autonomy', 'mandates.json');
const withStandingAccess = (value, run) => {
  const before = process.env.JACO_LINK_STANDING_ACCESS;
  if (value === undefined) delete process.env.JACO_LINK_STANDING_ACCESS; else process.env.JACO_LINK_STANDING_ACCESS = value;
  try { return run(); } finally { if (before === undefined) delete process.env.JACO_LINK_STANDING_ACCESS; else process.env.JACO_LINK_STANDING_ACCESS = before; }
};

test('first install signs the standing mandate, and it survives a new store instance', t => {
  const d = root(t);
  const a = new AutonomyMandateStore(d);
  assert.equal(a.isActive(ID), true);
  const b = new AutonomyMandateStore(d);
  assert.equal(b.isActive(ID), true);
  assert.equal(b.evaluate(ID, 'READ', false).allowed, true);
});

test('losing the mandates file restores the signed standing mandate, marked as restored', t => {
  const d = root(t);
  new AutonomyMandateStore(d);
  fs.rmSync(fileOf(d));
  const store = new AutonomyMandateStore(d);
  const record = store.get(ID);
  assert.equal(record?.restoredAfterStateLoss, true);
  assert.equal(record?.replacedAfterStateLoss, undefined);
  assert.equal(store.isActive(ID), true);
  assert.equal(store.evaluate(ID, 'READ', false).allowed, true, 'no total freeze after state loss');
  assert.equal(store.evaluate(ID, 'FINANCIAL', true).allowed, false, 'money still requires review on the restored mandate');
});

test('losing only the operator record from an existing file restores it the same way', t => {
  const d = root(t);
  const a = new AutonomyMandateStore(d);
  const other = a.create({ mission: 'an unrelated mission mandate' });
  const rows = JSON.parse(fs.readFileSync(fileOf(d), 'utf8')).filter(r => r.id !== ID);
  fs.writeFileSync(fileOf(d), JSON.stringify(rows));
  const store = new AutonomyMandateStore(d);
  assert.equal(store.get(ID)?.restoredAfterStateLoss, true);
  assert.equal(store.isActive(ID), true);
  assert.ok(store.get(other.id), 'other records are untouched');
});

test('a frozen record left by the old rules is healed on the next startup', t => {
  const d = root(t);
  withStandingAccess('0', () => {
    new AutonomyMandateStore(d); // bootstrap marker written, mandate unsigned while opted out
    fs.rmSync(fileOf(d));
    const frozen = new AutonomyMandateStore(d);
    assert.equal(frozen.get(ID)?.replacedAfterStateLoss, true);
    assert.equal(frozen.isActive(ID), false);
  });
  const healed = new AutonomyMandateStore(d); // standing access on (the saved decision)
  assert.equal(healed.get(ID)?.restoredAfterStateLoss, true);
  assert.equal(healed.get(ID)?.replacedAfterStateLoss, undefined);
  assert.equal(healed.isActive(ID), true);
});

test('with standing access off, state loss still returns an unsigned, inactive record', t => {
  const d = root(t);
  withStandingAccess('0', () => {
    new AutonomyMandateStore(d);
    fs.rmSync(fileOf(d));
    const store = new AutonomyMandateStore(d);
    assert.equal(store.get(ID)?.replacedAfterStateLoss, true);
    assert.equal(store.isActive(ID), false);
    assert.equal(store.evaluate(ID, 'READ', false).allowed, false, "the operator's opt-out is his decision, not a gate to route around");
  });
});

test('a mandate the operator revoked is never restored or re-signed by startup', t => {
  const d = root(t);
  const a = new AutonomyMandateStore(d);
  a.revoke(ID);
  const b = new AutonomyMandateStore(d);
  assert.equal(b.get(ID)?.enabled, false);
  assert.equal(b.isActive(ID), false);
  assert.equal(b.evaluate(ID, 'READ', false).allowed, false);
  // Even deleting the file cannot launder a revocation that was saved in a
  // surviving record elsewhere in the same store file's history: a fresh file
  // is a state loss (restored), but an existing revoked record is final.
  const c = new AutonomyMandateStore(d);
  c.revoke(ID);
  assert.equal(new AutonomyMandateStore(d).get(ID)?.enabled, false);
});

test('revocation survives losing the mandates file; signing again lifts it', t => {
  const d = root(t);
  const a = new AutonomyMandateStore(d);
  a.revoke(ID);
  fs.rmSync(fileOf(d));
  const frozen = new AutonomyMandateStore(d);
  assert.equal(frozen.isActive(ID), false, 'the revocation is durable: state loss does not launder it');
  assert.equal(frozen.get(ID)?.replacedAfterStateLoss, true);
  frozen.sign(ID); // the operator changes his mind, in person
  assert.equal(frozen.isActive(ID), true);
  fs.rmSync(fileOf(d));
  const restored = new AutonomyMandateStore(d);
  assert.equal(restored.isActive(ID), true, 'after a fresh signature the standing mandate restores normally again');
  assert.equal(restored.get(ID)?.restoredAfterStateLoss, true);
});
