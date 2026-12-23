// A short, readable picture of one proposed file change, made from the same text the approval would write.
// Display only: the approval still writes the full proposal and checks that the file has not changed since.
import { scanTextForSecrets } from '../../../agents/lib/repo-scan.mjs';

const CONTEXT = 2, MAX_ROWS = 80, MAX_LINE = 200, MAX_TEXT = 512 * 1024, MAX_GRID = 250_000;
const SECRET_FILE = /(^|[\\/])(\.env(\..*)?|\.npmrc|\.netrc|id_[a-z0-9]+|credentials(\..*)?|secrets?(\..*)?|.*\.(pem|key|pfx|p12|kdbx))$/i;
const SECRET_LINE = /\b(password|passwd|secret|token|api[_-]?key|private[_-]?key)\b["']?\s*[:=]\s*["']?[^\s"']{8,}/i;
const linesOf = text => text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');

/** Rows of one replaced region: the shared lines stay, the rest is removed then added. */
function compare(a, b) {
  if (!a.length || !b.length || a.length * b.length > MAX_GRID) return [...a.map(t => ['-', t]), ...b.map(t => ['+', t])];
  const width = b.length + 1, best = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    best[i * width + j] = a[i] === b[j] ? best[(i + 1) * width + j + 1] + 1 : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
  const rows = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { rows.push([' ', a[i]]); i++; j++; }
    else if (i < a.length && (j >= b.length || best[(i + 1) * width + j] >= best[i * width + j + 1])) rows.push(['-', a[i++]]);
    else rows.push(['+', b[j++]]);
  }
  return rows;
}

/** @returns {{path:string,creates:boolean,added?:number,removed?:number,rows?:{kind:string,text:string}[],more?:number,hidden?:string}} */
export function changePreview({ path, before = '', after = '' }) {
  const shown = { path: String(path || '').slice(0, 300), creates: !before };
  const old = String(before ?? ''), next = String(after ?? '');
  if (SECRET_FILE.test(shown.path)) return { ...shown, hidden: 'SECRET_FILE' };
  if (old.length > MAX_TEXT || next.length > MAX_TEXT) return { ...shown, hidden: 'TOO_LARGE' };
  if (old.includes('\0') || next.includes('\0')) return { ...shown, hidden: 'NOT_TEXT' };
  const a = linesOf(old), b = linesOf(next);
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const rows = [...a.slice(0, head).map(t => [' ', t]), ...compare(a.slice(head, a.length - tail), b.slice(head, b.length - tail)), ...a.slice(a.length - tail).map(t => [' ', t])];
  const near = new Uint8Array(rows.length);
  rows.forEach(([kind], i) => { if (kind !== ' ') near.fill(1, Math.max(0, i - CONTEXT), i + CONTEXT + 1); });
  const out = [];
  let more = 0;
  for (let i = 0; i < rows.length; i++) {
    if (!near[i]) { if (out.length && out.at(-1).kind !== 'gap') out.push({ kind: 'gap', text: '' }); continue; }
    if (out.length >= MAX_ROWS) { if (rows[i][0] !== ' ') more++; continue; }
    out.push({ kind: rows[i][0] === '+' ? 'add' : rows[i][0] === '-' ? 'remove' : 'same', text: rows[i][1].slice(0, MAX_LINE) });
  }
  if (out.at(-1)?.kind === 'gap') out.pop();
  // Checked on whole lines, before they are cut: a key must not become unrecognisable and slip through.
  const visible = rows.filter((_, i) => near[i]).map(r => r[1]).join('\n');
  if (SECRET_LINE.test(visible) || scanTextForSecrets(visible, shown.path).length) return { ...shown, hidden: 'SECRET_TEXT' };
  return { ...shown, added: rows.filter(r => r[0] === '+').length, removed: rows.filter(r => r[0] === '-').length, rows: out, ...(more ? { more } : {}) };
}
