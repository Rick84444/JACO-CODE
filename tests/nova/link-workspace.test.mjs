// The computer's own tools for assistants: closed by default, workspace-only, and nothing changes without approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLinkWorkspace, splitCommand, isReadOnlyCommand } from '../../runtime/src/server/connected/linkWorkspace.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

function build(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-ws-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, '.git')); fs.writeFileSync(path.join(root, 'src', 'a.txt'), 'hello\n'); fs.writeFileSync(path.join(root, '.env'), 'KEY=1');
  const actions = [], ran = [];
  const resolve = rel => { const full = path.resolve(root, rel); if (path.relative(root, full).startsWith('..') || path.isAbsolute(rel)) throw new Error('Path escapes workspace'); return full; };
  const ws = createLinkWorkspace({ file: path.join(root, 'state', 'ws.json'), root: () => root, resolve, queue: a => actions.push(a), find: id => actions.find(a => a.id === id),
    readOnlyRun: async a => { ran.push(a.command); a.status = 'executed'; a.result = { success: true, exitCode: 0, output: 'ok' }; } });
  return { ws, root, actions, ran };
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

test('a write is queued, never made, and a stale hash is refused', t => {
  const { ws, root, actions } = build(t); ws.setAccess('act');
  const hash = ws.read({ path: 'src/a.txt' }).sha256;
  const queued = ws.proposeWrite({ path: 'src/a.txt', content: 'changed\n', expectedHash: hash, chat: 'ChatGPT' });
  assert.equal(queued.status, 'PENDING_APPROVAL');
  assert.equal(fs.readFileSync(path.join(root, 'src', 'a.txt'), 'utf8'), 'hello\n', 'nothing is written before approval');
  assert.equal(actions[0].type, 'file_write'); assert.equal(actions[0].status, 'pending'); assert.equal(actions[0].currentCode, 'hello\n');
  refused(() => ws.proposeWrite({ path: 'src/a.txt', content: 'x', expectedHash: 'f'.repeat(64) }), 'FILE_CHANGED');
  refused(() => ws.proposeWrite({ path: '.env', content: 'x' }), 'PATH_NOT_ALLOWED');
  refused(() => ws.proposeWrite({ path: 'src/a.txt', content: '' }), 'CONTENT_NOT_ALLOWED');
  assert.equal(ws.status(queued.actionId).status, 'PENDING_APPROVAL');
  actions[0].status = 'executed'; actions[0].result = { success: true, beforeHash: 'a', afterHash: 'b' };
  assert.equal(ws.status(queued.actionId).afterHash, 'b');
  refused(() => ws.status('action-1'), 'NOT_FOUND');
});

test('commands: shell tricks are refused, read-only ones run at once, the rest wait for approval', async t => {
  const { ws, actions, ran } = build(t); ws.setAccess('act');
  for (const bad of ['ls; rm -rf /', 'cat a | sh', 'echo $HOME', 'npm test > out', 'ls `id`', '']) assert.throws(() => splitCommand(bad), /COMMAND_NOT_ALLOWED/);
  assert.equal(isReadOnlyCommand(['git', 'status']), true);
  for (const w of [['git', 'diff', '--output=x'], ['git', 'push'], ['git', '-c', 'core.pager=sh', 'log'], ['ls', '-la', '--ext-diff'], ['npm', 'test'], ['pwd', 'x']]) assert.equal(isReadOnlyCommand(w), false, w.join(' '));
  const now = await ws.proposeRun({ command: 'git status' });
  assert.equal(now.ranWithoutApproval, true); assert.equal(now.status, 'DONE'); assert.deepEqual(ran, ['git status']);
  const later = await ws.proposeRun({ command: 'npm test' });
  assert.equal(later.status, 'PENDING_APPROVAL'); assert.deepEqual(ran, ['git status'], 'npm test has not run');
  assert.equal(actions.find(a => a.id === later.actionId).status, 'pending');
});

test('the link may reach the workspace routes, and only those', () => {
  for (const r of ['read', 'write', 'run', 'status']) assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/link/workspace/' + r), true);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/link/workspace/access'), false, 'opening the tools is the operator’s own act');
  assert.equal(permittedRemoteCall('GET', '/api/aura/workbench/link/workspace/access'), false);
});

test('search finds text without leaking secrets, and an edit needs one exact match', t => {
  const { ws, root, actions } = build(t); ws.setAccess('act');
  fs.writeFileSync(path.join(root, '.env.local'), 'hello secret');
  const found = ws.search({ query: 'HELLO' });
  assert.deepEqual(found.matches.map(m => [m.path, m.line]), [['src/a.txt', 1]]);
  refused(() => ws.search({ query: 'x' }), 'QUERY_NOT_ALLOWED');
  const edit = ws.proposeEdit({ path: 'src/a.txt', oldText: 'hello', newText: 'bye' });
  assert.equal(edit.status, 'PENDING_APPROVAL');
  assert.equal(actions[0].newContent, 'bye\n'); assert.equal(fs.readFileSync(path.join(root, 'src', 'a.txt'), 'utf8'), 'hello\n');
  refused(() => ws.proposeEdit({ path: 'src/a.txt', oldText: 'nope', newText: 'x' }), 'EDIT_TEXT_NOT_FOUND');
  fs.writeFileSync(path.join(root, 'src', 'b.txt'), 'aa aa');
  refused(() => ws.proposeEdit({ path: 'src/b.txt', oldText: 'aa', newText: 'x' }), 'EDIT_TEXT_NOT_UNIQUE');
  refused(() => ws.proposeEdit({ path: '.env', oldText: 'K', newText: 'x' }), 'PATH_NOT_ALLOWED');
});

test('review fixes: whole-file hash at an offset, no automatic reads of secrets or outside paths, no symlink bypass', async t => {
  const { ws, root } = build(t); ws.setAccess('act');
  const whole = ws.read({ path: 'src/a.txt' }).sha256;
  assert.equal(ws.read({ path: 'src/a.txt', offset: 2 }).sha256, whole, 'the hash always covers the whole file');
  for (const bad of [['git', 'diff', '--no-index', '/dev/null', '.env'], ['ls', '/etc'], ['ls', '..'], ['git', 'show', 'HEAD:.env'], ['ls', 'C:/Windows']]) assert.equal(isReadOnlyCommand(bad), false, bad.join(' '));
  assert.equal(isReadOnlyCommand(['ls', 'src']), true);
  try { fs.symlinkSync(path.join(root, '.env'), path.join(root, 'alias.txt')); } catch { return; }
  refused(() => ws.read({ path: 'alias.txt' }), 'PATH_NOT_ALLOWED');
  refused(() => ws.proposeWrite({ path: 'alias.txt', content: 'x' }), 'PATH_NOT_ALLOWED');
});
