// Candidate composition of the existing native OAuth issuer, MCP resource server,
// canonical Link room and grant store. Wiring requires the existing Worker/room owners.
import {nativeOAuthConfig,createNativeOAuth} from '../../cloud/control/native-oauth.mjs';
import {createOAuthMcp} from '../../cloud/control/oauth-mcp.mjs';
import {durableOAuthGrantStore} from './oauth-grant-store.mjs';
import {accountRoom,boundedJson,createCloudflareOAuthLink} from './oauth-link-transport.mjs';
const ORIGIN='https://jacocode.com';
const GRANT_PATH='/oauth/grant-store';
const OPS=['issue','redeem','verify','revoke'];
const ROUTES=new Set(['/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource/mcp','/oauth/authorize','/oauth/token','/oauth/revoke','/mcp']);
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
function configuration(env){
 // Separate explicit gate. Never turn an existing private Link into a public relay.
 if(env?.CLOUDFLARE_NATIVE_OAUTH_ENABLED!=='1'||env?.LINK_ENABLED!=='1'||env?.VERIFY_GOOGLE_ID_TOKEN!=='1'||env?.MCP_OAUTH_NATIVE!=='1'||!env?.LINK_ROOMS||typeof env?.LINK_SIGNING_KEY!=='string'||env.LINK_SIGNING_KEY.length<32)return null;
 try{const c=nativeOAuthConfig(env,ORIGIN);return c&&c.goals===false?c:null;}catch{return null;}
}
function grantProxy(namespace,tenant){
 return Object.fromEntries(OPS.map(op=>[op,async args=>{
  if(args?.tenant!==tenant)throw Error('MCP_TENANT_DENIED');
  const response=await accountRoom(namespace,tenant).fetch('https://internal'+GRANT_PATH,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op,args}),signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('MCP_GRANT_STORE_UNAVAILABLE');
  const {value}=await boundedJson(response,4096);
  if(op==='issue'&&typeof value!=='boolean'||['redeem','verify'].includes(op)&&value!==null&&!Number.isSafeInteger(value)||op==='revoke'&&value!==null)throw Error('MCP_GRANT_STORE_INVALID');
  return value;
 }]));
}
// Call only from the existing JacoLinkRoom.fetch. Never route public HTTP here.
export async function handleCloudflareOAuthGrantRequest(ctx,env,request,{now=()=>Date.now()}={}){
 const u=new URL(request.url);if(u.pathname!==GRANT_PATH)return null;
 const config=configuration(env);
 if(!config||u.origin!=='https://internal'||u.search||request.method!=='POST'||(request.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='application/json')return json({error:'GRANT_ROUTE_DENIED'},403);
 const expected=env.LINK_ROOMS.idFromName('account:'+config.googleSub);
 if(String(ctx.id)!==String(expected))return json({error:'GRANT_ROOM_DENIED'},403);
 let body;try{body=await boundedJson(request,4096);}catch{return json({error:'GRANT_REQUEST_INVALID'},400);}
 if(!body||Object.keys(body).some(k=>!['op','args'].includes(k))||!OPS.includes(body.op)||body.args?.tenant!==config.googleSub)return json({error:'GRANT_REQUEST_INVALID'},400);
 try{
  const sec=()=>Math.floor(now()/1000);
  const store=durableOAuthGrantStore(ctx.storage,config.googleSub,{now:sec});
  if(body.op==='issue')await store.pruneExpired({at:sec(),limit:16});
  const args=body.op==='issue'?body.args:{...body.args,now:sec()};
  return json({value:(await store[body.op](args))??null});
 }catch{return json({error:'GRANT_STORE_UNAVAILABLE'},503);}
}
export function createCloudflareOAuthHandler({env,now=()=>Date.now(),fetchImpl=fetch,verifySession}){
 const config=configuration(env);
 if(!config)return async request=>ROUTES.has(new URL(request.url).pathname)?json({error:'MCP_NOT_CONFIGURED'},503):null;
 const native=createNativeOAuth({config,store:grantProxy(env.LINK_ROOMS,config.googleSub),now,fetchImpl,...(verifySession?{verifySession}:{})});
 const mcp=createOAuthMcp({config,link:createCloudflareOAuthLink({namespace:env.LINK_ROOMS,tenant:config.googleSub,now}),verifyToken:native.verify,now});
 return async request=>{
  const u=new URL(request.url);
  if(!ROUTES.has(u.pathname))return null;
  if(u.origin!==ORIGIN)return json({error:'ORIGIN_DENIED'},403);
  return u.pathname==='/mcp'||u.pathname==='/.well-known/oauth-protected-resource/mcp'?mcp(request):native.handle(request);
 };
}
