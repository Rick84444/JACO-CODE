// The built-in filesystem tool server runs on JACO's bundled Node: offline, nothing downloaded on first use.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER = path.join(ROOT, 'runtime', 'tools', 'jaco-filesystem-mcp.mjs');
// The way tools/build-lite.mjs packages it: one file with what it imports.
const bundle = outfile => createRequire(path.join(ROOT, 'runtime', 'package.json'))('esbuild').buildSync({ entryPoints: [SERVER], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error' });
const { loadServerConfig, StdioMcpHost } = await import('../../runtime/src/server/mcp/stdioMcpHost.mjs');

// Close subprocesses before deleting their cwd on Windows. The first
// workspace cleanup drains all registered closers, including Lite hosts.
const fixtureClosers = new WeakMap();
function beforeCleanup(t, fn) {
  const list = fixtureClosers.get(t) || [];
  list.push(fn);
  fixtureClosers.set(t, list);
}
function awaitClose(proc) {
  return proc && proc.exitCode === null && proc.signalCode === null
    ? once(proc, 'close', { signal: AbortSignal.timeout(5000) }) : Promise.resolve();
}
function trackHost(t, host) {
  beforeCleanup(t, async () => {
    const closed = [...host.clients.values()].map(client => awaitClose(client.proc));
    host.stopAll();
    await Promise.all(closed);
  });
}
function server(t, root) {
  const proc = spawn(process.execPath, [SERVER, root], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  beforeCleanup(t, async () => { const closed = awaitClose(proc); proc.kill(); await closed; });
  let buf = '', id = 0;
  const waiting = new Map();
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', chunk => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) { const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(msg.id)?.(msg); }
  });
  const rpc = (method, params = {}) => new Promise(resolve => { const n = ++id; waiting.set(n, resolve); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  const callTool = async (name, args) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return { error: r.isError === true, text: r.content[0].text }; };
  return { rpc, callTool };
}
const workspace = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-fs-')); t.after(async () => { const closers=fixtureClosers.get(t)||[]; fixtureClosers.delete(t); await Promise.all(closers.map(fn=>fn())); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }); return fs.realpathSync(dir); };

test('the built-in filesystem server needs no npx, npm or network', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-fs-cfg-'));
  const s = loadServerConfig({ configFile: path.join(dir, 'none.json'), repoRoot: dir, runtimeRoot: path.join(ROOT, 'runtime') });
  assert.equal(s.filesystem.command, process.execPath);
  assert.ok(s.filesystem.args[0].endsWith(path.join('tools', 'jaco-filesystem-mcp.mjs')));
  assert.equal(s.filesystem.args.at(-1), dir);
  assert.ok(fs.existsSync(s.filesystem.args[0]));
  for (const def of Object.values(s)) assert.notEqual(def.command, 'npx', 'no built-in server downloads a package on first use');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tools keep the familiar names and declare which ones only read', async t => {
  const { rpc } = server(t, workspace(t));
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.result.serverInfo.name, 'jaco-filesystem');
  const tools = Object.fromEntries((await rpc('tools/list')).result.tools.map(x => [x.name, x.annotations.readOnlyHint]));
  for (const name of ['read_text_file', 'read_file', 'list_directory', 'directory_tree', 'search_files', 'get_file_info', 'list_allowed_directories']) assert.equal(tools[name], true, name);
  for (const name of ['write_file', 'edit_file', 'create_directory', 'move_file']) assert.equal(tools[name], false, name);
});

test('read, write, edit, list, search and move work inside the root', async t => {
  const root = workspace(t);
  const { callTool } = server(t, root);
  assert.equal((await callTool('write_file', { path: 'src/a.txt', content: 'one\ntwo\nthree' })).error, false);
  assert.equal((await callTool('read_text_file', { path: 'src/a.txt', head: 2 })).text, 'one\ntwo');
  assert.match((await callTool('edit_file', { path: 'src/a.txt', edits: [{ oldText: 'two', newText: 'TWO' }] })).text, /Edited src\/a\.txt/);
  assert.equal(fs.readFileSync(path.join(root, 'src/a.txt'), 'utf8'), 'one\nTWO\nthree');
  assert.match((await callTool('list_directory', { path: 'src' })).text, /\[FILE\] a\.txt/);
  assert.match((await callTool('search_files', { path: '.', pattern: 'a.t' })).text, /src\/a\.txt/);
  assert.match((await callTool('move_file', { source: 'src/a.txt', destination: 'b/a.txt' })).text, /Moved/);
  assert.ok(fs.existsSync(path.join(root, 'b/a.txt')));
});

test('an ambiguous or missing edit changes nothing', async t => {
  const root = workspace(t);
  fs.writeFileSync(path.join(root, 'x.txt'), 'same same');
  const { callTool } = server(t, root);
  assert.match((await callTool('edit_file', { path: 'x.txt', edits: [{ oldText: 'same', newText: 'y' }] })).text, /more than once/);
  assert.match((await callTool('edit_file', { path: 'x.txt', edits: [{ oldText: 'nope', newText: 'y' }] })).text, /not found/);
  assert.equal(fs.readFileSync(path.join(root, 'x.txt'), 'utf8'), 'same same');
});

test('paths outside the root, through links, and protected files are refused', async t => {
  const root = workspace(t);
  const outside = workspace(t);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  const { callTool } = server(t, root);
  for (const p of ['../x.txt', path.join(outside, 'secret.txt')]) {
    const r = await callTool('read_text_file', { path: p });
    assert.equal(r.error, true); assert.match(r.text, /outside/);
  }
  let linked = false;
  try { fs.symlinkSync(outside, path.join(root, 'link'), 'junction'); linked = true; } catch {}
  if (linked) {
    const r = await callTool('write_file', { path: 'link/new.txt', content: 'x' });
    assert.equal(r.error, true); assert.match(r.text, /outside/);
    assert.equal(fs.existsSync(path.join(outside, 'new.txt')), false);
  }
  for (const p of ['.env', '.git/config', 'node_modules/a.js']) {
    const r = await callTool('write_file', { path: p, content: 'x' });
    assert.equal(r.error, true, p); assert.match(r.text, /protected/);
  }
});

test('the MCP host starts it as a real server with tools', async t => {
  const root = workspace(t);
  const host = new StdioMcpHost({ configFile: path.join(root, 'none.json'), repoRoot: root, runtimeRoot: path.join(ROOT, 'runtime') });
  trackHost(t, host);
  const tools = await host.start('filesystem');
  assert.ok(tools.some(x => x.name === 'write_file'));
});

// Verify the installed layout, not merely the development checkout.
test('Lite advertises and starts its bundled native filesystem tool', async t => {
  const root = workspace(t);
  const runtimeRoot = workspace(t);
  const dist = path.join(runtimeRoot, 'dist');
  fs.mkdirSync(dist);
  bundle(path.join(dist, 'jaco-filesystem.mjs'));
  const old = process.env.JACO_LITE;
  process.env.JACO_LITE = '1';
  t.after(() => { if (old === undefined) delete process.env.JACO_LITE; else process.env.JACO_LITE = old; });
  const configFile = path.join(root, 'none.json');
  const config = loadServerConfig({ configFile, repoRoot: root, runtimeRoot });
  assert.equal(config.filesystem.agentAccess, 'write');
  assert.equal(config.filesystem.args[0], path.join(dist, 'jaco-filesystem.mjs'));
  assert.equal(config.filesystem.args[1], root);
  const host = new StdioMcpHost({ configFile, repoRoot: root, runtimeRoot });
  trackHost(t, host);
  const tools = await host.start('filesystem');
  assert.ok(tools.some(x => x.name === 'write_file'));
  assert.ok(tools.some(x => x.name === 'read_text_file'));
});

test('Aura chat dispatch writes and verifies a real Lite file; live revocation prevents another write', async t => {
  const { callAuraMcpTool, discoverAuraMcpTools } = await import('../../runtime/src/server/mcp/auraAgentMcpCall.mjs');
  const root = workspace(t);
  const runtimeRoot = workspace(t);
  const dist = path.join(runtimeRoot, 'dist');
  fs.mkdirSync(dist);
  bundle(path.join(dist, 'jaco-filesystem.mjs'));
  const old = process.env.JACO_LITE;
  process.env.JACO_LITE = '1';
  t.after(() => { if (old === undefined) delete process.env.JACO_LITE; else process.env.JACO_LITE = old; });
  const mandate = path.join(root, '.jaco', 'state', 'autonomy', 'mandates.json');
  fs.mkdirSync(path.dirname(mandate), { recursive: true });
  const save = decision => fs.writeFileSync(mandate, JSON.stringify([{
    id:'operator-level5-default', enabled:true, signedByOperator:true, validity:'STANDING', expiresAt:null,
    decisions:{READ:'ALLOW', LOCAL_MUTATION:decision, EXTERNAL_MUTATION:'DENY', PUBLISH:'DENY', FINANCIAL:'REVIEW'}
  }]));
  save('ALLOW');
  const host = new StdioMcpHost({ configFile:path.join(root,'.jaco','mcp','servers.json'), repoRoot:root, runtimeRoot });
  trackHost(t, host);
  const discovered = await discoverAuraMcpTools(host,'filesystem');
  assert.ok(discovered.tools.some(x => x.name === 'write_file' && !x.readOnly));
  const call = (tool,args,mode='write') => callAuraMcpTool(host,{server:'filesystem',tool,args,mode});
  const result = await call('filesystem.write_file',{path:'probe.txt',content:'verified'});
  assert.notEqual(result.isError,true);
  assert.equal(fs.readFileSync(path.join(root,'probe.txt'),'utf8'),'verified');
  const read = await call('read_text_file',{path:'probe.txt'},'read');
  assert.equal(read.content[0].text,'verified');
  const escaped = await call('write_file',{path:'../outside.txt',content:'refused'});
  assert.equal(escaped.isError,true);
  save('DENY');
  await assert.rejects(call('write_file',{path:'second.txt',content:'refused'}),/MCP_STANDING_MANDATE_DENY/);
  assert.equal(fs.existsSync(path.join(root,'second.txt')),false);
});

test('Aura dispatcher executes real Node version through native shell and records terminal output', async t => {
  const { callAuraMcpTool } = await import('../../runtime/src/server/mcp/auraAgentMcpCall.mjs');
  const { auraTerminals } = await import('../../runtime/src/server/mcp/auraTerminals.mjs');
  const root = workspace(t);
  const old = process.env.JACO_LITE;
  delete process.env.JACO_LITE;
  t.after(() => { if (old !== undefined) process.env.JACO_LITE = old; });
  const mandate = path.join(root,'.jaco','state','autonomy','mandates.json');
  fs.mkdirSync(path.dirname(mandate),{recursive:true});
  fs.writeFileSync(mandate,JSON.stringify([{id:'operator-level5-default',enabled:true,signedByOperator:true,validity:'STANDING',expiresAt:null,decisions:{READ:'ALLOW',LOCAL_MUTATION:'ALLOW',EXTERNAL_MUTATION:'DENY'}}]));
  const host = new StdioMcpHost({configFile:path.join(root,'.jaco','mcp','servers.json'),repoRoot:root,runtimeRoot:path.join(ROOT,'runtime')});
  trackHost(t, host);
  const result = await callAuraMcpTool(host,{server:'shell',tool:'shell_read',mode:'read',args:{command:'node',args:['--version'],terminal:'native-probe'}});
  assert.notEqual(result.isError,true);
  const observed = JSON.parse(result.content[0].text);
  assert.match(observed.stdout,/v\d+\.\d+\.\d+/);
  const terminal = auraTerminals.list().find(x=>x.name==='native-probe');
  assert.equal(terminal.entries.at(-1).ok,true);
  assert.match(terminal.entries.at(-1).output,/v\d+\.\d+\.\d+/);
});


test('verified text writes expose content hashes and reject stale edits', async t => {
  const root = workspace(t);
  const { callTool } = server(t, root);
  const target = 'probe.txt';
  const first = await callTool('write_file', { path: target, content: 'initial\n', createOnly: true });
  assert.equal(first.error, false);
  assert.match(first.text, /sha256_before: absent/);
  const info = await callTool('get_file_info', { path: target, includeHash: true });
  const sha = info.text.match(/sha256: ([a-f0-9]{64})/)[1];
  assert.ok(first.text.includes('sha256_after: ' + sha));
  const duplicate = await callTool('write_file', { path: target, content: 'overwritten', createOnly: true });
  assert.match(duplicate.text, /FILE_ALREADY_EXISTS/);
  assert.equal(duplicate.error, true);
  fs.writeFileSync(path.join(root,target), 'operator change\n');
  const stale = await callTool('edit_file', { path: target, expectedSha256: sha, edits: [{oldText:'operator change',newText:'bad'}] });
  assert.equal(stale.error,true);
  assert.match(stale.text,/FILE_CHANGED_SINCE_READ/);
  assert.equal(fs.readFileSync(path.join(root,target),'utf8'),'operator change\n');
  const current = (await callTool('get_file_info',{path:target,includeHash:true})).text.match(/sha256: ([a-f0-9]{64})/)[1];
  const edited = await callTool('edit_file',{path:target,expectedSha256:current,edits:[{oldText:'operator change',newText:'verified'}]});
  assert.equal(edited.error,false);
  assert.ok(edited.text.includes('sha256_before: '+current));
  assert.match(edited.text,/changed: true/);
  const after = (await callTool('get_file_info',{path:target,includeHash:true})).text.match(/sha256: ([a-f0-9]{64})/)[1];
  assert.ok(edited.text.includes('sha256_after: '+after));
  assert.notEqual(current,after);
  const noOp = await callTool('write_file',{path:target,content:'verified\n',expectedSha256:after});
  assert.match(noOp.text,/changed: false/);
  assert.equal(fs.readFileSync(path.join(root,target),'utf8'),'verified\n');
  assert.ok(!fs.readdirSync(root).some(x=>x.startsWith('.jaco-edit-')));
});

test('text tools refuse to corrupt binary project artifacts',async t=>{
  const root=workspace(t);
  const {callTool}=server(t,root);
  const original=Buffer.from([0,255,1,2]);
  const file=path.join(root,'model.blend');
  fs.writeFileSync(file,original);
  const result=await callTool('write_file',{path:'model.blend',content:'text'});
  assert.equal(result.error,true);
  assert.match(result.text,/FILE_NOT_UTF8_TEXT/);
  assert.deepEqual(fs.readFileSync(file),original);
});
