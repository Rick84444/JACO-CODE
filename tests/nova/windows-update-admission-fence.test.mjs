import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createWindowsUpdateAction} from '../../runtime/src/server/updates/windowsUpdateAction.mjs';
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'jaco-update-admission-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const entered=deferred(), finish=deferred();let count=0;
 const options={root,currentVersion:'0.25.26',platform:'win32',installed:true,env:{},
  discover:async()=>({status:'available',latestVersion:'0.25.27',installer:{},signedAssets:{}}),
  installSigned:async()=>{count++;entered.resolve();await finish.promise;return {pendingRestart:true,sha256:'a'.repeat(64),versionAfter:'0.25.26'};}};
 return {action:()=>createWindowsUpdateAction(options),entered,finish,count:()=>count,root};
}
test('concurrent same request across action instances reaches signed installer only once',async t=>{
 const f=await fixture(t);const first=f.action().install({requestId:'fixture-same-id'});
 await f.entered.promise;
 const second=f.action().install({requestId:'fixture-same-id'});
 await new Promise(r=>setTimeout(r,50));f.finish.resolve();
 await Promise.all([first,second]);assert.equal(f.count(),1);
});
test('a different ID cannot activate another update while first is awaiting restart proof',async t=>{
 const f=await fixture(t);f.finish.resolve();
 const initial=await f.action().install({requestId:'fixture-first-id'});
 assert.equal(initial.state,'RESTARTING');
 const second=await f.action().install({requestId:'fixture-second-id'});
 assert.equal(f.count(),1);assert.notEqual(second.state,'DONE');
});
test('pending admission receipt exists before installer enters; check cannot erase it',async t=>{
 const f=await fixture(t);const initial=f.action().install({requestId:'fixture-durable-id'});
 await f.entered.promise;
 const receiptPath=path.join(f.root,'logs','startup','windows-update-action.json');
 let store=null;try{store=JSON.parse(await fs.readFile(receiptPath,'utf8'));}catch{}
 f.finish.resolve();await initial;
 assert.ok(store?.receipts.some(r=>r.requestId==='fixture-durable-id'&&r.action==='install'));
});

test('checks cannot evict older install IDs or pending proof; corrupt journal refuses all installs',async t=>{
 const f=await fixture(t);f.finish.resolve();
 const first=await f.action().install({requestId:'fixture-churn-001'});
 await Promise.all(Array.from({length:28},()=>f.action().check()));
 assert.equal((await f.action().status()).lastReceipt.actionId,first.actionId);
 assert.equal((await f.action().install({requestId:'fixture-churn-001'})).actionId,first.actionId);
 assert.equal(f.count(),1);
 await fs.writeFile(path.join(f.root,'logs','startup','windows-update-action.json'),'{bad');
 await assert.rejects(f.action().install({requestId:'fixture-corrupt-001'}),{code:'UPDATE_RECEIPT_STORE_INVALID'});
 assert.equal(f.count(),1);
});
test('Store-owned packaging does not use a standalone update even when offered',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'jaco-store-update-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 let touched=0;
 const action=createWindowsUpdateAction({root,currentVersion:'0.25.26',platform:'win32',installed:true,env:{JACO_STORE_MANAGED:'1'},discover:async()=>{touched++;},installSigned:async()=>{touched++;}});
 const result=await action.install({requestId:'fixture-store-001'});
 assert.equal(result.error,'UPDATE_STORE_MANAGED');assert.equal(touched,0);
});
test('owned process stop refuses malformed or foreign identity without reporting termination',async()=>{
 const {stopOwnedWindowsProcess}=await import('../../runtime/src/server/updates/ownedWindowsProcess.mjs');
 let calls=0;
 const record={pid:12345,birth:'2026-12-25T10:00:00.0000000Z'};
 const run=async(cmd,args,options)=>{calls++;assert.equal(cmd,'powershell.exe');assert.equal(options.env.JACO_UPDATE_TARGET_PID,'12345');assert.equal(options.env.JACO_UPDATE_TARGET_IMAGE,'C:\\fixture\\node.exe');assert.match(Buffer.from(args.at(-1),'base64').toString('utf16le'),/GetProcessTimes[\s\S]+TerminateProcess/);return {stdout:'OWNER_CHANGED'};};
 await assert.rejects(stopOwnedWindowsProcess({...record,birth:''},'C:\\fixture\\node.exe',{platform:'win32',run}),{code:'UPDATE_PROCESS_OWNER_UNVERIFIED'});
 assert.equal(calls,0);
 await assert.rejects(stopOwnedWindowsProcess(record,'C:\\fixture\\node.exe',{platform:'win32',run}),{code:'UPDATE_PROCESS_OWNER_CHANGED'});
 assert.equal(calls,1);
});
test('Windows native handle checks birth and executable against one disposable child', {skip:process.platform!=='win32'},async t=>{
 const {spawn,execFileSync}=await import('node:child_process');
 const {stopOwnedWindowsProcess}=await import('../../runtime/src/server/updates/ownedWindowsProcess.mjs');
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 t.after(()=>{if(child.exitCode===null)child.kill();});
 await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 const birth=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$p=Get-CimInstance Win32_Process -Filter "ProcessId=${child.pid}";if($p){$p.CreationDate.ToUniversalTime().ToString('o')}`],{encoding:'utf8',windowsHide:true,timeout:15000}).trim();
 const wrong='2000-01-01T00:00:00.0000000Z';
 await assert.rejects(stopOwnedWindowsProcess({pid:child.pid,birth:wrong},process.execPath),{code:'UPDATE_PROCESS_OWNER_CHANGED'});
 assert.equal(child.exitCode,null);
 assert.equal(await stopOwnedWindowsProcess({pid:child.pid,birth},process.execPath),'STOPPED');
 await new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve);});
});

test('two independent Node processes share the durable update admission before any callback',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'jaco-cross-update-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const {spawn}=await import('node:child_process');
 const moduleUrl=new URL('../../runtime/src/server/updates/windowsUpdateAction.mjs',import.meta.url).href;
 const script=path.join(root,'worker.mjs'),log=path.join(root,'calls.log');
 await fs.writeFile(script,`import fs from 'node:fs/promises';import {createWindowsUpdateAction} from ${JSON.stringify(moduleUrl)};
 const action=createWindowsUpdateAction({root:${JSON.stringify(root)},currentVersion:'0.25.26',platform:'win32',installed:true,env:{},
 discover:async()=>({status:'available',latestVersion:'0.25.27'}),installSigned:async()=>{await fs.appendFile(${JSON.stringify(log)},'called\\n');await new Promise(r=>setTimeout(r,200));return {pendingRestart:true,sha256:'b'.repeat(64)};}});
 const result=await action.install({requestId:'same-cross-process-id'});console.log(result.state);`);
 const run=()=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,[script],{stdio:['ignore','pipe','pipe']});let out='',err='';p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);p.once('error',reject);p.once('close',code=>code===0?resolve(out.trim()):reject(Error(err)));});
 const outcomes=await Promise.all([run(),run()]);
 assert.ok(outcomes.includes('RESTARTING'));assert.ok(outcomes.every(s=>['INSTALLING','RESTARTING'].includes(s)));
 assert.equal(await fs.readFile(log,'utf8'),'called\n');
});
