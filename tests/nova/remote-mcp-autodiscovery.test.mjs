import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {defaultServers,StdioMcpHost,agentRefusal} from '../../runtime/src/server/mcp/stdioMcpHost.mjs';
import {automaticConnections} from '../../runtime/src/server/connected/automaticConnections.mjs';
import {mcpCatalog,resetMcpCatalog} from '../../agents/lib/mcp-tools.mjs';

test('canonical Remote Bridge auto-discovers authenticated tools and preserves access policy',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-remote-discovery-'));
  const keys=['JACO_REMOTE_BRIDGE_PORT','JACO_GATEWAY_TOKEN','GATEWAY_TOKEN','JACO_REMOTE_ALLOW_MUTATIONS','JACO_LITE','NODE_TLS_REJECT_UNAUTHORIZED'];
  const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  const names=['remote_status','remote_windows','remote_observe','remote_action'];
  const token='fixture-internal-gateway-token-123456';
  const calls=[];
  const server=createServer(async(req,res)=>{
    assert.equal(req.url,'/mcp');
    if(req.headers.authorization!=='Bearer '+token){res.writeHead(401);res.end();return;}
    let raw='';for await(const chunk of req)raw+=chunk;
    const msg=JSON.parse(raw);calls.push(msg.method);
    if(msg.id===undefined){res.writeHead(202);res.end();return;}
    let result={};
    if(msg.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'jaco-remote',version:'1'}};
    if(msg.method==='tools/list')result={tools:names.map(name=>({name,description:name,inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:name!=='remote_action'}}))};
    if(msg.method==='tools/call')result={content:[{type:'text',text:'fixture observation'}]};
    res.setHeader('content-type','application/json');res.end(JSON.stringify({jsonrpc:'2.0',id:msg.id,result}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();fs.rmSync(dir,{recursive:true,force:true});for(const k of keys){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}resetMcpCatalog({clearCooldowns:true});});
  process.env.JACO_REMOTE_BRIDGE_PORT=String(server.address().port);
  process.env.JACO_GATEWAY_TOKEN=token;
  delete process.env.JACO_REMOTE_ALLOW_MUTATIONS;
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.JACO_LITE='1';
  const host=new StdioMcpHost({configFile:path.join(dir,'servers.json'),repoRoot:dir,runtimeRoot:dir});
  t.after(()=>host.stopAll());
  const def=defaultServers({repoRoot:dir,runtimeRoot:dir}).remote;
  assert.equal(def.url,'http://127.0.0.1:'+server.address().port+'/mcp');
  assert.equal(def.agentAccess,'read');
  assert.equal(agentRefusal({...def,id:'remote'},{name:'remote_action',readOnly:false}), 'MCP_TOOL_NOT_READ_ONLY');
  const registry={providers:new Map(),ensureDefaults(){},list:()=>[],register(){},probe:async()=>({ok:false})};
  const manager=automaticConnections({registry,env:{JACO_LITE:'1'},mcpHost:{
    status:()=>host.status().filter(s=>s.id==='remote'),
    start:id=>host.start(id)
  }});
  await manager.refresh();
  assert.deepEqual(calls,['initialize','notifications/initialized','tools/list']);
  const row=host.status().find(s=>s.id==='remote');
  assert.equal(row.status,'READY');
  assert.deepEqual(row.tools.map(x=>x.name),names);
  assert.equal(row.tools.find(x=>x.name==='remote_action').agentAllowed,false);
  const observed=await host.call('remote','remote_status',{},{actor:'operator',readOnly:true});
  assert.equal(observed.content[0].text,'fixture observation');
  fs.writeFileSync(path.join(dir,'servers.json'),JSON.stringify({servers:{remote:{enabled:false}}}));
  assert.equal(host.status().some(s=>s.id==='remote'),false);
});

test('Aura starts a pending built-in HTTP bridge but not arbitrary remote MCP endpoints',async t=>{
  resetMcpCatalog({clearCooldowns:true});t.after(()=>resetMcpCatalog({clearCooldowns:true}));
  let started=false;const starts=[];
  const tool={name:'remote_status',description:'Status',readOnly:true,agentAllowed:true,inputSchema:{type:'object'}};
  const fetchImpl=async(url,init)=>{
    if(url.endsWith('/api/mcp/tools'))return Response.json({servers:[
      {id:'remote',builtIn:true,transport:'http',agentAccess:'read',status:started?'READY':'STOPPED',tools:started?[tool]:[]},
      {id:'external',transport:'http',agentAccess:'read',status:'STOPPED',tools:[]}
    ]});
    if(url.endsWith('/api/mcp/start')){starts.push(JSON.parse(init.body).server);started=true;return Response.json({success:true});}
    return Response.json({notes:{}});
  };
  const catalog=await mcpCatalog({runtimeUrl:'http://fixture',fetchImpl,discoveryWaitMs:200});
  assert.deepEqual(starts,['remote']);
  assert.ok(catalog.find(s=>s.server==='remote').tools[0].startsWith('remote_status'));
});
