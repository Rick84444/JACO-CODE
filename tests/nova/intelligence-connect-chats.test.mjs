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

test('a task is handed to the addressed app, comes back until answered, and only that app can answer it', () => {
  let t = Date.parse('2026-12-27T10:00:00Z');
  const m = createSharedMemory({ file: store(), now: () => new Date(t) });
  const task = m.add({ text: 'Check the sample', kind: 'todo', chat: 'Operator', source: 'operator', goalId: 'g1', to: ['ChatGPT', 'chatgpt'] });
  assert.deepEqual(task.to, ['chatgpt']);
  const state = () => boardConversation({ memory: m, readTeam: noTeam, now: t }).messages.find(x => x.id === task.id).delivery.state;
  assert.deepEqual([m.waitingApps(), m.deliver('claude'), state()], [['chatgpt'], [], 'waiting']);
  assert.deepEqual(m.deliver('chatgpt').map(x => [x.id, x.kind, x.fromOwner, x.goalId]), [[task.id, 'task', true, 'g1']]);
  assert.deepEqual([m.waitingApps(), state()], [[], 'delivered']);
  t += 11 * 60000;
  assert.equal(m.deliver('chatgpt').length, 1, 'not answered, so it comes back');
  m.add({ text: `RE ${task.id} DONE: not mine`, chat: 'Claude', app: 'claude' });
  m.add({ text: `RE ${task.id} DONE: no app known`, chat: 'ChatGPT' });
  assert.equal(state(), 'delivered', 'a name in the text is not an identity');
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

test('pickup comes before done: PICKUP is recorded, DONE without it is flagged, silence goes stale', () => {
  let t = Date.parse('2026-12-28T00:42:00Z');
  const m = createSharedMemory({ file: store(), now: () => new Date(t) });
  const stateOf = id => boardConversation({ memory: m, readTeam: noTeam, now: t }).messages.find(x => x.id === id).delivery.state;
  const task = m.add({ text: 'Fix the board', kind: 'todo', chat: 'Muse', app: 'muse', goalId: 'g1', to: ['Claude'] });
  m.deliver('claude');
  assert.equal(stateOf(task.id), 'delivered');
  t += 31 * 60000;
  assert.equal(stateOf(task.id), 'pickup_stale', 'no pickup after half an hour is an escalation, not a quiet wait');
  const pickup = m.add({ text: `RE ${task.id} PICKUP: Claude, reproducing first`, chat: 'Claude work', app: 'claude' });
  assert.deepEqual([pickup.replyTo, stateOf(task.id)], [task.id, 'accepted']);
  m.add({ text: `RE ${task.id} DONE: fixed, tests green`, chat: 'Claude work', app: 'claude' });
  assert.equal(stateOf(task.id), 'done');
  // A DONE from an app that never picked the task up is evidence, never a clean completion.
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
  assert.deepEqual(m.waitingApps(), [], 'flagged done still stops redelivery');
});
