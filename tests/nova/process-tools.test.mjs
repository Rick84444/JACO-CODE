// Process list with RAM + stop inside the mandate. Protected system/JACO processes and
// anything outside the mandate stop fail-closed, with an exact receipt either way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProcessTools, parsePs, parseWindowsProcesses, protectedReason } from '../../runtime/src/server/connected/processTools.mjs';
import { createLinkWorkspace } from '../../runtime/src/server/connected/linkWorkspace.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';
import { sanitizeHealth, HEALTH_SCHEMA } from '../../site/jacocode.com/computer-health.mjs';

const PS = [
  '  101  204800 chrome',
  '  102   51200 node',
  '  103  102400 lsass',
  '  104   10240 JACO',
  '    1    8192 systemd',
].join('\n');
const noSleep = async () => {};

function tools({ rows = PS, killImpl } = {}) {
  let current = rows; const killed = [];
  const t = createProcessTools({ platform: 'linux', listRaw: async () => current, sleep: noSleep, selfPid: 999, parentPid: 998,
    killImpl: killImpl || ((pid, signal) => { killed.push([pid, signal]); current = current.split('\n').filter(l => !new RegExp(`^\\s*${pid}\\s`).test(l)).join('\n'); }) });
  return { t, killed };
}

test('parsers: ps and Windows Get-Process JSON, RAM converted to MB, largest first', async () => {
  assert.deepEqual(parsePs('  7  1024 /usr/bin/node\ngarbage line\n'), [{ pid: 7, ramBytes: 1024 * 1024, name: 'node' }]);
  assert.deepEqual(parseWindowsProcesses('{"Id":7,"ProcessName":"chrome","WorkingSet64":209715200}'),
    [{ pid: 7, ramBytes: 209715200, name: 'chrome' }]);
  assert.deepEqual(parseWindowsProcesses('not json'), []);
  const { t } = tools();
  const list = await t.list({ limit: 3 });
  assert.deepEqual(list.processes.map(p => [p.pid, p.name, p.ramMb]), [[101, 'chrome', 200], [103, 'lsass', 100], [102, 'node', 50]]);
  assert.equal(list.total, 5); assert.equal(list.truncated, true);
  assert.equal(list.processes[1].protected, true, 'lsass is protected');
  assert.equal(list.processes[0].protected, false);
});

test('protected set fails closed: system, JACO, self, parent, low pid, unnamed', () => {
  const opts = { selfPid: 999, parentPid: 998 };
  for (const p of [{ pid: 4, name: 'System' }, { pid: 500, name: 'svchost.exe' }, { pid: 500, name: 'MsMpEng' },
    { pid: 500, name: 'explorer' }, { pid: 500, name: 'JACO CODE' }, { pid: 500, name: 'aura-helper' },
    { pid: 999, name: 'node' }, { pid: 998, name: 'node' }, { pid: 500, name: '' }]) {
    assert.match(protectedReason(p, opts), /^PROCESS_PROTECTED/, JSON.stringify(p));
  }
  assert.equal(protectedReason({ pid: 500, name: 'chrome' }, opts), null);
  assert.equal(protectedReason({ pid: 500, name: 'node' }, opts), null, 'other node processes are stoppable');
});

test('kill: verified receipt with pid, name and RAM before', async () => {
  const { t, killed } = tools();
  const receipt = await t.kill({ pid: 101, expectedName: 'chrome' });
  assert.deepEqual(killed, [[101, 'SIGTERM']]);
  assert.equal(receipt.result, 'terminated'); assert.equal(receipt.verified, true);
  assert.equal(receipt.pid, 101); assert.equal(receipt.name, 'chrome'); assert.equal(receipt.ramMbBefore, 200);
  assert.equal(receipt.error, null);
});

test('kill: protected, reused pid and unknown pid are refused, nothing killed', async () => {
  const { t, killed } = tools();
  await assert.rejects(t.kill({ pid: 103, expectedName: 'lsass' }), e => e.message === 'PROCESS_PROTECTED' && e.ramMbBefore === 100);
  await assert.rejects(t.kill({ pid: 104, expectedName: 'JACO' }), e => e.message === 'PROCESS_PROTECTED_JACO');
  await assert.rejects(t.kill({ pid: 101, expectedName: 'firefox' }), e => e.message === 'PROCESS_CHANGED' && e.name === 'chrome');
  await assert.rejects(t.kill({ pid: 424242, expectedName: 'chrome' }), e => e.message === 'PROCESS_NOT_FOUND');
  await assert.rejects(t.kill({ pid: 'x' }), e => e.message === 'PROCESS_PID_INVALID');
  assert.deepEqual(killed, []);
});

test('kill: a process that will not die reports still-running with the exact error', async () => {
  const { t } = tools({ killImpl: () => { throw Object.assign(Error('kill EPERM'), { code: 'EPERM' }); } });
  const receipt = await t.kill({ pid: 102, expectedName: 'node' });
  assert.equal(receipt.result, 'still-running'); assert.equal(receipt.verified, false);
  assert.match(receipt.error, /^EPERM: kill EPERM/);
  assert.equal(receipt.ramMbBefore, 50);
});

function workspace(t, processTools) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-proc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const actions = [];
  const ws = createLinkWorkspace({ file: path.join(root, 'state', 'ws.json'), root: () => root,
    queue: a => actions.push(a), find: id => actions.find(a => a.id === id) }, processTools);
  return { ws, actions };
}

test('mandate governs killing: outside the "processes" scope it stops, inside it kills with receipt', async t => {
  const { t: pt, killed } = tools();
  const { ws, actions } = workspace(t, pt);
  await assert.rejects(ws.processes({}), e => e.message === 'WORKSPACE_TOOLS_OFF');
  ws.setMandate({ purpose: 'Free memory on this computer', scope: ['read', 'write', 'edit'], chat: 'Muse' });
  const list = await ws.processes({ limit: 2 });
  assert.equal(list.processes[0].name, 'chrome');
  await assert.rejects(ws.killProcess({ pid: 101, expectedName: 'chrome', chat: 'Muse' }), e => e.message === 'MANDATE_REQUIRED');
  assert.deepEqual(killed, [], 'nothing is killed outside the mandate');
  const mandate = ws.setMandate({ purpose: 'Free memory, including stopping processes', scope: ['read', 'processes'], chat: 'Muse' });
  await assert.rejects(ws.killProcess({ pid: 103, expectedName: 'lsass', chat: 'Muse' }),
    e => e.message === 'PROCESS_PROTECTED' && e.ramMbBefore === 100 && /^action-/.test(e.actionId));
  assert.deepEqual(killed, [], 'protected stays protected inside the mandate');
  const done = await ws.killProcess({ pid: 101, expectedName: 'chrome', chat: 'Muse' });
  assert.equal(done.status, 'DONE'); assert.equal(done.verified, true); assert.equal(done.mandateId, mandate.mandateId);
  assert.deepEqual([done.pid, done.name, done.ramMbBefore, done.result, done.error], [101, 'chrome', 200, 'terminated', null]);
  const receipt = ws.status(done.actionId);
  assert.equal(receipt.status, 'DONE'); assert.equal(receipt.verified, true); assert.equal(receipt.type, 'process_kill');
  assert.equal(receipt.mandateId, mandate.mandateId); assert.equal(receipt.ramMbBefore, 200);
  assert.equal(actions.filter(a => a.type === 'process_kill').length, 2, 'refusal and success both leave a receipt');
});

test('Link protocol allows exactly the two process routes; health carries bounded topProcesses', () => {
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/link/workspace/processes'), true);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/link/workspace/kill-process'), true);
  assert.equal(permittedRemoteCall('GET', '/api/aura/workbench/link/workspace/processes'), false);
  const health = sanitizeHealth({ schema: HEALTH_SCHEMA, collectedAt: new Date().toISOString(),
    topProcesses: [{ pid: 101, name: 'chrome', ramMb: 200.04, protected: false, args: '--secret' },
      { pid: 'x', name: 'bad', ramMb: 1 }, ...Array.from({ length: 20 }, (_, i) => ({ pid: 200 + i, name: 'p' + i, ramMb: i }))],
    pending: [] });
  assert.equal(health.topProcesses.length, 15);
  assert.deepEqual(health.topProcesses[0], { pid: 101, name: 'chrome', ramMb: 200, protected: false }, 'no arguments pass through');
});

test('remote stop requires exact birth, rechecks revoked mandate at native dispatch, and retains birth receipt', async t=>{
 const identity={Id:101,ProcessName:'fixture',WorkingSet64:1048576,Birth:'638000000000000000',BirthUtc:'2026-12-25T10:00:00.0000000Z',Image:'C:\\fixture\\node.exe'};
 let ws,actions,called=0,revoke=false;
 const pt=createProcessTools({platform:'win32',selfPid:999,parentPid:998,
  listRaw:async()=>{if(revoke)ws.revokeMandate();return JSON.stringify([identity]);},
  ownedStopImpl:async()=>{called++;assert.ok(ws.receiptActions().some(a=>a.type==='process_kill'&&a.status==='approved'));return 'STOPPED';}});
 ({ws,actions}=workspace(t,pt));
 const set=()=>ws.setMandate({purpose:'Disposable fixture only',scope:['read','processes'],chat:'Aura'});
 set();const args={pid:101,expectedName:'fixture',expectedBirth:identity.Birth,requireIdentity:true};
 await assert.rejects(ws.killProcess({...args,expectedBirth:undefined}),/PROCESS_IDENTITY_REQUIRED/);
 await assert.rejects(ws.killProcess({...args,expectedBirth:'638000000000000001'}),/PROCESS_CHANGED/);
 revoke=true;await assert.rejects(ws.killProcess(args),/PROCESS_ACCESS_CHANGED/);assert.equal(called,0);
 revoke=false;set();const done=await ws.killProcess(args);assert.equal(done.verified,true);assert.equal(done.birthId,identity.Birth);assert.equal(called,1);
 assert.equal(ws.status(done.actionId).birthId,identity.Birth);
 const durable=ws.receiptActions().find(a=>a.id===done.actionId);
 assert.equal(durable.result.birthId,identity.Birth);
 assert.equal(JSON.stringify(durable).includes(identity.Image),false);
});
test('remote stop does not fall back to non-atomic signal',async()=>{
 const {t,killed}=tools();await assert.rejects(t.kill({pid:101,expectedName:'chrome',expectedBirth:'638000000000000000',requireIdentity:true}),/PROCESS_ATOMIC_STOP_UNAVAILABLE/);assert.deepEqual(killed,[]);
});
