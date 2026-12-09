import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createNativeOAuth,nativeOAuthConfig} from './native-oauth.mjs';
import {createOAuthMcp} from './oauth-mcp.mjs';
import {safeAuthReturn} from '../../site/jacocode.com/auth.mjs';
const origin='https://relay.example.test',client='https://chatgpt.com/oauth/client.json',redirect='https://chatgpt.com/connector_platform_oauth_redirect';
const config=nativeOAuthConfig({MCP_OAUTH_NATIVE:'1',LINK_ENABLED:'1',MCP_OAUTH_GOOGLE_SUB:'fixture-owner',SESSION_SECRET:'fixture-only-not-a-real-credential-0000000000'},origin);
const verifier='a'.repeat(43),challenge=createHash('sha256').update(verifier).digest('base64url');
function fixture(){
 let time=1800000000000,owner='fixture-owner',grants=new Map(),tokens=new Map();
 const store={async issue(g){if(grants.has(g.id))return false;grants.set(g.id,g);return true;},async redeem(q){const g=[...grants.values()].find(x=>x.codeHash===q.codeHash&&x.challenge===q.challenge&&x.tenant===q.tenant&&x.codeExpiresAt>q.now&&!x.used);if(!g)return null;g.used=true;const exp=Math.min(q.expiresAt,g.sessionExpiresAt);tokens.set(q.tokenHash,{tenant:q.tenant,exp});return exp;},async verify(q){const t=tokens.get(q.tokenHash);return t?.tenant===q.tenant&&t.exp>q.now?t.exp:null;},async revoke(q){tokens.delete(q.tokenHash);}};
 const native=createNativeOAuth({config,store,now:()=>time,verifySession:async()=>owner?{sub:owner,expiresAt:time+3600000}:null,fetchImpl:async url=>{assert.equal(url,client);return Response.json({client_id:client,redirect_uris:[redirect],token_endpoint_auth_methods_supported:['none']});}});
 const get=(path,headers={})=>native.handle(new Request(origin+path,{headers}));
 const post=(path,params,headers={})=>native.handle(new Request(origin+path,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(params)}));
 const authorize=()=>get('/oauth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:'code',resource:origin+'/mcp',scope:'jaco.read',code_challenge_method:'S256',code_challenge:challenge,state:'fixture-state'}));
 async function consent(){const a=await authorize();assert.equal(a.status,303);const cookie=a.headers.get('set-cookie').split(';')[0];const r=await get('/oauth/authorize?resume=1',{cookie});assert.equal(r.status,200);const csrf=(await r.text()).match(/name="csrf" value="([^"]+)"/)[1];return {cookie,csrf};}
 const approve=({cookie,csrf})=>post('/oauth/authorize',{csrf,decision:'allow'},{cookie,origin});
 const token=(code,v=verifier,extra={})=>post('/oauth/token',{client_id:client,redirect_uri:redirect,resource:origin+'/mcp',grant_type:'authorization_code',code,code_verifier:v,...extra});
 return {native,get,post,authorize,consent,approve,token,setOwner:v=>owner=v,advance:n=>time+=n};
}
test('native issuer metadata and safe Google return are exact',async()=>{
 const f=fixture(),m=await (await f.get('/.well-known/oauth-authorization-server')).json();
 assert.equal(m.issuer,origin);assert.deepEqual(m.code_challenge_methods_supported,['S256']);assert.equal(m.client_id_metadata_document_supported,true);
 assert.equal(safeAuthReturn('/oauth/authorize?resume=1'),'/');
 assert.equal(safeAuthReturn('/oauth/authorize?resume=1',true),'/oauth/authorize?resume=1');
 assert.equal(safeAuthReturn('/oauth/authorize?resume=1&next=https://evil.test',true),'/');
 assert.throws(()=>nativeOAuthConfig({MCP_OAUTH_NATIVE:'1',LINK_ENABLED:'1'},origin),/CONFIGURATION_REQUIRED/);
});
test('Google owner + explicit consent + PKCE produces read-only MCP identity; replay/revoke rejected',async()=>{
 const f=fixture(),c=await f.consent(),approved=await f.approve(c),u=new URL(approved.headers.get('location'));
 assert.equal(u.origin,'https://chatgpt.com');assert.equal(u.searchParams.get('iss'),origin);assert.equal(u.searchParams.get('state'),'fixture-state');
 const code=u.searchParams.get('code');assert.equal((await f.approve(c)).status,400);
 assert.equal((await f.token(code,'b'.repeat(43))).status,400);
 assert.equal((await f.token(code,verifier,{resource:'https://other.test/mcp'})).status,400);
 const tr=await f.token(code);assert.equal(tr.status,200);const t=await tr.json();
 assert.equal(t.scope,'jaco.read');assert.equal(t.expires_in,900);assert.equal((await f.token(code)).status,400);
 const mcp=createOAuthMcp({config,link:{mcpHosts:async()=>[{deviceId:'abcdefghijklmnopqrst',online:true}],mcpRpc:async()=>({status:200,body:{success:true,product:'JACO',version:'0.23.1'}})},verifyToken:f.native.verify,now:()=>1800000000000});
 const rpc=async(method,params)=>mcp(new Request(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+t.access_token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}));
 const listed=await (await rpc('tools/list',{})).json();assert.deepEqual(listed.result.tools.map(x=>x.name),['jaco_connection_status','jaco_identity']);
 const identity=await (await rpc('tools/call',{name:'jaco_identity',arguments:{}})).json();assert.equal(JSON.parse(identity.result.content[0].text).product,'JACO');
 assert.equal((await rpc('tools/call',{name:'jaco_aura_submit_goal',arguments:{}})).status,403);
 assert.equal((await f.post('/oauth/revoke',{client_id:client,token:t.access_token})).status,200);assert.equal(await f.native.verify(t.access_token),null);
 assert.equal((await rpc('tools/list',{})).status,401);
});
test('wrong Google owner, missing session, CSRF, expired consent and bad redirect cannot issue grants',async()=>{
 const f=fixture(),c=await f.consent();
 assert.equal((await f.post('/oauth/authorize',{csrf:c.csrf,decision:'allow'},{cookie:c.cookie,origin:'https://evil.test'})).status,403);
 assert.equal((await f.approve({...c,csrf:'z'.repeat(43)})).status,403);
 f.setOwner('different-owner');assert.equal((await f.approve(c)).status,403);
 f.setOwner(null);assert.equal((await f.get('/oauth/authorize?resume=1',{cookie:c.cookie})).status,303);
 f.setOwner('fixture-owner');f.advance(601000);assert.equal((await f.approve(c)).status,403);
 assert.equal((await f.get('/oauth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:'https://evil.test'}))).status,400);
});
test('expired access token cannot be verified',async()=>{const f=fixture();const r=await f.approve(await f.consent());const t=await (await f.token(new URL(r.headers.get('location')).searchParams.get('code'))).json();f.advance(901000);assert.equal(await f.native.verify(t.access_token),null);});
