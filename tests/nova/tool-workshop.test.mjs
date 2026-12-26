import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createToolWorkshop, reportToMemory, workshopConsent } from '../../runtime/src/server/connected/toolWorkshop.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '..', 'cognitive-lab', 'fixtures', 'tool-loop');
const AGENTS = path.join(here, '..', '..', 'agents');
const fixtureDirs = new Set();
const tmp = () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-workshop-'));
  fixtureDirs.add(dir);
  return dir;
};
// Only the directories created by this suite are removed, after all tests.
after(()=>{
  for(const dir of fixtureDirs)fs.rmSync(dir,{recursive:true,force:true});
  fixtureDirs.clear();
});
/** Stand-in for the loop process: records the arguments and lets the test decide how it ends. */
function fakeSpawn() {
  const calls = [];
  const spawnImpl = (cmd, args) => { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); calls.push({ cmd, args, child }); return child; };
  return { calls, spawnImpl };
}
const end = (child, result, code = 0) => { if (result) child.stdout.emit('data', JSON.stringify({ results: [result] })); child.stderr.emit('data', '[tool-loop] x #1 9/9 accepted\n'); child.emit('close', code); };
const codeDigest = code => createHash('sha256').update(code).digest('hex');
function accept(calls, at, task, fields, code = 'export const fixture = true;\n') {
  const { args, child } = calls[at];
  const state = args[args.indexOf('--state') + 1];
  const dir = path.join(state, 'skills', task);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'tool.mjs'), code);
  const reviewHash = codeDigest(fs.readFileSync(path.join(args[args.indexOf('--tasks-dir')+1],task,'review.mjs')));
  end(child, { ...fields, task, accepted: true, codeHash: codeDigest(code), reviewHash });
}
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
  accept(calls, 0, 'double', { stopReason: 'accepted', iterations: 2, firstPass: 0, total: 1, lessonsRecorded: 1, spentUsd: 0.01, durationMs: 5 });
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

test('a job gets its goal memory as hints and reports its outcome and accepted lessons back to the shared memory', async () => {
  const { createSharedMemory } = await import('../../runtime/src/server/connected/sharedMemory.mjs');
  const memory = createSharedMemory({ file: path.join(tmp(), 'shared-memory.json') });
  memory.add({ text: 'Parse quoted fields per RFC 4180', kind: 'decision', goalId: 'graph-1', chat: 'ChatGPT A' });
  const { spawnImpl, calls } = fakeSpawn();
  const finished = [];
  const w = createToolWorkshop({ agentsRoot: AGENTS, stateDir: tmp(), spawnImpl, memoryFor: goalId => memory.forAgent({ goalId }),
    onFinish: job => { finished.push(job); reportToMemory(job, memory); } });
  w.start({ requestId: 'memory-hints-1', task: { ref: 'csv-parse' }, goalId: 'graph-1' });
  const at = calls[0].args.indexOf('--hints-file');
  assert.ok(at > 0, 'the loop is given the goal memory');
  assert.deepEqual(JSON.parse(fs.readFileSync(calls[0].args[at + 1], 'utf8')), [{ kind: 'decision', text: 'Parse quoted fields per RFC 4180' }]);
  assert.equal(w.catalog().jobs.length, 1, 'the hints file is not mistaken for a job');
  accept(calls, 0, 'csv-parse', { task: 'csv-parse', stopReason: 'accepted', iterations: 2, firstPass: 12, total: 13, lessonsRecorded: 2,
    lessons: ['Test the empty input first', 'Keep state per call'], hintsOffered: 1, spentUsd: 0.01, durationMs: 5 });
  assert.equal(finished[0].result.hintsOffered, 1);
  const goal = memory.list({ goalId: 'graph-1' }).entries;
  assert.deepEqual(goal.map(e => [e.kind, e.source]), [['decision', 'assistant'], ['result', 'tool-workshop'], ['fact', 'tool-workshop'], ['fact', 'tool-workshop']]);
  assert.match(goal[1].text, /csv-parse: ACCEPTED after 2 model attempt/);
  assert.match(goal[2].text, /Lesson from a verified tool \(csv-parse\): Test the empty input first/);

  const notAccepted = createSharedMemory({ file: path.join(tmp(), 'm.json') });
  reportToMemory({ goalId: 'graph-2', state: 'NOT_ACCEPTED', task: { id: 'x' }, result: { iterations: 6, stopReason: 'iterations', lessons: ['unverified'] } }, notAccepted);
  assert.deepEqual(notAccepted.list({}).entries.map(e => e.kind), ['result'], 'lessons from a tool that did not pass are not shared');
});

test('old job reads return their own tested code even after the same tool runs again', () => {
  const stateDir=tmp(), { calls, spawnImpl }=fakeSpawn();
  const w=createToolWorkshop({ agentsRoot: AGENTS, stateDir, spawnImpl });
  const a=w.start({ requestId: 'snapshot-001', task: { ref: 'csv-parse' } });
  const b1='export const fixture = 1;\n', b2='export const fixture = 2;\n';
  accept(calls, 0, 'csv-parse', {}, b1);
  const b=w.start({ requestId: 'snapshot-002', task: { ref: 'csv-parse' } });
  accept(calls, 1, 'csv-parse', {}, b2);
  assert.equal(w.status(a.id).tool,b1);
  assert.equal(w.status(a.id).result.codeHash,codeDigest(b1));
  assert.equal(w.status(b.id).tool,b2);
  fs.writeFileSync(path.join(stateDir,'jobs',a.id+'.tool.mjs'),b2);
  assert.equal(w.status(a.id).tool,undefined);
  assert.equal(w.status(a.id).verificationError,'WORKSHOP_TOOL_PROOF_UNAVAILABLE');
  const c=w.start({ requestId: 'snapshot-003', task: { ref: 'csv-parse' } });
  end(calls[2].child,{ accepted:true, codeHash:codeDigest(b1) });
  assert.equal(w.status(c.id).state,'FAILED','different bytes cannot be accepted for this job');
});

test('workshop is opt-in and remote development requires its own separate opt-in', () => {
  assert.deepEqual(workshopConsent({}), { localEnabled:false, remoteEnabled:false, modelEnabled:false });
  assert.deepEqual(workshopConsent({JACO_EXPERIMENTAL_REMOTE_TOOL_WORKSHOP:'1'}), { localEnabled:false, remoteEnabled:false, modelEnabled:false });
  assert.deepEqual(workshopConsent({JACO_EXPERIMENTAL_TOOL_WORKSHOP:'1'}), { localEnabled:true, remoteEnabled:false, modelEnabled:true });
  assert.deepEqual(workshopConsent({JACO_EXPERIMENTAL_TOOL_WORKSHOP:'1',JACO_EXPERIMENTAL_REMOTE_TOOL_WORKSHOP:'1'}), { localEnabled:true, remoteEnabled:true, modelEnabled:true });
});

test('review-only mode stops direct paid launches but allows independent hidden-case review', async () => {
  const env = { JACO_EXPERIMENTAL_TOOL_WORKSHOP:'1', JACO_EXPERIMENTAL_REMOTE_TOOL_WORKSHOP:'1', JACO_EXPERIMENTAL_TOOL_WORKSHOP_MODE:'review-only' };
  const policy = workshopConsent(env);
  assert.equal(policy.localEnabled,true);
  assert.equal(policy.remoteEnabled,true);
  assert.equal(policy.modelEnabled,false);
  assert.equal(workshopConsent({...env,JACO_EXPERIMENTAL_TOOL_WORKSHOP_MODE:'typo'}).modelEnabled,false);
  const {calls,spawnImpl}=fakeSpawn();
  const w=createToolWorkshop({agentsRoot:AGENTS,stateDir:tmp(),spawnImpl,allowModels:()=>false});
  assert.throws(()=>w.start({requestId:'review-only-01',task:{ref:'token-bucket'},budgetUsd:0.1}), /WORKSHOP_MODEL_EXECUTION_DISABLED/);
  const bad=await w.test({taskRef:'token-bucket',code:'export function createTokenBucket(){ return {}; }'});
  assert.equal(bad.accepted,false);
  const good=await w.test({taskRef:'token-bucket',code:fs.readFileSync(path.join(fixtures,'token-bucket.mjs'),'utf8')});
  assert.equal(good.accepted,true);
  assert.equal(calls.length,0);
  assert.equal(w.catalog().jobs.length,0);
});

test('no model permission also blocks direct start before any process or job exists', () => {
  const {calls,spawnImpl}=fakeSpawn();
  const w=createToolWorkshop({agentsRoot:AGENTS,stateDir:tmp(),spawnImpl,allowModels:()=>false});
  assert.throws(()=>w.start({requestId:'review-only-02',task:{ref:'csv-parse'}}), /WORKSHOP_MODEL_EXECUTION_DISABLED/);
  assert.equal(calls.length,0);
  assert.equal(w.catalog().jobs.length,0);
});


test('a prior job cannot silently substitute changed hidden tests for its pinned review', async () => {
  const stateDir=tmp(), {calls,spawnImpl}=fakeSpawn();
  let w=createToolWorkshop({agentsRoot:AGENTS,stateDir,spawnImpl});
  const a=w.start({requestId:'review-pin-01',task:{id:'double',spec:'Export double(n).',review}});
  const args=calls[0].args, dir=args[args.indexOf('--tasks-dir')+1];
  end(calls[0].child,null,1);
  // Same durable job, reconstructed with no model permission.
  w=createToolWorkshop({agentsRoot:AGENTS,stateDir,spawnImpl,allowModels:()=>false});
  assert.equal((await w.test({taskRef:a.id,code:'export function double(n){return n*2;}'})).accepted,true);
  fs.writeFileSync(path.join(dir,'double','review.mjs'),review.replace('=== 4','=== 5'));
  await assert.rejects(w.test({taskRef:a.id,code:'export function double(){return 5;}'}),/WORKSHOP_REVIEW_CHANGED/);
  assert.equal(calls.length,1,'no additional model process');
});

test('acceptance output from an unsuccessful loop cannot become a verified job', () => {
  const stateDir=tmp(), {calls,spawnImpl}=fakeSpawn(), finished=[];
  const w=createToolWorkshop({agentsRoot:AGENTS,stateDir,spawnImpl,onFinish:job=>finished.push(job)});
  const a=w.start({requestId:'loop-exit-01',task:{ref:'csv-parse'}});
  const {args,child}=calls[0], code='export const fixture=1;';
  const dir=path.join(args[args.indexOf('--state')+1],'skills','csv-parse');
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'tool.mjs'),code);
  end(child,{accepted:true,codeHash:codeDigest(code)},1);
  assert.equal(w.status(a.id).state,'FAILED');
  assert.equal(w.status(a.id).tool,undefined);
  assert.equal(finished.length,1);
  const b=w.start({requestId:'loop-exit-02',task:{ref:'csv-parse'}});
  calls[1].child.emit('error',new Error('fixture process failure'));
  end(calls[1].child,{accepted:true,codeHash:codeDigest(code)},0);
  assert.equal(w.status(b.id).state,'FAILED');
  assert.equal(w.status(b.id).tool,undefined);
  assert.equal(finished.length,2,'one terminal event per job');
});


test('accepted loop evidence must carry the exact pinned review digest and task identity', () => {
  const stateDir=tmp(), {calls,spawnImpl}=fakeSpawn();
  const w=createToolWorkshop({agentsRoot:AGENTS,stateDir,spawnImpl});
  const a=w.start({requestId:'review-result-01',task:{ref:'csv-parse'}});
  const {args,child}=calls[0], code='export const fixture=1;';
  const dir=path.join(args[args.indexOf('--state')+1],'skills','csv-parse');
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'tool.mjs'),code);
  end(child,{task:'csv-parse',accepted:true,codeHash:codeDigest(code),reviewHash:'0'.repeat(64)},0);
  assert.equal(w.status(a.id).state,'FAILED');
  assert.equal(w.status(a.id).error,'WORKSHOP_REVIEW_PROOF_MISMATCH');
  assert.equal(w.status(a.id).tool,undefined);
});

test('Lab receives a chat goal receipt and writes hash-bound accepted results back to exact same board goal',async()=>{
  const {createSharedMemory}=await import('../../runtime/src/server/connected/sharedMemory.mjs');
  const memory=createSharedMemory({file:path.join(tmp(),'memory.json')});
  const goal='chat-'+'a'.repeat(64);const previous=memory.add({goalId:goal,kind:'result',text:'previous verified fixture receipt'});
  memory.add({goalId:'chat-'+'b'.repeat(64),kind:'result',text:'unrelated result'});
  const {spawnImpl,calls}=fakeSpawn(),done=[];
  const w=createToolWorkshop({agentsRoot:AGENTS,stateDir:tmp(),spawnImpl,memoryFor:id=>memory.forAgent({goalId:id}),onFinish:job=>{done.push(job);reportToMemory(job,memory);}});
  const job=w.start({requestId:'ic-memory-alias-1',task:{ref:'csv-parse'},goalId:'goal:'+goal});
  const at=calls[0].args.indexOf('--hints-file');assert.ok(at>0);
  assert.deepEqual(JSON.parse(fs.readFileSync(calls[0].args[at+1],'utf8')),[{kind:'result',text:previous.text}]);
  accept(calls,0,'csv-parse',{stopReason:'accepted',iterations:1,total:1,lessons:['fixture verified'],spentUsd:0,durationMs:1});
  const stored=w.status(job.id);assert.equal(stored.state,'ACCEPTED');
  const seen=memory.forAgent({goalId:'goal:'+goal}).filter(e=>e.thisGoal);
  const outcome=seen.find(e=>e.source==='tool-workshop'&&e.kind==='result');assert.ok(outcome);
  for(const proof of [job.id,stored.result.codeHash,stored.result.reviewHash])assert.ok(outcome.text.includes(proof));
  assert.ok(seen.some(e=>e.kind==='fact'&&e.text.includes('fixture verified')));
  assert.ok(!seen.some(e=>e.text==='unrelated result'));
  const unverified=reportToMemory({id:'job-ambiguous',goalId:goal,state:'ACCEPTED',task:{id:'x'},result:{iterations:1,lessons:['unsafe lesson']}},memory);
  assert.equal(unverified.length,1);assert.equal(unverified[0].kind,'result');assert.match(unverified[0].text,/proof unavailable/i);
});


test('Lab records memory unavailability separately from an actual empty hint set',()=>{
 const {spawnImpl,calls}=fakeSpawn();const w=createToolWorkshop({agentsRoot:AGENTS,stateDir:tmp(),spawnImpl,memoryFor:()=>{throw Error('MEMORY_STORE_INVALID')}});
 const job=w.start({requestId:'ic-memory-unavailable-1',task:{ref:'csv-parse'}});
 assert.equal(w.status(job.id).memoryStatus,'UNAVAILABLE');assert.equal(calls[0].args.includes('--hints-file'),false);
});
