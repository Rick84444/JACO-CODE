import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverJacoCode} from '../../runtime/tools/jaco-public-api-discovery.mjs';
const origin='https://jacocode.com';
const catalog={schemaVersion:'1.0',schemaType:'JACO service discovery catalog (not an A2A Agent Card)',provider:{name:'JACOcode',url:origin+'/'},services:[{id:'responsive-web-development',name:'Website development',status:'quote_required',privateField:'must-not-return'}]};
const fixture=doc=>async url=>({url,content:url.endsWith('/agent-services.json')?JSON.stringify(doc):'document',truncated:false});
test('public discovery returns only bounded public catalog metadata, never execution proof',async()=>{
 const seen=[];const r=await discoverJacoCode({fetchFn:async url=>{seen.push(url);return fixture(catalog)(url);}});
 assert.equal(r.state,'CATALOG_OBSERVED');assert.deepEqual(r.services,[{id:'responsive-web-development',name:'Website development',status:'quote_required'}]);
 assert.equal(r.executionVerified,false);assert.equal(r.registrationVerified,false);assert.equal(r.credentials,'NOT_ACQUIRED');assert.equal(seen.length,5);assert.ok(seen.every(s=>new URL(s).origin===origin&&!new URL(s).search));assert.ok(!JSON.stringify(r).includes('must-not-return'));
});
test('missing catalog is not replaced with stale or local offers',async()=>{
 const r=await discoverJacoCode({fetchFn:async url=>{if(url.endsWith('/agent-services.json'))throw Error('FETCH_HTTP_404');return fixture(catalog)(url);}});
 assert.equal(r.state,'NOT_FOUND');assert.equal(r.probes[0].httpStatus,404);assert.deepEqual(r.services,[]);assert.equal(r.executionVerified,false);
});
test('wrong provider, malformed or unsupported data never becomes a catalog',async()=>{
 for(const bad of [{...catalog,provider:{name:'Other',url:origin+'/'}},{...catalog,schemaVersion:'9'},{...catalog,services:[...catalog.services,...catalog.services]},{...catalog,services:[{...catalog.services[0],status:'live'}]},{...catalog,services:[{...catalog.services[0],id:'https://bad.test'}]}]){
  const r=await discoverJacoCode({fetchFn:fixture(bad)});assert.equal(r.state,'INVALID_CATALOG');assert.deepEqual(r.services,[]);
 }
 const malformed=await discoverJacoCode({fetchFn:async url=>({url,content:'<html>not json</html>'})});assert.equal(malformed.state,'INVALID_CATALOG');
});
test('redirected and truncated catalog metadata is rejected, errors do not echo private content',async()=>{
 for(const patch of [{url:'https://other.example/agent-services.json'},{truncated:true}]){
  const r=await discoverJacoCode({fetchFn:async url=>({...await fixture(catalog)(url),...patch})});assert.equal(r.state,'UNVERIFIED_RESPONSE');assert.deepEqual(r.services,[]);
 }
 const r=await discoverJacoCode({fetchFn:async()=>{throw Error('synthetic-secret');}});assert.equal(r.state,'UNAVAILABLE');assert.ok(!JSON.stringify(r).includes('synthetic-secret'));
});

test('catalog size boundary is explicit; a 101st entry never silently truncates the catalog',async()=>{
 const entries=Array.from({length:100},(_,i)=>({id:'service-'+i,name:'Service '+i,status:'quote_required'}));
 const full=await discoverJacoCode({fetchFn:fixture({...catalog,services:entries})});assert.equal(full.state,'CATALOG_OBSERVED');assert.equal(full.services.length,100);
 const tooLarge=await discoverJacoCode({fetchFn:fixture({...catalog,services:[...entries,{id:'extra',name:'Extra',status:'quote_required'}]})});assert.equal(tooLarge.state,'INVALID_CATALOG');assert.deepEqual(tooLarge.services,[]);
});
test('existing Connect stdio server advertises read-only discovery and rejects caller URLs offline',async()=>{
 const {spawnSync}=await import('node:child_process');const fs=await import('node:fs');const os=await import('node:os');const path=await import('node:path');const {fileURLToPath}=await import('node:url');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-discovery-test-'));
 try{
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['systemroot','windir','path','pathext','temp','tmp','comspec','systemdrive','os'].includes(k.toLowerCase())));env.JACO_STATE_DIR=dir;env.JACO_WORKSPACE_ROOT=dir;
 const input=[{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},{jsonrpc:'2.0',id:2,method:'tools/list'},{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'discover_jacocode',arguments:{url:'https://example.com'}}}].map(m=>JSON.stringify(m)).join('\n')+'\n';
 const child=spawnSync(process.execPath,[fileURLToPath(new URL('../../runtime/tools/jaco-connect-mcp.mjs',import.meta.url))],{input,encoding:'utf8',timeout:10000,cwd:dir,env});assert.equal(child.status,0,child.stderr);const replies=child.stdout.trim().split(/\r?\n/).map(x=>JSON.parse(x));const t=replies.find(x=>x.id===2).result.tools.find(x=>x.name==='discover_jacocode');assert.equal(t.annotations.readOnlyHint,true);assert.equal(t.inputSchema.additionalProperties,false);assert.equal(replies.find(x=>x.id===3).result.isError,true);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
