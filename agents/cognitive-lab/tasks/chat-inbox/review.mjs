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
];
