import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { changePreview } from '../../runtime/src/lib/changePreview.mjs';
import { createChatProgress } from '../../runtime/src/server/connected/chatProgress.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';
import { validateHostProgress, permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { auraChatViaSeer } from '../../agents/lib/aura-seer-chat.mjs';

const id = 'turn-12345678', device = 'abcdefghijklmnopqr';

test('a proposed change shows what is removed and added, with little around it', () => {
  const before = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') + '\n';
  const change = changePreview({ path: 'a.txt', before, after: before.replace('line 15\n', 'line fifteen\nand more\n') });
  assert.deepEqual([change.added, change.removed, change.creates], [2, 1, false]);
  assert.deepEqual(change.rows.map(r => r.kind), ['same', 'same', 'remove', 'add', 'add', 'same', 'same']);
  assert.equal(change.rows[2].text, 'line 15');
  const two = changePreview({ path: 'a.txt', before, after: before.replace('line 2\n', 'x\n').replace('line 27\n', 'y\n') });
  assert.equal(two.rows.filter(r => r.kind === 'gap').length, 1);
  assert.deepEqual(changePreview({ path: 'new.txt', after: 'one\ntwo\n' }).rows, [{ kind: 'add', text: 'one' }, { kind: 'add', text: 'two' }]);
  assert.equal(changePreview({ path: 'crlf.txt', before: 'a\r\nb\r\n', after: 'a\nb\n' }).rows.length, 0);
});

test('rebuilding the new text from a complete preview gives exactly the proposal', () => {
  let seed = 7;
  const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 200; round++) {
    const a = Array.from({ length: random(9) }, () => 'abc'[random(3)]), b = Array.from({ length: random(9) }, () => 'abc'[random(3)]);
    const { rows, added, removed } = changePreview({ path: 'x', before: a.join('\n'), after: b.join('\n') });
    if (rows.some(r => r.kind === 'gap') || !rows.length) continue;
    const kept = rows.filter(r => r.kind === 'same').map(r => r.text);
    const next = rows.filter(r => r.kind !== 'remove').map(r => r.text), old = rows.filter(r => r.kind !== 'add').map(r => r.text);
    assert.ok(b.join('\n').includes(next.join('\n')) && a.join('\n').includes(old.join('\n')), JSON.stringify({ a, b, rows }));
    assert.equal(a.length - removed, b.length - added);
    assert.ok(kept.length <= Math.min(a.length, b.length));
  }
});

test('text that can hold a password or key never leaves the computer in a preview', () => {
  const hidden = input => { const c = changePreview(input); assert.equal(c.rows, undefined); return c.hidden; };
  for (const file of ['.env', 'app/.env.local', 'keys/server.pem', 'C:\\x\\id_ed25519', 'credentials.json']) assert.equal(hidden({ path: file, after: 'A=1' }), 'SECRET_FILE', file);
  assert.equal(hidden({ path: 'config.txt', after: 'password = hunter2hunter2' }), 'SECRET_TEXT');
  assert.equal(hidden({ path: 'config.txt', after: 'x'.repeat(300) + ' ghp_' + 'a'.repeat(36) }), 'SECRET_TEXT', 'also beyond the length that is shown');
  assert.equal(hidden({ path: 'big.txt', after: 'x'.repeat(600 * 1024) }), 'TOO_LARGE');
  assert.equal(hidden({ path: 'a.bin', after: 'a\0b' }), 'NOT_TEXT');
  const long = changePreview({ path: 'long.txt', after: Array.from({ length: 500 }, (_, i) => 'row ' + i).join('\n') });
  assert.equal(long.rows.length, 80);
  assert.equal(long.more, 420);
  assert.ok(JSON.stringify(changePreview({ path: 'w', after: Array(500).fill('é"\\'.repeat(400)).join('\n') })).length < 40_000);
});

test('progress keeps names and outcomes only, for a valid turn, and forgets', () => {
  let at = 0;
  const progress = createChatProgress({ now: () => at });
  assert.equal(progress.start('../x'), null);
  const step = progress.start(id);
  step({ name: 'health', state: 'running', args: { secret: 'no' } });
  step({ name: 'health', state: 'ok' });
  step({ name: 'bad name', state: 'ok' });
  step({ name: 'health', state: 'odd' });
  assert.deepEqual(progress.read(id), { steps: [{ name: 'health', state: 'ok' }] });
  at = 7 * 60_000;
  assert.deepEqual(progress.read(id), { steps: [] });
});

test('Aura reports each tool as it starts and ends, and a broken display never stops the answer', async () => {
  const run = onStep => {
    let round = 0;
    return auraChatViaSeer({ message: 'status', onStep, toolbox: { tools: { health: { description: 'read', run: async () => ({ ok: true }) } } },
      complete: async () => ({ text: round++ ? 'All fine.' : 'TOOL_CALL {"name":"health","args":{}}', provider: 't', model: 't', local: true }) });
  };
  const steps = [];
  const result = await run(s => steps.push(s));
  assert.equal(result.toolReceipts.length, 1, JSON.stringify(result.reply));
  assert.deepEqual(steps, [{ name: 'health', state: 'running' }, { name: 'health', state: 'ok' }]);
  assert.equal((await run(() => { throw Error('display'); })).reply, 'All fine.');
});

test('the computer passes the steps on during the turn, and nothing after the answer', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-progress-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'link', 'host.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hostToken: 'd'.repeat(90), deviceId: device, origin: 'https://jacocode.com' }));
  class Ws extends EventEmitter { constructor() { super(); this.readyState = 1; this.sent = []; } send(x) { this.sent.push(JSON.parse(x)); } close() { this.readyState = 3; } }
  const ws = new Ws();
  let finish, chatBody, reads = 0;
  const host = createJacoLinkHost({ file, schedule: () => 1, cancel: () => {}, websocketFactory: () => ws, fetchImpl: async (url, options) => {
    if (String(url).endsWith('/api/aura/chat')) { chatBody = JSON.parse(options.body); return new Promise(done => { finish = () => done(Response.json({ reply: 'ok' })); }); }
    if (String(url).endsWith('/api/aura/chat/progress/' + id)) { reads++; return Response.json({ steps: [{ name: 'health', state: 'running' }] }); }
    return Response.json({ items: [] });
  } });
  t.after(() => host.stop());
  host.resume();
  ws.emit('message', JSON.stringify({ type: 'rpc', id, method: 'POST', path: '/api/aura/chat', body: { message: 'hi', turnId: 'someone-elses-turn' } }));
  await new Promise(r => setTimeout(r, 2400));
  assert.equal(chatBody.turnId, id, 'the turn is named by the computer, never by the page');
  assert.ok(reads >= 2);
  assert.deepEqual(ws.sent.filter(m => m.type === 'rpc_progress'), [{ type: 'rpc_progress', id, steps: [{ name: 'health', state: 'running' }] }], 'only a change is sent');
  finish();
  await new Promise(r => setTimeout(r, 1300));
  assert.equal(ws.sent.at(-1).type, 'rpc_result');
});

test('the relay gives steps only to the browser that waits for them, and the answer still arrives', async () => {
  assert.equal(permittedRemoteCall('GET', '/api/aura/chat/progress/' + id), false, 'a page cannot ask for turns itself');
  assert.equal(validateHostProgress({ type: 'rpc_progress', id, steps: [{ name: 'a b', state: 'ok' }] }), null);
  assert.deepEqual(validateHostProgress({ type: 'rpc_progress', id, text: 'x', steps: [{ name: 'health', state: 'ok', args: 'x' }] }), { type: 'rpc_progress', id, steps: [{ name: 'health', state: 'ok' }] });
  const socket = (role, sessionId, deviceId = null) => ({ a: { role, sessionId, deviceId, pending: [] }, sent: [], deserializeAttachment() { return this.a; }, serializeAttachment(v) { this.a = structuredClone(v); }, send(x) { this.sent.push(JSON.parse(x)); }, close() {} });
  const host = socket('host', 'h1', device), other = socket('host', 'h2', 'qrstuvwxyzabcdefgh'), mine = socket('phone', 'p1'), second = socket('phone', 'p2');
  const data = new Map(), storage = { get: async k => data.get(k), put: async (k, v) => { data.set(k, v); }, delete: async k => { data.delete(k); }, list: async () => new Map(), setAlarm: async () => {}, transaction: fn => fn(storage) };
  const room = new JacoLinkRoom({ storage, getWebSockets: () => [host, other, mine, second] });
  await room.webSocketMessage(mine, JSON.stringify({ type: 'rpc', id, target: device, method: 'POST', path: '/api/aura/chat', body: { message: 'hi' } }));
  const step = JSON.stringify({ type: 'rpc_progress', id, steps: [{ name: 'health', state: 'running' }] });
  await room.webSocketMessage(other, step);
  assert.equal(mine.sent.length, 0, 'another computer cannot speak for this one');
  await room.webSocketMessage(host, step);
  assert.deepEqual([mine.sent.length, second.sent.length], [1, 0]);
  await room.webSocketMessage(host, JSON.stringify({ type: 'rpc_result', id, status: 200, body: { reply: 'done' } }));
  assert.equal(mine.sent.at(-1).body.reply, 'done');
  await room.webSocketMessage(host, step);
  assert.equal(mine.sent.length, 2, 'late steps are dropped');
  await room.webSocketMessage(host, JSON.stringify({ type: 'notify', kind: 'DECISION_NEEDED' }));
  assert.deepEqual(second.sent.at(-1), { type: 'decision_needed', deviceId: device });
});
