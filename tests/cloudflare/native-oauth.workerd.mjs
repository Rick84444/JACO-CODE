// Explicit local workerd integration. Fixture Google identity and host only.
// Run with Miniflare 5.20261208.1 in an isolated project, never deploy this fixture.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=new URL('../../',import.meta.url),dir=mkdtempSync(join(tmpdir(),'jaco-native-oauth-workerd-'));
const script=`
import {createNativeOAuth,nativeOAuthConfig} from './cloud/control/native-oauth.mjs';
import {createOAuthMcp} from './cloud/control/oauth-mcp.mjs';
import {durableOAuthGrantStore} from './site/jacocode.com/oauth-grant-store.mjs';
const origin='https://relay.example.test',tenant='fixture-owner',time=1800000000000;
const config=nativeOAuthConfig({MCP_OAUTH_NATIVE:'1',LINK_ENABLED:'1',MCP_OAUTH_GOOGLE_SUB:tenant,SESSION_SECRET:'fixture-only-not-a-real-credential-0000000000'},origin);
export class TestGrantRoom {
 constructor(ctx){this.ctx=ctx;}
 async fetch(request){
  if(request.method!=='POST'||new URL(request.url).hostname!=='fixture.invalid')return new Response(null,{status:404});
  const {op,args}=await request.json();if(!['issue','redeem','verify','revoke'].includes(op))return new Response(null,{status:400});
  const s=durableOAuthGrantStore(this.ctx.storage,tenant,{now:()=>time/1000});
  return Response.json({value:(await s[op](args))??null});
 }
}
export default {async fetch(r,env){
 const path=new URL(r.url).pathname;
 if(!['/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource/mcp','/oauth/authorize','/oauth/token','/oauth/revoke','/mcp'].includes(path))return new Response(null,{status:404});
 const stub=env.GRANTS.getByName('fixture-owner');
 const store=Object.fromEntries(['issue','redeem','verify','revoke'].map(op=>[op,async args=>{
  const response=await stub.fetch('https://fixture.invalid/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op,args})});
  if(!response.ok)throw Error('FIXTURE_STORE_FAILED');return (await response.json()).value;
 }]));
 const native=createNativeOAuth({config,store,now:()=>time,verifySession:async request=>({sub:request.headers.get('x-fixture-user')||tenant,expiresAt:time+3600000}),fetchImpl:async url=>{
  if(url!=='https://chatgpt.com/oauth/client.json')throw Error('UNEXPECTED_NETWORK');
  return Response.json({client_id:url,redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect'],token_endpoint_auth_methods_supported:['none']});
 }});
 if(path==='/mcp'||path==='/.well-known/oauth-protected-resource/mcp'){
  const mcp=createOAuthMcp({config,verifyToken:native.verify,now:()=>time,link:{mcpHosts:async sub=>{
   if(sub!==tenant)throw Error('WRONG_TENANT');return [{deviceId:'abcdefghijklmnopqrst',online:true}];
  },mcpRpc:async(sub,rpc)=>{if(sub!==tenant||rpc.method!=='GET'||rpc.path!=='/api/runtime/identity')throw Error('WRONG_RPC');return {status:200,body:{success:true,product:'JACO',version:'0.23.1',privateField:'fixture-private-data'}};}}});
  return mcp(r);
 }
 return native.handle(r);
}};
`;
const opts=convertV4MiniflareOptions({name:'jaco-native-oauth-fixture',modules:true,script,host:'127.0.0.1',port:0,cf:false,compatibilityDate:'2026-10-01',compatibilityFlags:['nodejs_compat'],durableObjects:{GRANTS:{className:'TestGrantRoom',useSQLite:true}},durableObjectsPersist:dir});
const manifest=opts.workers[0].config.manifest;
for(const path of ['cloud/control/native-oauth.mjs','cloud/control/oauth-mcp.mjs','site/jacocode.com/auth.mjs','site/jacocode.com/oauth-grant-store.mjs'])manifest.modules[path]={type:'esm',contents:readFileSync(new URL(path,root),'utf8')};
const origin='https://relay.example.test',client='https://chatgpt.com/oauth/client.json',redirect='https://chatgpt.com/connector_platform_oauth_redirect';
const verifier='a'.repeat(43),challenge=createHash('sha256').update(verifier).digest('base64url');
let mf;
try{
 const open=async()=>{mf=new Miniflare({...opts,resourcePersistencePath:dir,telemetry:{enabled:false}});await mf.ready;};
 await open();
 const get=(p,headers={})=>mf.dispatchFetch(origin+p,{headers,redirect:'manual'});
 const post=(p,params,headers={})=>mf.dispatchFetch(origin+p,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(params),redirect:'manual'});
 const rpc=(token,method,params={})=>mf.dispatchFetch(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),redirect:'manual'});
 assert.equal((await get('/grant')).status,404);
 assert.equal((await rpc('invalid','tools/list')).status,401);
 const metadata=await (await get('/.well-known/oauth-protected-resource/mcp')).json();assert.deepEqual(metadata.scopes_supported,['jaco.read']);
 const a=await get('/oauth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:'code',resource:origin+'/mcp',scope:'jaco.read',code_challenge_method:'S256',code_challenge:challenge,state:'fixture-state'}));
 assert.equal(a.status,303);const cookie=a.headers.get('set-cookie').split(';')[0];
 const page=await get('/oauth/authorize?resume=1',{cookie});assert.equal(page.status,200);
 const csrf=(await page.text()).match(/name="csrf" value="([^"]+)"/)[1];
 assert.equal((await post('/oauth/authorize',{csrf,decision:'allow'},{cookie,origin,'x-fixture-user':'wrong-owner'})).status,403);
 const approved=await post('/oauth/authorize',{csrf,decision:'allow'},{cookie,origin});assert.equal(approved.status,303);
 const code=new URL(approved.headers.get('location')).searchParams.get('code');
 assert.equal((await post('/oauth/authorize',{csrf,decision:'allow'},{cookie,origin})).status,400);
 await mf.dispose();mf=null;await open();
 const token=v=>post('/oauth/token',{client_id:client,redirect_uri:redirect,resource:origin+'/mcp',grant_type:'authorization_code',code,code_verifier:v});
 assert.equal((await token('b'.repeat(43))).status,400);
 const outcomes=await Promise.all([token(verifier),token(verifier)]);
 assert.deepEqual(outcomes.map(x=>x.status).sort(),[200,400]);
 const access=(await outcomes.find(x=>x.status===200).json()).access_token;
 await mf.dispose();mf=null;await open();
 const list=await (await rpc(access,'tools/list')).json();assert.deepEqual(list.result.tools.map(x=>x.name),['jaco_connection_status','jaco_identity']);
 const id=await (await rpc(access,'tools/call',{name:'jaco_identity',arguments:{}})).json();
 assert.equal(JSON.parse(id.result.content[0].text).product,'JACO');assert.ok(!JSON.stringify(id).includes('fixture-private-data'));
 assert.equal((await rpc(access,'tools/call',{name:'jaco_aura_submit_goal',arguments:{}})).status,403);
 assert.equal((await post('/oauth/revoke',{client_id:client,token:access})).status,200);
 await mf.dispose();mf=null;await open();
 assert.equal((await rpc(access,'tools/list')).status,401);
 console.log('WORKERD_OAUTH_RECEIPT '+JSON.stringify({issuer:'existing code',resourceServer:'existing code',storage:'SQLite Durable Object local emulation',wrongOwner:'DENIED',consentReplay:'DENIED',concurrentCodeExchange:'PASS',tokenRestart:'PASS',readOnlyIdentity:'PASS',goalWrite:'DENIED',revocationRestart:'PASS',realGoogle:false,realHost:false,productionDeployment:false}));
}finally{await mf?.dispose();rmSync(dir,{recursive:true,force:true});}
