// Local, opt-in maintenance under the already single-instance Windows guardian.
// No new agent, remote execution path, arbitrary process kill or third-party code execution.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
const compress = promisify(gzip), decompress = promisify(gunzip);
const MAX_FILE = 32 * 1024 * 1024, MAX_ARCHIVES = 20;
const MIN_FILE = 1024 * 1024, MIN_SAVING = 64 * 1024;
const INTERVAL = 15 * 60_000, RESEARCH_INTERVAL = 24 * 60 * 60_000;
const SHA = b => createHash('sha256').update(b).digest('hex');
const ID = /^[a-f0-9-]{36}$/;
const schema = 'jaco.health-maintenance/v1';
const RESEARCH_URL = 'https://api.github.com/search/issues?q=repo%3ARick84444%2FJACO-CODE+is%3Apr+performance+in%3Atitle&sort=updated&per_page=5';
export function maintenanceEnabled(env, root) {
  if (env?.JACO_AUTONOMOUS_HEALTH === '0') return false;
  try {
    const policyFile = path.join(root,'health-maintenance','policy.json');
    if (!fs.existsSync(policyFile)) return env?.JACO_AUTONOMOUS_HEALTH === '1';
    const policy = JSON.parse(readBounded(path.join(dir(root,'health-maintenance'),'policy.json'),1024).toString('utf8'));
    if (policy.schema === schema && typeof policy.enabled === 'boolean') return policy.enabled;
  } catch { return false; }
  return false;
}

function dir(root, ...parts) {
  let p = path.resolve(root);
  const check = () => {
    const s = fs.lstatSync(p);
    if (!s.isDirectory() || s.isSymbolicLink() || path.relative(p, fs.realpathSync(p)) !== '') throw Error('UNSAFE_MAINTENANCE_DIRECTORY');
  };
  check();
  for (const part of parts) {
    p = path.join(p, part);
    try { fs.mkdirSync(p, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    check();
  }
  return p;
}
function regular(file) {
  const s = fs.lstatSync(file);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1) throw Error('UNSAFE_MAINTENANCE_FILE');
  return s;
}
function writeExclusive(file, bytes) {
  const fd=fs.openSync(file,'wx',0o600);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function atomic(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeExclusive(temp, JSON.stringify(data) + '\n');
    fs.renameSync(temp, file);
  } finally { try { fs.unlinkSync(temp); } catch {} }
}
function disk(root) {
  try { const s = fs.statfsSync(root); return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize }; }
  catch { return { freeBytes: null, totalBytes: null }; }
}
function cpuSample(previous) {
  const totals = os.cpus().reduce((a,c) => {
    a.idle += c.times.idle; a.total += Object.values(c.times).reduce((x,y)=>x+y,0); return a;
  }, {idle:0,total:0});
  const delta = previous ? totals.total - previous.total : 0;
  return { totals, loadPct: delta > 0 ? Math.max(0, Math.min(100, 100*(1-(totals.idle-previous.idle)/delta))) : null };
}
function readBounded(file, max) {
  if (regular(file).size > max) throw Error('MAINTENANCE_FILE_TOO_LARGE');
  const bytes = fs.readFileSync(file);
  if (bytes.length > max) throw Error('MAINTENANCE_FILE_TOO_LARGE');
  return bytes;
}

// Only the guardian's own log, with exclusive guardian ownership. Rename first;
// an interrupted transaction never destroys the original bytes. No user files.
export async function archiveGuardianLog(root, { minBytes = MIN_FILE, shouldContinue = () => true } = {}) {
  const logs = dir(root, 'logs', 'startup'), archive = dir(root, 'health-maintenance');
  const source = path.join(logs, 'guardian.log');
  if (!fs.existsSync(source)) return { state: 'NO_LOG' };
  const stat = regular(source);
  if (stat.size < minBytes || stat.size > MAX_FILE) return { state: 'SIZE_OUT_OF_POLICY' };
  if (fs.readdirSync(logs).some(n => /^guardian\.[a-f0-9-]{36}\.pending$/.test(n))) return { state: 'RECOVERY_PENDING' };
  if (fs.readdirSync(archive).filter(n => n.endsWith('.gzip')).length >= MAX_ARCHIVES) return { state: 'ARCHIVE_LIMIT' };
  if (os.freemem() < 256 * 1024 * 1024) return { state: 'MEMORY_PRESSURE' };
  const id = randomUUID(), pending = path.join(logs, 'guardian.' + id + '.pending');
  const packed = path.join(archive, id + '.gzip'), receipt = path.join(archive, id + '.json');
  const before = disk(root).freeBytes;
  fs.renameSync(source, pending);
  let committed = false;
  try {
    const original = readBounded(pending, MAX_FILE), originalSha = SHA(original);
    const zipped = await compress(original);
    if (original.length - zipped.length < Math.min(MIN_SAVING, Math.ceil(original.length / 10))) return { state: 'NO_MEANINGFUL_SAVING' };
    writeExclusive(packed,zipped);
    const check = readBounded(packed, MAX_FILE);
    if (SHA(await decompress(check, { maxOutputLength: MAX_FILE })) !== originalSha ||
        SHA(readBounded(pending, MAX_FILE)) !== originalSha) throw Error('ARCHIVE_VERIFICATION_FAILED');
    const record = { schema, id, type: 'guardian-log', originalSha, archiveSha: SHA(check),
      originalBytes: original.length, archiveBytes: check.length, at: new Date().toISOString() };
    atomic(receipt, record); // flushed archive and receipt before original removal
    if (!shouldContinue() || fs.existsSync(path.join(root,'.jaco-emergency-stop.json'))) throw Error('MAINTENANCE_STOPPED');
    fs.unlinkSync(pending);
    committed = true;
    const after = disk(root).freeBytes;
    return { state: 'VERIFIED', id, savedBytes: original.length - check.length,
      diskFreeDeltaBytes: before === null || after === null ? null : after - before };
  } finally {
    if (!committed) {
      // No overwrite, even if a new log has appeared. Keep pending for manual recovery.
      if (fs.existsSync(pending) && !fs.existsSync(source)) {
        try { fs.linkSync(pending, source); fs.unlinkSync(pending); } catch {}
      }
      // Never remove a usable archive or receipt while the pending original may be needed.
      if (!fs.existsSync(pending) && fs.existsSync(source)) {
        for (const f of [packed, receipt]) { try { fs.unlinkSync(f); } catch {} }
      }
    }
  }
}

// Rollback preserves the live guardian.log and restores exact original bytes to a
// distinct local file; neither archive nor any active log is overwritten.
export async function restoreGuardianLog(root, id) {
  if (typeof id !== 'string' || !ID.test(id)) throw Error('INVALID_ARCHIVE_ID');
  const archive = dir(root, 'health-maintenance'), logs = dir(root, 'logs', 'startup');
  const rec = JSON.parse(readBounded(path.join(archive, id+'.json'), 4096).toString('utf8'));
  if (rec.schema !== schema || rec.id !== id || rec.type !== 'guardian-log') throw Error('INVALID_ARCHIVE_RECEIPT');
  const packed = readBounded(path.join(archive,id+'.gzip'),MAX_FILE);
  if (SHA(packed) !== rec.archiveSha) throw Error('ARCHIVE_HASH_MISMATCH');
  const original = await decompress(packed, {maxOutputLength:MAX_FILE});
  if (SHA(original) !== rec.originalSha || original.length !== rec.originalBytes) throw Error('RESTORE_HASH_MISMATCH');
  const target = path.join(logs,'guardian.restored.'+id+'.log');
  fs.writeFileSync(target, original, {flag:'wx',mode:0o600});
  if (SHA(readBounded(target, MAX_FILE)) !== rec.originalSha) throw Error('RESTORE_NOT_VERIFIED');
  return {state:'RESTORED',id,bytes:original.length,sha256:rec.originalSha};
}

// This only observes an already-authorized termination. An existing or unreadable
// PID is never assumed gone; PID reuse is success for the old identity only.
export async function verifyOwnedProcessExit(pid, birth, {
  exists = p => { try { process.kill(p,0); return true; } catch(e) { if(e.code === 'ESRCH') return false; throw e; } },
  readBirth, sleep = ms => new Promise(r=>setTimeout(r,ms)), attempts = 15,
} = {}) {
  for (let i=0;i<attempts;i++) {
    try { if (!exists(pid)) return {verified:true,reason:'PROCESS_EXITED'}; }
    catch { return {verified:false,reason:'PROCESS_STATE_UNKNOWN'}; }
    if (i+1<attempts) await sleep(200);
  }
  try {
    const current=readBirth?.(pid);
    if (current && birth && current !== birth) return {verified:true,reason:'PID_REUSED'};
  } catch {}
  return {verified:false,reason:'PROCESS_EXIT_UNVERIFIED'};
}

async function boundedJson(response) {
  if (!response.ok || !response.body) throw Error('GITHUB_RESEARCH_UNAVAILABLE');
  const reader = response.body.getReader(), chunks = []; let length = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > 256 * 1024) throw Error('GITHUB_RESEARCH_TOO_LARGE');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel().catch(()=>{}); }
}
export async function researchOptimizations(fetchImpl = fetch) {
  // Fixed public query and origin; no local telemetry, credentials, scripts or installs.
  const response = await fetchImpl(RESEARCH_URL, {redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{Accept:'application/vnd.github+json','User-Agent':'JACO-Health-Maintenance'}});
  const raw = await boundedJson(response);
  return (Array.isArray(raw.items) ? raw.items : []).slice(0,5).flatMap(item => {
    if (!/^https:\/\/github\.com\/Rick84444\/JACO-CODE\/pull\/\d+$/.test(item?.html_url || '')) return [];
    return [{title:String(item.title||'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,180),url:item.html_url,
      status:'UNVERIFIED_CANDIDATE'}];
  });
}
export function createHealthMaintenance({root, now=Date.now, fetchImpl=fetch, archive=archiveGuardianLog} = {}) {
  let due = 0, researchDue = 0, active = null, previousCpu = null, latestArchive = null, candidates = [], researchStatus = 'NOT_RUN';
  return {
    tick(config) {
      if (!maintenanceEnabled(config?.env, root)) return Promise.resolve(null);
      if (active) return active;
      const at = now(); if (at < due) return Promise.resolve(null);
      due = at + INTERVAL;
      active = (async () => {
        if (fs.existsSync(path.join(root,'.jaco-emergency-stop.json'))) return null;
        const dest = dir(root,'health-maintenance'), diskBefore = disk(root);
        // Persist cadence and the last receipt across guardian restarts.
        try {
          const prior = JSON.parse(readBounded(path.join(dest,'status.json'),16384).toString('utf8'));
          if (prior.schema === schema) {
            researchDue = Math.max(researchDue, Number(prior.researchDue)||0);
            latestArchive ||= prior.latestArchive || null;
            if (['OBSERVED','FAILED','NOT_RUN'].includes(prior.researchStatus)) researchStatus=prior.researchStatus;
            if (!candidates.length && Array.isArray(prior.candidates)) candidates=prior.candidates.slice(0,5);
          }
        } catch {}
        const cpu = cpuSample(previousCpu); previousCpu=cpu.totals;
        let result;
        try { result = await archive(root,{shouldContinue:()=>maintenanceEnabled(config.env,root)}); } catch(e) { result={state:'FAILED',error:String(e?.code||e?.message||'ERROR').slice(0,100)}; }
        if (result.state === 'VERIFIED') latestArchive=result;
        if (at >= researchDue && !fs.existsSync(path.join(root,'.jaco-emergency-stop.json'))) {
          researchDue = at + RESEARCH_INTERVAL;
          try { candidates=await researchOptimizations(fetchImpl); researchStatus='OBSERVED'; } catch { researchStatus='FAILED'; /* retain last unverified candidates */ }
        }
        let cache='SKIPPED';
        if(process.platform==='win32' && config.env.JACO_INSTALLED==='1' && maintenanceEnabled(config.env,root)
          && !fs.existsSync(path.join(root,'.jaco-emergency-stop.json')) && diskBefore.totalBytes>0 && diskBefore.freeBytes/diskBefore.totalBytes<0.15){
          cache=await maintainCache(root).catch(()=>'UNKNOWN_CHECK_RECEIPT');
        }
        const report = {schema,cache,enabled:true,checkedAt:new Date(at).toISOString(),researchDue,
          memoryFreeBytes:os.freemem(),cpuLoadPct:cpu.loadPct,disk:disk(root),diskBefore,
          lastAction:result.state,latestArchive,candidates,researchStatus};
        atomic(path.join(dest,'status.json'),report);
        return report;
      })().finally(()=>{active=null;});
      return active;
    }
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command,id] = process.argv.slice(2);
  if(command==='--restore-cache' && process.env.JACO_DATA_DIR && /^[a-f0-9]{128}$/.test(id)){
    setImmediate(()=>maintainCache(process.env.JACO_DATA_DIR,id).then(console.log).catch(()=>{console.error('RESTORE_UNVERIFIED');process.exitCode=1;}));
  } else if (command !== '--restore' || !process.env.JACO_DATA_DIR) { console.error('Use JACO_DATA_DIR and --restore <archive-id>'); process.exitCode=2; }
  else restoreGuardianLog(process.env.JACO_DATA_DIR,id).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(String(e.message));process.exitCode=1;});
}

// NTFS transparent compression keeps npm's content-addressed blobs usable.
// Only old immutable cache entries; no deletion, relocation or user paths from receipts.
import { execFile } from 'node:child_process';
const cacheScript = String.raw`
$ErrorActionPreference='Stop'
$root=$env:JACO_DATA_DIR
$store=Join-Path $root 'health-maintenance'
$base=Join-Path $env:LOCALAPPDATA 'npm-cache/_cacache/content-v2/sha512'
function Assert-Plain($p) {
  $item=Get-Item -LiteralPath $p -Force
  while($item){
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'REPARSE_POINT'}
    if($item.PSIsContainer){$item=$item.Parent}else{$item=$item.Directory}
  }
}
function Set-Compression($file,$enable){
  $mode=if($enable){'/C'}else{'/U'}
  & "$env:SystemRoot/System32/compact.exe" $mode /Q $file.FullName | Out-Null
  $file.Refresh()
  if($LASTEXITCODE -ne 0 -or ([bool]($file.Attributes -band [IO.FileAttributes]::Compressed)) -ne $enable){throw 'COMPACT_FAILED'}
}
function Confirm-Blob($file,$hash){
  Assert-Plain $file.FullName
  if($file.Length -gt 33554432){throw 'CACHE_CHANGED'}
  $algorithm=[Security.Cryptography.SHA512]::Create()
  $inputFile=[IO.File]::OpenRead($file.FullName)
  try{$actual=[BitConverter]::ToString($algorithm.ComputeHash($inputFile)).Replace('-','')}
  finally{$inputFile.Dispose();$algorithm.Dispose()}
  if($actual -ne $hash){throw 'CACHE_CHANGED'}
}
Assert-Plain $store
if(!(Test-Path -LiteralPath $base)){return 'NO_CACHE'}
Assert-Plain $base
if($env:JACO_RESTORE_HASH){
  $hash=$env:JACO_RESTORE_HASH
  if($hash -cnotmatch '^[a-f0-9]{128}$'){throw 'BAD_HASH'}
  $receipt=Join-Path $store ("npm-"+$hash+".receipt")
  Assert-Plain $receipt
  if([IO.File]::ReadAllText($receipt) -cne $hash){throw 'INVALID_RECEIPT'}
  $file=Get-Item -LiteralPath (Join-Path $base ($hash.Substring(0,2)+'/'+$hash.Substring(2,2)+'/'+$hash.Substring(4)))
  Confirm-Blob $file $hash
  Set-Compression $file $false
  Confirm-Blob $file $hash
  return 'RESTORED'
}
$first=Get-ChildItem -LiteralPath $base -Directory | Where-Object Name -Match '^[0-9a-f]{2}$' | Get-Random -Count 4
foreach($a in $first){
  Assert-Plain $a.FullName
  foreach($b in (Get-ChildItem -LiteralPath $a.FullName -Directory | Where-Object Name -Match '^[0-9a-f]{2}$' | Get-Random -Count 16)){
    Assert-Plain $b.FullName
    foreach($file in (Get-ChildItem -LiteralPath $b.FullName -File | Select-Object -First 64)){
      if($file.Name -cnotmatch '^[a-f0-9]{124}$' -or $file.Length -lt 262144 -or $file.Length -gt 33554432 -or $file.LastWriteTimeUtc -gt [datetime]::UtcNow.AddDays(-30) -or ($file.Attributes -band [IO.FileAttributes]::Compressed)){continue}
      $hash=$a.Name+$b.Name+$file.Name
      Confirm-Blob $file $hash
      $receipt=Join-Path $store ("npm-"+$hash+".receipt")
      if(Test-Path -LiteralPath $receipt){continue}
      if(Test-Path -LiteralPath (Join-Path $root '.jaco-emergency-stop.json')){return 'STOPPED'}
      $policy=Join-Path $store 'policy.json'
      if((Test-Path -LiteralPath $policy) -and ((Get-Content -Raw -LiteralPath $policy | ConvertFrom-Json).enabled -ne $true)){return 'PAUSED'}
      $stream=[IO.File]::Open($receipt,'CreateNew','Write','None')
      try{$stream.Write([Text.Encoding]::ASCII.GetBytes($hash),0,128);$stream.Flush($true)}finally{$stream.Dispose()}
      try{
        Set-Compression $file $true
        Confirm-Blob $file $hash
        return ('VERIFIED '+$hash)
      }catch{
        Set-Compression $file $false
        Confirm-Blob $file $hash
        return 'ROLLED_BACK'
      }
    }
  }
}
return 'NO_MATCH'
`;
export async function maintainCache(root,restoreHash='',run=promisify(execFile)){
  if(restoreHash && !/^[a-f0-9]{128}$/.test(restoreHash))throw Error('BAD_HASH');
  dir(root,'health-maintenance');
  const {stdout}=await run(path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',cacheScript],
    {windowsHide:true,timeout:30000,env:{...process.env,JACO_DATA_DIR:root,JACO_RESTORE_HASH:restoreHash}});
  const result=stdout.trim();
  if(!/^(VERIFIED [a-f0-9]{128}|NO_CACHE|NO_MATCH|RESTORED|ROLLED_BACK|PAUSED|STOPPED)$/.test(result))throw Error('CACHE_UNKNOWN');
  return result;
}
