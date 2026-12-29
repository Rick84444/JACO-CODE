// Nova as one agent on the runtime Gameboard. On its own schedule it activates like any other
// agent (`computer:nova`): resume its lease, take over an interrupted move, or reserve the next
// move. It runs that move as one Nova mission and reports the mission's durable outcome back to
// the board. It never plans and never decides what is worth doing; the board does.
//
// Outcomes fail closed: an uncertain or missing Nova outcome is reported as a failure for
// replanning, never silently retried, and a move is verified only with Nova's verified receipts.

const AGENT = 'computer:nova';
const asArray = value => Array.isArray(value) ? value : [];
// `acceptance` stays: a Nova coding contract requires its acceptance criteria.
const BOARD_ONLY_KEYS = new Set(['required_capabilities', 'consequence', 'external_spend', 'project_root', 'allowed_tasks']);
const LIVE_STATES = new Set(['ACTIVE', 'INTERRUPTED']);
const ENDED_STATES = new Set(['CLOSED', 'ABANDONED']);
const matchesMove = (mission, graphId, key) =>
  mission?.metadata?.parent?.graphId === graphId && mission?.metadata?.parent?.nodeKey === key;

/** Split a move contract into the Nova coding contract and the project root it runs in. */
export function novaSpecForMove(blueprint) {
  const { assignment } = blueprint;
  const contract = assignment.contract || {};
  const coding = Object.fromEntries(Object.entries(contract).filter(([key]) => !BOARD_ONLY_KEYS.has(key)));
  return {
    goal: assignment.move.objective,
    idempotencyKey: `gameboard:${assignment.id}`,
    source: 'gameboard',
    contract: coding.schema ? coding : null,
    projectRoot: typeof contract.project_root === 'string' ? contract.project_root : null,
    // An operator restriction (read only, no network) travels with the move into Nova.
    ...(Array.isArray(contract.allowed_tasks) ? { allowedTasks: contract.allowed_tasks.map(String) } : {}),
    parent: {
      graphId: assignment.mission.id, nodeKey: assignment.move.key, mainGoal: blueprint.objective,
      dependencies: asArray(assignment.dependencies).map(dep => dep.key),
      ...(blueprint.intuition ? { intuitionStatement: String(blueprint.intuition) } : {}),
    },
  };
}

/** What the board should do with a Nova mission's current state. */
export function classifyNovaMission(mission) {
  const status = String(mission?.status || '').toUpperCase();
  const receipts = asArray(mission?.receipts);
  const uncertain = mission?.hasUncertainOutcome || mission?.phase === 'INTERRUPTED'
    || receipts.some(r => r?.outcomeUnknown === true || (r?.ok === true && r?.verified !== true));
  if (status === 'CANCELLED') return { action: 'fail', reason: 'NOVA_MISSION_CANCELLED' };
  if (uncertain) return { action: 'fail', reason: 'NOVA_OUTCOME_UNKNOWN_NOT_RETRIED' };
  if (status === 'DONE') {
    const refs = asArray(mission.verifiedEvidenceRefs);
    if (mission.contract && mission.contractStatus?.machineVerified !== true) return { action: 'fail', reason: 'NOVA_CONTRACT_NOT_MACHINE_VERIFIED' };
    if (!refs.length) return { action: 'fail', reason: 'NOVA_VERIFIED_EVIDENCE_MISSING' };
    return { action: 'submit', evidence_refs: refs };
  }
  if (status==='ACTIVE' && mission.phase==='READY') {
    if(mission.paused) return {action:'wait',summary:'Nova is paused by the operator'};
    const d=mission.planningDeferral;
    if(d?.waiting) return { action:'wait',summary:'Nova waits for planning recovery: '+d.code };
    return {action:'wait',summary:'Nova is queued; no execution observed'};
  }
  if (status === 'BLOCKED') {
    if (mission.paused || mission.pendingOperatorAction || mission.spendApprovalPending) return { action: 'wait', summary: 'Nova waits for an operator decision' };
    if (mission.replanRequest) return { action: 'fail', reason: `NOVA_REPLAN_REQUEST:${JSON.stringify(mission.replanRequest).slice(0, 1500)}` };
    const known = receipts.filter(r => r?.ok === false && r?.outcomeUnknown !== true);
    if (known.length && Number(mission.failures || 0) >= Number(mission.contract?.budget?.max_failures || 3)) {
      const latest = receipts.at(-1);
      return { action: 'fail', reason: `NOVA_KNOWN_FAILURE:${String(latest?.error || latest?.result?.error || 'budget exhausted').slice(0, 500)}`,
        evidence_refs: known.slice(-3).map(r => `nova:${mission.id}:known-failure:${r.actionId || r.at || 'failed'}`) };
    }
    if (mission.planningBlocker?.code) return { action: 'wait', summary: 'Nova is blocked: ' + mission.planningBlocker.code + '. Waiting for safe model recovery.' };
    return { action: 'wait', summary: 'Nova is blocked; waiting for safe recovery' };
  }
  return { action: 'wait', summary: status === 'AWAITING_VERIFICATION' ? 'Nova is verifying the result' : 'Nova is working' };
}


// An observation of the existing scheduler, not an execution or authority receipt.
// Never copy a mission ID, lease, payload, or exception text into this status.
const IDLE_REASONS = new Set(['NO_EXECUTABLE_MOVE','WAITING_ON_OPERATOR_APPROVAL','WAITING_PLANNING_RECOVERY','WAITING_FOR_CAPABLE_EXECUTOR']);
function tickObservation(result, at) {
  if (result?.idle) return {state:'IDLE',reason:IDLE_REASONS.has(result.idle)?result.idle:'IDLE_REASON_UNOBSERVED',observedAt:at};
  if (result?.failed) return {state:'FAILED',reason:'BOARD_HANDOFF_FAILED',observedAt:at};
  for (const [key,state] of [['started','STARTED'],['waiting','WAITING'],['deferred','DEFERRED'],['verified','VERIFIED']])
    if (result?.[key]) return {state,reason:null,observedAt:at};
  return {state:'FAILED',reason:'TICK_RESULT_UNOBSERVED',observedAt:at};
}

/**
 * @param {{ board: any, novaMissions: any, capabilities?: string[], onEvent?: (event: any) => void, now?: () => number, enabled?: boolean }} options
 */
export function createNovaBoardAgent({ board, novaMissions, capabilities = ['nova'], onEvent = () => {}, now = Date.now, enabled = true }) {
  let running = false;
  let lastTick = {state:enabled?'NEVER_RUN':'DISABLED',reason:null,observedAt:null};
  const report = event => { try { onEvent(event); } catch { /* reporting never changes the board */ } };

  /** Cancel Nova missions whose board assignment ended (mission cancelled, move closed, lease abandoned). */
  function reconcileEnded() {
    const assignments = (board.view().assignments || []).filter(a => a.agent === AGENT);
    const ref = a => String(a.handoff?.executor_ref || '').replace(/^nova:/, '')
      || novaMissions.findBoardAssignment?.(a.id, a.mission_id, a.move_key) || '';
    const live = new Set(assignments.filter(a => LIVE_STATES.has(a.state)).map(ref).filter(Boolean));
    const cancelled = [];
    for (const a of assignments) {
      const missionId = ref(a);
      if (!missionId || !ENDED_STATES.has(a.state) || live.has(missionId)) continue;
      try {
        const before = novaMissions.get(missionId);
        if (!matchesMove(before, a.mission_id, a.move_key)) {
          report({ type: 'nova_agent.binding_mismatch', assignmentId: a.id, novaMissionId: missionId });
          continue;
        }
        const after = novaMissions.requestCancel(missionId, `Gameboard assignment ${a.id} ended: ${a.outcome || a.state}`);
        if (after?.status !== before?.status) { cancelled.push(missionId); report({ type: 'nova_agent.cancelled', assignmentId: a.id, novaMissionId: missionId }); }
      } catch (error) {
        if (String(error?.message) !== 'NOVA_MISSION_NOT_FOUND') report({ type: 'nova_agent.cancel_failed', assignmentId: a.id, novaMissionId: missionId, error: String(error?.message || error) });
      }
    }
    return cancelled;
  }

  async function runTick() {
    if (running) return { skipped: 'in_flight' };
    running = true;
    try {
      reconcileEnded();
      const blueprint = board.activate({ agent: AGENT, trigger: 'scheduled', capabilities });
      if (blueprint.assignment.mode === 'idle') return { idle: blueprint.assignment.reason };
      const { id } = blueprint.assignment;
      const token = blueprint.lease.token;
      let missionId = String(blueprint.assignment.handoff?.executor_ref || '').replace(/^nova:/, '') || null;
      if (!missionId) {
        // Read the original durable creation before going through create's current
        // capability/model gates. A lost handoff is never a new creation request.
        const existingId = novaMissions.findBoardAssignment?.(id, blueprint.assignment.mission.id, blueprint.assignment.move.key);
        if (existingId) {
          const existing = novaMissions.get(existingId);
          if (!matchesMove(existing, blueprint.assignment.mission.id, blueprint.assignment.move.key)) {
            board.fail(id, { token, reason: 'NOVA_BINDING_IDENTITY_MISMATCH' });
            return { failed: 'NOVA_BINDING_IDENTITY_MISMATCH' };
          }
          missionId = String(existingId);
          board.heartbeat(id, { token, handoff: { executor_ref: 'nova:'+missionId, summary: 'Recovered existing durable Nova mission' } });
          report({ type: 'nova_agent.recovered', assignmentId: id, novaMissionId: missionId });
        }
      }
      if (!missionId) {
        const created = novaMissions.create(novaSpecForMove(blueprint));
        missionId = String(created.id);
        if (!matchesMove(created, blueprint.assignment.mission.id, blueprint.assignment.move.key)) {
          board.fail(id, { token, reason: 'NOVA_BINDING_IDENTITY_MISMATCH' });
          return { failed: 'NOVA_BINDING_IDENTITY_MISMATCH' };
        }
        board.heartbeat(id, { token, handoff: { executor_ref: `nova:${missionId}`, summary: 'Nova mission started' } });
        report({ type: 'nova_agent.started', assignmentId: id, missionId: blueprint.assignment.mission.id, key: blueprint.assignment.move.key, novaMissionId: missionId });
        return { started: missionId };
      }
      let mission;
      try { mission = novaMissions.get(missionId); }
      catch (error) {
        if (String(error?.message) !== 'NOVA_MISSION_NOT_FOUND') throw error;
        board.fail(id, { token, reason: 'NOVA_BINDING_MISSING_OUTCOME_UNKNOWN' });
        return { failed: 'NOVA_BINDING_MISSING_OUTCOME_UNKNOWN' };
      }
      if (!matchesMove(mission, blueprint.assignment.mission.id, blueprint.assignment.move.key)) {
        board.fail(id, { token, reason: 'NOVA_BINDING_IDENTITY_MISMATCH' });
        report({ type: 'nova_agent.binding_mismatch', assignmentId: id, novaMissionId: missionId });
        return { failed: 'NOVA_BINDING_IDENTITY_MISMATCH' };
      }
      const d=mission.planningDeferral;
      if(d?.waiting && d.boardOwned && mission.status==='ACTIVE' && mission.phase==='READY' &&
         !mission.executionLeaseActive && !mission.activeTask && !mission.hasUncertainOutcome && !mission.cancelRequested &&
         !mission.pendingOperatorAction && !mission.spendApprovalPending && !mission.replanRequest) {
        if(mission.paused) {
          // A paused, already-deferred mission retains the controller fence.
          // Never resume it for the operator; leave other independent moves eligible.
          const retryAt=Math.max(d.retryAt,now()+120000);
          board.deferNovaAssignment(id,{token,retryAt,code:'OPERATOR_PAUSED'});
          return {deferred:missionId,retryAt};
        }
        if(d.retryAt>now()) {
          board.deferNovaAssignment(id,{token,retryAt:d.retryAt,code:d.code});
          report({type:'nova_agent.planning_deferred',assignmentId:id,novaMissionId:missionId,reason:d.code});
          return {deferred:missionId,retryAt:d.retryAt};
        }
        // Verify the exact original durable creation before permitting recovery.
        // Old same-agent takeovers may have a different lease ID; the current
        // live lease and all ancestry hops must match the persisted binding.
        const graphId=blueprint.assignment.mission.id,moveKey=blueprint.assignment.move.key;
        const matchesCreation=assignmentId=>novaMissions.findBoardAssignment?.(assignmentId,graphId,moveKey)===missionId;
        const creationId=matchesCreation(id)?id:(board.novaBindingLineage?.(id,{token,executorRef:'nova:'+missionId})||[]).find(matchesCreation);
        const exhausted=['max_steps','max_tool_calls','max_duration_ms'].some(key=>Number.isFinite(mission.remainingBudget?.[key])&&mission.remainingBudget[key]<=0);
        // Never implicitly reset the old contract's budget or resume an
        // unconfirmed creation. The controller's durable deferral stays fenced.
        if(creationId&&!exhausted)novaMissions.resumePlanningDeferral(missionId,{sequence:d.sequence,assignmentId:creationId,graphId,moveKey});
        mission=novaMissions.get(missionId);
        if(mission.planningDeferral?.waiting && mission.planningDeferral.sequence===d.sequence &&
           !mission.executionLeaseActive && !mission.activeTask && !mission.hasUncertainOutcome && !mission.cancelRequested &&
           !mission.pendingOperatorAction && !mission.spendApprovalPending && !mission.replanRequest) {
          const retryAt=now()+120000;
          board.deferNovaAssignment(id,{token,retryAt,code:d.code});
          report({type:'nova_agent.planning_deferred',assignmentId:id,novaMissionId:missionId,
            reason:exhausted?'CODING_CONTRACT_BUDGET_EXHAUSTED':!creationId?'NOVA_DEFERRAL_BINDING_UNCONFIRMED':d.code});
          return {deferred:missionId,retryAt};
        }
      }
      const next = classifyNovaMission(mission);
      if (next.action === 'submit') {
        board.submit(id, { token, verified: true, evidence_refs: next.evidence_refs, handoff: { summary: 'Verified by Nova' } });
        report({ type: 'nova_agent.verified', assignmentId: id, novaMissionId: missionId });
        return { verified: missionId };
      }
      if (next.action === 'fail') {
        board.fail(id, { token, reason: next.reason, evidence_refs: next.evidence_refs || [] });
        report({ type: 'nova_agent.failed', assignmentId: id, novaMissionId: missionId, reason: next.reason });
        return { failed: next.reason };
      }
      if (next.action==='wait' && mission.planningBlocker?.code==='AURA_MISSION_MODEL_CHANGED') {
        const retryAt=novaMissions.parkBoardModelMismatch?.(missionId,{assignmentId:id,graphId:blueprint.assignment.mission.id,moveKey:blueprint.assignment.move.key});
        if (Number.isSafeInteger(retryAt) && retryAt>now()) {
          board.deferNovaAssignment(id,{token,retryAt,code:'AURA_MISSION_MODEL_CHANGED'});
          report({type:'nova_agent.planning_deferred',assignmentId:id,novaMissionId:missionId,reason:'AURA_MISSION_MODEL_CHANGED'});
          return {deferred:missionId,retryAt};
        }
      }
      board.heartbeat(id, { token, handoff: { summary: next.summary } });
      return { waiting: missionId };
    } finally {
      running = false;
    }
  }

  async function tick() {
    if (running) return {skipped:'in_flight'};
    try { const result=await runTick(); lastTick=tickObservation(result,now()); return result; }
    catch (error) { lastTick={state:'FAILED',reason:'TICK_EXCEPTION',observedAt:now()}; throw error; }
  }
  return { tick, agent: AGENT, status:()=>({...lastTick}) };
}
