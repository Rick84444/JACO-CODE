// Tool workshop: the computer-side entry to the Cognitive Lab tool loop for chats (JACO Link), the Gameboard and
// the local UI. One job develops one tool: a model on this computer (the operator's signed-in CLI brain) writes the
// module and an independent, permission-restricted review runs the task's hidden tests until they pass or a limit
// stops it. A chat can also act as the developer itself and test its own code against a task's hidden review.
//
// Jobs run in a child process, one at a time, and are durable: a job that was running when JACO stopped is reported
// UNKNOWN and never started again on its own. The same requestId returns the same job instead of starting another.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawn as nodeSpawn } from 'node:child_process';
import { labPaths, listTasks, loadTask, policyViolations, reviewCandidate, checkTests } from '../../../../agents/lib/cognitive-tool-loop.mjs';
import { createAssignments } from './toolWorkshopAssignments.mjs';
import { PROVIDERS } from '../../../../agents/lib/cognitive-model-client.mjs';

const REQUEST = /^[A-Za-z0-9_-]{8,100}$/;
const JOB = /^job-[a-f0-9-]{36}$/;
const TASK_ID = /^[a-z][a-z0-9-]{0,47}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const GOAL = /^[A-Za-z0-9_.:-]{1,160}$/;
const MAX_SPEC = 20_000, MAX_REVIEW = 60_000, MAX_CODE = 60_000, MAX_JOBS_LISTED = 30;

const refuse = (code, status = 400) => Object.assign(new Error(code), { status });
const sha = text => createHash('sha256').update(text).digest('hex');
const text = value => { if (typeof value !== 'string') throw refuse('FIELD_INVALID'); return value; };

// Preview defaults to no model execution. An existing workspace file mandate
// is not consent for paid development or for executing assistant-written tests.
export function workshopConsent(env = process.env) {
  const localEnabled = env.JACO_EXPERIMENTAL_TOOL_WORKSHOP === '1';
  const mode = env.JACO_EXPERIMENTAL_TOOL_WORKSHOP_MODE;
  // Preserve the existing explicitly enabled preview, but a review-only or unknown
  // mode can never start a model. Review and model execution are separate grants.
  const modelEnabled = localEnabled && (mode === undefined || mode === 'model');
  return { localEnabled, remoteEnabled: localEnabled && env.JACO_EXPERIMENTAL_REMOTE_TOOL_WORKSHOP === '1', modelEnabled };
}

function writeJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, file);
}

/**
 * Report a finished job to the shared memory (the Gameboard's memory that chats and Aura's missions read): always the
 * outcome, and the lessons only when the tool was accepted (they come from a promoted, reviewed tool). Returns the
 * entries written; a refused entry (for example a full memory) is skipped, never fatal.
 * @param {any} job
 * @param {{ add: (entry: any) => any }} memory
 */
export function reportToMemory(job, memory) {
  const written = [];
  const put = (kind, text) => { try { written.push(memory.add({ kind, text, chat: 'Tool workshop', source: 'tool-workshop', goalId: job.goalId || '' })); } catch { /* skipped */ } };
  const r = job.result;
  const proof=job.state==='ACCEPTED' && /^[a-f0-9]{64}$/.test(String(r?.codeHash||'')) && /^[a-f0-9]{64}$/.test(String(r?.reviewHash||''));
  const jobRef=JOB.test(String(job.id||'')) ? ` job ${job.id}.` : '';
  put('result', `Tool workshop ${job.task?.id}: ${job.state}` + (r ? ` after ${r.iterations} model attempt(s) (${r.stopReason})` : '') + (job.error ? `: ${String(job.error).slice(0, 200)}` : '') + '.' + jobRef + (proof ? ` Code SHA-256 ${r.codeHash}; review SHA-256 ${r.reviewHash}.` : job.state==='ACCEPTED' ? ' Verification proof unavailable; no lessons promoted.' : '') + (job.memoryStatus==='UNAVAILABLE' ? ' Shared memory hints were unavailable at job start.' : ''));
  if (proof && Array.isArray(r?.lessons)) for (const lesson of r.lessons.slice(0, 3)) put('fact', `Lesson from a verified tool (${job.task?.id}): ${String(lesson).slice(0, 300)}.${jobRef}`);
  return written;
}

/**
 * The workshop also runs development assignments (toolWorkshopAssignments): roles that chats take with next/submit and
 * that the computer's models take when an assignment names a provider for them. The computer works one thing at a
 * time, the same slot as jobs, and only while allowModels() says model execution is enabled.
 * @param {{ stateDir: string, agentsRoot: string, memoryFor?: (goalId: string | null) => any[], spawnImpl?: Function, nodePath?: string, onFinish?: (job: any) => void, onAssignment?: (assignment: any, event: any) => void, allowModels?: () => boolean, now?: () => Date }} options
 */
export function createToolWorkshop({ stateDir, agentsRoot, memoryFor = () => [], spawnImpl = nodeSpawn, nodePath = process.execPath, onFinish = () => {}, onAssignment = () => {}, allowModels = () => true, now = () => new Date() }) {
  if (typeof agentsRoot !== 'string' || !agentsRoot) throw new Error('TOOL_WORKSHOP_AGENTS_ROOT_REQUIRED');
  const lab = labPaths(agentsRoot), DEFAULT_TASKS_DIR = lab.tasksDir;
  const root = path.resolve(stateDir);
  const jobsDir = path.join(root, 'jobs'), tasksDir = path.join(root, 'tasks'), loopState = path.join(root, 'loop');
  const workDir = path.join(root, 'assignment-work');
  for (const dir of [root, jobsDir, tasksDir, loopState, workDir]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const jobFile = id => path.join(jobsDir, `${id}.json`);
  const read = id => { try { return JSON.parse(fs.readFileSync(jobFile(id), 'utf8')); } catch { return null; } };
  const all = () => fs.readdirSync(jobsDir).filter(f => /^job-[a-f0-9-]{36}\.json$/.test(f)).map(f => read(f.slice(0, -5))).filter(Boolean)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  let running = null;

  // Recovery: whatever was running when JACO stopped has an unknown outcome. Never restart it automatically.
  for (const job of all()) {
    if (job.state === 'RUNNING' || job.state === 'STARTING')
      writeJson(jobFile(job.id), { ...job, state: 'UNKNOWN', finishedAt: now().toISOString(),
        error: 'JACO stopped while the job ran. Check the result before starting a new job.' });
  }

  const project = job => ({ id: job.id, requestId: job.requestId, state: job.state, origin: job.origin, goalId: job.goalId ?? null,
    task: job.task, consolidate: job.consolidate === true, provider: job.provider, model: job.model, limits: job.limits, createdAt: job.createdAt, finishedAt: job.finishedAt ?? null,
    result: job.result ?? null, error: job.error ?? null, memoryStatus: job.memoryStatus ?? 'UNOBSERVED' });

  function resolveTask(ref) {
    if (typeof ref !== 'string') throw refuse('TASK_REF_REQUIRED');
    if (JOB.test(ref)) {
      const job = read(ref); if (!job) throw refuse('TASK_NOT_FOUND', 404);
      const task = loadTask(job.task.id, path.join(tasksDir, job.id));
      if (!job.task.reviewHash || task.reviewHash !== job.task.reviewHash) throw refuse('WORKSHOP_REVIEW_CHANGED', 409);
      return task;
    }
    if (!TASK_ID.test(ref) || !listTasks(DEFAULT_TASKS_DIR).includes(ref)) throw refuse('TASK_NOT_FOUND', 404);
    return loadTask(ref, DEFAULT_TASKS_DIR);
  }

  function finish(id, patch) {
    const job = read(id); if (!job || !['RUNNING','STARTING'].includes(job.state)) return;
    const done = { ...job, ...patch, finishedAt: now().toISOString() };
    writeJson(jobFile(id), done);
    if (running === id) running = null;
    try { onFinish(project(done)); } catch { /* reporting must not change the job's recorded outcome */ }
    // A finished job frees the computer: an assignment's job reports to its assignment, then queued roles continue.
    if (done.assignment) codeJobDone(done).catch(() => {}).finally(pump); else later();
  }

  /** Run a module against a hidden review in the sandbox; policy violations are refused before anything runs. */
  async function runReview(task, source) {
    const policy = policyViolations(source);
    if (policy.length) return { accepted: false, passed: 0, total: null, policy, failed: [], message: 'Rejected before running: the module ' + policy.join('; ') + '.' };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-workshop-test-'));
    try {
      const file = path.join(dir, 'candidate.mjs');
      fs.writeFileSync(file, source, { mode: 0o600 });
      const report = await reviewCandidate(task, file, { paths: lab });
      return { task: task.id, accepted: report.accepted, passed: report.passed, total: report.total, codeHash: report.codeHash, reviewHash: report.reviewHash,
        failed: report.cases.filter(c => !c.passed).map(c => ({ name: c.name, error: c.error })) };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  const assignments = createAssignments({
    dir: path.join(root, 'assignments'), now, providers: PROVIDERS, onChange: (a, e) => onAssignment(a, e),
    checkTests: review => checkTests(review, { paths: lab }),
    async testCode({ review, reviewHash, taskId }, code) {
      // The review is copied into a fresh task folder: the sandbox may read only that folder, and the hash pins it.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-assignment-review-'));
      try {
        const source = fs.readFileSync(review, 'utf8');
        if (sha(source) !== reviewHash) throw refuse('ASSIGNMENT_REVIEW_CHANGED', 409);
        fs.mkdirSync(path.join(dir, taskId)); fs.writeFileSync(path.join(dir, taskId, 'review.mjs'), source, { mode: 0o600 });
        return await runReview({ id: taskId, dir: path.join(dir, taskId), reviewHash }, code);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    },
  });
  assignments.recoverComputer();

  /** The computer's developer job for an assignment ended: verify its tool independently, or hand the code to a debugger. */
  async function codeJobDone(job) {
    const { claimId, agent } = job.assignment;
    if (job.state === 'ACCEPTED') {
      let code = null;
      try { code = fs.readFileSync(path.join(jobsDir, `${job.id}.tool.mjs`), 'utf8'); } catch { code = null; }
      if (code !== null) {
        const outcome = await assignments.submit({ claimId, agent, code });
        if (outcome.accepted || outcome.stage !== 'CODE') return;
      }
      assignments.computerCodeFailed({ claimId, agent, failure: { passed: null, total: job.result?.total ?? null, failed: [], policy: null, note: 'The verified tool could not be read back or did not pass again.' } });
    } else if (job.state === 'NOT_ACCEPTED') {
      assignments.computerCodeFailed({ claimId, agent, failure: { passed: job.result?.firstPass ?? null, total: job.result?.total ?? null, failed: [], policy: null,
        note: `The computer's developer stopped (${job.result?.stopReason}) after ${job.result?.iterations} attempt(s) without passing.` } });
    } else {
      assignments.computerGaveUp({ claimId, agent, reason: `The developer job ${job.state}: ${String(job.error || '').slice(0, 200)}` });
    }
  }

  /** The computer's test writer: a model writes the hidden review, which is submitted like any other agent's. */
  function writeTests(claim, agent, provider) {
    const work = path.join(workDir, claim.assignmentId);
    fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true, mode: 0o700 });
    const specFile = path.join(work, 'spec.md'), out = path.join(work, 'review.mjs'), feedbackFile = path.join(work, 'feedback.md');
    fs.writeFileSync(specFile, claim.spec, { mode: 0o600 });
    if (claim.note) fs.writeFileSync(feedbackFile, `A debugger found a problem in the earlier tests:\n${claim.note}`, { mode: 0o600 });
    const args = [lab.cli, 'write-tests', '--spec-file', specFile, '--out', out, '--provider', provider, '--attempts', '2', ...(claim.note ? ['--feedback-file', feedbackFile] : [])];
    const giveUp = reason => { try { assignments.computerGaveUp({ claimId: claim.claimId, agent, reason }); } catch { /* lease already gone */ } };
    running = `tests:${claim.assignmentId}`;
    const done = async (stdout, failure) => {
      try {
        let report = null; try { report = JSON.parse(stdout); } catch { report = null; }
        if (report) { try { assignments.recordCost(claim.assignmentId, agent, report.spentUsd, report.costComplete); } catch { /* the outcome below still counts */ } }
        if (failure || !report?.accepted || !fs.existsSync(out)) return giveUp(failure || `The test writer did not produce accepted tests: ${String(report?.reason ?? 'no report').slice(0, 200)}`);
        const outcome = await assignments.submit({ claimId: claim.claimId, agent, review: fs.readFileSync(out, 'utf8') });
        if (!outcome.accepted) giveUp(`The written tests were refused: ${String(outcome.reason).slice(0, 200)}`);
      } catch (error) { giveUp(String(error?.message || error).slice(0, 200)); }
      finally { fs.rmSync(work, { recursive: true, force: true }); running = null; pump(); }
    };
    let child;
    try { child = spawnImpl(nodePath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: process.env }); }
    catch (error) { done('', `START_FAILED:${String(error?.message).slice(0, 160)}`); return; }
    let stdout = '', settled = false;
    const once = (failure) => { if (!settled) { settled = true; done(stdout, failure); } };
    child.stdout?.on('data', d => { if (stdout.length < 200_000) stdout += d; });
    child.on('error', error => once(`PROCESS_ERROR:${String(error?.message).slice(0, 160)}`));
    child.on('close', () => once(null));
  }

  /** Give the computer its next role when it is free and model execution is allowed. Never throws. */
  function pump() {
    try {
      if (running || !allowModels()) return;
      const work = assignments.computerWork();
      if (!work) return;
      const agent = `computer:${work.provider}`;
      const claim = assignments.next({ agent });
      if (!claim) return;
      if (claim.stage === 'TESTS') return writeTests(claim, agent, work.provider);
      const files = assignments.files(claim.assignmentId);
      try {
        launch({ requestId: claim.claimId, task: { id: claim.taskId, spec: claim.spec, review: fs.readFileSync(files.review, 'utf8') },
          provider: work.provider, goalId: claim.goalId ?? undefined, origin: `assignment:${claim.assignmentId}` },
          { id: claim.assignmentId, claimId: claim.claimId, agent });
      } catch (error) { assignments.computerGaveUp({ claimId: claim.claimId, agent, reason: `The developer job could not start: ${String(error?.message).slice(0, 160)}` }); }
    } catch { /* the queue stays as it is; the next change pumps again */ }
  }
  const later = () => setImmediate(pump);

  const requireReviewOnlyMode = input => { if (input?.reviewOnly === true && allowModels()) throw refuse('WORKSHOP_REVIEW_ONLY_REQUIRED',403); };
  const api = {
    providers: PROVIDERS,
    /** Built-in tasks a chat can develop against (their reviews stay hidden) and the most recent jobs. */
    catalog() {
      return { tasks: listTasks(DEFAULT_TASKS_DIR).map(id => ({ id, spec: loadTask(id, DEFAULT_TASKS_DIR).spec })),
        jobs: all().slice(0, MAX_JOBS_LISTED).map(project), running };
    },
    status(id) {
      if (!JOB.test(String(id || ''))) throw refuse('JOB_ID_INVALID');
      const job = read(id); if (!job) throw refuse('JOB_NOT_FOUND', 404);
      const out = project(job);
      if (job.state === 'ACCEPTED') {
        // Old jobs referenced the rolling per-task file. Only a pinned per-job
        // snapshot can be served as the verified result of this request.
        try {
          const file = path.join(jobsDir, `${id}.tool.mjs`);
          const stat = fs.lstatSync(file);
          if (!job.result?.codeHash || !stat.isFile() || stat.size > MAX_CODE) throw Error();
          const bytes = fs.readFileSync(file);
          if (bytes.length > MAX_CODE || sha(bytes) !== job.result.codeHash) throw Error();
          out.tool = bytes.toString('utf8');
        } catch { out.verificationError = 'WORKSHOP_TOOL_PROOF_UNAVAILABLE'; }
      }
      return out;
    },
    /**
     * Start one development job. `task` is either a built-in task id / earlier job id (task.ref) or a new task with
     * `id`, `spec` (what to build) and `review` (an ES module exporting `entry` and `cases`; hidden from the model).
     * @param {{ requestId?: any, task?: any, provider?: any, model?: any, consolidate?: boolean, maxIterations?: any, budgetUsd?: any, goalId?: any, origin?: string }} [options]
     */
    start(options = {}) { return launch(options, null); },
    /**
     * The caller is the developer: test its module against a task's hidden review. Nothing is promoted.
     * @param {{ taskRef?: any, code?: any }} [options]
     */
    async test({ taskRef, code } = {}) {
      const task = resolveTask(taskRef);
      const source = text(code);
      if (!source.trim() || source.length > MAX_CODE) throw refuse('CODE_INVALID');
      return runReview(task, source);
    },
    /** Development assignments: roles for separate agents, taken in turn. */
    assignments: {
      /** @param {any} input */
      create(input) { requireReviewOnlyMode(input); const out = assignments.create(input); later(); return out; },
      list: (/** @type {any} */ input) => assignments.list(input),
      get: (/** @type {any} */ id) => assignments.get(id),
      /** @param {{ agent: string, reviewOnly?: boolean }} input */
      next(input) { requireReviewOnlyMode(input); if (String(input?.agent || '').startsWith('computer:')) throw refuse('AGENT_INVALID'); return assignments.next(input); },
      /** @param {any} input */
      release(input) { requireReviewOnlyMode(input); const out = assignments.release(input); later(); return out; },
      /** @param {any} input */
      async submit(input) { requireReviewOnlyMode(input); const out = await assignments.submit(input); later(); return out; },
      pump: later,
    },
  };

  /**
   * @param {{ requestId?: any, task?: any, provider?: any, model?: any, consolidate?: boolean, maxIterations?: any, budgetUsd?: any, goalId?: any, origin?: string }} options
   * @param {{ id: string, claimId: string, agent: string } | null} assignmentRef
   */
  function launch({ requestId, task, provider = 'claude-cli', model, consolidate = false, maxIterations = 6, budgetUsd = 1, goalId, origin = 'local' } = {}, assignmentRef) {
      if (!REQUEST.test(String(requestId || ''))) throw refuse('REQUEST_ID_INVALID');
      const existing = all().find(j => j.requestId === requestId);
      if (existing) return { ...project(existing), duplicate: true };
      if (!allowModels()) throw refuse('WORKSHOP_MODEL_EXECUTION_DISABLED', 403);
      if (running) throw refuse('WORKSHOP_BUSY', 409);
      if (!PROVIDERS.includes(provider)) throw refuse('PROVIDER_UNKNOWN');
      if (model !== undefined && model !== null && !MODEL.test(String(model))) throw refuse('MODEL_INVALID');
      if (typeof consolidate !== 'boolean') throw refuse('CONSOLIDATION_INVALID');
      if (!Number.isSafeInteger(maxIterations) || maxIterations < 1 || maxIterations > 12) throw refuse('ITERATIONS_INVALID');
      if (typeof budgetUsd !== 'number' || !(budgetUsd > 0) || budgetUsd > 10) throw refuse('BUDGET_INVALID');
      if (goalId !== undefined && goalId !== null && !GOAL.test(String(goalId))) throw refuse('GOAL_ID_INVALID');
      const id = `job-${randomUUID()}`;
      const dir = path.join(tasksDir, id);
      let taskInfo;
      if (task?.ref) {
        const source = resolveTask(task.ref);
        fs.cpSync(source.dir, path.join(dir, source.id), { recursive: true });
        taskInfo = { id: source.id, ref: task.ref, reviewHash: source.reviewHash };
      } else {
        const taskId = String(task?.id || '');
        if (!TASK_ID.test(taskId)) throw refuse('TASK_ID_INVALID');
        const spec = text(task?.spec), review = text(task?.review);
        if (!spec.trim() || spec.length > MAX_SPEC) throw refuse('TASK_SPEC_INVALID');
        if (!/export\s+const\s+entry\b/.test(review) || !/export\s+const\s+cases\b/.test(review) || review.length > MAX_REVIEW) throw refuse('TASK_REVIEW_INVALID');
        fs.mkdirSync(path.join(dir, taskId), { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(dir, taskId, 'TASK.md'), spec, { mode: 0o600 });
        fs.writeFileSync(path.join(dir, taskId, 'review.mjs'), review, { mode: 0o600 });
        taskInfo = { id: taskId, ref: null, reviewHash: sha(review) };
      }
      const job = { schema: 'jaco.tool-workshop-job/v1', id, requestId, state: 'RUNNING', origin: String(origin).slice(0, 120),
        goalId: goalId ?? null, task: taskInfo, provider, model: model ?? null, limits: { maxIterations, budgetUsd }, consolidate,
        createdAt: now().toISOString(), ...(assignmentRef ? { assignment: assignmentRef } : {}) };
      // The job's goal memory goes to the loop as untrusted hints; distinguish a failed read from an empty memory.
      let hints = [];
      let memoryStatus='READ';
      try { hints = (memoryFor(goalId ?? null) || []).slice(-20).map(h => ({ kind: String(h?.kind || 'note'), text: String(h?.text || '').slice(0, 500) })); } catch { hints = []; memoryStatus='UNAVAILABLE'; }
      Object.assign(job,{memoryStatus});
      writeJson(jobFile(id), job);
      running = id;
      const hintsFile = path.join(jobsDir, `${id}.hints.json`);
      if (hints.length) writeJson(hintsFile, hints);
      const args = [lab.cli, 'run', '--task', taskInfo.id, '--tasks-dir', dir, '--state', loopState, '--provider', provider, ...(hints.length ? ['--hints-file', hintsFile] : []),
        ...(consolidate ? ['--consolidate'] : []), '--max-iterations', String(maxIterations), '--budget-usd', String(budgetUsd), ...(model ? ['--model', String(model)] : [])];
      let child;
      try { child = spawnImpl(nodePath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: process.env }); }
      catch (error) { finish(id, { state: 'FAILED', error: `START_FAILED:${String(error?.message).slice(0, 160)}` }); throw refuse('WORKSHOP_START_FAILED', 503); }
      let stdout = '', log = '';
      child.stdout?.on('data', d => { if (stdout.length < 2_000_000) stdout += d; });
      child.stderr?.on('data', d => { log = (log + d).slice(-8_000); });
      child.on('error', error => finish(id, { state: 'FAILED', error: `PROCESS_ERROR:${String(error?.message).slice(0, 160)}` }));
      child.on('close', code => {
        // The error event may already have finalized this job. A late close
        // must never publish a tool or change its terminal receipt.
        if (!['RUNNING','STARTING'].includes(read(id)?.state)) return;
        let out = null;
        try { out = JSON.parse(stdout); } catch { /* reported below */ }
        const result = out?.results?.[0];
        if (!result) return finish(id, { state: 'FAILED', error: `LOOP_FAILED:${code}:${log.split('\n').filter(Boolean).at(-1)?.slice(0, 200) ?? ''}` });
        if (consolidate && result.accepted) {
          const card = result.consolidation;
          const winner = card?.scores?.find?.(s => s.iteration === card.winner);
          if (!winner?.eligible || winner.codeHash !== result.codeHash ||
              !Number.isSafeInteger(card.points) || card.points < 0 || card.points !== winner.points)
            return finish(id, { state: 'FAILED', error: 'WORKSHOP_SCORE_PROOF_MISMATCH' });
        }
        if (result.accepted) {
          if (code !== 0) return finish(id, { state: 'FAILED', error: 'WORKSHOP_LOOP_EXIT_CONFLICT' });
          if (result.task !== taskInfo.id || result.reviewHash !== taskInfo.reviewHash)
            return finish(id, { state: 'FAILED', error: 'WORKSHOP_REVIEW_PROOF_MISMATCH' });
          try {
            const toolFile = path.join(loopState, 'skills', taskInfo.id, 'tool.mjs');
            const stat = fs.lstatSync(toolFile);
            if (!stat.isFile() || stat.size > MAX_CODE) throw Error();
            const bytes = fs.readFileSync(toolFile);
            if (bytes.length > MAX_CODE || sha(bytes) !== result.codeHash) throw Error();
            fs.writeFileSync(path.join(jobsDir, `${id}.tool.mjs`), bytes, { mode: 0o600, flag: 'wx' });
          } catch { return finish(id, { state: 'FAILED', error: 'WORKSHOP_TOOL_PROOF_UNAVAILABLE' }); }
        }
        finish(id, { state: result.accepted ? 'ACCEPTED' : 'NOT_ACCEPTED',
          result: { ...(consolidate ? { consolidation: result.consolidation } : {}), codeHash: result.accepted ? result.codeHash : null, reviewHash: result.accepted ? result.reviewHash : null, stopReason: result.stopReason, iterations: result.iterations, firstPass: result.firstPass, total: result.total,
            lessonsRecorded: result.lessonsRecorded, lessons: Array.isArray(result.lessons) ? result.lessons.slice(0, 3).map(l => String(l).slice(0, 300)) : [],
            hintsOffered: Number(result.hintsOffered) || 0, spentUsd: result.spentUsd, costComplete: result.costComplete === true, durationMs: result.durationMs,
            progress: log.split('\n').filter(l => l.startsWith('[tool-loop]')).slice(-12) } });
      });
      return project(job);
  }
  later();
  return api;
}
