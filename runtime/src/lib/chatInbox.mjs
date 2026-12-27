// Which messages an assistant app is handed when it next uses JACO. A chat cannot be called from outside, so a task
// for it travels with the answer to its next JACO call and comes back until the chat answers.
// Specified and checked by the Cognitive Lab task agents/cognitive-lab/tasks/chat-inbox.
const OVER = new Set(['accepted', 'done']);

export function chatInbox({ max = 2, againMs = 600000, times = 3, ttlMs = 604800000 } = {}) {
  const handed = (entry, app) => entry.mail?.[app] || { n: 0 };
  const isTask = entry => entry.kind === 'todo';
  return {
    appKey(label) {
      if (typeof label !== 'string') return '';
      const key = label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40);
      return key === 'meta-muse' ? 'muse' : key;
    },
    reply(text) {
      const found = /^RE (m-[a-f0-9]{10}) (ACCEPTED|DONE|DECLINED)(?=$|[\s:])[\s:]*([\s\S]*)$/i.exec(String(text ?? ''));
      return found ? { id: found[1].toLowerCase(), state: found[2].toLowerCase(), text: found[3] } : null;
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
    status(entry) {
      if (!Array.isArray(entry?.to) || !entry.to.length) return null;
      const all = entry.to.map(app => handed(entry, app)), open = all.filter(m => m.state !== 'declined');
      for (const state of ['done', 'accepted']) if (all.some(m => m.state === state)) return state;
      if (!open.length) return 'declined';
      if (isTask(entry) && open.every(m => m.n >= times)) return 'unanswered';
      return all.some(m => m.n) ? 'delivered' : 'waiting';
    },
  };
}
