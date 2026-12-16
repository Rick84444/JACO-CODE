import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../site/jacocode.com/worker.mjs';
import {handleLink,handleLinkHostSocket} from '../../site/jacocode.com/link.mjs';
const origin='https://jacocode.com';
const env={LINK_ENABLED:'private',LINK_OWNER_EMAIL:'owner@example.invalid',SESSION_SECRET:'fixture',LINK_SIGNING_KEY:'fixture-signing',LINK_PAIRINGS:{},LINK_ROOMS:{},ASSETS:{fetch:async()=>new Response('fixture')}};
const req=p=>new Request(origin+p);
test('Cloud entry stays on Cloudflare',async()=>{
 const r=await worker.fetch(req('/cloud'),env);
 assert.equal(r.status,302);
 assert.equal(r.headers.get('location'),origin+'/link/remote.html');
});
test('private Link login preserves target including pairing code',async()=>{
 for(const path of ['/link/remote','/link/remote.html','/link/connect?code=abcdefghijklmnopqr']){
 const r=await worker.fetch(req(path),env);
 assert.equal(r.status,302);
 const next=new URL(r.headers.get('location')).searchParams.get('next');
 assert.equal(next,path.replace(/^\/link\/(remote|connect)(?=\?|$)/,'/link/$1.html'));
 assert.equal(r.headers.get('cache-control'),'no-store');
 }
});
test('private mode requires owner configuration and authentication',async()=>{
 const r=req('/link/v1/hosts');
 assert.equal((await handleLink(r,env,new URL(r.url))).status,401);
 assert.equal((await handleLink(r,{...env,LINK_OWNER_EMAIL:''},new URL(r.url))).status,503);
 assert.equal((await handleLink(r,{...env,LINK_ENABLED:'0'},new URL(r.url))).status,503);
 const ws=req('/link/ws?role=host');
 assert.equal((await handleLinkHostSocket(ws,env,new URL(ws.url))).status,426);
});

test('/cloud fails closed with no Location when Link is off or incomplete; never a Render relay',async()=>{
 for(const bad of [{...env,LINK_ENABLED:'0'},{...env,LINK_ENABLED:undefined},{...env,LINK_OWNER_EMAIL:''}]){
  const r=await worker.fetch(req('/cloud'),bad);
  assert.equal(r.status,503);
  assert.equal(r.headers.get('location'),null);
 }
 const ok=await worker.fetch(req('/cloud'),env);
 assert.equal(ok.status,302);
 assert.doesNotMatch(ok.headers.get('location'),/onrender\.com/);
});
