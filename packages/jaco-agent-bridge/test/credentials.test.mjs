import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { saveSecret, loadSecret, deleteSecret } from '../src/credentials.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.mjs');
const home = () => mkdtempSync(join(tmpdir(), 'jaco-agent-cred-'));

test('fallback file is created with 0600 and never contains other names\' values', { skip: process.platform === 'win32' && 'POSIX file modes only' }, async () => {
  const dir = home();
  const env = { JACO_AGENT_HOME: dir, JACO_AGENT_SECRET_BACKEND: 'file' };
  const warnings = [];
  await saveSecret('provider-token', 'placeholder-provider-token-AAA', { env, warn: (m) => warnings.push(m) });
  await saveSecret('skyfire-seller-key', 'placeholder-seller-key-BBB', { env, warn: (m) => warnings.push(m) });
  const file = join(dir, 'secrets.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(warnings.length >= 1 && warnings.every((w) => !w.includes('placeholder')));
  assert.equal(await loadSecret('provider-token', { env }), 'placeholder-provider-token-AAA');
  await deleteSecret('provider-token', { env });
  const raw = readFileSync(file, 'utf8');
  assert.ok(!raw.includes('placeholder-provider-token-AAA'), 'deleted value is gone');
  assert.ok(raw.includes('placeholder-seller-key-BBB'));
  assert.equal(await loadSecret('provider-token', { env }), null);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  rmSync(dir, { recursive: true, force: true });
});

test('Windows DPAPI round trip keeps only ciphertext on disk', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const dir = home();
  const env = { JACO_AGENT_HOME: dir, JACO_AGENT_SECRET_BACKEND: 'dpapi' };
  await saveSecret('provider-token', 'placeholder-dpapi-token-CCC', { env });
  const file = join(dir, 'secrets.dpapi.json');
  assert.ok(existsSync(file));
  assert.ok(!readFileSync(file, 'utf8').includes('placeholder-dpapi-token-CCC'));
  assert.ok(!existsSync(join(dir, 'secrets.json')), 'no plaintext fallback file');
  assert.equal(await loadSecret('provider-token', { env }), 'placeholder-dpapi-token-CCC');
  await deleteSecret('provider-token', { env });
  assert.equal(await loadSecret('provider-token', { env }), null);
  rmSync(dir, { recursive: true, force: true });
});

test('secrets are not printed', async () => {
  const dir = home();
  const env = { JACO_AGENT_HOME: dir, JACO_AGENT_SECRET_BACKEND: 'file' };
  await saveSecret('provider-token', 'placeholder-provider-token-DDD', { env, warn: () => {} });
  await saveSecret('skyfire-seller-key', 'placeholder-seller-key-EEE', { env, warn: () => {} });
  const res = spawnSync(process.execPath, [CLI, 'status'], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout + res.stderr;
  assert.match(res.stdout, /provider token: stored/i);
  assert.match(res.stdout, /skyfire seller key: stored/i);
  assert.ok(!out.includes('placeholder-provider-token-DDD'));
  assert.ok(!out.includes('placeholder-seller-key-EEE'));
  rmSync(dir, { recursive: true, force: true });
});
