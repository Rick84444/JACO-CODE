import test from 'node:test';
import assert from 'node:assert/strict';
import {createMcpGateway} from '../../site/jacocode.com/mcp-gateway.mjs';
const ticket='a'.repeat(48);
function client(provider,scopes=['jaco.tools']){
  const gateway=createMcpGateway({origin:'https://jacocode.com',link:{},verify:async()=>({sub:'rick',grant:'g',scopes}),ownerCard:provider});
  return async(method,params={})=>(await (await gateway.handle(new Request('https://jacocode.com/mcp',{method:'POST',headers:{authorization:'Bearer '+ticket,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}))).json());
}
const provider={open:async()=>({ticket,summary:'Demo • read',active:false}),decide:async()=>false};
test('no provider or scope means no card',async()=>{
  for(const send of [client(null),client(provider,[])]){
    assert.equal((await send('tools/list')).result.tools.some(t=>t.name==='jaco_owner_card'),false);
    assert.ok((await send('tools/call',{name:'jaco_owner_card'})).error);
  }
});
test('card keeps ticket outside model content and restricts decisions to UI',async()=>{
  const send=client(provider);
  const tools=(await send('tools/list')).result.tools;
  assert.deepEqual(tools.find(t=>t.name==='jaco_owner_decide')._meta.ui.visibility,['app']);
  const card=(await send('tools/call',{name:'jaco_owner_card'})).result;
  assert.equal(card._meta.ticket,ticket);
  assert.ok(!JSON.stringify(card.content).includes(ticket));
  const uri=(await send('resources/list')).result.resources[0].uri;
  assert.match((await send('resources/read',{uri})).result.contents[0].text,/Återkalla/);
});
test('no scope override, failed proof and replay rejected',async()=>{
  let n=0;
  const send=client({...provider,decide:async({subject,grant,decision,ticket:t})=>subject==='rick'&&grant==='g'&&decision==='approve'&&t===ticket&&++n===1});
  const call=args=>send('tools/call',{name:'jaco_owner_decide',arguments:args});
  const args={ticket,decision:'approve'};
  assert.ok((await call({...args,subject:'other'})).error);
  assert.ok((await call({...args,ticket:'b'.repeat(48)})).error);
  assert.ok((await call(args)).result);
  assert.ok((await call(args)).error);
});

import {createGrantStore} from '../../site/jacocode.com/oauth-grant-store.mjs';
import {selectedCard} from '../../site/jacocode.com/chat-owner-card.mjs';
test('selected card reuses only current selection, never approves and revokes once',async()=>{
  let row={screenViewIntent:{revision:crypto.randomUUID(),ownerBinding:'owner'}};
  const store=createGrantStore({transaction:fn=>fn({get:()=>row,put:(_,v)=>{row=v}})});
  const grant='a'.repeat(32), subject='owner', scope={grant,subject};
  const chosen={...row.screenViewIntent,deviceId:'demo',scope:'read',expiresAtMs:Date.now()+50000};
  const provider=selectedCard({...scope,chosen,withdraw:async revision=>!!await store.withdrawScreenViewIntent({id:grant,ownerBinding:subject,expectedRevision:revision})});
  const data=await provider.open(scope);
  assert.equal(data.active,true);
  const request={...scope,ticket:data.ticket,decision:'revoke'};
  assert.equal(await provider.decide({...request,decision:'approve'}),false);
  assert.equal(await provider.decide({...request,subject:'foreign'}),false);
  assert.equal(await provider.decide({...request,grant:'other'}),false);
  assert.equal(await provider.decide({...request,ticket:'b'.repeat(48)}),false);
  row.screenViewIntent.revision=crypto.randomUUID();
  assert.equal(await provider.decide(request),false);
  row.screenViewIntent.revision=chosen.revision;
  assert.equal(await provider.decide(request),true);
  assert.equal(await provider.decide(request),false);
});
