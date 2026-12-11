import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createNativeOAuth,nativeOAuthConfig} from '../../cloud/control/native-oauth.mjs';
import {createOAuthMcp} from '../../cloud/control/oauth-mcp.mjs';
import {durableOAuthGrantStore} from '../../site/jacocode.com/oauth-grant-store.mjs';

// Storage contract fixture only; actual Cloudflare deployment remains a separate gate.
function transactionalStorage(){
 let rows=new Map(),tail=Promise.resolve();
 return {transaction(fn){const run=tail.then(async()=>{const work=new Map(structuredClone([...rows]));const tx={get:async k=>structuredClone(work.get(k)),put:async(k,v)=>work.set(k,structuredClone(v)),delete:async k=>work.delete(k),list:async({prefix,limit})=>new Map([...work].filter(([k])=>k.startsWith(prefix)).sort(([a],[b])=>a<b?-1:a>b?1:0).slice(0,limit))};const out=await fn(tx);rows=work;return out;});tail=run.catch(()=>{});return run;}};
}
const origin='https://relay.example.test',client='https://chatgpt.com/oauth/client.json',redirect='https://chatgpt.com/connector_platform_oauth_redirect';
const verifier='a'.repeat(43),challenge=createHash('sha256').update(verifier).digest('base64url');
function fixture(){
 let time=1800000000000,owner='fixture-owner',online=true,dispatches=0;
 const storage=transactionalStorage();
 const config=nativeOAuthConfig({MCP_OAUTH_NATIVE:'1',LINK_ENABLED:'1',MCP_OAUTH_GOOGLE_SUB:'fixture-owner',SESSION_SECRET:'fixture-only-not-a-real-credential-0000000000'},origin);
 const make=()=>createNativeOAuth({config,store:durableOAuthGrantStore(storage,config.googleSub,{now:()=>Math.floor(time/1000)}),now:()=>time,verifySession:async()=>owner?{sub:owner,expiresAt:time+3600000}:null,fetchImpl:async url=>{assert.equal(url,client);return Response.json({client_id:client,redirect_uris:[redirect],token_endpoint_auth_methods_supported:['none']});}});
 let native=make();
 const get=(path,headers={})=>native.handle(new Request(origin+path,{headers}));
 const post=(path,params,headers={})=>native.handle(new Request(origin+path,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(params)}));
 const authorize=()=>get('/oauth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:'code',resource:origin+'/mcp',scope:'jaco.read',code_challenge_method:'S256',code_challenge:challenge,state:'fixture-state'}));
 async function consent(){const a=await authorize();assert.equal(a.status,303);const cookie=a.headers.get('set-cookie').split(';')[0];const r=await get('/oauth/authorize?resume=1',{cookie});assert.equal(r.status,200);return {cookie,csrf:(await r.text()).match(/name="csrf" value="([^"]+)"/)[1]};}
 const approve=({cookie,csrf})=>post('/oauth/authorize',{csrf,decision:'allow'},{cookie,origin});
 const token=(code,v=verifier,extra={})=>post('/oauth/token',{client_id:client,redirect_uri:redirect,resource:origin+'/mcp',grant_type:'authorization_code',code,code_verifier:v,...extra});
 const rpc=(access,method,params={})=>createOAuthMcp({config,link:{mcpHosts:async tenant=>{assert.equal(tenant,'fixture-owner');return online?[{deviceId:'abcdefghijklmnopqrst',online:true}]:[];},mcpRpc:async(tenant,r)=>{assert.equal(tenant,'fixture-owner');assert.equal(r.method,'GET');assert.equal(r.path,'/api/runtime/identity');dispatches++;return {status:200,body:{success:true,product:'JACO',version:'0.23.1',privateField:'fixture-private-data'}};}},verifyToken:native.verify,now:()=>time})(new Request(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+access,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}));
 return {get,post,consent,approve,token,rpc,restart:()=>{native=make();},advance:n=>time+=n,setOwner:v=>owner=v,setOnline:v=>online=v,dispatches:()=>dispatches,verify:t=>native.verify(t)};
}
async function issue(f){const approved=await f.approve(await f.consent());assert.equal(approved.status,303);return new URL(approved.headers.get('location')).searchParams.get('code');}
test('existing native OAuth issuer and MCP use durable grant adapter across reconstruction and concurrent exchange',async()=>{
 const f=fixture(),code=await issue(f);
 f.restart();assert.equal((await f.token(code,'b'.repeat(43))).status,400);
 const outcomes=await Promise.all([f.token(code),f.token(code)]);
 assert.deepEqual(outcomes.map(x=>x.status).sort(),[200,400]);
 const t=await outcomes.find(x=>x.status===200).json();assert.equal(t.scope,'jaco.read');
 f.restart();const listing=await (await f.rpc(t.access_token,'tools/list')).json();assert.deepEqual(listing.result.tools.map(x=>x.name),['jaco_connection_status','jaco_identity']);
 const identity=await (await f.rpc(t.access_token,'tools/call',{name:'jaco_identity',arguments:{}})).json();
 assert.equal(JSON.parse(identity.result.content[0].text).product,'JACO');assert.ok(!JSON.stringify(identity).includes('fixture-private-data'));assert.equal(f.dispatches(),1);
 assert.equal((await f.rpc(t.access_token,'tools/call',{name:'jaco_aura_submit_goal',arguments:{}})).status,403);
 assert.equal(f.dispatches(),1);
 f.setOnline(false);const offline=await (await f.rpc(t.access_token,'tools/call',{name:'jaco_identity',arguments:{}})).json();assert.equal(offline.result.isError,true);assert.equal(f.dispatches(),1);
 assert.equal((await f.post('/oauth/revoke',{client_id:client,token:t.access_token})).status,200);
 f.restart();assert.equal(await f.verify(t.access_token),null);assert.equal((await f.rpc(t.access_token,'tools/list')).status,401);
});
test('issuer rejects wrong Google owner, consumed consent and expired codes and access tokens',async()=>{
 const f=fixture(),c=await f.consent();f.setOwner('different-owner');assert.equal((await f.approve(c)).status,403);
 f.setOwner('fixture-owner');const r=await f.approve(c);assert.equal(r.status,303);assert.equal((await f.approve(c)).status,400);
 const code=new URL(r.headers.get('location')).searchParams.get('code');f.advance(121000);assert.equal((await f.token(code)).status,400);
 const t=await (await f.token(await issue(f))).json();assert.equal(t.scope,'jaco.read');
 f.advance(901000);f.restart();assert.equal(await f.verify(t.access_token),null);assert.equal((await f.rpc(t.access_token,'tools/list')).status,401);assert.equal(f.dispatches(),0);
});
