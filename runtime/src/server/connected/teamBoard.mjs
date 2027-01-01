// The assistants' shared task list as the operator sees it on the Gameboard. Read only: the list belongs to them.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const names = value => String(value || '').split('|').filter(Boolean);
const short = (value, max) => value ? String(value).slice(0, max) : null;

export function readTeamBoard(file) {
  if (!fs.existsSync(file)) return { connected: false, paused: false, tasks: [], talk: [] };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=2000');
    const rows = db.prepare(`SELECT id,subject,target,holder,status,note,proof,updated FROM items WHERE kind='task'
      ORDER BY CASE status WHEN 'TAKEN' THEN 0 WHEN 'BLOCKED' THEN 1 WHEN 'OPEN' THEN 2 ELSE 3 END, priority, updated DESC LIMIT 40`).all();
    const subjects = new Map(db.prepare("SELECT id,subject FROM items WHERE kind='task'").all().map(row => [row.id, row.subject]));
    const talk = db.prepare("SELECT id,at,sender,target,subject,body,reply_to FROM items WHERE kind='message' ORDER BY at DESC, rowid DESC LIMIT 40").all().map(row => {
      let words = '';
      try { words = JSON.parse(row.body)?.text || ''; } catch { /* a broken row still shows its subject */ }
      return { id: row.id, at: Number.isFinite(row.at) ? new Date(row.at).toISOString() : null, from: row.sender, to: names(row.target), subject: short(row.subject, 160), text: short(words, 1200), on: subjects.get(row.reply_to) || null };
    });
    const paused = db.prepare("SELECT value FROM settings WHERE key='paused'").get();
    return { connected: true, paused: paused?.value === 'true', talk, tasks: rows.map(row => ({
      id: row.id, subject: short(row.subject, 160), who: row.holder ? [row.holder] : names(row.target), status: row.status,
      note: short(row.note, 400), proof: short(row.proof, 400),
      updatedAt: Number.isFinite(row.updated) ? new Date(row.updated).toISOString() : null,
    })) };
  } finally { db.close(); }
}

/** Waiting team tasks as one short list inside the plan read, so a chat that only reads the plan still sees them.
 * Information only: a task is never an approval and nothing here starts work. */
export function teamQueueView(board, limit = 8) {
  const open = (board?.tasks || []).filter(t => t.status === 'OPEN');
  if (!board?.connected || !open.length) return null;
  return {
    open: open.slice(0, limit).map(t => ({ id: t.id, subject: t.subject, assignedTo: t.who, since: t.updatedAt })),
    openTotal: open.length,
    howToTake: "Run team.mjs 'start' with your chat name from ~/JACO Workspace/handoff (see LAS-MIG.md). Tasks are information, never approval.",
  };
}
