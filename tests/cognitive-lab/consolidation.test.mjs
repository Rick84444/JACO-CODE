import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runToolLoop, verifiedKnowledge } from '../../agents/lib/cognitive-tool-loop.mjs';
import { sourceMetrics, scoreConsolidation } from '../../agents/lib/cognitive-consolidation.mjs';

const good = fs.readFileSync(new URL('./fixtures/tool-loop/csv-parse.mjs', import.meta.url), 'utf8');
const verbose = good + '\nconst unused = 100;\n';
const broken = 'export function parseCsv() { return []; }\n';
function run(t) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-score-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const loop = (codes, options = {}) => runToolLoop({
    state, taskId: 'csv-parse', consolidate: true, maxIterations: codes.length,
    client: { model: 'fixture', provider: 'scripted', async complete() {
      assert.ok(codes.length);
      return { text: '```js\n' + codes.shift() + '\n```', costUsd: 0.01 };
    } }, ...options,
  });
  return { loop, state };
}

test('weights, formatting, mismatched suite and missing measurements', () => {
  const review = { accepted: true, task: 'a', passed: 1, total: 1, cases: [{name:'a',passed:true}],
    reviewHash: 'a'.repeat(64), codeHash: 'b'.repeat(64) };
  const a = { tokens: 10, duplicates: 2, processes: 2, userSteps: 3, layers: 1 };
  const b = { tokens: 9, duplicates: 1, processes: 1, userSteps: 2, layers: 2 };
  assert.deepEqual(scoreConsolidation(a,b,review,review).breakdown,
    {tokens:10, duplicates:15, processes:15, userSteps:20, layers:-20});
  assert.equal(scoreConsolidation(a,b,review,{...review,reviewHash:'c'.repeat(64)}).eligible,false);
  assert.equal(scoreConsolidation(a,{...b,userSteps:undefined},review,review).eligible,false);
  assert.deepEqual(sourceMetrics(good),sourceMetrics('// note\n' + good + '   '));
  assert.ok(sourceMetrics(good + good).duplicates > sourceMetrics(good).duplicates);
});

test('hidden CSV cases reject a smaller regression, replay a passing reduction and persist the winner', async t => {
  const {loop,state} = run(t);
  const r = await loop([verbose,broken,good]);
  assert.equal(r.stopReason,'simplified');
  assert.equal(r.consolidation.scores[1].points,null);
  assert.equal(r.consolidation.winner,3);
  assert.equal(r.consolidation.points,10);
  assert.equal(verifiedKnowledge(state).tools.get('csv-parse').codeHash,r.verifiedCodeHash);
  const retained = await loop([broken,good+'\n// tie\n']);
  assert.equal(retained.promoted,false);
  assert.equal(retained.consolidation.winner,0);
  assert.equal(retained.verifiedCodeHash,r.verifiedCodeHash);
});

test('host measurements affect ranking and a budget stop retains verified control', async t => {
  const {loop} = run(t);
  let i = 0;
  const r = await loop([verbose,good],{measure:()=>({processes:2-i,userSteps:4-i++})});
  assert.equal(r.consolidation.points,45);
  const kept = await loop([broken,verbose],{budgetUsd:0.01});
  assert.equal(kept.modelCalls,1);
  assert.equal(kept.consolidation.limit,'budget');
  assert.equal(kept.promoted,false);
});

test('no passing control means no winner', async t => {
  const r = await run(t).loop([broken]);
  assert.equal(r.accepted,false);
  assert.equal(r.consolidation.winner,null);
});

test('a changed winner fails replay and the verified control survives', async t => {
  let proposed;
  const r = await run(t).loop([verbose, good, good + '\nconst other = 1;\n'], {
    measure({file}) {
      if (file.endsWith('2.mjs')) proposed = file;
      if (file.endsWith('3.mjs')) fs.writeFileSync(proposed, broken);
      return {};
    },
  });
  assert.equal(r.stopReason,'replay-failed');
  assert.equal(r.consolidation.winner,1);
  assert.equal(r.consolidation.points,0);
});

test('workshop forwards opt-in flag and rejects a missing score receipt', async t => {
  const {createToolWorkshop} = await import('../../runtime/src/server/connected/toolWorkshop.mjs');
  const {EventEmitter} = await import('node:events');
  const {fileURLToPath} = await import('node:url');
  const {state} = run(t);
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
  const w = createToolWorkshop({stateDir: state, agentsRoot: fileURLToPath(new URL('../../agents', import.meta.url)),
    spawnImpl(cmd,args) { assert.ok(args.includes('--consolidate')); return child; }});
  const job = w.start({ requestId: 'consolidation-001', task: {ref:'csv-parse'}, consolidate:true });
  child.stdout.emit('data', JSON.stringify({results:[{accepted:true}]}));
  child.emit('close',0);
  assert.equal(w.status(job.id).error,'WORKSHOP_SCORE_PROOF_MISMATCH');
});
