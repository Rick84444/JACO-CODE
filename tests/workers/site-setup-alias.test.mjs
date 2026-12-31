import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../site/jacocode.com/worker.mjs';
const target='https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.31/JACO-Setup-0.25.31-win-x64.exe';
test('the exact installer alias resolves for canonical, lowercase and mixed-case GET and HEAD',async()=>{
 for(const method of ['GET','HEAD']) for(const path of ['/download/JACO-Setup.exe','/download/jaco-setup.exe','/DoWnLoAd/JaCo-SeTuP.ExE','/download/jaco-setup.exe?utm_source=fixture']){
  const response=await worker.fetch(new Request('https://jacocode.com'+path,{method}),{ASSETS:{fetch:()=>assert.fail('installer alias must not hit assets')}});
  assert.equal(response.status,302,path);
  assert.equal(response.headers.get('location'),target,path);
 }
});
test('nearby routes remain asset lookups; no prefix, suffix, encoded or versioned alias redirect',async()=>{
 for(const path of ['/download/jaco-setup.exe/','/download/jaco-setup.exe.old','/download/jaco-setup-win-x64.exe','/download/jaco-setup-0.25.28.exe','/download/%6Aaco-setup.exe','/downloads/jaco-setup.exe','/download/sub/jaco-setup.exe']){
  let asked=0;
  const response=await worker.fetch(new Request('https://jacocode.com'+path),{ASSETS:{fetch:async()=>{asked++;return new Response('Not found',{status:404})}}});
  assert.equal(asked,1,path);assert.equal(response.status,404,path);assert.equal(response.headers.get('location'),null,path);
 }
});
test('non-download methods are still rejected, with no redirect',async()=>{
 for(const path of ['/download/JACO-Setup.exe','/download/jaco-setup.exe']){
  const response=await worker.fetch(new Request('https://jacocode.com'+path,{method:'POST'}),{ASSETS:{fetch:()=>assert.fail('method gate must run first')}});
  assert.equal(response.status,405);assert.equal(response.headers.get('location'),null);
 }
});
