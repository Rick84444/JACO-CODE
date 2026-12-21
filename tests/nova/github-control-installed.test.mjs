import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGithubNovaControlInbox, githubControlRepoOverride } from '../../agents/lib/github-control-inbox.mjs';

const dir = (t, git) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-control-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  if (git) fs.mkdirSync(path.join(root, '.git'));
  return root;
};

test('an installed copy takes no commands from the source repository and never runs git', async t => {
  const override = githubControlRepoOverride({}, dir(t, false));
  assert.deepEqual(override, { repo: '' });
  let calls = 0;
  const inbox = createGithubNovaControlInbox({ missionClient: {}, token: '', gitExecImpl: async () => { calls++; return { stdout: '' }; }, ...override });
  assert.equal(inbox.enabled, false);
  assert.equal((await inbox.poll({}, { force: true })).enabled, false);
  assert.equal(calls, 0);
});
test('a source checkout keeps its control inbox', t => {
  assert.deepEqual(githubControlRepoOverride({}, dir(t, true)), {});
});
test('an operator can choose a repository explicitly', t => {
  assert.deepEqual(githubControlRepoOverride({ JACO_GITHUB_CONTROL_REPO: 'me/mine' }, dir(t, false)), {});
});
test('Nova applies the rule when it creates its inbox', () => {
  const src = fs.readFileSync(new URL('../../agents/hands-off-agent.mjs', import.meta.url), 'utf8');
  assert.match(src, /createGithubNovaControlInbox\(\{[\s\S]{0,700}\.\.\.githubControlRepoOverride\(\)/);
});
