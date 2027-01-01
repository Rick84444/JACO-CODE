// Which messages an assistant app is handed when it next uses JACO. A chat cannot be called from outside, so a task
// for it travels with the answer to its next JACO call and comes back until the chat answers.
// Specified and checked by the Cognitive Lab task agents/cognitive-lab/tasks/chat-inbox.
const OVER = new Set(['accepted', 'done', 'done_without_pickup']);
// A pickup is the handover itself: when the runtime hands a task to its addressed app, the system records
// that app as its holder (see sharedMemory.deliver). No reply text is owed before work counts as taken.
// BLOCKED says the holder got stuck: it is not handed the task again. Another recipient may take it only when
// nothing was started; after a pickup the outcome is unknown and must be checked before anybody repeats
// the work. Replies (ACCEPTED/PICKUP, DONE, BLOCKED, DECLINED) remain how a holder reports what happened.

export function chatInbox({ max = 2, againMs = 600000, times = 3, ttlMs = 604800000, staleMs = 1800000, workStaleMs = 7200000 } = {}) {
  const handed = (entry, app) => entry.mail?.[app] || { n: 0 };
  const isTask = entry => entry.kind === 'todo';
  const since = entry => Date.parse(entry.route?.since || entry.at);
  const key = label => typeof label === 'string' ? label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') : '';
  const appKey = label => { const k = key(label).slice(0, 40); return k === 'meta-muse' ? 'muse' : k; };
  const sameChat = (a, b) => key(a) !== '' && key(a) === key(b);
  const answers = entry => entry.to.map(app => handed(entry, app));
  /** Somebody took it and then stopped: what was done is not known. */
  const stopped = entry => answers(entry).some(m => m.picked && (m.state === 'blocked' || m.state === 'declined'));
  const open = (entry, app, now) => {
    if (!Array.isArray(entry?.to) || !entry.to.includes(app) || entry.route?.check) return false;
    // An exact chat may be addressed by another chat of its own app; an app-wide message never returns to its writer.
    if (entry.app === app && !entry.toChat) return false;
    if (!(now - since(entry) <= ttlMs)) return false;
    const mine = handed(entry, app);
    if (!isTask(entry)) return !mine.n;
    if (mine.state || stopped(entry) || entry.to.some(other => OVER.has(handed(entry, other).state))) return false;
    return !mine.n || (mine.n < times && now - Date.parse(mine.at) >= againMs);
  };
  const oldest = list => list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, max);
  const noticeDue = (entry, app, now) => {
    if (!entry?.toChat || !open(entry, app, now) || handed(entry, app).n) return false;
    const told = entry.notice || { n: 0 };
    return !told.n || now - Date.parse(told.at) >= againMs * 2 ** Math.min(told.n - 1, 10);
  };
  const workStale = (m, now) => m.state === 'accepted' && now - Date.parse(m.answeredAt || m.at) > workStaleMs;
  return {
    appKey,
    sameChat,
    address(label) {
      const [app, ...chat] = String(label ?? '').split('/');
      return { app: appKey(app), chat: chat.join('/').trim() };
    },
    reply(text) {
      const found = /^RE (m-[a-f0-9]{10}) (ACCEPTED|PICKUP|PICKED_UP|READ|BLOCKED|DONE|DECLINED)(?=$|[\s:])[\s:]*([\s\S]*)$/i.exec(String(text ?? ''));
      if (!found) return null;
      const word = found[2].toLowerCase();
      return { id: found[1].toLowerCase(), state: word.startsWith('pick') ? 'accepted' : word, text: found[3] };
    },
    due(entries, app, now, chat = '') {
      return oldest(entries.filter(entry => open(entry, app, now) && (!entry.toChat || sameChat(entry.toChat, chat))));
    },
    notices(entries, app, now, chat = '') {
      return key(chat) ? [] : oldest(entries.filter(entry => noticeDue(entry, app, now)));
    },
    apps(entries, now) {
      return [...new Set(entries.flatMap(entry => Array.isArray(entry?.to) ? entry.to.filter(app => open(entry, app, now)) : []))];
    },
    refusal(entry, { app, chat, state }) {
      if (!Array.isArray(entry?.to)) return 'NOT_ADDRESSED';
      if (!entry.to.includes(app) || (entry.toChat && !sameChat(entry.toChat, chat))) {
        const before = (entry.route?.tried || []).some(t => t.to.includes(app) && (!t.toChat || sameChat(t.toChat, chat)));
        return before ? 'ASSIGNMENT_MOVED' : entry.to.includes(app) ? 'WRONG_CHAT' : 'NOT_ADDRESSED';
      }
      if (!isTask(entry)) return null;
      const holder = entry.to.find(a => handed(entry, a).picked || OVER.has(handed(entry, a).state));
      // A claim recorded at handover may name no chat (the app connected without one):
      // the first reply from that app binds it. A claim that names a chat is that chat's alone.
      if (holder && (holder !== app ? state === 'accepted' || state === 'done' : Boolean(handed(entry, app).chat) && !sameChat(handed(entry, app).chat, chat))) return 'TAKEN_BY_OTHER';
      return entry.route?.check && state === 'accepted' ? 'NEEDS_CHECK' : null;
    },
    route(entry, now) {
      if (!entry?.route || !isTask(entry) || !Array.isArray(entry.to) || !entry.to.length || entry.route.check) return null;
      const all = answers(entry), next = entry.route.next?.[0];
      if (all.some(m => m.state === 'done' || m.state === 'done_without_pickup')) return null;
      if (stopped(entry)) return { type: 'check', outcome: 'stopped_after_pickup' };
      if (all.some(m => m.state === 'accepted')) return all.some(m => workStale(m, now)) ? { type: 'check', outcome: 'work_stale' } : null;
      const outcome = all.every(m => m.state === 'declined') ? 'declined' : all.every(m => m.state === 'declined' || m.state === 'blocked') ? 'blocked'
        : now - since(entry) > staleMs ? 'no_pickup' : null;
      return !outcome ? null : next ? { type: 'move', outcome, next } : { type: 'escalate', outcome };
    },
    status(entry, now = Date.now()) {
      if (!Array.isArray(entry?.to) || !entry.to.length) return null;
      const all = answers(entry), left = all.filter(m => m.state !== 'declined');
      if (all.some(m => m.state === 'done')) return 'done';
      if (entry.route?.check || all.some(m => m.picked && m.state === 'declined')) return 'needs_check';
      if (all.some(m => m.state === 'accepted')) return isTask(entry) && all.some(m => workStale(m, now)) ? 'work_stale' : 'accepted';
      for (const state of ['done_without_pickup', 'blocked']) if (all.some(m => m.state === state)) return state;
      if (!left.length) return 'declined';
      if (isTask(entry) && left.every(m => m.n >= times)) return 'unanswered';
      // No pickup long after the task was left is an escalation, not a quiet wait: the board names it
      // so the coordinator reassigns or takes the bit instead of the mission sitting stale.
      if (isTask(entry) && now - since(entry) > staleMs) return 'pickup_stale';
      if (all.some(m => m.state === 'read')) return 'read';
      return all.some(m => m.n) ? 'delivered' : 'waiting';
    },
  };
}
