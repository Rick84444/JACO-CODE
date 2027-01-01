// Every sub-test builds its own temp git project and state directory with fs.mkdtempSync and passes
// an explicit cwd to each git command, so one failing sub-test cannot leak state into the next.
// Cleanup runs in an afterEach hook, and progress plus git diagnostics go to stderr, because
// node --test reports failures on stdout, which a harness can swallow.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as nodeTest from 'node:test';
import { createMissionWorktrees, pruneIdleWorktrees } from './mission-worktree.mjs';

const note = message => {
  try { process.stderr.write(`[mission-worktree.test] ${message}\n`); } catch { /* stderr closed */ }
};

note(`boot node=${process.version}`);

// Older node:test builds do not export every named hook, so only what exists is used.
const testFn = typeof nodeTest.test === 'function' ? nodeTest.test
  : typeof nodeTest.default === 'function' ? nodeTest.default
    : typeof nodeTest.it === 'function' ? nodeTest.it
      : null;
if (!testFn) throw new Error('NODE_TEST_UNAVAILABLE');

const afterEachFn = typeof nodeTest.afterEach === 'function' ? nodeTest.afterEach : null;

// Every temp dir a sub-test creates is registered here and removed by the afterEach cleanup.
const tracked = [];

const cleanup = () => {
  for (const dir of tracked.splice(0).reverse()) {
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (error) { note(`cleanup failed for ${dir}: ${error?.message}`); }
  }
};

if (afterEachFn) afterEachFn(cleanup);
else process.on('exit', cleanup);

const it = (name, body) => testFn(name, async () => {
  note(`start: ${name}`);
  try {
    await body();
    note(`ok: ${name}`);
  } catch (error) {
    note(`fail: ${name}: ${error?.name || 'Error'}: ${error?.message}`);
    throw error;
  }
});

// Runs git without throwing, so a sub-test can assert the exit status itself.
const gitRun = (args, cwd) => {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
    spawnError: result.error ? result.error.message : null,
  };
};

// Setup helper: a non-zero git exit fails the sub-test with the command, cwd and git diagnostic.
const git = (args, cwd) => {
  const run = gitRun(args, cwd);
  if (run.status !== 0) note(`git ${args.join(' ')} exited ${run.status} in ${cwd}: ${run.stderr}`);
  assert.equal(run.status, 0, `git ${args.join(' ')} exited ${run.status} in ${cwd}: ${run.stderr}`);
  return run.stdout;
};

const makeTempDir = prefix => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tracked.push(dir);
  return dir;
};

// A real repository on disk: `git worktree` cannot be exercised against mocks.
const makeProject = ({ commit = true } = {}) => {
  const dir = makeTempDir('jaco-project-');
  git(['init'], dir);
  git(['config', 'user.email', 'nova@example.invalid'], dir);
  git(['config', 'user.name', 'Nova Test'], dir);
  // A global core.autocrlf=true (common on Windows) would check files out with CRLF in the worktree.
  git(['config', 'core.autocrlf', 'false'], dir);
  if (commit) {
    fs.writeFileSync(path.join(dir, 'README.md'), '# project\n', 'utf8');
    git(['add', 'README.md'], dir);
    git(['commit', '-m', 'initial commit'], dir);
  }
  return dir;
};

const fixture = ({ commit = true } = {}) => {
  const projectRoot = makeProject({ commit });
  const stateDir = makeTempDir('jaco-state-');
  return { projectRoot, stateDir, api: createMissionWorktrees({ stateDir }) };
};

it('pathFor resolves under stateDir/worktrees', () => {
  const stateDir = makeTempDir('jaco-state-');
  const api = createMissionWorktrees({ stateDir });
  assert.equal(api.pathFor('m1'), path.join(stateDir, 'worktrees', 'm1'));
});

it('ensure creates a worktree on branch jaco/m1 with the committed file', () => {
  const { projectRoot, stateDir, api } = fixture();
  const created = api.ensure({ projectRoot, missionId: 'm1' });
  assert.equal(created.path, path.join(stateDir, 'worktrees', 'm1'));
  assert.equal(created.branch, 'jaco/m1');
  assert.equal(created.created, true);
  assert.equal(fs.existsSync(created.path), true);
  assert.equal(fs.readFileSync(path.join(created.path, 'README.md'), 'utf8'), '# project\n');
  const head = gitRun(['rev-parse', '--abbrev-ref', 'HEAD'], created.path);
  assert.equal(head.status, 0);
  assert.equal(head.stdout, 'jaco/m1');
  assert.match(created.base, /^[0-9a-f]{40}$/);
});

it('a second ensure reuses the worktree with created:false', () => {
  const { projectRoot, stateDir, api } = fixture();
  api.ensure({ projectRoot, missionId: 'm1' });
  const again = api.ensure({ projectRoot, missionId: 'm1' });
  assert.deepEqual(again, { path: path.join(stateDir, 'worktrees', 'm1'), branch: 'jaco/m1', created: false });
});

it('a commit in the worktree leaves the project working copy clean', () => {
  const { projectRoot, api } = fixture();
  const created = api.ensure({ projectRoot, missionId: 'm1' });
  fs.writeFileSync(path.join(created.path, 'mission-notes.md'), 'worktree only\n', 'utf8');
  git(['add', 'mission-notes.md'], created.path);
  git(['commit', '-m', 'mission commit'], created.path);
  const status = gitRun(['status', '--porcelain'], projectRoot);
  assert.equal(status.status, 0);
  assert.equal(status.stdout, '');
  assert.equal(fs.existsSync(path.join(projectRoot, 'mission-notes.md')), false);
});

it('remove deletes the worktree but keeps the branch', () => {
  const { projectRoot, api } = fixture();
  const created = api.ensure({ projectRoot, missionId: 'm1' });
  assert.deepEqual(api.remove({ projectRoot, missionId: 'm1' }), { removed: true });
  assert.equal(fs.existsSync(created.path), false);
  const branches = gitRun(['branch', '--list', 'jaco/m1'], projectRoot);
  assert.equal(branches.status, 0);
  assert.match(branches.stdout, /jaco\/m1/);
});

it('ensure after remove re-attaches the existing branch with its commit', () => {
  const { projectRoot, stateDir, api } = fixture();
  const created = api.ensure({ projectRoot, missionId: 'm1' });
  fs.writeFileSync(path.join(created.path, 'mission-notes.md'), 'worktree only\n', 'utf8');
  git(['add', 'mission-notes.md'], created.path);
  git(['commit', '-m', 'mission commit'], created.path);
  api.remove({ projectRoot, missionId: 'm1' });
  const reattached = api.ensure({ projectRoot, missionId: 'm1' });
  assert.equal(reattached.created, true);
  assert.equal(reattached.path, path.join(stateDir, 'worktrees', 'm1'));
  assert.equal(reattached.branch, 'jaco/m1');
  const head = gitRun(['rev-parse', '--abbrev-ref', 'HEAD'], reattached.path);
  assert.equal(head.status, 0);
  assert.equal(head.stdout, 'jaco/m1');
  assert.equal(fs.readFileSync(path.join(reattached.path, 'mission-notes.md'), 'utf8'), 'worktree only\n');
});

it('invalid inputs: missionId ../x throws MISSION_ID_INVALID', () => {
  const { projectRoot, api } = fixture();
  assert.throws(() => api.pathFor('../x'), { message: 'MISSION_ID_INVALID' });
  assert.throws(() => api.ensure({ projectRoot, missionId: '../x' }), { message: 'MISSION_ID_INVALID' });
  assert.throws(() => api.remove({ projectRoot, missionId: '../x' }), { message: 'MISSION_ID_INVALID' });
  for(const id of ['.','..','trailing.','CON','nul.txt','LPT1','COM7.extra']){
    assert.throws(()=>api.pathFor(id),/MISSION_ID_INVALID/);
    assert.throws(()=>api.ensure({projectRoot,missionId:id}),/MISSION_ID_INVALID/);
    assert.throws(()=>api.remove({projectRoot,missionId:id}),/MISSION_ID_INVALID/);
  }
  assert.equal(fs.existsSync(path.join(projectRoot, 'worktrees')), false);
});

it('invalid inputs: a non-git temp dir throws PROJECT_NOT_GIT_ROOT', () => {
  const api = createMissionWorktrees({ stateDir: makeTempDir('jaco-state-') });
  const projectRoot = makeTempDir('jaco-plain-');
  assert.throws(() => api.ensure({ projectRoot, missionId: 'm1' }), { message: 'PROJECT_NOT_GIT_ROOT' });
});

it('invalid inputs: a subdirectory of the repository throws PROJECT_NOT_GIT_ROOT', () => {
  const { projectRoot, api } = fixture();
  const subdirectory = path.join(projectRoot, 'nested');
  fs.mkdirSync(subdirectory, { recursive: true });
  assert.throws(() => api.ensure({ projectRoot: subdirectory, missionId: 'm1' }), { message: 'PROJECT_NOT_GIT_ROOT' });
});

it('invalid inputs: a fresh git init without a commit throws PROJECT_HAS_NO_COMMITS', () => {
  const { projectRoot, api } = fixture({ commit: false });
  assert.throws(() => api.ensure({ projectRoot, missionId: 'm1' }), { message: 'PROJECT_HAS_NO_COMMITS' });
});

it('invalid inputs: a stateDir inside the project throws STATE_INSIDE_PROJECT', () => {
  const projectRoot = makeProject();
  const stateDir = path.join(projectRoot, '.jaco-worktrees');
  const api = createMissionWorktrees({ stateDir });
  assert.throws(() => api.ensure({ projectRoot, missionId: 'm1' }), { message: 'STATE_INSIDE_PROJECT' });
  assert.throws(() => api.remove({ projectRoot, missionId: 'm1' }), { message: 'STATE_INSIDE_PROJECT' });
  assert.equal(fs.existsSync(stateDir), false);
});


it('remove refuses modified, untracked and ignored mission files and leaves them intact',()=>{
  const {projectRoot,api}=fixture();
  fs.writeFileSync(path.join(projectRoot,'.gitignore'),'private.tmp\n');
  git(['add','.gitignore'],projectRoot);git(['commit','-m','ignore fixture'],projectRoot);
  const created=api.ensure({projectRoot,missionId:'dirty'});
  const readme=path.join(created.path,'README.md');
  fs.writeFileSync(readme,'uncommitted edit');
  assert.throws(()=>api.remove({projectRoot,missionId:'dirty'}),/MISSION_WORKTREE_DIRTY/);
  assert.equal(fs.readFileSync(readme,'utf8'),'uncommitted edit');
  git(['restore','README.md'],created.path);
  for(const name of ['untracked.txt','private.tmp']){
    const file=path.join(created.path,name);fs.writeFileSync(file,'keep me');
    assert.throws(()=>api.remove({projectRoot,missionId:'dirty'}),/MISSION_WORKTREE_DIRTY/);
    assert.equal(fs.readFileSync(file,'utf8'),'keep me');fs.unlinkSync(file);
  }
  assert.equal(api.remove({projectRoot,missionId:'dirty'}).removed,true);
});

it('remove refuses a foreign repository or a different mission branch at the expected path',()=>{
  const {projectRoot,api,stateDir}=fixture();
  const foreign=makeProject();
  const target=api.pathFor('foreign');fs.mkdirSync(path.dirname(target),{recursive:true});
  // A real worktree from another repository must not be deleted even if its branch
  // is deliberately named as if it were the intended mission.
  git(['worktree','add','-b','jaco/foreign',target,'HEAD'],foreign);
  assert.throws(()=>api.ensure({projectRoot,missionId:'foreign'}),/MISSION_WORKTREE_MISMATCH/);
  assert.throws(()=>api.remove({projectRoot,missionId:'foreign'}),/MISSION_WORKTREE_MISMATCH/);
  assert.ok(fs.existsSync(path.join(target,'README.md')));
  const other=api.ensure({projectRoot,missionId:'wrongbranch'});
  git(['switch','-c','different'],other.path);
  assert.throws(()=>api.remove({projectRoot,missionId:'wrongbranch'}),/MISSION_WORKTREE_MISMATCH/);
  assert.ok(fs.existsSync(other.path));
});

it('remove only unlinks proved borrowed dependencies and never follows an unrelated junction',()=>{
  const {projectRoot,api}=fixture();
  fs.writeFileSync(path.join(projectRoot,'.gitignore'),'node_modules/\n');
  git(['add','.gitignore'],projectRoot);git(['commit','-m','ignore dependency fixture'],projectRoot);
  const dependency=path.join(projectRoot,'node_modules');fs.mkdirSync(dependency);
  fs.writeFileSync(path.join(dependency,'marker.txt'),'keep source');
  const created=api.ensure({projectRoot,missionId:'borrowed'});
  const linked=path.join(created.path,'node_modules');
  assert.ok(fs.lstatSync(linked).isSymbolicLink());
  const dirty=path.join(created.path,'work.txt');fs.writeFileSync(dirty,'keep edit');
  assert.throws(()=>api.remove({projectRoot,missionId:'borrowed'}),/MISSION_WORKTREE_DIRTY/);
  assert.ok(fs.lstatSync(linked).isSymbolicLink());fs.unlinkSync(dirty);
  const foreign=makeTempDir('jaco-unrelated-');
  fs.writeFileSync(path.join(foreign,'marker.txt'),'keep other');
  fs.unlinkSync(linked);fs.symlinkSync(foreign,linked,'junction');
  assert.throws(()=>api.remove({projectRoot,missionId:'borrowed'}),/MISSION_WORKTREE_LINK_UNPROVEN/);
  assert.equal(fs.readFileSync(path.join(foreign,'marker.txt'),'utf8'),'keep other');
  fs.unlinkSync(linked);fs.symlinkSync(dependency,linked,'junction');
  assert.equal(api.remove({projectRoot,missionId:'borrowed'}).removed,true);
  assert.equal(fs.readFileSync(path.join(dependency,'marker.txt'),'utf8'),'keep source');
});

// prune: a pushed project (bare origin) so "pushed" can be told apart from "only on this computer".
const pushedFixture = () => {
  const f = fixture();
  const origin = makeTempDir('jaco-origin-');
  git(['init', '--bare'], origin);
  git(['remote', 'add', 'origin', origin], f.projectRoot);
  git(['push', 'origin', 'HEAD:refs/heads/main'], f.projectRoot);
  git(['fetch', 'origin'], f.projectRoot);
  return f;
};
const later = { now: Date.now() + 30 * 24 * 3600 * 1000, olderThanMs: 14 * 24 * 3600 * 1000 };

it('prune removes an old clean pushed worktree, keeps its branch, and keeps young, active, dirty and unpushed ones', () => {
  const { projectRoot, stateDir, api } = pushedFixture();
  for (const id of ['old', 'active', 'dirty', 'unpushed']) api.ensure({ projectRoot, missionId: id });
  fs.writeFileSync(path.join(api.pathFor('dirty'), 'edit.txt'), 'uncommitted\n');
  fs.writeFileSync(path.join(api.pathFor('unpushed'), 'work.txt'), 'x\n');
  git(['add', 'work.txt'], api.pathFor('unpushed'));
  git(['commit', '-m', 'local only'], api.pathFor('unpushed'));
  const young = api.prune({ isActive: id => id === 'active' });
  assert.deepEqual(young.removed, []);
  assert.ok(young.kept.every(item => item.reason === 'RECENT' || item.reason === 'ACTIVE'));
  const dry = api.prune({ ...later, isActive: id => id === 'active', dryRun: true });
  assert.deepEqual(dry.removed.map(i => i.missionId), ['old']);
  assert.ok(fs.existsSync(api.pathFor('old')));
  const result = api.prune({ ...later, isActive: id => id === 'active' });
  assert.deepEqual(result.removed.map(i => i.missionId), ['old']);
  const reasons = Object.fromEntries(result.kept.map(i => [i.missionId, i.reason]));
  assert.equal(reasons.active, 'ACTIVE');
  assert.equal(reasons.dirty, 'MISSION_WORKTREE_DIRTY');
  assert.equal(reasons.unpushed, 'UNPUSHED_COMMITS:1');
  assert.equal(fs.existsSync(path.join(stateDir, 'worktrees', 'old')), false);
  assert.ok(fs.existsSync(api.pathFor('dirty')) && fs.existsSync(api.pathFor('unpushed')) && fs.existsSync(api.pathFor('active')));
  assert.equal(gitRun(['rev-parse', '--verify', 'refs/heads/jaco/old'], projectRoot).status, 0);
});

it('prune keeps every worktree of a project that has no remote, and ignores folders that are not worktrees', () => {
  const { projectRoot, stateDir, api } = fixture();
  api.ensure({ projectRoot, missionId: 'local' });
  fs.mkdirSync(path.join(stateDir, 'worktrees', 'stray'), { recursive: true });
  const result = api.prune(later);
  assert.deepEqual(result.removed, []);
  assert.ok(fs.existsSync(api.pathFor('local')) && fs.existsSync(path.join(stateDir, 'worktrees', 'stray')));
  assert.equal(result.kept.length, 2);
});

it('prune on a state directory without worktrees is a no-op', () => {
  const stateDir = makeTempDir('jaco-state-');
  assert.deepEqual(createMissionWorktrees({ stateDir }).prune(later), { removed: [], kept: [], bytesFreed: null });
});

it('a mission unused for the whole window is pruned and leaves the cache; a recently used one stays', () => {
  const { projectRoot, api } = pushedFixture();
  api.ensure({ projectRoot, missionId: 'finished' });
  api.ensure({ projectRoot, missionId: 'busy' });
  const cache = new Map([['finished', {}], ['busy', {}]]);
  const lastUsed = new Map([['finished', Date.now()], ['busy', later.now - 1000]]);
  const result = pruneIdleWorktrees(api, { cache, lastUsed, ...later });
  assert.deepEqual(result.removed.map(i => i.missionId), ['finished']);
  assert.deepEqual([...cache.keys()], ['busy']);
  assert.equal(api.ensure({ projectRoot, missionId: 'finished' }).created, true);
});
