// Display projections only: no inferred evidence, no new data or permissions.
const COMPLETE = new Set(['VERIFIED', 'DONE', 'COMPLETE', 'COMPLETED', 'SUCCEEDED']);
const detail = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
export function planEvidence(node) {
  const status = detail(node?.status, 40).toUpperCase();
  const refs = (Array.isArray(node?.evidenceRefs) ? node.evidenceRefs : [])
    .map(r => detail(r, 160)).filter(Boolean).slice(0, 5);
  const verified = status === 'VERIFIED' && refs.length > 0;
  const label = verified ? 'Verified'
    : COMPLETE.has(status) ? 'Reported complete · not verified'
    : detail(node?.statusText, 80) || status || 'Unknown';
  return { verified, refs, label };
}
export function latestPlanEvidence(nodes) {
  let latest = null;
  for (const node of nodes) {
    const proof = planEvidence(node);
    if (!proof.verified) continue;
    const parsedAt = Date.parse(node.updatedAt);
    const at = Number.isFinite(parsedAt) ? parsedAt : -Infinity;
    if (!latest || at >= latest.at) latest = { node, refs: proof.refs, at };
  }
  return latest;
}
export function workspaceReceiptText(id, receipt) {
  const state = detail(receipt?.status, 30) || 'UNKNOWN';
  const afterHash = receipt?.afterHash;
  const hash = typeof afterHash === 'string' && /^[a-f0-9]{64}$/.test(afterHash) ? afterHash : null;
  const verified = state === 'DONE' && receipt?.verified === true && (receipt.type !== 'write' || hash !== null);
  const mandate = detail(receipt?.mandateId, 120);
  return [
    'Action: '+id,
    'Status: '+state+' · '+(verified?'verified':'not verified'),
    'Mandate: '+(mandate||'not reported'),
    ...(verified&&hash?['SHA-256: '+hash]:receipt?.type==='write'?['SHA-256: not verified']:[]),
  ].join('\n');
}

// The Work view shows the same room as the desktop Gameboard. The rules below follow the desktop's
// (StrategyBoard, BoardOverview, reverseGoalLayout); tests keep the two in step.
const HIDDEN_STEPS = new Set(['SUPERSEDED', 'CANCELLED']);
const stepsOf = plan => (Array.isArray(plan?.nodes) ? plan.nodes : []).filter(n => n && !HIDDEN_STEPS.has(String(n.status || '').toUpperCase()));

// From the goal backward: first the steps nothing else waits for, under each what it needs.
// A step needed by several others is opened once; later places only name it.
export function planTree(plan) {
  const steps = stepsOf(plan);
  const byKey = new Map(steps.map(n => [n.key, n]));
  const needed = new Set(steps.flatMap(n => Array.isArray(n.dependencies) ? n.dependencies : []));
  const seen = new Set();
  const walk = node => {
    if (seen.has(node.key)) return { node, repeat: true, children: [] };
    seen.add(node.key);
    return { node, repeat: false, children: (Array.isArray(node.dependencies) ? node.dependencies : []).map(k => byKey.get(k)).filter(Boolean).map(walk) };
  };
  const tree = steps.filter(n => !needed.has(n.key)).map(walk);
  // A broken (circular) graph still shows every step.
  for (const node of steps) if (!seen.has(node.key)) tree.push(walk(node));
  return tree;
}

export function missionControls(mission) {
  const live = ['ACTIVE', 'BLOCKED', 'AWAITING_VERIFICATION'].includes(mission?.status) && !mission.cancelRequested;
  const paused = Boolean(mission?.paused);
  return {
    pause: live && mission.status === 'ACTIVE' && !paused,
    resume: live && paused,
    steer: live && mission.status === 'ACTIVE',
    stop: live,
    state: !live ? (mission?.cancelRequested ? 'ending' : 'closed') : paused ? 'paused'
      : mission.status === 'ACTIVE' ? (mission.planningDeferral?.code||mission.phase==='READY'?'waiting':'working') : mission.status === 'BLOCKED' ? 'blocked' : 'awaiting verification',
  };
}

function moneyIn(money) {
  const unknown = note => ({ value: 'Unknown', note });
  if (!money || money.failed) return unknown('Stripe cannot be read right now.');
  if (!money.configured) return unknown('Stripe is not connected.');
  if (money.mode === 'test') return unknown('Stripe is in test mode. Test payments do not count.');
  const revenue = money.last30Days?.revenue, amounts = Object.entries(revenue || {});
  if (!String(money.mode).startsWith('live') || !revenue || amounts.some(([, a]) => !Number.isFinite(a))) return unknown('Stripe gave no certain answer.');
  const complete = money.last30Days.complete === true;
  if (!amounts.length && !complete) return unknown('Not all payments have been read.');
  return {
    value: amounts.length ? amounts.map(([currency, a]) => `${a.toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`).join(' · ') : '0 kr',
    atLeast: !complete,
    note: 'paid through Stripe in the last 30 days',
  };
}

const personName = who => who.charAt(0).toUpperCase() + who.slice(1);
// `plans`, `approvals` and `overview` are null when they could not be read; that is said, never shown as empty.
export function workOverview({ plans = null, approvals = null, overview = null } = {}) {
  const plan = plans?.find(p => p.status === 'ACTIVE') || plans?.[0] || null;
  const countable = stepsOf(plan);
  const tasks = overview?.team?.tasks || null;
  const who = t => (t.who || []).map(personName).join(', ');
  const doing = [
    ...(tasks || []).filter(t => t.status === 'TAKEN').map(t => ({ who: who(t), what: t.subject })),
    ...(overview?.missions || []).filter(m => missionControls(m).state === 'working').map(m => ({ who: 'Aura', what: m.goal })),
  ];
  const waiting = [
    ...(approvals || []).map(a => a.title || a.goal || a.id),
    ...(tasks || []).filter(t => t.status === 'BLOCKED').map(t => `${who(t)}: ${t.note || t.subject}`),
  ];
  return {
    goal: { read: Boolean(plans), text: plan ? plan.intuition || plan.objective || plan.title || '' : '',
      verified: countable.filter(n => planEvidence(n).verified).length, total: countable.length },
    team: { read: Boolean(tasks && overview.missions), rows: doing, paused: overview?.team?.paused === true },
    waiting: { read: Boolean(approvals && tasks), items: waiting },
    money: moneyIn(overview?.money),
  };
}
