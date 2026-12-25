// Development assignments of the tool workshop: one task on a Gameboard goal, worked through separate roles so that
// several agents (chats, the computer's CLI models) can each take the next open piece of work.
//
//   TESTS  -> someone writes the hidden review; it must pass checkTests (negative controls)
//   CODE   -> someone else makes a module pass it (a chat submitting code, or the computer's model in the loop)
//   DEBUG  -> the code did not pass: a third agent decides whether the code or a test is wrong
//   DONE   -> a module passed every case; BLOCKED -> too many rounds, for the operator
//
// The developer and the debugger never change the tests: a "tests" verdict sends the assignment back to TESTS.
// next() hands out the oldest open role with a lease; an agent holds at most one role, and an expired lease reopens
// the role. Identities are what agents call themselves ("chat:<name>") or the computer's provider
// ("computer:<provider>"): role separation between chats is advisory, not authentication.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

export const LEASE_MS = 15 * 60_000;
export const COMPUTER_LEASE_MS = 60 * 60_000;
export const MAX_ROUNDS = 3;
export const MAX_CODE_SUBMITS = 6;
const ASSIGNMENT = /^asg-[a-f0-9-]{36}$/;
const CLAIM = /^clm-[a-f0-9-]{36}$/;
const REVIEW_ACTOR = /^chat:mcp-[A-Za-z0-9_-]{32}$/;
const AGENT = /^(?:chat|computer):[\p{L}\p{N} ._#-]{1,60}$/u;
const TASK_ID = /^[a-z][a-z0-9-]{0,47}$/;
const GOAL = /^[A-Za-z0-9_.:-]{1,160}$/;
const REQUEST = /^[A-Za-z0-9_-]{8,100}$/;
const MAX_SPEC = 12_000, MAX_REVIEW = 30_000, MAX_CODE = 60_000, MAX_REASON = 2_000, MAX_HISTORY = 40;
const OPEN = ['TESTS', 'CODE', 'DEBUG'];

const refuse = (code, status = 400) => Object.assign(new Error(code), { status });
const sha = text => createHash('sha256').update(text).digest('hex');

/** What an agent calls itself, normalized; a chat is always "chat:" so it can never pose as the computer. */
export function agentName(raw, { computer = false } = {}) {
  const name = String(raw || '').trim().replace(/^(?:chat|computer):/i, '').replace(/[^\p{L}\p{N} ._#-]/gu, '').trim().slice(0, 60);
  return (computer ? 'computer:' : 'chat:') + (name || 'unnamed');
}

/**
 * @param {{ dir: string, now?: () => Date, providers?: readonly string[], checkTests: (review: string) => Promise<any>, testCode: (files: { review: string, reviewHash: string, taskId: string }, code: string) => Promise<any>, onChange?: (assignment: any, event: any) => void }} options
 */
export function createAssignments({ dir, now = () => new Date(), providers = [], checkTests, testCode, onChange = () => {} }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = id => path.join(dir, `${id}.json`);
  const reviewFile = id => path.join(dir, `${id}.review.mjs`);
  const toolFile = id => path.join(dir, `${id}.tool.mjs`);
  const read = id => { try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; } };
  const write = a => { const tmp = `${file(a.id)}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(a, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, file(a.id)); };
  const all = () => fs.readdirSync(dir).filter(f => /^asg-[a-f0-9-]{36}\.json$/.test(f)).map(f => read(f.slice(0, -5))).filter(Boolean)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const at = () => now().toISOString();
  // One review per claim in this runtime. A replacement claim can proceed; the
  // previous review must revalidate its durable lease before committing anything.
  const inFlight = new Set();

  function project(a) {
    return { id: a.id, requestId: a.requestId, goalId: a.goalId, task: { id: a.task.id, spec: a.task.spec }, ...(a.reviewOnly === true ? {reviewOnly:true} : {}), stage: a.stage, round: a.round,
      testsBy: a.testsBy ?? null, codeBy: a.codeBy ?? null, auto: a.auto,
      lease: a.lease ? { agent: a.lease.agent, stage: a.lease.stage, until: a.lease.until } : null,
      cases: a.cases ?? null, codeSubmits: a.codeSubmits || 0, lastFailure: a.lastFailure ?? null, note: a.note ?? null, origin: a.origin,
      createdAt: a.createdAt, updatedAt: a.updatedAt, history: (a.history || []).slice(-10) };
  }
  function record(a, type, detail = {}) {
    const event = { at: at(), type, stage: a.stage, round: a.round, ...detail };
    a.history = [...(a.history || []), event].slice(-MAX_HISTORY);
    a.updatedAt = event.at;
    write(a);
    try { onChange(project(a), event); } catch { /* reporting never changes the assignment */ }
    return a;
  }
  const move = (a, stage, type, detail) => { a.stage = stage; a.lease = null; return record(a, type, detail); };
  /** A lease that ran out reopens its role; work done under it is not kept. */
  function expire(a) {
    if (a.lease && Date.parse(a.lease.until) <= now().getTime()) { const agent = a.lease.agent; a.lease = null; record(a, 'lease.expired', { agent }); }
    return a;
  }
  const current = () => all().map(expire);
  function load(id) {
    if (!ASSIGNMENT.test(String(id || ''))) throw refuse('ASSIGNMENT_ID_INVALID');
    const a = read(id); if (!a) throw refuse('ASSIGNMENT_NOT_FOUND', 404);
    return expire(a);
  }
  function held(claimId, agent, reviewOnly = false) {
    if (!CLAIM.test(String(claimId || ''))) throw refuse('CLAIM_ID_INVALID');
    const a = current().find(x => x.lease?.claimId === claimId);
    if (!a || a.lease.agent !== agent || (a.reviewOnly === true) !== (reviewOnly === true)) throw refuse('CLAIM_NOT_HELD', 409);
    return a;
  }

  /** Whether this agent may take the assignment's open role now. */
  function mayTake(a, agent) {
    if (a.lease || !OPEN.includes(a.stage)) return false;
    const computer = agent.startsWith('computer:');
    // A role assigned to the computer's model is not offered to chats, and the computer takes only roles assigned to it.
    if (a.stage === 'TESTS' && (a.auto.tests ? agent !== `computer:${a.auto.tests}` : computer)) return false;
    if (a.stage === 'CODE' && (a.auto.code ? agent !== `computer:${a.auto.code}` : computer)) return false;
    if (a.stage === 'DEBUG' && computer) return false;
    if (a.stage === 'CODE' && a.testsBy === agent) return false;
    if (a.stage === 'DEBUG' && (a.testsBy === agent || a.codeBy === agent)) return false;
    return true;
  }
  function lease(a, agent, ms) {
    a.lease = { claimId: `clm-${randomUUID()}`, agent, stage: a.stage, until: new Date(now().getTime() + ms).toISOString() };
    record(a, 'role.taken', { agent });
    return a;
  }

  function claimView(a) {
    const base = { claimId: a.lease.claimId, assignmentId: a.id, stage: a.stage, round: a.round, goalId: a.goalId, taskId: a.task.id,
      spec: a.task.spec, leaseUntil: a.lease.until, note: a.note ?? null };
    if (a.stage === 'TESTS') return { ...base, instructions: 'Write the hidden tests: an ES module exporting entry (the name of the function the tool exports, as a string literal) and cases: [{ name, run: m => true | "what was wrong" }]. At least 3 cases; a missing or do-nothing tool must fail at least three quarters of them. No imports, files, process or eval. Submit it as review.' };
    if (a.stage === 'CODE') return { ...base, lastFailure: a.lastFailure ?? null, submitsLeft: MAX_CODE_SUBMITS - (a.codeSubmits || 0),
      instructions: 'Write the tool: one ES module that does what the spec says, without imports, files, environment or eval. Submit it as code; you get the failing case names and errors back and can submit again while your lease lasts. The tests stay hidden.' };
    return { ...base, review: fs.readFileSync(reviewFile(a.id), 'utf8'), lastCode: a.lastCode ?? null, lastFailure: a.lastFailure ?? null,
      instructions: 'Decide whether the code or the tests are wrong. Submit verdict "code" (with what the developer must fix) or "tests" (with which case is wrong and why). You cannot change either yourself.' };
  }

  function reopen(a, verdict, why, agent) {
    a.note = why;
    if (a.round >= MAX_ROUNDS) { move(a, 'BLOCKED', 'blocked', { agent, verdict, reason: why }); return { stage: 'BLOCKED' }; }
    a.round += 1; a.codeSubmits = 0;
    if (verdict === 'tests') { a.testsBy = null; move(a, 'TESTS', 'debug.tests', { agent, reason: why }); return { stage: 'TESTS', round: a.round }; }
    move(a, 'CODE', 'debug.code', { agent, reason: why }); return { stage: 'CODE', round: a.round };
  }

  async function submitTests(a, agent, review) {
    if (typeof review !== 'string' || !review.trim() || review.length > MAX_REVIEW) throw refuse('REVIEW_INVALID');
    const claimId = a.lease.claimId;
    const check = await checkTests(review);
    // The sandbox is asynchronous: the claim could have expired, been released,
    // or been superseded. Reload the current assignment to fence the old result
    // and retain events recorded while the reviewer was working.
    a = held(claimId, agent, a.reviewOnly === true);
    if (!check.accepted) { record(a, 'tests.refused', { agent, reason: String(check.reason).slice(0, 300) }); return { accepted: false, stage: 'TESTS', reason: check.reason }; }
    fs.writeFileSync(reviewFile(a.id), review, { mode: 0o600 });
    Object.assign(a, { reviewHash: sha(review), testsBy: agent, cases: check.total, codeSubmits: 0, lastFailure: null, lastCode: null });
    move(a, 'CODE', 'tests.accepted', { agent, cases: check.total });
    return { accepted: true, stage: 'CODE', cases: check.total };
  }
  async function submitCode(a, agent, code) {
    if (typeof code !== 'string' || !code.trim() || code.length > MAX_CODE) throw refuse('CODE_INVALID');
    const claimId = a.lease.claimId;
    const report = await testCode({ review: reviewFile(a.id), reviewHash: a.reviewHash, taskId: a.task.id }, code);
    a = held(claimId, agent, a.reviewOnly === true);
    // Do not promote a candidate merely because a reviewer returned accepted.
    if (typeof report?.accepted !== 'boolean' || (report.accepted === true && (report.codeHash !== sha(code) || report.reviewHash !== a.reviewHash ||
        !Number.isSafeInteger(a.cases) || a.cases < 1 || report.passed !== a.cases || report.total !== a.cases)))
      throw refuse('ASSIGNMENT_REVIEW_PROOF_MISMATCH', 409);
    a.codeSubmits = (a.codeSubmits || 0) + 1; a.lastCode = code; a.codeBy = agent;
    if (report.accepted) {
      fs.writeFileSync(toolFile(a.id), code, { mode: 0o600 });
      Object.assign(a, { lastFailure: null, codeHash: sha(code) });
      move(a, 'DONE', 'code.accepted', { agent, passed: report.passed, total: report.total });
      return { accepted: true, stage: 'DONE', passed: report.passed, total: report.total };
    }
    a.lastFailure = { passed: report.passed ?? 0, total: report.total ?? null, failed: (report.failed || []).slice(0, 20), policy: report.policy ?? null };
    if (a.codeSubmits >= MAX_CODE_SUBMITS) { move(a, 'DEBUG', 'code.exhausted', { agent, passed: a.lastFailure.passed, total: a.lastFailure.total }); return { accepted: false, stage: 'DEBUG', ...a.lastFailure }; }
    record(a, 'code.failed', { agent, passed: a.lastFailure.passed, total: a.lastFailure.total });
    return { accepted: false, stage: 'CODE', submitsLeft: MAX_CODE_SUBMITS - a.codeSubmits, ...a.lastFailure };
  }

  return {
    /** @param {{ requestId?: any, goalId?: any, taskId?: any, spec?: any, auto?: any, origin?: string, reviewOnly?: boolean }} [input] */
    create({ requestId, goalId, taskId, spec, auto = {}, origin = 'local', reviewOnly = false } = {}) {
      if (!REQUEST.test(String(requestId || ''))) throw refuse('REQUEST_ID_INVALID');
      if (reviewOnly && (!REVIEW_ACTOR.test(origin) || auto?.tests || auto?.code)) throw refuse('REVIEW_ONLY_ASSIGNMENT_REQUIRED',403);
      const existing = all().find(a => a.requestId === requestId);
      if (existing) {
        if ((existing.reviewOnly === true || reviewOnly) && ((existing.reviewOnly === true) !== (reviewOnly === true) || existing.origin !== origin ||
            existing.task.id !== taskId || existing.task.spec !== spec || existing.goalId !== (goalId || null))) throw refuse('REQUEST_CONFLICT',409);
        return { ...project(existing), duplicate: true };
      }
      if (goalId !== undefined && goalId !== null && goalId !== '' && !GOAL.test(String(goalId))) throw refuse('GOAL_ID_INVALID');
      if (!TASK_ID.test(String(taskId || ''))) throw refuse('TASK_ID_INVALID');
      if (typeof spec !== 'string' || spec.trim().length < 10 || spec.length > MAX_SPEC) throw refuse('TASK_SPEC_INVALID');
      const roles = { tests: auto?.tests || null, code: auto?.code || null };
      for (const p of Object.values(roles)) if (p !== null && !providers.includes(p)) throw refuse('PROVIDER_UNKNOWN');
      // The tests and the code must come from different models, or the tests would not be independent.
      if (roles.tests && roles.tests === roles.code) throw refuse('ROLES_MUST_DIFFER');
      const a = { schema: 'jaco.tool-workshop-assignment/v1', id: `asg-${randomUUID()}`, requestId, goalId: goalId || null,
        task: { id: String(taskId), spec }, stage: 'TESTS', round: 1, codeSubmits: 0, lease: null, origin: String(origin).slice(0, 120),
        auto: roles, ...(reviewOnly ? { reviewOnly: true } : {}), createdAt: at(), history: [] };
      return project(record(a, 'created', { origin: a.origin, auto: roles }));
    },
    list({ goalId } = {}) { return current().filter(a => !goalId || a.goalId === goalId).map(project); },
    get(id) {
      const a = load(id), out = project(a);
      if (a.stage === 'DONE') {
        try {
          const tool = toolFile(a.id), review = reviewFile(a.id);
          const codeStat = fs.lstatSync(tool), reviewStat = fs.lstatSync(review);
          if (!codeStat.isFile() || !reviewStat.isFile() || codeStat.size > MAX_CODE * 4 || reviewStat.size > MAX_REVIEW * 4) throw Error();
          const bytes = fs.readFileSync(tool), tests = fs.readFileSync(review);
          if (bytes.length > MAX_CODE * 4 || tests.length > MAX_REVIEW * 4 || !a.codeHash || !a.reviewHash ||
              sha(bytes) !== a.codeHash || sha(tests) !== a.reviewHash) throw Error();
          out.tool = bytes.toString('utf8');
          out.codeHash = a.codeHash;
          out.reviewHash = a.reviewHash;
        } catch { out.verificationError = 'ASSIGNMENT_TOOL_PROOF_UNAVAILABLE'; }
      }
      return out;
    },
    /** Hand the agent its current role, or the oldest open one it may take; null when there is nothing for it. */
    next({ agent, reviewOnly = false }) {
      if (!AGENT.test(String(agent || '')) || (reviewOnly && !REVIEW_ACTOR.test(agent))) throw refuse('AGENT_INVALID');
      const assignments = current().filter(a => (a.reviewOnly === true) === (reviewOnly === true));
      const mine = assignments.find(a => a.lease?.agent === agent);
      if (mine) return claimView(mine);
      const open = assignments.find(a => mayTake(a, agent));
      return open ? claimView(lease(open, agent, agent.startsWith('computer:') ? COMPUTER_LEASE_MS : LEASE_MS)) : null;
    },
    /** Give a held role back without doing it. */
    release({ claimId, agent, reason, reviewOnly = false }) {
      const a = held(claimId, agent, reviewOnly);
      a.lease = null; record(a, 'role.released', { agent, ...(reason ? { reason: String(reason).slice(0, 300) } : {}) });
      return project(a);
    },
    /**
     * The work for a held role: review (TESTS), code (CODE) or verdict + reason (DEBUG).
     * @param {{ claimId?: any, agent?: any, review?: any, code?: any, verdict?: any, reason?: any, reviewOnly?: boolean }} [input]
     */
    async submit({ claimId, agent, review, code, verdict, reason, reviewOnly = false } = {}) {
      const a = held(claimId, agent, reviewOnly);
      if (a.stage === 'TESTS' || a.stage === 'CODE') {
        if (inFlight.has(claimId)) throw refuse('ASSIGNMENT_SUBMIT_IN_PROGRESS', 409);
        inFlight.add(claimId);
        try {
          return await (a.stage === 'TESTS' ? submitTests(a, agent, review) : submitCode(a, agent, code));
        } finally { inFlight.delete(claimId); }
      }
      if (!['code', 'tests'].includes(verdict)) throw refuse('VERDICT_INVALID');
      const why = String(reason || '').trim().slice(0, MAX_REASON);
      if (why.length < 5) throw refuse('REASON_REQUIRED');
      return reopen(a, verdict, why, agent);
    },
    /** The computer's role could not be done (its model failed or is unavailable): hand the role to chats. */
    computerGaveUp({ claimId, agent, reason }) {
      const a = held(claimId, agent);
      const role = a.stage === 'TESTS' ? 'tests' : 'code';
      a.auto = { ...a.auto, [role]: null }; a.lease = null;
      record(a, 'computer.gave_up', { agent, reason: String(reason || '').slice(0, 300) });
      return project(a);
    },
    /** The computer's developer loop ended without a passing module: the assignment goes to a debugger. */
    computerCodeFailed({ claimId, agent, failure }) {
      const a = held(claimId, agent);
      if (a.stage !== 'CODE') throw refuse('ROLE_NOT_OPEN', 409);
      a.codeBy = agent; a.lastFailure = failure ?? null;
      move(a, 'DEBUG', 'code.exhausted', { agent, ...(failure ? { passed: failure.passed ?? null, total: failure.total ?? null } : {}) });
      return project(a);
    },
    /** At startup: a computer role that was running when JACO stopped has an unknown outcome. Never redo it on its own. */
    recoverComputer() {
      for (const a of all()) if (a.lease?.agent?.startsWith('computer:')) {
        const role = a.stage === 'TESTS' ? 'tests' : 'code', agent = a.lease.agent;
        a.auto = { ...a.auto, [role]: null }; a.lease = null;
        record(a, 'computer.interrupted', { agent, reason: 'JACO stopped while the computer worked on this role. It was handed to chats and is not restarted automatically.' });
      }
    },
    /** Internal: what a computer model's role cost, recorded on the assignment (null when the CLI did not report it). */
    recordCost(id, agent, spentUsd, costComplete) {
      const a = load(id);
      record(a, 'computer.cost', { agent, spentUsd: Number.isFinite(spentUsd) ? spentUsd : null, costComplete: costComplete === true });
    },
    /** Internal: where the computer roles read and write the assignment's files. */
    files(id) { const a = load(id); return { review: reviewFile(a.id), reviewHash: a.reviewHash ?? null, tool: toolFile(a.id) }; },
    /** Internal: the next role the computer could take, without taking it. */
    computerWork() {
      return current().filter(a => !a.lease && ((a.stage === 'TESTS' && a.auto.tests) || (a.stage === 'CODE' && a.auto.code)))
        .map(a => ({ id: a.id, stage: a.stage, provider: a.stage === 'TESTS' ? a.auto.tests : a.auto.code }))[0] ?? null;
    },
  };
}
