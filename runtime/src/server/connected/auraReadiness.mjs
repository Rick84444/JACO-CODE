// Whether Aura can plan (SEER) and act (Nova) right now, observed rather than assumed.
// Read by jaco_eyes_hands through the link workspace and by Aura before it accepts a goal.

import { seerAnswers, seerUrlFrom } from '../seer/seerHost.mjs';

const LIVE = new Set(['READY', 'AVAILABLE', 'BUSY']);
const clip = (value, n) => String(value ?? '').slice(0, n);

export const executorNames = (env = process.env) =>
  env.JACO_EXECUTOR === 'desktop-agentos' ? ['Desktop AgentOS'] : ['Nova', 'Aura'];

// Nova as Workplace sees it: an agent with one of the executor names and a live session.
export async function novaExecutorStatus({ env = process.env, fetchImpl = fetch, timeoutMs = 2500 } = {}) {
  const base = String(env.JACO_WORKPLACE_URL || 'http://127.0.0.1:2995').replace(/\/+$/, '');
  const headers = env.JACO_WORKPLACE_TOKEN ? { Authorization: `Bearer ${env.JACO_WORKPLACE_TOKEN}` } : {};
  try {
    const response = await fetchImpl(`${base}/v1/agents`, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return { state: 'UNAVAILABLE', error: `WORKPLACE_HTTP_${response.status}` };
    const payload = await response.json();
    const names = executorNames(env);
    const agents = (Array.isArray(payload?.agents) ? payload.agents : [])
      .filter(agent => names.includes(String(agent?.requestedName || agent?.name || '')));
    if (!agents.length) return { state: 'UNAVAILABLE', error: 'NOVA_NOT_REGISTERED' };
    const sessions = agents.flatMap(agent => (Array.isArray(agent.sessions) ? agent.sessions : []).map(s => String(s?.status || '')));
    const live = sessions.filter(s => LIVE.has(s));
    if (!live.length) return { state: 'UNAVAILABLE', error: 'NOVA_NO_LIVE_SESSION', agent: clip(agents[0].requestedName, 40) };
    return { state: live.includes('READY') || live.includes('AVAILABLE') ? 'READY' : 'BUSY',
      agent: clip(agents[0].requestedName, 40), liveSessions: live.length };
  } catch (error) {
    return { state: 'UNAVAILABLE', error: error?.name === 'TimeoutError' ? 'WORKPLACE_TIMEOUT' : 'WORKPLACE_UNREACHABLE' };
  }
}

// SEER: the runtime's own host when it has one, otherwise whatever answers on SEER_URL.
export async function plannerStatus({ seerHost = null, env = process.env, fetchImpl = fetch } = {}) {
  if (seerHost) {
    const s = seerHost.status();
    return { state: s.state, ownership: s.ownership, restarts: s.restarts,
      ...(s.lastExit ? { lastExit: clip(s.lastExit.reason ?? s.lastExit.code ?? s.lastExit, 80) } : {}) };
  }
  return await seerAnswers(seerUrlFrom(env), fetchImpl)
    ? { state: 'READY', ownership: 'external' }
    : { state: 'UNAVAILABLE', error: 'SEER_NOT_ANSWERING' };
}

// One verdict a chat or Aura can act on before sending a goal.
export async function auraReadiness(options = {}) {
  const [planner, executor] = await Promise.all([plannerStatus(options), novaExecutorStatus(options)]);
  const canPlan = planner.state === 'READY';
  const canAct = executor.state === 'READY' || executor.state === 'BUSY';
  return { canPlan, canAct, goals: canPlan && canAct ? 'ACCEPTING' : canPlan ? 'PLAN_ONLY' : 'UNAVAILABLE', planner, executor };
}
