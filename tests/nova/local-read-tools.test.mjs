import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLocalReadToolHandlers, LOCAL_READ_OPERATIONS } from '../../runtime/src/server/connected/localReadTools.mjs';

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'jaco-local-read-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'approved');
  const unrelated = path.join(temp, 'unrelated');
  await Promise.all([fs.mkdir(root), fs.mkdir(unrelated)]);
  return { temp, root, unrelated };
}

test('handler registry is exact; unknown, command, URL, and extra fields never execute', async () => {
  let calls = 0;
  const h = createLocalReadToolHandlers({ readOwnHealth: () => { calls++; } });
  assert.deepEqual(Object.keys(h), LOCAL_READ_OPERATIONS);
  assert.equal(Object.hasOwn(h, 'execute'), false);
  assert.deepEqual(await h.node_version({ command: 'node' }), { ok: false, error: 'LOCAL_READ_ARGS_INVALID' });
  assert.deepEqual(await h.owned_health({ url: 'http://example.invalid' }), { ok: false, error: 'LOCAL_READ_ARGS_INVALID' });
  assert.deepEqual(await h.fixture_list({ root: 'outside' }), { ok: false, error: 'LOCAL_READ_ARGS_INVALID' });
  assert.equal(calls, 0);
});

test('node version comes from the current process; health requires a trusted local reader and projects safely', async () => {
  const calls = [];
  const h = createLocalReadToolHandlers({ readOwnHealth: signal => {
    calls.push(signal);
    return { state: 'DEGRADED', version: '0.24.0-dev.1', extra: 'private-error' };
  } });
  assert.deepEqual(await h.node_version({}), { ok: true, data: { version: process.versions.node } });
  assert.deepEqual(await h.owned_health({}), { ok: true, data: { state: 'DEGRADED', version: '0.24.0-dev.1' } });
  assert(calls[0] instanceof AbortSignal);
  for (const readOwnHealth of [undefined, async () => { throw Error('private-error'); }, async () => ({state:'unknown', version:'0.24.0'})]) {
    const unavailable = createLocalReadToolHandlers({ readOwnHealth });
    assert.deepEqual(await unavailable.owned_health({}), { ok: false, error: 'LOCAL_READ_HEALTH_UNAVAILABLE' });
  }
});

test('only disclosed fixture files get basename and bytes, not file contents, and no default root is chosen', async t => {
  const { root } = await fixture(t);
  await fs.writeFile(path.join(root, 'b.txt'), 'abc');
  await fs.writeFile(path.join(root, 'a.txt'), 'abc123');
  await fs.writeFile(path.join(root, '.hidden'), 'synthetic-only');
  await fs.mkdir(path.join(root, 'folder'));
  await fs.writeFile(path.join(root, 'folder', 'nested.txt'), 'synthetic-only');
  const h = createLocalReadToolHandlers({ fixtureRoot: root });
  const a = { name: 'a.txt', kind: 'file', bytes: 6 };
  const b = { name: 'b.txt', kind: 'file', bytes: 3 };
  assert.deepEqual(await h.fixture_stat({ name: 'b.txt' }), { ok: true, data: b });
  assert.deepEqual(await h.fixture_list({}), { ok: true, data: { entries: [a,b], truncated:false } });
  assert.deepEqual(await h.fixture_stat({ name: 'folder' }), { ok: false, error: 'LOCAL_READ_FIXTURE_FILE_UNAVAILABLE' });
  assert.deepEqual(await createLocalReadToolHandlers().fixture_list({}), { ok: false, error: 'LOCAL_READ_FIXTURE_ROOT_UNAVAILABLE' });
});

test('stat refuses traversal, Windows aliases and hidden names across platforms', async t => {
  const { root, unrelated } = await fixture(t);
  await fs.writeFile(path.join(unrelated,'other.txt'), 'synthetic-only');
  const h = createLocalReadToolHandlers({ fixtureRoot: root });
  for (const name of [path.join(unrelated,'other.txt'), '../unrelated/other.txt', '..\\unrelated\\other.txt', '%2e%2e',
    'C:outside.txt', 'x.txt:other', 'NUL.txt', 'LPT1','COM3.bin', '.hidden','file.','folder/file.txt','file.txt\n', '.']) {
    assert.deepEqual(await h.fixture_stat({ name }), { ok:false,error:'LOCAL_READ_ARGS_INVALID' }, name);
  }
  for(const fixtureRoot of ['//host/share/folder','..','/',path.parse(root).root]) {
    const rootDenied = createLocalReadToolHandlers({ fixtureRoot });
    assert.deepEqual(await rootDenied.fixture_list({}), { ok:false,error:'LOCAL_READ_FIXTURE_ROOT_UNAVAILABLE' });
  }
});

test('filesystem aliases are not followed: Windows junctions/directory symlinks, ancestor aliases, hardlinks', async t => {
  const { temp, root, unrelated } = await fixture(t);
  await fs.writeFile(path.join(unrelated,'other.txt'), 'synthetic-only');
  await fs.mkdir(path.join(unrelated,'nested'));
  await fs.link(path.join(unrelated,'other.txt'), path.join(root,'Alias.txt'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(unrelated, path.join(root,'childLink'), linkType);
  const externalAlias = path.join(temp, 'outerLink');
  await fs.symlink(unrelated, externalAlias, linkType);
  const h = createLocalReadToolHandlers({ fixtureRoot: root });
  assert.deepEqual(await h.fixture_stat({name:'Alias.txt'}), { ok:false,error:'LOCAL_READ_FIXTURE_FILE_UNAVAILABLE' });
  assert.deepEqual(await h.fixture_stat({name:'childLink'}), { ok:false,error:'LOCAL_READ_FIXTURE_FILE_UNAVAILABLE' });
  assert.deepEqual(await h.fixture_list({}), { ok:true,data:{entries:[],truncated:false} });
  for(const alias of [externalAlias,path.join(externalAlias,'nested')]) {
    assert.deepEqual(await createLocalReadToolHandlers({fixtureRoot:alias}).fixture_list({}), {
      ok:false,error:'LOCAL_READ_FIXTURE_ROOT_UNAVAILABLE',
    });
  }
});

test('listing is bounded and marks truncation rather than silently accepting a huge result', async t => {
  const { root } = await fixture(t);
  await Promise.all(Array.from({ length: 60 }, (_, i) => fs.writeFile(path.join(root, 'fixture-'+i+'.txt'), 'q')));
  const result = await createLocalReadToolHandlers({ fixtureRoot: root }).fixture_list({});
  assert.equal(result.ok,true);
  assert.equal(result.data.entries.length,50);
  assert.equal(result.data.truncated,true);
  assert.equal(JSON.stringify(result).includes(root),false);
});
