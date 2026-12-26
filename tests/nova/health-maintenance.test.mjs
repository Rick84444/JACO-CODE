import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { archiveGuardianLog, restoreGuardianLog, researchOptimizations, createHealthMaintenance, maintenanceEnabled, verifyOwnedProcessExit } from '../../agents/lib/health-maintenance.mjs';
import { createComputerHealth, readWindowsVirtualMemory, recommend } from '../../runtime/src/server/connected/computerHealth.mjs';
import {sanitizeVirtualMemory,sanitizeHealth,HEALTH_SCHEMA} from '../../site/jacocode.com/computer-health.mjs';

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

const MB=1024**2,GB=1024*MB;
const at=Date.parse('2026-12-26T16:00:00Z');
const iso=n=>new Date(n).toISOString();
const raw={committedMb:29100,limitMb:32768,pageAllocatedMb:17000,pageUsedMb:2200};
const sample={...raw,sampledAt:iso(at)};
function health(t,over={}){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-health-vm-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const fakeOs={totalmem:()=>16*GB,freemem:()=>4*GB,cpus:()=>new Array(8).fill({}),loadavg:()=>[2,0,0],hostname:()=> 'fixture',arch:()=> 'x64',uptime:()=>3600,homedir:()=>home};
 const fakeFs={...fs,statfsSync:()=>({blocks:1000,bsize:GB,bavail:10})};
 return createComputerHealth({platform:'win32',home,env:{},osImpl:fakeOs,fsImpl:fakeFs,fetchImpl:async()=>({status:200}),
  processTools:{list:async()=>({processes:[{pid:4242,name:'fixture-browser',protected:false,ramMb:800}]})},linkState:()=> 'CONNECTED',now:()=>at,
  virtualMemoryProbe:async()=>raw,...over});
}
test('virtual memory is optional measured numeric evidence, never guessed or path-bearing',()=>{
 const v=sanitizeVirtualMemory({...sample,path:'C:/secret',usedPct:1},iso(at));
 assert.deepEqual(v,{sampledAt:iso(at),committedMb:29100,limitMb:32768,usedPct:88.8,pageAllocatedMb:17000,pageUsedMb:2200});
 for(const bad of [{...sample,limitMb:0},{...sample,committedMb:32769},{...sample,pageUsedMb:18000},{...sample,pageAllocatedMb:'17000'},
    {...sample,sampledAt:iso(at-120001)},{...sample,sampledAt:iso(at+1)},{...sample,pageUsedMb:null}])
  assert.equal(sanitizeVirtualMemory(bad,iso(at)),null);
 const report={schema:HEALTH_SCHEMA,collectedAt:iso(at),computer:{platform:'win32'},virtualMemory:{...sample,token:'never-return'}};
 assert.equal(JSON.stringify(sanitizeHealth(report)).includes('never-return'),false);
 assert.ok(sanitizeHealth(report).virtualMemory);
 assert.equal(sanitizeHealth({...report,computer:{platform:'linux'}}).virtualMemory,undefined);
 assert.equal(sanitizeHealth({...report,virtualMemory:null}).virtualMemory,undefined);
});
test('read-only fixed Windows probe bounds process, output and missing data',async()=>{
 let calls=0;
 const r=await readWindowsVirtualMemory({execImpl:(file,args,opts,done)=>{
  calls++;assert.equal(file,'powershell.exe');assert.ok(args.includes('-NonInteractive'));assert.equal(opts.timeout,6500);assert.equal(opts.maxBuffer,4096);
  assert.match(args.at(-1),/Win32_PageFileUsage/);assert.doesNotMatch(args.at(-1),/Set-CimInstance|Stop-Process|Remove-Item|powercfg/);
  done(null,JSON.stringify(raw));
 }});
 assert.equal(calls,1);assert.deepEqual(r,raw);
 assert.equal(await readWindowsVirtualMemory({execImpl:(a,b,c,done)=>done(Error('timeout'))}),null);
 assert.equal(await readWindowsVirtualMemory({execImpl:(a,b,c,done)=>done(null,'bad json')}),null);
});
test('health reports high commit separately from available physical RAM and disk pressure',async t=>{
 const h=await health(t).snapshot();
 assert.equal(h.memory.usedPct,75);assert.equal(h.virtualMemory.usedPct,88.8);
 assert.ok(h.recommendations.some(r=>r.id==='commit-high'));
 assert.ok(h.recommendations.some(r=>r.id==='disk-critical'));
 assert.ok(!h.recommendations.some(r=>r.id==='memory-high'));
 assert.match(h.recommendations.find(r=>r.id==='commit-high').detail,/does not prove/);
 const rec=recommend({...h,memory:{usedPct:96},disk:{usedPct:20,freeGb:3}});
 assert.ok(rec.some(r=>r.id==='disk-critical'),'absolute low space matters even on small drive');
 assert.ok(rec.some(r=>r.id==='memory-critical'));
 assert.doesNotMatch(rec.find(r=>r.id==='memory-critical').detail,/chat can stop/i);
 assert.ok(recommend({...h,disk:{usedPct:96,freeGb:null}}).some(r=>r.id==='disk-critical'));
});
test('concurrent health snapshots reuse one sample, and a later failure never serves stale commit data',async t=>{
 let time=at,calls=0;
 const h=health(t,{now:()=>time,virtualMemoryProbe:async()=>{calls++;return calls===1?raw:null;}});
 const [a,b]=await Promise.all([h.snapshot(),h.snapshot()]);
 assert.equal(calls,1);assert.deepEqual(a.virtualMemory,b.virtualMemory);
 time+=59000;assert.equal((await h.snapshot()).virtualMemory.sampledAt,iso(at));assert.equal(calls,1);
 time+=2000;assert.equal((await h.snapshot()).virtualMemory,undefined);assert.equal(calls,2);
 assert.equal((await h.snapshot()).virtualMemory,undefined);assert.equal(calls,2);
 const linux=health(t,{platform:'linux',virtualMemoryProbe:async()=>assert.fail('never run probe on Linux')});
 assert.equal((await linux.snapshot()).virtualMemory,undefined);
});
