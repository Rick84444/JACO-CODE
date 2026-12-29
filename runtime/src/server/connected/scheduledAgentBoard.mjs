// Scheduled agent orchestration on the Gameboard, owned by the runtime.
//
// A schedule decides WHEN an agent may make a move; the Gameboard decides WHICH move. On every
// activation an agent gets one compact assignment contract: resume its own lease, take over an
// interrupted lease with the previous agent's handoff, or reserve the highest-ranked executable
// move. Leases expire on their own, so a vanished agent never locks work. Work that nobody takes
// over returns to the board with its handoff, so the board can never stall behind one agent.
//
// Planning tools (an operator, Aura, or a planner such as SEER) only submit missions here. There is
// no scoring gate that can choose "do nothing": every executable move is offered. The one hold is
// the operator's: a move that spends money, makes an external commitment or cannot be undone is
// offered only after the operator approves that move.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createStrategicBoard, rankStrategicMoves } from '../../../../agents/lib/aura-strategic-board.mjs';
import { PLANNING_DEFERRAL_CODES } from '../../../../agents/lib/planning-deferral.mjs';

const TRIGGERS = new Set(['scheduled', 'connected', 'event', 'manual']);
const HELD_CONSEQUENCES = new Set(['FINANCIAL', 'EXTERNAL_COMMITMENT', 'IRREVERSIBLE']);
const MAX_HANDOFF_BYTES = 16_000;
const DURABLE_NOVA_AGENT = 'computer:nova';
export const DEFAULT_LEASE_SECONDS = 1800;
/** How many times one mission may be replanned before the operator has to look at it. */
export const MAX_REPLANS = 8;
// Why a Nova assignment is parked without its provider being at fault. These never count towards the
// provider-outage limit: other work must keep running while one step waits.
const PARKED_BY_CHOICE = ['OPERATOR_PAUSED', 'AURA_MISSION_MODEL_CHANGED', 'WAITING_OPERATOR', 'OPERATOR_GOAL_FIRST'];

const refuse = (code, status = 400) => Object.assign(new Error(code), { status });
const hashToken = value => createHash('sha256').update(String(value)).digest('hex');
const parse = (value, fallback) => { try { return value == null ? fallback : JSON.parse(value); } catch { return fallback; } };
const strings = value => [...new Set((Array.isArray(value) ? value : []).map(String).map(x => x.trim()).filter(Boolean))];

function name(value, code) {
  const text = String(value ?? '').trim();
  if (!/^[\p{L}\p{N} ._:#@-]{1,80}$/u.test(text)) throw refuse(code);
  return text;
}

function handoffOf(input, previous = {}) {
  if (input == null) return previous;
  if (typeof input !== 'object' || Array.isArray(input)) throw refuse('HANDOFF_MUST_BE_OBJECT');
  const next = { ...previous };
  for (const key of ['summary', 'next_step', 'executor_ref']) if (input[key] != null) next[key] = String(input[key]);
  for (const key of ['done', 'remaining', 'rejected_hypotheses', 'memory_refs']) if (input[key] != null) next[key] = strings(input[key]);
  if (Buffer.byteLength(JSON.stringify(next)) > MAX_HANDOFF_BYTES) throw refuse('HANDOFF_TOO_LARGE');
  return next;
}

/** The contract of a replacement step: the replaced step's own, with a new objective and only added restrictions. */
function inheritContract(base, objective, item) {
  const contract = structuredClone(base.contract || {});
  if (typeof contract.objective === 'string') {
    contract.objective = (contract.objective.startsWith(base.objective) ? objective + contract.objective.slice(base.objective.length) : objective).slice(0, 12000);
  }
  if (item.observeOnly === true) {
    // Reading what happened needs neither an approval nor a change, and may do nothing but read.
    const code = Boolean(contract.schema);
    const tasks = strings(item.observationTasks).filter(task => code || !/^(repo|git)-/.test(task))
      .filter(task => !Array.isArray(contract.allowed_tasks) || contract.allowed_tasks.includes(task));
    if (!tasks.length) throw refuse('OBSERVATION_TASKS_REQUIRED');
    delete contract.consequence; delete contract.external_spend;
    contract.allowed_tasks = tasks;
    if (contract.verification) contract.verification = { ...contract.verification, change_required: false, tests_required: false, falsifier_required: false, required_stages: [] };
    return contract;
  }
  if (Number(item.external_spend || 0) > 0) { contract.external_spend = Math.max(Number(item.external_spend), Number(contract.external_spend || 0)); contract.consequence ||= 'FINANCIAL'; }
  if (item.irreversible === true && !HELD_CONSEQUENCES.has(String(contract.consequence || '').toUpperCase())) contract.consequence = 'IRREVERSIBLE';
  return contract;
}

/** Whether a move must wait for the operator before any agent is offered it. */
export function moveNeedsOperator(contract = {}) {
  return HELD_CONSEQUENCES.has(String(contract.consequence || '').toUpperCase()) || Number(contract.external_spend || 0) > 0;
}

/**
 * @param {{ file?: string, db?: any, now?: () => number, uid?: () => string, token?: () => string,
 *   leaseSeconds?: number, abandonSeconds?: number, onChange?: (event: any) => void }} options
 */
export function createScheduledAgentBoard({
  file, db = null, now = () => Math.floor(Date.now() / 1000), uid = randomUUID, token = randomUUID,
  leaseSeconds = DEFAULT_LEASE_SECONDS, abandonSeconds = null, onChange = () => {},
} = {}) {
  if (!db) {
    if (!file) throw new Error('createScheduledAgentBoard requires file or db');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    db = new DatabaseSync(file);
  }
  const abandonAfter = Number(abandonSeconds) > 0 ? Number(abandonSeconds) : leaseSeconds * 2;
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS board_missions (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, objective TEXT NOT NULL, intuition TEXT,
      source TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS board_moves (
      mission_id TEXT NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL, objective TEXT NOT NULL,
      dependencies TEXT NOT NULL, contract TEXT NOT NULL, strategy TEXT NOT NULL, status TEXT NOT NULL,
      assignment_id TEXT, attempt INTEGER NOT NULL DEFAULT 0, evidence_refs TEXT NOT NULL DEFAULT '[]',
      failure_reason TEXT, approved_by TEXT, approved_at INTEGER, ord INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (mission_id, key));
    CREATE TABLE IF NOT EXISTS board_assignments (
      id TEXT PRIMARY KEY, mission_id TEXT NOT NULL, move_key TEXT NOT NULL, agent TEXT NOT NULL, run_id TEXT,
      trigger TEXT NOT NULL, state TEXT NOT NULL, token_hash TEXT NOT NULL, lease_expires_at INTEGER NOT NULL,
      heartbeat_at INTEGER NOT NULL, handoff TEXT NOT NULL DEFAULT '{}', resumed_from TEXT, outcome TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS board_assignment_open_move
      ON board_assignments(mission_id, move_key) WHERE state IN ('ACTIVE','INTERRUPTED');
    CREATE TABLE IF NOT EXISTS board_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL);
    INSERT OR IGNORE INTO board_meta(id, version) VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS board_replans (
      id INTEGER PRIMARY KEY AUTOINCREMENT, mission_id TEXT NOT NULL, failed_key TEXT, reason TEXT NOT NULL,
      new_keys TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS board_pursuit (
      mission_id TEXT PRIMARY KEY, state TEXT NOT NULL, attempts INTEGER NOT NULL, next_at INTEGER NOT NULL,
      error TEXT, updated_at INTEGER NOT NULL);
  `);
  const addColumn = (table, column, type) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  // When the operator asked for a goal that has no plan yet. Rows saved before this keep their last known time.
  addColumn('board_pursuit', 'requested_at', 'INTEGER');
  db.exec("UPDATE board_pursuit SET requested_at=updated_at WHERE state='PLAN' AND requested_at IS NULL AND mission_id NOT IN (SELECT id FROM board_missions)");
  addColumn('board_missions', 'requested_at', 'INTEGER');      // when the operator last asked for this goal
  addColumn('board_missions', 'goal_check', 'TEXT');           // PENDING until the finished goal is checked, then MET
  addColumn('board_missions', 'goal_check_reason', 'TEXT');
  addColumn('board_missions', 'paused_at', 'INTEGER');         // set while the operator holds this goal back
  addColumn('board_moves', 'result', 'TEXT');                  // the verified answer of the step
  addColumn('board_moves', 'proposed_steps', 'TEXT');          // the executor's own split of a step it could not finish

  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const version = () => db.prepare('SELECT version FROM board_meta WHERE id=1').get().version;
  const bump = () => db.prepare('UPDATE board_meta SET version=version+1 WHERE id=1').run();
  const report = (type, detail) => { try { onChange({ type, at: now(), ...detail }); } catch { /* reporting never changes the board */ } };

  const moveRow = row => row && ({ ...row, dependencies: parse(row.dependencies, []), contract: parse(row.contract, {}),
    strategy: parse(row.strategy, {}), evidence_refs: parse(row.evidence_refs, []), proposed_steps: parse(row.proposed_steps, []) });
  const moves = missionId => db.prepare('SELECT * FROM board_moves WHERE mission_id=? ORDER BY ord').all(missionId).map(moveRow);
  const move = (missionId, key) => moveRow(db.prepare('SELECT * FROM board_moves WHERE mission_id=? AND key=?').get(missionId, key));
  const mission = id => db.prepare('SELECT * FROM board_missions WHERE id=?').get(String(id));
  const assignmentRow = row => row && ({ ...row, handoff: parse(row.handoff, {}) });
  const assignment = id => assignmentRow(db.prepare('SELECT * FROM board_assignments WHERE id=?').get(String(id)));
  const publicAssignment = row => { if (!row) return null; const { token_hash, ...rest } = row; return rest; };

  function strategicBoard(missionId, rows = moves(missionId)) {
    const prerequisites = new Set(rows.flatMap(row => row.dependencies));
    return createStrategicBoard({ goalId: missionId, missionId, steps: rows.map(row => ({
      goalImpact: prerequisites.has(row.key) ? 0.25 : 1, verificationGain: 1, ...row.strategy,
      id: row.key, title: row.title, dependencies: row.dependencies, evidenceRefs: row.evidence_refs,
      status: row.status === 'RESERVED' ? 'RUNNING' : ['READY', 'BLOCKED', 'HELD'].includes(row.status) ? 'PENDING' : row.status,
    })) });
  }

  // Recompute READY/BLOCKED/HELD and the mission status from the moves.
  function refresh(missionId) {
    const rows = moves(missionId);
    const verified = new Set(rows.filter(row => row.status === 'VERIFIED').map(row => row.key));
    for (const row of rows) {
      if (!['READY', 'BLOCKED', 'HELD'].includes(row.status)) continue;
      const status = !row.dependencies.every(dep => verified.has(dep)) ? 'BLOCKED'
        : moveNeedsOperator(row.contract) && !row.approved_at ? 'HELD' : 'READY';
      if (status !== row.status) db.prepare('UPDATE board_moves SET status=?,updated_at=? WHERE mission_id=? AND key=?').run(status, now(), missionId, row.key);
    }
    const current = moves(missionId);
    const m = mission(missionId);
    if (m && m.status !== 'CANCELLED') {
      const live = current.filter(row => row.status !== 'SUPERSEDED');
      const status = live.every(row => row.status === 'VERIFIED') ? (m.goal_check === 'PENDING' ? 'ACTIVE' : 'VERIFIED')
        : live.some(row => row.status === 'FAILED') ? 'NEEDS_REPLAN' : 'ACTIVE';
      if (status !== m.status) db.prepare('UPDATE board_missions SET status=?,updated_at=? WHERE id=?').run(status, now(), missionId);
    }
    return current;
  }

  function missionView(id) {
    const m = mission(id);
    if (!m) return null;
    const rows = refresh(id);
    const ranked = rankStrategicMoves(strategicBoard(id, rows));
    return { ...mission(id), moves: rows.map(({ assignment_id, ...row }) => ({ ...row, reserved: Boolean(assignment_id) })),
      ranking: ranked.map(r => ({ key: r.stepId, executable: r.executable, score: r.score })),
      replans: replans(id), pursuit: pursuit(id) };
  }

  const replans = id => db.prepare('SELECT failed_key,reason,new_keys,created_at FROM board_replans WHERE mission_id=? ORDER BY id').all(String(id))
    .map(row => ({ ...row, new_keys: parse(row.new_keys, []) }));
  const pursuit = id => db.prepare('SELECT mission_id,state,attempts,next_at,error,requested_at FROM board_pursuit WHERE mission_id=?').get(String(id)) || null;
  // One order for everything the operator asked for, planned or not: a later request always ranks higher.
  const nextRequestRank = () => db.prepare('SELECT MAX(?,COALESCE(MAX(requested_at),0)+1) AS rank FROM (SELECT requested_at FROM board_missions UNION ALL SELECT requested_at FROM board_pursuit)').get(now()).rank;

  /** Durable state of the planner calls for one goal: when the next one is due and why the last one failed. */
  function setPursuit(id, next) {
    if (!next) db.prepare('DELETE FROM board_pursuit WHERE mission_id=?').run(String(id));
    else {
      // The place in the order is taken when the goal is asked for, not when a slow planner answers.
      const before = pursuit(id), unplanned = next.state === 'PLAN' && !mission(id);
      const requested = !unplanned ? null : before?.state === 'PLAN' && before.requested_at ? before.requested_at : nextRequestRank();
      db.prepare(`INSERT INTO board_pursuit(mission_id,state,attempts,next_at,error,updated_at,requested_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(mission_id) DO UPDATE SET state=excluded.state,attempts=excluded.attempts,next_at=excluded.next_at,error=excluded.error,updated_at=excluded.updated_at,requested_at=excluded.requested_at`)
        .run(String(id), String(next.state), Number(next.attempts) || 0, Math.ceil(Number(next.next_at) || 0), next.error ? String(next.error).slice(0, 500) : null, now(), requested);
    }
    bump();
  }

  /** What still needs the planner, newest operator request first: goals without a plan, failed steps, finished goals. */
  function pursuitQueue() {
    const unplanned = db.prepare("SELECT mission_id FROM board_pursuit WHERE state='PLAN' AND mission_id NOT IN (SELECT id FROM board_missions) ORDER BY COALESCE(requested_at,updated_at) DESC, mission_id").all()
      .map(row => ({ kind: 'plan', missionId: row.mission_id, pursuit: pursuit(row.mission_id) }));
    const open = db.prepare("SELECT id FROM board_missions WHERE status IN ('ACTIVE','NEEDS_REPLAN') AND paused_at IS NULL ORDER BY COALESCE(requested_at,0) DESC, created_at DESC").all();
    return [...unplanned, ...open.flatMap(({ id }) => {
      const view = missionView(id), live = view.moves.filter(row => row.status !== 'SUPERSEDED');
      const failed = live.find(row => row.status === 'FAILED');
      if (failed) return [{ kind: 'replan', missionId: id, mission: view, failed, pursuit: view.pursuit }];
      return view.goal_check === 'PENDING' && live.every(row => row.status === 'VERIFIED') ? [{ kind: 'check', missionId: id, mission: view, failed: null, pursuit: view.pursuit }] : [];
    })];
  }

  /**
   * Replace a failed move by new subgoals, or (failedKey null) add the steps a finished plan still lacks.
   * The operator's intuition and every verified move stay. New steps inherit the replaced move's contract,
   * so a planner can add an operator hold but never widen scope or drop a hold; an old approval is not carried over.
   */
  function replanMove(missionId, { failedKey = null, steps, reason } = {}) {
    if (!mission(missionId)) throw refuse('MISSION_NOT_FOUND', 404);
    const list = Array.isArray(steps) ? steps : [];
    if (!list.length || list.length > 8) throw refuse('REPLAN_STEPS_INVALID');
    tx(() => {
      const m = mission(missionId), rows = moves(missionId);
      if (!['ACTIVE', 'NEEDS_REPLAN'].includes(m.status)) throw refuse(`MISSION_${m.status}`, 409);
      const failed = failedKey == null ? null : rows.find(row => row.key === failedKey);
      if (failedKey != null && failed?.status !== 'FAILED') throw refuse('MOVE_NOT_FAILED', 409);
      const round = replans(missionId).length + 1;
      if (round > MAX_REPLANS) throw refuse('REPLAN_LIMIT_REACHED', 409);
      const verified = rows.filter(row => row.status === 'VERIFIED');
      const base = failed || verified.at(-1);
      if (!base) throw refuse('REPLAN_NOTHING_TO_EXTEND', 409);
      const keyOf = new Map(list.map((item, i) => [String(item.key || `s${i + 1}`), `r${round}.${i + 1}`]));
      if (keyOf.size !== list.length) throw refuse('DUPLICATE_MOVE_KEY');
      const inserts = list.map((item, i) => {
        const title = String(item.title || '').trim().slice(0, 300), objective = String(item.objective || '').trim().slice(0, 8000);
        if (!title || !objective) throw refuse('MOVE_TITLE_AND_OBJECTIVE_REQUIRED');
        const inside = strings(item.dependencies).filter(dep => keyOf.has(dep)).map(dep => keyOf.get(dep));
        const outside = strings(item.dependencies).filter(dep => !keyOf.has(dep) && verified.some(row => row.key === dep));
        return { key: keyOf.get(String(item.key || `s${i + 1}`)), title, objective, contract: inheritContract(base, objective, item),
          dependencies: strings([...(inside.length ? [] : base === failed ? failed.dependencies : []), ...inside, ...outside]),
          strategy: item.strategy && typeof item.strategy === 'object' ? item.strategy : {} };
      });
      const used = new Set(inserts.flatMap(item => item.dependencies));
      const ends = inserts.filter(item => !used.has(item.key)).map(item => item.key);
      const rewired = failed ? rows.map(row => ({ ...row, dependencies: strings(row.dependencies.flatMap(dep => dep === failed.key ? ends : [dep])) })) : rows;
      try { createStrategicBoard({ goalId: 'check', missionId: 'check', steps: [...rewired, ...inserts].map(row => ({ id: row.key, title: row.title, dependencies: row.dependencies })) }); }
      catch (error) { throw refuse(String(error.message).replace(/^AURA_BOARD_/, 'REPLAN_')); }
      if (failed) {
        db.prepare("UPDATE board_moves SET status='SUPERSEDED',updated_at=? WHERE mission_id=? AND key=?").run(now(), missionId, failed.key);
        for (const row of rewired) db.prepare('UPDATE board_moves SET dependencies=? WHERE mission_id=? AND key=?').run(JSON.stringify(row.dependencies), missionId, row.key);
      }
      let ord = Math.max(...rows.map(row => row.ord));
      for (const item of inserts) db.prepare(`INSERT INTO board_moves(mission_id,key,title,objective,dependencies,contract,strategy,status,ord,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(missionId, item.key, item.title, item.objective, JSON.stringify(item.dependencies), JSON.stringify(item.contract), JSON.stringify(item.strategy), 'BLOCKED', ++ord, now());
      db.prepare('INSERT INTO board_replans(mission_id,failed_key,reason,new_keys,created_at) VALUES(?,?,?,?,?)')
        .run(missionId, failed?.key ?? null, String(reason || failed?.failure_reason || 'The goal was not met yet').slice(0, 1000), JSON.stringify(inserts.map(item => item.key)), now());
      setPursuit(missionId, null);
      refresh(missionId);
    });
    report('mission.replanned', { missionId, key: failedKey });
    return missionView(missionId);
  }

  const openMissions = () => db.prepare("SELECT id FROM board_missions WHERE status IN ('ACTIVE','NEEDS_REPLAN')").all().map(row => row.id);

  /** The goal check (or the operator) found the finished goal met. */
  function confirmGoal(missionId, { reason = '' } = {}) {
    tx(() => {
      const m = mission(missionId);
      if (!m) throw refuse('MISSION_NOT_FOUND', 404);
      if (m.goal_check !== 'PENDING') throw refuse('GOAL_CHECK_NOT_PENDING', 409);
      if (!moves(missionId).every(row => ['VERIFIED', 'SUPERSEDED'].includes(row.status))) throw refuse('GOAL_HAS_OPEN_MOVES', 409);
      db.prepare("UPDATE board_missions SET goal_check='MET',goal_check_reason=?,updated_at=? WHERE id=?").run(String(reason).slice(0, 1000), now(), missionId);
      setPursuit(missionId, null);
      refresh(missionId);
    });
    report('mission.goal_met', { missionId });
    return missionView(missionId);
  }

  /** Hold one goal back, or let it go on. Its plan, order and receipts stay; no agent takes or resumes its moves. */
  function setMissionPaused(missionId, paused) {
    const m = mission(missionId);
    if (!m) throw refuse('MISSION_NOT_FOUND', 404);
    if (!['ACTIVE', 'NEEDS_REPLAN'].includes(m.status)) throw refuse(`MISSION_${m.status}`, 409);
    if (Boolean(m.paused_at) !== paused) {
      tx(() => { db.prepare('UPDATE board_missions SET paused_at=? WHERE id=?').run(paused ? now() : null, missionId); bump(); });
      report(paused ? 'mission.paused' : 'mission.resumed', { missionId });
    }
    return missionView(missionId);
  }

  /** The operator asks for this goal now: its ready moves go before older work. */
  function prioritizeMission(missionId) {
    if (!mission(missionId)) throw refuse('MISSION_NOT_FOUND', 404);
    tx(() => { db.prepare('UPDATE board_missions SET requested_at=? WHERE id=?').run(nextRequestRank(), missionId); bump(); });
    report('mission.prioritized', { missionId });
    return missionView(missionId);
  }

  function createMission(input = {}) {
    const title = String(input.title || '').trim(), objective = String(input.objective || '').trim();
    if (!title || !objective) throw refuse('MISSION_TITLE_AND_OBJECTIVE_REQUIRED');
    const list = Array.isArray(input.moves) ? input.moves : Array.isArray(input.nodes) ? input.nodes : [];
    if (!list.length) throw refuse('MISSION_MOVES_REQUIRED');
    const prepared = list.map((item, index) => ({
      key: String(item.key || `m${index + 1}`), title: String(item.title || item.key || `Move ${index + 1}`).trim(),
      objective: String(item.objective || '').trim(), dependencies: strings(item.dependencies),
      contract: item.contract && typeof item.contract === 'object' ? item.contract : {}, strategy: item.strategy && typeof item.strategy === 'object' ? item.strategy : {},
    }));
    for (const item of prepared) {
      if (!/^[A-Za-z0-9._:-]{1,120}$/.test(item.key)) throw refuse('INVALID_MOVE_KEY');
      if (!item.title || !item.objective) throw refuse('MOVE_TITLE_AND_OBJECTIVE_REQUIRED');
    }
    if (new Set(prepared.map(x => x.key)).size !== prepared.length) throw refuse('DUPLICATE_MOVE_KEY');
    try { createStrategicBoard({ goalId: 'check', missionId: 'check', steps: prepared.map(x => ({ id: x.key, title: x.title, dependencies: x.dependencies })) }); }
    catch (error) { throw refuse(String(error.message).replace(/^AURA_BOARD_/, 'MISSION_')); }
    const id = input.id ? name(input.id, 'INVALID_MISSION_ID') : `msn-${uid()}`;
    tx(() => {
      if (mission(id)) throw refuse('MISSION_EXISTS', 409);
      const pending = input.source === 'seer-planner' ? pursuit(id) : null;
      const requested = input.operatorRequested !== true ? null : pending?.state === 'PLAN' && pending.requested_at ? pending.requested_at : nextRequestRank();
      db.prepare('INSERT INTO board_missions(id,title,objective,intuition,source,status,created_at,updated_at,requested_at,goal_check) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(id, title, objective, input.intuition ? String(input.intuition) : null, String(input.source || 'operator').slice(0, 80), 'ACTIVE', now(), now(),
          requested, input.verifyGoal === true ? 'PENDING' : null);
      prepared.forEach((item, ord) => db.prepare(`INSERT INTO board_moves(mission_id,key,title,objective,dependencies,contract,strategy,status,ord,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, item.key, item.title, item.objective, JSON.stringify(item.dependencies),
        JSON.stringify(item.contract), JSON.stringify(item.strategy), 'BLOCKED', ord, now()));
      refresh(id);
      bump();
    });
    report('mission.created', { missionId: id, moves: prepared.length });
    return missionView(id);
  }

  function approveMove(missionId, key, { operator = 'operator' } = {}) {
    const row = move(missionId, key);
    if (!row) throw refuse('MOVE_NOT_FOUND', 404);
    tx(() => {
      db.prepare('UPDATE board_moves SET approved_by=?,approved_at=?,updated_at=? WHERE mission_id=? AND key=?')
        .run(String(operator).slice(0, 80), now(), now(), missionId, key);
      refresh(missionId); bump();
    });
    report('move.approved', { missionId, key });
    return missionView(missionId);
  }

  function cancelMission(missionId, { reason = '' } = {}) {
    if (!mission(missionId)) throw refuse('MISSION_NOT_FOUND', 404);
    tx(() => { db.prepare("UPDATE board_missions SET status='CANCELLED',updated_at=? WHERE id=?").run(now(), missionId); bump(); });
    sweep();
    report('mission.cancelled', { missionId, reason: String(reason).slice(0, 500) });
    return missionView(missionId);
  }

  const setState = (id, state, outcome) => {
    db.prepare('UPDATE board_assignments SET state=?,outcome=COALESCE(?,outcome),updated_at=? WHERE id=?').run(state, outcome ?? null, now(), id);
    bump();
  };

  /** Expire leases, return abandoned work to the board and close leases whose mission moved on. */
  function sweep() {
    const t = now();
    const open = db.prepare("SELECT * FROM board_assignments WHERE state IN ('ACTIVE','INTERRUPTED')").all().map(assignmentRow);
    for (const row of open) {
      const m = mission(row.mission_id);
      const mv = move(row.mission_id, row.move_key);
      if (!m || m.status === 'CANCELLED' || !mv || mv.status !== 'RESERVED' || mv.assignment_id !== row.id) {
        tx(() => {
          setState(row.id, 'CLOSED', !m ? 'MISSION_MISSING' : m.status === 'CANCELLED' ? 'MISSION_CANCELLED' : `MOVE_${mv?.status || 'MISSING'}`);
          if (mv?.assignment_id === row.id && mv.status === 'RESERVED') {
            db.prepare("UPDATE board_moves SET status='CANCELLED',assignment_id=NULL,updated_at=? WHERE mission_id=? AND key=?").run(now(), row.mission_id, row.move_key);
          }
        });
        report('assignment.closed', { assignmentId: row.id });
      } else if (row.state === 'ACTIVE' && row.lease_expires_at <= t) {
        tx(() => setState(row.id, 'INTERRUPTED', 'LEASE_EXPIRED'));
        report('assignment.interrupted', { assignmentId: row.id, agent: row.agent, missionId: row.mission_id, key: row.move_key });
      } else if (row.state === 'INTERRUPTED' && row.agent !== DURABLE_NOVA_AGENT && row.updated_at + abandonAfter <= t) {
        tx(() => {
          setState(row.id, 'ABANDONED', 'NO_TAKEOVER');
          db.prepare("UPDATE board_moves SET status='READY',assignment_id=NULL,updated_at=? WHERE mission_id=? AND key=? AND assignment_id=?")
            .run(now(), row.mission_id, row.move_key, row.id);
          refresh(row.mission_id);
        });
        report('assignment.abandoned', { assignmentId: row.id, agent: row.agent, missionId: row.mission_id, key: row.move_key });
      }
    }
  }

  function leaseFor(id, presented) {
    const row = assignment(id);
    if (!row) throw refuse('ASSIGNMENT_NOT_FOUND', 404);
    if (row.state !== 'ACTIVE' || row.lease_expires_at <= now()) throw refuse(`LEASE_NOT_ACTIVE:${row.state}`, 409);
    if (typeof presented !== 'string' || hashToken(presented) !== row.token_hash) throw refuse('LEASE_TOKEN_INVALID', 403);
    return row;
  }

  const capable = (contract, capabilities) => strings(contract?.required_capabilities).every(cap => capabilities.includes(cap));
  const others = exceptId => db.prepare("SELECT agent,mission_id,move_key,lease_expires_at FROM board_assignments WHERE state='ACTIVE' AND id!=?").all(exceptId || '');
  const newLease = () => { const plain = token(); return { plain, hash: hashToken(plain), expires: now() + leaseSeconds }; };

  function blueprint(row, { mode, agent, trigger, plain }) {
    const m = mission(row.mission_id);
    const rows = moves(row.mission_id);
    const mv = rows.find(x => x.key === row.move_key);
    const deps = rows.filter(x => mv.dependencies.includes(x.key));
    const ranked = rankStrategicMoves(strategicBoard(row.mission_id, rows));
    const rank = ranked.findIndex(r => r.stepId === mv.key);
    return {
      schema: 'jaco.agent-blueprint/v1', agent, trigger, blueprint_version: version(),
      objective: m.objective, intuition: m.intuition, requested_at: m.requested_at ?? null,
      assignment: {
        id: row.id, mode,
        mission: { id: m.id, title: m.title, status: m.status },
        move: { key: mv.key, title: mv.title, objective: mv.objective, attempt: mv.attempt },
        priority: rank >= 0 ? rank + 1 : null,
        status: row.heartbeat_at > row.created_at || mode !== 'next_move' ? 'in_progress' : 'assigned',
        next_move: row.handoff.next_step || mv.objective,
        handoff: row.handoff,
        dependencies: deps.map(d => ({ key: d.key, title: d.title, status: d.status, evidence_refs: d.evidence_refs, ...(d.result ? { result: d.result } : {}) })),
        memory_refs: strings([...(row.handoff.memory_refs || []), ...deps.flatMap(d => d.evidence_refs)]),
        acceptance: mv.contract.acceptance || { verified_receipt: true, evidence_refs_required: true },
        contract: mv.contract,
      },
      lease: { token: plain, expires_at: row.lease_expires_at, heartbeat_interval_s: Math.max(30, Math.floor(leaseSeconds / 3)) },
      other_agents: others(row.id),
      authority: 'context only; the move contract, verification and operator approvals remain authoritative',
    };
  }

  // Ready moves this agent can take: the operator's newest request first, then the board's own ranking.
  function readyMoves(agent, capabilities) {
    let capabilityMismatch = false;
    const list = db.prepare("SELECT id,created_at,requested_at FROM board_missions WHERE status IN ('ACTIVE','NEEDS_REPLAN') AND paused_at IS NULL ORDER BY created_at").all().flatMap(m => {
      const rows = refresh(m.id);
      const byKey = new Map(rows.map(row => [row.key, row]));
      return rankStrategicMoves(strategicBoard(m.id, rows))
        .filter(r => r.executable && byKey.get(r.stepId)?.status === 'READY')
        .filter(r => { const eligible = capable(byKey.get(r.stepId).contract, capabilities); if (!eligible && agent === DURABLE_NOVA_AGENT) capabilityMismatch = true; return eligible; })
        .map(r => ({ missionId: m.id, key: r.stepId, score: r.score, created: m.created_at, requested: m.requested_at || 0 }));
    }).sort((a, b) => b.requested - a.requested || b.score - a.score || a.created - b.created);
    return { list, capabilityMismatch };
  }

  /** Whether the operator has asked for something newer than this assignment's goal that could start now. */
  function newerRequestWaiting(id, capabilities = []) {
    const row = assignment(id);
    const requested = row && mission(row.mission_id)?.requested_at || 0;
    return Boolean(row) && (readyMoves(row.agent, strings(capabilities)).list[0]?.requested || 0) > requested;
  }

  function activate(input = {}) {
    const agent = name(input.agent, 'INVALID_AGENT');
    const trigger = String(input.trigger || 'scheduled');
    if (!TRIGGERS.has(trigger)) throw refuse('INVALID_TRIGGER');
    const runId = input.run_id == null ? null : name(input.run_id, 'INVALID_RUN_ID');
    const capabilities = strings(input.capabilities);
    sweep();

    // 1. The agent's own live lease: a scheduled run picks up where it left off.
    const own = assignmentRow(db.prepare("SELECT * FROM board_assignments WHERE state='ACTIVE' AND agent=? ORDER BY created_at LIMIT 1").get(agent));
    if (own) {
      const lease = newLease();
      tx(() => { db.prepare('UPDATE board_assignments SET token_hash=?,lease_expires_at=?,run_id=?,trigger=?,updated_at=? WHERE id=?')
        .run(lease.hash, lease.expires, runId, trigger, now(), own.id); bump(); });
      report('assignment.resumed', { assignmentId: own.id, agent });
      return blueprint(assignment(own.id), { mode: 'resume', agent, trigger, plain: lease.plain });
    }

    // A Nova mission may already exist even if its first executor_ref write was lost.
    // Keep its original assignment ID (the durable Nova creation key), and fence the
    // old lease. Only Nova can reconcile this binding; other moves remain executable.
    // A full lane starts nothing new, so there a newer request must not hold back the parked steps: they are what
    // empties it. A step that recovers then yields to the newer request as usual.
    const laneFull = agent===DURABLE_NOVA_AGENT && db.prepare("SELECT COUNT(*) AS n FROM board_assignments WHERE state='INTERRUPTED' AND mission_id NOT IN (SELECT id FROM board_missions WHERE paused_at IS NOT NULL) AND agent=? AND outcome='PLANNING_DEFERRED' AND COALESCE(json_extract(handoff,'$.planning_deferred_code'),'') NOT IN (" + PARKED_BY_CHOICE.map(() => '?').join(',') + ")").get(agent, ...PARKED_BY_CHOICE).n>=3;
    if (agent === DURABLE_NOVA_AGENT) {
      const interrupted = db.prepare("SELECT a.* FROM board_assignments a JOIN board_missions m ON m.id=a.mission_id WHERE a.state='INTERRUPTED' AND m.paused_at IS NULL AND a.agent=? ORDER BY COALESCE(m.requested_at,0) DESC, a.created_at").all(agent).map(assignmentRow)
        .find(a => (a.outcome !== 'PLANNING_DEFERRED' || (Number(a.handoff?.planning_retry_at || 0) <= now() && (laneFull || !newerRequestWaiting(a.id, capabilities)))) && capable(move(a.mission_id,a.move_key)?.contract,capabilities));
      if (interrupted) {
        const lease = newLease();
        const restored = tx(() => {
          const handoff={...interrupted.handoff}; delete handoff.planning_retry_at; delete handoff.planning_deferred_code;
          const result = db.prepare("UPDATE board_assignments SET state='ACTIVE',token_hash=?,lease_expires_at=?,run_id=?,trigger=?,heartbeat_at=?,updated_at=?,outcome=NULL,handoff=? WHERE id=? AND state='INTERRUPTED'")
            .run(lease.hash, lease.expires, runId, trigger, now(), now(), JSON.stringify(handoff), interrupted.id);
          if (Number(result.changes) !== 1) return false;
          bump(); return true;
        });
        if (restored) {
          report('assignment.reconciled', { assignmentId: interrupted.id, agent });
          return blueprint(assignment(interrupted.id), { mode: 'resume', agent, trigger, plain: lease.plain });
        }
      }
    }

    // Bound a provider outage's fan-out. A parked Nova binding is not lost;
    // when a timer expires it is reconciled before taking another move.
    if (laneFull) {
      return {schema:'jaco.agent-blueprint/v1',agent,trigger,blueprint_version:version(),assignment:{mode:'idle',reason:'WAITING_PLANNING_RECOVERY'},other_agents:others(null)};
    }

    // 2. An interrupted lease from another agent, with its handoff.
    for (const prev of db.prepare("SELECT * FROM board_assignments WHERE state='INTERRUPTED' AND mission_id NOT IN (SELECT id FROM board_missions WHERE paused_at IS NOT NULL) ORDER BY updated_at").all().map(assignmentRow)) {
      if (prev.agent === DURABLE_NOVA_AGENT || !capable(move(prev.mission_id, prev.move_key)?.contract, capabilities)) continue;
      const lease = newLease(), id = `agn-${uid()}`;
      const taken = tx(() => {
        const moved = db.prepare("UPDATE board_assignments SET state='TAKEN_OVER',outcome=?,updated_at=? WHERE id=? AND state='INTERRUPTED'").run(`TAKEN_OVER_BY:${id}`, now(), prev.id);
        if (Number(moved.changes) !== 1) return false;
        db.prepare(`INSERT INTO board_assignments(id,mission_id,move_key,agent,run_id,trigger,state,token_hash,lease_expires_at,heartbeat_at,handoff,resumed_from,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'ACTIVE',?,?,?,?,?,?,?)`).run(id, prev.mission_id, prev.move_key, agent, runId, trigger, lease.hash, lease.expires, now(), JSON.stringify(prev.handoff), prev.id, now(), now());
        db.prepare('UPDATE board_moves SET assignment_id=?,updated_at=? WHERE mission_id=? AND key=?').run(id, now(), prev.mission_id, prev.move_key);
        bump(); return true;
      });
      if (!taken) continue;
      report('assignment.taken_over', { assignmentId: id, agent, from: prev.id, fromAgent: prev.agent });
      return blueprint(assignment(id), { mode: 'takeover', agent, trigger, plain: lease.plain });
    }

    // 3. The highest-ranked executable move across active missions, reserved atomically.
    const { list: candidates, capabilityMismatch } = readyMoves(agent, capabilities);
    for (const c of candidates) {
      const lease = newLease(), id = `agn-${uid()}`;
      const won = tx(() => {
        const claimed = db.prepare("UPDATE board_moves SET status='RESERVED',assignment_id=?,attempt=attempt+1,updated_at=? WHERE mission_id=? AND key=? AND status='READY'")
          .run(id, now(), c.missionId, c.key);
        if (Number(claimed.changes) !== 1) return false;
        const prior = db.prepare("SELECT id,handoff FROM board_assignments WHERE mission_id=? AND move_key=? AND state='ABANDONED' ORDER BY updated_at DESC LIMIT 1").get(c.missionId, c.key);
        db.prepare(`INSERT INTO board_assignments(id,mission_id,move_key,agent,run_id,trigger,state,token_hash,lease_expires_at,heartbeat_at,handoff,resumed_from,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'ACTIVE',?,?,?,?,?,?,?)`).run(id, c.missionId, c.key, agent, runId, trigger, lease.hash, lease.expires, now(), prior?.handoff || '{}', prior?.id || null, now(), now());
        bump(); return true;
      });
      if (!won) continue; // another agent reserved it first
      report('assignment.claimed', { assignmentId: id, agent, missionId: c.missionId, key: c.key });
      return blueprint(assignment(id), { mode: 'next_move', agent, trigger, plain: lease.plain });
    }

    const held = db.prepare("SELECT mission_id,key,title FROM board_moves WHERE status='HELD'").all();
    return { schema: 'jaco.agent-blueprint/v1', agent, trigger, blueprint_version: version(),
      assignment: { mode: 'idle', reason: held.length ? 'WAITING_ON_OPERATOR_APPROVAL' : capabilityMismatch ? 'WAITING_FOR_CAPABLE_EXECUTOR' : 'NO_EXECUTABLE_MOVE' },
      waiting_on_operator: held, other_agents: others(null) };
  }

  function heartbeat(id, { token: presented, handoff } = {}) {
    return tx(() => {
      const row = leaseFor(id, presented);
      const next = handoffOf(handoff, row.handoff), expires = now() + leaseSeconds;
      db.prepare('UPDATE board_assignments SET handoff=?,lease_expires_at=?,heartbeat_at=?,updated_at=? WHERE id=?')
        .run(JSON.stringify(next), expires, now() + 0, now(), row.id);
      bump();
      return { id: row.id, state: 'ACTIVE', lease_expires_at: expires, handoff: next };
    });
  }

  /** The run ends early: the move stays reserved and the next activation takes it over with this handoff. */
  function release(id, { token: presented, handoff } = {}) {
    const row = leaseFor(id, presented);
    tx(() => { db.prepare("UPDATE board_assignments SET state='INTERRUPTED',outcome='RELEASED',handoff=?,updated_at=? WHERE id=?")
      .run(JSON.stringify(handoffOf(handoff, row.handoff)), now(), row.id); bump(); });
    report('assignment.released', { assignmentId: row.id, agent: row.agent });
    return publicAssignment(assignment(row.id));
  }

  // Internal Nova scheduler operation only. The mission controller must first
  // durably release its planning lease; keep the exact assignment and move
  // RESERVED. Unlike ordinary release, the binding is not immediately resumed.
  // Read only the historical chain of the current leased Nova binding. Older
  // releases could produce a same-agent takeover with a new lease ID while the
  // durable Nova creation retained its original assignment ID. Every hop must
  // prove the exact same mission, move, agent and persisted executor reference.
  function novaBindingLineage(id,{token:presented,executorRef}={}) {
    const current=leaseFor(id,presented);
    const reserved=move(current.mission_id,current.move_key);
    if(current.agent!==DURABLE_NOVA_AGENT||!/^nova:mission-[A-Za-z0-9_.:-]+$/.test(String(executorRef||''))||
       current.handoff?.executor_ref!==executorRef||reserved?.assignment_id!==current.id||reserved?.status!=='RESERVED') return [];
    const ids=[current.id];let child=current;
    while(child.resumed_from) {
      if(ids.length>=32||ids.includes(child.resumed_from)) return [];
      const prior=assignment(child.resumed_from);
      if(!prior||prior.agent!==DURABLE_NOVA_AGENT||prior.mission_id!==current.mission_id||prior.move_key!==current.move_key||
         prior.state!=='TAKEN_OVER'||prior.outcome!=='TAKEN_OVER_BY:'+child.id||prior.handoff?.executor_ref!==executorRef) return [];
      ids.push(prior.id);child=prior;
    }
    return ids;
  }

  function deferNovaAssignment(id,{token:presented,retryAt,code}={}) {
    const retry=Math.ceil(Number(retryAt)/1000);
    const row=tx(()=>{
      const current=leaseFor(id,presented);
      if(current.agent!==DURABLE_NOVA_AGENT||!/^nova:mission-[A-Za-z0-9_.:-]+$/.test(String(current.handoff?.executor_ref||''))||
         !Number.isSafeInteger(retry)||retry<=now()||retry>now()+901||!(PLANNING_DEFERRAL_CODES.has(code)||PARKED_BY_CHOICE.includes(code))) throw refuse('NOVA_PLANNING_DEFERRAL_INVALID',409);
      const handoff=handoffOf({summary:'Nova waits for planning recovery: '+code},current.handoff);
      handoff.planning_retry_at=retry;handoff.planning_deferred_code=code;
      db.prepare("UPDATE board_assignments SET state='INTERRUPTED',outcome='PLANNING_DEFERRED',handoff=?,updated_at=? WHERE id=?").run(JSON.stringify(handoff),now(),current.id);bump();
      return current;
    });
    report('assignment.planning_deferred',{assignmentId:row.id,agent:row.agent,missionId:row.mission_id,key:row.move_key,code,retry});
    return publicAssignment(assignment(row.id));
  }

  function submit(id, { token: presented, verified, evidence_refs, handoff, result } = {}) {
    const row = leaseFor(id, presented);
    if (verified !== true) throw refuse('VERIFIED_RECEIPT_REQUIRED');
    const refs = strings(evidence_refs);
    if (!refs.length) throw refuse('EVIDENCE_REFS_REQUIRED');
    tx(() => {
      const answer = String(result || handoff?.summary || '').trim().slice(0, 4000) || null;
      db.prepare("UPDATE board_moves SET status='VERIFIED',evidence_refs=?,result=?,failure_reason=NULL,assignment_id=NULL,updated_at=? WHERE mission_id=? AND key=? AND assignment_id=?")
        .run(JSON.stringify(refs), answer, now(), row.mission_id, row.move_key, row.id);
      db.prepare("UPDATE board_assignments SET state='COMPLETED',outcome='VERIFIED',handoff=?,updated_at=? WHERE id=?")
        .run(JSON.stringify(handoffOf(handoff, row.handoff)), now(), row.id);
      refresh(row.mission_id); bump();
    });
    report('assignment.completed', { assignmentId: row.id, agent: row.agent, missionId: row.mission_id, key: row.move_key, evidence_refs: refs });
    return { assignment: publicAssignment(assignment(row.id)), mission: missionView(row.mission_id) };
  }

  function fail(id, { token: presented, reason, evidence_refs, proposed_steps } = {}) {
    const row = leaseFor(id, presented);
    const why = String(reason || '').trim();
    if (!why) throw refuse('FAILURE_REASON_REQUIRED');
    tx(() => {
      const proposed = (Array.isArray(proposed_steps) ? proposed_steps : []).slice(0, 8).map(s => ({ title: String(s?.title || '').slice(0, 300), objective: String(s?.objective || '').slice(0, 2000) }));
      db.prepare("UPDATE board_moves SET status='FAILED',failure_reason=?,evidence_refs=?,proposed_steps=?,assignment_id=NULL,updated_at=? WHERE mission_id=? AND key=?")
        .run(why.slice(0, 2000), JSON.stringify(strings(evidence_refs)), JSON.stringify(proposed), now(), row.mission_id, row.move_key);
      setState(row.id, 'FAILED', why.slice(0, 500));
      refresh(row.mission_id);
    });
    report('assignment.failed', { assignmentId: row.id, agent: row.agent, missionId: row.mission_id, key: row.move_key, reason: why });
    return { assignment: publicAssignment(assignment(row.id)), mission: missionView(row.mission_id) };
  }

  /** Put a failed move back on the board, optionally with a revised objective (replanning). */
  function retryMove(missionId, key, { objective } = {}) {
    const row = move(missionId, key);
    if (!row) throw refuse('MOVE_NOT_FOUND', 404);
    if (row.status !== 'FAILED') throw refuse(`MOVE_NOT_FAILED:${row.status}`, 409);
    tx(() => {
      db.prepare("UPDATE board_moves SET status='BLOCKED',objective=COALESCE(?,objective),updated_at=? WHERE mission_id=? AND key=?")
        .run(objective ? String(objective) : null, now(), missionId, key);
      setPursuit(missionId, null);
      refresh(missionId); bump();
    });
    return missionView(missionId);
  }

  function view() {
    sweep();
    return {
      version: version(),
      missions: db.prepare("SELECT id FROM board_missions ORDER BY created_at DESC LIMIT 50").all().map(r => missionView(r.id)),
      assignments: db.prepare('SELECT * FROM board_assignments ORDER BY updated_at DESC LIMIT 100').all().map(r => publicAssignment(assignmentRow(r))),
    };
  }

  return { createMission, approveMove, cancelMission, retryMove, replanMove, confirmGoal, openMissions, prioritizeMission, setMissionPaused, pursuitQueue, pursuit, setPursuit, newerRequestWaiting, activate, heartbeat, release, novaBindingLineage, deferNovaAssignment, submit, fail, sweep, view,
    mission: missionView, assignment: id => publicAssignment(assignment(id)), version, close: () => db.close() };
}
