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
