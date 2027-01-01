// Shared memory for the chats that work with one JACO account. It lives on the operator's own computer (the cloud
// stores nothing), is written only through JACO Link's memory routes, and every entry says which chat wrote it and
// when. The operator can list and delete entries in JACO. It is notes, never an authorization: nothing here grants a
// tool, a permission or an approval, and a chat that reads an entry treats it as data.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chatUrl as cleanChatUrl } from '../../lib/chatLink.mjs';
import { chatInbox } from '../../lib/chatInbox.mjs';

export const MEMORY_MAX_ENTRIES = 1000;
export const MEMORY_MAX_TEXT = 2000;
export const AGENT_MEMORY_MAX = 20, AGENT_MEMORY_TEXT = 500;
const inbox = chatInbox(), MAX_RECIPIENTS = 8, MAX_NEXT = 4, NAMELESS = 'unnamed chat';
const KINDS = new Set(['note', 'decision', 'fact', 'todo', 'result']);
// The same families of secrets the cloud refuses in a goal; a key must not end up in notes that other chats read.
const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk|pk|rk)[-_](?:live|test|proj|ant|or)[-_][A-Za-z0-9_-]{12,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bAIza[A-Za-z0-9_-]{30,}|\bAKIA[A-Z0-9]{16}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}/;

// The scheduled board stores goal:<public id>, but MCP and Lab use the
// public id returned by Gameboard. Match both without rewriting old records.
// A nested or empty prefix is not an alias (and never becomes an unscoped read).
export function canonicalBoardGoalId(id) {
  const goal=id ? String(id) : '';
  return /^goal:(?!goal:)[A-Za-z0-9_.-][A-Za-z0-9_.:-]{0,154}$/.test(goal) ? goal.slice(5) : goal;
}

export function createSharedMemory({ file, now = () => new Date() }) {
  const read = () => {
    try {
      const v=JSON.parse(fs.readFileSync(file,'utf8'));
      if(!Array.isArray(v?.entries)||v.entries.some(e=>!e||typeof e!=='object'||Array.isArray(e)))throw Error('MEMORY_STORE_INVALID');
      return v;
    } catch(error) {
      if(error?.code==='ENOENT')return {entries:[]};
      throw Object.assign(new Error('MEMORY_STORE_INVALID'),{status:503});
    }
  };
  const write = state => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n',{mode:0o600,flag:'wx'});
    fs.renameSync(tmp, file);
  };
  const fail = code => Object.assign(new Error(code), { status: 400 });
  const chatName = value => String(value || '').replace(/[^\p{L}\p{N} ._:#-]/gu, '').slice(0, 60);
  const linksOf = state => state.chatLinks && typeof state.chatLinks === 'object' && !Array.isArray(state.chatLinks) ? state.chatLinks : {};
  const address = value => { const a = inbox.address(value); return { app: a.app, chat: chatName(a.chat).trim() }; };
  const REASONS = { no_pickup: 'nobody picked it up in time', declined: 'it was declined', blocked: 'the recipient is blocked', work_stale: 'it was picked up but nothing has been reported since',
    stopped_after_pickup: 'it was picked up and then stopped', late_result: 'an earlier recipient reported it done after it was handed on' };
  /** Tell the chat that sent a task that it needs a decision. A task from the owner is shown on the board instead. */
  const tellSender = (state, task, outcome, check, moment) => {
    if (!task.app || state.entries.length >= MEMORY_MAX_ENTRIES) return;
    state.entries.push({ id: 'm-' + crypto.randomBytes(5).toString('hex'), at: moment, kind: 'note', chat: 'JACO', source: 'jaco', to: [task.app],
      ...(task.chat !== NAMELESS ? { toChat: task.chat } : {}), ...(task.goalId ? { goalId: task.goalId } : {}), about: task.id,
      text: `Your task ${task.id} needs you: ${REASONS[outcome]}. ` + (check ? 'Work may have been done, so nobody else is given it. Check the result, then send a new task if anything is left.' : 'No further recipient was named. Address it to somebody else or tell the user.') });
  };
  /** Move tasks nobody took to the next recipient their sender named, and tell the sender when no route is left. */
  const settle = state => {
    const at = now(), moment = at.toISOString();
    let changed = false;
    for (const task of [...state.entries]) {
      const step = inbox.route(task, at.getTime());
      if (!step) continue;
      if (step.type === 'move') {
        task.route = { since: moment, next: task.route.next.slice(1), tried: [...(task.route.tried || []),
          { to: task.to, ...(task.toChat ? { toChat: task.toChat } : {}), outcome: step.outcome, until: moment, ...(task.mail ? { mail: task.mail } : {}) }] };
        task.to = [step.next.app];
        for (const field of ['mail', 'notice', 'toChat']) delete task[field];
        if (step.next.chat) task.toChat = step.next.chat;
        changed = true;
      } else if (task.route.told !== step.outcome) {
        task.route = { ...task.route, told: step.outcome };
        changed = true;
        tellSender(state, task, step.outcome, step.type === 'check', moment);
      }
    }
    return changed;
  };
  /** The store with every overdue task moved on. When that cannot be saved, nothing is moved. */
  const current = () => {
    const state = read();
    if (!settle(state)) return state;
    try { write(state); return state; } catch { return read(); }
  };
  return {
    /** @param {{text?:any, kind?:string, chat?:any, source?:any, goalId?:any, chatUrl?:any, to?:any, toChat?:any, fallback?:any, app?:any}} [input] to: the apps it is for, or "App / chat name"; toChat: the exact chat in that app; fallback: who gets a task next; app: the signed-in app that wrote it */
    add({ text, kind = 'note', chat = '', source = 'assistant', goalId = '', chatUrl = '', to = [], toChat = '', fallback = [], app = '' } = {}) {
      const t = typeof text === 'string' ? text.trim() : '';
      if (t.length < 2 || t.length > MEMORY_MAX_TEXT) throw fail('MEMORY_TEXT_INVALID');
      if (SECRET.test(t)) throw fail('MEMORY_CONTAINS_SECRET');
      if (!KINDS.has(kind)) throw fail('MEMORY_KIND_INVALID');
      const inputGoal = goalId ? String(goalId) : '';
      if (inputGoal && !/^[A-Za-z0-9_.:-]{1,160}$/.test(inputGoal)) throw fail('MEMORY_GOAL_INVALID');
      const goal=canonicalBoardGoalId(inputGoal);
      const state = current();
      if (state.entries.length >= MEMORY_MAX_ENTRIES) throw Object.assign(new Error('MEMORY_FULL'), { status: 409 });
      const entry = { id: 'm-' + crypto.randomBytes(5).toString('hex'), at: now().toISOString(), kind, text: t,
        chat: chatName(chat) || NAMELESS,
        source: String(source || 'assistant').replace(/[^\w .-]/g, '').slice(0, 40), ...(goal ? { goalId: goal } : {}) };
      // An unusable address never loses the note: the entry is saved without it and the caller sees that it is missing.
      const url = cleanChatUrl(chatUrl);
      if (url && !SECRET.test(url)) entry.chatUrl = url;
      const from = inbox.appKey(app), named = (Array.isArray(to) ? to : [to]).map(address).filter(a => a.app);
      const recipients = [...new Set(named.map(a => a.app))].slice(0, MAX_RECIPIENTS), exact = chatName(toChat).trim() || named.find(a => a.chat)?.chat || '';
      // One exact chat, or any chat of one or more apps. A mix could not say who may answer.
      if (exact && named.length !== 1) throw fail('MEMORY_ADDRESS_INVALID');
      const next = (Array.isArray(fallback) ? fallback : [fallback]).map(address).filter(a => a.app);
      if (next.length > MAX_NEXT || (next.length && (!recipients.length || kind !== 'todo'))) throw fail('MEMORY_ADDRESS_INVALID');
      // An app-wide task never returns to the app that wrote it, so that route could never be delivered.
      if (from && next.some(a => a.app === from && !a.chat)) throw fail('MEMORY_FALLBACK_NEEDS_CHAT');
      if (from) entry.app = from;
      if (recipients.length) entry.to = recipients;
      if (exact) entry.toChat = exact;
      if (recipients.length && kind === 'todo') entry.route = { next, tried: [] };
      // An answer counts only from an app the message was addressed to, as its own connection says.
      const answered = inbox.reply(t), asked = answered && state.entries.find(e => e.id === answered.id);
      const refused = !asked?.to || source === 'operator' ? null : !from ? 'APP_UNKNOWN' : inbox.refusal(asked, { app: from, chat: entry.chat, state: answered.state });
      if (refused) entry.replyRefused = refused;
      // Somebody who lost the task reports it done: the work may exist, so nobody else starts it before a check.
      if (refused === 'ASSIGNMENT_MOVED' && answered.state === 'done' && !asked.route.check && !asked.to.some(a => asked.mail?.[a]?.state === 'done')) {
        asked.route = { ...asked.route, check: { reason: 'LATE_RESULT', app: from, chat: entry.chat, at: entry.at, entry: entry.id } };
        tellSender(state, asked, 'late_result', true, entry.at);
      }
      if (from && !refused && Array.isArray(asked?.to)) {
        const before = asked.mail?.[from] || { n: 1, at: entry.at };
        // A DONE from an app the task was never handed to is kept as evidence
        // but flagged, so no board or verification can count it as a clean, owned completion.
        const pickupMissing = answered.state === 'done' && !['accepted', 'blocked', 'done'].includes(before.state);
        if (pickupMissing) entry.pickupMissing = true;
        if (before.state !== 'done' && (answered.state !== 'read' || !before.state)) asked.mail = { ...asked.mail, [from]: { ...before,
          state: pickupMissing ? 'done_without_pickup' : answered.state,
          ...(answered.state === 'accepted' ? { picked: true } : {}),
          ...(pickupMissing ? { pickupMissing: true } : {}), chat: entry.chat, answeredAt: entry.at } };
        entry.replyTo = asked.id;
        if (!entry.goalId && asked.goalId) entry.goalId = asked.goalId;
        // An answer addressed to the sender's app goes to the chat that asked, not to any chat there.
        if (!exact && recipients.length === 1 && recipients[0] === asked.app && asked.chat !== NAMELESS) entry.toChat = asked.chat;
      }
      state.entries.push(entry);
      write(state);
      return entry;
    },
    /** Newest last. id:m-<10 hex> selects one entry by ID. Other queries match text, kind and chat; since is an ISO time. */
    /** @param {{q?:any, limit?:any, since?:any, kind?:any, goalId?:any}} [input] */
    list({ q = '', limit = 20, since = '', kind = '', goalId = '' } = {}) {
      const needle = String(q || '').toLowerCase().slice(0, 200);
      const exactId = /^id:m-[0-9a-f]{10}$/.test(needle) ? needle.slice(3) : '';
      const from = since ? Date.parse(since) : NaN;
      const rows = read().entries.filter(e => (exactId ? e.id === exactId : !needle || `${e.text} ${e.kind} ${e.chat}`.toLowerCase().includes(needle)) &&
        (!kind || e.kind === kind) && (!goalId || canonicalBoardGoalId(e.goalId) === canonicalBoardGoalId(goalId)) && (Number.isNaN(from) || Date.parse(e.at) >= from));
      const n = Math.min(50, Math.max(1, Number(limit) || 20));
      return { entries: rows.slice(-n), total: rows.length };
    },
    /**
     * What a running agent (an Aura mission, a tool-workshop job) is shown: the goal's latest entries and the newest
     * decisions and facts from any goal, at most AGENT_MEMORY_MAX entries, text clipped. Advice, never authority.
     * @param {{goalId?:any}} [input]
     */
    forAgent({ goalId = '' } = {}) {
      const entries = read().entries;
      const goal = canonicalBoardGoalId(goalId);
      const mine = goal ? entries.filter(e => canonicalBoardGoalId(e.goalId) === goal).slice(-12) : [];
      const taken = new Set(mine.map(e => e.id));
      const general = entries.filter(e => !taken.has(e.id) && (e.kind === 'decision' || e.kind === 'fact')).slice(-(AGENT_MEMORY_MAX - mine.length));
      return [...general, ...mine].sort((a, b) => String(a.at).localeCompare(String(b.at)))
        .map(e => ({ id: e.id, at: e.at, kind: e.kind, chat: e.chat, source: e.source, ...(e.goalId ? { goalId: e.goalId, thisGoal: canonicalBoardGoalId(e.goalId) === goal } : {}), text: e.text.slice(0, AGENT_MEMORY_TEXT) }));
    },
    /** Everything the board needs to show who wrote what, and where the operator said a chat can be opened. */
    conversation() {
      const state = current();
      const chatLinks = Object.fromEntries(Object.entries(linksOf(state)).filter(([, url]) => cleanChatUrl(url)));
      return { entries: state.entries, chatLinks };
    },
    /** The operator's own link to a chat. An empty address removes it. */
    linkChat({ chat, url } = {}) {
      const state = read(), name = chatName(chat);
      if (!name || !state.entries.some(e => e.chat === name)) throw fail('CHAT_UNKNOWN');
      const links = new Map(Object.entries(linksOf(state)));
      if (url) {
        const clean = cleanChatUrl(url);
        if (!clean || SECRET.test(clean)) throw fail('CHAT_URL_INVALID');
        links.set(name, clean);
      } else links.delete(name);
      state.chatLinks = Object.fromEntries(links);
      write(state);
      return { chat: name, url: links.get(name) || null };
    },
    /** The apps that have something waiting. Read on every link answer, so an unreadable store means none. */
    waitingApps() {
      try {
        return inbox.apps(current().entries, now().getTime());
      } catch { return []; }
    },
    /** Hand an app what waits for it, and record that it was handed over. Not proof that anyone read it.
     *  A chat that does not say its name only learns that something waits for a named chat, never the text. */
    deliver(app, { chat = '' } = {}) {
      const key = inbox.appKey(app), state = current(), at = now(), name = chatName(chat);
      const due = key ? inbox.due(state.entries, key, at.getTime(), name) : [], notices = key ? inbox.notices(state.entries, key, at.getTime(), name) : [];
      if (!due.length && !notices.length) return [];
      const ids = new Set(due.map(e => e.id));
      for (const e of notices) e.notice = { n: (e.notice?.n || 0) + 1, at: at.toISOString() };
      for (const e of state.entries) if (ids.has(e.id)) {
        const prev = e.mail?.[key] || {};
        // The handover is the pickup: a task the runtime has handed to its addressed
        // app is claimed by that app at that moment, recorded by the system. No
        // reply text is owed before work counts as taken; what the holder then
        // reports (done, blocked, declined) still arrives as replies.
        const claim = e.kind === 'todo' && !prev.state
          ? { state: 'accepted', picked: true, answeredAt: at.toISOString(), ...(name ? { chat: name } : {}) } : {};
        e.mail = { ...e.mail, [key]: { ...prev, ...claim, n: (prev.n || 0) + 1, at: at.toISOString() } };
      }
      write(state);
      const sender = e => ({ from: e.source === 'operator' ? 'account owner' : e.chat, fromOwner: e.source === 'operator', ...(e.toChat ? { forChat: e.toChat } : {}) });
      return [...due.map(e => ({ id: e.id, at: e.at, kind: e.kind === 'todo' ? 'task' : 'message', ...sender(e), ...(e.goalId ? { goalId: e.goalId } : {}),
        ...(e.route?.tried?.length ? { triedBefore: e.route.tried.map(t => ({ to: t.toChat || t.to.join(', '), outcome: t.outcome })) } : {}), text: e.text })),
      ...notices.map(e => ({ id: e.id, at: e.at, kind: 'notice', ...sender(e), text: `Waits for the chat named "${e.toChat}". Only that chat may take it.` }))];
    },
    count() { return read().entries.length; },
    remove(id) {
      const state = read();
      const before = state.entries.length;
      state.entries = state.entries.filter(e => e.id !== String(id));
      if (state.entries.length === before) return false;
      write(state);
      return true;
    },
  };
}
