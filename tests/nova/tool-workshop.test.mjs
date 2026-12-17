import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createToolWorkshop } from '../../runtime/src/server/connected/toolWorkshop.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '..', 'cognitive-lab', 'fixtures', 'tool-loop');
const AGENTS = path.join(here, '..', '..', 'agents');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-workshop-'));
/** Stand-in for the loop process: records the arguments and lets the test decide how it ends. */
function fakeSpawn() {
  const calls = [];
  const spawnImpl = (cmd, args) => { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); calls.push({ cmd, args, child }); return child; };
  return { calls, spawnImpl };
}
const end = (child, result, code = 0) => { if (result) child.stdout.emit('data', JSON.stringify({ results: [result] })); child.stderr.emit('data', '[tool-loop] x #1 9/9 accepted\n'); child.emit('close', code); };
const review = "export const entry = 'double';\nexport const cases = [{ name: 'doubles', run: m => m.double(2) === 4 }];\n";

test('a job runs the loop on the given task once, is idempotent per requestId and reports to the Gameboard hook', () => {
  const { calls, spawnImpl } = fakeSpawn(); const finished = [];
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl, onFinish: job => finished.push(job) });
  const job = w.start({ requestId: 'req-00000001', task: { id: 'double', spec: 'Export double(n).', review }, provider: 'claude-cli', model: 'haiku', goalId: 'goal-1', origin: 'chat:Claude' });
  assert.equal(job.state, 'RUNNING');
  assert.deepEqual(calls[0].args.slice(1, 4), ['run', '--task', 'double']);
  assert.ok(calls[0].args.includes('haiku'));
  assert.equal(w.start({ requestId: 'req-00000001', task: { id: 'double', spec: 'x', review } }).duplicate, true);
  assert.equal(calls.length, 1, 'a repeated requestId never starts a second job');
  assert.throws(() => w.start({ requestId: 'req-00000002', task: { ref: 'csv-parse' } }), /WORKSHOP_BUSY/);
  end(calls[0].child, { accepted: true, stopReason: 'accepted', iterations: 2, firstPass: 0, total: 1, lessonsRecorded: 1, spentUsd: 0.01, durationMs: 5 });
  const done = w.status(job.id);
  assert.equal(done.state, 'ACCEPTED');
  assert.equal(done.result.iterations, 2);
  assert.equal(finished[0].goalId, 'goal-1');
  assert.equal(w.start({ requestId: 'req-00000003', task: { ref: 'csv-parse' } }).state, 'RUNNING', 'free again after the job ended');
});

test('a crashed loop is FAILED and a job interrupted by a restart is UNKNOWN, never restarted', () => {
  const dir = tmp(); const { calls, spawnImpl } = fakeSpawn();
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: dir, spawnImpl });
  const a = w.start({ requestId: 'req-00000010', task: { ref: 'token-bucket' } });
  end(calls[0].child, null, 1);
  assert.equal(w.status(a.id).state, 'FAILED');
  const b = w.start({ requestId: 'req-00000011', task: { ref: 'token-bucket' } });
  const again = createToolWorkshop({ agentsRoot: AGENTS, stateDir: dir, spawnImpl });
  assert.equal(again.status(b.id).state, 'UNKNOWN');
  assert.equal(calls.length, 2);
});

test('inputs are validated before anything starts', () => {
  const { calls, spawnImpl } = fakeSpawn();
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl });
  for (const [args, code] of [
    [{ requestId: 'short', task: { ref: 'csv-parse' } }, /REQUEST_ID_INVALID/],
    [{ requestId: 'req-00000020', task: { ref: '../etc' } }, /TASK_NOT_FOUND/],
    [{ requestId: 'req-00000021', task: { id: 'x', spec: 's', review: 'no exports' } }, /TASK_REVIEW_INVALID/],
    [{ requestId: 'req-00000022', task: { ref: 'csv-parse' }, provider: 'curl' }, /PROVIDER_UNKNOWN/],
    [{ requestId: 'req-00000023', task: { ref: 'csv-parse' }, budgetUsd: 100 }, /BUDGET_INVALID/],
    [{ requestId: 'req-00000024', task: { ref: 'csv-parse' }, model: 'a b' }, /MODEL_INVALID/],
  ]) assert.throws(() => w.start(args), code);
  assert.equal(calls.length, 0);
});

test('a chat can test its own code against a hidden review, and policy violations never run', async () => {
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl: fakeSpawn().spawnImpl });
  const good = await w.test({ taskRef: 'token-bucket', code: fs.readFileSync(path.join(fixtures, 'token-bucket.mjs'), 'utf8') });
  assert.equal(good.accepted, true);
  const bad = await w.test({ taskRef: 'token-bucket', code: 'export function createTokenBucket() { return {}; }\n' });
  assert.equal(bad.accepted, false);
  assert.ok(bad.failed.length > 0 && typeof bad.failed[0].name === 'string');
  assert.doesNotMatch(JSON.stringify(bad), /const clock|near\(/, 'the review source stays hidden');
  const blocked = await w.test({ taskRef: 'token-bucket', code: "import fs from 'node:fs';\nexport const x = 1;\n" });
  assert.equal(blocked.accepted, false);
  assert.ok(blocked.policy.length);
  assert.ok(w.catalog().tasks.some(t => t.id === 'regex-engine' && !('review' in t)));
});

test("the workshop needs the install's agents folder, and runs the loop from it", () => {
  // A bundled CJS server has no import.meta.url: paths must come from the caller, never from the module location.
  assert.throws(() => createToolWorkshop({ stateDir: tmp() }), /TOOL_WORKSHOP_AGENTS_ROOT_REQUIRED/);
  const { spawnImpl, calls } = fakeSpawn();
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl });
  assert.ok(w.catalog().tasks.some(t => t.id === 'csv-parse'));
  w.start({ requestId: 'agents-root-01', task: { ref: 'csv-parse' } });
  assert.equal(calls[0].args[0], path.join(AGENTS, 'cognitive-lab', 'tool-loop.mjs'));
});
