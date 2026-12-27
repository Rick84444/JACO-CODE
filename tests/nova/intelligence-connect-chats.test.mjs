// Intelligence Connect: goals as a tree, the assistants' messages on their goal, and links back into real chats.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chatApp, chatUrl } from '../../runtime/src/lib/chatLink.mjs';
import { intuitionTree, readMessage, stepOutline, wroteRecently } from '../../runtime/src/lib/intelligenceTree.mjs';
import { createSharedMemory } from '../../runtime/src/server/connected/sharedMemory.mjs';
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
