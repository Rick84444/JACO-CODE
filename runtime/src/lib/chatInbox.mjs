// Which messages an assistant app is handed when it next uses JACO. A chat cannot be called from outside, so a task
// for it travels with the answer to its next JACO call and comes back until the chat answers.
// Specified and checked by the Cognitive Lab task agents/cognitive-lab/tasks/chat-inbox.
const OVER = new Set(['accepted', 'done', 'done_without_pickup']);
// A pickup is the addressed agent saying, with its own identity, that it took the task before changing anything.
// BLOCKED says it got stuck: it is not handed the task again, but another recipient may still take it.
// ACCEPTED is the original word for it; PICKUP says the same and is what agents are now told to write.

export function chatInbox({ max = 2, againMs = 600000, times = 3, ttlMs = 604800000, staleMs = 1800000 } = {}) {
  const handed = (entry, app) => entry.mail?.[app] || { n: 0 };
  const isTask = entry => entry.kind === 'todo';
  return {
    appKey(label) {
      if (typeof label !== 'string') return '';
      const key = label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40);
      return key === 'meta-muse' ? 'muse' : key;
    },
    reply(text) {
      const found = /^RE (m-[a-f0-9]{10}) (ACCEPTED|PICKUP|PICKED_UP|BLOCKED|DONE|DECLINED)(?=$|[\s:])[\s:]*([\s\S]*)$/i.exec(String(text ?? ''));
      if (!found) return null;
      const word = found[2].toLowerCase();
      return { id: found[1].toLowerCase(), state: word.startsWith('pick') ? 'accepted' : word, text: found[3] };
    },
    due(entries, app, now) {
      return entries.filter(entry => {
        if (!Array.isArray(entry?.to) || !entry.to.includes(app) || entry.app === app) return false;
        const age = now - Date.parse(entry.at);
        if (!(age <= ttlMs)) return false;
        const mine = handed(entry, app);
        if (!isTask(entry)) return !mine.n;
        if (mine.state || entry.to.some(other => OVER.has(handed(entry, other).state))) return false;
        return !mine.n || (mine.n < times && now - Date.parse(mine.at) >= againMs);
      }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, max);
    },
    status(entry, now = Date.now()) {
      if (!Array.isArray(entry?.to) || !entry.to.length) return null;
      const all = entry.to.map(app => handed(entry, app)), open = all.filter(m => m.state !== 'declined');
      for (const state of ['done', 'accepted', 'done_without_pickup', 'blocked']) if (all.some(m => m.state === state)) return state;
      if (!open.length) return 'declined';
      if (isTask(entry) && open.every(m => m.n >= times)) return 'unanswered';
      // No pickup long after the task was left is an escalation, not a quiet wait: the board names it
      // so the coordinator reassigns or takes the bit instead of the mission sitting stale.
      if (isTask(entry) && now - Date.parse(entry.at) > staleMs) return 'pickup_stale';
      return all.some(m => m.n) ? 'delivered' : 'waiting';
    },
  };
}
