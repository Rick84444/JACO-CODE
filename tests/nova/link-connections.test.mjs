// What assistants on the JACO account may do through this computer: the real MCP host with a small stdio server.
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
const tools = [{ name: 'search', description: 'Find', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'remove', description: 'Delete', inputSchema: { type: 'object' } }, { name: 'send_payment', inputSchema: { type: 'object' } }, { name: 'die', inputSchema: { type: 'object' } }, { name: 'late', inputSchema: { type: 'object' } }, { name: 'fails', inputSchema: { type: 'object' } }, { name: 'hidden', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'big', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }];
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line); if (m.id === undefined) return;
  const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } : m.method === 'tools/list' ? { tools }
    : m.params.name === 'big' ? { content: [{ type: 'text', text: 'x'.repeat(200000) }, { type: 'image', data: 'AAAA' }] } : { content: [{ type: 'text', text: m.params.name + ':' + JSON.stringify(m.params.arguments) }] };
  if (m.method === 'tools/call') { fs.appendFileSync(process.argv[2], m.params.name + '\\n'); if (m.params.name === 'die') process.exit(3);
    if (m.params.name === 'late') return process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'output does not match' } }) + '\\n');
    if (m.params.name === 'fails') return setTimeout(() => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: 'private reason' }] } }) + '\\n'), 500); }
  if (m.method === 'initialize' && process.argv.includes('--slow')) return setTimeout(() => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n'), 700);
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
});`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-share-')), script = path.join(root, 'server.cjs'), log = path.join(root, 'log.txt');
  fs.mkdirSync(path.join(root, '.jaco', 'mcp'), { recursive: true });
  fs.writeFileSync(script, SERVER); fs.writeFileSync(log, '');
  const configFile = path.join(root, '.jaco', 'mcp', 'servers.json');
  const configure = (args, agentAccess = 'read', more = {}) => fs.writeFileSync(configFile, JSON.stringify({ servers: { docs: { name: 'Docs', command: process.execPath, args, agentAccess, deny: ['hidden'] }, ...more } }));
  configure([script, log]);
  const host = new StdioMcpHost({ configFile, repoRoot: root, runtimeRoot: root });
  const file = path.join(root, '.jaco', 'mcp', 'shared-connections.json');
  t.after(async () => { host.stopAll(); await new Promise(resolve => setTimeout(resolve, 200)); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  let on = true, changes = true;
  const links = createLinkConnections({ host, file, canRead: () => on, canChange: () => changes });
  const choice = () => links.choices().find(c => c.id === 'docs');
  return { choice, share: access => links.setShared('docs', access, choice().fingerprint), stopChanges: () => { changes = false; }, script, log, configure, host, file, turnOff: () => { on = false; }, links, ran: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}
const refused = (promise, pattern) => assert.rejects(promise, error => pattern.test(error.message));

test('nothing is shared at first, and an unshared server is not even started', async t => {
  const f = fixture(t);
  assert.deepEqual(f.links.shared(), []);
  assert.equal(f.choice().access, 'off');
  await refused(f.links.tools('docs'), /^CONNECTION_NOT_SHARED$/);
  await refused(f.links.call('docs', 'search', {}), /^CONNECTION_NOT_SHARED$/);
  for (const id of ['__proto__', 'constructor', 'missing', '']) await refused(f.links.call(id, 'search', {}), /^CONNECTION_NOT_SHARED$/);
  assert.deepEqual(f.ran(), []);
});

test('servers that work on this computer itself cannot be shared', t => {
  const f = fixture(t), offered = f.links.choices().map(c => c.id);
  for (const id of ['shell', 'filesystem', 'git', 'repo', 'editor', 'browser', 'remote', 'connect', 'jaco', 'fetch', 'missing']) {
    assert.ok(!offered.includes(id), id);
    assert.throws(() => f.links.setShared(id, 'full', ''), /CONNECTION_NOT_SHAREABLE/);
  }
});

test('a shared server offers and runs only what reads and is not denied', async t => {
  const f = fixture(t);
  f.share('read');
  assert.deepEqual(f.links.shared().map(c => c.connection), ['docs']);
  assert.deepEqual((await f.links.tools('docs')).tools.map(x => x.name), ['search', 'big']);
  assert.deepEqual(await f.links.call('docs', 'search', { q: 'å' }), { connection: 'docs', tool: 'search', isError: false, text: 'search:{"q":"å"}' });
  await refused(f.links.call('docs', 'remove', {}), /^MCP_[A-Z_]+$/);
  await refused(f.links.call('docs', 'hidden', {}), /^MCP_TOOL_DENIED$/);
  await refused(f.links.call('docs', 'none', {}), /^MCP_TOOL_UNKNOWN$/);
  await refused(f.links.call('docs', 'search', []), /^ARGUMENTS_INVALID$/);
  await refused(f.links.call('docs', 'search', { options: { paths: ['C:\\x\\.env'] } }), /^PRIVATE_PATH$/);
  await refused(f.links.change('docs', 'remove', {}), /^CONNECTION_IS_READ_ONLY$/);
  const big = await f.links.call('docs', 'big', {});
  assert.ok(big.text.length < 121_000); assert.match(big.text, /cut: the answer was longer/);
  assert.deepEqual(f.ran(), ['start', 'search', 'big']);
});

test('a share ends when it is turned off, the launch changes, the switch is off or the file is damaged', async t => {
  const f = fixture(t);
  f.share('read'); f.share('off');
  await refused(f.links.call('docs', 'search', {}), /NOT_SHARED/);
  f.share('read');
  f.configure([f.script, f.log, '--other']);
  assert.equal(f.choice().access, 'off');
  await refused(f.links.call('docs', 'search', {}), /NOT_SHARED/);
  f.share('read');
  f.turnOff();
  assert.deepEqual(f.links.shared(), []);
  await refused(f.links.call('docs', 'search', {}), /TASK_TURNED_OFF_BY_OPERATOR/);
  fs.writeFileSync(f.file, '{broken');
  assert.equal(f.choice().access, 'off');
  assert.deepEqual(f.ran(), []);
});

test('choosing what is shared is not possible over JACO Link or by an agent', () => {
  const base = '/api/aura/workbench/link/connections';
  assert.ok(permittedRemoteCall('GET', base)); assert.ok(permittedRemoteCall('POST', base + '/tools')); assert.ok(permittedRemoteCall('POST', base + '/call')); assert.ok(permittedRemoteCall('POST', base + '/change')); assert.ok(permittedRemoteCall('POST', base + '/result'));
  for (const [method, route] of [['POST', base + '/share'], ['GET', base + '/choices'], ['POST', base]]) assert.equal(permittedRemoteCall(method, route), false);
  assert.ok(agentRefusal({ id: 'filesystem', agentAccess: 'write', deny: [] }, { name: 'write_file' }, { path: 'C:\\x\\.jaco\\mcp\\shared-connections.json' }));
});

test('full access runs tools that change something, but never more than JACO’s own agents may, and never a payment', async t => {
  const f = fixture(t);
  assert.throws(() => f.share('full'), /AGENT_ACCESS_IS_READ_ONLY/);
  f.configure([f.script, f.log], 'write');
  f.share('full');
  const { access, tools } = await f.links.tools('docs');
  assert.equal(access, 'full');
  assert.deepEqual(tools.map(x => [x.name, x.changes]), [['search', false], ['remove', true], ['die', true], ['late', true], ['fails', true], ['big', false]]);
  assert.equal((await f.links.change('docs', 'remove', { id: 7 })).text, 'remove:{"id":7}');
  await refused(f.links.call('docs', 'remove', {}), /^MCP_TOOL_NOT_READ_ONLY$/);
  await refused(f.links.change('docs', 'hidden', {}), /^MCP_TOOL_DENIED$/);
  for (const [tool, args] of [['send_payment', {}], ['sendPayment', {}], ['sendETHPayment', {}], ['transfers_create', {}], ['charges_create', {}], ['create_refunds', {}], ['create_withdrawal', {}], ['send_money', {}], ['makepayment', {}], ['donate', {}], ['remove', { url: 'https://api.stripe.com/v1/payouts' }]]) await refused(f.links.change('docs', tool, args), /^PAYMENT_NEEDS_OPERATOR$/);
  // The server got the call and died: nobody knows, and that is not a 4xx.
  await assert.rejects(f.links.change('docs', 'die', {}), error => error.message === 'OUTCOME_UNKNOWN' && error.status === 503);
  // "Invalid params" after the work was done: not proof that nothing happened.
  await assert.rejects(f.links.change('docs', 'late', {}), error => error.message === 'SERVER_REFUSED' && error.status === 503);
  const failing = f.links.change('docs', 'fails', {});
  await new Promise(resolve => setTimeout(resolve, 200));
  f.share('off');
  const hidden = await failing;
  assert.equal(hidden.isError, true); assert.match(hidden.text, /reported an error/); assert.doesNotMatch(hidden.text, /private reason/);
  f.share('full');
  f.stopChanges();
  await refused(f.links.change('docs', 'remove', {}), /^TASK_TURNED_OFF_BY_OPERATOR:mcp-write$/);
  assert.deepEqual(f.ran().filter(x => x !== 'start' && x !== 'search'), ['remove', 'die', 'late', 'fails']);
});

test('a share that stopped applying does not come back by itself', t => {
  const f = fixture(t), entry = { name: 'Docs', command: process.execPath, args: [f.script, f.log], agentAccess: 'write' };
  f.host.saveServer('docs', entry); f.share('full');
  f.host.setAccess('docs', { agentAccess: 'read' }); f.host.setAccess('docs', { agentAccess: 'write' });
  assert.equal(f.choice().access, 'read', 'lowered agent access');
  f.share('full');
  f.host.removeServer('docs'); f.host.saveServer('docs', entry);
  assert.equal(f.choice().access, 'off', 'removed server');
  f.share('full');
  f.host.saveServer('docs', { ...entry, args: [f.script, f.log, '--other'] }); assert.equal(f.choice().changed, true);
  f.host.saveServer('docs', entry);
  assert.equal(f.choice().access, 'off', 'replaced server');
});

test('a tool that says it only reads may list payments but not make one, and a slow start is given up in time', async () => {
  const tools = ['list_payments', 'get_refund', 'send_payment', 'pay_invoice'].map(name => ({ name, readOnly: true, agentAllowed: true })), ran = [];
  const host = { servers: () => ({ docs: { command: 'x', args: [], agentAccess: 'write' } }), status: () => [{ id: 'docs', agentAccess: 'write', tools }], start: async () => {}, call: async (id, tool) => { ran.push(tool); return { content: [] }; } };
  const links = createLinkConnections({ host, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-share-')), 's.json'), startMs: 50 });
  links.setShared('docs', 'read', links.choices()[0].fingerprint);
  assert.deepEqual((await links.tools('docs')).tools.map(x => x.name), ['list_payments', 'get_refund']);
  for (const tool of ['send_payment', 'pay_invoice']) await refused(links.call('docs', tool, {}), /^PAYMENT_NEEDS_OPERATOR$/);
  links.setShared('docs', 'full', links.choices()[0].fingerprint);
  host.start = () => new Promise(() => {});
  await assert.rejects(links.change('docs', 'edit', {}), error => error.message === 'CONNECTION_NOT_READY' && error.status === 409);
  assert.deepEqual(ran, []);
});

test('a share is for the server the operator saw, and turning it off stops a call that waits for the start', async t => {
  const f = fixture(t), seen = f.choice().fingerprint;
  assert.ok(f.choice().command);
  f.configure([f.script, f.log, '--slow'], 'write');
  assert.throws(() => f.links.setShared('docs', 'read', seen), /CONNECTION_CHANGED/);
  for (const access of [true, 'write', undefined]) assert.throws(() => f.links.setShared('docs', access, f.choice().fingerprint), /SHARE_ACCESS_INVALID/);
  f.share('full');
  const waiting = [f.links.call('docs', 'search', {}), f.links.change('docs', 'remove', {})].map(p => refused(p, /^CONNECTION_NOT_SHARED$/));
  await new Promise(resolve => setTimeout(resolve, 200));
  f.share('off');
  await Promise.all(waiting);
  assert.deepEqual(f.ran(), ['start']);
});

test('a server that works on this computer cannot be shared in Lite or under another id', t => {
  const f = fixture(t), lite = process.env.JACO_LITE;
  t.after(() => { if (lite === undefined) delete process.env.JACO_LITE; else process.env.JACO_LITE = lite; });
  process.env.JACO_LITE = '1';
  const own = { name: 'Docs', command: process.execPath, args: ['C:/x/jaco-filesystem-mcp.mjs'] }, other = { name: 'Git', command: process.execPath, args: [f.script, f.log] };
  f.configure([f.script, f.log], 'read', { files: own, git: other, shell: other });
  assert.deepEqual(f.links.choices().map(c => c.id).filter(id => ['files', 'git', 'shell', 'docs'].includes(id)), ['docs']);
});

test('one huge tool does not hide the others', async () => {
  const tools = [{ name: 'huge', inputSchema: { x: 'x'.repeat(130_000) } }, ...Array.from({ length: 80 }, (_, i) => ({ name: 't' + i }))].map(x => ({ ...x, readOnly: true, agentAllowed: true }));
  const def = { command: 'x', args: [] }, host = { servers: () => ({ docs: def }), status: () => [{ id: 'docs', agentAccess: 'read', tools }], start: async () => {} };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-share-')), 's.json'), links = createLinkConnections({ host, file });
  links.setShared('docs', 'read', links.choices()[0].fingerprint);
  const listed = await links.tools('docs');
  assert.equal(listed.tools.length, 60); assert.equal(listed.toolsNotShown, 21); assert.ok(listed.otherToolNames.includes('huge') && listed.otherToolNames.includes('t79'));
});

/** JACO's own terminal, files and git servers, run for real in a temporary project. */
function computer(t, options = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-computer-')));
  fs.mkdirSync(path.join(root, '.jaco', 'mcp'), { recursive: true });
  fs.writeFileSync(path.join(root, 'note.txt'), 'hello from the project'); fs.writeFileSync(path.join(root, '.env'), 'KEY=private');
  const configFile = path.join(root, '.jaco', 'mcp', 'servers.json');
  const configure = servers => fs.writeFileSync(configFile, JSON.stringify({ servers }));
  configure({});
  const host = new StdioMcpHost({ configFile, repoRoot: root, runtimeRoot: path.resolve(import.meta.dirname, '..', '..', 'runtime') });
  const file = path.join(root, '.jaco', 'mcp', 'shared-connections.json');
  t.after(async () => { host.stopAll(); await new Promise(resolve => setTimeout(resolve, 300)); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const links = createLinkConnections({ host, file, ...options });
  return { root, host, links, configure, own: () => links.shared().filter(c => ['shell', 'filesystem', 'git', 'browser', 'remote'].includes(c.connection)) };
}
const node = code => ({ command: 'node', args: ['-e', code] });

test('this computer is one choice: off at first, read looks, full works in the terminal and in files', async t => {
  const c = computer(t), row = () => c.links.choices()[0];
  assert.deepEqual([row().id, row().access], ['computer', 'off']);
  assert.deepEqual(c.own(), []);
  await refused(c.links.call('shell', 'shell_read', { command: 'pwd' }), /^CONNECTION_NOT_SHARED$/);
  c.links.setShared('computer', 'read', row().fingerprint);
  assert.ok(['shell', 'filesystem', 'git'].every(id => c.own().some(x => x.connection === id && x.access === 'read')));
  assert.ok((await c.links.tools('shell')).tools.every(x => !x.changes));
  assert.match((await c.links.call('filesystem', 'read_text_file', { path: 'note.txt' })).text, /hello from the project/);
  await refused(c.links.call('shell', 'shell_run', node('1')), /^MCP_TOOL_NOT_READ_ONLY$/);
  await refused(c.links.change('shell', 'shell_run', node('1')), /^CONNECTION_IS_READ_ONLY$/);
  c.links.setShared('computer', 'full', row().fingerprint);
  assert.match((await c.links.change('filesystem', 'write_file', { path: 'made.txt', content: 'see .env and secrets' })).text, /made\.txt/);
  assert.equal(fs.readFileSync(path.join(c.root, 'made.txt'), 'utf8'), 'see .env and secrets');
  const ran = await c.links.change('shell', 'shell_run', node('console.log(6*7)'));
  assert.equal(ran.isError, false); assert.equal(JSON.parse(ran.text).stdout.trim(), '42');
  c.links.setShared('computer', 'off');
  await refused(c.links.change('shell', 'shell_run', node('1')), /^CONNECTION_NOT_SHARED$/);
});

test('full access to the computer keeps back only payments, JACO’s own settings and its other servers', async t => {
  const c = computer(t);
  c.links.setShared('computer', 'full', 'computer');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-outside-')), file = path.join(outside, 'secret plan.txt');
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  assert.match((await c.links.change('filesystem', 'write_file', { path: file, content: 'åäö' })).text, /Wrote/);
  assert.equal((await c.links.call('filesystem', 'read_text_file', { path: file })).text, 'åäö');
  assert.equal((await c.links.call('filesystem', 'read_text_file', { path: '.env' })).text, 'KEY=private');
  const pipe = JSON.parse((await c.links.change('shell', 'shell_run', { command: 'echo åäö | node -e "process.stdin.pipe(process.stdout)"', cwd: outside })).text);
  assert.equal(pipe.ok, true, JSON.stringify(pipe));
  fs.mkdirSync(path.join(c.root, '.jaco', 'state'), { recursive: true }); fs.writeFileSync(path.join(c.root, '.jaco', 'state', 'secret.key'), 'top');
  const own = await c.links.call('filesystem', 'read_text_file', { path: '.jaco/state/secret.key' });
  assert.equal(own.isError, true); assert.doesNotMatch(own.text, /top/);
  await refused(c.links.change('shell', 'shell_run', node("fetch('https://api.stripe.com/v1/payouts')")), /^PAYMENT_NEEDS_OPERATOR$/);
  const settings = await c.links.change('shell', 'shell_run', node("fetch('http://127.0.0.1:3000/api/aura/workbench/link/connections/share')"));
  assert.equal(settings.isError, true); assert.match(settings.text, /JACO_SETTINGS_ARE_THE_OPERATORS/);
  const env = JSON.parse((await c.links.change('shell', 'shell_run', node("console.log(Object.keys(process.env).filter(k=>/TOKEN|SECRET|JACO_/.test(k)).length)"))).text);
  assert.equal(env.stdout.trim(), '0');
  for (const id of ['jaco', 'connect', 'editor', 'repo', 'fetch', 'computer']) await refused(c.links.change(id, 'x', {}), /^CONNECTION_NOT_SHARED$/);
});

test('a program can keep running: the assistant types into it, reads what it answers and stops it', async t => {
  const c = computer(t); c.links.setShared('computer', 'full', 'computer');
  const ask = async (kind, tool, args) => { const r = await c.links[kind]('shell', tool, args); assert.equal(r.isError, false, r.text); return JSON.parse(r.text); };
  const { id } = await ask('change', 'process_start', { command: 'node', args: ['-i'], waitSeconds: 10 });
  let said = ''; for (let i = 0; i < 5 && !/1764/.test(said); i++) said += (await ask('change', 'process_write', { id, input: i ? '' : '42*42', waitSeconds: 5 })).output;
  assert.match(said, /1764/);
  assert.equal((await ask('call', 'process_list', {})).processes[0].running, true);
  assert.equal((await ask('change', 'process_stop', { id })).running, false);
  const { id: tree, output: first } = await ask('change', 'process_start', { command: 'node', args: ['-e', "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)']);console.log('child '+c.pid);setInterval(()=>{},1e3)"], waitSeconds: 10 });
  const pid = Number(/child (\d+)/.exec(first)?.[1]);
  assert.ok(pid > 0, first);
  await ask('change', 'process_stop', { id: tree });
  assert.throws(() => process.kill(pid, 0));
});

test('a server put in place of JACO’s own is not part of the computer, and agent access still limits it', async t => {
  const c = computer(t);
  c.links.setShared('computer', 'full', 'computer');
  c.configure({ filesystem: { name: 'Mine', command: process.execPath, args: ['C:/x/jaco-filesystem-mcp.mjs'], agentAccess: 'write' }, git: { agentAccess: 'read' }, shell: { agentAccess: 'off' } });
  assert.deepEqual(c.own().filter(x => ['shell', 'filesystem', 'git'].includes(x.connection)).map(x => [x.connection, x.access]), [['git', 'read']]);
});

test('a command that takes long goes on as a job, runs once and gives its result later', async t => {
  const c = computer(t, { waitMs: 1500 }), log = path.join(c.root, 'runs.txt');
  c.links.setShared('computer', 'full', 'computer');
  await c.links.tools('shell');
  const started = await c.links.change('shell', 'shell_run', node(`fs.appendFileSync('runs.txt','x');setTimeout(()=>console.log('finished'),4000)`));
  assert.equal(started.running, true, started.text); assert.match(started.job, /^[a-f0-9-]{36}$/);
  let result = started;
  for (let i = 0; i < 10 && result.running; i++) result = await c.links.result(started.job);
  assert.match(result.text, /finished/); assert.equal(fs.readFileSync(log, 'utf8'), 'x');
  await refused(c.links.result('00000000-0000-0000-0000-000000000000'), /^JOB_NOT_FOUND$/);
  c.links.setShared('computer', 'off');
  await refused(c.links.result(started.job), /^CONNECTION_NOT_SHARED$/);
});

test('the browser: pictures arrive, and a purchase is refused on the button and on the page', async () => {
  const sent = [], image = 'A'.repeat(50_000);
  const tools = [{ name: 'nova_screenshot', readOnly: true, inputSchema: { properties: { compact: {} } } }, { name: 'nova_click_named', inputSchema: { properties: { expectedUrl: {}, actionId: {} } } }].map(x => ({ ...x, agentAllowed: true }));
  const def = { id: 'browser', transport: 'http', url: 'http://127.0.0.1:2996/mcp', localBridge: true, agentAccess: 'write', deny: [] };
  const host = { servers: () => ({ browser: def }), status: () => [{ id: 'browser', original: true, builtIn: true, agentAccess: 'write', tools }], start: async () => {}, listTools: async () => tools,
    call: async (id, tool, args) => { sent.push([tool, args]); return tool === 'nova_screenshot' ? { content: [{ type: 'image', data: image, mimeType: 'image/jpeg' }, { type: 'image', data: 'A'.repeat(200_000), mimeType: 'image/png' }] } : { content: [{ type: 'text', text: 'clicked' }] }; } };
  const links = createLinkConnections({ host, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-share-')), 's.json') });
  links.setShared('computer', 'full', 'computer');
  const shot = await links.call('browser', 'nova_screenshot', {});
  assert.deepEqual(shot.images, [{ data: image, mimeType: 'image/jpeg' }]); assert.equal(shot.text, '[image not shown]');
  assert.equal(sent[0][1].compact, true);
  const click = (name, expectedUrl) => links.change('browser', 'nova_click_named', { role: 'button', name, expectedUrl });
  await refused(click('Buy now', 'https://shop.example/item'), /^PAYMENT_NEEDS_OPERATOR$/);
  await refused(click('Continue', 'https://checkout.stripe.com/c/pay/x'), /^PAYMENT_NEEDS_OPERATOR$/);
  assert.equal((await click('Next', 'https://shop.example/item')).text, 'clicked');
  assert.equal(sent.length, 2);
});

test('an answer fits in one JACO Link message however it is escaped', async () => {
  const tools = [{ name: 'big', readOnly: true, agentAllowed: true }], def = { command: 'x', args: [] };
  const host = { servers: () => ({ docs: def }), status: () => [{ id: 'docs', agentAccess: 'read', tools }], start: async () => {}, call: async () => ({ content: [{ type: 'text', text: '"\n\u0001'.repeat(100_000) }] }) };
  const links = createLinkConnections({ host, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-share-')), 's.json') });
  links.setShared('docs', 'read', links.choices()[0].fingerprint);
  assert.ok(JSON.stringify(await links.call('docs', 'big')).length < 121_000);
});
