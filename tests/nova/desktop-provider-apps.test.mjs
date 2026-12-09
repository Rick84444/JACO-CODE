import test from 'node:test';
import assert from 'node:assert/strict';
import {DESKTOP_APPS,parseDesktopCommand,providerDesktopStatus} from '../../runtime/src/lib/workspaceActions.mjs';
test('each provider is a separate application with a canonical desktop command',()=>{
 for(const id of ['chatgpt','claude','gemini']){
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
