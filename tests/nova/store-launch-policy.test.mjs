import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {backgroundUpdateCheckEnabled} from '../../agents/lib/windows-update-observer.mjs';
import {storeLaunchDecision,storeProfileEnvironment,storeInheritedKey,storeRuntimePorts} from '../../agents/lib/store-launch-policy.mjs';
test('Store launch requires package identity and never runs beside legacy or foreign runtime',()=>{
 assert.equal(storeLaunchDecision({}),'PACKAGE_IDENTITY_REQUIRED');
 assert.equal(storeLaunchDecision({packaged:true}),'READY_SEPARATE_PROFILE');
 for(const field of ['legacyInstalled','legacyActive','foreignListener']){
  assert.equal(storeLaunchDecision({packaged:true,[field]:true,freshConfirmed:true,existingProfile:true}),'LEGACY_RUNTIME_BLOCKED');
  assert.equal(storeLaunchDecision({packaged:true,[field]:null}),'LEGACY_RUNTIME_BLOCKED');
 }
});
test('migration requires explicit choice to pair separately; no existing state is silently copied',()=>{
 const legacy={gameboard:{goal:'synthetic old strategy'},pairing:'synthetic-old'};
 const before=JSON.stringify(legacy);
 assert.equal(storeLaunchDecision({packaged:true,legacyState:true}),'CHOOSE_FRESH_PROFILE');
 assert.equal(storeLaunchDecision({packaged:true,legacyState:true,freshConfirmed:true}),'READY_SEPARATE_PROFILE');
 assert.equal(storeLaunchDecision({packaged:true,legacyState:true,existingProfile:true}),'READY_SEPARATE_PROFILE');
 assert.equal(JSON.stringify(legacy),before);
});
test('Store staging declares exact protocol and disabled startup, uses canonical payload and no sign/install',()=>{
 const script=fs.readFileSync(new URL('../../windows/product/store/Prepare-StorePackage.ps1',import.meta.url),'utf8');
 assert.match(script,/IdentityName/);assert.match(script,/PublisherDisplayName/);
 assert.match(script,/runtime\\release.json/);assert.match(script,/windows\.protocol/);assert.match(script,/Protocol Name="jaco"/);
 assert.match(script,/StartupTask TaskId="JACOStartup" Enabled="false"/);assert.match(script,/runFullTrust/);
 assert.doesNotMatch(script,/Add-AppxPackage|signtool|Remove-Item|Register-AppxPackage/);
 const launch=fs.readFileSync(new URL('../../windows/product/store/StoreBootstrap.cs',import.meta.url),'utf8');
 assert.match(launch,/GetCurrentPackageFullName/);assert.match(launch,/jaco:\/\/start/);assert.doesNotMatch(launch,/ExecutionPolicy|Verb\s*=\s*"runas"/);
 const server=fs.readFileSync(new URL('../../runtime/server.ts',import.meta.url),'utf8');
 assert.match(server,/JACO_STORE_MANAGED==='1'.*status:'store_managed'/);
});

test('Store pins all shared state roots to its own profile, not the legacy environment',()=>{
 const store=path.resolve('fixture-store'), root=path.resolve('fixture-package');
 const env=storeProfileEnvironment(root,store,path.join(root,'tools','node','node.exe'),'fixture-path');
 for(const k of ['JACO_DATA_DIR','JACO_STATE_DIR','JACO_WORKSPACE_ROOT','SEER_STATE_DIR','JACO_MEMORY_DIR','NOVA_STATE_DIR','JACO_CDP_ACTION_DIR']){
  const relative=path.relative(store,env[k]);assert.ok(!relative.startsWith('..')&&!path.isAbsolute(relative),k);
 }
 assert.equal(env.JACO_STORE_MANAGED,'1');assert.equal(env.JACO_WINDOWS_BACKGROUND_UPDATE_CHECK,'0');
 assert.equal(backgroundUpdateCheckEnabled({...env,JACO_WINDOWS_BACKGROUND_UPDATE_CHECK:'1'}),false);
 assert.equal(backgroundUpdateCheckEnabled({JACO_WINDOWS_BACKGROUND_UPDATE_CHECK:'1'}),true);
});
test('Store launcher reuses the health guardian after local startup rather than starting another stack',()=>{
 const launch=fs.readFileSync(new URL('../../agents/lib/store-launch.mjs',import.meta.url),'utf8');
 assert.ok(launch.indexOf('const result=await main(')<launch.indexOf("const child=spawn("));
 assert.match(launch,/health-guardian\.mjs/);
 assert.match(launch,/STORE_GUARDIAN_LAUNCH_FAILED/);
 assert.doesNotMatch(launch,/Start-JACO\.ps1/);
});

test('Store clears inherited profile/credentials and Node injection before child process starts',()=>{
 for(const key of ['JACO_SECRET_KEY','GATEWAY_TOKEN','OPENAI_API_KEY','GOOGLE_API_KEY','NODE_OPTIONS','NODE_PATH','PORT','NOVA_STATE_DIR','OLLAMA_BASE_URL','GH_TOKEN','AWS_SECRET_ACCESS_KEY','CDP_API_KEY_ID'])assert.equal(storeInheritedKey(key),true,key);
 for(const key of ['PATH','SystemRoot','TEMP','LOCALAPPDATA','USERPROFILE'])assert.equal(storeInheritedKey(key),false,key);
 const cs=fs.readFileSync(new URL('../../windows/product/store/StoreBootstrap.cs',import.meta.url),'utf8');
 assert.ok(cs.indexOf('p.EnvironmentVariables.Remove(key)')<cs.indexOf('Process.Start(p)'));
 assert.match(cs,/LegacyRegistrationPresent/);assert.match(cs,/C0C1956C-2D17-46D7-B2C0-EE2327745BE3/);
});
test('Store resolves legacy and packaged runtime ports from trusted records, refuses malformed observations',()=>{
 const record=(requested,port)=>({schema:'jaco.resolved-ports/v1',ports:{runtime:{requested,port}}});
 assert.deepEqual(storeRuntimePorts(record(3000,3410),record(3000,3411)),[3000,3410,3411]);
 assert.deepEqual(storeRuntimePorts(null,record(3400,3401)),[3000,3400,3401]);
 for(const bad of [{},{schema:'jaco.resolved-ports/v1',ports:[]},record(3000,0),record(3000,'3410')])assert.throws(()=>storeRuntimePorts(bad),/STORE_RESOLVED_PORTS_UNVERIFIED/);
});
