import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeHealth, HEALTH_SCHEMA } from '../../site/jacocode.com/computer-health.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';
import { createComputerHealth, localClients, recommend } from '../../runtime/src/server/connected/computerHealth.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { TOOLS } from '../../site/jacocode.com/mcp-gateway.mjs';

const GB = 1024 ** 3, MB = 1024 ** 2;
const fakeOs = (over = {}) => ({ totalmem: () => 16 * GB, freemem: () => 8 * GB, cpus: () => new Array(8).fill({}), loadavg: () => [2, 0, 0], hostname: () => 'pc', arch: () => 'x64', uptime: () => 3600, homedir: () => os.tmpdir(), ...over });
const fakeFs = (over = {}) => ({ ...fs, statfsSync: () => ({ blocks: 1000, bsize: GB / 10, bavail: 500 }), ...over });
const okFetch = async () => ({ status: 200 });
const build = (opts = {}) => createComputerHealth({ osImpl: fakeOs(), fsImpl: fakeFs(), fetchImpl: okFetch, home: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-')), platform: 'linux', ...opts });

test('a healthy computer reports its numbers and says everything looks healthy', async () => {
  const h = await build({ linkState: () => 'CONNECTED' }).snapshot();
  assert.equal(h.schema, HEALTH_SCHEMA);
  assert.equal(h.memory.usedPct, 50);
  assert.equal(h.disk.usedPct, 50);
  assert.equal(h.cpu.loadPct, 25);
  assert.equal(h.internet.ok, true);
  assert.ok(h.recommendations.some(r => r.id === 'all-good'));
});

test('problems produce recommendations, and only the named actions can be offered', async () => {
  const h = await build({ osImpl: fakeOs({ freemem: () => 1 * GB }), fsImpl: fakeFs({ statfsSync: () => ({ blocks: 100, bsize: GB, bavail: 3 }) }),
    fetchImpl: async () => { throw Error('offline'); }, linkState: () => 'RECONNECTING' }).snapshot();
  const ids = h.recommendations.map(r => r.id);
  for (const id of ['internet-down', 'memory-critical', 'disk-critical', 'link-down']) assert.ok(ids.includes(id), id);
  assert.equal(h.recommendations.find(r => r.id === 'memory-critical').action, null, 'JACO never offers to close programs');
  assert.equal(h.recommendations.find(r => r.id === 'link-down').action.id, 'reconnect-link');
});

test('Windows does not report an idle processor it cannot measure', async () => {
  const h = await build({ platform: 'win32', osImpl: fakeOs({ loadavg: () => [0, 0, 0] }) }).snapshot();
  assert.equal(h.cpu.loadPct, null);
  assert.equal(recommend({ ...h, cpu: { cores: 8, loadPct: null } }).some(r => r.id === 'cpu-high'), false);
});

test('the report is rebuilt field by field: extra fields, odd actions and huge reports do not pass', () => {
  const clean = sanitizeHealth({ schema: HEALTH_SCHEMA, collectedAt: new Date().toISOString(), token: 'secret', computer: { name: 'pc', home: '/home/x' },
    recommendations: [{ id: 'x', level: 'weird', title: 't', detail: 'd', action: { id: 'format-disk' } }, { id: 'BAD ID', title: 'no' }],
    pending: [{ id: 'p', action: 'rm -rf', reason: 'r' }] });
  assert.equal(JSON.stringify(clean).includes('secret'), false);
  assert.equal(JSON.stringify(clean).includes('/home/x'), false);
  assert.equal(clean.recommendations.length, 1);
  assert.equal(clean.recommendations[0].level, 'info');
  assert.equal(clean.recommendations[0].action, null);
  assert.equal(clean.pending.length, 0);
  assert.equal(sanitizeHealth({ schema: 'other' }), null);
  assert.equal(sanitizeHealth({ schema: HEALTH_SCHEMA, clients: Array.from({ length: 40 }, (_, i) => ({ id: 'c' + i, name: 'x'.repeat(5000) })) }).clients.length, 16);
});

test('AI clients count as set up only when their own settings hold the jaco-editor entry', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-home-'));
  fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { 'jaco-editor': { command: 'node' } } }));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { other: {} } }));
  const clients = localClients({ home, platform: 'linux', env: {} });
  assert.deepEqual(clients.map(c => [c.id, c.connected]), [['claude-code', false], ['gemini', true]]);
});

test('a chat can only queue a suggestion; running needs the local call, and the queue survives a restart', async () => {
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ch-state-')), 'pending.json');
  const ran = [];
  const health = build({ stateFile, reconnectLink: async () => { ran.push('reconnect'); } });
  assert.throws(() => health.suggest({ action: 'format-disk', reason: 'x' }), /UNKNOWN_HEALTH_ACTION/);
  const first = health.suggest({ action: 'reconnect-link', reason: 'Link is down', from: 'ChatGPT' });
  assert.equal(health.suggest({ action: 'reconnect-link', reason: 'again' }).duplicate, true);
  assert.deepEqual(ran, [], 'suggesting runs nothing');
  assert.equal((await build({ stateFile }).snapshot()).pending[0].id, first.id);
  const result = await health.run('reconnect-link');
  assert.deepEqual(ran, ['reconnect']);
  assert.equal(result.health.pending.length, 0, 'a suggestion is done once the action ran');
  await assert.rejects(health.run('format-disk'), /UNKNOWN_HEALTH_ACTION/);
});

test('through JACO Link a chat can read health and queue a suggestion, never run or dismiss one', () => {
  assert.equal(permittedRemoteCall('GET', '/api/aura/workbench/health'), true);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/health/suggest'), true);
  for (const route of ['run', 'dismiss']) assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/health/' + route), false, route);
});

test('the MCP tools: reading is read-only, suggesting says it does not run anything', () => {
  const read = TOOLS.find(t => t.name === 'jaco_computer_health'), suggest = TOOLS.find(t => t.name === 'jaco_suggest_health_action');
  assert.equal(read.annotations.readOnlyHint, true);
  assert.equal(suggest.annotations.destructiveHint, false);
  assert.deepEqual(suggest.inputSchema.properties.action.enum, ['recheck', 'reconnect-link']);
  assert.match(suggest.description, /does not run anything/);
});

class FakeSocket {
  constructor() { this.readyState = 1; this.sent = []; this.handlers = {}; }
  on(name, fn) { this.handlers[name] = fn; } send(v) { this.sent.push(JSON.parse(v)); } close() { this.readyState = 3; }
}
test('the computer sends its health over the host socket when it connects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-link-'));
  const file = path.join(dir, 'host.json');
  fs.writeFileSync(file, JSON.stringify({ hostToken: 'x'.repeat(100), deviceId: 'abcdefghijklmnopqr' }));
  const socket = new FakeSocket();
  const host = createJacoLinkHost({ file, websocketFactory: () => socket, healthProvider: async () => ({ schema: HEALTH_SCHEMA }), healthEveryMs: 3_600_000 });
  host.resume(); socket.handlers.open();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(socket.sent.filter(m => m.type === 'host_health').length, 1);
  host.stop();
});

// The Durable Object harness used by the other Link tests.
class Store {
  constructor() { this.data = new Map(); }
  get(k) { return Promise.resolve(this.data.get(k)); } put(k, v) { this.data.set(k, v); return Promise.resolve(); } delete(k) { this.data.delete(k); return Promise.resolve(); }
  list({ prefix } = {}) { return Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix || '')))); }
}
class Sock {
  constructor(role, deviceId) { this.attachment = { role, deviceId, sessionId: 's-' + role, pending: [] }; this.sent = []; }
  deserializeAttachment() { return this.attachment; } serializeAttachment(v) { this.attachment = structuredClone(v); }
  send(v) { this.sent.push(JSON.parse(v)); } close() {}
}
test('the account room keeps the latest report per computer, marks old ones stale and forgets a revoked computer', async () => {
  const did = 'abcdefghijklmnopqr', storage = new Store(), host = new Sock('host', did);
  const room = new JacoLinkRoom({ storage, getWebSockets: () => [host] }, {});
  await storage.put('device:' + did, { label: 'My PC', createdAt: 1 });
  const good = { schema: HEALTH_SCHEMA, collectedAt: new Date().toISOString(), computer: { name: 'pc' }, evil: 'x' };
  await room.webSocketMessage(host, JSON.stringify({ type: 'host_health', health: good }));
  await room.webSocketMessage(host, JSON.stringify({ type: 'host_health', health: { schema: 'nope' } }));
  let body = await (await room.fetch(new Request('https://internal/health'))).json();
  assert.equal(body.computers[0].online, true);
  assert.equal(body.computers[0].stale, false);
  assert.equal(body.computers[0].health.computer.name, 'pc');
  assert.equal('evil' in body.computers[0].health, false);
  const old = await storage.get('health:' + did);
  await storage.put('health:' + did, { ...old, collectedAt: new Date(Date.now() - 3_600_000).toISOString() });
  body = await (await room.fetch(new Request('https://internal/health'))).json();
  assert.equal(body.computers[0].stale, true);
  await room.fetch(new Request('https://internal/revoke', { method: 'POST', body: JSON.stringify({ deviceId: did }) }));
  assert.equal(await storage.get('health:' + did), undefined);
});

test('opted-in Android samples a fresh Termux battery only on request, and zero is valid', async () => {
  const PREFIX = '/data/data/com.termux/files/usr';
  const env = { PREFIX, JACO_TERMUX_BATTERY_SHARE: '1' };
  const at = Date.parse('2026-12-16T19:00:00Z');
  const calls = [];
  let percentage = 0;
  const health = build({ env, platform: 'android', now: () => at, execFileImpl: async (...args) => {
    calls.push(args);
    return { stdout: JSON.stringify({ percentage, private: 'not shared' }) };
  } });
  assert.equal((await health.snapshot()).android, undefined);
  assert.equal(calls.length, 0);
  assert.deepEqual((await health.snapshot({ includeAndroidBattery: true })).android, {
    battery: { source: 'termux-api', state: 'measured', percentage: 0, measuredAt: new Date(at).toISOString() },
  });
  assert.deepEqual(calls, [[PREFIX + '/bin/termux-battery-status', [], { timeout: 2000, maxBuffer: 8192, encoding: 'utf8' }]]);
  percentage = 68;
  assert.equal((await health.snapshot({ includeAndroidBattery: true })).android.battery.percentage, 68);
  delete env.JACO_TERMUX_BATTERY_SHARE;
  assert.equal((await health.snapshot({ includeAndroidBattery: true })).android, undefined);
  assert.equal(calls.length, 2);
});

test('wrong platform, invalid prefix and absent local sharing never launch the Termux battery tool', async () => {
  let calls = 0;
  const execFileImpl = async () => { calls++; return { stdout: '{"percentage":55}' }; };
  for (const [platform, env] of [
    ['win32', { PREFIX: '/data/data/com.termux/files/usr', JACO_TERMUX_BATTERY_SHARE: '1' }],
    ['linux', { PREFIX: '/usr', JACO_TERMUX_BATTERY_SHARE: '1' }],
    ['android', { PREFIX: '/data/data/com.termux/files/usr' }],
  ]) {
    assert.equal((await build({ platform, env, execFileImpl }).snapshot({ includeAndroidBattery: true })).android, undefined);
  }
  assert.equal(calls, 0, 'battery probe must not run');
});

test('permission errors, timeouts and malformed or out-of-range readings are unavailable with no fallback', async () => {
  const env = { PREFIX: '/data/user/10/com.termux/files/usr', JACO_TERMUX_BATTERY_SHARE: '1' };
  for (const input of ['NO', '{}', '{"percentage":"80"}', '{"percentage":101}', '{"percentage":-1}', '{"percentage":null}']) {
    const report = await build({ env, execFileImpl: async () => ({ stdout: input }) }).snapshot({ includeAndroidBattery: true });
    assert.deepEqual(report.android.battery, { source: 'termux-api', state: 'unavailable' });
  }
  for (const code of ['EACCES', 'ENOENT', 'ETIMEDOUT']) {
    const report = await build({ env, execFileImpl: async () => { throw Object.assign(Error('private path'), { code }); } }).snapshot({ includeAndroidBattery: true });
    assert.deepEqual(report.android.battery, { source: 'termux-api', state: 'unavailable' });
    assert.equal(JSON.stringify(report).includes('private path'), false);
  }
});
