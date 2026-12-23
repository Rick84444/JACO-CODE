// Which tools Aura has used so far in a chat turn that is still running. Only the tool name and how it went are kept:
// never arguments, results or model text. It lives in memory and is forgotten soon after the turn.
const TURN = /^[A-Za-z0-9_-]{8,100}$/, NAME = /^[A-Za-z0-9_.:-]{1,60}$/, MAX_TURNS = 40, MAX_STEPS = 40, KEEP_MS = 6 * 60_000;

export function createChatProgress({ now = Date.now } = {}) {
  const turns = new Map();
  const prune = () => { for (const [id, turn] of turns) if (now() - turn.at > KEEP_MS) turns.delete(id); };
  return {
    /** A reporter for one turn, or null when the caller did not name a valid turn. */
    start(id) {
      if (!TURN.test(String(id || ''))) return null;
      prune();
      while (turns.size >= MAX_TURNS) turns.delete(turns.keys().next().value);
      const turn = { at: now(), steps: [] };
      turns.set(id, turn);
      return ({ name, state }) => {
        if (!NAME.test(String(name || '')) || !['running', 'ok', 'failed', 'unknown'].includes(state)) return;
        turn.at = now();
        const open = turn.steps.findLast(step => step.name === name && step.state === 'running');
        if (state !== 'running' && open) open.state = state;
        else if (turn.steps.length < MAX_STEPS) turn.steps.push({ name, state });
      };
    },
    read(id) { prune(); return { steps: (turns.get(String(id))?.steps || []).map(step => ({ ...step })) }; },
  };
}
