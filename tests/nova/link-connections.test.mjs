// What assistants on the JACO account may read through this computer: the real MCP host with a small stdio server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLinkConnections } from '../../runtime/src/server/connected/linkConnections.mjs';
import { StdioMcpHost, agentRefusal } from '../../runtime/src/server/mcp/stdioMcpHost.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

const SERVER = `
const readline = require('node:readline'), fs = require('node:fs');
fs.appendFileSync(process.argv[2], 'start\\n');
const tools = [{ name: 'search', description: 'Find', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'remove', description: 'Delete', inputSchema: { type: 'object' } }, { name: 'hidden', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'big', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }];
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line); if (m.id === undefined) return;
  const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } : m.method === 'tools/list' ? { tools }
    : m.params.name === 'big' ? { content: [{ type: 'text', text: 'x'.repeat(200000) }, { type: 'image', data: 'AAAA' }] } : { content: [{ type: 'text', text: m.params.name + ':' + JSON.stringify(m.params.arguments) }] };
  if (m.method === 'tools/call') fs.appendFileSync(process.argv[2], m.params.name + '\\n');
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
});`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-share-')), script = path.join(root, 'server.cjs'), log = path.join(root, 'log.txt');
  fs.mkdirSync(path.join(root, '.jaco', 'mcp'), { recursive: true });
  fs.writeFileSync(script, SERVER); fs.writeFileSync(log, '');
  const configFile = path.join(root, '.jaco', 'mcp', 'servers.json');
  const configure = args => fs.writeFileSync(configFile, JSON.stringify({ servers: { docs: { name: 'Docs', command: process.execPath, args, agentAccess: 'read', deny: ['hidden'] } } }));
  configure([script, log]);
  const host = new StdioMcpHost({ configFile, repoRoot: root, runtimeRoot: root });
  const file = path.join(root, '.jaco', 'mcp', 'shared-connections.json');
  t.after(async () => { host.stopAll(); await new Promise(resolve => setTimeout(resolve, 200)); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  let on = true;
  return { script, log, configure, host, file, turnOff: () => { on = false; }, links: createLinkConnections({ host, file, canRead: () => on }), ran: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}
const refused = (promise, pattern) => assert.rejects(promise, error => pattern.test(error.message));

test('nothing is shared at first, and an unshared server is not even started', async t => {
  const f = fixture(t);
  assert.deepEqual(f.links.shared(), []);
  assert.equal(f.links.choices().find(c => c.id === 'docs').shared, false);
  await refused(f.links.tools('docs'), /^CONNECTION_NOT_SHARED$/);
  await refused(f.links.call('docs', 'search', {}), /^CONNECTION_NOT_SHARED$/);
  for (const id of ['__proto__', 'constructor', 'missing', '']) await refused(f.links.call(id, 'search', {}), /^CONNECTION_NOT_SHARED$/);
  assert.deepEqual(f.ran(), []);
});

test('servers that work on this computer itself cannot be shared', t => {
  const f = fixture(t), offered = f.links.choices().map(c => c.id);
  for (const id of ['shell', 'filesystem', 'git', 'repo', 'editor', 'browser', 'remote', 'connect', 'jaco', 'fetch', 'missing']) {
    assert.ok(!offered.includes(id), id);
    assert.throws(() => f.links.setShared(id, true), /CONNECTION_NOT_SHAREABLE/);
  }
});

test('a shared server offers and runs only what reads and is not denied', async t => {
  const f = fixture(t);
  f.links.setShared('docs', true);
  assert.deepEqual(f.links.shared().map(c => c.connection), ['docs']);
  assert.deepEqual((await f.links.tools('docs')).tools.map(x => x.name), ['search', 'big']);
  assert.deepEqual(await f.links.call('docs', 'search', { q: 'å' }), { connection: 'docs', tool: 'search', isError: false, text: 'search:{"q":"å"}' });
  await refused(f.links.call('docs', 'remove', {}), /^MCP_[A-Z_]+$/);
  await refused(f.links.call('docs', 'hidden', {}), /^MCP_TOOL_DENIED$/);
  await refused(f.links.call('docs', 'none', {}), /^MCP_TOOL_UNKNOWN$/);
  await refused(f.links.call('docs', 'search', []), /^ARGUMENTS_INVALID$/);
  const big = await f.links.call('docs', 'big', {});
  assert.ok(big.text.length < 121_000); assert.match(big.text, /cut: the answer was longer/);
  assert.deepEqual(f.ran(), ['start', 'search', 'big']);
});

test('a share ends when it is turned off, the launch changes, the switch is off or the file is damaged', async t => {
  const f = fixture(t);
  f.links.setShared('docs', true); f.links.setShared('docs', false);
  await refused(f.links.call('docs', 'search', {}), /NOT_SHARED/);
  f.links.setShared('docs', true);
  f.configure([f.script, f.log, '--other']);
  assert.equal(f.links.choices().find(c => c.id === 'docs').shared, false);
  await refused(f.links.call('docs', 'search', {}), /NOT_SHARED/);
  f.links.setShared('docs', true);
  f.turnOff();
  assert.deepEqual(f.links.shared(), []);
  await refused(f.links.call('docs', 'search', {}), /TASK_TURNED_OFF_BY_OPERATOR/);
  fs.writeFileSync(f.file, '{broken');
  assert.equal(f.links.choices().find(c => c.id === 'docs').shared, false);
  assert.deepEqual(f.ran(), []);
});

test('choosing what is shared is not possible over JACO Link or by an agent', () => {
  const base = '/api/aura/workbench/link/connections';
  assert.ok(permittedRemoteCall('GET', base)); assert.ok(permittedRemoteCall('POST', base + '/tools')); assert.ok(permittedRemoteCall('POST', base + '/call'));
  for (const [method, route] of [['POST', base + '/share'], ['GET', base + '/choices'], ['POST', base]]) assert.equal(permittedRemoteCall(method, route), false);
  assert.ok(agentRefusal({ id: 'filesystem', agentAccess: 'write', deny: [] }, { name: 'write_file' }, { path: 'C:\\x\\.jaco\\mcp\\shared-connections.json' }));
});
