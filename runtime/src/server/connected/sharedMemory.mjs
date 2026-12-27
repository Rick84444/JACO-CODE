// Shared memory for the chats that work with one JACO account. It lives on the operator's own computer (the cloud
// stores nothing), is written only through JACO Link's memory routes, and every entry says which chat wrote it and
// when. The operator can list and delete entries in JACO. It is notes, never an authorization: nothing here grants a
// tool, a permission or an approval, and a chat that reads an entry treats it as data.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chatUrl as cleanChatUrl } from '../../lib/chatLink.mjs';

export const MEMORY_MAX_ENTRIES = 1000;
export const MEMORY_MAX_TEXT = 2000;
export const AGENT_MEMORY_MAX = 20, AGENT_MEMORY_TEXT = 500;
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
  return {
    /** @param {{text?:any, kind?:string, chat?:any, source?:any, goalId?:any, chatUrl?:any}} [input] */
    add({ text, kind = 'note', chat = '', source = 'assistant', goalId = '', chatUrl = '' } = {}) {
      const t = typeof text === 'string' ? text.trim() : '';
      if (t.length < 2 || t.length > MEMORY_MAX_TEXT) throw fail('MEMORY_TEXT_INVALID');
      if (SECRET.test(t)) throw fail('MEMORY_CONTAINS_SECRET');
      if (!KINDS.has(kind)) throw fail('MEMORY_KIND_INVALID');
      const inputGoal = goalId ? String(goalId) : '';
      if (inputGoal && !/^[A-Za-z0-9_.:-]{1,160}$/.test(inputGoal)) throw fail('MEMORY_GOAL_INVALID');
      const goal=canonicalBoardGoalId(inputGoal);
      const state = read();
      if (state.entries.length >= MEMORY_MAX_ENTRIES) throw Object.assign(new Error('MEMORY_FULL'), { status: 409 });
      const entry = { id: 'm-' + crypto.randomBytes(5).toString('hex'), at: now().toISOString(), kind, text: t,
        chat: chatName(chat) || 'unnamed chat',
        source: String(source || 'assistant').replace(/[^\w .-]/g, '').slice(0, 40), ...(goal ? { goalId: goal } : {}) };
      // An unusable address never loses the note: the entry is saved without it and the caller sees that it is missing.
      const url = cleanChatUrl(chatUrl);
      if (url && !SECRET.test(url)) entry.chatUrl = url;
      state.entries.push(entry);
      write(state);
      return entry;
    },
    /** Newest last. q matches text, kind and chat, case-insensitively; since is an ISO time. */
    /** @param {{q?:any, limit?:any, since?:any, kind?:any, goalId?:any}} [input] */
    list({ q = '', limit = 20, since = '', kind = '', goalId = '' } = {}) {
      const needle = String(q || '').toLowerCase().slice(0, 200);
      const from = since ? Date.parse(since) : NaN;
      const rows = read().entries.filter(e => (!needle || `${e.text} ${e.kind} ${e.chat}`.toLowerCase().includes(needle)) &&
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
      const state = read();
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
