import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { createMcpGateway, TOOLS } from '../../site/jacocode.com/mcp-gateway.mjs';
import { LINK_PROTOCOL, makeLinkCapabilityAdvertisement, negotiateLinkCapabilities } from '../../site/jacocode.com/link-protocol.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';

const modern='current-dick-pc-01', previous='previous-pc-id-001', foreign='other-account-pc-1';
const activeSession=(deviceId,role='host')=>({
  role,deviceId,sessionId:deviceId+'-session',expiresAt:Date.now()+60_000,pending:[],
});
function relay(devices,enabled=true){
  const values = new Map(devices.map(id=>['device:'+id,{name:id}]));
  const storage = {
    get:async k=>values.get(k),put:async (k,v)=>values.set(k,v),
    list:async ({prefix})=>new Map([...values].filter(([key])=>key.startsWith(prefix))),
    transaction:async fn=>fn(storage),
  };
  const sockets=[];
  const ctx={storage,getWebSockets:()=>sockets};
  return {sockets,ctx,room:new JacoLinkRoom(ctx,enabled?{LINK_CAPABILITIES:'1'}:{})};
}
class LinkSocket extends EventEmitter {
  constructor(attachment){super();this.attachment=attachment;this.readyState=1;this.out=[];}
  deserializeAttachment(){return this.attachment;}
  serializeAttachment(value){this.attachment=structuredClone(value);}
  send(raw){this.out.push(JSON.parse(raw));}
  close(){this.readyState=3;}
}
const TOOLS_ORDER=TOOLS.filter(t=>t.scope!==null).map(t=>t.name).sort();
const list=async r=>(await(await r.fetch(new Request('https://internal/hosts'))).json()).hosts;

test('one signed-in account sees N and N-1 side by side without granting any new RPC',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-link-cap-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cloud=relay([modern,previous]), other=relay([foreign]);
  const hostFixture=(device,version)=>{
    const file=path.join(dir,device+'.json');
    fs.writeFileSync(file,JSON.stringify({hostToken:'x'.repeat(100),deviceId:device}));
    const socket=new LinkSocket(activeSession(device));
    cloud.sockets.push(socket);
    const originalSend=socket.send.bind(socket);
    socket.send=raw=>{originalSend(raw);void cloud.room.webSocketMessage(socket,raw);};
    const h=createJacoLinkHost({file,websocketFactory:()=>socket,
      capabilityVersion:version?()=>version:null});
    h.resume();socket.emit('open');t.after(()=>h.stop());
    return socket;
  };
  const n=hostFixture(modern,'0.24.0'), n1=hostFixture(previous,null);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(n.out.map(v=>v.type),['host_capabilities']);
  assert.deepEqual(n1.out,[]);
  const fresh=new JacoLinkRoom(cloud.ctx,{LINK_CAPABILITIES:'1'});
  const [a,b]=await list(fresh);
  assert.deepEqual(a.linkCapabilities,{state:'advertised',protocol:LINK_PROTOCOL,runtimeVersion:'0.24.0',
    capabilities:[{name:'runtime.identity',schema:1},{name:'gameboard.plan',schema:1}]});
  assert.deepEqual(b.linkCapabilities,{state:'legacy',protocol:LINK_PROTOCOL,runtimeVersion:null,
    capabilities:[{name:'runtime.identity',schema:1}]});
  assert.equal((await list(other.room)).some(h=>h.linkCapabilities),false);
  const bearer='fixture'.repeat(10);
  const gateway=createMcpGateway({origin:'https://jacocode.com',
    verify:async value=>value===bearer?{sub:'fixture-owner',scopes:['jaco.read'],expiresAt:Date.now()+60_000}:null,
    link:()=>({hosts:()=>list(fresh),call:()=>{throw new Error('compat metadata must not probe runtime');}})});
  const mcp=(method,params,authorized=true)=>gateway.handle(new Request('https://jacocode.com/mcp',{
    method:'POST',headers:{'content-type':'application/json',...(authorized?{authorization:'Bearer '+bearer}:{})},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
  }));
  const anonymous=await mcp('tools/call',{name:'jaco_account'},false);
  assert.equal(anonymous.status,401);
  assert.match(anonymous.headers.get('www-authenticate'),/Bearer resource_metadata=/);
  assert.equal((await anonymous.json()).error,'unauthorized');
  const report=(await(await mcp('tools/call',{name:'jaco_account',arguments:{}})).json()).result.structuredContent;
  assert.deepEqual(report.computers.map(row=>row.linkCapabilities.state),['advertised','legacy']);
  assert.equal((await(await mcp('tools/list',{})).json()).result.tools.some(row=>row.name==='terminal.exec'),false);
  assert.deepEqual((await(await mcp('tools/list',{})).json()).result.tools.map(row=>row.name).sort(),
    TOOLS_ORDER,'only the authorized tool catalog is advertised');
  // No RPC contract or authority changes when a client sends capability metadata.
  const phone=new LinkSocket(activeSession('browser','phone'));
  cloud.sockets.push(phone);
  await fresh.webSocketMessage(phone,JSON.stringify(makeLinkCapabilityAdvertisement('0.24.9')));
  assert.equal(phone.out.at(-1).error,'UNKNOWN_MESSAGE_TYPE');
  const sentBefore=n.out.length;
  await fresh.webSocketMessage(phone,JSON.stringify({type:'rpc',id:'opaque-request-1234',target:modern,method:'POST',path:'/api/terminal/exec',body:{}}));
  assert.equal(phone.out.at(-1).status,403);
  assert.equal(n.out.length,sentBefore);
  await fresh.webSocketMessage(phone,JSON.stringify({type:'rpc',id:'identity-request-1234',target:previous,method:'GET',path:'/api/runtime/identity'}));
  assert.equal(n1.out.at(-1).path,'/api/runtime/identity');
  // A reconnect has a new socket attachment; stale claims cannot cross it.
  cloud.sockets.splice(cloud.sockets.indexOf(n),1,new LinkSocket(activeSession(modern)));
  assert.equal((await list(fresh))[0].linkCapabilities.state,'legacy');
});

test('older/flag-off worker ignores additive host hello and keeps prior listings',async()=>{
  const cloud=relay([modern],false),socket=new LinkSocket(activeSession(modern));
  cloud.sockets.push(socket);
  await cloud.room.webSocketMessage(socket,JSON.stringify(makeLinkCapabilityAdvertisement('0.24.0')));
  assert.equal(socket.deserializeAttachment().linkCapabilities,undefined);
  assert.equal(Object.hasOwn((await list(cloud.room))[0],'linkCapabilities'),false);
  const phone=new LinkSocket(activeSession('browser','phone'));cloud.sockets.push(phone);
  await cloud.room.webSocketMessage(phone,JSON.stringify({type:'rpc',id:'identity-request-4321',target:modern,method:'GET',path:'/api/runtime/identity'}));
  assert.equal(socket.out.at(-1).path,'/api/runtime/identity');
});

test('negotiation intersects exact schemas; invalid and future declarations are not legacy fallback',()=>{
  const manifest=makeLinkCapabilityAdvertisement('0.24.1-rc.2');
  const actual=negotiateLinkCapabilities({...manifest,capabilities:[
    {name:'runtime.identity',schema:1},{name:'runtime.identity',schema:1},
    {name:'gameboard.plan',schema:2},{name:'terminal.exec',schema:1},
  ]});
  assert.deepEqual(actual.capabilities,[{name:'runtime.identity',schema:1}]);
  for(const incompatible of [{...manifest,protocol:'JACO-LINK/2'},{...manifest,manifestSchema:2},
    {...manifest,runtimeVersion:'arbitrary-long-non-version'},{...manifest,capabilities:Array(17).fill({name:'runtime.identity',schema:1})},null]){
    assert.deepEqual(negotiateLinkCapabilities(incompatible),{state:'unsupported',protocol:null,runtimeVersion:null,capabilities:[]});
  }
});
