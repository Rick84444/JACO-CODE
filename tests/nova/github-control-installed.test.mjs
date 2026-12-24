// An installed JACO has no source checkout. It must not take commands from the maintainers' repository by default.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const source = fileURLToPath(new URL('../../', import.meta.url));

// Copies the shipped agent code to another folder and asks the real module there, in its own process.
function ask(t, { git = false, env = {}, lateEnv = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-installed-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const folder of ['agents/lib', 'gateway/src']) fs.cpSync(path.join(source, folder), path.join(root, folder), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  if (git) fs.mkdirSync(path.join(root, '.git'));
  const module = pathToFileURL(path.join(root, 'agents/lib/github-control-inbox.mjs')).href;
  const script = `
    const { createGithubNovaControlInbox } = await import(${JSON.stringify(module)});
    Object.assign(process.env, ${JSON.stringify(lateEnv)});
    const calls = [];
    const inbox = createGithubNovaControlInbox({ missionClient: {},
      fetchImpl: async url => { calls.push('net ' + url); throw new Error('blocked'); },
      gitExecImpl: async () => { calls.push('git'); throw new Error('blocked'); } });
    await inbox.poll({}, { force: true });
    console.log(JSON.stringify({ enabled: inbox.enabled, reason: inbox.disabledReason, repo: inbox.repo, calls }));`;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(JACO_|GH_TOKEN$|GITHUB_TOKEN$)/.test(key)));
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: { ...clean, ...env }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').at(-1));
}

test('an installed copy reads nothing from the source repository, even with a GitHub token present', t => {
  const answer = ask(t, { env: { GH_TOKEN: 'test-token' } });
  assert.deepEqual(answer.calls, []);
  assert.equal(answer.enabled, false);
  assert.match(answer.reason, /^GITHUB_CONTROL_INSTALLED_NO_OWN_REPO:.*JACO_GITHUB_CONTROL_REPO/);
});

test('a project folder with .git does not make an installed copy a source checkout', t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-project-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  fs.mkdirSync(path.join(project, '.git'));
  const answer = ask(t, { env: { GH_TOKEN: 'test-token', JACO_REPO_ROOT: project } });
  assert.equal(answer.enabled, false);
  assert.deepEqual(answer.calls, []);
});

test('an installed copy uses a repository the operator chose', t => {
  const answer = ask(t, { env: { GH_TOKEN: 'test-token', JACO_GITHUB_CONTROL_REPO: 'me/mine' } });
  assert.equal(answer.enabled, true);
  assert.equal(answer.repo, 'me/mine');
  assert.ok(answer.calls.length > 0 && answer.calls.every(call => call.includes('/me/mine/') || call === 'git'));
});

test('a repository from .env, read after the module is loaded, counts as chosen', t => {
  const answer = ask(t, { lateEnv: { GH_TOKEN: 'test-token', JACO_GITHUB_CONTROL_REPO: 'me/mine' } });
  assert.equal(answer.repo, 'me/mine');
  assert.equal(answer.enabled, true);
});

test('a source checkout keeps its control inbox', t => {
  const answer = ask(t, { git: true, env: { GH_TOKEN: 'test-token' } });
  assert.equal(answer.enabled, true);
  assert.equal(answer.repo, 'Rick84444/jaco-code');
});
