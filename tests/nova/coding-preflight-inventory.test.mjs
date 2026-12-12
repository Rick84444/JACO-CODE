import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { normalizeCodingContract } from '../../agents/lib/coding-contract.mjs';
import { createCodingWorkspace } from '../../agents/lib/coding-workspace.mjs';

const fingerprintLimit = /SERVICE_SOURCE_INVENTORY_LIMIT/;
const scope = { allowed: ['app/**'] };
const serviceTask = action => ({ type: 'repo-service', data: { id: 'web', action } });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-source-inventory-'));
  fs.mkdirSync(path.join(root, 'app'));
  fs.writeFileSync(path.join(root, 'app/input.txt'), 'verified read');
  const workspace = createCodingWorkspace({ root });
  const oversized = () => {
    const target = path.join(root, 'app/oversized.bin');
    fs.writeFileSync(target, '');
    fs.truncateSync(target, 32 * 1024 * 1024 + 1);
  };
  return { root, workspace, oversized };
}

test('oversized source inventory is explicit and a scoped read still passes', async t => {
  const { root, workspace, oversized } = fixture(t);
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const c = normalizeCodingContract({ objective:'Read the fixture', scope, acceptance:['Read the file'], verification:{tests_required:false} });
  const complete = workspace.inspect(c);
  assert.match(complete.revision, /:[a-f0-9]{64}$/);
  assert.deepEqual(complete.sourceInventory, {complete:true});
  oversized();
  const bounded = workspace.inspect(c);
  assert.equal(bounded.revision, null, 'never present an incomplete fingerprint as a revision');
  assert.deepEqual(bounded.sourceInventory, {complete:false,error:'SERVICE_SOURCE_INVENTORY_LIMIT'});
  assert.match(bounded.pathRule, /workspace revision is unverified/);
  const a = await workspace.execute({ type:'repo-read', data:{path:'app/input.txt'} },c);
  assert.equal(a.verified,true);
  assert.equal(a.content,'verified read');
  await assert.rejects(workspace.execute({ type:'repo-read',data:{path:'outside.txt'} },c),/CODING_SCOPE_DENIED:outside\.txt/);
});

test('a running contracted service cannot verify or restart oversized source; stop remains available', async t => {
  const { root, workspace, oversized } = fixture(t);
  const c = normalizeCodingContract({ objective:'Operate a local fixture', scope, acceptance:['Service is healthy'],
    services:[{id:'web',entry:'app/server.mjs',healthPath:'/health',identity:'inventory-fixture'}], verification:{tests_required:false} });
  t.after(async () => { await workspace.execute(serviceTask('stop'),c); fs.rmSync(root,{recursive:true,force:true}); });
  fs.writeFileSync(path.join(root, 'app/server.mjs'), "import http from 'node:http';http.createServer((q,r)=>r.end(process.env.JACO_SERVICE_ID)).listen(Number(process.env.PORT),process.env.HOST);");
  assert.equal((await workspace.execute(serviceTask('start'),c)).state,'READY');
  oversized();
  assert.equal(workspace.inspect(c).sourceInventory.complete,false);
  await assert.rejects(workspace.execute(serviceTask('status'),c),fingerprintLimit);
  await assert.rejects(workspace.execute(serviceTask('start'),c),fingerprintLimit);
  assert.equal((await workspace.execute(serviceTask('stop'),c)).state,'STOPPED');
});
