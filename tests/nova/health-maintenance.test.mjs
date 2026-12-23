import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { archiveGuardianLog, restoreGuardianLog, researchOptimizations, createHealthMaintenance, maintenanceEnabled, verifyOwnedProcessExit } from '../../agents/lib/health-maintenance.mjs';
import { createComputerHealth } from '../../runtime/src/server/connected/computerHealth.mjs';

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-maint-'));
  // macOS may alias /var; use canonical root as the installed guardian does.
  const real=fs.realpathSync(root);
  t.after(()=>fs.rmSync(real,{recursive:true,force:true}));
  const logs=path.join(real,'logs','startup'); fs.mkdirSync(logs,{recursive:true});
  return {root:real,logs,log:path.join(logs,'guardian.log'),archive:path.join(real,'health-maintenance')};
}
test('lossless compression, evidence, and rollback without overwriting live log',async t=>{
  const f=fixture(t), original=Buffer.alloc(1024*1024,65);
  fs.writeFileSync(f.log,original);
  const rec=await archiveGuardianLog(f.root);
  assert.equal(rec.state,'VERIFIED');
  assert.ok(rec.savedBytes>900000);
  assert.equal(fs.existsSync(f.log),false);
  fs.writeFileSync(f.log,'new live log');
  const restore=await restoreGuardianLog(f.root,rec.id);
  assert.equal(restore.state,'RESTORED');
  assert.deepEqual(fs.readFileSync(path.join(f.logs,'guardian.restored.'+rec.id+'.log')),original);
  assert.equal(fs.readFileSync(f.log,'utf8'),'new live log');
  await assert.rejects(restoreGuardianLog(f.root,rec.id), {code:'EEXIST'});
});
test('incompressible log is preserved; unrelated file is untouched',async t=>{
  const f=fixture(t), original=randomBytes(1024*1024);
  fs.writeFileSync(f.log,original); fs.writeFileSync(path.join(f.logs,'runtime.out.log'),'active');
  assert.equal((await archiveGuardianLog(f.root)).state,'NO_MEANINGFUL_SAVING');
  assert.deepEqual(fs.readFileSync(f.log),original);
  assert.equal(fs.readFileSync(path.join(f.logs,'runtime.out.log'),'utf8'),'active');
});
test('symlink or hard link is refused',async t=>{
  const f=fixture(t), outside=path.join(f.root,'important');
  fs.writeFileSync(outside,Buffer.alloc(1024*1024,5));
  fs.linkSync(outside,f.log);
  await assert.rejects(archiveGuardianLog(f.root),/UNSAFE_MAINTENANCE_FILE/);
  assert.equal(fs.statSync(outside).size,1024*1024);
  fs.unlinkSync(f.log);
  if (process.platform !== 'win32') {
    fs.symlinkSync(outside,f.log);
    await assert.rejects(archiveGuardianLog(f.root),/UNSAFE_MAINTENANCE_FILE/);
  }
});
test('interrupted previous rotation blocks more rotation, preserves pending bytes',async t=>{
  const f=fixture(t);
  fs.writeFileSync(f.log,Buffer.alloc(1024*1024,65));
  const pending=path.join(f.logs,'guardian.11111111-1111-1111-1111-111111111111.pending');
  fs.writeFileSync(pending,'previous');
  assert.equal((await archiveGuardianLog(f.root)).state,'RECOVERY_PENDING');
  assert.equal(fs.readFileSync(pending,'utf8'),'previous');
  assert.equal(fs.statSync(f.log).size,1024*1024);
});
test('tampered archive cannot restore; invalid path cannot escape',async t=>{
  const f=fixture(t);
  fs.writeFileSync(f.log,Buffer.alloc(1024*1024,65));
  const rec=await archiveGuardianLog(f.root);
  fs.appendFileSync(path.join(f.archive,rec.id+'.gzip'),'changed');
  await assert.rejects(restoreGuardianLog(f.root,rec.id),/ARCHIVE_HASH_MISMATCH/);
  await assert.rejects(restoreGuardianLog(f.root,'../private'),/INVALID_ARCHIVE_ID/);
});
test('disabled maintenance does not create files or call network',async t=>{
  const f=fixture(t), m=createHealthMaintenance({root:f.root,fetchImpl:()=>assert.fail('network forbidden')});
  assert.equal(maintenanceEnabled({},f.root),false);
  assert.equal(await m.tick({env:{}}),null);
  assert.equal(fs.existsSync(f.archive),false);
});
test('policy enables once; pause and emergency stop override',async t=>{
  const f=fixture(t);fs.mkdirSync(f.archive);
  const policy=path.join(f.archive,'policy.json');
  fs.writeFileSync(policy,JSON.stringify({schema:'jaco.health-maintenance/v1',enabled:true}));
  assert.equal(maintenanceEnabled({},f.root),true);
  assert.equal(maintenanceEnabled({JACO_AUTONOMOUS_HEALTH:'0'},f.root),false);
  fs.writeFileSync(path.join(f.root,'.jaco-emergency-stop.json'),'{}');
  const m=createHealthMaintenance({root:f.root,archive:()=>assert.fail('emergency stop'),fetchImpl:()=>assert.fail('network')});
  assert.equal(await m.tick({env:{}}),null);
  fs.writeFileSync(policy,JSON.stringify({schema:'jaco.health-maintenance/v1',enabled:false}));
  assert.equal(maintenanceEnabled({JACO_AUTONOMOUS_HEALTH:'1'},f.root),false);
});
test('fixed research query rejects external links and only returns unverified candidates',async()=>{
  const results=await researchOptimizations(async(url,opts)=>{
    assert.equal(new URL(url).hostname,'api.github.com');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,undefined);
    return new Response(JSON.stringify({items:[{title:'Speed\nfix',html_url:'https://github.com/Rick84444/JACO-CODE/pull/42'},{title:'bad',html_url:'https://evil.example/'}]}));
  });
  assert.deepEqual(results,[{title:'Speed fix',url:'https://github.com/Rick84444/JACO-CODE/pull/42',status:'UNVERIFIED_CANDIDATE'}]);
});
test('maintenance is serialized, rate limited and persisted',async t=>{
  const f=fixture(t);let runs=0,net=0,clock=1000;
  const m=createHealthMaintenance({root:f.root,now:()=>clock,archive:async()=>{runs++;return{state:'NO_LOG'}},fetchImpl:async()=>{net++;return new Response('{"items":[]}')}});
  const config={env:{JACO_AUTONOMOUS_HEALTH:'1'}};
  const a=m.tick(config),b=m.tick(config);
  assert.equal(a,b);
  assert.equal((await a).researchStatus,'OBSERVED');
  assert.equal(await m.tick(config),null);
  clock+=15*60_000;
  await m.tick(config);
  assert.equal(runs,2);assert.equal(net,1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.archive,'status.json'))).schema,'jaco.health-maintenance/v1');
});
test('owned process exit verification is fail-closed and accepts only proof',async()=>{
  const fast={sleep:async()=>{},attempts:2};
  assert.deepEqual(await verifyOwnedProcessExit(123,'old',{...fast,exists:()=>false}),{verified:true,reason:'PROCESS_EXITED'});
  assert.equal((await verifyOwnedProcessExit(123,'old',{...fast,exists:()=>true,readBirth:()=>null})).verified,false);
  assert.equal((await verifyOwnedProcessExit(123,'old',{...fast,exists:()=>true,readBirth:()=>'new'})).reason,'PID_REUSED');
  assert.equal((await verifyOwnedProcessExit(123,'old',{...fast,exists:()=>{throw Error('denied')}})).verified,false);
});
test('local Health enable persists and remote suggestion is rejected',async t=>{
  const f=fixture(t);
  const health=createComputerHealth({dir:f.root,home:f.root,env:{JACO_INSTALLED:'1',JACO_DATA_DIR:f.root},
    fetchImpl:async()=>({status:200}),processTools:{list:async()=>({processes:[]})}});
  assert.equal((await health.snapshot()).maintenance.enabled,false);
  assert.throws(()=>health.suggest({action:'enable-health-maintenance'}),/UNKNOWN_HEALTH_ACTION/);
  assert.equal((await health.run('enable-health-maintenance')).health.maintenance.enabled,true);
  assert.equal(maintenanceEnabled({},f.root),true);
  assert.equal((await health.run('disable-health-maintenance')).health.maintenance.enabled,false);
  assert.equal(maintenanceEnabled({},f.root),false);
});
test('pause during archive prevents source removal and rolls staging back',async t=>{
  const f=fixture(t), original=Buffer.alloc(1024*1024,65);
  fs.writeFileSync(f.log,original);
  await assert.rejects(archiveGuardianLog(f.root,{shouldContinue:()=>false}),/MAINTENANCE_STOPPED/);
  assert.deepEqual(fs.readFileSync(f.log),original);
  assert.deepEqual(fs.readdirSync(f.archive),[]);
});
test('Windows cache compression and rollback preserve content in a temporary profile',{skip:process.platform!=='win32'},async t=>{
  const {maintainCache}=await import('../../agents/lib/health-maintenance.mjs');
  const {createHash}=await import('node:crypto');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const f=fixture(t);
  const local=(exe,args,opts)=>promisify(execFile)(exe,args,{...opts,env:{...opts.env,LOCALAPPDATA:f.root}});
  const bytes=Buffer.alloc(500000,65);
  const hash=createHash('sha512').update(bytes).digest('hex');
  const parent=path.join(f.root,'npm-cache','_cacache','content-v2','sha512',hash.slice(0,2),hash.slice(2,4));
  fs.mkdirSync(parent,{recursive:true});
  const file=path.join(parent,hash.slice(4));
  fs.writeFileSync(file,bytes);
  assert.equal(await maintainCache(f.root,'',local),'NO_MATCH');
  fs.utimesSync(file,1000000000,1000000000);
  assert.equal(await maintainCache(f.root,'',local),'VERIFIED '+hash);
  assert.deepEqual(fs.readFileSync(file),bytes);
  assert.equal(await maintainCache(f.root,hash,local),'RESTORED');
  assert.deepEqual(fs.readFileSync(file),bytes);
});
