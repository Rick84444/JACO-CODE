// How a chat message is shown: plain text, inline code and fenced code blocks with a copy button.
// Message text is untrusted, so everything becomes text nodes. Links and HTML are never made from it.
export function messageParts(value) {
  const text = String(value ?? ''), parts = [], fence = /^```([^\n`]*)\n([\s\S]*?)(?:\n```[ \t]*$|$(?![\s\S]))/gm;
  let at = 0;
  for (const m of text.matchAll(fence)) {
    if (m.index > at) parts.push({ kind: 'text', text: text.slice(at, m.index) });
    parts.push({ kind: 'code', language: m[1].trim().slice(0, 24), text: m[2] });
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push({ kind: 'text', text: text.slice(at) });
  return parts.map(p => p.kind === 'text' ? { ...p, text: p.text.replace(/^\n+|\s+$/g, '') } : p).filter(p => p.text);
}

export function renderMessage(document, value, { copyLabel = 'Copy', copiedLabel = 'Copied', copy } = {}) {
  const body = document.createElement('div');
  body.className = 'msg-body';
  for (const part of messageParts(value)) {
    if (part.kind === 'code') {
      const box = document.createElement('figure'), head = document.createElement('figcaption'), button = document.createElement('button');
      const pre = document.createElement('pre'), code = document.createElement('code'), name = document.createElement('span');
      name.textContent = part.language || 'code';
      button.type = 'button';
      button.textContent = copyLabel;
      button.addEventListener('click', async () => { try { await copy(part.text); button.textContent = copiedLabel; } catch { /* the text can still be selected */ } });
      code.textContent = part.text;
      head.append(name, button);
      pre.append(code);
      box.append(head, pre);
      body.append(box);
      continue;
    }
    const p = document.createElement('p');
    for (const piece of part.text.split(/(`[^`\n]+`)/)) {
      if (!piece) continue;
      if (/^`[^`\n]+`$/.test(piece)) { const c = document.createElement('code'); c.textContent = piece.slice(1, -1); p.append(c); }
      else p.append(piece);
    }
    body.append(p);
  }
  return body;
}

const HIDDEN = {
  SECRET_FILE: 'This file can hold passwords or keys, so its text is not shown here. Check it on the computer before you approve.',
  SECRET_TEXT: 'The change seems to contain a password or key, so its text is not shown here. Check it on the computer before you approve.',
  TOO_LARGE: 'The change is too large to show here. Check it on the computer before you approve.',
  NOT_TEXT: 'This is not a text file, so the change cannot be shown.',
};
const MARK = { add: '+', remove: '−', same: ' ', gap: '⋯' };
/** One proposed file change: removed lines red, added lines green, and the sign beside them for those who do not see colour. */
export function renderChange(document, change, t = s => s) {
  const make = (tag, css, text) => { const n = document.createElement(tag); if (css) n.className = css; if (text !== undefined) n.textContent = text; return n; };
  const box = make('figure', 'change'), head = make('figcaption');
  head.append(make('span', 'change-path', String(change?.path || '')));
  box.append(head);
  if (change?.hidden || !Array.isArray(change?.rows)) { box.append(make('p', '', t(HIDDEN[change?.hidden] || HIDDEN.TOO_LARGE))); return box; }
  head.append(make('span', 'change-count', (change.creates ? t('New file') + ' · ' : '') + t('{a} lines added, {r} removed', { a: Number(change.added) || 0, r: Number(change.removed) || 0 })));
  const body = make('div', 'change-rows');
  body.tabIndex = 0;
  for (const row of change.rows.slice(0, 120)) {
    const kind = Object.hasOwn(MARK, row?.kind) ? row.kind : 'same', line = make('div', 'row ' + kind);
    line.append(make('i', '', MARK[kind]), make('code', '', String(row?.text ?? '')));
    body.append(line);
  }
  box.append(body);
  if (change.more > 0) box.append(make('p', '', t('{n} more changed lines are not shown here.', { n: change.more })));
  box.append(make('p', '', t('Nothing is changed until you approve.')));
  return box;
}
