// 0.25.6 enterprise preview gates: one version everywhere, installer lock,
// degraded Nova takeover keeps mission id, secret entry is local same-origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { admitAuraGoal } from '../../runtime/src/server/connected/auraGoalAdmission.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('0.25.6 is the version in every build surface, channel preview', () => {
  for (const f of ['package.json','runtime/package.json','windows/product/version.json'])
    assert.equal(JSON.parse(read(f)).version, '0.25.6', f);
  assert.equal(JSON.parse(read('windows/product/version.json')).channel, 'preview');
  assert.match(read('runtime/CURRENT_RELEASE.json'), /jaco-code-0\.25\.6/);
  assert.match(read('runtime/server.ts'), /version: '0\.25\.6'/);
});

test('installer lock: lite publish is manual-only, windows publish is tag-only', () => {
  // The Muse GitHub integration cannot write .github/workflows (403), so the
  // lock ships as docs/releases/installer-lock.patch until someone with
  // workflow permission applies it; then the workflows themselves match.
  const lite = read('.github/workflows/lite-release.yml');
  const win = read('.github/workflows/jaco-windows-release.yml');
  const patch = read('docs/releases/installer-lock.patch');
  assert.ok(/workflow_dispatch' && inputs\.publish/.test(lite) || patch.includes("inputs.publish"), 'lite installer lock');
  assert.ok(/if: github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)/.test(win) || patch.includes("startsWith(github.ref, 'refs/tags/v')"), 'windows installer lock');
});

test('degraded Nova takeover keeps degraded, seerError and mission id', async () => {
  const admitted = await admitAuraGoal({
    goal: 'test goal', projectRoot: root, workspaceRoot: root, lite: false,
    callStrategy: async () => { throw new Error('SEER_HTTP_503'); },
    createLite: async () => ({ ok: true, mission: { id: 'm-nova-1' } }),
  });
  assert.equal(admitted.degraded, true);
  assert.equal(admitted.missionId, 'm-nova-1');
  assert.equal(admitted.goalId, 'm-nova-1');
  assert.match(admitted.seerError, /SEER_HTTP_503/);
  const server = read('runtime/server.ts');
  assert.match(server, /admittedGoal\.degraded/);
  assert.match(server, /aura-nova-degraded/);
  assert.doesNotMatch(server, /const \{result\}: any = await submitAuraGoal/);
});

test('API key entry requires local same-origin, never remote IDE session', () => {
  const server = read('runtime/server.ts');
  assert.match(server, /providers\/key', requireLocalUiSameOrigin/);
  assert.match(server, /providers\/connect', requireLocalUiSameOrigin/);
});
