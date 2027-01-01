// Keeps an operator goal moving until it is met. The planner (SEER) decides the steps and the Gameboard owns them;
// this only notices that a goal needs the planner again and carries the answer back:
//   - an accepted goal that has no plan yet, because the first planning call failed
//   - a step that failed and has to be replaced by another way to reach the same goal
//   - a goal whose steps are all verified, which has to be compared with what the operator asked for
// What is due, how often it was tried and why it failed is stored on the board, so a restart changes nothing.
// Calls are bounded. When a bound is reached, or the operator ended the step, the goal waits for the operator.
import { MAX_REPLANS } from './scheduledAgentBoard.mjs';

const BACKOFF_SECONDS = [60, 120, 240, 480, 900];
const MAX_OUTAGE_ATTEMPTS = 40; // no provider answered: about nine hours
const MAX_ANSWER_ATTEMPTS = 5;  // the planner answered, but not with a usable plan
const OUTAGE = /UNAVAILABLE|ALL_PROVIDERS_FAILED|NO_PLANNER|RATE_LIMIT|LIMITED|TIMEOUT|TIMED OUT|FETCH FAILED|ABORTED|ECONN|ENOTFOUND|\b(?:429|50[02347])\b/i;
const GOAL_ENDED = /PLAN_GOAL_NOT_ACTIVE/;
const OPERATOR_ENDED = /^NOVA_MISSION_CANCELLED/;
const OUTCOME_UNKNOWN = /OUTCOME_UNKNOWN|BINDING_IDENTITY_MISMATCH/;

/**
 * @param {{ board: any, plan: (goalId: string) => Promise<any>, revise: (input: any) => Promise<any>,
 *   observationTasks?: string[], now?: () => number, onEvent?: (event: any) => void }} options
 */
export function createGoalPursuit({ board, plan, revise, observationTasks = [], now = Date.now, onEvent = () => {} }) {
  const planning = new Map();
  let busy = false;
  const seconds = () => Math.floor(now() / 1000);
  const report = event => { try { onEvent(event); } catch { /* reporting never changes the goal */ } };
  const stop = (missionId, attempts, error) => {
    board.setPursuit(missionId, { state: 'STOPPED', attempts, next_at: 0, error });
    report({ type: 'goal.waiting_operator', missionId, reason: error });
  };
  const failed = (missionId, state, previous, error) => {
    const message = String(error?.message || error).slice(0, 400), attempts = (previous?.attempts || 0) + 1;
    if (GOAL_ENDED.test(message) || attempts >= (OUTAGE.test(message) ? MAX_OUTAGE_ATTEMPTS : MAX_ANSWER_ATTEMPTS)) return stop(missionId, attempts, message);
    board.setPursuit(missionId, { state, attempts, next_at: seconds() + BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1], error: message });
    report({ type: 'goal.planner_retry', missionId, reason: message });
  };

  /** Plan an accepted goal onto the board. The wish to plan it is stored before the planner is asked. */
  function planGoal(goalId) {
    const missionId = `goal:${goalId}`;
    if (planning.has(missionId)) return planning.get(missionId);
    const existing = board.mission(missionId);
    if (existing) return Promise.resolve(existing);
    // A direct request (the operator's) starts the attempts over; the loop below keeps counting.
    const stored = board.pursuit(missionId), previous = stored?.state === 'PLAN' ? stored : null;
    board.setPursuit(missionId, { state: 'PLAN', attempts: previous?.attempts || 0, next_at: seconds() + BACKOFF_SECONDS[0], error: previous?.error });
    const run = (async () => {
      try {
        const drawn = await plan(goalId);
        const mission = board.createMission({ id: missionId, title: drawn.title, objective: drawn.objective, intuition: drawn.intuition,
          source: 'seer-planner', moves: drawn.moves, operatorRequested: true, verifyGoal: true });
        board.setPursuit(missionId, null);
        report({ type: 'goal.planned', missionId, moves: drawn.moves.length, title: drawn.title });
        return mission;
      } catch (error) { failed(missionId, 'PLAN', previous, error); throw error; }
      finally { planning.delete(missionId); }
    })();
    planning.set(missionId, run);
    return run;
  }

  // After an unknown outcome nothing is done again before it is known what happened. This needs no model.
  const observeFirst = move => [
    { key: 'observe', title: `Check what happened: ${move.title}`.slice(0, 300), observeOnly: true, observationTasks,
      objective: `Find out what actually happened in the step "${move.title}". Only read and observe: change nothing and repeat nothing. Report which parts of its result exist and which do not. The step was: ${move.objective}` },
    { key: 'finish', title: `Finish: ${move.title}`.slice(0, 300), dependencies: ['observe'],
      objective: `${move.objective}\n\nAn earlier attempt ended with an unknown outcome. Use the verified observation of what exists and do only what is missing. Never repeat what is already done.` },
  ];

  async function pursue(item) {
    const { missionId, mission, failed: move } = item, replans = mission.replans.length;
    if (move && OPERATOR_ENDED.test(move.failure_reason || '')) return stop(missionId, 0, 'OPERATOR_ENDED_STEP');
    if (replans >= MAX_REPLANS && move) return stop(missionId, 0, 'REPLAN_LIMIT_REACHED');
    if (move && OUTCOME_UNKNOWN.test(move.failure_reason || '')) {
      board.replanMove(missionId, { failedKey: move.key, steps: observeFirst(move), reason: 'The outcome of the step is unknown: observe it first, then do only what is missing' });
    } else if (move && move.proposed_steps.length > 1) {
      // The executor saw the work and split it itself; its parts run one after another.
      board.replanMove(missionId, { failedKey: move.key, reason: `Split into ${move.proposed_steps.length} parts by the executor`,
        steps: move.proposed_steps.map((s, i) => ({ ...s, key: `p${i}`, dependencies: i ? [`p${i - 1}`] : [] })) });
    } else {
      const answer = await revise({ goal_id: missionId.replace(/^goal:/, ''), title: mission.title, objective: mission.objective, intuition: mission.intuition || mission.objective,
        moves: mission.moves.filter(m => m.status !== 'SUPERSEDED').map(m => ({ key: m.key, title: m.title, objective: m.objective, status: m.status, dependencies: m.dependencies,
          result: m.result, evidence: m.evidence_refs.length })),
        failed: move ? { key: move.key, title: move.title, objective: move.objective, reason: move.failure_reason } : null,
        earlier: mission.replans.map(r => r.reason) });
      const steps = Array.isArray(answer?.steps) ? answer.steps : [];
      if (!move && answer?.goal_met === true) { board.confirmGoal(missionId, { reason: answer.reason }); report({ type: 'goal.met', missionId, reason: answer.reason }); return; }
      if (!steps.length) throw new Error('PLANNER_GAVE_NO_STEPS');
      if (replans >= MAX_REPLANS) return stop(missionId, 0, 'REPLAN_LIMIT_REACHED');
      board.replanMove(missionId, { failedKey: move?.key ?? null, steps, reason: answer.reason });
    }
    report({ type: 'goal.replanned', missionId, key: move?.key ?? null });
  }

  /** Take the most urgent goal that is due. One planner call at a time. */
  async function tick() {
    if (busy) return { skipped: 'in_flight' };
    busy = true;
    try {
      const item = board.pursuitQueue().find(x => x.pursuit?.state !== 'STOPPED' && !planning.has(x.missionId) && (x.pursuit?.next_at || 0) <= seconds());
      if (!item) return { idle: true };
      if (item.kind === 'plan') await planGoal(item.missionId.replace(/^goal:/, '')).catch(() => { /* recorded with its next attempt */ });
      else try { await pursue(item); } catch (error) { failed(item.missionId, item.kind === 'check' ? 'CHECK' : 'REPLAN', item.pursuit, error); }
      return { handled: item.missionId, kind: item.kind };
    } finally { busy = false; }
  }

  return { planGoal, tick };
}
