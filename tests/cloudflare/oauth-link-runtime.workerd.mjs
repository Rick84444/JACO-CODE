// Local test only: fixture OAuth identity and host handshake, real existing LinkRoom
// and actual read-only identity from the already running local JACO Runtime.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=new URL('../../',import.meta.url),dir=mkdtempSync(join(tmpdir(),'jaco-oauth-link-workerd-'));
const script=`
import {JacoLinkRoom} from './site/jacocode.com/link.mjs';
import {createCloudflareOAuthHandler,handleCloudflareOAuthGrantRequest} from './site/jacocode.com/oauth-worker-adapter.mjs';
const tenant='fixture-owner',device='abcdefghijklmnopqrst';
export class TestRoom extends JacoLinkRoom{
 constructor(ctx,env){super(ctx);this.env=env;}
 async fetch(request){return await handleCloudflareOAuthGrantRequest(this.ctx,this.env,request)||super.fetch(request);}
}
let handle;
export default {async fetch(r,env){
 const path=new URL(r.url).pathname;
 if(path==='/__fixture-host'){
  return env.LINK_ROOMS.getByName('account:'+tenant).fetch(new Request('https://internal/ws',{headers:{upgrade:'websocket','x-jaco-link-role':'host','x-jaco-link-device':device,'x-jaco-link-token-exp':String(Math.floor(Date.now()/1000)+3600)}}));
 }
 if(path==='/__fixture-private'){
  return createCloudflareOAuthHandler({env:{...env,LINK_ENABLED:'private'}})(new Request('https://jacocode.com/.well-known/oauth-protected-resource/mcp'));
 }
 handle??=createCloudflareOAuthHandler({env,verifySession:async request=>({sub:request.headers.get('x-fixture-user')||tenant,expiresAt:Date.now()+3600000}),fetchImpl:async url=>{
  if(url!=='https://chatgpt.com/oauth/client.json')throw Error('UNEXPECTED_NETWORK');
  return Response.json({client_id:url,redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect'],token_endpoint_auth_methods_supported:['none']});
 }});
 return await handle(r)||new Response(null,{status:404});
}};
`;
const opts=convertV4MiniflareOptions({name:'jaco-oauth-link-fixture',modules:true,script,host:'127.0.0.1',port:0,cf:false,compatibilityDate:'2026-10-01',compatibilityFlags:['nodejs_compat'],durableObjects:{LINK_ROOMS:{className:'TestRoom',useSQLite:true}},durableObjectsPersist:dir,bindings:{CLOUDFLARE_NATIVE_OAUTH_ENABLED:'1',MCP_OAUTH_NATIVE:'1',LINK_ENABLED:'1',VERIFY_GOOGLE_ID_TOKEN:'1',MCP_OAUTH_GOOGLE_SUB:'fixture-owner',SESSION_SECRET:'fixture-only-session-not-a-credential-00000000',LINK_SIGNING_KEY:'fixture-only-link-not-a-credential-0000000000'}});
const manifest=opts.workers[0].config.manifest;
for(const path of ['cloud/control/native-oauth.mjs','cloud/control/oauth-mcp.mjs','site/jacocode.com/auth.mjs','site/jacocode.com/link.mjs','site/jacocode.com/link-protocol.mjs','site/jacocode.com/oauth-grant-store.mjs','site/jacocode.com/oauth-link-transport.mjs','site/jacocode.com/oauth-worker-adapter.mjs'])manifest.modules[path]={type:'esm',contents:readFileSync(new URL(path,root),'utf8')};
const origin='https://jacocode.com',client='https://chatgpt.com/oauth/client.json',redirect='https://chatgpt.com/connector_platform_oauth_redirect';
const verifier='a'.repeat(43),challenge=createHash('sha256').update(verifier).digest('base64url');
let mf,ws,dispatches=0,actualVersion=null;
try{
 mf=new Miniflare({...opts,resourcePersistencePath:dir,telemetry:{enabled:false}});await mf.ready;
 const get=(p,headers={})=>mf.dispatchFetch(origin+p,{headers,redirect:'manual'});
 const post=(p,params,headers={})=>mf.dispatchFetch(origin+p,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(params),redirect:'manual'});
 const rpc=(token,method,params={})=>mf.dispatchFetch(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),redirect:'manual'});
 assert.equal((await get('/oauth/grant-store')).status,404);
 const ns=await mf.getDurableObjectNamespace('LINK_ROOMS');
 const wrongRoom=await ns.getByName('account:fixture-other').fetch('https://internal/oauth/grant-store',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op:'verify',args:{tenant:'fixture-owner',tokenHash:'a'.repeat(64)}})});
 assert.equal(wrongRoom.status,403);
 assert.equal((await post('/oauth/grant-store',{op:'verify'})).status,404);
 assert.equal((await get('/__fixture-private')).status,503);
 assert.equal((await rpc('invalid','tools/list')).status,401);
 const a=await get('/oauth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:'code',resource:origin+'/mcp',scope:'jaco.read',code_challenge_method:'S256',code_challenge:challenge,state:'fixture-state'}));
 assert.equal(a.status,303);const cookie=a.headers.get('set-cookie').split(';')[0];
 const page=await get('/oauth/authorize?resume=1',{cookie});assert.equal(page.status,200);
 const csrf=(await page.text()).match(/name="csrf" value="([^"]+)"/)[1];
 assert.equal((await post('/oauth/authorize',{csrf,decision:'allow'},{cookie,origin,'x-fixture-user':'wrong-owner'})).status,403);
 const approved=await post('/oauth/authorize',{csrf,decision:'allow'},{cookie,origin});assert.equal(approved.status,303,await approved.clone().text());
 const code=new URL(approved.headers.get('location')).searchParams.get('code');
 const token=await post('/oauth/token',{client_id:client,redirect_uri:redirect,resource:origin+'/mcp',grant_type:'authorization_code',code,code_verifier:verifier});assert.equal(token.status,200,await token.clone().text());
 const access=(await token.json()).access_token;
 const list=await (await rpc(access,'tools/list')).json();assert.deepEqual(list.result.tools.map(x=>x.name),['jaco_connection_status','jaco_identity']);
 const offline=await (await rpc(access,'tools/call',{name:'jaco_connection_status',arguments:{}})).json();assert.equal(JSON.parse(offline.result.content[0].text).state,'OFFLINE');
 const host=await mf.dispatchFetch(origin+'/__fixture-host',{headers:{upgrade:'websocket'}});assert.equal(host.status,101);ws=host.webSocket;assert.ok(ws);
 ws.accept();
 ws.addEventListener('message',async event=>{
  const m=JSON.parse(event.data);
  if(m.type!=='rpc'||m.method!=='GET'||m.path!=='/api/runtime/identity')return;
  dispatches++;
  try{
   const r=await fetch('http://127.0.0.1:3000/api/runtime/identity',{redirect:'error',signal:AbortSignal.timeout(3000)});
   assert.equal(r.status,200);const j=await r.json();assert.equal(j.success,true);actualVersion=j.version;
   ws.send(JSON.stringify({type:'rpc_result',id:m.id,status:r.status,body:{success:j.success,product:j.product,version:j.version,releaseId:j.releaseId}}));
  }catch{ws.send(JSON.stringify({type:'rpc_result',id:m.id,status:503,body:{error:'LOCAL_RUNTIME_UNAVAILABLE'}}));}
 });
 const online=await (await rpc(access,'tools/call',{name:'jaco_connection_status',arguments:{}})).json();assert.equal(JSON.parse(online.result.content[0].text).state,'CONNECTED');
 const ident=await (await rpc(access,'tools/call',{name:'jaco_identity',arguments:{}})).json();
 assert.notEqual(ident.result.isError,true,JSON.stringify(ident));const observed=JSON.parse(ident.result.content[0].text);
 assert.equal(observed.version,actualVersion);assert.ok(actualVersion);assert.equal(dispatches,1);
 assert.equal((await rpc(access,'tools/call',{name:'jaco_aura_submit_goal',arguments:{}})).status,403);
 assert.equal(dispatches,1);
 assert.equal((await post('/oauth/revoke',{client_id:client,token:access})).status,200);
 assert.equal((await rpc(access,'tools/list')).status,401);
 console.log('WORKERD_LINK_RUNTIME_RECEIPT '+JSON.stringify({storage:'SQLite DO local emulation',link:'existing JacoLinkRoom',runtimeIdentity:'actual loopback GET',version:actualVersion,dispatches,privateMode:'DENIED',grantPublic:'NOT_EXPOSED',wrongOwner:'DENIED',goalWrite:'DENIED',revocation:'PASS',productionDeployment:false,googleIdentity:'fixture',hostPairing:'fixture'}));
}finally{try{ws?.close(1000,'Test complete')}catch{}await mf?.dispose();rmSync(dir,{recursive:true,force:true});}
