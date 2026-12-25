// Gameboard workshop roles: tests, code and debug by separate agents, taken in turn with leases. The sandbox review
// and checkTests run for real; only the computer's model processes are stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createToolWorkshop } from '../../runtime/src/server/connected/toolWorkshop.mjs';
import { agentName, LEASE_MS, MAX_CODE_SUBMITS } from '../../runtime/src/server/connected/toolWorkshopAssignments.mjs';
import { checkTests } from '../../agents/lib/cognitive-tool-loop.mjs';

const AGENTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'agents');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-assignments-'));
function fakeSpawn() {
  const calls = [];
  const spawnImpl = (cmd, args) => { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); calls.push({ cmd, args, child }); return child; };
  return { calls, spawnImpl };
}
const flush = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));
async function until(check, ms = 15_000) { const stop = Date.now() + ms; while (!check()) { if (Date.now() > stop) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); } }

const SPEC = 'Export clamp(n, lo, hi): n limited to the range lo..hi. Throw RangeError when lo > hi.';
const TESTS = `export const entry = 'clamp';
export const cases = [
  { name: 'inside', run: m => m.clamp(5, 0, 10) === 5 },
  { name: 'below', run: m => m.clamp(-3, 0, 10) === 0 },
  { name: 'above', run: m => m.clamp(42, 0, 10) === 10 },
  { name: 'bad range', run: m => { try { m.clamp(1, 5, 0); return 'no error'; } catch (e) { return e instanceof RangeError; } } },
];
`;
const GOOD = 'export function clamp(n, lo, hi) { if (lo > hi) throw new RangeError("lo > hi"); return Math.min(hi, Math.max(lo, n)); }\n';
const WRONG = 'export function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }\n';

test('checkTests accepts real tests and refuses tests a missing or do-nothing tool passes', async () => {
  assert.equal((await checkTests(TESTS)).accepted, true);
  const weak = TESTS.replace("m => m.clamp(5, 0, 10) === 5", 'm => true').replace("m => m.clamp(-3, 0, 10) === 0", 'm => true');
  assert.match((await checkTests(weak)).reason, /pass with/);
  assert.match((await checkTests("export const entry = 'clamp';\nexport const cases = [{ name: 'a', run: m => m.clamp(1,0,2) === 1 }];\n")).reason, /At least 3/);
  assert.match((await checkTests("import fs from 'node:fs';\n" + TESTS)).reason, /tests/);
  assert.match((await checkTests('export const cases = [];')).reason, /entry/);
});

test('agent names: chats can never pose as the computer', () => {
  assert.equal(agentName('computer:claude-cli'), 'chat:claude-cli');
  assert.equal(agentName('  ChatGPT <script> '), 'chat:ChatGPT script');
  assert.equal(agentName(''), 'chat:unnamed');
  assert.equal(agentName('claude-cli', { computer: true }), 'computer:claude-cli');
});

test('chats take the next role in turn: tests by one, code by another, the test author cannot write the code', async () => {
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl: fakeSpawn().spawnImpl });
  const created = w.assignments.create({ requestId: 'asg-req-0001', goalId: 'goal-7', taskId: 'clamp', spec: SPEC });
  assert.equal(created.stage, 'TESTS');
  assert.equal(w.assignments.create({ requestId: 'asg-req-0001', taskId: 'clamp', spec: SPEC }).duplicate, true);

  const writer = 'chat:ChatGPT', developer = 'chat:Claude';
  const role = w.assignments.next({ agent: writer });
  assert.equal(role.stage, 'TESTS');
  assert.equal(w.assignments.next({ agent: writer }).claimId, role.claimId, 'the same agent gets its held role back');
  assert.equal(w.assignments.next({ agent: developer }), null, 'a held role is not offered to another agent');
  await assert.rejects(w.assignments.submit({ claimId: role.claimId, agent: developer, review: TESTS }), /CLAIM_NOT_HELD/);

  const refused = await w.assignments.submit({ claimId: role.claimId, agent: writer, review: 'export const entry = "clamp";\nexport const cases = [];' });
  assert.equal(refused.accepted, false);
  const accepted = await w.assignments.submit({ claimId: role.claimId, agent: writer, review: TESTS });
  assert.deepEqual([accepted.accepted, accepted.stage, accepted.cases], [true, 'CODE', 4]);

  assert.equal(w.assignments.next({ agent: writer }), null, 'the test author never gets the CODE role');
  const coding = w.assignments.next({ agent: developer });
  assert.equal(coding.stage, 'CODE');
  assert.equal(coding.review, undefined, 'the developer never sees the hidden tests');
  const failed = await w.assignments.submit({ claimId: coding.claimId, agent: developer, code: WRONG });
  assert.equal(failed.accepted, false);
  assert.deepEqual(failed.failed.map(f => f.name), ['bad range']);
  assert.equal(failed.submitsLeft, MAX_CODE_SUBMITS - 1);
  const done = await w.assignments.submit({ claimId: coding.claimId, agent: developer, code: GOOD });
  assert.deepEqual([done.accepted, done.stage, done.passed, done.total], [true, 'DONE', 4, 4]);
  const final = w.assignments.get(created.id);
  assert.equal(final.tool, GOOD);
  assert.deepEqual([final.testsBy, final.codeBy], [writer, developer]);
});

test('a debugger who wrote neither decides: code goes back to CODE, tests back to TESTS, and rounds end in BLOCKED', async () => {
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl: fakeSpawn().spawnImpl });
  const a = w.assignments.create({ requestId: 'asg-req-0002', taskId: 'clamp', spec: SPEC });
  const t = w.assignments.next({ agent: 'chat:A' });
  await w.assignments.submit({ claimId: t.claimId, agent: 'chat:A', review: TESTS });
  const c = w.assignments.next({ agent: 'chat:B' });
  let last;
  for (let i = 0; i < MAX_CODE_SUBMITS; i++) last = await w.assignments.submit({ claimId: c.claimId, agent: 'chat:B', code: WRONG });
  assert.equal(last.stage, 'DEBUG');
  assert.equal(w.assignments.next({ agent: 'chat:A' }), null, 'the test author does not debug');
  assert.equal(w.assignments.next({ agent: 'chat:B' }), null, 'the developer does not debug');
  const d = w.assignments.next({ agent: 'chat:C' });
  assert.equal(d.stage, 'DEBUG');
  assert.equal(d.review, TESTS, 'the debugger sees the tests and the last code');
  assert.equal(d.lastCode, WRONG);
  await assert.rejects(w.assignments.submit({ claimId: d.claimId, agent: 'chat:C', verdict: 'code' }), /REASON_REQUIRED/);
  assert.deepEqual(await w.assignments.submit({ claimId: d.claimId, agent: 'chat:C', verdict: 'code', reason: 'lo > hi must throw RangeError' }), { stage: 'CODE', round: 2 });
  assert.equal(w.assignments.get(a.id).note, 'lo > hi must throw RangeError');
  // Round 2: the debugger blames the tests; they go back to TESTS for anyone, the old author included.
  for (let i = 0; i < MAX_CODE_SUBMITS; i++) { const r = w.assignments.next({ agent: 'chat:B' }); await w.assignments.submit({ claimId: r.claimId, agent: 'chat:B', code: WRONG }); }
  const d2 = w.assignments.next({ agent: 'chat:C' });
  assert.equal((await w.assignments.submit({ claimId: d2.claimId, agent: 'chat:C', verdict: 'tests', reason: 'case bad range is fine, but add more' })).stage, 'TESTS');
  const t3 = w.assignments.next({ agent: 'chat:A' });
  assert.equal(t3.stage, 'TESTS');
  await w.assignments.submit({ claimId: t3.claimId, agent: 'chat:A', review: TESTS });
  for (let i = 0; i < MAX_CODE_SUBMITS; i++) { const r = w.assignments.next({ agent: 'chat:B' }); await w.assignments.submit({ claimId: r.claimId, agent: 'chat:B', code: WRONG }); }
  const d3 = w.assignments.next({ agent: 'chat:C' });
  assert.equal((await w.assignments.submit({ claimId: d3.claimId, agent: 'chat:C', verdict: 'code', reason: 'still wrong after three rounds' })).stage, 'BLOCKED');
  assert.equal(w.assignments.next({ agent: 'chat:D' }), null);
});

test('an expired lease reopens the role for the next agent; releasing gives it back at once', async () => {
  let clock = Date.parse('2026-12-18T10:00:00Z');
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl: fakeSpawn().spawnImpl, now: () => new Date(clock) });
  w.assignments.create({ requestId: 'asg-req-0003', taskId: 'clamp', spec: SPEC });
  const first = w.assignments.next({ agent: 'chat:A' });
  assert.equal(w.assignments.next({ agent: 'chat:B' }), null);
  clock += LEASE_MS + 1;
  const second = w.assignments.next({ agent: 'chat:B' });
  assert.equal(second.stage, 'TESTS');
  await assert.rejects(w.assignments.submit({ claimId: first.claimId, agent: 'chat:A', review: TESTS }), /CLAIM_NOT_HELD/);
  w.assignments.release({ claimId: second.claimId, agent: 'chat:B' });
  assert.equal(w.assignments.next({ agent: 'chat:A' }).stage, 'TESTS');
});

test('roles assigned to the computer: one model writes the tests, another develops; chats are not offered them', async () => {
  const { calls, spawnImpl } = fakeSpawn(); const events = [];
  const dir = tmp();
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: dir, spawnImpl, onAssignment: (_a, e) => events.push(e.type) });
  assert.throws(() => w.assignments.create({ requestId: 'asg-req-0004', taskId: 'clamp', spec: SPEC, auto: { tests: 'claude-cli', code: 'claude-cli' } }), /ROLES_MUST_DIFFER/);
  assert.throws(() => w.assignments.create({ requestId: 'asg-req-0004', taskId: 'clamp', spec: SPEC, auto: { tests: 'gpt-api' } }), /PROVIDER_UNKNOWN/);
  const a = w.assignments.create({ requestId: 'asg-req-0004', goalId: 'goal-9', taskId: 'clamp', spec: SPEC, auto: { tests: 'codex-cli', code: 'claude-cli' } });
  await flush();
  assert.equal(calls.length, 1);
  const writer = calls[0].args;
  assert.equal(writer[1], 'write-tests');
  assert.equal(writer[writer.indexOf('--provider') + 1], 'codex-cli');
  assert.equal(w.assignments.next({ agent: 'chat:A' }), null, 'a computer role is not offered to chats');
  assert.throws(() => w.assignments.next({ agent: 'computer:codex-cli' }), /AGENT_INVALID/);
  // The test writer writes accepted tests; they are submitted (and checked again) like any agent's.
  fs.writeFileSync(writer[writer.indexOf('--out') + 1], TESTS);
  calls[0].child.stdout.emit('data', JSON.stringify({ accepted: true, total: 4 }));
  calls[0].child.emit('close', 0);
  await until(() => calls.length === 2);
  const job = calls[1].args;
  assert.equal(job[1], 'run');
  assert.equal(job[job.indexOf('--provider') + 1], 'claude-cli');
  assert.equal(w.assignments.get(a.id).testsBy, 'computer:codex-cli');
  // The developer loop passes; its pinned tool is verified again against the assignment's tests before DONE.
  const state = job[job.indexOf('--state') + 1];
  fs.mkdirSync(path.join(state, 'skills', 'clamp'), { recursive: true });
  fs.writeFileSync(path.join(state, 'skills', 'clamp', 'tool.mjs'), GOOD);
  const { createHash } = await import('node:crypto');
  calls[1].child.stdout.emit('data', JSON.stringify({ results: [{ accepted: true, task:'clamp', reviewHash:createHash('sha256').update(fs.readFileSync(path.join(job[job.indexOf('--tasks-dir')+1],'clamp','review.mjs'))).digest('hex'), codeHash: createHash('sha256').update(GOOD).digest('hex'), stopReason: 'accepted', iterations: 1, total: 4 }] }));
  calls[1].child.emit('close', 0);
  await until(() => w.assignments.get(a.id).stage === 'DONE');
  const done = w.assignments.get(a.id);
  assert.deepEqual([done.codeBy, done.tool], ['computer:claude-cli', GOOD]);
  assert.ok(events.includes('tests.accepted') && events.includes('code.accepted'));
});

test('a computer developer that does not pass sends the code to a chat debugger; a failed test writer hands the role to chats', async () => {
  const { calls, spawnImpl } = fakeSpawn();
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl });
  const a = w.assignments.create({ requestId: 'asg-req-0005', taskId: 'clamp', spec: SPEC, auto: { tests: 'codex-cli', code: 'claude-cli' } });
  await flush();
  calls[0].child.stdout.emit('data', JSON.stringify({ accepted: false, reason: 'cost-unavailable' }));
  calls[0].child.emit('close', 2);
  await until(() => w.assignments.get(a.id).auto.tests === null);
  const t = w.assignments.next({ agent: 'chat:Writer' });
  assert.equal(t.stage, 'TESTS', 'the test role went to chats');
  await w.assignments.submit({ claimId: t.claimId, agent: 'chat:Writer', review: TESTS });
  await until(() => calls.length === 2);
  calls[1].child.stdout.emit('data', JSON.stringify({ results: [{ accepted: false, stopReason: 'max-iterations', iterations: 6, firstPass: 2, total: 4 }] }));
  calls[1].child.emit('close', 2);
  await until(() => w.assignments.get(a.id).stage === 'DEBUG');
  assert.equal(w.assignments.next({ agent: 'chat:Writer' }), null);
  const d = w.assignments.next({ agent: 'chat:Debugger' });
  assert.equal(d.stage, 'DEBUG');
  assert.equal((await w.assignments.submit({ claimId: d.claimId, agent: 'chat:Debugger', verdict: 'code', reason: 'RangeError is missing' })).stage, 'CODE');
  await until(() => calls.length === 3);
  assert.equal(calls[2].args[1], 'run', 'the computer developer takes round 2');
});

test('no model runs while model execution is off, and a computer role interrupted by a restart is handed to chats', async () => {
  const dir = tmp(); const { calls, spawnImpl } = fakeSpawn();
  let allowed = false;
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: dir, spawnImpl, allowModels: () => allowed });
  const a = w.assignments.create({ requestId: 'asg-req-0006', taskId: 'clamp', spec: SPEC, auto: { tests: 'codex-cli' } });
  await flush();
  assert.equal(calls.length, 0);
  allowed = true; w.assignments.pump(); await flush();
  assert.equal(calls.length, 1);
  const again = createToolWorkshop({ agentsRoot: AGENTS, stateDir: dir, spawnImpl, allowModels: () => false });
  const after = again.assignments.get(a.id);
  assert.deepEqual([after.auto.tests, after.lease], [null, null]);
  assert.equal(after.history.at(-1).type, 'computer.interrupted');
  assert.equal(again.assignments.next({ agent: 'chat:A' }).stage, 'TESTS');
});
