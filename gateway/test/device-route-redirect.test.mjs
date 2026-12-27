import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const listen=server=>new Promise((resolve,reject)=>{
 server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port));
});
const close=server=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
const fakeToken='Bearer synthetic-device-token';
async function fixture(t) {
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-gateway-redirect-'));
 let redirectStatus=null;
 const received=[];
 const runtime=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  received.push({path:req.url,method:req.method,authorization:req.headers.authorization,body});
  if (req.url==='/redirected') return json(res,200,{success:true,redirected:true});
  if (redirectStatus!==null) {res.writeHead(redirectStatus,{location:'/redirected'});return res.end();}
  return json(res,200,{success:true,observed:true});
 });
 const runtimePort=await listen(runtime);
 t.after(()=>close(runtime));
 const reservation=createServer(),port=await listen(reservation);await close(reservation);
 // Do not inherit application credentials or real user state. Fence fetch to
 // this one synthetic local upstream, including startup health checks.
 const env=Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 Object.assign(env,{HOME:home,USERPROFILE:home,JACO_STATE_DIR:home,JACO_GATEWAY_PORT:String(port),JACO_GATEWAY_HOST:'127.0.0.1',JACO_GATEWAY_TOKEN:'synthetic-gateway-test-token-24',JACO_GATEWAY_ALLOW_MUTATIONS:'0',JACO_RUNTIME_URL:'http://127.0.0.1:'+runtimePort});
 const fence=`const real=globalThis.fetch;globalThis.fetch=(url,options)=>{const u=new URL(String(url));if(u.origin!==${JSON.stringify(env.JACO_RUNTIME_URL)})throw Error('TEST_NETWORK_DENIED');return real(url,options);};`;
 const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(fence),'gateway/src/chatgpt-nova-gateway.mjs'],{env,stdio:['ignore','pipe','pipe']});
 t.after(async()=>{if(child.exitCode===null){child.kill();await new Promise(resolve=>child.once('exit',resolve));}fs.rmSync(home,{recursive:true,force:true});});
 let stderr='';child.stderr.on('data',data=>{stderr+=data;});
 const base='http://127.0.0.1:'+port;
 let ready=false;
 for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{if((await fetch(base+'/health')).status){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}
 assert.ok(ready,'isolated gateway startup: '+stderr.slice(0,250));
 return {received,redirect:status=>{redirectStatus=status;},get:()=>fetch(base+'/v1/device/current',{headers:{authorization:fakeToken}}),
  post:()=>fetch(base+'/v1/device/missions/test-1/claim',{method:'POST',headers:{authorization:fakeToken,'content-type':'application/json'},body:JSON.stringify({owner:'synthetic'})})};
}
test('device current and claim preserve normal response, method and synthetic authorization',async t=>{
 const f=await fixture(t);
 for(const call of [f.get,f.post]){const r=await call();assert.equal(r.status,200);assert.deepEqual(await r.json(),{success:true,observed:true});}
 assert.deepEqual(f.received.map(x=>[x.path,x.method,x.authorization]),[
  ['/api/connected/device/current','GET',fakeToken],
  ['/api/connected/device/missions/test-1/claim','POST',fakeToken],
 ]);
 assert.deepEqual(JSON.parse(f.received[1].body),{owner:'synthetic'});
});
test('upstream 302 and 307 fail closed; no redirected second request or credential/body forwarding',async t=>{
 const f=await fixture(t);
 for(const code of [302,307]) for(const call of [f.get,f.post]){
  f.redirect(code);f.received.length=0;
  const r=await call();
  assert.equal(f.received.length,1,'must not follow upstream redirect');
  assert.equal(f.received[0].authorization,fakeToken);
  assert.notEqual(f.received[0].path,'/redirected');
  assert.equal(r.status,502);
  assert.deepEqual(await r.json(),{success:false,error:'HUB_RUNTIME_UNAVAILABLE'});
 }
});
