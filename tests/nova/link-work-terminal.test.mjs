import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { readWork } from '../../runtime/src/server/connected/workFeed.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';
import { validateHostWork } from '../../site/jacocode.com/link-protocol.mjs';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';

const device = 'abcdefghijklmnopqr';
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-work-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('the feed tells what Aura says, what runs and what is proven, from the durable events', t => {
  const bus = new DurableMissionBus(temp(t));
  t.after(() => bus.close());
  const mission = bus.createMission({ goal: 'tidy', metadata: { parent: { graphId: 'graph-1' } } }).id;
  bus.event('NOVA_ACTION_STARTED', { missionId: mission, payload: { action: { type: 'shell', data: { command: 'old' } } } });
  const { cursor, items } = readWork({ bus });
  assert.deepEqual(items, [], 'old work is not replayed');
  bus.event('NOVA_ACTION_STARTED', { missionId: mission, payload: { say: 'Jag läser listan först.', action: { type: 'repo-read', data: { path: 'notes/todo.txt', content: 'private words' } } } });
  bus.event('NOVA_ACTION_RESULT', { missionId: mission, payload: { type: 'repo-read', ok: true, verified: true, result: { content: 'private words' } } });
  bus.event('NOVA_ACTION_RESULT', { missionId: mission, payload: { type: 'shell', ok: true, verified: false, result: { exitCode: 0, stdout: 'private words' } } });
  bus.event('NOVA_ACTION_RESULT', { missionId: mission, payload: { type: 'shell', ok: true, verified: true, outcomeUnknown: true } });
  bus.event('NOVA_PLANNING_RESULT', { missionId: mission, payload: { completionProposed: true, reason: 'Listan är klar.' } });
  bus.event('NOVA_CLAIM_CHECK', { missionId: mission, payload: { ok: false } });
  const next = readWork({ bus, after: cursor });
  assert.deepEqual(next.items[0], { mission, graph: 'graph-1', kind: 'start', tool: 'repo-read', target: 'notes/todo.txt', say: 'Jag läser listan först.' });
  assert.deepEqual(next.items.slice(1).map(i => i.state ?? i.say), ['verified', 'unverified', 'unknown', 'Listan är klar.', 'unverified']);
  assert.doesNotMatch(JSON.stringify(next), /private words/);
  assert.deepEqual(readWork({ bus, after: next.cursor }).items, []);
  assert.deepEqual(validateHostWork({ type: 'work', items: next.items }).items, next.items.map(({ target, say, ...i }) => ({ ...i, ...(target ? { target } : {}), ...(say ? { say } : {}) })));
});

test('keys, tokens and key files are not in the feed', t => {
  const bus = new DurableMissionBus(temp(t));
  t.after(() => bus.close());
  const mission = bus.createMission({ goal: 'x' }).id, { cursor } = readWork({ bus });
  const start = data => bus.event('NOVA_ACTION_STARTED', { missionId: mission, payload: { say: 'uses my-configured-secret', action: { type: 'shell', data } } });
  start({ command: 'deploy', args: ['--token=abcdef123456', 'ghp_' + 'a'.repeat(36)] });
  start({ path: 'app/.env' });
  start({ url: 'https://user.example/path?key=private-value' });
  const text = JSON.stringify(readWork({ bus, after: cursor, secrets: ['my-configured-secret'] }).items);
  assert.doesNotMatch(text, /abcdef123456|ghp_|\.env|private-value|my-configured-secret/);
  assert.match(text, /user\.example/);
});

test('a long burst is delivered in order without losing a step', t => {
  const bus = new DurableMissionBus(temp(t));
  t.after(() => bus.close());
  const mission = bus.createMission({ goal: 'x' }).id;
  let { cursor } = readWork({ bus });
  for (let i = 0; i < 50; i++) bus.event('NOVA_ACTION_STARTED', { missionId: mission, payload: { action: { type: 'shell', data: { command: 'step', args: [String(i)] } } } });
  const seen = [];
  for (let i = 0; i < 5; i++) { const read = readWork({ bus, after: cursor }); cursor = read.cursor; seen.push(...read.items.map(x => x.target)); }
  assert.deepEqual(seen, Array.from({ length: 50 }, (_, i) => 'step ' + i));
});

test('the computer sends steps when they happen, and nothing while nothing happens', async t => {
  const file = path.join(temp(t), 'link', 'host.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hostToken: 'd'.repeat(90), deviceId: device, origin: 'https://jacocode.com' }));
  class Ws extends EventEmitter { constructor() { super(); this.readyState = 1; this.sent = []; } send(x) { this.sent.push(JSON.parse(x)); } close() { this.readyState = 3; } }
  const ws = new Ws(), asked = [];
  const host = createJacoLinkHost({ file, schedule: () => 1, cancel: () => {}, websocketFactory: () => ws, fetchImpl: async url => {
    const at = /\/api\/aura\/work\/feed\/(.+)$/.exec(String(url))?.[1];
    if (!at) return Response.json({ items: [] });
    asked.push(at);
    return Response.json(at === '7' ? { cursor: 9, items: [{ kind: 'start', mission: 'm1', tool: 'shell' }] } : { cursor: at === 'now' ? 7 : 9, items: [] });
  } });
  t.after(() => host.stop());
  host.resume();
  ws.emit('open');
  await new Promise(r => setTimeout(r, 4700));
  assert.deepEqual(asked, ['now', '7', '9']);
  assert.deepEqual(ws.sent.filter(m => m.type === 'work'), [{ type: 'work', items: [{ kind: 'start', mission: 'm1', tool: 'shell' }] }]);
});

test('the relay bounds every field and names the computer itself', async () => {
  assert.equal(validateHostWork({ type: 'work', items: [{ kind: 'start', mission: 'm1', tool: 'bad tool' }] }), null);
  assert.equal(validateHostWork({ type: 'work', items: [{ kind: 'result', mission: 'm1', tool: 'shell', state: 'great' }] }), null);
  assert.equal(validateHostWork({ type: 'work', items: [{ kind: 'constructor', mission: 'm1' }] }), null);
  const long = validateHostWork({ type: 'work', items: [{ kind: 'start', mission: 'm1', tool: 'shell', target: 'x'.repeat(999), say: 'y'.repeat(9999), output: 'z' }] }).items[0];
  assert.deepEqual([long.target.length, long.say.length, long.output], [160, 400, undefined]);
  const socket = role => ({ a: { role, sessionId: role, deviceId: role === 'host' ? device : null, pending: [] }, sent: [], deserializeAttachment() { return this.a; }, serializeAttachment(v) { this.a = v; }, send(x) { this.sent.push(JSON.parse(x)); }, close() {} });
  const host = socket('host'), page = socket('phone');
  const room = new JacoLinkRoom({ storage: { get: async () => undefined, put: async () => {} }, getWebSockets: () => [host, page] });
  const work = JSON.stringify({ type: 'work', deviceId: 'someone-else-12345', items: [{ kind: 'result', mission: 'm1', tool: 'shell', state: 'verified', exitCode: 0 }] });
  await room.webSocketMessage(host, work);
  assert.deepEqual(page.sent, [{ type: 'work', deviceId: device, items: [{ kind: 'result', mission: 'm1', tool: 'shell', state: 'verified', exitCode: 0 }] }]);
  await room.webSocketMessage(page, work);
  assert.equal(host.sent.length, 0, 'a page cannot pretend to be the computer');
});
