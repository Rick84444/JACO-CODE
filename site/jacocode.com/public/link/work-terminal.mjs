// The raw side of Aura: a small terminal that opens when something runs on the computer and closes when it is done.
// It prints only what the computer reported. It is a picture of the work, never a place to type.
const SIGN = { running: '…', ok: 'ok', verified: 'ok ✓', unverified: 'ok ?', failed: 'fail', unknown: '??' };
export const CLOSE_MS = 1400;

export function createWorkTerminal(document, { title, words, t, prompt = 'aura', schedule = setTimeout, cancel = clearTimeout, now = Date.now }) {
  const make = (tag, css, text) => { const n = document.createElement(tag); if (css) n.className = css; if (text !== undefined) n.textContent = text; return n; };
  const box = make('details', 'term'), bar = make('summary'), name = make('span', 'term-title', title), sum = make('span', 'term-sum'), body = make('div', 'term-body');
  box.setAttribute('aria-label', t('Terminal: what Aura runs'));
  bar.append(name, sum);
  box.append(bar, body);
  const rows = [], started = now();
  let closing = null, touched = false;
  // Someone who opens or closes it by hand decides from then on.
  bar.addEventListener('click', () => { touched = true; });
  const label = state => t({ ok: 'done', verified: 'done and checked', unverified: 'done, not checked', failed: 'failed', unknown: 'unknown outcome', running: 'Running' }[state] || 'unknown outcome');
  const draw = row => {
    row.node.dataset.state = row.state;
    row.sign.textContent = SIGN[row.state] || '??';
    row.sign.title = label(row.state);
    row.said.textContent = label(row.state) + (Number.isInteger(row.exitCode) ? ' · exit ' + row.exitCode : '');
    const run = rows.filter(r => r.state === 'running').length, bad = rows.filter(r => ['failed', 'unknown'].includes(r.state)).length, proven = rows.filter(r => r.state === 'verified').length;
    box.dataset.state = run ? 'running' : bad ? 'failed' : 'done';
    sum.textContent = run ? t('running') : t('{n} steps · {s} s', { n: rows.length, s: Math.max(1, Math.round((now() - started) / 1000)) }) + (proven ? ' · ' + t('{n} checked', { n: proven }) : '') + (bad ? ' · ' + t('{n} failed', { n: bad }) : '');
  };
  const open = () => { cancel(closing); if (!touched) box.open = true; };
  const settle = () => { cancel(closing); if (!rows.some(r => r.state === 'running')) closing = schedule(() => { if (!touched) box.open = false; }, CLOSE_MS); };
  const terminal = {
    node: box,
    start(tool, target = '') {
      const node = make('div', 'term-row'), line = make('code', 'term-cmd'), sign = make('b', 'term-sign'), said = make('span', 'sr-only');
      line.append(make('i', '', prompt + ' › '), String(tool), target ? ' ' + target : '');
      node.append(line, sign, said, make('small', '', '# ' + words(tool)));
      body.append(node);
      const row = { tool, state: 'running', node, sign, said };
      rows.push(row);
      while (rows.length > 40) rows.shift().node.remove();
      open(); draw(row);
      body.scrollTop = body.scrollHeight;
    },
    end(tool, state, exitCode) {
      let row = rows.findLast(r => r.tool === tool && r.state === 'running');
      if (!row) { terminal.start(tool); row = rows.at(-1); }
      row.state = state; row.exitCode = exitCode;
      draw(row); settle();
    },
    /** The full list of a chat turn, as the computer reports it each time. */
    sync(steps) {
      steps.forEach((step, i) => {
        if (!rows[i]) terminal.start(step.name);
        if (rows[i] && rows[i].state !== step.state) { rows[i].state = step.state; draw(rows[i]); }
      });
      settle();
    },
    /** The receipts that came with the answer settle what the live list had not finished. Matched by tool, never by place. */
    receipts(list) {
      if (!rows.length) return terminal.sync(list);
      const left = [...list];
      for (const row of rows) { const i = left.findIndex(r => r.name === row.tool); if (i < 0) continue; const [found] = left.splice(i, 1); if (row.state === 'running') { row.state = found.state; draw(row); } }
      for (const extra of left) { terminal.start(extra.name); rows.at(-1).state = extra.state; draw(rows.at(-1)); }
      settle();
    },
    /** The connection or the turn ended while something still ran: nobody knows how it went, and it says so. */
    leave() { for (const row of rows) if (row.state === 'running') { row.state = 'unknown'; draw(row); } settle(); },
    get size() { return rows.length; },
  };
  return terminal;
}
