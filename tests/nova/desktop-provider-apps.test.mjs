import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DESKTOP_APPS,parseDesktopCommand,providerDesktopStatus} from '../../runtime/src/lib/workspaceActions.mjs';
test('each provider is a separate application with a canonical desktop command',()=>{
 for(const id of ['chatgpt','claude','gemini','codex']){
  assert.equal(DESKTOP_APPS[id].group,'Providers');
  assert.deepEqual(parseDesktopCommand('/desktop open '+id),{action:'open',app:id});
 }
});
test('ChatGPT plan and remote plugin link are distinct and never inferred from one another',()=>{
 const s=providerDesktopStatus('chatgpt',{plan:{success:true,connected:true,use:{enabled:false},models:[{id:'m'}]},link:{success:true,state:'NOT_PAIRED'}});
 assert.equal(s.account,'CONNECTED');assert.equal(s.active,false);assert.equal(s.relay,'NOT_PAIRED');assert.equal(s.verifiedAt,null);
 assert.equal(providerDesktopStatus('chatgpt').account,'UNKNOWN');
});
test('Gemini registered API does not imply OAuth and Claude CLI installation does not imply login',()=>{
 const s=providerDesktopStatus('gemini',{models:{success:true,providers:[{id:'gemini',credentialReady:true,availability:'ACTIVE',configuredModels:['g']}]},brains:{success:true,brains:[{id:'gemini',installed:false}]}});
 assert.equal(s.account,'API_AVAILABLE');assert.equal(s.cliLoggedIn,false);assert.deepEqual(s.models,[{id:'g',label:'g'}]);
 const c=providerDesktopStatus('claude',{models:{success:true,providers:[]},brains:{success:true,brains:[{id:'claude',installed:true,loggedIn:false}]}});
 assert.equal(c.account,'API_NOT_READY');assert.equal(c.cliInstalled,true);assert.equal(c.cliLoggedIn,false);
});
test('AUTH_REQUIRED relay shows the connect action, never a dead end',async()=>{
 const {linkContactState,dedupeProviders}=await import('../../runtime/src/lib/workspaceActions.mjs');
 const c=linkContactState({success:true,state:'AUTH_REQUIRED'});
 assert.equal(c.online,false);assert.equal(c.action,'connect');
 assert.match(c.message,/AUTH_REQUIRED/);assert.match(c.message,/Connect computer/);assert.match(linkContactState({success:true,state:'AUTH_REQUIRED'},'sv').message,/Koppla datorn/);
 const p=linkContactState({success:true,state:'AWAITING_ACCOUNT_APPROVAL',pairing:{code:'ABC123',approvalUrl:'https://jacocode.com/link/approve',expiresAt:null}});
 assert.equal(p.action,'approve');assert.equal(p.pairing.code,'ABC123');assert.equal(p.online,false);
 const on=linkContactState({success:true,state:'CONNECTED'});
 assert.equal(on.online,true);assert.equal(on.action,null);
 assert.equal(linkContactState(null).action,'connect');
 assert.equal(linkContactState({success:false,state:'CONNECTED'}).online,false);
 const rows=dedupeProviders([{name:'Remote Bridge',status:'READY'},{name:'Remote Bridge',status:'READY'},{id:'git',name:'Git'}]);
 assert.deepEqual(rows.map(r=>r.name),['Remote Bridge','Git']);
});

test('Codex is its own provider card and its CLI state is never inferred',()=>{
 assert.deepEqual(DESKTOP_APPS.codex.checks,['/api/aura/workbench/brains']);
 const missing=providerDesktopStatus('codex',{brains:{success:true,brains:[{id:'codex',installed:false,loggedIn:false,detail:'CLI_NOT_INSTALLED'}]}});
 assert.equal(missing.account,'CLI_NOT_INSTALLED');assert.equal(missing.cliInstalled,false);assert.deepEqual(missing.models,[]);
 const out=providerDesktopStatus('codex',{brains:{success:true,brains:[{id:'codex',installed:true,loggedIn:false,registered:false}]}});
 assert.equal(out.account,'CLI_NOT_SIGNED_IN');assert.equal(out.cliRegistered,false);
 const signed=providerDesktopStatus('codex',{brains:{success:true,brains:[{id:'codex',installed:true,loggedIn:true,registered:true}]}});
 assert.equal(signed.account,'CLI_SIGNED_IN');assert.equal(signed.cliLoggedIn,true);assert.deepEqual(signed.models,[]);
 assert.equal(providerDesktopStatus('codex').account,'UNKNOWN');
 assert.equal(providerDesktopStatus('codex',{brains:{success:false,brains:[{id:'codex',installed:true,loggedIn:true}]}}).account,'UNKNOWN');
});
test('stage gallery opens Codex through providerView with install and login actions',()=>{
 const stage=readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
 assert.equal(stage.split("['chatgpt','claude','gemini','codex']").length-1,2);
 assert.match(stage,/npm i -g @openai\/codex/);
 assert.match(stage,/\/api\/aura\/workbench\/brains\/codex\/login/);
 assert.match(stage,/Model access not verified/);
});
