import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';

const WebSocket = createRequire(new URL('../../runtime/src/server/connected/jacoLinkHost.mjs', import.meta.url))('ws');
const token = 'd'.repeat(90);
const until = async (check, what, ms = 4000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) assert.fail('timed out: ' + what); await new Promise(r => setTimeout(r, 5)); }
};

// A real HTTP server and real sockets: only the address and the waiting times differ from production.
async function fixture(t, { onUpgrade, heartbeatMs = 60_000 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-link-recovery-'));
  const file = path.join(dir, 'host.json');
  fs.writeFileSync(file, JSON.stringify({ hostToken: token, deviceId: 'A'.repeat(22), origin: 'https://jacocode.com' }));
  const server = http.createServer(), raw = new Set(), waits = [], timers = new Set();
  server.on('connection', s => { raw.add(s); s.on('close', () => raw.delete(s)); s.on('error', () => {}); });
  server.on('upgrade', onUpgrade);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let attempts = 0;
  const host = createJacoLinkHost({
    file, heartbeatMs, fetchImpl: async () => { throw Error('offline'); },
    schedule: (fn, ms) => { const item = { fn, ms }; waits.push(ms); timers.add(item); return item; },
    cancel: item => timers.delete(item),
    websocketFactory: (_url, options) => { attempts++; return new WebSocket('ws://127.0.0.1:' + server.address().port, options); },
  });
  t.after(async () => {
    host.stop(); for (const s of raw) s.destroy();
    await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true });
  });
  const fire = () => { const [item] = timers; timers.delete(item); item.fn(); };
  return { host, waits, timers, fire, attempts: () => attempts, saved: () => JSON.parse(fs.readFileSync(file)).hostToken };
}
const refuse = (status, body, type = 'application/json') => (_req, socket) =>
  socket.end(`HTTP/1.1 ${status} Refused\r\nContent-Type: ${type}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
const relay = ({ autoPong }) => {
  const wss = new WebSocket.Server({ noServer: true, autoPong });
  return (req, socket, head) => wss.handleUpgrade(req, socket, head, ws => ws.on('error', () => {}));
};

test('a connection that stopped answering is noticed, dropped and opened again', async t => {
  const f = await fixture(t, { onUpgrade: relay({ autoPong: false }), heartbeatMs: 30 });
  f.host.resume();
  await until(() => f.host.status().state === 'CONNECTED', 'first connection');
  await until(() => f.host.status().state === 'RECONNECTING', 'the silent connection is given up');
  assert.equal(f.timers.size, 1);
  f.fire();
  await until(() => f.host.status().state === 'CONNECTED', 'second connection');
  assert.equal(f.attempts(), 2);
  assert.equal(f.saved(), token);
});

test('a quiet connection that answers pings stays open', async t => {
  const f = await fixture(t, { onUpgrade: relay({ autoPong: true }), heartbeatMs: 30 });
  f.host.resume();
  await until(() => f.host.status().state === 'CONNECTED', 'connection');
  await new Promise(r => setTimeout(r, 400));
  assert.equal(f.host.status().state, 'CONNECTED');
  assert.equal(f.attempts(), 1);
});

test('a busy computer does not drop a healthy connection when it catches up', async t => {
  const f = await fixture(t, { onUpgrade: relay({ autoPong: true }), heartbeatMs: 50 });
  f.host.resume();
  await until(() => f.host.status().state === 'CONNECTED', 'connection');
  for (let i = 0; i < 3; i++) {
    await new Promise(r => setTimeout(r, 60));
    const end = Date.now() + 250; while (Date.now() < end); // the whole process stands still
  }
  await new Promise(r => setTimeout(r, 150));
  assert.equal(f.host.status().state, 'CONNECTED');
  assert.equal(f.attempts(), 1);
});

test('a 403 page from something in between never unpairs the computer', async t => {
  const f = await fixture(t, { onUpgrade: refuse(403, '<html>Just a moment...</html>', 'text/html') });
  f.host.resume();
  await until(() => f.host.status().error === 'LINK_WS_HTTP_403', 'the exact refusal');
  await new Promise(r => setTimeout(r, 100));
  assert.equal(f.host.status().state, 'RECONNECTING');
  assert.equal(f.saved(), token);
  assert.equal(f.timers.size, 1);
});

for (const code of ['DEVICE_REVOKED', 'HOST_TOKEN_EXPIRED', 'DEVICE_INVALID', 'LINK_ACCOUNT_NOT_ALLOWED'])
  test(`the relay's own ${code} still ends the pairing`, async t => {
    const f = await fixture(t, { onUpgrade: refuse(403, JSON.stringify({ error: code })) });
    f.host.resume();
    await until(() => f.host.status().state === 'AUTH_REQUIRED', 'the pairing ends');
    assert.equal(f.saved(), undefined);
    assert.equal(f.timers.size, 0, 'a dead credential is never retried');
  });

for (const [status, body, error] of [[429, '{"error":"RATE_LIMIT"}', 'RATE_LIMIT'], [409, '{"error":"DEVICE_LIMIT"}', 'DEVICE_LIMIT'], [404, 'gone', 'LINK_WS_HTTP_404']])
  test(`HTTP ${status} says why and is tried again, calmly`, async t => {
    const f = await fixture(t, { onUpgrade: refuse(status, body) });
    f.host.resume();
    await until(() => f.host.status().error === error, 'the exact reason');
    assert.equal(f.host.status().state, 'RECONNECTING');
    assert.equal(f.timers.size, 1, 'RECONNECTING must mean that a new attempt is planned');
    assert.equal(f.waits.at(-1), 60_000);
    assert.equal(f.saved(), token);
  });
