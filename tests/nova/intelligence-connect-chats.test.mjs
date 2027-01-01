// Intelligence Connect: goals as a tree, the assistants' messages on their goal, and links back into real chats.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chatApp, chatUrl } from '../../runtime/src/lib/chatLink.mjs';
import { intuitionTree, readMessage, stepOutline, wroteRecently } from '../../runtime/src/lib/intelligenceTree.mjs';
import { createSharedMemory } from '../../runtime/src/server/connected/sharedMemory.mjs';
import { readBreakdown, sharedBreakdown, subgoalOutline, subgoalPlan } from '../../runtime/src/lib/subgoals.mjs';
import { reverseGoalLayout } from '../../runtime/src/lib/reverseGoalLayout.mjs';
import { boardConversation } from '../../runtime/src/server/connected/boardConversation.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

const store = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-ic-')), 'm.json');
const noTeam = () => ({ talk: [] });

test('only a conversation on a known assistant site becomes a link', () => {
  assert.equal(chatUrl(' https://chatgpt.com/c/abc#x '), 'https://chatgpt.com/c/abc');
  assert.equal(chatUrl('https://claude.ai/code/project/p1?thread=t1'), 'https://claude.ai/code/project/p1?thread=t1');
  assert.equal(chatApp('https://claude.ai/chat/1'), 'Claude');
  for (const bad of ['http://chatgpt.com/c/1', 'https://chatgpt.com', 'https://chatgpt.com.evil.example/c/1', 'https://evil.example/chatgpt.com', 'https://user:pw@claude.ai/chat/1',
    'https://claude.ai:8443/chat/1', 'javascript:alert(1)', 'data:text/html,x', 'https://constructor/c/1', '', null, {}, 'https://claude.ai/' + 'a'.repeat(600)]) assert.equal(chatUrl(bad), null, String(bad).slice(0, 60));
});

test('a refused address never loses the note, and the operator\'s link wins and survives a restart', () => {
  const file = store(), m = createSharedMemory({ file });
  assert.equal(m.add({ text: 'first note', chat: 'ChatGPT', chatUrl: 'https://evil.example/c/1' }).chatUrl, undefined);
  assert.equal(m.add({ text: 'second note', chat: 'ChatGPT', chatUrl: 'https://chatgpt.com/c/one' }).chatUrl, 'https://chatgpt.com/c/one');
  const chat = memory => boardConversation({ memory, readTeam: noTeam }).chats[0];
  assert.deepEqual([chat(m).url, chat(m).linkedBy, chat(m).count], ['https://chatgpt.com/c/one', 'chat', 2]);
  assert.throws(() => m.linkChat({ chat: 'ChatGPT', url: 'https://evil.example/' }), /CHAT_URL_INVALID/);
  assert.throws(() => m.linkChat({ chat: 'Nobody', url: 'https://chatgpt.com/c/two' }), /CHAT_UNKNOWN/);
  m.linkChat({ chat: 'ChatGPT', url: 'https://chatgpt.com/c/two' });
  const again = createSharedMemory({ file });
  again.add({ text: 'third note', chat: 'ChatGPT', chatUrl: 'https://chatgpt.com/c/three' });
  assert.deepEqual([chat(again).url, chat(again).linkedBy], ['https://chatgpt.com/c/two', 'operator']);
  again.linkChat({ chat: 'ChatGPT', url: '' });
  assert.equal(chat(again).url, 'https://chatgpt.com/c/three');
});

test('memory and team messages are joined newest first; an unreadable team list is reported', () => {
  let t = Date.parse('2026-12-27T10:00:00Z');
  const m = createSharedMemory({ file: store(), now: () => new Date(t += 60000) });
  m.add({ text: 'on the goal', chat: 'Claude', goalId: 'goal:g1' });
  m.add({ text: 'please check this', chat: 'Operator', source: 'operator', goalId: 'g1' });
  const team = { talk: [{ id: 'M-1', at: '2026-12-27T12:00:00Z', from: 'muse', to: ['claude'], subject: 'S', text: 'from the team', on: null }] };
  const read = boardConversation({ memory: m, readTeam: () => team });
  assert.deepEqual(read.messages.map(x => x.text), ['from the team', 'please check this', 'on the goal']);
  assert.equal(read.messages[2].goalId, 'g1');
  assert.deepEqual(read.chats.map(c => c.name), ['Claude'], 'the operator is not listed as a chat to open');
  const broken = boardConversation({ memory: m, readTeam: () => { throw new Error('locked'); } });
  assert.deepEqual([broken.teamError, broken.messages.length], ['TEAM_BOARD_UNAVAILABLE', 2]);
});

test('plans with the same intuition share a root, and a step without evidence is not verified', () => {
  const node = (key, dependencies = [], more = {}) => ({ key, title: key, status: 'READY', dependencies, ...more });
  const plans = [
    { id: 'old', intuition: 'Clean desktop', objective: 'Clean desktop', status: 'ACTIVE', nodes: [] },
    { id: 'goal:a', strategicGoalId: 'a', intuition: 'First  customer', objective: 'Pilot', status: 'ACTIVE', nodes: [node('research'), node('page', ['research'], { status: 'VERIFIED', evidenceRefs: [] }), node('gone', [], { status: 'SUPERSEDED' })] },
    { id: 'b', intuition: 'first customer', objective: 'Billing', status: 'ACTIVE', nodes: [node('pay', [], { status: 'VERIFIED', evidenceRefs: ['action-1'] })] },
  ];
  const tree = intuitionTree(plans, [{ goalId: 'a', at: '2026-12-27T10:00:00Z' }]);
  assert.deepEqual(tree.map(r => r.plans.map(p => p.id)), [['goal:a', 'b'], ['old']], 'the discussed goal comes first');
  assert.deepEqual(tree[0].plans[0].steps.map(s => [s.key, s.depth, s.state]), [['page', 0, 'reported'], ['research', 1, 'pending']]);
  assert.deepEqual([tree[0].plans[0].messages, tree[0].plans[1].progress], [1, { verified: 1, total: 1 }]);
  assert.equal(stepOutline([node('x', ['y']), node('y', ['x'])]).length, 2, 'a cycle ends and hides nothing');
  assert.deepEqual(intuitionTree(null, null), []);
  assert.equal(intuitionTree([{ id: 'n1' }, { id: 'n2' }]).length, 2, 'goals without text are never merged');
});

test('structured notes read as a sentence and other text is shown as written', () => {
  const note = readMessage(JSON.stringify({ goalId: 'g', step: 'Check billing', state: 'WORKING', next: 'Read terms', scope: ['a'] }));
  assert.deepEqual(note, { headline: 'Check billing · WORKING', body: 'next: Read terms' });
  assert.deepEqual(readMessage('{not json'), { headline: '{not json', body: '' });
  const long = 'word '.repeat(100).trim();
  assert.ok(readMessage(long).headline.endsWith('…') && readMessage(long).body === long);
  assert.equal(wroteRecently({ lastAt: '2026-12-27T10:00:00Z' }, Date.parse('2026-12-27T10:30:00Z')), true);
  assert.equal(wroteRecently({ lastAt: null }, Date.now()), false);
});

test('a remote call can neither link a chat nor write as the operator', () => {
  for (const p of ['/api/aura/gameboard/conversation/link', '/api/aura/gameboard/conversation/message']) assert.equal(permittedRemoteCall('POST', p), false, p);
  const server = fs.readFileSync(new URL('../../runtime/server.ts', import.meta.url), 'utf8');
  for (const p of ['link', 'message']) {
    const at = server.indexOf(`app.post('/api/aura/gameboard/conversation/${p}', requireLocalUiSameOrigin`);
    assert.ok(at > 0 && server.slice(at, at + 200).includes('fromBoard(req)'), p);
  }
});

test('subgoals grow from the intuition: notes fold into one tree, the operator\'s words win, and done is only a report', () => {
  const m = createSharedMemory({ file: store() });
  const say = (value, source = 'assistant', chat = 'Claude') => m.add({ text: JSON.stringify(value), goalId: 'g1', source, chat });
  say({ subgoals: [{ id: 'pay', title: 'A customer can pay', under: null }, { id: 'terms', title: 'Terms decided', under: 'pay', doneWhen: 'Published' }, { id: 'lost', title: 'No parent', under: 'missing' }, { id: 'bad id', title: 'x' }, { id: 'untitled' }] });
  say({ intuition: 'A chat may not rename it' });
  say({ intuition: 'Profit every day', subgoals: [{ id: 'pay', title: 'Paying works' }] }, 'operator', 'Operator');
  say({ subgoals: [{ id: 'pay', title: 'Rewritten by a chat', under: 'terms', state: 'done' }] });
  const read = () => boardConversation({ memory: m, readTeam: noTeam }).breakdowns[0];
  assert.equal(read().intuition, 'Profit every day');
  assert.deepEqual(subgoalOutline(read().subgoals).map(s => [s.id, s.title, s.depth, s.state]),
    [['pay', 'Paying works', 0, 'done'], ['terms', 'Terms decided', 1, 'open'], ['lost', 'No parent', 0, 'open']]);
  const drawn = reverseGoalLayout(subgoalPlan('g1', 'Profit every day', read().subgoals));
  assert.equal(drawn.nodes.find(n => n.id === 'pay').status, 'reported', 'a chat\'s done is never drawn as verified');
  assert.equal(drawn.edges.length, 3);
  // A loop ends under the intuition, and a removed subgoal hands its children to it.
  say({ subgoals: [{ id: 'lost', under: 'terms' }, { id: 'terms', under: 'lost' }] });
  assert.equal(subgoalOutline(read().subgoals).length, 3);
  say({ subgoals: [{ id: 'pay', drop: true }] }, 'operator');
  assert.deepEqual(read().subgoals.map(s => s.id).sort(), ['lost', 'terms']);
  assert.equal(subgoalOutline(read().subgoals).length, 2);
  assert.equal(readBreakdown('{"subgoals": broken'), null);
  assert.equal(readBreakdown('about "subgoals"'), null);
});

test('plans with one intuition show the subgoals changed last, whatever else is said on them', () => {
  const note = (goalId, title, at) => ({ id: `${goalId}-${at}`, goalId, chat: 'Claude', source: 'assistant', kind: 'note', at, text: title.startsWith('{') ? title : JSON.stringify({ subgoals: [{ id: 'a', title }] }) });
  const at = minute => `2026-01-01T10:0${minute}:00.000Z`;
  const entries = [note('old', 'Older', at(1)), note('new', 'Newer', at(2)), { ...note('old', 'x', at(3)), text: 'just talking' }];
  const show = list => sharedBreakdown(boardConversation({ memory: { conversation: () => ({ entries: list, chatLinks: [] }) }, readTeam: noTeam }).breakdowns);
  assert.equal(show(entries).goalId, 'new');
  assert.equal(show([...entries, note('old', 'Edited', at(4))]).goalId, 'old');
  assert.equal(sharedBreakdown([]), null);
});

test('a task is claimed by the handover itself, and only the addressed app can answer it', () => {
  let t = Date.parse('2026-12-27T10:00:00Z');
  const m = createSharedMemory({ file: store(), now: () => new Date(t) });
  const task = m.add({ text: 'Check the sample', kind: 'todo', chat: 'Operator', source: 'operator', goalId: 'g1', to: ['ChatGPT', 'chatgpt'] });
  assert.deepEqual(task.to, ['chatgpt']);
  const state = () => boardConversation({ memory: m, readTeam: noTeam, now: t }).messages.find(x => x.id === task.id).delivery.state;
  assert.deepEqual([m.waitingApps(), m.deliver('claude'), state()], [['chatgpt'], [], 'waiting']);
  assert.deepEqual(m.deliver('chatgpt').map(x => [x.id, x.kind, x.fromOwner, x.goalId]), [[task.id, 'task', true, 'g1']]);
  assert.deepEqual([m.waitingApps(), state()], [[], 'accepted'], 'the handover itself is the pickup: the system records the claim');
  t += 11 * 60000;
  assert.equal(m.deliver('chatgpt').length, 0, 'a claimed task is not handed out again');
  m.add({ text: `RE ${task.id} DONE: not mine`, chat: 'Claude', app: 'claude' });
  m.add({ text: `RE ${task.id} DONE: no app known`, chat: 'ChatGPT' });
  assert.equal(state(), 'accepted', 'a name in the text is not an identity');
  const yes = m.add({ text: `RE ${task.id} ACCEPTED: starting`, chat: 'Work chat', app: 'chatgpt' });
  assert.deepEqual([yes.replyTo, yes.goalId, state()], [task.id, 'g1', 'accepted']);
  m.add({ text: `RE ${task.id} DONE: 7 of 7 passed`, chat: 'Work chat', app: 'chatgpt' });
  m.add({ text: `RE ${task.id} DECLINED: late`, chat: 'Work chat', app: 'chatgpt' });
  t += 60 * 60000;
  assert.deepEqual([state(), m.waitingApps()], ['done', []]);
  // Between chats: the sender is named and is never the owner.
  m.add({ text: 'Your turn', chat: 'Work chat', app: 'chatgpt', to: ['Meta Muse'] });
  assert.deepEqual(m.deliver('muse').map(x => [x.kind, x.from, x.fromOwner]), [['message', 'Work chat', false]]);
});

test('the handover claims the task: DONE after it is clean, DONE without it is flagged, claimed silence goes work-stale', () => {
  let t = Date.parse('2026-12-28T00:42:00Z');
  const m = createSharedMemory({ file: store(), now: () => new Date(t) });
  const stateOf = id => boardConversation({ memory: m, readTeam: noTeam, now: t }).messages.find(x => x.id === id).delivery.state;
  const task = m.add({ text: 'Fix the board', kind: 'todo', chat: 'Muse', app: 'muse', goalId: 'g1', to: ['Claude'] });
  m.deliver('claude');
  assert.equal(stateOf(task.id), 'accepted', 'no reply text is owed: the handover recorded the claim');
  t += 31 * 60000;
  assert.equal(stateOf(task.id), 'accepted', 'a claimed task is not stale for silence at half an hour');
  t += 91 * 60000;
  assert.equal(stateOf(task.id), 'work_stale', 'claimed and then silent for two hours is a check, not a quiet wait');
  const pickup = m.add({ text: `RE ${task.id} PICKUP: Claude, reproducing first`, chat: 'Claude work', app: 'claude' });
  assert.deepEqual([pickup.replyTo, stateOf(task.id)], [task.id, 'accepted'], 'an explicit PICKUP still answers, and binds the claim to the chat that works');
  m.add({ text: `RE ${task.id} DONE: fixed, tests green`, chat: 'Claude work', app: 'claude' });
  assert.equal(stateOf(task.id), 'done');
  // A DONE from an app the task was never handed to is evidence, never a clean completion.
  const skipped = m.add({ text: 'Check the screen', kind: 'todo', chat: 'Muse', app: 'muse', goalId: 'g1', to: ['ChatGPT'] });
  const late = m.add({ text: `RE ${skipped.id} DONE: looked fine`, chat: 'ChatGPT', app: 'chatgpt' });
  assert.equal(late.pickupMissing, true);
  assert.equal(stateOf(skipped.id), 'done_without_pickup');
  // An app that got stuck says so; when it picks the task up again and finishes, that counts.
  const hard = m.add({ text: 'Read the screen', kind: 'todo', chat: 'Muse', app: 'muse', goalId: 'g1', to: ['ChatGPT'] });
  m.add({ text: `RE ${hard.id} BLOCKED: no window chosen`, chat: 'ChatGPT', app: 'chatgpt' });
  assert.equal(stateOf(hard.id), 'blocked');
  assert.deepEqual(m.deliver('chatgpt'), [], 'a blocked task is not handed over again');
  const solved = m.add({ text: `RE ${hard.id} DONE: window chosen, read`, chat: 'ChatGPT', app: 'chatgpt' });
  assert.deepEqual([solved.pickupMissing, stateOf(hard.id)], [undefined, 'done']);
  assert.deepEqual(m.deliver('chatgpt'), [], 'flagged done still stops redelivery');
  assert.deepEqual(m.deliver('muse', { chat: 'Muse' }).map(x => [x.from, x.fromOwner, /reported since|is blocked/.exec(x.text)?.[0]]), [['JACO', false, 'reported since'], ['JACO', false, 'is blocked']], 'the sender is told about the claimed task that went quiet and the blocked task');
  assert.deepEqual(m.waitingApps(), []);
});

test('two chats of one app: only the named chat gets the task and can answer for it', () => {
  let t = Date.parse('2026-12-28T20:49:00Z');
  const file = store(), m = createSharedMemory({ file, now: () => new Date(t) });
  const delivery = id => boardConversation({ memory: m, readTeam: noTeam, now: t }).messages.find(x => x.id === id).delivery;
  const task = m.add({ text: 'Finish the draft', kind: 'todo', chat: 'Screen Lab', app: 'chatgpt', goalId: 'g1', to: ['Claude / Project thread'] });
  assert.deepEqual([task.to, task.toChat], [['claude'], 'Project thread']);
  assert.deepEqual(m.deliver('claude', { chat: 'VS Code' }), [], 'another chat of the app is not handed it');
  const [notice, ...more] = m.deliver('claude');
  assert.deepEqual([notice.kind, notice.forChat, more.length], ['notice', 'Project thread', 0]);
  assert.doesNotMatch(JSON.stringify(notice), /Finish the draft/, 'a chat without a name learns who it is for, not what it says');
  assert.equal(m.deliver('claude').length, 0, 'and not on every call');
  const wrong = m.add({ text: `RE ${task.id} PICKUP: I take it`, chat: 'VS Code', app: 'claude' });
  assert.deepEqual([wrong.replyRefused, wrong.replyTo, delivery(task.id).state], ['WRONG_CHAT', undefined, 'waiting']);
  assert.deepEqual(m.deliver('claude', { chat: 'project thread' }).map(x => [x.id, x.kind]), [[task.id, 'task']]);
  m.add({ text: `RE ${task.id} READ`, chat: 'Project thread', app: 'claude' });
  assert.equal(delivery(task.id).state, 'accepted', 'the handover already took it; a READ adds nothing');
  const taken = m.add({ text: `RE ${task.id} PICKUP: starting`, chat: 'Project thread', app: 'claude', to: ['ChatGPT'] });
  assert.deepEqual([delivery(task.id).state, taken.toChat], ['accepted', 'Screen Lab'], 'the receipt goes to the chat that asked');
  m.add({ text: `RE ${task.id} READ`, chat: 'Project thread', app: 'claude' });
  assert.equal(delivery(task.id).state, 'accepted', 'a late READ takes nothing back');
  m.add({ text: `RE ${task.id} DONE: merged`, chat: 'Project thread', app: 'claude' });
  assert.equal(createSharedMemory({ file }).conversation().entries[0].mail.claude.state, 'done', 'and it survives a restart');
  // Addressed to the app only: the first chat that takes it holds it.
  const shared = m.add({ text: 'Anyone', kind: 'todo', chat: 'Screen Lab', app: 'chatgpt', to: ['Claude'] });
  m.add({ text: `RE ${shared.id} PICKUP`, chat: 'A', app: 'claude' });
  assert.equal(m.add({ text: `RE ${shared.id} DONE: also me`, chat: 'B', app: 'claude' }).replyRefused, 'TAKEN_BY_OTHER');
  assert.equal(delivery(shared.id).state, 'accepted');
  assert.throws(() => m.add({ text: 'mixed', kind: 'todo', to: ['Claude / A', 'ChatGPT'] }), /MEMORY_ADDRESS_INVALID/);
  assert.throws(() => m.add({ text: 'nobody first', kind: 'todo', fallback: ['ChatGPT'] }), /MEMORY_ADDRESS_INVALID/);
  assert.throws(() => m.add({ text: 'back to me', kind: 'todo', chat: 'Lead', app: 'claude', to: ['ChatGPT'], fallback: ['Claude'] }), /MEMORY_FALLBACK_NEEDS_CHAT/, 'a route nobody can receive is refused, not used up');
  const back = m.add({ text: 'to my other chat', kind: 'todo', chat: 'Lead', app: 'claude', to: ['ChatGPT / Same'], fallback: ['Claude / Backup'] });
  m.add({ text: `RE ${back.id} DECLINED`, chat: 'Same', app: 'chatgpt' });
  assert.ok(m.deliver('claude', { chat: 'Backup' }).some(x => x.id === back.id), 'an exact chat of the same app can take over');
  m.add({ text: 'hello', chat: 'Same', app: 'claude' });
  assert.deepEqual(boardConversation({ memory: m, readTeam: noTeam, now: t }).chats.find(c => c.name === 'Same').apps, ['chatgpt', 'claude'], 'one name in two apps is two addresses');
});

test('silence hands a task to the next named chat, started work never moves, and the sender is told', () => {
  let t = Date.parse('2026-12-28T21:00:00Z');
  const minutes = n => { t += n * 60000; };
  const file = store(), m = createSharedMemory({ file, now: () => new Date(t) });
  const delivery = id => boardConversation({ memory: m, readTeam: noTeam, now: t }).messages.find(x => x.id === id).delivery;
  const say = (id, state, chat, app) => m.add({ text: `RE ${id} ${state}: x`, chat, app });
  const ask = (text, fallback = []) => m.add({ text, kind: 'todo', chat: 'Lead', app: 'muse', goalId: 'g1', to: ['Claude / One'], fallback }).id;
  const told = () => m.deliver('muse', { chat: 'Lead' }).map(x => x.text);

  const quiet = ask('Quiet', ['ChatGPT / Two']);
  // Silence is the addressed chat never connecting at all: a chat that does
  // connect takes the task with the handover, so there is nothing to wait for.
  minutes(30); assert.deepEqual(delivery(quiet).tried, undefined);
  minutes(1);
  assert.deepEqual(m.waitingApps(), ['chatgpt']);
  assert.deepEqual([delivery(quiet).state, delivery(quiet).toChat, delivery(quiet).tried.map(x => [x.toChat, x.outcome])], ['waiting', 'Two', [['One', 'no_pickup']]]);
  const [given] = createSharedMemory({ file, now: () => new Date(t) }).deliver('chatgpt', { chat: 'Two' });
  assert.deepEqual([given.id, given.triedBefore], [quiet, [{ to: 'One', outcome: 'no_pickup' }]], 'the move is saved, and the next chat sees who had it');
  assert.equal(say(quiet, 'PICKUP', 'One', 'claude').replyRefused, 'ASSIGNMENT_MOVED', 'the old assignment has ended');
  assert.equal(delivery(quiet).state, 'accepted', 'the handover to Two claimed it');
  assert.equal(say(quiet, 'DONE', 'One', 'claude').replyRefused, 'ASSIGNMENT_MOVED');
  assert.equal(delivery(quiet).state, 'needs_check', 'the old chat may have done it, so the new one must not repeat it');
  assert.equal(say(quiet, 'PICKUP', 'Two', 'chatgpt').replyRefused, 'NEEDS_CHECK');
  minutes(11); assert.deepEqual(m.deliver('chatgpt', { chat: 'Two' }), []);
  assert.match(told()[0], /reported it done after it was handed on/);

  const started = ask('Started', ['ChatGPT / Two']);
  say(started, 'PICKUP', 'One', 'claude'); minutes(121);
  assert.deepEqual([delivery(started).state, delivery(started).tried], ['work_stale', undefined]);
  assert.match(told()[0], /Check the result/); assert.deepEqual(told(), [], 'told once');
  say(started, 'DECLINED', 'One', 'claude'); minutes(300);
  assert.deepEqual([delivery(started).state, m.deliver('chatgpt', { chat: 'Two' })], ['needs_check', []]);
  told();

  const refused = ask('Refused', ['ChatGPT / Two']);
  say(refused, 'DECLINED', 'One', 'claude');
  assert.equal(delivery(refused).toChat, 'Two', 'a refusal moves it at once');
  minutes(31);
  assert.equal(delivery(refused).state, 'pickup_stale');
  assert.match(told()[0], /No further recipient/);
});

test('tasks saved before exact chats keep their old behaviour', () => {
  const file = store(), at = '2026-12-01T10:00:00.000Z';
  fs.writeFileSync(file, JSON.stringify({ entries: [{ id: 'm-00000000aa', at, kind: 'todo', text: 'old', chat: 'Muse', app: 'muse', source: 'assistant', to: ['claude'] }] }));
  const m = createSharedMemory({ file, now: () => new Date('2026-12-01T12:00:00Z') });
  assert.deepEqual([m.waitingApps(), m.conversation().entries.length], [['claude'], 1], 'not moved and nobody is flooded with old escalations');
  assert.equal(m.deliver('claude').length, 1);
});

test('random chats, clocks and answers: one task never gets two holders and never waits past its last route', () => {
  let seed = 20261228;
  const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, (seed >> 12) % n);
  const people = [['claude', 'One'], ['claude', 'Two'], ['chatgpt', 'Three'], ['muse', 'Four']];
  let pickups = 0, moves = 0, refusals = 0;
  for (let run = 0; run < 60; run++) {
    let t = Date.parse('2026-12-28T10:00:00Z');
    const m = createSharedMemory({ file: store(), now: () => new Date(t) });
    const order = [...people].sort(() => rnd(3) - 1), route = order.slice(0, 1 + rnd(4));
    const { id } = m.add({ text: 'secret task text', kind: 'todo', chat: 'Lead', app: 'gemini', goalId: 'g1', to: [route[0].join(' / ')], fallback: route.slice(1).map(p => p.join(' / ')) });
    // The oracle keeps its own books from what each chat is told, never from the store.
    let holder = null, finished = false, late = false;
    for (let step = 0; step < 40; step++) {
      t += rnd(12) * 60000;
      const [app, chat] = people[rnd(4)], me = `${app}/${chat}`;
      const got = m.deliver(app, rnd(4) ? { chat } : {});
      for (const x of got.filter(x => x.id === id)) {
        if (x.kind === 'notice') { assert.doesNotMatch(x.text, /secret/); continue; }
        assert.equal(x.forChat, chat, `run ${run}`);
        assert.ok(!holder || holder === me, `run ${run}: handed to ${me} while ${holder} has it`);
        if (!holder) { pickups++; holder = me; } // the handover itself is the pickup
      }
      const state = ['READ', 'PICKUP', 'DONE', 'BLOCKED', 'DECLINED'][rnd(5)];
      if (rnd(3)) continue;
      const answer = m.add({ text: `RE ${id} ${state}: x`, chat, app });
      if (answer.replyRefused) { refusals++; late ||= state === 'DONE' && answer.replyRefused === 'ASSIGNMENT_MOVED'; continue; }
      if (state === 'PICKUP') { assert.ok(!holder || holder === me, `run ${run}: second holder`); if (!holder) pickups++; holder = me; }
      if (state === 'DONE') finished = true;
      // A holder that declines or blocks after claiming does not free the task:
      // it waits for the sender's check, exactly as a pickup followed by a stop
      // always did. Only a task nobody ever claimed travels its route.
    }
    t += 5 * 31 * 60000 * 2;
    for (let i = 0; i < 5; i++) { m.waitingApps(); t += 31 * 60000; }
    const shown = boardConversation({ memory: m, readTeam: noTeam, now: t }).messages.find(x => x.id === id).delivery;
    moves += shown.tried?.length || 0;
    // A claimed task that stopped is a check, not a route: its remaining route
    // stays unused on purpose until the sender has checked what happened.
    if (!holder && !finished && !late && shown.state !== 'needs_check') assert.ok(!shown.next, `run ${run}: a route was left unused while it waited`);
    if (late && !finished) assert.equal(shown.state, 'needs_check', `run ${run}: a late result must be checked`);
    assert.ok(finished || ['pickup_stale', 'unanswered', 'declined', 'blocked', 'needs_check', 'work_stale'].includes(shown.state), `run ${run}: quiet wait in ${shown.state}`);
  }
  assert.ok(pickups > 10 && moves > 20 && refusals > 50, `the runs must exercise the rules: ${JSON.stringify({ pickups, moves, refusals })}`);
});
