// Development assignments of the tool workshop: one task on a Gameboard goal, worked through separate roles so that
// several agents (chats, the computer's CLI models) can each take the next open piece of work.
//
//   TESTS  -> someone writes the hidden review; it must pass checkTests (negative controls)
//   CODE   -> someone else makes a module pass it (a chat submitting code, or the computer's model in the loop)
//   DEBUG  -> after the code did not pass: a third look decides whether the code or a test is wrong
//   DONE   -> a module passed every case; BLOCKED -> too many rounds, for the operator
//
// The developer and the debugger never change the tests: a "tests" verdict sends the assignment back to TESTS.
// next() hands out the oldest open role with a lease; an agent holds at most one role, and an expired lease reopens.
// Identities are what agents call themselves ("chat:<name>") or the computer's provider ("computer:<provider>"):
// role separation between chats is advisory, not authentication.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

export const STAGES = Object.freeze(['TESTS', 'CODE', 'DEBUG', 'DONE', 'BLOCKED']);
export const LEASE_MS = 15 * 60_000;
export const MAX_ROUNDS = 3;
export const MAX_CODE_SUBMITS = 6;
const ASSIGNMENT = /^asg-[a-f0-9-]{36}$/;
const CLAIM = /^clm-[a-f0-9-]{36}$/;
const AGENT = /^(?:chat|computer):[\p{L}\p{N} ._:#-]{1,60}$/u;
const TASK_ID = /^[a-z][a-z0-9-]{0,47}$/;
const GOAL = /^[A-Za-z0-9_.:-]{1,160}$/;
const REQUEST = /^[A-Za-z0-9_-]{8,100}$/;
const MAX_SPEC = 12_000, MAX_REVIEW = 30_000, MAX_REASON = 2_000, MAX_HISTORY = 40;

const refuse = (code, status = 400) => Object.assign(new Error(code), { status });
const sha = text => createHash('sha256').update(text).digest('hex');

/** Normalize what an agent calls itself; chats are prefixed "chat:" so they can never pose as the computer. */
export function agentName(raw, { computer = false } = {}) {
  const name = String(raw || '').trim().replace(/^(?:chat|computer):/i, '').replace(/[^\p{L}\p{N} ._:#-]/gu, '').slice(0, 60);
  const id = (computer ? 'computer:' : 'chat:') + (name || 'unnamed');
  if (!AGENT.test(id)) throw refuse('AGENT_INVALID');
  return id;
}

/**
 * @param {{ dir: string, now?: () => Date, checkTests: (review: string) => Promise<any>, testCode: (assignment: any, code: string) => Promise<any>, onChange?: (assignment: any, event: any) => void }} options
 */
export function createAssignments({ dir, now = () => new Date(), checkTests, testCode, onChange = () => {} }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = id => path.join(dir, `${id}.json`);
  const reviewFile = id => path.join(dir, `${id}.review.mjs`);
  const toolFile = id => path.join(dir, `${id}.tool.mjs`);
  const read = id => { try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; } };
  const write = a => { const tmp = `${file(a.id)}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(a, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, file(a.id)); };
  const all = () => fs.readdirSync(dir).filter(f => /^asg-[a-f0-9-]{36}\.json$/.test(f)).map(f => read(f.slice(0, -5))).filter(Boolean)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const at = () => now().toISOString();

  function record(a, type, detail = {}) {
    const event = { at: at(), type, stage: a.stage, round: a.round, ...detail };
    a.history = [...(a.history || []), event].slice(-MAX_HISTORY);
    a.updatedAt = event.at;
    write(a);
    try { onChange(project(a), event); } catch { /* reporting never changes the assignment */ }
    return a;
  }
  const move = (a, stage, type, detail) => { a.stage = stage; a.lease = null; return record(a, type, detail); };

  function project(a) {
    return { id: a.id, goalId: a.goalId, task: { id: a.task.id, spec: a.task.spec }, stage: a.stage, round: a.round,
      testsBy: a.testsBy ?? null, codeBy: a.codeBy ?? null, auto: a.auto, lease: a.lease ? { agent: a.lease.agent, until: a.lease.until, stage: a.lease.stage } : null,
      reviewHash: a.reviewHash ?? null, lastFailure: a.lastFailure ?? null, note: a.note ?? null, origin: a.origin,
      createdAt: a.createdAt, updatedAt: a.updatedAt, history: (a.history || []).slice(-10) };
  }

  /** A lease that ran out reopens its role; the work done under it so far is not kept. */
  function expire(a) {
    if (a.lease && Date.parse(a.lease.until) <= now().getTime()) { const agent = a.lease.agent; a.lease = null; record(a, 'lease.expired', { agent }); }
    return a;
  }

  const roleOpenFor = (a, agent) => {
    if (a.lease || !['TESTS', 'CODE', 'DEBUG'].includes(a.stage)) return false;
    if (a.stage === 'TESTS' && a.auto?.tests && !agent.startsWith('computer:')) return false;
    if (a.stage === 'CODE' && a.auto?.code && !agent.startsWith('computer:')) return false;
    if (a.stage === 'CODE' && a.testsBy === agent) return false;
    if (a.stage === 'DEBUG' && (a.testsBy === agent || a.codeBy === agent)) return false;
    return true;
  };

  function claimView(a) {
    const base = { claimId: a.lease.claimId, assignmentId: a.id, stage: a.stage, round: a.round, goalId: a.goalId, taskId: a.task.id,
      spec: a.task.spec, leaseUntil: a.lease.until, note: a.note ?? null };
    if (a.stage === 'TESTS') return { ...base, instructions: 'Write the hidden tests: an ES module exporting entry (the name of the function the tool exports, as a string literal) and cases: [{ name, run: m => true | "what was wrong" }]. At least 3 cases; a missing or do-nothing tool must fail at least three quarters of them. No imports, files, process or eval. Submit it as review.' };
    if (a.stage === 'CODE') return { ...base, instructions: 'Write the tool: one ES module that does what the spec says, without imports, files, environment or eval. Submit it as code; you get the failing case names and errors back and can submit again while your lease lasts.', lastFailure: a.lastFailure ?? null };
    return { ...base, review: fs.readFileSync(reviewFile(a.id), 'utf8'), lastCode: a.lastCode ?? null, lastFailure: a.lastFailure ?? null,
      instructions: 'Decide whether the code or the tests are wrong. Submit verdict "code" (with what the developer must fix) or "tests" (with which case is wrong and why). You cannot change either yourself.' };
  }

  return {
    /** @param {{ requestId?: any, goalId?: any, taskId?: any, spec?: any, auto?: any, origin?: string }} [input] */
    create({ requestId, goalId, taskId, spec, auto = {}, origin = 'local' } = {}) {
      if (!REQUEST.test(String(requestId || ''))) throw refuse('REQUEST_ID_INVALID');
      const existing = all().find(a => a.requestId === requestId);
      if (existing) return { ...project(existing), duplicate: true };
      if (goalId !== undefined && goalId !== null && goalId !== '' && !GOAL.test(String(goalId))) throw refuse('GOAL_ID_INVALID');
      if (!TASK_ID.test(String(taskId || ''))) throw refuse('TASK_ID_INVALID');
      if (typeof spec !== 'string' || spec.trim().length < 10 || spec.length > MAX_SPEC) throw refuse('TASK_SPEC_INVALID');
      const a = { schema: 'jaco.tool-workshop-assignment/v1', id: `asg-${randomUUID()}`, requestId, goalId: goalId || null,
        task: { id: String(taskId), spec }, stage: 'TESTS', round: 1, codeSubmits: 0, lease: null, origin: String(origin).slice(0, 120),
        auto: { tests: auto?.tests ? String(auto.tests) : null, code: auto?.code ? String(auto.code) : null }, createdAt: at(), history: [] };
      return project(record(a, 'created', { origin: a.origin }));
    },
    list({ goalId } = {}) { return all().map(expire).filter(a => !goalId || a.goalId === goalId).map(project); },
    get(id) {
      if (!ASSIGNMENT.test(String(id || ''))) throw refuse('ASSIGNMENT_ID_INVALID');
      const a = read(id); if (!a) throw refuse('ASSIGNMENT_NOT_FOUND', 404);
      const out = project(expire(a));
      if (a.stage === 'DONE' && fs.existsSync(toolFile(a.id))) out.tool = fs.readFileSync(toolFile(a.id), 'utf8');
      return out;
    },
    /** Internal: the paths the workshop needs to run the computer's roles. */
    files(id) { return { review: reviewFile(id), tool: toolFile(id) }; },
    /** Hand the agent its current role, or the oldest open one it may take; null when there is nothing to do. */
    next({ agent }) {
      if (!AGENT.test(String(agent || ''))) throw refuse('AGENT_INVALID');
      const assignments = all().map(expire);
      const held = assignments.find(a => a.lease?.agent === agent);
      if (held) return claimView(held);
      const open = assignments.find(a => roleOpenFor(a, agent));
      if (!open) return null;
      open.lease = { claimId: `clm-${randomUUID()}`, agent, stage: open.stage, until: new Date(now().getTime() + LEASE_MS).toISOString() };
      record(open, 'role.taken', { agent });
      return claimView(open);
    },
    /** Give a role back without doing it. */
    release({ claimId, agent }) {
      const a = all().find(x => x.lease?.claimId === claimId);
      if (!a || a.lease.agent !== agent) throw refuse('CLAIM_NOT_HELD', 409);
      a.lease = null; record(a, 'role.released', { agent }); return project(a);
    },
    /**
     * The work for a held role: review (TESTS), code (CODE) or verdict + reason (DEBUG).
     * @param {{ claimId?: any, agent?: any, review?: any, code?: any, verdict?: any, reason?: any }} [input]
     */
    async submit({ claimId, agent, review, code, verdict, reason } = {}) {
      if (!CLAIM.test(String(claimId || ''))) throw refuse('CLAIM_ID_INVALID');
      const a = all().map(expire).find(x => x.lease?.claimId === claimId);
      if (!a || a.lease.agent !== agent) throw refuse('CLAIM_NOT_HELD', 409);
      if (a.stage === 'TESTS') {
        if (typeof review !== 'string' || !review.trim() || review.length > MAX_REVIEW) throw refuse('REVIEW_INVALID');
        const check = await checkTests(review);
        if (!check.accepted) { record(a, 'tests.refused', { agent, reason: check.reason }); return { accepted: false, stage: a.stage, reason: check.reason }; }
        fs.writeFileSync(reviewFile(a.id), review, { mode: 0o600 });
        Object.assign(a, { reviewHash: sha(review), testsBy: agent, codeSubmits: 0, lastFailure: null, lastCode: null, note: null });
        move(a, 'CODE', 'tests.accepted', { agent, cases: check.total });
        return { accepted: true, stage: 'CODE', cases: check.total };
      }
      if (a.stage === 'CODE') {
        if (typeof code !== 'string' || !code.trim()) throw refuse('CODE_INVALID');
        const report = await testCode(a, code);
        a.codeSubmits = (a.codeSubmits || 0) + 1;
        a.lastCode = code.slice(0, 30_000); a.codeBy = agent;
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
      if (a.stage === 'DEBUG') {
        if (!['code', 'tests'].includes(verdict)) throw refuse('VERDICT_INVALID');
        const why = String(reason || '').trim().slice(0, MAX_REASON);
        if (why.length < 5) throw refuse('REASON_REQUIRED');
        return this.reopen(a, verdict, why, agent);
      }
      throw refuse('ROLE_NOT_OPEN', 409);
    },
    /** Internal: a computer CODE job ended without passing, or a debugger gave a verdict. */
    reopen(a, verdict, why, agent) {
      if (a.round >= MAX_ROUNDS) { a.note = why; move(a, 'BLOCKED', 'blocked', { agent, verdict, reason: why }); return { stage: 'BLOCKED' }; }
      a.round += 1; a.note = why; a.codeSubmits = 0;
      if (verdict === 'tests') { a.testsBy = null; move(a, 'TESTS', 'debug.tests', { agent, reason: why }); return { stage: 'TESTS' }; }
      move(a, 'CODE', 'debug.code', { agent, reason: why }); return { stage: 'CODE' };
    },
    /** Internal: the computer took or finished a role (its work bypasses next()/submit() but follows the same rules). */
    computer: {
      take(id, provider) { const a = expire(read(id)); const agent = agentName(provider, { computer: true });
        if (!roleOpenFor(a, agent)) return null; a.lease = { claimId: `clm-${randomUUID()}`, agent, stage: a.stage, until: new Date(now().getTime() + LEASE_MS * 4).toISOString() };
        record(a, 'role.taken', { agent }); return { assignment: a, claimId: a.lease.claimId, agent }; },
      read,
      record,
      move,
      write,
    },
    open() { return all().map(expire).filter(a => ['TESTS', 'CODE'].includes(a.stage) && !a.lease); },
  };
}
