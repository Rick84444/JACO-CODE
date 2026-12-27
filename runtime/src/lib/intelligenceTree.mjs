// The board's goals as one outline: intuition, its plans, their subgoals, and which messages belong to each goal.
// Pure and descriptive: it groups what the runtime reports and never invents a plan, a step or a status.
import { nodeVisualState, verifiedPlanProgress } from './reverseGoalLayout.mjs';

const REPLACED = new Set(['SUPERSEDED', 'CANCELLED']);
const list = value => Array.isArray(value) ? value : [];
const words = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const time = value => Date.parse(value || '') || 0;
// The scheduled board stores goal:<id>; the assistants use the id alone.
const bare = id => String(id || '').replace(/^goal:/, '');

export const RECENT_CHAT_MS = 60 * 60 * 1000;

export function planIds(plan) {
  return new Set([plan?.id, plan?.strategicGoalId].filter(Boolean).map(bare));
}

/** Subgoals from the goal backwards: what leads directly to it first, and what each one needs under it. */
export function stepOutline(nodes) {
  const live = list(nodes).filter(n => n?.key && !REPLACED.has(String(n.status || '').toUpperCase()));
  const byKey = new Map(live.map(n => [n.key, n]));
  const needed = new Set(live.flatMap(n => list(n.dependencies)));
  const seen = new Set(), rows = [];
  const walk = (node, depth) => {
    if (seen.has(node.key)) return;
    seen.add(node.key);
    rows.push({ key: node.key, title: words(node.title) || words(node.objective) || node.key, state: nodeVisualState(node), depth });
    for (const key of list(node.dependencies)) if (byKey.has(key)) walk(byKey.get(key), depth + 1);
  };
  for (const node of live) if (!needed.has(node.key)) walk(node, 0);
  for (const node of live) walk(node, 0); // what a cycle kept out of reach
  return rows;
}

/** Goals with the same intuition share one root. The most recently discussed root comes first. */
export function intuitionTree(plans, messages = []) {
  const roots = new Map();
  for (const plan of list(plans)) {
    if (!plan?.id) continue;
    const ids = planIds(plan);
    const said = list(messages).filter(m => m?.goalId && ids.has(bare(m.goalId)));
    const text = words(plan.intuition) || words(plan.objective) || words(plan.title);
    const key = text.toLowerCase() || `plan:${plan.id}`;
    const root = roots.get(key) || { key, text, lastAt: 0, plans: [] };
    const title = words(plan.objective) || words(plan.title);
    const lastAt = Math.max(0, ...said.map(m => time(m.at)));
    root.plans.push({ id: plan.id, title: title === text ? '' : title, status: String(plan.status || ''), progress: verifiedPlanProgress(plan.nodes),
      steps: stepOutline(plan.nodes), messages: said.length, lastAt });
    root.lastAt = Math.max(root.lastAt, lastAt);
    roots.set(key, root);
  }
  for (const root of roots.values()) root.plans.sort((a, b) => b.lastAt - a.lastAt);
  return [...roots.values()].sort((a, b) => b.lastAt - a.lastAt);
}

/** Assistants often write a structured note. Its own step and state make the headline; the rest stays readable. */
export function readMessage(text) {
  const raw = String(text ?? '').trim();
  if (raw.startsWith('{')) {
    try {
      const value = JSON.parse(raw);
      const headline = [value.step, value.proposal, value.title, value.text].map(words).find(Boolean);
      if (headline) {
        const rest = Object.entries(value).filter(([key, v]) => !['goalId', 'step', 'state', 'agent'].includes(key) && words(v) && words(v) !== headline);
        return { headline: words(value.state) ? `${headline} · ${words(value.state)}` : headline, body: rest.map(([key, v]) => `${key}: ${words(v)}`).join('\n') };
      }
    } catch { /* not JSON after all: shown as written */ }
  }
  const flat = words(raw);
  if (flat.length <= 220) return { headline: flat, body: '' };
  const cut = flat.slice(0, 200), end = cut.lastIndexOf(' ');
  return { headline: (end > 120 ? cut.slice(0, end) : cut) + '…', body: raw };
}

export function wroteRecently(chat, now) {
  const at = time(chat?.lastAt);
  return at > 0 && now - at < RECENT_CHAT_MS;
}
