import test from 'node:test';
import assert from 'node:assert/strict';
import {oauthConfig,createOAuthMcp} from './oauth-mcp.mjs';
import {issuerDiscoveryUrls,checkIssuerMetadata,preflightIssuer} from './oauth-preflight.mjs';
const origin='https://relay.example.test', issuer='https://issuer.example.test';
const env={LINK_ENABLED:'1',MCP_OAUTH_ENABLED:'1',MCP_OAUTH_ISSUER:issuer,MCP_OAUTH_INTROSPECTION_URL:issuer+'/introspect',MCP_OAUTH_INTROSPECTION_ID:'test-resource',MCP_OAUTH_INTROSPECTION_SECRET:'test-only-placeholder',MCP_OAUTH_CLIENT_ID:'test-client',MCP_OAUTH_SUBJECT:'test-owner',MCP_OAUTH_GOOGLE_SUB:'paired-owner'};
const now=1800000000000;
const deviceId='device_123456789012345';
function setup({claims={},goals=false,hosts=[{deviceId,online:true}],rpcResult={status:200,body:{success:true,product:'JACO',version:'1.0',releaseId:'test-release',secret:'must-not-return'}},fetchError=false}={}){
  const config=oauthConfig({...env,MCP_OAUTH_ALLOW_GOALS:goals?'1':'0'},origin);
  const calls=[];
  const handle=createOAuthMcp({config,now:()=>now,fetchImpl:async(url,options)=>{
    assert.equal(url,issuer+'/introspect');assert.equal(options.redirect,'error');
    assert.equal(options.body.get('token'),'test-token');
    if(fetchError)throw Error('offline');
    return Response.json({active:true,iss:issuer,aud:origin+'/mcp',client_id:'test-client',sub:'test-owner',scope:'jaco.read jaco.goal',exp:now/1000+120,...claims});
  },link:{mcpHosts:async tenant=>{calls.push({tenant,kind:'hosts'});return hosts;},mcpRpc:async(tenant,rpc,expiresAt)=>{calls.push({tenant,rpc,expiresAt});return rpcResult;}}});
  return {handle,calls};
}
function req(method,params={},headers={},id=1){
  return new Request(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer test-token','content-type':'application/json','mcp-protocol-version':'2025-11-25',...headers},body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
}
const unpack=async r=>JSON.parse((await r.json()).result.content[0].text);
const goal={name:'jaco_aura_submit_goal',arguments:{goal:'Inspect status only',requestId:'review-request-123456'}};
test('disabled gateway cannot advertise MCP',async()=>{
  assert.equal(oauthConfig({},origin),null);
  const h=createOAuthMcp({config:null});
  assert.equal((await h(req('tools/list'))).status,503);
  assert.throws(()=>oauthConfig({...env,LINK_ENABLED:'0'},origin),/MCP_LINK_REQUIRED/);
  assert.throws(()=>oauthConfig({...env,MCP_OAUTH_INTROSPECTION_URL:'http://issuer.test'},origin),/HTTPS_REQUIRED/);
});
test('OAuth metadata and missing token challenge bind exact resource',async()=>{
  const {handle,calls}=setup();
  const r=await handle(new Request(origin+'/.well-known/oauth-protected-resource/mcp'));
  assert.equal((await r.json()).resource,origin+'/mcp');
  const denied=await handle(req('tools/list',{}, {authorization:''}));
  assert.equal(denied.status,401);assert.match(denied.headers.get('www-authenticate'),/resource_metadata=/);assert.equal(calls.length,0);
});
test('initial OAuth challenge requests only read scope even when goal capability is enabled',async()=>{
  for(const goals of [false,true]){
    const {handle,calls}=setup({goals,claims:{active:false}});
    const metadata=await (await handle(new Request(origin+'/.well-known/oauth-protected-resource/mcp'))).json();
    assert.deepEqual(metadata.scopes_supported,goals?['jaco.read','jaco.goal']:['jaco.read']);
    for(const authorization of ['', 'Bearer test-token']){
      const denied=await handle(req('tools/list',{}, {authorization}));
      assert.equal(denied.status,401);
      assert.equal(denied.headers.get('www-authenticate'),'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", error="invalid_token", scope="jaco.read"');
    }
    assert.equal(calls.length,0);
  }
});
for(const [name,claims] of Object.entries({inactive:{active:false},issuer:{iss:'https://wrong.test'},audience:{aud:'https://wrong.test/mcp'},owner:{sub:'foreign'},client:{client_id:'foreign'},expired:{exp:now/1000},future:{nbf:now/1000+1}})){
  test('reject '+name+' token before tenant access',async()=>{
    const {handle,calls}=setup({claims});assert.equal((await handle(req('tools/call',{name:'jaco_identity'}))).status,401);assert.equal(calls.length,0);
  });
}
test('introspection unavailable and read scope missing fail closed',async()=>{
  assert.equal((await setup({fetchError:true}).handle(req('tools/list'))).status,503);
  assert.equal((await setup({claims:{scope:'jaco.goal'}}).handle(req('tools/list'))).status,403);
});
test('foreign origin, unknown protocol, methods and unexpected args denied',async()=>{
  const {handle,calls}=setup();
  assert.equal((await handle(req('tools/list',{}, {origin:'https://evil.test'}))).status,403);
  assert.equal((await handle(req('tools/list',{}, {'mcp-protocol-version':'bad'}))).status,400);
  assert.equal((await (await handle(req('shell/run'))).json()).error.code,-32601);
  assert.equal((await (await handle(req('tools/call',{name:'jaco_identity',arguments:{tenant:'foreign'}}))).json()).error.code,-32602);
  assert.equal(calls.length,0);
});
test('handshake, discovery and goal double gate',async()=>{
  const {handle,calls}=setup();
  assert.equal((await (await handle(req('initialize',{protocolVersion:'2025-06-18'}))).json()).result.protocolVersion,'2025-06-18');
  assert.equal((await (await handle(req('tools/list'))).json()).result.tools.length,2);
  assert.equal((await handle(req('tools/call',goal))).status,403);
  const other=setup({goals:true,claims:{scope:'jaco.read'}});
  assert.equal((await other.handle(req('tools/call',goal))).status,403);
  assert.equal(calls.length+other.calls.length,0);
});
test('OAuth tool descriptors declare only enforced scopes and preserve goal gating',async()=>{
  for(const [goals,scope,count] of [[false,'jaco.read jaco.goal',2],[true,'jaco.read',2],[true,'jaco.read jaco.goal',3]]){
    const {handle,calls}=setup({goals,claims:{scope}});
    const listed=(await (await handle(req('tools/list'))).json()).result.tools;
    assert.equal(listed.length,count);
    for(const descriptor of listed){
      const expected=[{type:'oauth2',scopes:descriptor.name==='jaco_aura_submit_goal'?['jaco.read','jaco.goal']:['jaco.read']}];
      assert.deepEqual(descriptor.securitySchemes,expected);
      assert.deepEqual(descriptor._meta.securitySchemes,expected);
    }
    assert.equal(calls.length,0);
  }
});
test('identity uses pinned tenant and path, removes unapproved fields',async()=>{
  const {handle,calls}=setup();
  assert.deepEqual(await unpack(await handle(req('tools/call',{name:'jaco_identity'}))),{product:'JACO',version:'1.0',releaseId:'test-release',evidence:'HOST_SELF_REPORT'});
  assert.equal(calls[1].tenant,'paired-owner');assert.equal(calls[1].rpc.path,'/api/runtime/identity');assert.equal(calls[1].rpc.target,deviceId);
});
test('offline and ambiguous host never dispatch',async()=>{
  for(const hosts of [[],[{deviceId,online:true},{deviceId:'device_123456789012346',online:true}]]){
    const {handle,calls}=setup({hosts,goals:true});
    const result=await (await handle(req('tools/call',goal))).json();assert.equal(result.result.isError,true);assert.equal(calls.length,1);
  }
});
test('goal uses stable admission ID and does not claim execution',async()=>{
  const {handle,calls}=setup({goals:true,rpcResult:{status:200,body:{success:true,schema:'jaco.operator-goal/v1',goal:{id:'goal-1'}}}});
  const r=await unpack(await handle(req('tools/call',goal)));assert.deepEqual(r,{status:'ACCEPTED',goalId:'goal-1',missionId:null,execution:'NOT_VERIFIED'});
  await handle(req('tools/call',goal));assert.equal(calls[1].rpc.id,calls[3].rpc.id);
  assert.equal(calls[1].rpc.path,'/api/aura/workbench/start-goal');
  assert.deepEqual(calls[1].rpc.body,{goal:'Inspect status only',horizon:'short'});
});
test('reject secrets and unverifiable goal receipts',async()=>{
  const {handle,calls}=setup({goals:true,rpcResult:{status:200,body:{success:true}}});
  assert.equal((await (await handle(req('tools/call',{...goal,arguments:{...goal.arguments,goal:'password: fake-secret'}}))).json()).error.code,-32602);
  assert.equal(calls.length,0);
  const r=await unpack(await handle(req('tools/call',goal)));assert.equal(r.execution,'UNKNOWN_DO_NOT_RETRY');
});

const preflightConfig={issuer:'https://issuer.example.test/tenant',introspection:'https://issuer.example.test/introspect',clientAuthMethod:'none'};
const issuerMetadata={issuer:preflightConfig.issuer,authorization_endpoint:'https://issuer.example.test/authorize',token_endpoint:'https://issuer.example.test/token',introspection_endpoint:preflightConfig.introspection,code_challenge_methods_supported:['S256'],response_types_supported:['code'],grant_types_supported:['authorization_code'],token_endpoint_auth_methods_supported:['none'],scopes_supported:['jaco.read','jaco.goal']};
test('issuer preflight checks exact metadata, not live authorization',()=>{
  assert.deepEqual(checkIssuerMetadata(issuerMetadata,preflightConfig),{status:'METADATA_COMPATIBLE',codes:['LIVE_OAUTH_NOT_VERIFIED']});
  for(const [changes,code] of [
    [{issuer:'https://foreign.example.test'},'ISSUER_MISMATCH'],
    [{authorization_endpoint:'http://issuer.example.test/authorize'},'AUTHORIZATION_ENDPOINT_INVALID'],
    [{code_challenge_methods_supported:['plain']},'PKCE_S256_MISSING'],
    [{response_types_supported:['token']},'AUTHORIZATION_CODE_UNSUPPORTED'],
    [{grant_types_supported:['client_credentials']},'AUTHORIZATION_CODE_UNSUPPORTED'],
    [{token_endpoint_auth_methods_supported:['client_secret_basic']},'CLIENT_AUTH_METHOD_NOT_ADVERTISED'],
    [{introspection_endpoint:'https://foreign.example.test/introspect'},'INTROSPECTION_MISMATCH'],
    [{scopes_supported:['unrelated']},'REQUIRED_SCOPE_NOT_ADVERTISED']
  ]){
    const checked=checkIssuerMetadata({...issuerMetadata,...changes},preflightConfig);
    assert.equal(checked.status,'BLOCKED');assert.ok(checked.codes.includes(code));
  }
  assert.equal(checkIssuerMetadata({...issuerMetadata,introspection_endpoint:undefined},preflightConfig).status,'UNVERIFIED');
  assert.equal(checkIssuerMetadata({...issuerMetadata,scopes_supported:['jaco.read']},{...preflightConfig,goals:true}).status,'BLOCKED');
});
test('issuer discovery respects path and uses credential-free GET, then OIDC fallback only on 404',async()=>{
  const urls=['https://issuer.example.test/.well-known/oauth-authorization-server/tenant','https://issuer.example.test/tenant/.well-known/openid-configuration'];
  assert.deepEqual(issuerDiscoveryUrls(preflightConfig.issuer),urls);
  const observed=[];
  const report=await preflightIssuer(preflightConfig,{fetchImpl:async(url,options)=>{
    observed.push(url);assert.equal(options.method,'GET');assert.equal(options.redirect,'error');
    assert.deepEqual(options.headers,{accept:'application/json'});
    return observed.length===1?new Response(null,{status:404}):Response.json(issuerMetadata);
  }});
  assert.deepEqual(observed,urls);assert.equal(report.status,'METADATA_COMPATIBLE');
});
test('issuer discovery rejects malformed, oversized and mismatched metadata without fallback or leaking errors',async()=>{
  for(const [body,expected] of [
    ['not json','DISCOVERY_JSON_INVALID'],
    ['x'.repeat(65537),'DISCOVERY_JSON_INVALID'],
    [JSON.stringify({...issuerMetadata,issuer:'https://foreign.example.test'}),'ISSUER_MISMATCH']
  ]){
    let calls=0;
    const r=await preflightIssuer(preflightConfig,{fetchImpl:async()=>{calls++;return new Response(body);}});
    assert.deepEqual(r,{status:'BLOCKED',codes:[expected]});assert.equal(calls,1);
  }
  const offline=await preflightIssuer(preflightConfig,{fetchImpl:async()=>{throw Error('sensitive upstream message');}});
  assert.deepEqual(offline,{status:'UNVERIFIED',codes:['DISCOVERY_UNAVAILABLE']});
  const invalid=await preflightIssuer({...preflightConfig,issuer:'http://issuer.example.test'},{fetchImpl:async()=>{assert.fail('must not fetch');}});
  assert.deepEqual(invalid,{status:'BLOCKED',codes:['CONFIGURATION_INVALID']});
});

test('RFC8414 default token authentication is Basic only when omitted',()=>{
  const metadata={...issuerMetadata,token_endpoint_auth_methods_supported:undefined};
  const basic={...preflightConfig,clientAuthMethod:'client_secret_basic'};
  assert.equal(checkIssuerMetadata(metadata,basic).status,'METADATA_COMPATIBLE');
  assert.equal(checkIssuerMetadata(metadata,preflightConfig).status,'BLOCKED');
  for(const methods of [null,[],['none'],'client_secret_basic']){
    assert.ok(checkIssuerMetadata({...metadata,token_endpoint_auth_methods_supported:methods},basic).codes.includes('CLIENT_AUTH_METHOD_NOT_ADVERTISED'));
  }
});
test('introspection authentication metadata matches gateway Basic independently of token endpoint auth',()=>{
  for(const methods of [undefined,['client_secret_basic'],['private_key_jwt','client_secret_basic']]){
    assert.equal(checkIssuerMetadata({...issuerMetadata,introspection_endpoint_auth_methods_supported:methods},preflightConfig).status,'METADATA_COMPATIBLE');
  }
  for(const methods of [['private_key_jwt'],['none'],[],null,'client_secret_basic']){
    assert.deepEqual(checkIssuerMetadata({...issuerMetadata,introspection_endpoint_auth_methods_supported:methods},preflightConfig),{status:'BLOCKED',codes:['INTROSPECTION_AUTH_METHOD_UNSUPPORTED']});
  }
});
