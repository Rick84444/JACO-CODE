// Explicit local workerd probe; requires pinned Miniflare in an isolated test project.
// This is not a deployable service. Its public fetch path always returns 404.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const store=readFileSync(new URL('../../site/jacocode.com/oauth-grant-store.mjs',import.meta.url),'utf8');
const dir=mkdtempSync(join(tmpdir(),'jaco-oauth-workerd-'));
const script=store+`
export class TestGrantRoom {
 constructor(ctx){this.ctx=ctx;}
 async fetch(request){
  if(request.method!=='POST'||new URL(request.url).hostname!=='fixture.invalid')return new Response(null,{status:404});
  const {op,args}=await request.json();
  if(!['issue','redeem','verify','revoke','pruneExpired'].includes(op))return new Response(null,{status:400});
  const s=durableOAuthGrantStore(this.ctx.storage,'fixture-a',{now:()=>1000});
  return Response.json({value:(await s[op](args))??null});
 }
}
export default {fetch(){return new Response(null,{status:404});}};
`;
const opts={name:'jaco-oauth-storage-fixture',modules:true,script,host:'127.0.0.1',port:0,cf:false,compatibilityDate:'2026-10-01',durableObjects:{GRANTS:{className:'TestGrantRoom',useSQLite:true}},durableObjectsPersist:dir};
const tenant='fixture-a',grant={tenant,id:'a'.repeat(43),codeHash:'a'.repeat(64),challenge:'b'.repeat(43),consentExpiresAt:1100,codeExpiresAt:1050,sessionExpiresAt:2000};
const request={tenant,codeHash:grant.codeHash,challenge:grant.challenge,tokenHash:'c'.repeat(64),now:1001,expiresAt:1901};
let mf;
try{
 const open=async()=>{mf=new Miniflare({...convertV4MiniflareOptions(opts),resourcePersistencePath:dir,telemetry:{enabled:false}});await mf.ready;const ns=await mf.getDurableObjectNamespace('GRANTS');return ns;};
 let ns=await open();
 const invoke=async(op,args,room='a')=>{const r=await ns.getByName(room).fetch('https://fixture.invalid/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op,args})});assert.equal(r.status,200,await r.clone().text());return (await r.json()).value;};
 assert.equal((await mf.dispatchFetch('http://127.0.0.1/')).status,404);
 assert.deepEqual(await Promise.all([invoke('issue',grant),invoke('issue',grant)]),[true,false]);
 assert.equal(await invoke('redeem',{...request,tenant:'fixture-b'}),null);
 assert.equal(await invoke('redeem',request,'other-room'),null);
 assert.equal(await invoke('redeem',{...request,challenge:'z'.repeat(43)}),null);
 const exchanged=await Promise.all([invoke('redeem',request),invoke('redeem',{...request,tokenHash:'d'.repeat(64)})]);
 assert.equal(exchanged.filter(v=>v===1901).length,1);assert.equal(exchanged.filter(v=>v===null).length,1);
 const tokenHash=exchanged[0]===1901?request.tokenHash:'d'.repeat(64);
 const valid={...request,tokenHash};
 assert.equal(await invoke('verify',valid),1901);
 await mf.dispose();mf=null;ns=await open();
 assert.equal(await invoke('verify',valid),1901);
 assert.equal(await invoke('redeem',request),null);
 assert.equal(await invoke('verify',valid,'other-room'),null);
 await invoke('revoke',{...valid,now:1002});
 await mf.dispose();mf=null;ns=await open();
 assert.equal(await invoke('verify',{...valid,now:1003}),null);
 assert.equal(await invoke('pruneExpired',{at:1051,limit:1}),0);
 assert.equal(await invoke('issue',grant),false);
 assert.equal(await invoke('pruneExpired',{at:2001,limit:1}),1);
 assert.equal(await invoke('pruneExpired',{at:2001,limit:1}),0);
 console.log('WORKERD_RECEIPT '+JSON.stringify({storage:'SQLite Durable Object local emulation',concurrentRedemption:'PASS',wrongTenant:'DENIED',otherRoom:'DENIED',persistentRestart:'PASS',revocationRestart:'PASS',boundedCleanup:'PASS',publicRoute:404,productionDeployment:false}));
}finally{await mf?.dispose();rmSync(dir,{recursive:true,force:true});}
