// The computer's own work terminal, seen from the phone or the browser: the same rows, in the same order, as the PowerShell
// window on the computer. It only shows. It asks the computer once a minute while it is open and visible, and the computer
// stops sending shortly after nobody asks.
export const RENEW_MS = 60_000, MAX_ROWS = 600;
const KINDS = new Set(['note', 'say', 'cmd', 'out', 'ok', 'warn', 'bad']);

export function createScreenTerminal(document, { t, ask, into = null, visible = () => document.visibilityState === 'visible', schedule = setTimeout, cancel = clearTimeout }) {
  const make = (tag, css, text) => { const n = document.createElement(tag); if (css) n.className = css; if (text !== undefined) n.textContent = text; return n; };
  const box = make('section', 'screen-term'), bar = make('button', 'screen-bar'), name = make('span', 'term-title'), state = make('span', 'term-sum');
  const area = make('div', 'screen-area'), body = make('div', 'screen-body'), down = make('button', 'screen-down', t('New lines below')), note = make('p', 'screen-note', t('Shows what JACO runs on the computer. Nothing can be typed here.'));
  let open = false, title = '', timer = null, last = 0, asking = false, turn = 0, connected = false, running = 0;
  bar.type = down.type = 'button';
  bar.setAttribute('aria-expanded', 'false'); bar.setAttribute('aria-controls', 'screenRows');
  body.id = 'screenRows'; body.tabIndex = 0;
  body.setAttribute('role', 'log'); body.setAttribute('aria-live', 'off'); body.setAttribute('aria-label', t('What runs on the computer'));
  area.hidden = down.hidden = true;
  bar.append(name, state); area.append(body, down, note); box.append(bar, area);
  const atEnd = () => body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  const follow = () => { body.scrollTop = body.scrollHeight; down.hidden = true; };
  const say = (text, kind) => { state.textContent = t(text); box.dataset.state = kind; };
  const live = () => { if (open && connected) say(running > 0 ? 'running' : 'live', running > 0 ? 'running' : 'live'); };
  function add(rows) {
    const stay = atEnd();
    let added = 0;
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.n) || row.n <= last || !KINDS.has(row.k)) continue;
      last = row.n; added++;
      if (row.k === 'cmd') running++;
      if (row.end) running = Math.max(0, running - 1);
      const line = make('div', 'screen-row');
      line.dataset.k = row.k;
      if (row.p) line.append(make('i', '', String(row.p)));
      line.append(String(row.t ?? ''));
      body.append(line);
    }
    while (body.children.length > MAX_ROWS) body.firstChild.remove();
    if (added) { if (stay) follow(); else down.hidden = false; }
    live();
  }
  async function renew() {
    cancel(timer);
    if (!open || !visible() || asking) return;
    const mine = turn;
    asking = true;
    if (!connected) say('Connecting…', 'waiting');
    try {
      const answer = await ask();
      if (mine !== turn || !open) return;
      if (!Array.isArray(answer?.rows)) throw Error('SCREEN_NOT_SUPPORTED');
      // Rows can have passed while nobody looked. The gap is said, never hidden.
      if (last && answer.rows.length && answer.rows[0].n > last + 1) body.append(Object.assign(make('div', 'screen-row', t('… some lines were not shown while the terminal was closed')), {}));
      connected = true;
      if (!last && !answer.rows.length) say('live', 'live');
      add(answer.rows);
    } catch (error) {
      if (mine !== turn || !open) return;
      connected = false;
      say(/NOT_PERMITTED|SCREEN_NOT_SUPPORTED|HTTP_40|INVALID_JSON/.test(String(error?.message)) ? 'Update JACO on the computer to see the terminal here' : 'No contact with the computer', 'failed');
    } finally {
      if (mine === turn) { asking = false; if (open && visible()) timer = schedule(() => void renew(), RENEW_MS); }
    }
  }
  function show(on) {
    open = on;
    area.hidden = !on; bar.setAttribute('aria-expanded', String(on)); box.classList.toggle('open', on);
    if (on) { follow(); box.scrollIntoView?.({ block: 'end' }); void renew(); } else { cancel(timer); connected = false; turn++; asking = false; running = 0; say('Show', 'closed'); }
  }
  bar.addEventListener('click', () => show(!open));
  down.addEventListener('click', follow);
  body.addEventListener('scroll', () => { if (atEnd()) down.hidden = true; });
  document.addEventListener('visibilitychange', () => { if (visible()) void renew(); else { cancel(timer); if (open) { connected = false; say('Paused', 'waiting'); } } });
  say('Show', 'closed');
  into?.append(box);
  return {
    node: box,
    rows(list) { if (open && Array.isArray(list)) add(list); },
    /** Another computer, or the connection came back or was lost. */
    computer(label, ready) {
      const changed = label !== title;
      title = label; name.textContent = t('Terminal') + ' · ' + label;
      if (changed) { body.replaceChildren(); last = 0; }
      turn++; asking = false; connected = false; running = 0; cancel(timer);
      if (!open) return;
      if (ready) void renew(); else say('No contact with the computer', 'failed');
    },
    get open() { return open; },
  };
}
