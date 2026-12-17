import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createSeerHost, seerHostedByRuntime, restartDelay } from '../../runtime/src/server/seer/seerHost.mjs';
import { configuration } from '../../agents/lib/local-stack.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const freePort = () => new Promise(resolve => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const seerEnv = (port, dir) => ({ ...process.env, SEER_PORT: String(port), SEER_URL: `http://127.0.0.1:${port}`, HOST: '127.0.0.1',
  SEER_STATE_DIR: path.join(dir, 'seer'), JACO_DATA_DIR: dir, SEER_TOKEN: 'seer-in-runtime-test-token-0123456789',
  JACO_GATEWAY_TOKEN: 'seer-in-runtime-test-token-0123456789' });

test('the real SEER runs in a worker thread of this process, answers, and stops cleanly', { timeout: 90_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-seer-host-'));
  const port = await freePort();
  const host = createSeerHost({ repoRoot, env: seerEnv(port, dir), log: () => {} });
  try {
    const started = await host.start();
    assert.equal(started.state, 'READY');
    assert.equal(started.ownership, 'runtime');
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.service, 'seer');
    assert.equal((await host.start()).state, 'READY', 'a second start does not start a second SEER');
  } finally { await host.stop(); }
  await assert.rejects(fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) }), 'the port is released');
  assert.equal(host.status().state, 'STOPPED');
});

test('a failure inside SEER ends only the worker; the host restarts it with a growing pause', { timeout: 90_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-seer-host-'));
  const port = await freePort();
  const lines = [];
  // A token SEER rejects makes the real SEER throw at startup inside the worker.
  const env = { ...seerEnv(port, dir), SEER_TOKEN: 'short', JACO_GATEWAY_TOKEN: 'short' };
  const host = createSeerHost({ repoRoot, env, log: l => lines.push(l), readyTimeoutMs: 3000, baseDelayMs: 50 });
  try {
    const result = await host.start();
    assert.notEqual(result.state, 'READY');
    await new Promise(r => setTimeout(r, 1500));
    assert.ok(lines.some(l => /SEER_TOKEN_REQUIRED_MIN_24/.test(l)), 'the reason is reported');
    assert.ok(host.status().restarts >= 2, 'restarted more than once');
    assert.equal(process.exitCode ?? 0, 0, 'this process is unaffected');
  } finally { await host.stop(); }
  assert.deepEqual([0, 1, 2, 6, 9].map(n => restartDelay(n, 1000)), [1000, 2000, 4000, 60_000, 60_000]);
});

test('an existing SEER on the address is used, never duplicated', async () => {
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, service: 'seer' })); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  let started = 0;
  const host = createSeerHost({ repoRoot, env: { SEER_URL: `http://127.0.0.1:${port}` }, startWorker: () => { started++; throw Error('must not start'); }, log: () => {} });
  try {
    const st = await host.start();
    assert.equal(st.state, 'READY');
    assert.equal(st.ownership, 'external');
    assert.equal(started, 0);
  } finally { await host.stop(); server.close(); }
});

test('the local stack hands SEER to the runtime and Workplace no longer starts it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-seer-cfg-'));
  const c = configuration(repoRoot, { ...process.env, JACO_DATA_DIR: dir });
  assert.equal(c.env.JACO_SEER_HOST, 'runtime');
  assert.equal(c.env.JACO_WORKPLACE_SUPERVISE_SEER, '0');
  assert.equal(seerHostedByRuntime(c.env), true);
  assert.equal(seerHostedByRuntime({}), false, 'off unless the launcher asks for it');
});
