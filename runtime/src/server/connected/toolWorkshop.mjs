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
import { labPaths, listTasks, loadTask, policyViolations, reviewCandidate } from '../../../../agents/lib/cognitive-tool-loop.mjs';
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
  return { localEnabled, remoteEnabled: localEnabled && env.JACO_EXPERIMENTAL_REMOTE_TOOL_WORKSHOP === '1' };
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
  put('result', `Tool workshop ${job.task?.id}: ${job.state}` + (r ? ` after ${r.iterations} model attempt(s) (${r.stopReason})` : '') + (job.error ? `: ${String(job.error).slice(0, 200)}` : '') + '.');
  if (job.state === 'ACCEPTED' && Array.isArray(r?.lessons)) for (const lesson of r.lessons.slice(0, 3)) put('fact', `Lesson from a verified tool (${job.task?.id}): ${String(lesson).slice(0, 300)}`);
  return written;
}

/**
 * @param {{ stateDir: string, agentsRoot: string, memoryFor?: (goalId: string | null) => any[], spawnImpl?: Function, nodePath?: string, onFinish?: (job: any) => void, now?: () => Date }} options
 */
export function createToolWorkshop({ stateDir, agentsRoot, memoryFor = () => [], spawnImpl = nodeSpawn, nodePath = process.execPath, onFinish = () => {}, now = () => new Date() }) {
  if (typeof agentsRoot !== 'string' || !agentsRoot) throw new Error('TOOL_WORKSHOP_AGENTS_ROOT_REQUIRED');
  const lab = labPaths(agentsRoot), DEFAULT_TASKS_DIR = lab.tasksDir;
  const root = path.resolve(stateDir);
  const jobsDir = path.join(root, 'jobs'), tasksDir = path.join(root, 'tasks'), loopState = path.join(root, 'loop');
  for (const dir of [root, jobsDir, tasksDir, loopState]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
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
    task: job.task, provider: job.provider, model: job.model, limits: job.limits, createdAt: job.createdAt, finishedAt: job.finishedAt ?? null,
    result: job.result ?? null, error: job.error ?? null });

  function resolveTask(ref) {
    if (typeof ref !== 'string') throw refuse('TASK_REF_REQUIRED');
    if (JOB.test(ref)) {
      const job = read(ref); if (!job) throw refuse('TASK_NOT_FOUND', 404);
      return loadTask(job.task.id, path.join(tasksDir, job.id));
    }
    if (!TASK_ID.test(ref) || !listTasks(DEFAULT_TASKS_DIR).includes(ref)) throw refuse('TASK_NOT_FOUND', 404);
    return loadTask(ref, DEFAULT_TASKS_DIR);
  }

  function finish(id, patch) {
    const job = read(id); if (!job) return;
    const done = { ...job, ...patch, finishedAt: now().toISOString() };
    writeJson(jobFile(id), done);
    if (running === id) running = null;
    try { onFinish(project(done)); } catch { /* reporting must not change the job's recorded outcome */ }
  }

  return {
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
     * @param {{ requestId?: any, task?: any, provider?: any, model?: any, maxIterations?: any, budgetUsd?: any, goalId?: any, origin?: string }} [options]
     */
    start({ requestId, task, provider = 'claude-cli', model, maxIterations = 6, budgetUsd = 1, goalId, origin = 'local' } = {}) {
      if (!REQUEST.test(String(requestId || ''))) throw refuse('REQUEST_ID_INVALID');
      const existing = all().find(j => j.requestId === requestId);
      if (existing) return { ...project(existing), duplicate: true };
      if (running) throw refuse('WORKSHOP_BUSY', 409);
      if (!PROVIDERS.includes(provider)) throw refuse('PROVIDER_UNKNOWN');
      if (model !== undefined && model !== null && !MODEL.test(String(model))) throw refuse('MODEL_INVALID');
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
        goalId: goalId ?? null, task: taskInfo, provider, model: model ?? null, limits: { maxIterations, budgetUsd },
        createdAt: now().toISOString() };
      writeJson(jobFile(id), job);
      running = id;
      // The job's goal memory (the Gameboard's shared memory) goes to the loop as untrusted hints; a failed read gives none.
      let hints = [];
      try { hints = (memoryFor(goalId ?? null) || []).slice(-20).map(h => ({ kind: String(h?.kind || 'note'), text: String(h?.text || '').slice(0, 500) })); } catch { hints = []; }
      const hintsFile = path.join(jobsDir, `${id}.hints.json`);
      if (hints.length) writeJson(hintsFile, hints);
      const args = [lab.cli, 'run', '--task', taskInfo.id, '--tasks-dir', dir, '--state', loopState, '--provider', provider, ...(hints.length ? ['--hints-file', hintsFile] : []),
        '--max-iterations', String(maxIterations), '--budget-usd', String(budgetUsd), ...(model ? ['--model', String(model)] : [])];
      let child;
      try { child = spawnImpl(nodePath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: process.env }); }
      catch (error) { finish(id, { state: 'FAILED', error: `START_FAILED:${String(error?.message).slice(0, 160)}` }); throw refuse('WORKSHOP_START_FAILED', 503); }
      let stdout = '', log = '';
      child.stdout?.on('data', d => { if (stdout.length < 2_000_000) stdout += d; });
      child.stderr?.on('data', d => { log = (log + d).slice(-8_000); });
      child.on('error', error => finish(id, { state: 'FAILED', error: `PROCESS_ERROR:${String(error?.message).slice(0, 160)}` }));
      child.on('close', code => {
        let out = null;
        try { out = JSON.parse(stdout); } catch { /* reported below */ }
        const result = out?.results?.[0];
        if (!result) return finish(id, { state: 'FAILED', error: `LOOP_FAILED:${code}:${log.split('\n').filter(Boolean).at(-1)?.slice(0, 200) ?? ''}` });
        if (result.accepted) {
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
          result: { codeHash: result.accepted ? result.codeHash : null, stopReason: result.stopReason, iterations: result.iterations, firstPass: result.firstPass, total: result.total,
            lessonsRecorded: result.lessonsRecorded, lessons: Array.isArray(result.lessons) ? result.lessons.slice(0, 3).map(l => String(l).slice(0, 300)) : [],
            hintsOffered: Number(result.hintsOffered) || 0, spentUsd: result.spentUsd, costComplete: result.costComplete === true, durationMs: result.durationMs,
            progress: log.split('\n').filter(l => l.startsWith('[tool-loop]')).slice(-12) } });
      });
      return project(job);
    },
    /**
     * The caller is the developer: test its module against a task's hidden review. Nothing is promoted.
     * @param {{ taskRef?: any, code?: any }} [options]
     */
    async test({ taskRef, code } = {}) {
      const task = resolveTask(taskRef);
      const source = text(code);
      if (!source.trim() || source.length > MAX_CODE) throw refuse('CODE_INVALID');
      const policy = policyViolations(source);
      if (policy.length) return { accepted: false, passed: 0, total: null, policy, message: 'Rejected before running: the module ' + policy.join('; ') + '.' };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-workshop-test-'));
      try {
        const file = path.join(dir, 'candidate.mjs');
        fs.writeFileSync(file, source, { mode: 0o600 });
        const report = await reviewCandidate(task, file, { paths: lab });
        return { task: task.id, accepted: report.accepted, passed: report.passed, total: report.total, codeHash: report.codeHash,
          failed: report.cases.filter(c => !c.passed).map(c => ({ name: c.name, error: c.error })) };
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    },
  };
}
