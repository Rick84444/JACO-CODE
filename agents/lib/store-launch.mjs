// This wrapper is invoked by StoreBootstrap only after native package identity
// verification. It configures the existing local-stack, not a second runtime.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {execFileSync,spawn} from 'node:child_process';
import {ROOT,main,processBirth} from './local-stack.mjs';
import {storeLaunchDecision,storeProfileEnvironment,storeInheritedKey,storeRuntimePorts} from './store-launch-policy.mjs';

const error=(code,exitCode)=>Object.assign(Error(code),{exitCode});
function receipt(root,name){
 try{const row=JSON.parse(fs.readFileSync(path.join(root,'logs','startup',name),'utf8'));
 if(!Number.isSafeInteger(row?.pid)||row.pid<=4||typeof row.birth!=='string'||!row.birth)throw Error('invalid');
 return row;}catch(e){if(e.code==='ENOENT')return null;throw error('STORE_PROCESS_RECORD_UNVERIFIED',33);}
}
function running(row){
 if(!row)return false;
 try{process.kill(row.pid,0);}catch(e){if(e.code==='ESRCH')return false;throw error('STORE_PROCESS_OWNER_UNKNOWN',33);}
 let birth;try{birth=processBirth(row.pid);}catch{throw error('STORE_PROCESS_OWNER_UNKNOWN',33);}
 if(!birth)throw error('STORE_PROCESS_OWNER_UNKNOWN',33);
 return birth===row.birth;
}
function listening(port){
 return new Promise((resolve,reject)=>{
  const socket=net.createConnection({host:'127.0.0.1',port});
  socket.setTimeout(500);
  socket.once('connect',()=>{socket.destroy();resolve(true);});
  socket.once('error',e=>{socket.destroy();if(e.code==='ECONNREFUSED')resolve(false);else reject(error('STORE_LISTENER_UNKNOWN',33));});
  socket.once('timeout',()=>{socket.destroy();reject(error('STORE_LISTENER_UNKNOWN',33));});
 });
}
function listenerOwned(row,port){
 if(!running(row))return false;
 try{
  const owner=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`@(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction Stop | Where-Object LocalAddress -eq '127.0.0.1' | ForEach-Object OwningProcess) -join ','`],{encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  return owner===String(row.pid);
 }catch{return false;}
}
function readPortRecord(root){
 try{return JSON.parse(fs.readFileSync(path.join(root,'.jaco','state','resolved-ports.json'),'utf8'));}
 catch(e){if(e.code==='ENOENT')return null;throw error('STORE_RESOLVED_PORTS_UNVERIFIED',33);}
}
const exits={PACKAGE_IDENTITY_REQUIRED:31,CHOOSE_FRESH_PROFILE:32,LEGACY_RUNTIME_BLOCKED:33};
async function run(){
 const packaged=process.platform==='win32'&&process.env.JACO_STORE_MANAGED==='1'&&path.resolve(process.env.JACO_STORE_PACKAGE_ROOT||'.').toLowerCase()===ROOT.toLowerCase()&&
  path.resolve(process.execPath).toLowerCase()===path.join(ROOT,'tools','node','node.exe').toLowerCase();
 if(!packaged)throw error('PACKAGE_IDENTITY_REQUIRED',31);
 const local=process.env.LOCALAPPDATA;if(!local||!path.isAbsolute(local))throw error('STORE_DATA_ROOT_REQUIRED',34);
 const legacy=path.join(local,'JACO'),store=path.join(local,'JACO Store');
 const installed=fs.existsSync(path.join(local,'Programs','JACO CODE','tools','node','node.exe'));
 const legacyActive=['runtime.process.json','health-guardian.json'].some(name=>running(receipt(legacy,name)));
 let existingProfile=false;
 try{const profile=JSON.parse(fs.readFileSync(path.join(store,'store-profile.json'),'utf8'));
  if(profile?.schema!=='jaco.store-profile/v1'||profile.migration!=='separate-profile-fresh-pairing')throw Error('invalid');
  existingProfile=true;
 }catch(e){if(e.code!=='ENOENT')throw error('STORE_PROFILE_UNVERIFIED',34);}
 const owner=receipt(store,'runtime.process.json');
 let ports;
 try{ports=storeRuntimePorts(readPortRecord(legacy),readPortRecord(store));}
 catch{throw error('STORE_RESOLVED_PORTS_UNVERIFIED',33);}
 let foreignListener=false;
 for(const port of ports){if(await listening(port)&&!listenerOwned(owner,port)){foreignListener=true;break;}}
 const decision=storeLaunchDecision({packaged,legacyInstalled:installed,legacyActive,legacyState:fs.existsSync(legacy),foreignListener,
  freshConfirmed:process.argv.includes('--fresh-profile-confirmed'),existingProfile});
 if(decision!=='READY_SEPARATE_PROFILE')throw error(decision,exits[decision]);
 fs.mkdirSync(store,{recursive:true});
 if(!existingProfile)fs.writeFileSync(path.join(store,'store-profile.json'),JSON.stringify({schema:'jaco.store-profile/v1',migration:'separate-profile-fresh-pairing',at:new Date().toISOString()})+'\n',{flag:'wx',mode:0o600});
 for(const key of Object.keys(process.env))if(storeInheritedKey(key))delete process.env[key];
 Object.assign(process.env,storeProfileEnvironment(ROOT,store,process.execPath,process.env.PATH));
 // The existing supervisor establishes the one runtime and opens its UI.
 const result=await main(process.argv.includes('--open')?['--open']:[]);
 if(!['READY','DEGRADED'].includes(result?.state))throw error('STORE_STARTUP_NOT_READY',34);
 // Same canonical health guardian, only after the startup lock has released.
 // Its PID/birth lock prevents duplicate supervisors on repeat activations.
 const guardian=path.join(ROOT,'agents','lib','health-guardian.mjs');
 if(!fs.existsSync(guardian))throw error('STORE_GUARDIAN_MISSING',34);
 const log=path.join(store,'logs','startup','launcher.log');
 const append=message=>{try{fs.appendFileSync(log,new Date().toISOString()+' '+message+'\n');}catch{}};
 const child=spawn(process.execPath,[guardian],{cwd:ROOT,detached:true,windowsHide:true,stdio:'ignore',env:process.env});
 await new Promise((resolve,reject)=>{
  child.once('error',()=>{append('STORE_GUARDIAN_LAUNCH_FAILED');reject(error('STORE_GUARDIAN_LAUNCH_FAILED',34));});
  child.once('spawn',resolve);
 });
 child.unref();
}
run().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||34;});
