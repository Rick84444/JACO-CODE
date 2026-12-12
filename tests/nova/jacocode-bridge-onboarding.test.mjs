import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {probeBridge} from '../../site/jacocode.com/public/mcp-onboarding.mjs';
import worker from '../../site/jacocode.com/worker.mjs';
const origin='https://jacocode.com',resource=origin+'/mcp',protectedUrl=origin+'/.well-known/oauth-protected-resource/mcp',issuerUrl=origin+'/.well-known/oauth-authorization-server';
const noAccess={get:()=>{throw Error('unexpected account access');},idFromName:()=>{throw Error('unexpected account access');}};
const env={LINK_ENABLED:'private',LINK_OWNER_EMAIL:'owner@example.invalid',MCP_ENABLED:'1',SESSION_SECRET:'fixture-session',LINK_SIGNING_KEY:'fixture-signing-key-that-is-long-enough',LINK_ROOMS:noAccess,LINK_PAIRINGS:noAccess,ASSETS:noAccess};
const responseAt=(r,url)=>{Object.defineProperty(r,'url',{value:url});return r;};
const existing=async(url,options)=>{
 assert.equal(options.method,'GET');assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');assert.ok(!options.headers.authorization);
 assert.ok([protectedUrl,issuerUrl,resource].includes(url));
 return responseAt(await worker.fetch(new Request(url,{method:'GET'}),env),url);
};
test('real existing issuer/resource metadata is recognized without authentication or dispatch',async()=>{
 const seen=[];const v=await probeBridge(async(u,o)=>{seen.push(u);return existing(u,o);});
 assert.deepEqual(seen,[protectedUrl,issuerUrl,resource]);assert.deepEqual(v,{state:'PROTOCOL_OBSERVED',accountAuthorized:false,clientCompatibilityVerified:false,installationEnabled:false});
});
test('404/503 are unavailable and never probe a downstream endpoint',async()=>{
 for(const status of [404,503]){let n=0;const v=await probeBridge(async(u)=>{n++;return responseAt(new Response(null,{status}),u);});assert.equal(n,1);assert.equal(v.state,'UNAVAILABLE');assert.equal(v.installationEnabled,false);}
});
test('untrusted issuer, extra scope, wrong URL and oversized metadata fail closed',async()=>{
 const p={resource,authorization_servers:[origin],scopes_supported:['jaco.read','jaco.tools','jaco.goal'],bearer_methods_supported:['header']};
 for(const [doc,url] of [[{...p,authorization_servers:['https://evil.example']},protectedUrl],[{...p,scopes_supported:['jaco.read','jaco.shell']},protectedUrl],[p,'https://evil.example/metadata'],[{...p,padding:'x'.repeat(17000)},protectedUrl]]){
  const v=await probeBridge(async()=>responseAt(Response.json(doc),url));assert.equal(v.state,'UNVERIFIED');assert.equal(v.installationEnabled,false);
 }
});
test('anonymous success or absent challenge cannot masquerade as authorized MCP',async()=>{
 for(const r of [Response.json({ok:true}),new Response(null,{status:401}),new Response(null,{status:401,headers:{'www-authenticate':'Bearer resource_metadata="https://evil.example/"'}})]){
  const v=await probeBridge(async(u,o)=>u===resource?responseAt(r,u):existing(u,o));assert.equal(v.state,'UNVERIFIED');assert.equal(v.installationEnabled,false);
 }
});
test('invalid content type or missing PKCE metadata cannot enable installation',async()=>{
 const v=await probeBridge(async(u,o)=>u===issuerUrl?responseAt(Response.json({issuer:origin}),u):existing(u,o));assert.equal(v.state,'UNVERIFIED');
 const bad=await probeBridge(async u=>responseAt(new Response('<html>login</html>',{headers:{'content-type':'text/html'}}),u));assert.equal(bad.state,'UNVERIFIED');
});
test('existing public page uses one same-origin module and truthful platform setup links',()=>{
 const html=readFileSync(new URL('../../site/jacocode.com/public/agents.html',import.meta.url),'utf8');
 for(const name of ['ChatGPT','Claude / Claude Code','VS Code / Copilot'])assert.ok(html.includes(name));
 assert.match(html,/id="mcp-bridge-status" role="status" aria-live="polite"/);assert.match(html,/src="\/mcp-onboarding\.mjs"/);assert.match(html,/href="\/link\/assistants\.html"/);assert.match(html,/This is a private preview/);
 assert.doesNotMatch(html,/vscode:mcp\/install|cursor\.com\/install-mcp|jaco-strategic-memory/);
});
