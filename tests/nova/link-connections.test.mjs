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
    if (m.params.name === 'fails') {
      const respond=()=>process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: 'private reason' }] } }) + '\\n');
      if(process.argv.includes('--response-fence')){const timer=setInterval(()=>{if(fs.existsSync(process.argv[2]+'.release')){clearInterval(timer);respond();}},10);return;}
      return setTimeout(respond,500);
    } }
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
  assert.ok(permittedRemoteCall('GET', base)); assert.ok(permittedRemoteCall('POST', base + '/tools')); assert.ok(permittedRemoteCall('POST', base + '/call')); assert.ok(permittedRemoteCall('POST', base + '/change'));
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
  const def = { command: 'x', args: [], agentAccess: 'read' }, host = { servers: () => ({ docs: def }), status: () => [{ id: 'docs', agentAccess: 'read', tools }], start: async () => {} };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-share-')), 's.json'), links = createLinkConnections({ host, file });
  links.setShared('docs', 'read', links.choices()[0].fingerprint);
  const listed = await links.tools('docs');
  assert.equal(listed.tools.length, 60); assert.equal(listed.toolsNotShown, 21); assert.ok(listed.otherToolNames.includes('huge') && listed.otherToolNames.includes('t79'));
});

test('malformed persisted access does not silently become read permission', async t => {
  const f = fixture(t);
  for (const access of [null, true, 'unknown', '', 'write', undefined]) {
    fs.writeFileSync(f.file, JSON.stringify({shared:{docs:{access,fingerprint:f.choice().fingerprint}}}));
    assert.equal(f.choice().access,'off');
    await refused(f.links.call('docs','search',{}), /^CONNECTION_NOT_SHARED$/);
  }
  assert.deepEqual(f.ran(),[]);
});

test('revocation after discovery but before real host dispatch blocks both reads and changes', async t => {
  const f=fixture(t);
  f.configure([f.script,f.log],'write');
  f.share('full');
  const original=f.host.call.bind(f.host);
  f.host.call=async (...args)=>{f.share('off');return original(...args);};
  await refused(f.links.call('docs','search',{}), /^CONNECTION_NOT_SHARED$/);
  f.share('full');
  await refused(f.links.change('docs','remove',{}), /^CONNECTION_NOT_SHARED$/);
  assert.deepEqual(f.ran(),['start']);
});

test('revoking and re-sharing the same target does not revive an already waiting call', async t => {
  const f=fixture(t);
  f.configure([f.script,f.log,'--slow'],'write');
  f.share('full');
  const pending=f.links.change('docs','remove',{id:8});
  const rejection=refused(pending,/^CONNECTION_SHARE_CHANGED$/);
  await new Promise(resolve=>setTimeout(resolve,200));
  f.share('off');f.share('full');
  await rejection;
  assert.deepEqual(f.ran(),['start']);
});

test('response from old share is not returned after a fresh same-target grant', async t => {
  const f=fixture(t);
  f.configure([f.script,f.log,'--response-fence'],'write');
  f.share('full');
  await f.links.tools('docs');
  const pending=f.links.change('docs','fails',{});
  // Wait for actual dispatch, not a guessed startup duration. The fixture
  // withholds its response until the same-target share has been replaced.
  const limit=Date.now()+10000;
  while(!f.ran().includes('fails')&&Date.now()<limit)await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(f.ran().includes('fails'),'fixture was actually dispatched');
  f.share('off');f.share('full');
  fs.writeFileSync(f.log+'.release','release');
  const result=await pending;
  assert.equal(result.isError,true);
  assert.doesNotMatch(result.text,/private reason/);
  assert.match(result.text,/Sharing/);
});

test('legacy valid share migrates once, then exact names and read/write enforcement remain', async t => {
  const f=fixture(t);
  f.configure([f.script,f.log],'write');
  fs.writeFileSync(f.file,JSON.stringify({shared:{docs:{access:'full',fingerprint:f.choice().fingerprint}}}));
  const listed=await f.links.tools('docs');
  assert.equal(listed.access,'full');
  const first=JSON.parse(fs.readFileSync(f.file)).shared.docs.revision;
  assert.match(first,/^[a-f0-9-]{36}$/);
  assert.equal((await f.links.call('docs','search',{q:'fixture'})).text,'search:{"q":"fixture"}');
  await refused(f.links.change('docs','docs.remove',{}),/^MCP_TOOL_UNKNOWN$/);
  await refused(f.links.call('docs','docs.search',{}),/^MCP_TOOL_UNKNOWN$/);
  assert.equal(JSON.parse(fs.readFileSync(f.file)).shared.docs.revision,first);
  assert.equal((await f.links.change('docs','remove',{id:3})).text,'remove:{"id":3}');
  assert.deepEqual(f.ran(),['start','search','remove']);
});

test('HTTP tool transport rechecks the grant after an asynchronous OAuth refresh, before fetch', async () => {
  const {HttpMcpClient}=await import('../../runtime/src/server/mcp/httpMcpClient.mjs');
  const {LINEAR_OAUTH}=await import('../../runtime/src/server/mcp/oauthReadonly.mjs');
  const {LINEAR_OAUTH_REF}=await import('../../runtime/src/server/mcp/oauthReadonlyCredentials.mjs');
  let finish,enabled=true,calls=0;
  const client=new HttpMcpClient('linear',{transport:'http',url:LINEAR_OAUTH.resource,tokenEnv:LINEAR_OAUTH_REF},{env:{},oauthCredentials:{access:()=>new Promise(resolve=>{finish=resolve;})},fetchImpl:async()=>{calls++;return Response.json({jsonrpc:'2.0',id:1,result:{content:[]}});}});
  client.initialized=true;client.tools=[{name:'read_fixture',readOnly:true}];
  const pending=client.request('tools/call',{name:'read_fixture',arguments:{}},1000,false,()=>{if(!enabled)throw Error('CONNECTION_NOT_SHARED');});
  enabled=false;finish('synthetic-credential');
  await assert.rejects(pending,error=>error.message==='CONNECTION_NOT_SHARED'&&error.preDispatch===true&&error.notHandedToServer===true);
  assert.equal(calls,0);
});

test('malformed provider success response is unknown, not a successful mutation receipt',async t=>{
 const f=fixture(t);
 f.configure([f.script,f.log],'write');f.share('full');
 const original=f.host.call.bind(f.host);
 f.host.call=async (...args)=>{await original(...args);return {};};
 await assert.rejects(f.links.change('docs','remove',{}),error=>error.message==='OUTCOME_UNKNOWN'&&error.status===503);
 assert.deepEqual(f.ran(),['start','remove']);
});

test('private lease expiring during real stdio startup or before dispatch cannot start the tool',async t=>{
 const f=fixture(t);
 f.configure([f.script,f.log,'--slow'],'write');f.share('full');
 await refused(f.links.change('docs','remove',{},Date.now()+100),/^CONNECTION_REVIEW_EXPIRED$/);
 assert.deepEqual(f.ran(),['start']);
 const original=f.host.call.bind(f.host);
 f.host.call=async (...args)=>{await new Promise(r=>setTimeout(r,150));return original(...args);};
 await refused(f.links.call('docs','search',{},Date.now()+100),/^CONNECTION_REVIEW_EXPIRED$/);
 for(const deadline of [null,'bad',Date.now()-1,Date.now()+3660000])
  await refused(f.links.change('docs','remove',{},deadline),/^CONNECTION_REVIEW_EXPIRED$/);
 assert.deepEqual(f.ran(),['start']);
});

test('already dispatched private change with late result returns only an honest narrow status',async t=>{
 const f=fixture(t);
 f.configure([f.script,f.log],'write');f.share('full');
 await f.links.tools('docs');
 const result=await f.links.change('docs','fails',{},Date.now()+200);
 assert.equal(result.isError,true);assert.equal(result.resultWithheld,true);
 assert.doesNotMatch(result.text,/private reason/);
 assert.deepEqual(f.ran(),['start','fails']);
});
