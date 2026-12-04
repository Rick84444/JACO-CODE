import test from 'node:test';
import assert from 'node:assert/strict';
import {oauthConfig,createOAuthMcp} from './oauth-mcp.mjs';
const origin='https://relay.example.test', issuer='https://issuer.example.test';
const env={LINK_ENABLED:'1',MCP_OAUTH_ENABLED:'1',MCP_OAUTH_ISSUER:issuer,MCP_OAUTH_INTROSPECTION_URL:issuer+'/introspect',MCP_OAUTH_INTROSPECTION_ID:'test-resource',MCP_OAUTH_INTROSPECTION_SECRET:'test-only-placeholder',MCP_OAUTH_CLIENT_ID:'test-client',MCP_OAUTH_SUBJECT:'test-owner',MCP_OAUTH_GOOGLE_SUB:'paired-owner'};
const now=1800000000000;
const deviceId='device_123456789012345';
function setup({claims={},goals=false,vision=false,hosts=[{deviceId,online:true}],rpcResult={status:200,body:{success:true,product:'JACO',version:'1.0',releaseId:'test-release',secret:'must-not-return'}},fetchError=false}={}){
  const config=oauthConfig({...env,MCP_OAUTH_ALLOW_GOALS:goals?'1':'0',MCP_OAUTH_ALLOW_SCREEN:vision?'1':'0'},origin);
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

import {createHash} from 'node:crypto';
const visionCall={name:'jaco_laser_vision',arguments:{missionId:'mission-1'}};
const visionPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=','base64');
const visionEvidence={missionId:'mission-1',source:'canonical-mission-frame',sha256:createHash('sha256').update(visionPng).digest('hex'),at:new Date(now).toISOString(),sessionId:2,actionDispatched:false};
function visionBody(overrides={}){
  return {content:[{type:'image',mimeType:'image/png',data:visionPng.toString('base64')},{type:'text',text:JSON.stringify({...visionEvidence,...overrides})}]};
}
test('vision is discovered only when separately enabled and authorized',async()=>{
  for(const [vision,scope,allowed] of [[false,'jaco.read jaco.screen',false],[true,'jaco.read',false],[true,'jaco.read jaco.screen',true]]){
    const {handle,calls}=setup({vision,claims:{scope},rpcResult:{status:200,body:visionBody()}});
    const names=(await (await handle(req('tools/list'))).json()).result.tools.map(t=>t.name);
    assert.equal(names.includes('jaco_laser_vision'),allowed);
    const r=await handle(req('tools/call',visionCall));
    assert.equal(r.status,allowed?200:403);
    if(!allowed)assert.equal(calls.length,0);
    else{
      assert.equal(calls[1].rpc.path,'/jaco-mcp/laser-vision/mission-1');
      assert.equal(calls[1].rpc.method,'GET');assert.equal(calls[1].rpc.target,deviceId);
      assert.equal((await r.json()).result.content[0].data,visionPng.toString('base64'));
    }
  }
});
test('vision rejects malformed mission and forged, stale or oversized evidence',async()=>{
  const opt={vision:true,claims:{scope:'jaco.read jaco.screen'}};
  const {handle,calls}=setup(opt);
  const bad={...visionCall,arguments:{missionId:'../secret'}};
  assert.equal((await (await handle(req('tools/call',bad))).json()).error.code,-32602);
  assert.equal(calls.length,0);
  const oversized=visionBody();oversized.content[0].data='A'.repeat(300000);
  for(const body of [visionBody({missionId:'foreign'}),visionBody({sha256:'0'.repeat(64)}),visionBody({sessionId:0}),visionBody({at:'2000-01-01T00:00:00Z'}),oversized]){
    const h=setup({...opt,rpcResult:{status:200,body}}).handle;
    const r=await (await h(req('tools/call',visionCall))).json();
    assert.equal(r.result.isError,true);
    assert.equal(r.result.content.length,1);
    assert.equal(r.result.content[0].type,'text');
  }
});
