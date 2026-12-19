// Scheduled agent assignment over the canonical mission graph.
//
// A schedule decides WHEN an agent may make a move; the persisted mission graph and its
// strategic board decide WHICH move. On every activation an agent receives one compact
// assignment contract: resume its own lease, take over an interrupted lease with the previous
// agent's handoff, or reserve the highest-ranked executable move. Leases expire on their own,
// so a vanished agent never locks work forever. An expired lease is never silently re-run from
// scratch: its node stays reserved and the next agent resumes it with the handoff checkpoint.
import { createHash, randomUUID } from 'node:crypto';

const ACTIVATION_TRIGGERS = new Set(['scheduled', 'connected', 'event', 'manual']);
const DEFAULT_LEASE_SECONDS = 1800;
const MAX_HANDOFF_BYTES = 16_000;

const hashToken = token => createHash('sha256').update(String(token)).digest('hex');

function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function cleanName(value, label) {
  const text = String(value ?? '').trim();
  if (!/^[A-Za-z0-9._:@-]{1,80}$/.test(text)) throw new Error(`INVALID_${label}`);
  return text;
}

function uniqueStrings(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(String).map(x => x.trim()).filter(Boolean))];
}

function normalizeHandoff(input, previous = {}) {
  if (input == null) return previous;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('HANDOFF_MUST_BE_OBJECT');
  const merged = {
    ...previous,
    ...(input.summary != null ? { summary: String(input.summary) } : {}),
    ...(input.next_step != null ? { next_step: String(input.next_step) } : {}),
    ...(input.done != null ? { done: uniqueStrings(input.done) } : {}),
    ...(input.remaining != null ? { remaining: uniqueStrings(input.remaining) } : {}),
    ...(input.rejected_hypotheses != null ? { rejected_hypotheses: uniqueStrings(input.rejected_hypotheses) } : {}),
    ...(input.memory_refs != null ? { memory_refs: uniqueStrings(input.memory_refs) } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(merged)) > MAX_HANDOFF_BYTES) throw new Error('HANDOFF_TOO_LARGE');
  return merged;
}

export function createAgentAssignments({
  db, missionGraph, emit = () => {}, now = () => Math.floor(Date.now() / 1000),
  uid = randomUUID, token = randomUUID, leaseSeconds = DEFAULT_LEASE_SECONDS, abandonSeconds = null,
}) {
  // An interrupted move nobody takes over must not hold SEER's single governor work slot forever.
  const abandonAfter = Number(abandonSeconds) > 0 ? Number(abandonSeconds) : leaseSeconds * 2;
  if (!db || !missionGraph) throw new Error('createAgentAssignments requires db and missionGraph');

  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_assignments (
      id TEXT PRIMARY KEY,
      graph_id TEXT NOT NULL,
      node_key TEXT NOT NULL,
      agent TEXT NOT NULL,
      run_id TEXT,
      trigger TEXT NOT NULL,
      state TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      lease_expires_at INTEGER NOT NULL,
      heartbeat_at INTEGER NOT NULL,
      handoff TEXT NOT NULL DEFAULT '{}',
      resumed_from TEXT,
      outcome TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_assignment_open_node
      ON agent_assignments(graph_id, node_key) WHERE state IN ('ACTIVE','INTERRUPTED');
    CREATE INDEX IF NOT EXISTS idx_agent_assignment_state ON agent_assignments(state, lease_expires_at);
    CREATE TABLE IF NOT EXISTS agent_blueprint_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL);
    INSERT OR IGNORE INTO agent_blueprint_meta(id, version) VALUES (1, 0);
  `);

  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const bump = () => {
    db.prepare('UPDATE agent_blueprint_meta SET version=version+1 WHERE id=1').run();
    return version();
  };
  const version = () => db.prepare('SELECT version FROM agent_blueprint_meta WHERE id=1').get().version;
  const parse = row => row && ({ ...row, handoff: parseJson(row.handoff, {}) });
  const byId = id => parse(db.prepare('SELECT * FROM agent_assignments WHERE id=?').get(String(id)));
  const setState = (id, state, extra = {}) => {
    db.prepare('UPDATE agent_assignments SET state=?,outcome=COALESCE(?,outcome),updated_at=? WHERE id=?')
      .run(state, extra.outcome ?? null, now(), id);
    bump();
  };

  // Lazily expire leases and close assignments whose node or graph moved on without them.
  function sweep() {
    const t = now();
    const open = db.prepare("SELECT * FROM agent_assignments WHERE state IN ('ACTIVE','INTERRUPTED')").all().map(parse);
    for (const row of open) {
      const graph = missionGraph.get(row.graph_id);
      const item = graph?.nodes.find(node => node.key === row.node_key);
      const stillOurs = item && ['DISPATCHED','RUNNING'].includes(item.status) && item.agent_assignment_id === row.id;
      if (!graph || !['ACTIVE','NEEDS_REPLAN'].includes(graph.status) || !stillOurs) {
        setState(row.id, 'CLOSED', { outcome: !graph ? 'GRAPH_MISSING' : !stillOurs ? `NODE_${item?.status || 'MISSING'}` : `GRAPH_${graph.status}` });
        emit('agent_assignment.closed', { assignment_id: row.id, graph_id: row.graph_id, node_key: row.node_key });
      } else if (row.state === 'ACTIVE' && row.lease_expires_at <= t) {
        setState(row.id, 'INTERRUPTED', { outcome: 'LEASE_EXPIRED' });
        emit('agent_assignment.interrupted', { assignment_id: row.id, agent: row.agent, graph_id: row.graph_id, node_key: row.node_key });
      } else if (row.state === 'INTERRUPTED' && row.updated_at + abandonAfter <= t) {
        // Keep the handoff on the ABANDONED row; the next claim of this node inherits it.
        setState(row.id, 'ABANDONED', { outcome: 'NO_TAKEOVER' });
        missionGraph.returnFromAgent(row.graph_id, row.node_key, row.id);
        emit('agent_assignment.abandoned', { assignment_id: row.id, agent: row.agent, graph_id: row.graph_id, node_key: row.node_key });
      }
    }
  }

  function requireLease(id, presented) {
    const row = byId(id);
    if (!row) throw new Error('AGENT_ASSIGNMENT_NOT_FOUND');
    if (row.state !== 'ACTIVE' || row.lease_expires_at <= now()) throw new Error(`AGENT_LEASE_NOT_ACTIVE:${row.state}`);
    if (typeof presented !== 'string' || hashToken(presented) !== row.token_hash) throw new Error('AGENT_LEASE_TOKEN_INVALID');
    return row;
  }

  function blueprint(row, { mode, agent, trigger, leaseToken }) {
    const graph = missionGraph.get(row.graph_id);
    const item = graph.nodes.find(node => node.key === row.node_key);
    const verifiedDeps = graph.nodes.filter(node => item.dependencies.includes(node.key));
    const rank = graph.strategic_board.moves.findIndex(move => move.stepId === row.node_key);
    const others = db.prepare("SELECT agent,graph_id,node_key,lease_expires_at FROM agent_assignments WHERE state='ACTIVE' AND id!=?")
      .all(row.id);
    return {
      schema: 'jaco.agent-blueprint/v1',
      agent, trigger,
      blueprint_version: version(),
      objective: graph.objective,
      intuition: graph.policy?.intuition_statement || null,
      assignment: {
        id: row.id,
        mode,
        mission: { graph_id: graph.id, title: graph.title, status: graph.status },
        node: { key: item.key, title: item.title, objective: item.objective, attempt: item.attempt },
        priority: rank >= 0 ? rank + 1 : null,
        status: item.status === 'RUNNING' ? 'in_progress' : 'assigned',
        next_move: row.handoff.next_step || item.objective,
        handoff: row.handoff,
        dependencies: verifiedDeps.map(dep => ({ key: dep.key, status: dep.status, evidence_refs: dep.evidence_refs })),
        memory_refs: uniqueStrings([...(row.handoff.memory_refs || []), ...verifiedDeps.flatMap(dep => dep.evidence_refs)]),
        acceptance: item.contract?.acceptance || { verified_receipt: true, evidence_refs_required: true },
        contract: item.contract || {},
      },
      lease: {
        token: leaseToken,
        expires_at: row.lease_expires_at,
        heartbeat_interval_s: Math.max(30, Math.floor(leaseSeconds / 3)),
      },
      other_agents: others,
      authority: 'context only; the mission contract and verification gates remain authoritative',
    };
  }

  function newLease() {
    const plain = token();
    return { plain, hash: hashToken(plain), expires: now() + leaseSeconds };
  }

  function capable(item, capabilities) {
    const required = uniqueStrings(item.contract?.required_capabilities);
    return required.every(cap => capabilities.includes(cap));
  }

  function activate(input = {}) {
    const agent = cleanName(input.agent, 'AGENT');
    const trigger = String(input.trigger || 'scheduled');
    if (!ACTIVATION_TRIGGERS.has(trigger)) throw new Error('INVALID_TRIGGER');
    const runId = input.run_id == null ? null : cleanName(input.run_id, 'RUN_ID');
    const capabilities = uniqueStrings(input.capabilities);
    sweep();

    // 1. Resume this agent's own live lease (a scheduled run picking up where it left off).
    const own = parse(db.prepare("SELECT * FROM agent_assignments WHERE state='ACTIVE' AND agent=? ORDER BY created_at LIMIT 1").get(agent));
    if (own) {
      const lease = newLease();
      tx(() => {
        db.prepare('UPDATE agent_assignments SET token_hash=?,lease_expires_at=?,heartbeat_at=?,run_id=?,trigger=?,updated_at=? WHERE id=?')
          .run(lease.hash, lease.expires, now(), runId, trigger, now(), own.id);
        bump();
      });
      emit('agent_assignment.resumed', { assignment_id: own.id, agent });
      return blueprint(byId(own.id), { mode: 'resume', agent, trigger, leaseToken: lease.plain });
    }

    // 2. Take over an interrupted lease, carrying the previous agent's handoff forward.
    const interrupted = db.prepare("SELECT * FROM agent_assignments WHERE state='INTERRUPTED' ORDER BY updated_at").all().map(parse);
    for (const prev of interrupted) {
      const item = missionGraph.node(prev.graph_id, prev.node_key);
      if (!item || !capable(item, capabilities)) continue;
      const lease = newLease();
      const id = uid();
      const taken = tx(() => {
        const moved = db.prepare("UPDATE agent_assignments SET state='TAKEN_OVER',outcome=?,updated_at=? WHERE id=? AND state='INTERRUPTED'")
          .run(`TAKEN_OVER_BY:${id}`, now(), prev.id);
        if (Number(moved.changes) !== 1) return false;
        db.prepare(`INSERT INTO agent_assignments(id,graph_id,node_key,agent,run_id,trigger,state,token_hash,lease_expires_at,heartbeat_at,handoff,resumed_from,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'ACTIVE',?,?,?,?,?,?,?)`)
          .run(id, prev.graph_id, prev.node_key, agent, runId, trigger, lease.hash, lease.expires, now(), JSON.stringify(prev.handoff), prev.id, now(), now());
        db.prepare('UPDATE mission_graph_nodes SET agent_assignment_id=?,updated_at=? WHERE graph_id=? AND node_key=?')
          .run(id, now(), prev.graph_id, prev.node_key);
        bump();
        return true;
      });
      if (!taken) continue;
      emit('agent_assignment.taken_over', { assignment_id: id, agent, from: prev.id, from_agent: prev.agent });
      return blueprint(byId(id), { mode: 'takeover', agent, trigger, leaseToken: lease.plain });
    }

    // 3. Reserve the highest-ranked executable move across active graphs.
    const candidates = missionGraph.list()
      .filter(graph => ['ACTIVE','NEEDS_REPLAN'].includes(graph.status))
      .flatMap(graph => missionGraph.ready(graph.id).map(item => ({ graph, item, score: item.strategic_move?.score ?? 0 })))
      .filter(({ item }) => item.status === 'READY' && capable(item, capabilities))
      .sort((a, b) => b.score - a.score || a.graph.created_at - b.graph.created_at);
    for (const { graph, item } of candidates) {
      const lease = newLease();
      const id = uid();
      try {
        missionGraph.claimForAgent(graph.id, item.key, { assignmentId: id, record: () => {
          const prior = db.prepare("SELECT id,handoff FROM agent_assignments WHERE graph_id=? AND node_key=? AND state='ABANDONED' ORDER BY updated_at DESC LIMIT 1")
            .get(graph.id, item.key);
          db.prepare(`INSERT INTO agent_assignments(id,graph_id,node_key,agent,run_id,trigger,state,token_hash,lease_expires_at,heartbeat_at,handoff,resumed_from,created_at,updated_at)
            VALUES(?,?,?,?,?,?,'ACTIVE',?,?,?,?,?,?,?)`)
            .run(id, graph.id, item.key, agent, runId, trigger, lease.hash, lease.expires, now(), prior?.handoff || '{}', prior?.id || null, now(), now());
          bump();
        } });
      } catch (error) {
        if (error.message === 'NODE_NOT_READY' || /^NODE_NOT_READY:/.test(error.message)) continue; // another agent won it
        throw error;
      }
      emit('agent_assignment.claimed', { assignment_id: id, agent, graph_id: graph.id, node_key: item.key });
      return blueprint(byId(id), { mode: 'next_move', agent, trigger, leaseToken: lease.plain });
    }

    return {
      schema: 'jaco.agent-blueprint/v1', agent, trigger, blueprint_version: version(),
      assignment: { mode: 'idle', reason: candidates.length ? 'ALL_MOVES_TAKEN' : 'NO_EXECUTABLE_MOVE' },
      other_agents: db.prepare("SELECT agent,graph_id,node_key,lease_expires_at FROM agent_assignments WHERE state='ACTIVE'").all(),
    };
  }

  function heartbeat(id, { token: presented, handoff } = {}) {
    return tx(() => {
      const row = requireLease(id, presented);
      const next = normalizeHandoff(handoff, row.handoff);
      const expires = now() + leaseSeconds;
      db.prepare('UPDATE agent_assignments SET handoff=?,lease_expires_at=?,heartbeat_at=?,updated_at=? WHERE id=?')
        .run(JSON.stringify(next), expires, now(), now(), row.id);
      const item = missionGraph.node(row.graph_id, row.node_key);
      if (item?.status === 'DISPATCHED') {
        db.prepare("UPDATE mission_graph_nodes SET status='RUNNING',updated_at=? WHERE graph_id=? AND node_key=? AND status='DISPATCHED'")
          .run(now(), row.graph_id, row.node_key);
      }
      bump();
      return { id: row.id, state: 'ACTIVE', lease_expires_at: expires, handoff: next };
    });
  }

  // Voluntary handoff: the run ends before the move is done. The node stays reserved and the
  // next activation takes it over with this handoff instead of starting from nothing.
  function release(id, { token: presented, handoff } = {}) {
    const row = requireLease(id, presented);
    tx(() => {
      db.prepare("UPDATE agent_assignments SET state='INTERRUPTED',outcome='RELEASED',handoff=?,updated_at=? WHERE id=?")
        .run(JSON.stringify(normalizeHandoff(handoff, row.handoff)), now(), row.id);
      bump();
    });
    emit('agent_assignment.released', { assignment_id: row.id, agent: row.agent });
    return byIdPublic(row.id);
  }

  function submit(id, { token: presented, verified, evidence_refs, checkpoint_label, handoff } = {}) {
    const row = requireLease(id, presented);
    const graph = missionGraph.verify(row.graph_id, row.node_key, {
      verified, evidence_refs, checkpoint_label: checkpoint_label || `agent:${row.agent}:${row.node_key}`,
    });
    tx(() => {
      db.prepare("UPDATE agent_assignments SET state='COMPLETED',outcome='VERIFIED',handoff=?,updated_at=? WHERE id=?")
        .run(JSON.stringify(normalizeHandoff(handoff, row.handoff)), now(), row.id);
      bump();
    });
    emit('agent_assignment.completed', { assignment_id: row.id, agent: row.agent, graph_id: row.graph_id, node_key: row.node_key });
    return { assignment: byIdPublic(row.id), graph_status: graph.status, summary: graph.summary };
  }

  function fail(id, { token: presented, reason, evidence_refs } = {}) {
    const row = requireLease(id, presented);
    const graph = missionGraph.fail(row.graph_id, row.node_key, { reason, evidence_refs });
    tx(() => { setState(row.id, 'FAILED', { outcome: String(reason).slice(0, 500) }); });
    emit('agent_assignment.failed', { assignment_id: row.id, agent: row.agent, graph_id: row.graph_id, node_key: row.node_key });
    return { assignment: byIdPublic(row.id), graph_status: graph.status };
  }

  function byIdPublic(id) {
    const row = byId(id);
    if (!row) return null;
    const { token_hash, ...rest } = row;
    return rest;
  }

  function list({ state = null } = {}) {
    sweep();
    const rows = state
      ? db.prepare('SELECT * FROM agent_assignments WHERE state=? ORDER BY updated_at DESC LIMIT 200').all(String(state))
      : db.prepare('SELECT * FROM agent_assignments ORDER BY updated_at DESC LIMIT 200').all();
    return rows.map(row => byIdPublic(row.id));
  }

  return { activate, heartbeat, release, submit, fail, list, get: byIdPublic, sweep, version };
}
