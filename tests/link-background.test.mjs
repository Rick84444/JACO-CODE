import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {translator,toolWords} from '../site/jacocode.com/public/link/words.mjs';
const ui=fs.readFileSync(new URL('../site/jacocode.com/public/link/remote.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'') .split(/\ndocument\.querySelectorAll\('\[data-view\]'\)/)[0];
function fixture(approve=true) {
  const elements=new Map(), calls=[], messages=[], notices=[], views=[], classes=new Set(), listeners=new Map();
  let focused=null, mediaChanged;
  const media={matches:false,addEventListener(type,fn){assert.equal(type,'change');mediaChanged=fn;}};
  const $=key=>{if(!elements.has(key))elements.set(key,{value:'',disabled:false,hidden:false,
    addEventListener(type,fn){listeners.set(key+':'+type,fn);},focus(){focused=key;},
    classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);}}});return elements.get(key);};
  const ctx=vm.createContext({translator,toolWords,translatePage(){},renderMessage(){},renderChange(){},createWorkTerminal(){},createScreenTerminal:()=>({node:{},rows(){},computer(){}}),window:{addEventListener(){}},matchMedia:query=>{assert.equal(query,'(max-width: 520px)');return media;},requestAnimationFrame:fn=>fn(),navigator:{},document:{getElementById:$},URL,location:{href:'https://example.test/link/remote.html',protocol:'https:'},crypto:{randomUUID:()=> 'turn'},confirm:()=>approve,calls,messages,notices,views});
  vm.runInContext(ui+String.raw`
    selected='RTX';
    wsSend=(method,path,body)=>new Promise((resolve,reject)=>calls.push({method,path,body,resolve,reject}));
    let connected=true;
    canSend=()=>connected;workingLine=()=>({steps(){},end(rows){if(rows?.length)messages.push({role:'tools',content:rows.map(r=>r.name+':'+r.state).join()});}});setMode=()=>{};offerMission=()=>{};fitComposer=()=>{};showTalk=()=>{};refreshCore=async()=>{};
    el=(tag,css,value)=>({value,dataset:{},items:[],append(...nodes){this.items.push(...nodes);},setAttribute(){}});
    insertMessage=(role,content)=>{messages.push({role,content});return {append(){}};};
    selectView=view=>views.push(view);
    error=message=>notices.push(message);
    globalThis.ui={sendChat,startGoal,disconnect:()=>{connected=false},setHost:host=>{selected=host}};
  `,ctx);
  return {$,calls,messages,notices,views,ui:ctx.ui,classes,click:id=>listeners.get(id+':click')(),focused:()=>focused,resize:mobile=>{media.matches=mobile;mediaChanged();}};
}
test('mission admission leaves chat usable, does not submit duplicates or change views',async()=>{
  const f=fixture();
  f.$('question').value=f.$('goal').value='Build a local test preview';
  const mission=f.ui.startGoal();
  assert.equal(f.calls[0].path,'/api/aura/workbench/start-goal');
  f.$('question').value='Is the runtime healthy?';
  const chat=f.ui.sendChat();
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].body.interactionMode,'question');
  f.$('question').value='Another background goal';
  await f.ui.startGoal();
  assert.equal(f.calls.length,2);
  f.calls[1].resolve({reply:'Ready',toolReceipts:[{name:'health',ok:true}]});
  await chat;
  assert.ok(f.messages.some(x=>x.role==='tools'&&x.content==='health:ok'));
  f.calls[0].resolve({goal:{id:'g1'}});
  await mission;
  assert.equal(f.$('question').value,'Another background goal');
  assert.deepEqual(f.views,[]);
  assert.ok(f.messages.some(x=>x.content.includes('g1')));
});
test('a chat already waiting does not block explicit mission admission',async()=>{
  const f=fixture();
  f.$('question').value='Read status';
  const chat=f.ui.sendChat();
  f.$('question').value=f.$('goal').value='Start preview';
  const mission=f.ui.startGoal();
  assert.equal(f.calls.length,2);
  f.calls[1].resolve({goal:{id:'g2'}});await mission;
  f.calls[0].resolve({reply:'OK'});await chat;
});
test('cancelled confirmation never dispatches, and preserves text',async()=>{
  const f=fixture(false);
  f.$('question').value=f.$('goal').value='Start preview';
  await f.ui.startGoal();
  assert.equal(f.calls.length,0);
  assert.equal(f.$('question').value,'Start preview');
});

test('an old computer response is not attributed to the newly selected computer',async()=>{
  const f=fixture();
  f.$('question').value='Runtime status';
  const chat=f.ui.sendChat();
  f.ui.setHost('Laptop');
  f.calls[0].resolve({reply:'Old RTX response',toolReceipts:[{name:'health',ok:true}]});
  await chat;
  assert.ok(!f.messages.some(x=>x.content.includes('Old RTX')));
});
test('timeout must not resubmit a goal whose result is unknown',async()=>{
  const f=fixture();
  f.$('question').value='Background test';
  const mission=f.ui.startGoal();
  f.calls[0].reject(new Error('OUTCOME_UNKNOWN_CHECK_PC'));
  await mission;
  assert.equal(f.calls.length,1);
  assert.ok(f.notices.some(x=>x.includes('Check Work before sending')));
  assert.ok(!f.messages.some(x=>x.content.includes('Mission received')));
});
test('without a connected computer nothing is sent and the text stays in the box',async()=>{
  const f=fixture();
  f.ui.disconnect();
  f.$('question').value='Clean my desktop';
  await f.ui.sendChat();
  await f.ui.startGoal();
  assert.equal(f.calls.length,0);
  assert.equal(f.messages.length,0);
  assert.equal(f.$('question').value,'Clean my desktop');
  assert.ok(f.notices.every(x=>x.startsWith('Not sent')));
});

test('phone focus uses the existing draft and always exits when viewport becomes desktop',()=>{
  const f=fixture();
  f.$('question').value='Unsent draft';
  f.click('focusChat');
  assert.equal(f.classes.has('mobile-chat-expanded'),false);
  f.resize(true);
  f.click('focusChat');
  assert.equal(f.classes.has('mobile-chat-expanded'),true);
  assert.equal(f.focused(),'backFromChat');
  f.click('backFromChat');
  assert.equal(f.classes.has('mobile-chat-expanded'),false);
  assert.equal(f.focused(),'focusChat');
  f.click('focusChat');
  f.resize(false);
  assert.equal(f.classes.has('mobile-chat-expanded'),false);
  assert.equal(f.$('question').value,'Unsent draft');
  assert.equal(f.calls.length,0);
});