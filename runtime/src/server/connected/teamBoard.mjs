// The assistants' shared task list as the operator sees it on the Gameboard. Read only: the list belongs to them.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const names = value => String(value || '').split('|').filter(Boolean);
const short = (value, max) => value ? String(value).slice(0, max) : null;

export function readTeamBoard(file) {
  if (!fs.existsSync(file)) return { connected: false, paused: false, tasks: [] };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=2000');
    const rows = db.prepare(`SELECT id,subject,target,holder,status,note,proof,updated FROM items WHERE kind='task'
      ORDER BY CASE status WHEN 'TAKEN' THEN 0 WHEN 'BLOCKED' THEN 1 WHEN 'OPEN' THEN 2 ELSE 3 END, priority, updated DESC LIMIT 40`).all();
    const paused = db.prepare("SELECT value FROM settings WHERE key='paused'").get();
    return { connected: true, paused: paused?.value === 'true', tasks: rows.map(row => ({
      id: row.id, subject: short(row.subject, 160), who: row.holder ? [row.holder] : names(row.target), status: row.status,
      note: short(row.note, 400), proof: short(row.proof, 400),
      updatedAt: Number.isFinite(row.updated) ? new Date(row.updated).toISOString() : null,
    })) };
  } finally { db.close(); }
}
