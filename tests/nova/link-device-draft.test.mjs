import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../../site/jacocode.com/public/link/remote.js',import.meta.url),'utf8');

function fixture(){
  const nodes=new Map();
  const $=id=>{if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',replaceChildren(){}});return nodes.get(id);};
  const composer={dataset:{mode:'ask'}};
  const noop=()=>{};
  const ctx=vm.createContext({$,document:{querySelector:()=>composer},selected:'pc-a',verifiedHost:'pc-a',identityError:'',desk:{reset:noop},clearPending:noop,resetReadViews:noop,runs:new Map(),chatRefreshGen:0,setMode:mode=>composer.dataset.mode=mode,fitComposer:noop,showTalk:noop,text:noop,t:s=>s,tel:{},drawCore:noop,socket:null,WebSocket:{OPEN:1},refreshIdentity:noop,deviceDrafts:new Map()});
  const body=source.slice(source.indexOf('function changeDevice(next)'),source.indexOf('async function refresh(view)'));
  vm.runInContext(body,ctx);
  return {change:ctx.changeDevice,question:$('question'),composer};
}
test('unsent message follows its original computer through an offline interval, not another computer',()=>{
  const f=fixture();
  f.question.value='Unsaved text'; f.composer.dataset.mode='mission';
  f.change(null); f.change('pc-b');
  assert.equal(f.question.value,'','never display one computer draft for another');
  f.question.value='Other device';
  f.change('pc-a');
  assert.equal(f.question.value,'Unsaved text');
  assert.equal(f.composer.dataset.mode,'mission');
  f.question.value=''; f.change('pc-b');
  assert.equal(f.question.value,'Other device');
  f.change('pc-a'); assert.equal(f.question.value,'','a sent or cleared draft must never reappear');
});

test('revoking PC A while switching to PC B removes only the revoked device draft',async()=>{
  let complete;
  const calls=[],changes=[],drafts=new Map([['pc-a',{value:'A draft'}],['pc-b',{value:'B draft'}]]);
  const handler=source.slice(source.indexOf("$('revoke').addEventListener"),source.indexOf("$('signout').addEventListener"));
  const ctx=vm.createContext({selected:'pc-a',preferred:'pc-a',deviceDrafts:drafts,confirm:()=>true,
    $:()=>({addEventListener(type,fn){assert.equal(type,'click');ctx.revoke=fn;}}),
    api:(path,options)=>{calls.push(JSON.parse(options.body).deviceId);return new Promise(resolve=>{complete=resolve;});},
    changeDevice:next=>{changes.push(next);ctx.selected=next;},error(){},getHosts:async()=>{}});
  vm.runInContext(handler,ctx);
  const pending=ctx.revoke();assert.deepEqual(calls,['pc-a']);
  ctx.selected='pc-b';ctx.preferred='pc-b';complete();await pending;
  assert.equal(drafts.has('pc-a'),false);
  assert.equal(drafts.get('pc-b').value,'B draft');
  assert.equal(ctx.selected,'pc-b');assert.equal(ctx.preferred,'pc-b');
  assert.deepEqual(changes,[]);
});
test('logout failure is visible and does not reload into a still-authenticated session',async()=>{
  let result={status:403,ok:false},reloads=0,closes=0,connectionAttempts=0,hostReads=0;
  const drafts=new Map([['pc-a',{value:'private draft'}]]),notices=[],visibility=new Map();
  const btn={disabled:false,addEventListener(type,fn){ctx.logout=fn;}};
  const ctx=vm.createContext({signingOut:false,hostRequest:0,online:true,preferred:'pc-a',selected:'pc-a',deviceDrafts:drafts,
    socket:{readyState:3,close(){closes++;}},reconnectTimer:1,clearTimeout(){},clearPending(){},changeDevice:next=>ctx.selected=next,
    $:()=>btn,fetch:async()=>result,api:async()=>{hostReads++;return {hosts:[]};},
    WebSocket:function(){connectionAttempts++;this.addEventListener=()=>{};},wsUrl:'wss://example.test',location:{reload(){reloads++;}},
    state(){},show:(name,value)=>visibility.set(name,value),error:message=>notices.push(message),t:s=>s,setMobileChatFocus(){}});
  const getHosts=source.slice(source.indexOf('async function getHosts()'),source.indexOf('async function refreshIdentity()'));
  const connect=source.slice(source.indexOf('function connect()'),source.indexOf('function card('));
  const logout=source.slice(source.indexOf("$('signout').addEventListener"),source.indexOf("$('retry').addEventListener"));
  vm.runInContext(getHosts+connect+logout,ctx);
  await ctx.logout();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reloads,0);assert.equal(drafts.size,0);assert.equal(btn.disabled,false);
  assert.ok(notices.some(message=>message.includes('403')));assert.equal(visibility.get('workspace'),false);
  ctx.connect();await ctx.getHosts();
  assert.equal(connectionAttempts,0);assert.equal(hostReads,0);
  result={status:204,ok:true};await ctx.logout();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reloads,1);assert.equal(closes,1,'closing the original socket is enough');
});
test('offline draft can be copied explicitly, for the intended device only, without sending or storing it',async()=>{
  const copied=[],notices=[];
  const btn={disabled:false};
  const ctx=vm.createContext({signingOut:false,selected:null,preferred:'pc-a',
    deviceDrafts:new Map([['pc-a',{value:'A draft'}],['pc-b',{value:'B draft'}]]),
    $:id=>id==='question'?{value:'Current B draft'}:btn,
    text:(el,value)=>notices.push(value),t:s=>s,
    navigator:{clipboard:{writeText:async value=>copied.push(value)}}});
  const begin=source.indexOf('function offlineDraft()'),end=source.indexOf('function renderLinkStart()',begin);
  assert.ok(begin>=0&&end>begin,'offline draft recovery is missing');
  vm.runInContext(source.slice(begin,end),ctx);
  assert.equal(ctx.offlineDraft(),'A draft');assert.deepEqual(copied,[]);
  await ctx.copyOfflineDraft();assert.deepEqual(copied,['A draft']);
  ctx.selected='pc-b';ctx.preferred='pc-a';
  assert.equal(ctx.offlineDraft(),'Current B draft');
  await ctx.copyOfflineDraft();assert.deepEqual(copied,['A draft','Current B draft']);
  ctx.signingOut=true;assert.equal(ctx.offlineDraft(),'');await ctx.copyOfflineDraft();
  assert.equal(copied.length,2);
});