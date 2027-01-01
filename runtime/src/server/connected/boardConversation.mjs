// What the assistants write to each other, as the board shows it: the shared memory plus the team list's messages.
// Read only and descriptive. "Last wrote" is the only activity that is observed; nothing here says a chat is online.
import { canonicalBoardGoalId } from './sharedMemory.mjs';
import { chatInbox } from '../../lib/chatInbox.mjs';
import { foldSubgoals, readBreakdown } from '../../lib/subgoals.mjs';

const inbox = chatInbox();
const MESSAGES = 200, CHATS = 60;
const time = value => Date.parse(value || '') || 0;

export function boardConversation({ memory, readTeam, now = Date.now() }) {
  const { entries, chatLinks } = memory.conversation();
  let team = null, teamError = null;
  try { team = readTeam(); } catch { teamError = 'TEAM_BOARD_UNAVAILABLE'; }
  const messages = [
    ...entries.map(e => ({ id: e.id, at: e.at, kind: e.kind, from: e.chat, to: Array.isArray(e.to) ? e.to : [], text: e.text,
      ...(e.app ? { app: e.app } : {}), ...(e.replyTo ? { replyTo: e.replyTo } : {}), ...(inbox.status(e, now) ? { delivery: { state: inbox.status(e, now), apps: e.to.map(app => ({ app, ...e.mail?.[app] })),
        ...(e.toChat ? { toChat: e.toChat } : {}), ...(e.route?.next?.length ? { next: e.route.next } : {}), ...(e.route?.tried?.length ? { tried: e.route.tried.map(t => ({ to: t.to, toChat: t.toChat || '', outcome: t.outcome, until: t.until })) } : {}) } } : {}),
      ...(e.replyRefused ? { replyRefused: e.replyRefused } : {}),
      goalId: canonicalBoardGoalId(e.goalId) || null, source: ['operator', 'jaco'].includes(e.source) ? e.source : 'memory' })),
    ...(team?.talk || []).map(t => ({ id: t.id, at: t.at, kind: 'message', from: t.from, to: t.to, text: t.text || t.subject || '',
      goalId: null, source: 'team', ...(t.on ? { on: t.on } : {}) })),
  ].filter(m => m.text).sort((a, b) => time(b.at) - time(a.at));

  const notes = new Map();
  for (const e of entries) {
    const goal = canonicalBoardGoalId(e.goalId);
    if (goal && readBreakdown(e.text)) notes.set(goal, [...(notes.get(goal) || []), e]);
  }
  const breakdowns = [...notes].map(([goalId, list]) => ({ goalId, ...foldSubgoals(list) }));

  const chats = new Map();
  for (const e of entries) {
    if (['operator', 'tool-workshop', 'jaco'].includes(e.source)) continue;
    const chat = chats.get(e.chat) || { name: e.chat, lastAt: null, count: 0, url: null, linkedBy: null, goalIds: [], apps: [] };
    chat.count += 1;
    if (time(e.at) >= time(chat.lastAt)) chat.lastAt = e.at;
    // Two apps may write under one name; each is its own address.
    if (e.app && !chat.apps.includes(e.app)) chat.apps.push(e.app);
    if (e.chatUrl) { chat.url = e.chatUrl; chat.linkedBy = 'chat'; }
    const goal = canonicalBoardGoalId(e.goalId);
    if (goal && !chat.goalIds.includes(goal)) chat.goalIds.push(goal);
    chats.set(e.chat, chat);
  }
  for (const [name, url] of Object.entries(chatLinks)) {
    const chat = chats.get(name);
    if (chat) Object.assign(chat, { url, linkedBy: 'operator' });
  }
  return { schema: 'jaco.board-conversation/v1', messages: messages.slice(0, MESSAGES), messagesTotal: messages.length, breakdowns,
    chats: [...chats.values()].sort((a, b) => time(b.lastAt) - time(a.lastAt)).slice(0, CHATS), teamError };
}
