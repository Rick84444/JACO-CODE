#!/usr/bin/env node
/**
 * node agents/cognitive-lab/tool-loop.mjs run --task csv-parse[,json-patch…] [--all] [--state DIR] [--provider claude-cli|codex-cli|gemini-cli]
 *   [--model NAME] [--max-iterations 5] [--budget-usd 1] [--no-memory] [--consolidate] [--tasks-dir DIR] [--hints-file FILE]
 * node agents/cognitive-lab/tool-loop.mjs inspect [--state DIR]
 * node agents/cognitive-lab/tool-loop.mjs experiment [--tasks a,b] [--repeats 1] [--state DIR] ...
 *   Paired ablation: every task in the same order, once with lessons from earlier tasks and once without, each arm in
 *   a fresh state. Reports iterations and acceptance per arm; with this sample size it is exploratory, not a proof.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createModelClient } from '../lib/cognitive-model-client.mjs';
import { DEFAULT_TASKS_DIR, checkTests, listTasks, runToolLoop, verifiedKnowledge, writeTests } from '../lib/cognitive-tool-loop.mjs';

const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
const flag = name => argv.includes(`--${name}`);
const state = path.resolve(opt('state', '.jaco/tool-loop'));
const tasksDir = path.resolve(opt('tasks-dir', DEFAULT_TASKS_DIR));
const log = line => process.stderr.write(`[tool-loop] ${line}\n`);
const client = () => createModelClient({ provider: opt('provider', 'claude-cli'), model: opt('model') });
// Optional shared-memory notes (a JSON array of { kind, text }), written by the runtime's tool workshop.
const hints = () => { const file = opt('hints-file'); if (!file) return []; const v = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); return Array.isArray(v) ? v : []; };
const loopOptions = () => ({ consolidate: command === 'run' && flag('consolidate'), lessonPolicy: opt('lesson-policy', 'recent'), maxIterations: Number(opt('max-iterations', 5)), budgetUsd: Number(opt('budget-usd', 1)), hints: hints(), log });

async function runTasks(tasks, stateDir, useMemory, model) {
  const reports = [];
  let spent = 0, costComplete = true;
  const budget = Number(opt('budget-usd', 1));
  for (const taskId of tasks) {
    if (!costComplete) { reports.push({ task: taskId, skipped: 'cost-unavailable' }); continue; }
    const remaining = budget - spent;
    if (remaining <= 0) { reports.push({ task: taskId, skipped: 'budget' }); continue; }
    const report = await runToolLoop({ state: stateDir, taskId, tasksDir, client: model, useMemory, ...loopOptions(), budgetUsd: remaining });
    spent += report.spentUsd;
    costComplete = costComplete && report.costComplete === true;
    reports.push(report);
  }
  return { reports, spentUsd: Number(spent.toFixed(6)), costComplete };
}
const summary = r => r.skipped ? { task: r.task, skipped: r.skipped } : { task: r.task, accepted: r.accepted, stopReason: r.stopReason,
  ...(r.consolidation ? { consolidation: r.consolidation } : {}),
  codeHash: r.verifiedCodeHash, reviewHash: r.verifiedReviewHash, iterations: r.iterationsUsed, firstPass: r.attempts.find(a => a.iteration === 1)?.passed ?? null, total: r.attempts.find(a => a.total)?.total ?? null,
  lessonPolicy: r.lessonPolicy, selection: r.selection, lessonsOffered: r.lessonsOffered, lessonsRecorded: r.lessonsRecorded, lessons: r.lessons ?? [], hintsOffered: r.hintsOffered ?? 0, spentUsd: r.spentUsd, costComplete: r.costComplete === true, durationMs: r.durationMs };

try {
  if (command === 'run') {
    const tasks = flag('all') ? listTasks(tasksDir) : String(opt('task', '')).split(',').filter(Boolean);
    if (!tasks[0]) throw new Error('Give --task NAME or --all');
    const { reports, spentUsd, costComplete } = await runTasks(tasks, state, !flag('no-memory'), client());
    console.log(JSON.stringify({ state, spentUsd, costComplete, results: reports.map(summary) }, null, 2));
    if (reports.some(r => !r.accepted)) process.exitCode = 2;
  } else if (command === 'inspect') {
    const k = verifiedKnowledge(state);
    console.log(JSON.stringify({ state, events: k.events, ledgerTip: k.ledgerTip,
      tools: [...k.tools.values()].map(t => ({ task: t.task, codeHash: t.codeHash, onDisk: t.onDisk, model: t.model, iteration: t.iteration })),
      lessons: k.lessons }, null, 2));
  } else if (command === 'experiment') {
    const tasks = opt('tasks') ? opt('tasks').split(',') : listTasks(tasksDir);
    const repeats = Number(opt('repeats', 1));
    const model = client();
    const out = { schema: 'jaco.tool-loop-experiment/v1', provider: model.provider, model: model.model, tasks, repeats,
      startedAt: new Date().toISOString(), arms: { memory: [], noMemory: [] } };
    for (let r = 0; r < repeats; r++) {
      for (const [arm, useMemory] of [['memory', true], ['noMemory', false]]) {
        const dir = path.join(state, `experiment-${Date.now()}-${r}-${arm}`);
        fs.mkdirSync(dir, { recursive: true });
        log(`repeat ${r + 1}/${repeats}, arm ${arm}`);
        const { reports, spentUsd } = await runTasks(tasks, dir, useMemory, model);
        out.arms[arm].push({ repeat: r + 1, state: dir, spentUsd, results: reports.map(summary) });
      }
    }
    const agg = runs => { const all = runs.flatMap(x => x.results).filter(x => !x.skipped);
      return { runs: all.length, accepted: all.filter(x => x.accepted).length, iterations: all.reduce((s, x) => s + x.iterations, 0),
        firstTryAccepted: all.filter(x => x.accepted && x.iterations === 1).length, spentUsd: Number(runs.reduce((s, x) => s + x.spentUsd, 0).toFixed(6)) }; };
    out.summary = { memory: agg(out.arms.memory), noMemory: agg(out.arms.noMemory) };
    out.finishedAt = new Date().toISOString();
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, `experiment-${Date.now()}.json`), JSON.stringify(out, null, 2) + '\n');
    console.log(JSON.stringify(out, null, 2));
  } else if (command === 'write-tests') {
    // The test-writer role: a model writes the hidden review for a spec; it is kept only if it passes checkTests.
    const spec = fs.readFileSync(path.resolve(opt('spec-file')), 'utf8');
    const out = path.resolve(opt('out'));
    const attempts = Math.min(3, Math.max(1, Number(opt('attempts', 2))));
    let feedback = opt('feedback-file') ? fs.readFileSync(path.resolve(opt('feedback-file')), 'utf8') : '';
    const model = client();
    let spentUsd = 0, costComplete = true, result = { accepted: false, reason: 'no attempt' }, used = 0;
    for (; used < attempts && !result.accepted; used++) {
      // Same rule as the developer loop: without measured cost, no further model call.
      if (!costComplete) { result = { accepted: false, reason: 'cost-unavailable' }; break; }
      const written = await writeTests({ spec, client: model, feedback });
      if (Number.isFinite(written.costUsd) && written.costUsd >= 0) spentUsd += written.costUsd; else costComplete = false;
      if (!written.review) { result = { accepted: false, reason: 'The reply had no ```js code block.' }; feedback = result.reason; continue; }
      result = await checkTests(written.review);
      log(`write-tests #${used + 1} ${result.accepted ? 'accepted' : 'refused: ' + result.reason}`);
      if (result.accepted) { fs.writeFileSync(out, written.review, { mode: 0o600 }); break; }
      feedback = result.reason;
    }
    console.log(JSON.stringify({ accepted: result.accepted, total: result.total ?? 0, reason: result.reason ?? null, attempts: Math.min(used + (result.accepted ? 1 : 0), attempts),
      provider: model.provider, model: model.model, spentUsd: Number(spentUsd.toFixed(6)), costComplete }));
    if (!result.accepted) process.exitCode = 2;
  } else {
    console.error('Usage: tool-loop.mjs run --task NAME|--all | inspect | experiment | write-tests --spec-file F --out F [options]');
    process.exitCode = 2;
  }
} catch (error) { console.error(`JACO tool loop: ${error.message}`); process.exitCode = 1; }
