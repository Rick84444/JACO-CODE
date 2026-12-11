import test from 'node:test';
import assert from 'node:assert/strict';
import {durableOAuthGrantStore} from '../../site/jacocode.com/oauth-grant-store.mjs';
// Deterministic serialized transactional fixture. Not a real Cloudflare deployment.
function fixture(){
 let map=new Map(), tail=Promise.resolve();
 const storage={transaction(fn){const run=tail.then(async()=>{const work=new Map(structuredClone([...map]));const tx={get:async k=>structuredClone(work.get(k)),put:async(k,v)=>work.set(k,structuredClone(v)),delete:async k=>work.delete(k),list:async({prefix,limit})=>new Map([...work].filter(([k])=>k.startsWith(prefix)).sort(([a],[b])=>a<b?-1:a>b?1:0).slice(0,limit))};const out=await fn(tx);map=work;return out;});tail=run.catch(()=>{});return run;}};
 const tenant='fixture-a', now=()=>1000;
 const grant={tenant,id:'a'.repeat(43),codeHash:'a'.repeat(64),challenge:'b'.repeat(43),consentExpiresAt:1100,codeExpiresAt:1050,sessionExpiresAt:2000};
 const request={tenant,codeHash:grant.codeHash,challenge:grant.challenge,tokenHash:'c'.repeat(64),now:1001,expiresAt:1901};
 const open=(sub=tenant)=>durableOAuthGrantStore(storage,sub,{now});
 return {storage,open,grant,request};
}
test('consent and code redeem once, concurrent duplicate and token collisions cannot mint another token',async()=>{
 const {open,grant,request}=fixture(),s=open();
 assert.deepEqual(await Promise.all([s.issue(grant),s.issue(grant)]),[true,false]);
 assert.equal(await s.redeem({...request,challenge:'z'.repeat(43)}),null);
 const results=await Promise.all([s.redeem(request),s.redeem({...request,tokenHash:'d'.repeat(64)})]);
 assert.deepEqual(results,[1901,null]);
 assert.equal(await open().verify(request),1901);
 const otherGrant={...grant,id:'e'.repeat(43),codeHash:'e'.repeat(64)};
 assert.equal(await s.issue(otherGrant),true);
 assert.equal(await s.redeem({...request,codeHash:otherGrant.codeHash}),null);
});
test('wrong tenant cannot redeem, inspect or revoke; revocation survives reconstruction',async()=>{
 const {open,grant,request}=fixture(),a=open(),b=open('fixture-b');
 assert.equal(await a.issue(grant),true);
 assert.equal(await b.redeem({...request,tenant:'fixture-b'}),null);
 assert.equal(await b.issue(grant),false);
 assert.equal(await a.redeem(request),1901);
 assert.equal(await b.verify({...request,tenant:'fixture-b'}),null);
 await b.revoke({...request,tenant:'fixture-b'});
 assert.equal(await open().verify(request),1901);
 await open().revoke({...request,now:1002});
 assert.equal(await open().verify({...request,now:1003}),null);
 assert.equal(await open().redeem(request),null);
});
test('expiry and malformed fields fail closed; token expiry is capped by session and 900 seconds',async()=>{
 const {open,grant,request}=fixture(),s=open();
 assert.equal(await s.issue({...grant,codeHash:'raw-code'}),false);
 assert.equal(await s.issue({...grant,codeExpiresAt:1000}),false);
 assert.equal(await s.issue({...grant,sessionExpiresAt:1101}),true);
 assert.equal(await s.redeem({...request,now:1050}),null);
 assert.equal(await s.redeem({...request,expiresAt:9999}),1101);
 assert.equal(await s.verify({...request,now:1101}),null);
});
test('cleanup is bounded, removes expired indexes and retains live consent and other tenants',async()=>{
 const {open,grant,request}=fixture(),s=open(),b=open('fixture-b');
 assert.equal(await s.issue(grant),true);
 const g2={...grant,id:'e'.repeat(43),codeHash:'e'.repeat(64),sessionExpiresAt:2001};
 assert.equal(await s.issue(g2),true);
 assert.equal(await b.issue({...grant,tenant:'fixture-b'}),true);
 assert.equal(await s.redeem(request),1901);
 assert.equal(await s.pruneExpired({at:1051,limit:1}),0);
 assert.equal(await s.issue(grant),false);
 assert.equal(await s.pruneExpired({at:3000,limit:1}),1);
 assert.equal(await s.verify(request),null);
 assert.equal(await s.pruneExpired({at:3000,limit:1}),1);
 assert.equal(await s.pruneExpired({at:3000,limit:1}),0);
 assert.equal(await b.issue({...grant,tenant:'fixture-b'}),false);
 await assert.rejects(s.pruneExpired({at:3000,limit:65}),/OAUTH_CLEANUP_BOUNDS/);
});
