// The terminal in JACO Link: the same rows as the window on the computer, only while someone looks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { createWorkWindow } from '../../runtime/src/server/connected/workWindow.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';
import { permittedRemoteCall, validateHostScreen } from '../../site/jacocode.com/link-protocol.mjs';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';

const device = 'abcdefghijklmnopqr';
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-screen-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('the terminal has the same rows as the window, also where no window can open', async t => {
  const root = temp(t), bus = new DurableMissionBus(root);
  t.after(() => bus.close());
  const work = createWorkWindow({ bus, dir: root, enabled: false, language: () => 'sv' });
  const start = work.screen();
  assert.deepEqual(start.rows, []);
  await work.during('ChatGPT', 'exec', 'shell: dir', async print => { print('ett\n'); assert.deepEqual(work.screen(start.cursor).rows.map(r => r.t), ['exec shell: dir', '  ett']); return { output: 'ett', exitCode: 0 }; });
  const mission = bus.createMission({ goal: 'x' }).id;
  bus.event('NOVA_ACTION_STARTED', { missionId: mission, payload: { say: 'Jag sparar.', action: { type: 'key-press', data: { keys: 'ctrl+s', expectedHwnd: 4 } } } });
  bus.event('NOVA_ACTION_RESULT', { missionId: mission, payload: { type: 'key-press', ok: true, verified: true, result: {} } });
  bus.event('NOVA_ACTION_STARTED', { missionId: mission, payload: { action: { type: 'type-text', data: { text: 'privata ord', expectedHwnd: 4 } } } });
  bus.event('NOVA_ACTION_RESULT', { missionId: mission, payload: { type: 'type-text', ok: true, verified: true, result: { effect: { keyboardIn: { name: 'Meddelande', type: 'Edit' }, text: 'PRESENT' } } } });
  bus.event('NOVA_ACTION_STARTED', { missionId: mission, payload: { action: { type: 'desktop-action', data: { action: { type: 'invoke', selector: { name: 'Spara' } } } } } });
  const { rows, cursor } = work.screen(start.cursor);
  const text = rows.map(r => (r.p || '') + r.t).join('\n');
  for (const part of ['ChatGPT > exec shell: dir', '= exec: klart (exit 0)', 'Aura: Jag sparar.', 'aura > key-press ctrl+s', 'aura > type-text (11)', 'tangentbordet är i: Meddelande', 'texten finns i fältet', 'aura > desktop-action invoke "Spara"']) assert.ok(text.includes(part), part + '\n' + text);
  assert.doesNotMatch(text, /privata ord/);
  assert.deepEqual(work.screen(cursor), { cursor, rows: [] });
  assert.ok(validateHostScreen({ type: 'screen', rows }), 'the relay accepts every row the window makes');
});

test('nothing is sent until a page asks, and it stops when nobody asks again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  const file = path.join(temp(t), 'link', 'host.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hostToken: 'd'.repeat(90), deviceId: device, origin: 'https://jacocode.com' }));
  class Ws extends EventEmitter { constructor() { super(); this.readyState = 1; this.sent = []; } send(x) { this.sent.push(JSON.parse(x)); } close() { this.readyState = 3; } }
  const ws = new Ws(), asked = [];
  let n = 5;
  const host = createJacoLinkHost({ file, schedule: () => 1, cancel: () => {}, websocketFactory: () => ws, fetchImpl: async url => {
    const at = /\/api\/aura\/work\/screen(?:\/(\d+))?$/.exec(String(url));
    if (!at) return Response.json({ items: [] });
    asked.push(at[1] ?? 'first');
    return Response.json(at[1] ? { cursor: ++n, rows: [{ n, k: 'out', t: 'rad' }] } : { cursor: 5, rows: [] });
  } });
  t.after(() => host.stop());
  host.resume(); ws.emit('open');
  const pass = async ms => { for (let i = 0; i < ms; i += 600) { t.mock.timers.tick(600); for (let j = 0; j < 20; j++) await new Promise(r => setImmediate(r)); } };
  await pass(6000);
  assert.deepEqual(asked, []);
  ws.emit('message', JSON.stringify({ type: 'rpc', id: 'request-1', method: 'GET', path: '/api/aura/work/screen' }));
  await pass(1800);
  assert.deepEqual(asked.slice(0, 3), ['first', '5', '6']);
  assert.deepEqual(ws.sent.filter(m => m.type === 'screen')[0], { type: 'screen', rows: [{ n: 6, k: 'out', t: 'rad' }] });
  await pass(95_000);
  const count = asked.length;
  await pass(6000);
  assert.equal(asked.length, count, 'it stopped');
});

test('the relay lets only plain bounded rows from the computer through', async () => {
  assert.equal(permittedRemoteCall('GET', '/api/aura/work/screen'), true);
  assert.equal(permittedRemoteCall('GET', '/api/aura/work/screen/5'), false);
  assert.equal(permittedRemoteCall('POST', '/api/aura/work/screen'), false);
  const row = { n: 1, k: 'out', t: 'x' };
  for (const bad of [{ ...row, k: 'html' }, { ...row, t: 'a\x1b[2J' }, { ...row, n: 1.5 }, { ...row, p: 'a\u202E' }, { ...row, t: 5 }]) assert.equal(validateHostScreen({ type: 'screen', rows: [bad] }), null);
  assert.equal(validateHostScreen({ type: 'screen', rows: Array(61).fill(row) }), null);
  assert.deepEqual(validateHostScreen({ type: 'screen', rows: [{ ...row, t: 'y'.repeat(9999), extra: 1 }] }).rows, [{ n: 1, k: 'out', t: 'y'.repeat(1300) }]);
  const socket = role => ({ a: { role, sessionId: role, deviceId: role === 'host' ? device : null, pending: [] }, sent: [], deserializeAttachment() { return this.a; }, serializeAttachment(v) { this.a = v; }, send(x) { this.sent.push(JSON.parse(x)); }, close() {} });
  const host = socket('host'), page = socket('phone');
  const room = new JacoLinkRoom({ storage: { get: async () => undefined, put: async () => {} }, getWebSockets: () => [host, page] });
  const message = JSON.stringify({ type: 'screen', deviceId: 'someone-else-12345', rows: [row] });
  await room.webSocketMessage(host, message);
  assert.deepEqual(page.sent, [{ type: 'screen', rows: [row], deviceId: device }]);
  await room.webSocketMessage(page, message);
  assert.equal(host.sent.length, 0, 'a page cannot pretend to be the computer');
});
