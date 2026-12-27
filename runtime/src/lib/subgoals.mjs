// The intuition tree: what has to be true to reach the goal, and what each of those needs in turn. Chats and the
// operator write it as ordinary notes on the goal in the shared memory:
//   {"subgoals":[{"id":"pay","title":"A customer can pay","under":null,"doneWhen":"...","state":"open|working|done","proof":"..."}]}
// Folding the notes gives the tree. It is a proposal the operator can read and correct. It starts no work, grants
// nothing, and a chat's own "done" is a report, never a verification.
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const STATES = new Set(['open', 'working', 'done']);
export const SUBGOALS_MAX = 80;

const words = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** The structured note in a memory text, or null when it is ordinary text. */
export function readBreakdown(text) {
  const raw = String(text ?? '').trim();
  if (!raw.startsWith('{') || !/"(?:subgoals|intuition)"/.test(raw)) return null;
  let value;
  try { value = JSON.parse(raw); } catch { return null; }
  const subgoals = (Array.isArray(value?.subgoals) ? value.subgoals : []).filter(s => s && typeof s === 'object' && ID.test(String(s.id ?? '')));
  const intuition = words(value?.intuition, 200);
  return subgoals.length || intuition ? { subgoals, intuition } : null;
}

/** Folds one goal's notes, oldest first. What the operator wrote is not rewritten by a chat; a chat may report state. */
export function foldSubgoals(entries) {
  const nodes = new Map();
  let intuition = null, changedAt = null;
  for (const entry of entries) {
    const note = readBreakdown(entry.text);
    if (!note) continue;
    changedAt = entry.at;
    const operator = entry.source === 'operator';
    // The intuition is the operator's. Only the operator can put it in shorter words.
    if (operator && note.intuition) intuition = note.intuition;
    for (const given of note.subgoals) {
      const id = String(given.id), before = nodes.get(id);
      if (!before && (!words(given.title, 200) || nodes.size >= SUBGOALS_MAX)) continue;
      const node = before || { id, title: '', under: null, doneWhen: '', state: 'open', proof: '', dropped: false, byOperator: false };
      if (operator || !node.byOperator) {
        node.title = words(given.title, 200) || node.title;
        if ('under' in given) node.under = ID.test(String(given.under ?? '')) ? String(given.under) : null;
        if ('doneWhen' in given) node.doneWhen = words(given.doneWhen, 300);
        if ('drop' in given) node.dropped = given.drop === true;
        node.byOperator = operator;
        node.from = entry.chat;
      }
      if (STATES.has(given.state)) node.state = given.state;
      if ('proof' in given) node.proof = words(given.proof, 300);
      node.at = entry.at;
      nodes.set(id, node);
    }
  }
  const kept = new Map([...nodes].filter(([, n]) => !n.dropped));
  // A parent that is missing, removed or part of a loop puts the subgoal directly under the intuition.
  for (const node of kept.values()) {
    const seen = new Set([node.id]);
    for (let at = node.under; at !== null; at = kept.get(at)?.under ?? null) {
      if (!kept.has(at) || seen.has(at)) { node.under = null; break; }
      seen.add(at);
    }
  }
  return { intuition, changedAt, subgoals: [...kept.values()].map(({ dropped, ...node }) => node) };
}

/** Goals that share an intuition show one tree: the one whose structured notes changed last. Ordinary messages do not count. */
export function sharedBreakdown(breakdowns) {
  const newest = [...breakdowns].sort((a, b) => (Date.parse(b.changedAt) || 0) - (Date.parse(a.changedAt) || 0));
  return newest.find(b => b.subgoals.length) || newest[0] || null;
}

/** Rows from the intuition down: what it needs first, each followed by what that needs. */
export function subgoalOutline(subgoals) {
  const rows = [];
  const walk = (under, depth) => { for (const node of subgoals) if (node.under === under) { rows.push({ ...node, depth }); walk(node.id, depth + 1); } };
  walk(null, 0);
  return rows;
}

/** The same tree for the board's canvas, which draws a step above what it depends on. */
export function subgoalPlan(id, intuition, subgoals) {
  const rows = subgoalOutline(subgoals); // siblings stay together, so lines do not cross
  return { id: `subgoals:${id}`, objective: intuition, intuition, status: 'ACTIVE', progress: { done: 0, total: rows.length }, changes: [],
    nodes: rows.map(s => ({ key: s.id, title: s.title, objective: s.doneWhen || s.title, status: s.state === 'done' ? 'VERIFIED' : 'READY', statusText: s.state,
      dependencies: rows.filter(c => c.under === s.id).map(c => c.id), missionId: null, evidenceRefs: [] })) };
}
