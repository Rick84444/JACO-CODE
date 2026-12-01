import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createAuraTerminals, terminalName, redactTerminal } from '../../runtime/src/server/mcp/auraTerminals.mjs';
import { TOOLS } from '../../runtime/tools/jaco-shell-mcp.mjs';

const reply = (data, isError = false) => ({ isError, content: [{ type: 'text', text: JSON.stringify(data) }] });

test('each terminal keeps its own folder and its own history', async () => {
  const terminals = createAuraTerminals(), sent = [];
  const call = async args => { sent.push(args); return reply({ ok: true, exitCode: 0, stdout: 'done ' + args.command }); };
  await terminals.run({ terminal: 'build', command: 'npm', args: ['test'], cwd: 'runtime' }, call);
  await terminals.run({ terminal: 'git', command: 'git status' }, call);
  await terminals.run({ terminal: 'build', command: 'ls' }, call);
  assert.deepEqual(sent.map(a => a.cwd), ['runtime', undefined, 'runtime']);
  assert.ok(sent.every(a => !('terminal' in a)), 'the shell never sees the window name');
  const list = terminals.list();
  assert.deepEqual(list.map(t => t.name), ['build', 'git']);
  assert.deepEqual(list[0].entries.map(e => e.command), ['npm test', 'ls']);
});

test('a refused or failed command is shown as failed, keeps the old folder and still reaches the caller', async () => {
  const terminals = createAuraTerminals();
  await terminals.run({ command: 'ls', cwd: 'runtime' }, async () => reply({ ok: true, exitCode: 0, stdout: 'a' }));
  const refused = reply({ ok: false, refused: true, reason: 'CWD_OUTSIDE_WORKSPACE_OR_PROTECTED' }, true);
  assert.equal(await terminals.run({ command: 'ls', cwd: '../..' }, async () => refused), refused);
  await assert.rejects(terminals.run({ command: 'ls' }, async () => { throw Error('TASK_TURNED_OFF_BY_OPERATOR:shell'); }), /TURNED_OFF/);
  const [main] = terminals.list();
  assert.equal(main.name, 'main');
  assert.equal(main.cwd, 'runtime');
  assert.deepEqual(main.entries.map(e => e.ok), [true, false, false]);
});

test('token shapes are not shown, names are bounded and old windows make room', async () => {
  const terminals = createAuraTerminals();
  const secret = 'ghp_' + 'a'.repeat(36);
  await terminals.run({ terminal: 'x', command: `echo ${secret}` }, async () => reply({ ok: true, exitCode: 0, stdout: `Authorization: Bearer ${secret}` }));
  assert.ok(!JSON.stringify(terminals.list()).includes(secret));
  assert.equal(terminalName('<img src=x>' + 'n'.repeat(80)).length, 24);
  assert.equal(terminalName(''), 'main');
  for (let i = 0; i < 9; i++) await terminals.run({ terminal: `t${i}`, command: 'ls' }, async () => reply({ ok: true, exitCode: 0 }));
  assert.equal(terminals.list().length, 6);
  assert.ok(!terminals.list().some(t => t.name === 'x'));
});

test('file names and commit ids stay readable while key shapes are removed', () => {
  const keep = [' M packages/jaco-browser-mcp/ci/jaco-browser-mcp.workflow.yml', '?? openspec/changes/add-aura-multi-terminals/', '9ed0572c69f3531c561bfafe82267d783b2260c2'].join(' | ');
  assert.equal(redactTerminal(keep), keep);
  for (const secret of ['AIza' + 'B'.repeat(35), 'gsk_' + 'a1'.repeat(20), 'f'.repeat(64), 'Zm9vYmFyQmF6MTIzNDU2Nzg5MGFiY2RlZkdISUo', 'API_KEY=hunter2hunter2'])
    assert.ok(redactTerminal(`value ${secret} end`).includes('[secret]'), secret.slice(0, 12));
});

test('the shell tools offer the terminal name and the chat route goes through the terminals', () => {
  for (const name of ['shell_run', 'shell_read']) assert.ok(TOOLS.find(t => t.name === name).inputSchema.properties.terminal, name);
  const read = p => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
  assert.match(read('runtime/src/server/mcp/auraAgentMcpCall.mjs'), /auraTerminals\.run\(args, send\)/);
  const server = read('runtime/server.ts');
  for (const route of ["app.get('/api/aura/terminals', requireLocalUiSameOrigin", "app.get('/api/aura/browser/tabs', requireLocalUiSameOrigin", "app.post('/api/aura/browser/tabs/switch', requireLocalUiSameOrigin"])
    assert.ok(server.includes(route), route);
});

 test('terminal preserves process evidence and cannot show a nonzero exit or timeout as success', async () => {
  const terminals = createAuraTerminals();
  await terminals.run({command:'node'}, async () => reply({ok:true,exitCode:7,durationMs:12,stdout:'partial',truncated:true}));
  await terminals.run({command:'node'}, async () => reply({ok:true,exitCode:null,timedOut:true,durationMs:30}));
  await terminals.run({command:'node'}, async () => { throw Error('transport disconnected'); }).catch(() => {});
  const entries = terminals.list()[0].entries;
  assert.deepEqual(entries.map(e=>e.ok),[false,false,false]);
  assert.deepEqual(entries[0].evidence,{exitCode:7,timedOut:false,refused:false,truncated:true,durationMs:12});
  assert.equal(entries[1].evidence.timedOut,true);
  assert.equal(entries[2].evidence,null);
});

test('unknown, refused and signalled process results cannot advance terminal cwd', async () => {
  const terminals = createAuraTerminals();
  await terminals.run({command:'node',cwd:'original'}, async () => reply({ok:true,exitCode:0}));
  for (const data of [{ok:true}, {ok:true,exitCode:0,refused:true}, {ok:true,exitCode:0,signal:'SIGTERM'}, null]) {
    await terminals.run({command:'node',cwd:'unverified'}, async () => reply(data));
  }
  await terminals.run({command:'node',cwd:'unverified'}, async () => ({content:[{type:'text',text:'done'}]}));
  const [main] = terminals.list();
  assert.equal(main.cwd,'original');
  assert.deepEqual(main.entries.map(e=>e.ok),[true,false,false,false,false,false]);
});

test('active terminal calls remain visible and capacity refusal never dispatches', async () => {
  const terminals = createAuraTerminals();
  const releases = [];
  const calls = Array.from({length:6}, (_,i) => terminals.run({terminal:'job'+i,command:'node'}, () => new Promise(resolve => releases.push(resolve))));
  try {
    assert.equal(terminals.list().length,6);
    assert.ok(terminals.list().every(t => t.active === 1));
    let dispatched = false;
    await assert.rejects(terminals.run({terminal:'overflow',command:'node'}, async () => { dispatched = true; }), e => e.message === 'AURA_TERMINALS_BUSY' && e.preDispatch === true);
    assert.equal(dispatched,false);
    releases[1](reply({ok:true,exitCode:0}));
    await calls[1];
    await terminals.run({terminal:'new',command:'node'}, async () => reply({ok:true,exitCode:0}));
    assert.ok(terminals.list().some(t => t.name === 'job0' && t.active === 1));
    assert.ok(!terminals.list().some(t => t.name === 'job1'));
  } finally {
    for (const release of releases) release(reply({ok:true,exitCode:0}));
    await Promise.all(calls);
  }
  assert.ok(terminals.list().every(t => t.active === 0));
});

test('failed terminal transport releases active slot', async () => {
  const terminals = createAuraTerminals();
  await assert.rejects(terminals.run({command:'node'}, async () => { throw Error('disconnected'); }), /disconnected/);
  assert.equal(terminals.list()[0].active,0);
});

test('late parallel completions cannot restore an older or inherited cwd', async () => {
  const terminals = createAuraTerminals();
  const success = reply({ok:true,exitCode:0});
  await terminals.run({command:'node',cwd:'initial'},async()=>success);
  let releaseOld, releaseInherited;
  const old = terminals.run({command:'node',cwd:'older'},()=>new Promise(r=>releaseOld=r));
  const inherited = terminals.run({command:'node'},args=>{
    assert.equal(args.cwd,'initial');
    return new Promise(r=>releaseInherited=r);
  });
  await terminals.run({command:'node',cwd:'newer'},async()=>success);
  releaseOld(success);
  releaseInherited(success);
  await Promise.all([old,inherited]);
  assert.equal(terminals.list()[0].cwd,'newer');
  await terminals.run({command:'node'},async args=>{
    assert.equal(args.cwd,'newer');
    return success;
  });
});
