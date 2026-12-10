import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJobStore } from '../src/state.mjs';

const home = () => mkdtempSync(join(tmpdir(), 'jaco-agent-state-'));

test('a failed save leaves memory unchanged', () => {
  const dir = home();
  const ok = createJobStore(dir);
  ok.put('ofr_a', { state: 'DONE' });
  const failing = createJobStore(dir, { fs: { ...fs, writeFileSync: () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } } });
  assert.throws(() => failing.update('ofr_a', { state: 'CHARGED' }), /disk full/);
  assert.throws(() => failing.put('ofr_b', { state: 'ACCEPTED' }), /disk full/);
  assert.equal(failing.get('ofr_a').state, 'DONE');
  assert.equal(failing.get('ofr_b'), null);
  assert.equal(JSON.parse(readFileSync(join(dir, 'jobs.json'), 'utf8')).jobs.ofr_a.state, 'DONE');
  rmSync(dir, { recursive: true, force: true });
});

test('rename is retried on EPERM/EBUSY and gives up after 5 attempts', () => {
  const dir = home();
  let calls = 0;
  const flaky = createJobStore(dir, { fs: { ...fs, renameSync: (a, b) => { if (++calls <= 2) throw Object.assign(new Error('busy'), { code: calls === 1 ? 'EPERM' : 'EBUSY' }); fs.renameSync(a, b); } } });
  flaky.put('ofr_a', { state: 'DONE' });
  assert.equal(calls, 3);
  assert.equal(createJobStore(dir).get('ofr_a').state, 'DONE');
  calls = 0;
  const stuck = createJobStore(dir, { fs: { ...fs, renameSync: () => { calls++; throw Object.assign(new Error('locked'), { code: 'EPERM' }); } } });
  assert.throws(() => stuck.update('ofr_a', { state: 'CHARGED' }), /locked/);
  assert.equal(calls, 5);
  assert.equal(stuck.get('ofr_a').state, 'DONE');
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'temp file removed');
  rmSync(dir, { recursive: true, force: true });
});
