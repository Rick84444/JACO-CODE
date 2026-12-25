import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync,verify as verifySignature} from 'node:crypto';
import * as x from '../../agents/lib/x402-seller.mjs';
const env={X402_PAY_TO:'0x'+'ab'.repeat(20),CDP_API_KEY_ID:'fixture',CDP_API_KEY_SECRET:'fixture',SKYFIRE_REPO_SCAN_PRICE_USD:'9'};
const payload = (e=env) => ({x402Version:2,accepted:x.paymentRequirements(e),payload:{signature:'0xfixture',authorization:{from:'0xbuyer'}}});

test('bounded x402 ingress rejects oversized/deep/array inputs before facilitator call',async()=>{
 const base=payload();let deep={value:'end'};for(let i=0;i<20;i++)deep={nested:deep};
 for(const value of [
  {...base,payload:{...base.payload,padding:'x'.repeat(17000)}},
  {...base,payload:{...base.payload,extra:Array(500).fill('fixture')}},
  {...base,payload:{...base.payload,deep}},
 ]){
  let called=0;const client={verify:async()=>{called++;return {isValid:false};},settle:async()=>{called++;return {success:false};}};
  const result=await x.verifyAndSettle(x.encodeHeader(value),{env,client});
  assert.equal(result.error,'X402_PAYMENT_MALFORMED');assert.equal(called,0);
 }
});

test('lockfile drops obsolete wrapper and contains no vulnerable Zod release',()=>{
 const lock=JSON.parse(readFileSync(new URL('../../package-lock.json',import.meta.url),'utf8'));
 assert.equal(lock.packages['node_modules/@coinbase/x402'],undefined);
 assert.equal(lock.packages['node_modules/@coinbase/cdp-sdk'].version,'1.65.0');
 const zods=Object.entries(lock.packages).filter(([name])=>/(^|\/)zod$/.test(name));
 assert.ok(zods.length>0);
 for(const [name,{version}] of zods){ const [a,b,c]=version.split('.').map(Number);assert.ok(a>4||a===4&&(b>6||b===6&&c>=6),name+' has outdated Zod '+version); }
});

for(const algorithm of ['ES256','EdDSA']){
 test(`real SDK ${algorithm} authenticates only the exact synthetic verify/settle operations`,async(t)=>{
  const {privateKey,publicKey}=algorithm==='ES256'?generateKeyPairSync('ec',{namedCurve:'prime256v1'}):generateKeyPairSync('ed25519');
  const jwk=privateKey.export({format:'jwk'});
  const key=algorithm==='ES256'?privateKey.export({type:'pkcs8',format:'pem'}):Buffer.concat([Buffer.from(jwk.d,'base64url'),Buffer.from(jwk.x,'base64url')]).toString('base64');
  const fixture={...env,CDP_API_KEY_ID:'00000000-0000-4000-8000-000000000001',CDP_API_KEY_SECRET:key};
  const payment=payload(fixture), calls=[], nonces=new Set();let reject=false;
  const oldFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=oldFetch});
  globalThis.fetch=async (input,init)=>{
   const req=new Request(input,init), url=new URL(req.url);
   assert.equal(url.origin,'https://api.cdp.coinbase.com');
   assert.equal(req.method,'POST');
   const operation=url.pathname.split('/').pop();
   assert.equal(url.pathname,`/platform/v2/x402/${operation}`);
   assert.ok(['verify','settle'].includes(operation));
   const [head,body,sig]=req.headers.get('authorization').replace(/^Bearer /,'').split('.');
   const protectedHeader=JSON.parse(Buffer.from(head,'base64url'));
   assert.equal(protectedHeader.alg,algorithm);
   assert.ok(protectedHeader.nonce&&!nonces.has(protectedHeader.nonce)); nonces.add(protectedHeader.nonce);
   assert.equal(verifySignature(algorithm==='ES256'?'sha256':null,Buffer.from(`${head}.${body}`),algorithm==='ES256'?{key:publicKey,dsaEncoding:'ieee-p1363'}:publicKey,Buffer.from(sig,'base64url')),true);
   const claims=JSON.parse(Buffer.from(body,'base64url'));
   assert.equal(claims.sub,fixture.CDP_API_KEY_ID);
   assert.deepEqual(claims.uris,[`POST ${url.host}${url.pathname}`]);
   assert.ok(claims.exp>Math.floor(Date.now()/1000)&&claims.exp-claims.nbf<=120);
   const request=await req.json();
   assert.deepEqual(request.paymentPayload,payment);
   assert.deepEqual(request.paymentRequirements,payment.accepted);
   calls.push(operation);
   return Response.json(operation==='verify'?(reject?{isValid:false,invalidReason:'synthetic-denied'}:{isValid:true,payer:'0xbuyer'}):{success:true,transaction:'synthetic-fixture',network:'eip155:8453',payer:'0xbuyer'});
  };
  const result=await x.verifyAndSettle(x.encodeHeader(payment),{env:fixture});
  assert.equal(result.ok,true);assert.deepEqual(calls,['verify','settle']);
  reject=true;const denied=await x.verifyAndSettle(x.encodeHeader(payment),{env:fixture});
  assert.equal(denied.error,'X402_INVALID:synthetic-denied');assert.deepEqual(calls,['verify','settle','verify']);
  await assert.rejects(x.facilitatorClient({...fixture,CDP_API_KEY_SECRET:''}),/X402_NOT_CONFIGURED/);
 });
}
