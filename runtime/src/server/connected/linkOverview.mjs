// What the web Work view needs on top of the plan: which missions can be paused or resumed, what the team is
// doing, and money that came in. A bounded projection of the sources the desktop Gameboard already reads.
// A source that could not be read is null, never an empty list or 0.
export const LINK_OVERVIEW_SCHEMA = 'jaco.link-overview/v1';
const LIVE = new Set(['ACTIVE', 'BLOCKED', 'AWAITING_VERIFICATION']);
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';

export function linkOverview({ missions = null, team = null, money = null } = {}) {
  return {
    success: true,
    schema: LINK_OVERVIEW_SCHEMA,
    missions: missions && missions.filter(m => LIVE.has(m?.status)).slice(0, 20).map(m => ({
      id: text(m.id, 160), goal: text(m.goal || m.title, 260), status: m.status,
      paused: Boolean(m.paused), cancelRequested: m.cancelRequested === true,
      ...(typeof m.phase==='string'?{phase:text(m.phase,40)}:{}),
      ...(m.planningDeferral?.waiting && /^[A-Z_]{1,80}$/.test(String(m.planningDeferral.code)) ? {planningDeferral:{code:m.planningDeferral.code,retryAt:Number.isSafeInteger(m.planningDeferral.retryAt)?m.planningDeferral.retryAt:null}}:{}),
    })),
    team: team && { paused: team.paused === true, tasks: (team.tasks || [])
      .filter(t => ['TAKEN', 'BLOCKED', 'OPEN'].includes(t?.status)).slice(0, 20).map(t => ({
        status: t.status, who: (t.who || []).slice(0, 6).map(w => text(w, 40)), subject: text(t.subject, 160), note: text(t.note, 400),
      })) },
    money: money && { configured: money.configured === true, mode: text(money.mode, 20), failed: Boolean(money.error),
      last30Days: money.last30Days ? { revenue: money.last30Days.revenue || null, complete: money.last30Days.complete === true } : null },
  };
}
