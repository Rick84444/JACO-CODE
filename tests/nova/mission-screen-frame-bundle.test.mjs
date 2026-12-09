import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The runtime server ships as an esbuild CJS bundle in which import.meta is an empty object. The live
// desktop view resolved its frame directory through fileURLToPath(import.meta.url) and threw (HTTP 500)
// there. Reproduce the bundler's substitution on a copy of the module instead of needing esbuild.
async function loadAsBundled() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-frame-bundle-'));
  const source = fs.readFileSync(path.join(ROOT, 'agents', 'lib', 'mission-screen-frame.mjs'), 'utf8');
  assert.match(source, /import\.meta\.url/, 'fixture must exercise the import.meta path');
  const file = path.join(dir, 'mission-screen-frame.bundled.mjs');
  fs.writeFileSync(file, source.replaceAll('import.meta.url', '({}).url'));
  return { dir, mod: await import(pathToFileURL(file).href) };
}

test('frame path resolves inside the bundled runtime server without NOVA_STATE_DIR', async () => {
  const { dir, mod } = await loadAsBundled();
  try {
    const expected = path.join(ROOT, 'agents', '.agent-state', 'latest-observation.png');
    assert.equal(mod.missionScreenshotPath({ JACO_REPO_ROOT: ROOT }), expected);
    // The runtime runs with cwd=runtime/, one level below the root that holds agents/.
    assert.equal(mod.missionScreenshotPath({}, path.join(ROOT, 'runtime')), expected);
    assert.equal(mod.missionScreenshotPath({ NOVA_STATE_DIR: dir }), path.join(dir, 'latest-observation.png'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
