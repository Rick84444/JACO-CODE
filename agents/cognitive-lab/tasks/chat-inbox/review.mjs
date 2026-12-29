export const entry = 'chatInbox';
const T0 = Date.parse('2026-01-02T10:00:00.000Z'), MIN = 60000;
const iso = ms => new Date(ms).toISOString();
const id = n => 'm-' + String(n).padStart(10, '0');
const make = (n, over = {}) => ({ id: id(n), at: iso(T0 + n * MIN), kind: 'todo', to: ['chatgpt'], ...over });
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want) || `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`;
const ids = list => list.map(e => e.id);
export const cases = [
  { name: 'app names get one stable key', run: m => { const b = m.chatInbox();
    return same(['ChatGPT', 'Claude', 'Claude Code', 'Meta Muse', 'Muse', ' Gemini ', 'My  App!', '--', null, 5].map(b.appKey),
      ['chatgpt', 'claude', 'claude-code', 'muse', 'muse', 'gemini', 'my-app', '', '', '']); } },
  { name: 'a reply is read, anything else is not', run: m => { const b = m.chatInbox();
    return same([b.reply('RE m-00000000ab DONE: proof 1'), b.reply('re m-00000000ab accepted'), b.reply('RE m-00000000ab DECLINED\nno access'), b.reply('RE m-00000000ab PICKUP: Claude, first step'),
      b.reply('RE m-00000000ab BLOCKED: no access'), b.reply('RE m-00000000ab DONEISH'), b.reply('x RE m-00000000ab DONE'), b.reply('RE m-1 DONE'), b.reply(undefined)],
    [{ id: 'm-00000000ab', state: 'done', text: 'proof 1' }, { id: 'm-00000000ab', state: 'accepted', text: '' }, { id: 'm-00000000ab', state: 'declined', text: 'no access' }, { id: 'm-00000000ab', state: 'accepted', text: 'Claude, first step' }, { id: 'm-00000000ab', state: 'blocked', text: 'no access' }, null, null, null, null]); } },
  { name: 'only the addressed app, oldest first, at most max', run: m => { const b = m.chatInbox();
    const all = [make(3), make(1), make(2), make(0, { to: ['claude'] })];
    return same([ids(b.due(all, 'chatgpt', T0 + 5 * MIN)), ids(b.due(all, 'claude', T0 + 5 * MIN)), ids(b.due(all, 'muse', T0 + 5 * MIN))], [[id(1), id(2)], [id(0)], []]); } },
  { name: 'a task comes back until it is answered, a limited number of times', run: m => { const b = m.chatInbox(), now = T0 + 60 * MIN;
    const due = mail => b.due([make(1, { mail: { chatgpt: mail } })], 'chatgpt', now).length;
    return same([due({ n: 1, at: iso(now - 9 * MIN) }), due({ n: 1, at: iso(now - 10 * MIN) }), due({ n: 3, at: iso(now - 50 * MIN) }),
      due({ n: 1, at: iso(now - 50 * MIN), state: 'accepted' }), due({ n: 1, at: iso(now - 50 * MIN), state: 'declined' }), due({ n: 1, at: iso(now - 50 * MIN), state: 'blocked' })], [0, 1, 0, 0, 0, 0]); } },
  { name: 'a message is handed over once', run: m => { const b = m.chatInbox();
    return same([b.due([make(1, { kind: 'note' })], 'chatgpt', T0 + 90 * MIN).length, b.due([make(1, { kind: 'note', mail: { chatgpt: { n: 1, at: iso(T0 + MIN) } } })], 'chatgpt', T0 + 90 * MIN).length], [1, 0]); } },
  { name: 'one app takes a shared task, a refusal leaves it for the others', run: m => { const b = m.chatInbox(), now = T0 + 60 * MIN;
    const left = state => b.due([make(1, { to: ['chatgpt', 'claude'], mail: { chatgpt: { n: 1, at: iso(T0 + 2 * MIN), state } } })], 'claude', now).length;
    return same([left('accepted'), left('done'), left('declined'), left('blocked'), left(undefined)], [0, 0, 1, 1, 1]); } },
  { name: 'never its own, too old, or unreadable', run: m => { const b = m.chatInbox();
    const bad = [null, 7, {}, make(1, { app: 'chatgpt' }), make(1, { at: 'soon' }), make(1, { to: 'chatgpt' }), make(1, { at: iso(T0 - 8 * 24 * 60 * MIN) })];
    return same(ids(b.due([...bad, make(2, { app: 'claude' })], 'chatgpt', T0 + 5 * MIN)), [id(2)]); } },
  { name: 'the input is left as it was', run: m => { const b = m.chatInbox(), all = [make(3), make(1, { mail: { chatgpt: { n: 1, at: iso(T0) } } })], before = JSON.stringify(all);
    const got = ids(b.due(all, 'chatgpt', T0 + 60 * MIN)); return JSON.stringify(all) !== before ? 'input changed' : same(got, [id(1), id(3)]); } },
  { name: 'status follows the furthest answer', run: m => { const b = m.chatInbox(), two = ['chatgpt', 'claude'], at = iso(T0);
    const s = (to, mail, now = T0 + 5 * MIN) => b.status(make(1, { to, mail }), now);
    return same([b.status(make(1, { to: undefined })), s(two), s(two, { claude: { n: 1, at } }), s(two, { claude: { n: 1, at, state: 'accepted' } }), s(two, { chatgpt: { n: 1, at, state: 'accepted' }, claude: { n: 1, at, state: 'done' } }),
      s(two, { claude: { n: 1, at, state: 'declined' } }), s(two, { chatgpt: { n: 1, at, state: 'declined' }, claude: { n: 2, at, state: 'declined' } }),
      s(two, { chatgpt: { n: 3, at }, claude: { n: 1, at, state: 'declined' } }), s(two, { chatgpt: { n: 3, at } }), s(two, undefined, T0 + 32 * MIN), s(two, { claude: { n: 1, at, state: 'done_without_pickup' } }), s(two, { claude: { n: 1, at, state: 'blocked' } }), s(two, { chatgpt: { n: 1, at, state: 'accepted' }, claude: { n: 1, at, state: 'blocked' } })],
    [null, 'waiting', 'delivered', 'accepted', 'done', 'delivered', 'declined', 'unanswered', 'delivered', 'pickup_stale', 'done_without_pickup', 'blocked', 'accepted']); } },
  { name: 'limits can be set', run: m => { const b = m.chatInbox({ max: 1, againMs: MIN, times: 1, ttlMs: 2 * MIN });
    return same([ids(b.due([make(1), make(2)], 'chatgpt', T0 + 3 * MIN)), b.due([make(1)], 'chatgpt', T0 + 4 * MIN).length, b.due([make(3, { mail: { chatgpt: { n: 1, at: iso(T0) } } })], 'chatgpt', T0 + 4 * MIN).length], [[id(1)], 0, 0]); } },
  { name: 'an exact chat is addressed by app and name', run: m => { const b = m.chatInbox();
    return same([b.address('Claude / Project thread'), b.address('ChatGPT'), b.address(null), b.sameChat('Claude VS Code (goal)', 'claude vs code goal'), b.sameChat('A', 'B'), b.sameChat('', '')],
      [{ app: 'claude', chat: 'Project thread' }, { app: 'chatgpt', chat: '' }, { app: '', chat: '' }, true, false, false]); } },
  { name: 'only the exact chat is handed the task, a nameless one gets a notice', run: m => { const b = m.chatInbox(), now = T0 + 5 * MIN;
    const all = [make(1, { to: ['claude'], toChat: 'Project thread', app: 'claude' })];
    const n = (notice, at = now) => b.notices([{ ...all[0], notice }], 'claude', at).length;
    return same([ids(b.due(all, 'claude', now, 'project THREAD')), b.due(all, 'claude', now, 'VS Code').length, b.due(all, 'claude', now).length, ids(b.notices(all, 'claude', now)),
      b.notices(all, 'claude', now, 'VS Code').length, b.notices(all, 'chatgpt', now).length, n({ n: 1, at: iso(now - 9 * MIN) }), n({ n: 1, at: iso(now - 10 * MIN) }), n({ n: 2, at: iso(now - 19 * MIN) }), n({ n: 2, at: iso(now - 20 * MIN) }),
      b.notices([{ ...all[0], mail: { claude: { n: 1, at: iso(T0) } } }], 'claude', now + 60 * MIN).length, b.apps([...all, make(2), make(3)], now)],
    [[id(1)], 0, 0, [id(1)], 0, 0, 0, 1, 0, 1, 0, ['claude', 'chatgpt']]); } },
  { name: 'only the addressed chat and the holder can answer', run: m => { const b = m.chatInbox(), at = iso(T0);
    const e = make(1, { to: ['claude'], toChat: 'B', route: { next: [], tried: [{ to: ['claude'], toChat: 'A' }, { to: ['muse'] }] } });
    const why = (entry, app, chat, state = 'accepted') => b.refusal(entry, { app, chat, state });
    const held = make(1, { to: ['claude', 'chatgpt'], mail: { claude: { n: 1, at, state: 'accepted', picked: true, chat: 'A' } } });
    return same([why(e, 'claude', 'b'), why(e, 'claude', 'C'), why(e, 'claude', 'A', 'done'), why(e, 'muse', 'any', 'done'), why(e, 'chatgpt', 'B'),
      why(held, 'claude', 'A', 'done'), why(held, 'claude', 'B', 'done'), why(held, 'chatgpt', 'X'), why(held, 'chatgpt', 'X', 'done'), why(held, 'chatgpt', 'X', 'declined'),
      why({ ...e, route: { ...e.route, check: { reason: 'x' } } }, 'claude', 'B'), why(make(1, { to: undefined }), 'claude', 'B')],
    [null, 'WRONG_CHAT', 'ASSIGNMENT_MOVED', 'ASSIGNMENT_MOVED', 'NOT_ADDRESSED', null, 'TAKEN_BY_OTHER', 'TAKEN_BY_OTHER', 'TAKEN_BY_OTHER', null, 'NEEDS_CHECK', 'NOT_ADDRESSED']); } },
  { name: 'silence moves an untouched task, started work asks for a check', run: m => { const b = m.chatInbox(), next = { app: 'claude', chat: 'B' }, at = iso(T0);
    const go = (mail, minutes, route = { next: [next], tried: [] }, over = {}) => b.route(make(0, { route, mail: mail && { chatgpt: { n: 1, at, ...mail } }, ...over }), T0 + minutes * MIN);
    return same([go(null, 30), go(null, 31), go({ state: 'read' }, 31), go(null, 31, { next: [], tried: [] }), go(null, 31, { since: iso(T0 + 5 * MIN), next: [next], tried: [] }),
      go({ state: 'declined' }, 1), go({ state: 'blocked' }, 1), go({ state: 'blocked', picked: true }, 500), go({ state: 'declined', picked: true }, 500),
      go({ state: 'accepted', picked: true, answeredAt: iso(T0 + 10 * MIN) }, 130), go({ state: 'accepted', picked: true, answeredAt: iso(T0 + 10 * MIN) }, 131), go({ state: 'done', picked: true }, 500),
      go({ state: 'done_without_pickup' }, 500), go(null, 500, undefined, { route: undefined }), go(null, 500, { next: [next], tried: [], check: { reason: 'x' } }), go(null, 500, undefined, { kind: 'note' })],
    [null, { type: 'move', outcome: 'no_pickup', next }, { type: 'move', outcome: 'no_pickup', next }, { type: 'escalate', outcome: 'no_pickup' }, null,
      { type: 'move', outcome: 'declined', next }, { type: 'move', outcome: 'blocked', next }, { type: 'check', outcome: 'stopped_after_pickup' }, { type: 'check', outcome: 'stopped_after_pickup' },
      null, { type: 'check', outcome: 'work_stale' }, null, null, null, null, null]); } },
  { name: 'work that may have started is handed to nobody else', run: m => { const b = m.chatInbox(), at = iso(T0), now = T0 + 5 * MIN;
    const left = (mail, over = {}) => b.due([make(1, { to: ['chatgpt', 'claude'], mail: { chatgpt: { n: 1, at, ...mail } }, ...over })], 'claude', now).length;
    return same([left({ state: 'blocked' }), left({ state: 'blocked', picked: true }), left({ state: 'declined', picked: true }), left({}, { route: { next: [], tried: [], check: { reason: 'x' } } })], [1, 0, 0, 0]); } },
  { name: 'read, silent work and a needed check are told apart', run: m => { const b = m.chatInbox(), at = iso(T0);
    const s = (mail, minutes, route) => b.status(make(0, { route, mail: { chatgpt: { n: 1, at, ...mail } } }), T0 + minutes * MIN), check = { next: [], tried: [], check: { reason: 'x' } };
    return same([b.reply('RE m-00000000ab READ: seen').state, s({ state: 'read' }, 5), s({ state: 'read' }, 31), s({ state: 'accepted' }, 120), s({ state: 'accepted' }, 121), s({ state: 'declined', picked: true }, 5), s({}, 5, check), s({ state: 'done' }, 5, check)],
      ['read', 'read', 'pickup_stale', 'accepted', 'work_stale', 'needs_check', 'needs_check', 'done']); } },
];
