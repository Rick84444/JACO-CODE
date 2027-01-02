// The plan as the operator sees it: the final goal, each step with what it needs and how it is going, what was
// changed when a step did not lead toward the goal, and the operator's own comments. Aura's mission graph stays the
// owner of the plan; this only reads it and keeps the comments, which reach each step as direction.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { needsFor } from '../../../../agents/lib/capability-needs.mjs';

import { planCommentAuthor } from '../../../../agents/lib/live-plan-context.mjs';
import { canonicalBoardGoalId } from './sharedMemory.mjs';

export function createPlanComments({ file, now = () => new Date() }) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { comments: [] }; } };
  const write = state => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n'); fs.renameSync(tmp, file); };
  const store = {
    list(graphId) { return read().comments.filter(c => !graphId || c.graphId === graphId).map(c => ({ ...c, author: planCommentAuthor(c) })); },
    addAssistant({ graphId, nodeKey, text, chat }) {
      return store.add({ graphId, nodeKey, text, author: 'assistant', source: ('assistant ' + String(chat || '')).trim() });
    },
    add({ graphId, nodeKey = null, text, author = 'unknown', source = '' }) {
      const t = String(text || '').trim();
      if (!graphId || typeof graphId !== 'string') throw new Error('PLAN_COMMENT_GRAPH_REQUIRED');
      if (t.length < 2 || t.length > 2000) throw new Error('PLAN_COMMENT_TEXT_INVALID');
      const state = read();
      const comment = { id: `c-${crypto.randomBytes(4).toString('hex')}`, graphId, nodeKey: nodeKey ? String(nodeKey).slice(0, 120) : null, text: t, author: planCommentAuthor({ author, source }), ...(source ? { source: String(source).replace(/[^\w .:#-]/g, '').slice(0, 60) } : {}), at: now().toISOString() };
      state.comments.push(comment);
      state.comments = state.comments.slice(-500);
      write(state); return comment;
    },
  };
  return store;
}

// Admission is not a mission graph: Aura can accept a goal whose graph the planner has not created yet (or SEER is
// down). Without a runtime record that goal is invisible on every surface while work may already be running.
// The intake is that record: written at start-goal success, merged into the plan until the graph itself appears.
export function createGoalIntake({ file, now = () => Date.now(), canReview = () => false }) {
  const err=(code,status=409)=>Object.assign(Error(code),{status,preDispatch:true});
  const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
  const validReview=row=>row.mode==='review-only'&&typeof row.objective==='string'&&
    typeof row.requestId==='string'&&/^mcp-review-[a-f0-9]{64}$/.test(row.requestId)&&
    row.id==='review-'+digest(row.requestId)&&row.goalHash===digest(row.objective)&&
    row.engine==='none'&&Number.isFinite(Date.parse(row.admittedAt));
  const read = () => {
    try {
      const state=JSON.parse(fs.readFileSync(file,'utf8'));
      if(!Array.isArray(state?.goals)||state.goals.some(r=>!r||typeof r.id!=='string')||
        new Set(state.goals.map(r=>r.id)).size!==state.goals.length||
        state.goals.some(r=>(r.mode==='review-only'||/^review-[a-f0-9]{64}$/.test(r.id))&&!validReview(r)))throw Error('invalid');
      return state;
    } catch(error){if(error.code==='ENOENT')return {goals:[]};throw err('GOAL_INTAKE_STORE_INVALID');}
  };
  const write = state => {
    const tmp=file+'.'+crypto.randomUUID()+'.tmp';
    const fd=fs.openSync(tmp,'wx',0o600);
    try{
      try {fs.writeFileSync(fd,JSON.stringify(state,null,2)+'\n');fs.fsyncSync(fd);} finally{fs.closeSync(fd);}
      fs.renameSync(tmp,file);
    }finally{try{fs.unlinkSync(tmp);}catch{}}
  };
  const lock=run=>{
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    const lockFile=file+'.lock';let fd;
    try{fd=fs.openSync(lockFile,'wx',0o600);}catch(error){
      if(['EEXIST','EPERM','EACCES','EBUSY'].includes(error.code))throw err('GOAL_INTAKE_BUSY');throw error;
    }
    try{return run();}finally{fs.closeSync(fd);fs.unlinkSync(lockFile);}
  };
  const retained=(goals,at)=>{
    const still=goals.filter(r=>Date.parse(r.admittedAt)>at-90*86400_000);
    // Keep at-most-once review receipts for the same period as cloud admission.
    // The operator's ordinary 40-row intake remains bounded and unchanged.
    return [...still.filter(r=>r.mode==='review-only'),...still.filter(r=>r.mode!=='review-only').slice(0,40)]
      .sort((a,b)=>Date.parse(b.admittedAt)-Date.parse(a.admittedAt));
  };
  const checkReview=deadline=>{
    const at=now();
    if(canReview()!==true)throw err('GOAL_REVIEW_ONLY_DISABLED',403);
    if(!Number.isSafeInteger(deadline)||deadline<=at||deadline>at+3600000)throw err('GOAL_REVIEW_EXPIRED',403);
  };
  return {
    record(row = {}) { const { id, title = '', objective = '', requestId = '', engine = '' } = row;
      if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(String(id || '')) || /^review-[a-f0-9]{64}$/.test(String(id))) return null;
      return lock(()=>{
        const at=now(),state=read();
        const entry={id:String(id),title:String(title||'').slice(0,200),objective:String(objective||'').slice(0,800),
          requestId:String(requestId||'').slice(0,100),engine:String(engine||'').slice(0,20),admittedAt:new Date(at).toISOString()};
        write({...state,goals:retained([entry,...state.goals.filter(r=>r.id!==entry.id)],at)});
        return entry;
      });
    },
    review({goal,requestId,reviewerExpiresAt} = {}){
      checkReview(reviewerExpiresAt);
      if(typeof goal!=='string'||goal.trim().length<3||goal.length>8000||typeof requestId!=='string'||!/^mcp-review-[a-f0-9]{64}$/.test(requestId))
        throw err('GOAL_REVIEW_INVALID',400);
      const objective=goal.trim(),goalHash=crypto.createHash('sha256').update(objective).digest('hex'),
        goalId='review-'+crypto.createHash('sha256').update(requestId).digest('hex');
      return lock(()=>{
        checkReview(reviewerExpiresAt);
        const state=read(),at=now(),rows=retained(state.goals,at),prior=rows.find(r=>r.requestId===requestId);
        if(prior&&(prior.mode!=='review-only'||prior.goalHash!==goalHash||prior.id!==goalId))throw err('GOAL_REVIEW_CONFLICT');
        if(!prior){
          if(rows.filter(r=>r.mode==='review-only').length>=2000)throw err('GOAL_REVIEW_CAPACITY');
          checkReview(reviewerExpiresAt);
          const entry={id:goalId,title:objective.slice(0,200),objective,requestId,goalHash,engine:'none',mode:'review-only',admittedAt:new Date(at).toISOString()};
          write({...state,goals:[entry,...rows]});
        }
        // The exact receipt must survive a fresh read of the durable local state before acknowledgement.
        let observed=null;
        try{observed=read().goals.find(r=>r.id===goalId&&r.requestId===requestId&&r.mode==='review-only'&&r.goalHash===goalHash&&r.objective===objective);}catch{}
        if(!observed)throw Object.assign(Error('GOAL_REVIEW_RECEIPT_UNKNOWN'),{status:503});
        // Consent can expire after the write; that is an unknown delivery, not
        // a pre-dispatch refusal. Keep the durable row and withhold the receipt.
        try{checkReview(reviewerExpiresAt);}catch{throw Object.assign(Error('GOAL_REVIEW_RECEIPT_UNKNOWN'),{status:503});}
        return {goalId,requestId,goalHash,mode:'review-only',execution:'NOT_STARTED',admissionVerified:true,duplicate:Boolean(prior)};
      });
    },
    list() { try{const at=now();return retained(read().goals,at);}catch{return [];} },
  };
}

// Goals admitted (intake) or talked on (recent comment) that have no mission graph yet, as plan rows with the exact
// pickup cause. A graph always wins over its intake row; a stale comment never resurrects an old goal.
export function awaitingPlans(graphs = [], intake = [], comments = [], { now = Date.now(), since = 0, limit = 3 } = {}) {
  const keyOf = id => String(id).replace(/^goal:/, '');
  const have = new Set((Array.isArray(graphs) ? graphs : []).flatMap(g => [g?.id, g?.id && keyOf(g.id), g?.policy?.strategic_goal_id]).filter(Boolean));
  const rows = new Map();
  for (const r of Array.isArray(intake) ? intake : []) {
    if (!r?.id || have.has(r.id) || have.has(keyOf(r.id)) || rows.has(keyOf(r.id))) continue;
    const at = Date.parse(r.admittedAt); if (!Number.isFinite(at) || (since && at < since)) continue;
    rows.set(keyOf(r.id), { id: keyOf(r.id), title: r.title || 'Goal received', objective: r.objective || null, at, source: 'intake',reviewOnly:r.mode==='review-only' });
  }
  for (const c of Array.isArray(comments) ? comments : []) {
    const at = Date.parse(c?.at);
    if (!c?.graphId || have.has(c.graphId) || have.has(keyOf(c.graphId)) || rows.has(keyOf(c.graphId)) || !Number.isFinite(at)) continue;
    if (at < now - 7 * 86400_000 || (since && at < since)) continue;
    rows.set(keyOf(c.graphId), { id: keyOf(c.graphId), title: 'Goal received', objective: null, at, source: 'comment',reviewOnly:/^review-[a-f0-9]{64}$/.test(keyOf(c.graphId)) });
  }
  return [...rows.values()].sort((a,b)=>Number(Boolean(a.reviewOnly))-Number(Boolean(b.reviewOnly))||b.at-a.at).slice(0,limit).map(r => {
    const ageSeconds = Math.max(0, Math.floor((now - r.at) / 1000));
    return { id: r.id, title: r.title, objective: r.objective, intuition: r.objective, intuitionId: null,
      status: r.reviewOnly?'REVIEW_ONLY_NOT_DISPATCHED':'RECEIVED_NOT_VERIFIED', progress: { done: 0, total: 0 }, needsApproval: [], nodes: [], changes: [],
      comments: (Array.isArray(comments) ? comments : []).filter(c => c.graphId === r.id && !c.nodeKey),
      abilities: null, admittedAt: new Date(r.at).toISOString(),
      pickup: { state: r.reviewOnly?'REVIEW_ONLY_NOT_DISPATCHED':'AURA_PICKUP_PENDING', cause: r.reviewOnly?'REVIEW_ONLY_NO_EXECUTION':'NO_MISSION_GRAPH_YET', source: r.source, ageSeconds,
        stale: !r.reviewOnly&&ageSeconds > 600, next: r.reviewOnly?'Review-only intake; no mission or model was started.':'Aura has the goal; no mission graph exists yet. Nothing is verified.' } };
  });
}

// The Gameboard shows a limited number of goals. An order written on a goal is activity too: without it, a goal that
// agents still talk on falls outside the list and the operator never sees the order.
// since: when the operator started the board over. Older goals keep their history but are not listed.
export function goalsToShow(graphs, comments = [], limit = 10, since = 0) {
  const latest = new Map();
  for (const c of comments) {
    const at = Date.parse(c?.at);
    if (Number.isFinite(at) && at > (latest.get(c.graphId) || 0)) latest.set(c.graphId, at);
  }
  const activity = g => Math.max((Number(g?.updated_at) || 0) * 1000, latest.get(g?.id) || 0);
  return graphs.filter(g => !since || (Number(g?.created_at) || 0) * 1000 >= since)
    .sort((a, b) => Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE') || activity(b) - activity(a))
    .slice(0, limit);
}

// Canonical read model for every operator/client surface. The mission board wins
// over historical SEER graphs for the same goal. Never fabricate a graph from intake.
export function canonicalPlanRows({ graphs = [], boardMissions = [], intake = [], comments = [], since = 0, skills = [], language = 'en', available = null, planningState = _id => null } = {}) {
  const boardIds = new Set(boardMissions.map(m => String(m.id).replace(/^goal:/, '')));
  const merged = [...boardMissions, ...graphs.filter(g => !boardIds.has(String(g.id).replace(/^goal:/, '')) && !boardIds.has(g.policy?.strategic_goal_id))];
  const shown = goalsToShow(merged, comments, 10, since);
  // A finished goal outside the shown window is not waiting for a plan (2026-12-29: verified goals read as never picked up).
  const ended = merged.filter(m => ENDED_GOAL.has(m.status));
  const awaiting = awaitingPlans([...shown, ...ended], intake, comments, { since }).map(row => {
    // Why an accepted goal has no plan yet, from the planner's own last answer.
    const p = row.status === 'REVIEW_ONLY_NOT_DISPATCHED' ? null : planningState(row.id);
    if (!p?.error) return row;
    const stopped = p.state === 'STOPPED';
    return { ...row, pickup: { ...row.pickup, cause: stopped ? 'WAITING_OPERATOR' : 'PLANNER_RETRY',
      next: (stopped ? 'Aura could not plan the goal and has stopped trying: ' : 'Aura has the goal and tries to plan it again: ') + p.error } };
  });
  const pending=awaiting.filter(p=>p.status!=='REVIEW_ONLY_NOT_DISPATCHED'),reviews=awaiting.filter(p=>p.status==='REVIEW_ONLY_NOT_DISPATCHED');
  const actual=[...pending.map(p => ({ ...p, source: 'INTAKE' })), ...shown.slice(0, Math.max(0, 10 - pending.length)).map(g => {
    const isBoard = Array.isArray(g.moves);
    const id = isBoard ? String(g.id).replace(/^goal:/, '') : g.id;
    const options = { comments: comments.filter(c => isBoard ? canonicalBoardGoalId(c.graphId) === canonicalBoardGoalId(g.id) : c.graphId === id), skills, language, available };
    return { ...(isBoard ? boardMissionPlan(g, options) : planView(g, options)), source: isBoard ? 'AGENT_BOARD' : 'SEER_GRAPH' };
  })];
  return [...actual,...reviews.slice(0,Math.max(0,10-actual.length)).map(p=>({...p,source:'INTAKE'}))];
}

// Starting over is a mark in time, never a deletion, so the operator can take it back.
export function createBoardStart({ file, now = () => Date.now() }) {
  const read = () => { try { const at = JSON.parse(fs.readFileSync(file, 'utf8')).startedAt; return Number.isFinite(at) ? at : 0; } catch { return 0; } };
  const write = startedAt => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ startedAt }) + '\n'); fs.renameSync(tmp, file);
    return startedAt;
  };
  // Goals are stored in whole seconds; round up so a goal from the same second does not stay on the new board.
  return { read, start: () => write(Math.ceil((now() + 1) / 1000) * 1000), undo: () => write(0) };
}

const SETTLED_STEP = new Set(['VERIFIED', 'SUPERSEDED', 'CANCELLED', 'FAILED']);
const ENDED_GOAL = new Set(['VERIFIED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED']);

const STATUS = {
  sv: { BLOCKED: 'Väntar', READY: 'Redo', DISPATCHED: 'Startad', RUNNING: 'Pågår', VERIFIED: 'Klart', FAILED: 'Misslyckades', SUPERSEDED: 'Ersatt', CANCELLED: 'Avbruten' },
  en: { BLOCKED: 'Waiting', READY: 'Ready', DISPATCHED: 'Started', RUNNING: 'In progress', VERIFIED: 'Done', FAILED: 'Failed', SUPERSEDED: 'Replaced', CANCELLED: 'Cancelled' },
};

// Which of a step's needs Aura already has. `available` is what this installation can do right now: the tasks the
// operator has switched on, the installed skills, and whether a payment connection exists. Unknown means "ask".
export function needStatus(need, available = {}) {
  const tasks = available.tasks || new Set();
  const on = t => tasks.has(t);
  switch (need.kind) {
    case 'research': return on('web-fetch') ? 'have' : 'missing';
    case 'browser': return on('browser-click') || on('browser-survey-site') ? 'have' : 'missing';
    case 'code': return on('repo-write') || on('repo-edit') ? 'have' : 'missing';
    // A registered helper or an enabled task switch is not a verified helper execution.
    case 'helpers': return available.helpersVerified === true ? 'have' : 'missing';
    case 'skill': return (available.skills || new Set()).has(need.id) ? 'have' : 'missing';
    case 'payment': return available.payments ? 'approval' : 'missing';
    // A service connection is "had" only when an MCP tool for it is observed answering (reachable or verified);
    // one observed failing is missing even if it is registered. Nothing is read from the goal's wording.
    case 'api': {
      const view = available.observed;
      if (!view) return 'missing';
      const match = key => key.startsWith('mcp:') && (!need.id || key.toLowerCase().includes(String(need.id).toLowerCase()));
      if ((view.blocked || []).some(b => match(String(b.tool)))) return 'missing';
      return (view.usable || []).some(match) ? 'have' : 'missing';
    }
    case 'account': case 'publish': return 'approval';
    default: return 'missing';
  }
}

const GAP_TEXT = {
  sv: {
    research: 'att söka på webben (slå på webbsökning under Anslutningar)', browser: 'att styra webbläsaren (starta Chrome med JACO)',
    code: 'att skriva filer i projektet (slå på filskrivning)', skill: id => `en färdig metod (skill) för "${id}": med ditt godkännande kan jag skriva den utifrån det jag hittar på webben`,
    payment: 'en betalkoppling (till exempel Stripe), som bara du kan koppla in', api: 'en koppling till tjänsten steget nämner: säg vilken, så föreslår jag hur den kopplas in',
    helpers: 'en verifierad körväg för hjälpagenten (en registrering eller påslagen funktion räcker inte)',
  },
  en: {
    research: 'to search the web (turn on web search under Connections)', browser: 'to drive the browser (start Chrome with JACO)',
    code: 'to write files in the project (turn on file writing)', skill: id => `a ready method (skill) for "${id}": with your approval I can write it from what I find on the web`,
    payment: 'a payment connection (for example Stripe), which only you can connect', api: 'a connection to the service the step names: tell me which, and I suggest how to connect it',
    helpers: 'a verified helper execution path (registration or an enabled switch is not enough)',
  },
};

export function gapSummary(nodes, language = 'en') {
  const t = GAP_TEXT[language] || GAP_TEXT.en;
  const missing = new Map();
  for (const n of nodes) for (const need of n.needs) if (need.state === 'missing') {
    const key = need.kind === 'skill' ? `skill:${need.id}` : need.kind;
    if (!missing.has(key)) missing.set(key, typeof t[need.kind] === 'function' ? t[need.kind](need.id) : t[need.kind] || need.label);
  }
  if (!missing.size) return { missing: [], text: language === 'sv' ? 'Planens funktioner är aktiverade enligt inställningarna, men deras tillgänglighet verifieras vid körning. Jag frågar om ditt godkännande när det behövs.' : 'The plan features are enabled in settings, but availability is verified during execution. I ask for your approval when needed.' };
  const list = [...missing.values()];
  return { missing: list, text: (language === 'sv' ? 'Jag har gått igenom målet och mina förmågor. Det här saknar jag än: ' : 'I have studied the goal and my abilities. This is what I still lack: ') + list.join('; ') + '.' };
}

// Aura is the agent the operator sees; planning and execution are her capabilities. Plan text written while the
// internal services still had their own names says Aura instead, so the Gameboard never shows SEER or Nova.
export function productNames(text) {
  if (typeof text !== 'string') return text;
  return text.replace(/\b(?:SEER|Nova|ModelRelay)(?:'s)?\b(?:, (?:SEER|Nova|ModelRelay)\b)*/g, m => m.endsWith("'s") ? "Aura's" : 'Aura')
    .replace(/\bAura(, Aura)+\b/g, 'Aura').replace(/\bAura's (?:representation|presence) in Aura\b/g, "Aura's own state");
}

export function planView(graph, { comments = [], skills = [], language = 'en', available = null } = {}) {
  const words = STATUS[language] || STATUS.en;
  const intuition = typeof graph?.policy?.intuition_statement === 'string' && graph.policy.intuition_statement.trim()
    ? graph.policy.intuition_statement.slice(0, 1500)
    : graph.objective;
  // A cancelled goal is ended: a step that was still waiting or running when it was cancelled is shown as cancelled,
  // not as in progress. Steps that finished or were replaced keep their own status and evidence.
  const goalCancelled = graph?.status === 'CANCELLED';
  const stepStatus = n => goalCancelled && !SETTLED_STEP.has(n.status) ? 'CANCELLED' : n.status;
  const nodes = (graph.nodes || []).map(n => ({
    key: n.key, title: productNames(n.title), objective: productNames(n.objective), status: stepStatus(n), statusText: words[stepStatus(n)] || stepStatus(n),
    dependencies: n.dependencies || [], missionId: n.nova_mission_id || null, failure: productNames(n.failure_reason || null),
    // Evidence comes from Aura's persisted mission graph node record. It is never inferred
    // from text, capability registration, simulation, or an asserted status.
    evidenceRefs: Array.isArray(n.evidence_refs) ? n.evidence_refs.filter(x => typeof x === 'string').slice(0, 40) : [],
    updatedAt: n.updated_at ?? null,
    needs: needsFor(`${n.title}\n${n.objective}`, { skills, language }).map(need => ({ ...need, state: available ? needStatus(need, available) : null })),
    comments: comments.filter(c => c.nodeKey === n.key),
  }));
  const open = nodes.filter(n => !['VERIFIED', 'SUPERSEDED', 'CANCELLED'].includes(n.status));
  const done = nodes.filter(n => n.status === 'VERIFIED').length;
  const active = nodes.filter(n => !['SUPERSEDED', 'CANCELLED'].includes(n.status));
  return {
    ...(typeof graph.policy?.strategic_goal_id === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(graph.policy.strategic_goal_id)
      ? { strategicGoalId: graph.policy.strategic_goal_id } : {}),
    id: graph.id, title: productNames(graph.title), objective: productNames(graph.objective),
    intuition: productNames(intuition), intuitionId: graph?.policy?.intuition_id || null,
    status: graph.status,
    progress: { done, total: active.length },
    // Approvals are asked for the steps still ahead. A goal that has ended asks for nothing, and a finished step has
    // already had its approvals.
    needsApproval: ENDED_GOAL.has(graph.status) ? [] : [...new Map(open.flatMap(n => n.needs.filter(x => x.approval)).map(x => [x.kind, x])).values()],
    nodes,
    changes: (graph.replans || []).map(r => ({ at: Number.isFinite(r.created_at) ? new Date(r.created_at * 1000).toISOString() : null, reason: r.reason || null, replaced: r.failed_node_key || null, replacement: r.replacement_node_key || null })),
    comments: comments.filter(c => !c.nodeKey),
    // What Aura lacks for the steps still ahead, in her own words. Only computed when availability is known.
    abilities: available ? gapSummary(open, language) : null,
  };
}

// The planner writes missions to the runtime agent board (goal:<id> with moves), while older
// graphs live in SEER. The plan must read both, or a planned mission shows NO_MISSION_GRAPH_YET
// forever even though its graph exists and an executor may already hold a move.
const BOARD_STEP = { RESERVED: 'RUNNING', HELD: 'BLOCKED' };
// What the operator is actually being asked to decide, in the mission's own recorded
// words. An operator block without this is a stop nobody can act on: the plan showed
// WAITING_EXECUTOR_OPERATOR while the approval list stayed empty.
const operatorDecisionDetail = execution => {
  const reason = execution?.pendingOperatorAction?.reason;
  if (typeof reason === 'string' && reason.trim()) return reason.trim().slice(0, 300);
  if (execution?.spendApprovalPending) return 'an outgoing spend is waiting for approval';
  if (execution?.paused) return 'the mission is paused by the operator';
  return null;
};
// Join the actual Nova controller's state by the board's exact active assignment
// and mission-parent identifiers. This is read-only: it does not change a lease,
// transfer a pin, authorize retry, or infer execution from an agent's handoff.
export function withObservedBoardExecutors(view, getNovaMission, {now=Date.now()}={}) {
  const assignments = new Map((view?.assignments || []).filter(a=>['ACTIVE','INTERRUPTED'].includes(a.state) && a.agent==='computer:nova')
    .map(a=>[JSON.stringify([a.mission_id,a.move_key]),a]));
  return (view?.missions || []).map(mission=>({ ...mission, moves:(mission.moves || []).map(move=>{
    if (move.status!=='RESERVED') return move;
    const a=assignments.get(JSON.stringify([mission.id,move.key]));
    if (a?.state==='INTERRUPTED' && a.outcome!=='PLANNING_DEFERRED') return {...move,executorObservation:{kind:'BLOCKED',code:'NOVA_LEASE_RECONCILIATION_REQUIRED'}};
    const ref=/^nova:(mission-[A-Za-z0-9_.:-]+)$/.exec(String(a?.handoff?.executor_ref || ''))?.[1];
    const unobserved=()=>a?.state==='INTERRUPTED'?{...move,executorObservation:{kind:'BLOCKED',code:'NOVA_LEASE_RECONCILIATION_REQUIRED'}}:move;
    if (!ref) return unobserved();
    let execution; try { execution=getNovaMission(ref); } catch { return unobserved(); }
    const parent=execution?.metadata?.parent;
    if (execution?.id!==ref || parent?.graphId!==mission.id || parent?.nodeKey!==move.key) return unobserved();
    if(execution.status==='ACTIVE' && execution.phase==='READY') {
      if(execution.paused) return {...move,executorObservation:{kind:'OPERATOR',code:'NOVA_OPERATOR_PAUSED'}};
      const d=execution.planningDeferral;
      if(d?.waiting && /^[A-Z_]{1,80}$/.test(String(d.code))) return {...move,executorObservation:{kind:'DEFERRED',code:d.code}};
      if(a?.state==='INTERRUPTED') return unobserved();
      if(!execution.executionLeaseActive) return {...move,executorObservation:{kind:'QUEUED',code:'NOVA_EXECUTOR_QUEUED'}};
    }
    if(a?.state==='INTERRUPTED' && a.handoff?.planning_deferred_code==='WAITING_OPERATOR' && !execution.hasUncertainOutcome) return {...move,executorObservation:{kind:'OPERATOR',code:'NOVA_OPERATOR_DECISION_REQUIRED',detail:operatorDecisionDetail(execution)}};
    if(execution.status!=='BLOCKED') return move;
    const modelCode=String(execution.planningBlocker?.code || '');
    const executorObservation=execution.hasUncertainOutcome ? {kind:'BLOCKED',code:'NOVA_OUTCOME_UNKNOWN'}
      : execution.paused || execution.pendingOperatorAction || execution.spendApprovalPending ? {kind:'OPERATOR',code:'NOVA_OPERATOR_DECISION_REQUIRED',detail:operatorDecisionDetail(execution)}
      : /^(?:AURA_(?:MISSION_MODEL|MODEL|SELECTED_MODEL)_[A-Z0-9_]+|SIWC_[A-Z0-9_]+|PROVIDER_[A-Z0-9_]+|MODEL_[A-Z0-9_]+)$/.test(modelCode) ? {kind:'MODEL',code:modelCode}
      : {kind:'BLOCKED',code:'NOVA_EXECUTOR_BLOCKED'};
    return {...move,executorObservation};
  })}));
}

export function boardMissionPlan(mission, { comments = [], skills = [], language = 'en', available = null, now = Date.now() } = {}) {
  const words = STATUS[language] || STATUS.en;
  const id = String(mission.id || '').replace(/^goal:/, '');
  const nodes = (mission.moves || []).map(m => {
    const observed = m.status === 'RESERVED' ? m.executorObservation : null;
    const status = observed ? 'BLOCKED' : BOARD_STEP[m.status] || m.status;
    return { key: m.key, title: productNames(m.title), objective: productNames(m.objective), status,
      ...(observed ? { blocker: observed.code } : {}),
      statusText: words[status] || status, dependencies: m.dependencies || [], missionId: mission.id,
      failure: productNames(m.failure_reason || null),
      evidenceRefs: Array.isArray(m.evidence_refs) ? m.evidence_refs.filter(x => typeof x === 'string').slice(0, 40) : [],
      updatedAt: m.updated_at ?? null,
      needs: needsFor(`${m.title}\n${m.objective}`, { skills, language }).map(need => ({ ...need, state: available ? needStatus(need, available) : null })),
      comments: comments.filter(c => c.nodeKey === m.key) };
  });
  const open = nodes.filter(n => !['VERIFIED', 'SUPERSEDED', 'CANCELLED'].includes(n.status));
  const active = nodes.filter(n => !['SUPERSEDED', 'CANCELLED'].includes(n.status));
  const moves = mission.moves || [];
  const held = moves.some(m => m.status === 'HELD');
  const running = nodes.some(n => n.status === 'RUNNING');
  const executorBlock = moves.find(m=>m.status==='RESERVED' && m.executorObservation)?.executorObservation || null;
  // A step blocked on the operator is exactly one visible decision, naming what it
  // concerns. Before this, an executor-blocked step populated nothing here, so the
  // harness surface showed an empty waitingForApproval for a stop that required a
  // decision only the operator can make.
  const operatorApproval = mission.status === 'ACTIVE' && executorBlock?.kind === 'OPERATOR'
    ? [{ kind: 'operator', label: (language === 'sv' ? 'Ditt beslut: ' : 'Your decision: ') + (executorBlock.detail || 'an executor step is waiting for the operator') }]
    : mission.status === 'ACTIVE' && held ? [{ kind: 'operator', label: language === 'sv' ? 'Ditt godkännande' : 'Your approval' }] : [];
  const ready = moves.some(m => m.status === 'READY');
  // Age is time since the oldest observed move in this state, not the age of
  // the current poll or proof that a reserved executor's lease is stale.
  const ageFor = status => {
    const timestamps = moves.filter(m => m.status === status).map(m => m.updated_at)
      .filter(t => Number.isSafeInteger(t) && t > 0 && t * 1000 <= now);
    return timestamps.length ? Math.floor((now - Math.min(...timestamps) * 1000) / 1000) : null;
  };
  const ageSeconds = running || executorBlock ? ageFor('RESERVED') : held ? ageFor('HELD') : ready ? ageFor('READY') : null;
  // The planner's part of the goal: a new plan for a failed step, or the check that the finished steps meet the goal.
  const p = mission.pursuit, live = moves.filter(m => m.status !== 'SUPERSEDED');
  const failedMove = live.find(m => m.status === 'FAILED');
  const checking = mission.status === 'ACTIVE' && mission.goal_check === 'PENDING' && live.length > 0 && live.every(m => m.status === 'VERIFIED');
  const planner = !running && !executorBlock && (mission.status === 'NEEDS_REPLAN' || checking) && !ready
    ? p?.state === 'STOPPED'
      ? { state: 'AURA_PICKUP_PENDING', cause: 'WAITING_OPERATOR', ageSeconds: null, stale: null,
        next: (checking ? 'All steps are verified, but the goal itself is not confirmed: ' : 'A step failed and Aura has no further plan: ') + (p.error || 'unknown') + '. Try the step again, confirm the goal or end it.' }
      : { state: 'AURA_PICKUP_PENDING', cause: checking ? 'VERIFYING_GOAL' : 'REPLANNING', ageSeconds: failedMove ? ageFor('FAILED') : null, stale: null,
        next: (checking ? 'All steps are verified. Aura checks them against the goal.' : 'Aura makes a new plan for the failed step.') + (p?.error ? ' Last attempt: ' + p.error : '') }
    : null;
  const pickup = mission.paused_at && ['ACTIVE', 'NEEDS_REPLAN'].includes(mission.status)
    ? { state: 'AURA_PICKUP_PENDING', cause: 'OPERATOR_PAUSED', ageSeconds: null, stale: null, next: 'The operator paused this goal. Nothing new starts until it is resumed.' }
    : planner ? planner : mission.status !== 'ACTIVE' ? null
    : running ? { state: 'AURA_PICKED_UP', cause: 'MOVE_RESERVED', ageSeconds, stale: null, next: 'Aura has the mission graph and an executor holds a move.' }
    : executorBlock ? { state:'AURA_PICKED_UP', cause:executorBlock.kind==='MODEL' ? 'WAITING_MODEL' : executorBlock.kind==='OPERATOR' ? 'WAITING_EXECUTOR_OPERATOR' : executorBlock.kind==='DEFERRED' ? 'WAITING_PLANNING_RECOVERY' : executorBlock.kind==='QUEUED' ? 'WAITING_EXECUTOR' : 'EXECUTOR_BLOCKED',
      ageSeconds, stale:null, next:(executorBlock.kind==='DEFERRED' ? 'Reserved executor deferred planning: ' : executorBlock.kind==='QUEUED' ? 'Reserved move has no execution observed: ' : 'Reserved executor is blocked: ')+executorBlock.code+'. Preserve the assignment; do not retry an uncertain action.' }
    : held ? { state: 'AURA_PICKUP_PENDING', cause: 'WAITING_OPERATOR_APPROVAL', ageSeconds, stale: null, next: 'Mission graph exists; a move waits for the operator.' }
    : ready ? { state: 'AURA_PICKUP_PENDING', cause: 'QUEUED_FOR_EXECUTOR', ageSeconds, stale: ageSeconds === null ? null : ageSeconds > 600, next: 'Mission graph exists; waiting for an executor to take the next move.' }
    : { state: 'AURA_PICKUP_PENDING', cause: 'NO_READY_MOVE', ageSeconds: null, stale: null, next: 'No ready move observed; inspect blockers and dependencies before retrying.' };
  return { strategicGoalId: id, id, title: productNames(mission.title), objective: productNames(mission.objective),
    ...(mission.paused_at ? { pausedAt: new Date(mission.paused_at * 1000).toISOString() } : {}),
    intuition: productNames(mission.intuition || mission.objective), intuitionId: null, status: mission.status,
    progress: { done: nodes.filter(n => n.status === 'VERIFIED').length, total: active.length },
    needsApproval: operatorApproval,
    nodes, changes: (mission.replans || []).map(r => ({ at: Number.isFinite(r.created_at) ? new Date(r.created_at * 1000).toISOString() : null, reason: productNames(r.reason || null), replaced: r.failed_key || null, replacement: r.new_keys?.join(', ') || null })),
    ...(mission.goal_check ? { goalCheck: { state: mission.goal_check, reason: productNames(mission.goal_check_reason || null) } } : {}), comments: comments.filter(c => !c.nodeKey),
    abilities: available ? gapSummary(open, language) : null,
    ...(pickup ? { pickup } : {}) };
}
