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

test('Lite: SEER runs from the bundled dist/seer.mjs inside the server, with its state in the project', async () => {
  const { liteSeerEnv } = await import('../../lite/start.mjs');
  const install = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-lite-install-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-lite-project-'));
  assert.deepEqual(liteSeerEnv({ installDir: install, project, seerPort: 2997, token: 't'.repeat(48) }), {}, 'no bundle, no SEER');
  fs.mkdirSync(path.join(install, 'dist'));
  fs.writeFileSync(path.join(install, 'dist', 'seer.mjs'), '// bundle');
  assert.deepEqual(liteSeerEnv({ installDir: install, project, seerPort: 0, token: 't'.repeat(48) }), {}, 'no port, no SEER');
  const env = liteSeerEnv({ installDir: install, project, seerPort: 3007, token: 't'.repeat(48) });
  assert.equal(env.JACO_SEER_HOST, 'runtime');
  assert.equal(env.JACO_SEER_ENTRY, path.join(install, 'dist', 'seer.mjs'));
  assert.equal(env.SEER_URL, 'http://127.0.0.1:3007');
  assert.equal(env.SEER_STATE_DIR, path.join(project, '.jaco', 'seer'));
  assert.ok(!env.DOTENV_CONFIG_PATH.startsWith(path.join(project, '.env')), 'never the project .env');
  const build = fs.readFileSync(path.join(repoRoot, 'tools', 'build-lite.mjs'), 'utf8');
  assert.match(build, /\[path\.join\(repoRoot, 'gateway', 'src', 'seer-start\.mjs'\), 'seer\.mjs'\]/, 'the Lite build bundles SEER');
});

test('the bundled SEER starts from JACO_SEER_ENTRY and keeps a goal in its state directory', { timeout: 120_000 }, async t => {
  let esbuild;
  try { esbuild = (await import('node:module')).createRequire(path.join(repoRoot, 'runtime', 'package.json'))('esbuild'); }
  catch { return t.skip('esbuild is not installed in runtime/'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-seer-bundle-'));
  const outfile = path.join(dir, 'dist', 'seer.mjs');
  try { await esbuild.build({ entryPoints: [path.join(repoRoot, 'gateway', 'src', 'seer-start.mjs')], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile, logLevel: 'error' }); }
  catch (error) {
    // Only a missing esbuild platform binary is a reason to skip; a bundling error fails the test.
    if (/could not be found, and is needed by esbuild/.test(String(error?.message))) return t.skip('esbuild has no binary for this platform here');
    throw error;
  }
  fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const port = await freePort();
  const env = { ...seerEnv(port, dir), JACO_SEER_ENTRY: outfile, SEER_STATE_DIR: path.join(dir, 'project', '.jaco', 'seer'), DOTENV_CONFIG_PATH: path.join(dir, 'none.env') };
  const host = createSeerHost({ repoRoot: path.join(dir, 'not-a-checkout'), env, log: () => {} });
  try {
    assert.equal((await host.start()).state, 'READY');
    const response = await fetch(`http://127.0.0.1:${port}/cortex/strategy/goals`, { method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${env.SEER_TOKEN}` },
      body: JSON.stringify({ statement: 'Lite planning probe', horizon: 'short' }) });
    assert.equal(response.status, 201);
  } finally { await host.stop(); }
  assert.ok(fs.existsSync(path.join(dir, 'project', '.jaco', 'seer', 'seer.db')), 'state stays in the project');
});
