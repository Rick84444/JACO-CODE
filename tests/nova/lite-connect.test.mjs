import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { clientConfig, installClient, detectClients, runConnectCli } from '../../runtime/src/server/connected/clientConnect.mjs';

const sandbox = fn => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-lite-connect-'));
  const entry = path.join(home, 'dist', 'jaco-editor.mjs');
  fs.mkdirSync(path.dirname(entry), { recursive: true }); fs.writeFileSync(entry, '// stub');
  const lines = { out: [], err: [] };
  const io = { out: l => lines.out.push(l), err: l => lines.err.push(l) };
  try { return fn({ home, entry, lines, io, noClaude: () => ({ status: 1 }) }); } finally { fs.rmSync(home, { recursive: true, force: true }); }
};

test('user-level client files are in the places the clients read', () => {
  const o = { project: '/p', home: '/h', entry: '/e.mjs', runtimeUrl: 'u', workplaceUrl: 'w' };
  assert.equal(clientConfig('gemini', o).file, path.join('/h', '.gemini', 'settings.json'));
  assert.equal(clientConfig('claude-desktop', { ...o, platform: 'darwin' }).file, path.join('/h', 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'));
  assert.equal(clientConfig('claude-desktop', { ...o, platform: 'linux' }).file, path.join('/h', '.config', 'Claude', 'claude_desktop_config.json'));
  assert.equal(clientConfig('claude-desktop', { ...o, platform: 'win32', env: { APPDATA: 'C:\\A' } }).file, path.join('C:\\A', 'Claude', 'claude_desktop_config.json'));
});

test('connect writes Claude Desktop and Gemini, keeps other servers, backs up, and is safe to repeat', () => sandbox(({ home, entry, lines, io, noClaude }) => {
  const gem = path.join(home, '.gemini', 'settings.json');
  fs.mkdirSync(path.dirname(gem), { recursive: true });
  const before = JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } });
  fs.writeFileSync(gem, before);
  const options = { entry, home, platform: 'linux', env: {}, run: noClaude, ...io };
  const desktop = clientConfig('claude-desktop', { project: home, home, platform: 'linux', env: {} }).file;
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  assert.equal(runConnectCli([], options), 0);
  const doc = JSON.parse(fs.readFileSync(gem, 'utf8'));
  assert.equal(doc.theme, 'dark'); assert.equal(doc.mcpServers.other.command, 'x');
  assert.deepEqual(doc.mcpServers['jaco-editor'].args, [entry]);
  assert.ok(fs.readdirSync(path.dirname(gem)).some(f => f.startsWith('settings.json.jaco-backup-')));
  assert.ok(JSON.parse(fs.readFileSync(desktop, 'utf8')).mcpServers['jaco-editor']);
  const once = fs.readFileSync(gem, 'utf8');
  lines.out.length = 0;
  assert.equal(runConnectCli([], options), 0);
  assert.equal(fs.readFileSync(gem, 'utf8'), once);
  assert.ok(lines.out.some(l => /already connected/.test(l)));
}));

test('dry run changes nothing and a broken config is refused without touching it', () => sandbox(({ home, entry, lines, io, noClaude }) => {
  const gem = path.join(home, '.gemini', 'settings.json');
  fs.mkdirSync(path.dirname(gem), { recursive: true }); fs.writeFileSync(gem, '{ not json');
  const options = { entry, home, platform: 'linux', env: {}, run: noClaude, ...io };
  assert.equal(runConnectCli(['gemini', '--dry-run'], options), 0);
  assert.equal(fs.readFileSync(gem, 'utf8'), '{ not json');
  assert.equal(runConnectCli(['gemini'], options), 1);
  assert.equal(fs.readFileSync(gem, 'utf8'), '{ not json');
  assert.ok(lines.err.some(l => /not plain JSON/.test(l)));
  assert.equal(fs.readdirSync(path.dirname(gem)).length, 1);
}));

test('Claude Code goes through its own command, and an unknown client or missing tools are refused', () => sandbox(({ home, entry, lines, io }) => {
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, ...args]); return { status: args[1] === 'get' ? 1 : 0 }; };
  assert.equal(runConnectCli(['claude-code'], { entry, home, run, ...io }), 0);
  const add = calls.find(c => c[2] === 'add');
  assert.deepEqual(add.slice(0, 5), ['claude', 'mcp', 'add', '--scope', 'user']);
  assert.ok(add.includes('jaco-editor') && add.includes(entry));
  const projectOnly = (cmd, args) => ({ status: 0, stdout: 'jaco-editor:\n  Scope: Project config (shared via .mcp.json)' });
  calls.length = 0;
  runConnectCli(['claude-code'], { entry, home, run: (c, a) => { calls.push([c, ...a]); return a[1] === 'get' ? projectOnly() : { status: 0 }; }, ...io });
  assert.ok(calls.some(c => c[2] === 'add'), 'a project-level entry must not count as connected');
  const userLevel = () => ({ status: 0, stdout: 'jaco-editor:\n  Scope: User config (available in all your projects)' });
  calls.length = 0;
  runConnectCli(['claude-code'], { entry, home, run: (c, a) => { calls.push([c, ...a]); return userLevel(); }, ...io });
  assert.ok(!calls.some(c => c[2] === 'add'));
  assert.equal(runConnectCli(['chatgpt'], { entry, home, run, ...io }), 2);
  assert.equal(runConnectCli(['gemini'], { entry: path.join(home, 'missing.mjs'), home, run, ...io }), 3);
  assert.equal(detectClients({ home, platform: 'linux', run: () => ({ status: 1 }) }).length, 0);
}));
