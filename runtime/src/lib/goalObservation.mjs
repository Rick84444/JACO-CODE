import { verifiedPlanProgress } from './reverseGoalLayout.mjs';

export function observeGraph(plan, fresh) {
  if (!fresh || !plan?.id || !Array.isArray(plan.nodes)) return null;
  const steps = new Map();
  for (const node of plan.nodes) {
    if (!node?.key || steps.has(node.key)) return null;
    const { total, verified } = verifiedPlanProgress([node]);
    if (total) steps.set(node.key, { title: node.title, verified: Boolean(verified) });
  }
  return { id: plan.id, steps, ...verifiedPlanProgress(plan.nodes) };
}

export function compareGraph(before, now) {
  if (!before || !now || before.id !== now.id) return null;
  const gained = [], lost = [], added = [], removed = [];
  for (const [key, step] of now.steps) {
    const prior = before.steps.get(key);
    if (!prior) added.push(key);
    else if (prior.verified !== step.verified) (step.verified ? gained : lost).push(key);
  }
  for (const key of before.steps.keys()) if (!now.steps.has(key)) removed.push(key);
  return { gained, lost, added, removed };
}
