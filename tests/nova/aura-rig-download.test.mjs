import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('../../runtime/scripts/prepare-aura-rig.mjs',import.meta.url));
test('a transient pinned-source 503 is retried and an invalid second download still cannot become a rig',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-rig-retry-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const output=path.join(dir,'rig.glb');
  const mock='let n=0;globalThis.fetch=async()=>{n++;console.log("MOCK_FETCH "+n);return new Response("wrong pinned bytes",{status:n===1?503:200})}';
  const env={...process.env};delete env.JACO_AURA_RIG_SOURCE;
  const r=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(mock),script,output],{env,encoding:'utf8',timeout:15000});
  assert.equal((r.stdout.match(/MOCK_FETCH/g)||[]).length,2);
  assert.notEqual(r.status,0);
  assert.match(r.stderr,/AURA_RIG_SOURCE_MISMATCH/);
  assert.equal(fs.existsSync(output),false);
});

test('transient HTTP retries are bounded, a permanent error never retries',async()=>{
  const {downloadPinnedRig}=await import('../../runtime/scripts/aura-rig-download.mjs');
  const url='https://example.invalid/pinned', delays=[];
  let calls=0;
  const good=await downloadPinnedRig(url,4,{fetchImpl:async actual=>{assert.equal(actual,url);return ++calls===1?new Response('',{status:503}):new Response('ok');},wait:async ms=>delays.push(ms)});
  assert.equal(good.toString(),'ok');assert.equal(calls,2);assert.deepEqual(delays,[2000]);
  calls=0;
  await assert.rejects(downloadPinnedRig(url,4,{fetchImpl:async()=>{calls++;return new Response('',{status:404})},wait:async()=>{}}),/AURA_RIG_DOWNLOAD_404/);assert.equal(calls,1);
  calls=0;
  await assert.rejects(downloadPinnedRig(url,4,{fetchImpl:async()=>{calls++;return new Response('',{status:503})},wait:async()=>{}}),/AURA_RIG_DOWNLOAD_503/);assert.equal(calls,3);
});
test('network timeout can recover, oversized payload never retries or succeeds',async()=>{
  const {downloadPinnedRig}=await import('../../runtime/scripts/aura-rig-download.mjs');
  const url='https://example.invalid/pinned';let calls=0;
  const good=await downloadPinnedRig(url,4,{fetchImpl:async()=>{if(++calls===1)throw new DOMException('timeout','TimeoutError');return new Response('ok')},wait:async()=>{}});
  assert.equal(good.toString(),'ok');assert.equal(calls,2);
  calls=0;
  await assert.rejects(downloadPinnedRig(url,2,{fetchImpl:async()=>{calls++;return new Response('oversized')},wait:async()=>{}}),/AURA_RIG_DOWNLOAD_TOO_LARGE/);assert.equal(calls,1);
});
