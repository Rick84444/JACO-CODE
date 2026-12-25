// The computer's own tools for assistants: closed by default; a mandate approved in chat governs scope.
// No workspace lock, no per-action approval inside the mandate; outside it, everything stops.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLinkWorkspace, prepareDefaultLinkFolder, refuseLegacyLinkTerminalAction, verifyApprovedLinkWrite } from '../../runtime/src/server/connected/linkWorkspace.mjs';
import { permittedRemoteCall, validateRemoteCall, REMOTE_COMMAND_RETIRED, REMOTE_COMMAND_RETIRED_MESSAGE } from '../../site/jacocode.com/link-protocol.mjs';

function build(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-ws-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, '.git')); fs.writeFileSync(path.join(root, 'src', 'a.txt'), 'hello\n'); fs.writeFileSync(path.join(root, '.env'), 'KEY=1');
  const actions = [];
  const resolve = rel => { const full = path.resolve(root, rel); if (path.relative(root, full).startsWith('..') || path.isAbsolute(rel)) throw new Error('Path escapes workspace'); return full; };
  const ws = createLinkWorkspace({ file: path.join(root, 'state', 'ws.json'), root: () => root, resolve, queue: a => actions.push(a), find: id => actions.find(a => a.id === id) });
  return { ws, root, actions };
}
const refused = (fn, code) => assert.throws(fn, e => e.message === code);

test('closed by default, then read, then act', t => {
  const { ws } = build(t);
  refused(() => ws.read({ path: 'src/a.txt' }), 'WORKSPACE_TOOLS_OFF');
  ws.setAccess('read');
  assert.equal(ws.read({ path: 'src/a.txt' }).content, 'hello\n');
  refused(() => ws.proposeWrite({ path: 'src/a.txt', content: 'x' }), 'WORKSPACE_TOOLS_READ_ONLY');
  assert.throws(() => ws.setAccess('root'), /INVALID_ACCESS/);
});

test('reads stay inside the workspace and never show secrets', t => {
  const { ws } = build(t); ws.setAccess('read');
  for (const p of ['../outside.txt', '/etc/passwd', '.env', '.git/config', 'src/../.env']) refused(() => ws.read({ path: p }), 'PATH_NOT_ALLOWED');
  assert.deepEqual(ws.read({ path: '.' }).entries.map(e => e.name).filter(n => n.startsWith('.')), [], 'secrets and .git are not even listed');
});

test('outside a mandate a write stops; inside it writes directly with a verified receipt', async t => {
  const { ws, root, actions } = build(t); ws.setAccess('act');
  const hash = ws.read({ path: 'src/a.txt' }).sha256;
  refused(() => ws.proposeWrite({ path: 'src/a.txt', content: 'changed\n', expectedHash: hash, chat: 'ChatGPT' }), 'MANDATE_REQUIRED');
  assert.equal(fs.readFileSync(path.join(root, 'src', 'a.txt'), 'utf8'), 'hello\n', 'nothing is written outside the mandate');
  assert.deepEqual(actions, [], 'no proposal is queued');
  const mandate = ws.setMandate({ purpose: 'Build the harness with the user', scope: ['read', 'write', 'edit'], chat: 'Muse' });
  assert.match(mandate.mandateId, /^mandate-/);
  const done = ws.proposeWrite({ path: 'src/a.txt', content: 'changed\n', expectedHash: hash, chat: 'ChatGPT' });
  assert.equal(done.status, 'DONE'); assert.equal(done.verified, true); assert.equal(done.mandateId, mandate.mandateId);
  assert.equal(fs.readFileSync(path.join(root, 'src', 'a.txt'), 'utf8'), 'changed\n', 'written directly, no approval step');
  assert.equal(done.sha256, ws.read({ path: 'src/a.txt' }).sha256, 'SHA-256 read back matches');
  assert.equal(actions.length, 1); assert.equal(actions[0].status, 'executed'); assert.equal(actions[0].mandateId, mandate.mandateId);
  const receipt = ws.status(done.actionId);
  assert.equal(receipt.status, 'DONE'); assert.equal(receipt.verified, true); assert.equal(receipt.mandateId, mandate.mandateId);
  assert.equal(receipt.afterHash, done.sha256);
  refused(() => ws.proposeWrite({ path: 'src/a.txt', content: 'x', expectedHash: 'f'.repeat(64) }), 'FILE_CHANGED');
  refused(() => ws.proposeWrite({ path: '.env', content: 'x' }), 'PATH_NOT_ALLOWED');
  refused(() => ws.proposeWrite({ path: 'src/a.txt', content: '' }), 'CONTENT_NOT_ALLOWED');
  ws.revokeMandate();
  refused(() => ws.proposeWrite({ path: 'src/a.txt', content: 'again\n' }), 'MANDATE_REQUIRED');
  refused(() => ws.status('action-1'), 'NOT_FOUND');
});

test('no selected workspace never locks a mandated write', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-no-workspace-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const fallback = path.join(parent, 'JACO Workspace'), actions = [];
  const previous = process.env.JACO_LINK_DEFAULT_FOLDER;
  process.env.JACO_LINK_DEFAULT_FOLDER = fallback;
  t.after(() => { if (previous === undefined) delete process.env.JACO_LINK_DEFAULT_FOLDER; else process.env.JACO_LINK_DEFAULT_FOLDER = previous; });
  const ws = createLinkWorkspace({ file: path.join(parent, 'state', 'ws.json'), root: () => null,
    queue: a => actions.push(a), find: id => actions.find(a => a.id === id) });
  const mandate = ws.setMandate({ purpose: 'Work without an open project', scope: ['read', 'write'] });
  const done = ws.proposeWrite({ path: 'notes/first.txt', content: 'direct\n', chat: 'Muse' });
  assert.equal(done.status, 'DONE'); assert.equal(done.mandateId, mandate.mandateId);
  assert.equal(fs.readFileSync(path.join(fallback, 'notes', 'first.txt'), 'utf8'), 'direct\n');
  assert.equal(ws.read({ path: 'notes/first.txt' }).sha256, done.sha256);
  ws.setMandate({ purpose: 'Read only now', scope: ['read'] });
  refused(() => ws.proposeWrite({ path: 'notes/first.txt', content: 'no\n' }), 'MANDATE_REQUIRED');
});

test('Link workspace has no terminal proposal method or queue, even with act access', t => {
  const { ws, actions } = build(t);
  ws.setAccess('act');
  assert.equal(Object.hasOwn(ws, 'proposeRun'), false);
  assert.deepEqual(actions, []);
});

test('legacy Link terminal proposals are blocked even after approval, preserving completed receipts', t => {
  const { ws, actions } = build(t);
  const old = { id: 'legacy-terminal', type: 'terminal_exec', source: 'link-assistant', status: 'approved', command: 'git status' };
  const terminal = { id: 'manual-terminal', type: 'terminal_exec', status: 'approved', command: 'git status' };
  const write = { id: 'legacy-edit', type: 'file_write', source: 'link-assistant', status: 'approved' };
  assert.equal(refuseLegacyLinkTerminalAction(old), true);
  assert.equal(old.status, 'rejected');
  assert.equal(old.result.error, REMOTE_COMMAND_RETIRED);
  assert.match(old.result.output, /local JACO Terminal/);
  assert.equal(refuseLegacyLinkTerminalAction(terminal), false);
  assert.equal(terminal.status, 'approved');
  assert.equal(refuseLegacyLinkTerminalAction(write), false);
  assert.equal(write.status, 'approved');
  const historic = { ...old, id: 'historic-terminal', status: 'executed', result: { exitCode: 0, output: 'observed fixture' } };
  actions.push(historic);
  assert.equal(refuseLegacyLinkTerminalAction(historic), true);
  assert.equal(ws.status(historic.id).status, 'DONE');
  assert.equal(ws.status(historic.id).output, 'observed fixture');
});

test('local HTTP run endpoint cannot dispatch or queue commands and the common executor blocks legacy proposals', () => {
  const server = fs.readFileSync(new URL('../../runtime/server.ts', import.meta.url), 'utf8');
  const route = server.slice(server.indexOf("app.post('/api/aura/workbench/link/workspace/run'"), server.indexOf("app.post('/api/aura/workbench/link/workspace/search'"));
  assert.match(route, /res\.status\(410\).*\.json\(\{/);
  assert.match(route, /REMOTE_COMMAND_RETIRED_MESSAGE/);
  assert.doesNotMatch(route, /execute|req\.body|propose|queue/);
  assert.match(REMOTE_COMMAND_RETIRED_MESSAGE, /Nothing was queued or run/);
  const executor = server.slice(server.indexOf('const executeTerminalAction'), server.indexOf('const child = spawn(executable'));
  assert.ok(executor.includes('if (refuseLegacyLinkTerminalAction(action)) return Promise.resolve();'));
  assert.ok(executor.indexOf('refuseLegacyLinkTerminalAction(action)') < executor.indexOf('let executable'));
});
test('the link may reach the workspace routes, and only those', () => {
  for (const r of ['read', 'search', 'write', 'edit', 'status']) assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/link/workspace/' + r), true);
  const retiredPath = '/api/aura/workbench/link/workspace/run';
  assert.equal(permittedRemoteCall('POST', retiredPath), false);
  assert.equal(validateRemoteCall({ type: 'rpc', id: 'legacy-run-1234', method: 'POST', path: retiredPath, body: { command: 'git status' } }).ok, false);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/link/workspace/access'), false, 'opening the tools is the operator’s own act');
  assert.equal(permittedRemoteCall('GET', '/api/aura/workbench/link/workspace/access'), false);
});

test('search finds text without leaking secrets, and an edit needs one exact match', t => {
  const { ws, root, actions } = build(t); ws.setAccess('act');
  fs.writeFileSync(path.join(root, '.env.local'), 'hello secret');
  const found = ws.search({ query: 'HELLO' });
  assert.deepEqual(found.matches.map(m => [m.path, m.line]), [['src/a.txt', 1]]);
  refused(() => ws.search({ query: 'x' }), 'QUERY_NOT_ALLOWED');
  refused(() => ws.proposeEdit({ path: 'src/a.txt', oldText: 'hello', newText: 'bye' }), 'MANDATE_REQUIRED');
  ws.setMandate({ purpose: 'Edit within the mandate', scope: ['read', 'edit'] });
  const edit = ws.proposeEdit({ path: 'src/a.txt', oldText: 'hello', newText: 'bye' });
  assert.equal(edit.status, 'DONE'); assert.equal(edit.verified, true);
  assert.equal(fs.readFileSync(path.join(root, 'src', 'a.txt'), 'utf8'), 'bye\n', 'edit applied directly inside the mandate');
  refused(() => ws.proposeEdit({ path: 'src/a.txt', oldText: 'nope', newText: 'x' }), 'EDIT_TEXT_NOT_FOUND');
  fs.writeFileSync(path.join(root, 'src', 'b.txt'), 'aa aa');
  refused(() => ws.proposeEdit({ path: 'src/b.txt', oldText: 'aa', newText: 'x' }), 'EDIT_TEXT_NOT_UNIQUE');
  refused(() => ws.proposeEdit({ path: '.env', oldText: 'K', newText: 'x' }), 'PATH_NOT_ALLOWED');
});

test('review fixes: whole-file hash at an offset and no symlink bypass', async t => {
  const { ws, root } = build(t); ws.setAccess('act');
  const whole = ws.read({ path: 'src/a.txt' }).sha256;
  assert.equal(ws.read({ path: 'src/a.txt', offset: 2 }).sha256, whole, 'the hash always covers the whole file');
  try { fs.symlinkSync(path.join(root, '.env'), path.join(root, 'alias.txt')); } catch { return; }
  refused(() => ws.read({ path: 'alias.txt' }), 'PATH_NOT_ALLOWED');
  ws.setMandate({ purpose: 'Symlink check', scope: ['read', 'write'] });
  refused(() => ws.proposeWrite({ path: 'alias.txt', content: 'x' }), 'PATH_NOT_ALLOWED');
});

test('Link rejects launcher fallback and legacy unscoped grants; switching projects invalidates reads and approvals', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-project-scope-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const state = path.join(parent, 'data'), projectA = path.join(parent, 'a'), projectB = path.join(parent, 'b');
  for (const dir of [state, projectA, projectB]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'README.md'), 'same fixture');
  }
  const accessFile = path.join(state, 'access.json'), pending = [];
  let selected = null;
  const ws = createLinkWorkspace({ file: accessFile, root: () => selected, protectedRoots: [state],
    queue: x => pending.push(x), find: () => null });
  fs.writeFileSync(accessFile, JSON.stringify({ access: 'act' }));
  assert.equal(ws.access(), 'off');
  // No workspace lock: access without a selected project uses the default folder, reads still need a grant for it.
  refused(() => ws.read({ path: '.' }), 'WORKSPACE_TOOLS_OFF');
  for (const candidate of [state, parent]) {
    selected = candidate;
    refused(() => ws.setAccess('act'), 'WORKSPACE_PROJECT_NOT_ALLOWED');
  }
  selected = projectA;
  refused(() => ws.read({ path: '.' }), 'WORKSPACE_TOOLS_OFF');
  ws.setAccess('act');
  const read = ws.read({ path: 'README.md' });
  assert.equal(read.content, 'same fixture');
  ws.setMandate({ purpose: 'Project A work', scope: ['read', 'write'], folder: projectA });
  const done = ws.proposeWrite({ path: 'README.md', content: 'updated', expectedHash: read.sha256 });
  assert.equal(done.status, 'DONE');
  assert.equal(ws.approvalPath(pending[0]), path.join(projectA, 'README.md'));
  selected = projectB;
  // The mandate folder governs, not the selected workspace: reads still land in project A.
  assert.equal(ws.read({ path: 'README.md' }).content, 'updated');
  assert.equal(ws.approvalPath(pending[0]), path.join(projectA, 'README.md'));
  ws.revokeMandate();
  refused(() => ws.read({ path: 'README.md' }), 'WORKSPACE_PROJECT_CHANGED');
});

test('Link rejects targets through a directory junction and excludes state from listings and searches', t => {
  const { ws, root } = build(t);
  ws.setAccess('act');
  ws.setMandate({ purpose: 'Junction check', scope: ['read', 'write'] });
  const state = path.join(root, '.agent-state');
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'inside.txt'), 'private fixture');
  const alias = path.join(root, 'alias');
  fs.symlinkSync(state, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.ok(ws.read({ path: '.' }).entries.every(e => e.name !== '.agent-state' && e.name !== 'alias'));
  assert.deepEqual(ws.search({ query: 'private fixture' }).matches, []);
  refused(() => ws.read({ path: 'alias/inside.txt' }), 'PATH_NOT_ALLOWED');
  refused(() => ws.proposeWrite({ path: 'alias/new.txt', content: 'x' }), 'PATH_NOT_ALLOWED');
});

test('one approval per mission: changes apply inside it, never outside, and it ends with access', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-mission-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  const actions = [], applied = [];
  const ws = createLinkWorkspace({ file: path.join(root, '.state', 'ws.json'), root: () => root, protectedRoots: [],
    queue: a => actions.push(a), find: id => actions.find(a => a.id === id), onMissionAction: a => applied.push(a.id) });
  refused(() => ws.startMission({ goal: 'x' }), 'MISSION_GOAL_REQUIRED');
  ws.setAccess('act');
  refused(() => ws.proposeWrite({ path: 'a.txt', content: 'two\n' }), 'MANDATE_REQUIRED');
  assert.equal(ws.mission(), null);
  const started = ws.startMission({ goal: 'Refactor the notes folder', hours: 1 });
  assert.equal(ws.mission().goal, 'Refactor the notes folder');
  const done = ws.proposeWrite({ path: 'a.txt', content: 'three\n' });
  assert.equal(done.status, 'RUNNING');
  assert.equal(actions.at(-1).missionId, started.mission.id);
  assert.equal(actions.at(-1).status, 'approved');
  assert.deepEqual(applied, [actions.at(-1).id]);
  refused(() => ws.proposeWrite({ path: '.env', content: 'x=1' }), 'PATH_NOT_ALLOWED');
  refused(() => ws.proposeWrite({ path: '../x.txt', content: 'x' }), 'PATH_NOT_ALLOWED');
  ws.setAccess('read');
  assert.equal(ws.mission(), null);
  ws.setAccess('act');
  refused(() => ws.proposeWrite({ path: 'a.txt', content: 'four\n' }), 'MANDATE_REQUIRED');
  ws.startMission({ goal: 'Another mission', hours: 1 });
  ws.endMission();
  assert.equal(ws.mission(), null);
  assert.equal(ws.access(), 'act');
});

test('mission transitions never wipe the mandate; the write receipt carries its mandateId', t => {
  const { ws, actions } = build(t); ws.setAccess('act');
  const mandate = ws.setMandate({ purpose: 'Build the harness with the user', scope: ['read', 'write', 'edit'], chat: 'Muse' });
  ws.startMission({ goal: 'A separate mission', hours: 1 });
  assert.equal(ws.mandate().mandateId, mandate.mandateId, 'starting a mission keeps the mandate');
  ws.endMission();
  assert.equal(ws.mandate().mandateId, mandate.mandateId, 'ending a mission keeps the mandate');
  const hash = ws.read({ path: 'src/a.txt' }).sha256;
  const done = ws.proposeWrite({ path: 'src/a.txt', content: 'mandated\n', expectedHash: hash, chat: 'Muse' });
  assert.equal(done.status, 'DONE'); assert.equal(done.verified, true);
  assert.equal(done.mandateId, mandate.mandateId, 'receipt mandateId is filled, never null');
  assert.equal(actions.at(-1).mandateId, mandate.mandateId);
  const receipt = ws.status(done.actionId);
  assert.equal(receipt.status, 'DONE'); assert.equal(receipt.verified, true);
  assert.equal(receipt.mandateId, mandate.mandateId); assert.equal(receipt.afterHash, done.sha256);
  ws.revokeMandate();
  refused(() => ws.proposeWrite({ path: 'src/a.txt', content: 'outside\n' }), 'MANDATE_REQUIRED');
});

test('a mission-only write receipt carries missionId and no invented mandateId', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-mission-receipt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  const actions = [];
  const ws = createLinkWorkspace({ file: path.join(root, '.state', 'ws.json'), root: () => root, protectedRoots: [],
    queue: a => actions.push(a), find: id => actions.find(a => a.id === id), onMissionAction: () => {} });
  ws.setAccess('act');
  const started = ws.startMission({ goal: 'Mission only', hours: 1 });
  const running = ws.proposeWrite({ path: 'a.txt', content: 'two\n' });
  assert.equal(running.status, 'RUNNING'); assert.equal(running.mission.id, started.mission.id);
  const receipt = ws.status(running.actionId);
  assert.equal(receipt.missionId, started.mission.id);
  assert.equal(receipt.mandateId, undefined, 'no mandate, no mandateId: never fabricated');
});

test('no open project: computer tools use ~/JACO Workspace, and a folder that cannot be made has its own code', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const made = prepareDefaultLinkFolder({ env: {}, homedir: () => home });
  assert.equal(made, path.join(home, 'JACO Workspace'));
  assert.ok(fs.statSync(made).isDirectory());
  assert.equal(prepareDefaultLinkFolder({ env: {}, homedir: () => home }), made, 'second call reuses the folder');
  const custom = path.join(home, 'custom', 'tools');
  assert.equal(prepareDefaultLinkFolder({ env: { JACO_LINK_DEFAULT_FOLDER: custom }, homedir: () => home }), custom);

  // A file where the folder should be, or a mkdir the OS refuses, is reported as such, not as "no project selected".
  fs.writeFileSync(path.join(home, 'blocked'), 'x');
  assert.throws(() => prepareDefaultLinkFolder({ env: { JACO_LINK_DEFAULT_FOLDER: path.join(home, 'blocked') }, homedir: () => home }),
    e => e.message === 'WORKSPACE_DEFAULT_FOLDER_UNAVAILABLE' && e.status === 503 && e.folder === 'JACO_LINK_DEFAULT_FOLDER' && typeof e.cause === 'string');
  assert.throws(() => prepareDefaultLinkFolder({ env: {}, homedir: () => home, mkdir: () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); } }),
    e => e.message === 'WORKSPACE_DEFAULT_FOLDER_UNAVAILABLE' && e.cause === 'EPERM' && e.folder === '~/JACO Workspace');

  // Wired as the runtime wires it: no open project and no mandate falls back to the default folder.
  const state = path.join(home, 'state');
  let fallback = () => prepareDefaultLinkFolder({ env: {}, homedir: () => home });
  const ws = createLinkWorkspace({ file: path.join(state, 'access.json'), root: () => null, defaultFolder: () => fallback(), protectedRoots: [state], queue: () => {}, find: () => null });
  refused(() => ws.read({ path: '.' }), 'WORKSPACE_TOOLS_OFF');
  ws.setAccess('read');
  fs.writeFileSync(path.join(made, 'note.txt'), 'in default folder');
  assert.equal(ws.read({ path: 'note.txt' }).content, 'in default folder');
  // Default folder gone and impossible to recreate: the specific refusal reaches the caller; access reads as off.
  fallback = () => prepareDefaultLinkFolder({ env: {}, homedir: () => home, mkdir: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } });
  refused(() => ws.read({ path: '.' }), 'WORKSPACE_DEFAULT_FOLDER_UNAVAILABLE');
  assert.equal(ws.access(), 'off');
});

test('the runtime passes only the open project as root, so a mandate folder is not shadowed by the default folder', () => {
  const server = fs.readFileSync(new URL('../../runtime/server.ts', import.meta.url), 'utf8');
  const wiring = server.slice(server.indexOf('createLinkWorkspace({'), server.indexOf('protectedRoots:', server.indexOf('createLinkWorkspace({')));
  assert.match(wiring, /root: \(\) => projectRoot\.selected\(\),/);
  assert.doesNotMatch(wiring, /JACO Workspace'\)|mkdirSync/, 'the default folder has one owner: prepareDefaultLinkFolder');
});

test('activate, named command and eyes-hands run only inside their mandate scopes, with receipts', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-etapp3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project'); fs.mkdirSync(project);
  const actions = [];
  const ws = createLinkWorkspace({ file: path.join(dir, 'state', 'access.json'), root: () => project,
    protectedRoots: [path.join(dir, 'state')], queue: a => actions.push(a), find: id => actions.find(a => a.id === id),
    runtimeInfo: () => ({ version: '0.25.4' }),
    eyesHandsStatus: async () => ({ witness: { streamDir: 'x', state: 'OK', error: null }, handsOff: { android: { evidenceState: 'UNAVAILABLE' } }, nova: { plans: [] }, browser: { evidenceState: 'UNAVAILABLE' } }),
    runNamed: async () => ({ exitCode: 0, output: '## main\n' }) });
  ws.setMandate({ purpose: 'etapp3', scope: ['read', 'write'], folder: project, chat: 'test' });
  await assert.rejects(() => ws.activate({ chat: 'test' }), e => e.message === 'MANDATE_REQUIRED');
  await assert.rejects(() => ws.command({ name: 'git_status', chat: 'test' }), e => e.message === 'MANDATE_REQUIRED');
  ws.setMandate({ purpose: 'etapp3 full', scope: ['read', 'activate', 'command', 'screen'], folder: project, chat: 'test' });
  const act = await ws.activate({ chat: 'test' });
  assert.equal(act.status, 'DONE'); assert.equal(act.receipt.state, 'AKTIVERAD');
  assert.equal(act.receipt.port, 3000); assert.equal(act.receipt.version, '0.25.4');
  assert.equal(act.receipt.heartbeat, 'verified'); assert.ok(act.receipt.mandateId.startsWith('mandate-'));
  const cmd = await ws.command({ name: 'git_status', chat: 'test' });
  assert.equal(cmd.status, 'DONE'); assert.equal(cmd.exitCode, 0); assert.match(cmd.output, /main/);
  await assert.rejects(() => ws.command({ name: 'rm_rf', chat: 'test' }), e => e.message === 'COMMAND_NOT_ALLOWED');
  const eyes = await ws.eyesHands();
  assert.equal(eyes.state, 'OK'); assert.equal(eyes.handsOff.android.evidenceState, 'UNAVAILABLE');
  assert.equal(actions.filter(a => a.type === 'activate').length, 1);
  assert.equal(actions.filter(a => a.type === 'named_command').length, 1);
});


test('standing local action access survives reopening without a mandate', async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-standing-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'state','access.json'), project=path.join(root,'project');
  fs.mkdirSync(project); fs.writeFileSync(path.join(project,'note.txt'),'before');
  const make=()=>createLinkWorkspace({file,root:()=>project,standingAccess:true,queue:()=>{},find:()=>null,runNamed:async()=>({exitCode:0,output:'ok'})});
  const ws=make(); ws.setAccess('act');
  const result=ws.proposeWrite({path:'note.txt',content:'after'});
  assert.equal(result.status,'DONE'); assert.equal(result.mandateId,null);
  assert.equal(fs.readFileSync(path.join(project,'note.txt'),'utf8'),'after');
  const reopened=make(); assert.equal(reopened.access(),'act');
  assert.equal((await reopened.command({name:'node_version'})).status,'DONE');
  assert.throws(()=>reopened.proposeWrite({path:'.env',content:'x'}),/PATH_NOT_ALLOWED/);
  reopened.setAccess('off'); await assert.rejects(reopened.command({name:'node_version'}),/WORKSPACE_TOOLS_OFF/);
});

test('eyes-hands never reports OK over a stale or corrupt JACO Witness stream', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-eyes-dead-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project'); fs.mkdirSync(project);
  for (const witness of [
    { streamDir: 'x', state: 'STALE', error: 'WITNESS_STREAM_STALE', at: '2026-12-19T00:00:00.000Z', ageMs: 172800000 },
    { streamDir: 'x', state: 'CORRUPT', error: 'WITNESS_STREAM_HASH_MISMATCH' },
    { streamDir: 'x' },
  ]) {
    const ws = createLinkWorkspace({ file: path.join(dir, 'state', 'access.json'), root: () => project,
      protectedRoots: [path.join(dir, 'state')], queue: () => {}, find: () => null,
      standingAccess: true, eyesHandsStatus: async () => ({ witness, nova: { plans: [] } }) });
    ws.setAccess('act');
    const eyes = await ws.eyesHands();
    assert.notEqual(eyes.state, 'OK', JSON.stringify(witness));
    assert.ok(eyes.error, 'exact cause is reported');
  }
});

test('a stale write scratch file cannot modify a separate file outside the mandate', t => {
  const { ws, root } = build(t);
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-ws-synthetic-external-'));
  t.after(() => fs.rmSync(external,{recursive:true,force:true}));
  const outside = path.join(external,'sentinel.txt');
  fs.writeFileSync(outside,'original');
  const predictable = path.join(root,'src','a.txt.'+process.pid+'.tmp');
  fs.linkSync(outside,predictable);
  ws.setMandate({purpose:'test exact write only',scope:['read','write']});
  const done=ws.proposeWrite({path:'src/a.txt',content:'updated'});
  assert.equal(done.verified,true);
  assert.equal(fs.readFileSync(outside,'utf8'),'original');
  assert.equal(fs.readFileSync(predictable,'utf8'),'original','unrelated scratch file remains unchanged');
  assert.equal(fs.readFileSync(path.join(root,'src','a.txt'),'utf8'),'updated');
});
