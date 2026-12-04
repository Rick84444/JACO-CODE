import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { handleLink, handleLinkHostSocket } from './link.mjs';

const origin='https://jacocode.com';
const account='owner@example.invalid';
const code='abcdefghijklmnopqrstuvwx';
const sign=(payload,secret)=>{
  const body=Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body+'.'+createHmac('sha256',secret).update(body).digest('base64url');
};
const secret='test-cookie-secret', deviceKey='test-signing-key';
const session=(email,sub='operator')=> 'jaco_session='+sign({sub,email,exp:Math.floor(Date.now()/1000)+3600},secret);
const call=(path,options={})=>new Request(origin+path,options);
const ns={idFromName:v=>v,get:id=>({fetch: async req=>new Response(JSON.stringify({id}))})};
const env={LINK_ENABLED:'private',LINK_OWNER_EMAIL:account,SESSION_SECRET:secret,LINK_SIGNING_KEY:deviceKey,LINK_PAIRINGS:ns,LINK_ROOMS:ns};
async function browser(path,options,bindings=env) {
 const req=call(path,options);return handleLink(req,bindings,new URL(req.url));
}
test('default remains disabled and a private pilot without an owner fails closed',async()=>{
 assert.equal((await browser('/link/v1/me',{}, {...env, LINK_ENABLED:'0'})).status,503);
 assert.deepEqual(await (await browser('/link/v1/me',{}, {...env, LINK_OWNER_EMAIL:undefined})).json(),{error:'LINK_NOT_CONFIGURED'});
});
test('unsigned and other-account sessions cannot enumerate or claim a host',async()=>{
 assert.equal((await browser('/link/v1/hosts')).status,401);
 for(const [path,method] of [['/link/v1/hosts','GET'],['/link/v1/claim','POST']]){
  const res=await browser(path,{method,headers:{cookie:session('other@example.invalid'),origin},...(method==='POST'?{body:JSON.stringify({code})}:{})});
  assert.equal(res.status,403);
  assert.deepEqual(await res.json(),{error:'LINK_ACCOUNT_NOT_ALLOWED'});
 }
});
test('verified owner is routed to its own account room and origin policy remains enforced',async()=>{
 const res=await browser('/link/v1/hosts',{headers:{cookie:session(account.toUpperCase())}});
 assert.deepEqual(await res.json(),{id:'account:operator'});
 const notCrossOrigin=await browser('/link/v1/claim',{method:'POST',headers:{cookie:session(account),origin:'https://other.invalid'},body:JSON.stringify({code})});
 assert.equal(notCrossOrigin.status,403);
 assert.deepEqual(await notCrossOrigin.json(),{error:'ORIGIN_DENIED'});
});
test('owner claim issues a ticket bound to this private pilot and old tickets are rejected',async()=>{
 let ticket;
 const capturing={idFromName:v=>v,get:()=>({fetch:async(url,options)=>{
   if (url.endsWith('/claim')) ticket=JSON.parse(options.body).token;
   return new Response('{}');
 }})};
 const current={...env,LINK_PAIRINGS:capturing};
 const approved=await browser('/link/v1/claim',{method:'POST',headers:{cookie:session(account),origin},body:JSON.stringify({code})},current);
 assert.equal(approved.status,200);
 const parts=ticket.split('.');
 const claims=JSON.parse(Buffer.from(parts[0],'base64url'));
 assert.equal(claims.sub,'operator');
 assert.equal(claims.pilot,createHash('sha256').update(account).digest('base64url'));
 const host=async(token,bindings=current)=>{
   const req=call('/link/ws?role=host',{headers:{upgrade:'websocket',authorization:'Bearer '+token}});
   return handleLinkHostSocket(req,bindings,new URL(req.url));
 };
 assert.equal((await host(ticket)).status,200);
 const {pilot,...legacy}=claims;
 assert.equal((await host(sign(legacy,deviceKey))).status,403);
 assert.equal((await host(ticket,{...current,LINK_OWNER_EMAIL:'replacement@example.invalid'})).status,403);
 assert.equal((await host('tampered')).status,401);
});
