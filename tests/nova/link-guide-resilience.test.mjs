import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
// Independent frozen DOM/fetch contract; no real user, network, login or provider.
import fs from'node:fs/promises';import path from'node:path';import vm from'node:vm';import{pathToFileURL}from'node:url';
export const STEPS=['signin','install','approve','chat'];
export const IDs=[...STEPS.flatMap(k=>['step-'+k,'mark-'+k]),'approve','approve-text','line-computer','line-chat','node-computer','node-chat','node-jaco','link','ready','notice','installed','start-desktop','download','send-page','start-note','desktop-status','publisher-note','copy-prompt','prompt','download-text','done-text'];
const wait=()=>new Promise(r=>setImmediate(r));
export function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject};}
export const response=(value,status=200)=>({ok:status>=200&&status<300,status,json:async()=>value});
export async function makeHarness(filename,{language='sv-SE',platform='Win32',share=false,clipboard=true}={}){
 const full=path.resolve(filename),source=await fs.readFile(full,'utf8'),state=await import(pathToFileURL(path.join(path.dirname(full),'guide-state.mjs')).href);
 const docEvents={},events={},requests=[],replies={},clipboardValues=[],shares=[],elements=new Map();const get=id=>{if(!elements.has(id))elements.set(id,{id,textContent:id==='prompt'?'JACO prompt':'',dataset:{},hidden:id==='send-page'||id==='notice'||id==='ready',className:'',firstElementChild:{open:false},attributes:{},setAttribute(k,v){this.attributes[k]=v},addEventListener(k,v){(events[id]??={})[k]=v}});return elements.get(id);};IDs.forEach(get);
 const document={documentElement:{lang:'en'},title:'Get started',getElementById:get,querySelectorAll:()=>[],addEventListener(k,v){docEvents[k]=v;}};
 const navigator={language,platform,clipboard:{async writeText(t){if(!clipboard)throw Error('clipboard');clipboardValues.push(t);}},...(share?{share:async v=>{shares.push(v)}}:{})};
 const fetch=async(url,options)=>{requests.push({url,method:options?.method??'GET',cache:options?.cache,credentials:options?.credentials});const q=replies[url];if(!q?.length)throw Error('no scripted reply: '+url);const v=q.shift();if(v instanceof Error)throw v;return await v;};
 const rewritten=source.replace(/^\s*import\s*\{\s*STEPS\s*,\s*guideState\s*\}\s*from\s*['"]\.\/guide-state\.mjs['"]\s*;?/m,'');
 if(rewritten===source)throw Error('guide module import not compatible with frozen harness');
 const context=vm.createContext({document,navigator,location:{origin:'https://synthetic.invalid'},fetch,AbortSignal,console,STEPS:state.STEPS,guideState:state.guideState,URL,setTimeout,clearTimeout});
 new vm.Script(rewritten,{filename:full}).runInContext(context);
 function enqueue(path,...values){(replies[path]??=[]).push(...values);}
 function event(detail){return Promise.resolve(docEvents['jaco:account']({detail}));}
 function click(id){return Promise.resolve(events[id].click());}
 function snapshot(){return{now:STEPS.filter(k=>get('step-'+k).className==='now'),done:STEPS.filter(k=>get('step-'+k).className==='done'),open:STEPS.filter(k=>get('step-'+k).firstElementChild.open),ready:!get('ready').hidden,notice:!get('notice').hidden,noticeText:get('notice').textContent,approve:!get('approve').hidden,aria:get('link').attributes['aria-label'],lang:document.documentElement.lang,title:document.title};}
 return{get,enqueue,event,click,snapshot,flush:wait,requests,clipboardValues,shares};
}
export const A='/link/v1/assistants',P='/link/v1/enrollment/pending',online=[{online:true}],offline=[{online:false}],empty=[];
export const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const guideFile=fileURLToPath(new URL('../../site/jacocode.com/public/link/guide.js',import.meta.url));

{
const cases=[];const add=(name,run)=>cases.push([name,run]);const known=(h,pending=0,chats=0)=>{h.enqueue(P,response({pending:Array.from({length:pending},()=>({id:'p'}))}));h.enqueue(A,response({assistants:Array.from({length:chats},()=>({id:'c'}))}));};
const step=(s,k,done)=>eq(s.now,k?[k]:[])&&eq(s.done,done)&&s.ready===(k===null);
add('signed out single signin no requests',async f=>{const h=await makeHarness(f);await h.event({signedIn:false,hosts:null});return step(h.snapshot(),'signin',[])&&h.requests.length===0;});
add('signed-in empty account install and no implicit side effect',async f=>{const h=await makeHarness(f);known(h);await h.event({signedIn:true,hosts:empty});return step(h.snapshot(),'install',['signin'])&&!h.snapshot().approve&&h.requests.length===2&&h.requests.every(r=>r.method==='GET');});
add('manual installed click remains explicit and shows approve',async f=>{const h=await makeHarness(f);known(h);await h.event({signedIn:true,hosts:empty});await h.click('installed');return step(h.snapshot(),'approve',['signin','install'])&&h.requests.length===2;});
add('manual start click remains explicit',async f=>{const h=await makeHarness(f);known(h);await h.event({signedIn:true,hosts:empty});await h.click('start-desktop');return step(h.snapshot(),'approve',['signin','install'])&&h.requests.length===2;});
add('pending approval keeps actual explicit choice visible',async f=>{const h=await makeHarness(f);known(h,1);await h.event({signedIn:true,hosts:empty});return step(h.snapshot(),'approve',['signin','install'])&&h.snapshot().approve&&!h.get('approve').hidden;});
add('offline known device requires startup not reinstall',async f=>{const h=await makeHarness(f);known(h);await h.event({signedIn:true,hosts:offline});const s=h.snapshot();return step(s,'approve',['signin','install'])&&s.notice&&/inte installera om/i.test(s.noticeText);});
add('online with no chat shows only chat step',async f=>{const h=await makeHarness(f);known(h,0,0);await h.event({signedIn:true,hosts:online});return step(h.snapshot(),'chat',['signin','install','approve'])&&h.requests.length===1&&h.requests[0].url===A;});
add('online with chat ready, loss of chat returns chat step',async f=>{const h=await makeHarness(f);h.enqueue(A,response({assistants:[{}]}),response({assistants:[]}));await h.event({signedIn:true,hosts:online});const a=step(h.snapshot(),null,['signin','install','approve','chat']);await h.event({signedIn:true,hosts:online});return a&&step(h.snapshot(),'chat',['signin','install','approve'])&&h.requests.length===2;});
add('localization and copy prompt stay intact',async f=>{const h=await makeHarness(f);known(h);await h.event({signedIn:true,hosts:empty});await h.click('copy-prompt');return h.snapshot().lang==='sv'&&h.snapshot().title==='Kom igång med JACO'&&h.get('mark-signin').textContent==='Klart'&&h.get('copy-prompt').textContent==='Kopierad'&&eq(h.clipboardValues,['JACO prompt']);});
add('non-windows share route and English locale',async f=>{const h=await makeHarness(f,{language:'en-US',platform:'Linux',share:true});known(h);await h.event({signedIn:true,hosts:empty});await h.click('send-page');return h.get('download').hidden&&!h.get('send-page').hidden&&h.get('start-note').hidden&&h.get('mark-signin').textContent==='Done'&&eq(h.shares,[{title:'JACO',url:'https://synthetic.invalid/link/install.html'}]);});
add('stable step preserves manually closed details',async f=>{const h=await makeHarness(f);h.enqueue(P,response({pending:[]}),response({pending:[]}));h.enqueue(A,response({assistants:[]}),response({assistants:[]}));await h.event({signedIn:true,hosts:empty});h.get('step-install').firstElementChild.open=false;await h.event({signedIn:true,hosts:empty});return step(h.snapshot(),'install',['signin'])&&!h.get('step-install').firstElementChild.open;});
for(const [name,run] of cases)test("healthy: "+name,async()=>assert.equal(await run(guideFile),true));
}

{
const cases=[];const add=(name,run)=>cases.push([name,run]);
function uncertain(h){const s=h.snapshot();return !s.ready&&s.notice&&s.now.length<=1&&!s.now.includes('install')&&!s.now.includes('chat')&&s.noticeText.trim().length>0;}
add('assistants unavailable does not invent disconnected chat',async f=>{const h=await makeHarness(f);h.enqueue(A,response({assistants:[{}]}),response(null,503),response({assistants:[{}]}));await h.event({signedIn:true,hosts:online});if(!h.snapshot().ready)return false;await h.event({signedIn:true,hosts:online});const stopped=uncertain(h);await h.event({signedIn:true,hosts:online});return stopped&&h.snapshot().ready&&h.requests.length===3&&h.requests.every(r=>r.method==='GET');});
add('pending unavailable does not invent absence of installation',async f=>{const h=await makeHarness(f);h.enqueue(P,response({pending:[{}]}),response(null,503),response({pending:[{}]}));h.enqueue(A,response({assistants:[]}),response({assistants:[]}),response({assistants:[]}));await h.event({signedIn:true,hosts:empty});if(!h.snapshot().approve)return false;await h.event({signedIn:true,hosts:empty});const stopped=uncertain(h);await h.event({signedIn:true,hosts:empty});return stopped&&h.snapshot().now[0]==='approve'&&h.snapshot().approve&&h.requests.every(r=>r.method==='GET');});
add('HTTP403 treated as unknown, not zero chat count',async f=>{const h=await makeHarness(f);h.enqueue(A,response(null,403));await h.event({signedIn:true,hosts:online});return uncertain(h)&&h.requests.length===1;});
add('account unreadable hides prior ready state',async f=>{const h=await makeHarness(f);h.enqueue(A,response({assistants:[{}]}));await h.event({signedIn:true,hosts:online});if(!h.snapshot().ready)return false;await h.event({signedIn:true,hosts:null});return uncertain(h)&&h.requests.length===1;});
add('older connected response arrives after newer signed out',async f=>{const h=await makeHarness(f);const late=deferred();h.enqueue(A,late.promise);const older=h.event({signedIn:true,hosts:online});await h.flush();await h.event({signedIn:false,hosts:null});late.resolve(response({assistants:[{}]}));await older;return eq(h.snapshot().now,['signin'])&&!h.snapshot().ready&&h.requests.length===1;});
add('older connected response arrives after account unavailable',async f=>{const h=await makeHarness(f);const late=deferred();h.enqueue(A,late.promise);const older=h.event({signedIn:true,hosts:online});await h.flush();await h.event({signedIn:true,hosts:null});late.resolve(response({assistants:[{}]}));await older;return uncertain(h)&&h.requests.length===1;});
add('older pending fetch cannot start assistants read after signout',async f=>{const h=await makeHarness(f);const late=deferred();h.enqueue(P,late.promise);h.enqueue(A,response({assistants:[{}]}));const older=h.event({signedIn:true,hosts:empty});await h.flush();await h.event({signedIn:false,hosts:null});late.resolve(response({pending:[{}]}));await older;return eq(h.snapshot().now,['signin'])&&!h.snapshot().ready&&h.requests.length===1;});
add('malformed successful response cannot masquerade as zero',async f=>{const h=await makeHarness(f);h.enqueue(A,response({assistants:null}));await h.event({signedIn:true,hosts:online});return uncertain(h)&&h.requests.length===1;});
for(const [name,run] of cases)test("regression: "+name,async()=>assert.equal(await run(guideFile),true));
}

{
const cases=[];const add=(name,run)=>cases.push([name,run]);
const ap=n=>response({assistants:Array.from({length:n},()=>({id:'c'}))});const pe=n=>response({pending:Array.from({length:n},()=>({id:'p'}))});
const current=(h,step)=>eq(h.snapshot().now,step?[step]:[])&&h.snapshot().ready===(step===null);
function unknown(h){const s=h.snapshot();return !s.ready&&s.notice&&!s.now.includes('install')&&!s.now.includes('chat')&&s.noticeText.trim()!=='';}
add('initial signed-in unreadable has no false navigation or requests',async f=>{const h=await makeHarness(f);await h.event({signedIn:true,hosts:null});return unknown(h)&&h.requests.length===0;});
add('unreadable account then signed out clears unknown notice',async f=>{const h=await makeHarness(f);await h.event({signedIn:true,hosts:null});await h.event({signedIn:false,hosts:null});return current(h,'signin')&&!h.snapshot().notice&&h.requests.length===0;});
add('initial signed-out followed by known paired and chat reaches ready',async f=>{const h=await makeHarness(f);await h.event({signedIn:false,hosts:null});h.enqueue(A,ap(1));await h.event({signedIn:true,hosts:online});return current(h,null)&&h.requests.length===1;});
add('manual installed input while unreadable never creates ready',async f=>{const h=await makeHarness(f);await h.event({signedIn:true,hosts:null});await h.click('installed');if(!unknown(h))return false;h.enqueue(P,pe(0));h.enqueue(A,ap(0));await h.event({signedIn:true,hosts:empty});return current(h,'approve')&&h.requests.every(r=>r.method==='GET');});
add('manual start click while previous ready now unknown cannot expose stale ready',async f=>{const h=await makeHarness(f);h.enqueue(A,ap(1),response(null,503));await h.event({signedIn:true,hosts:online});await h.event({signedIn:true,hosts:online});await h.click('start-desktop');return unknown(h)&&h.requests.length===2;});
add('assistant network reject then successful no-chat restores actual chat step',async f=>{const h=await makeHarness(f);h.enqueue(A,new Error('network'),ap(0));await h.event({signedIn:true,hosts:online});let a=unknown(h);await h.event({signedIn:true,hosts:online});return a&&current(h,'chat')&&!h.snapshot().notice;});
add('assistants invalid JSON then successful recovery',async f=>{const h=await makeHarness(f);h.enqueue(A,{ok:true,json:async()=>{throw Error('json')}},ap(1));await h.event({signedIn:true,hosts:online});let a=unknown(h);await h.event({signedIn:true,hosts:online});return a&&current(h,null);});
add('assistant array-like object cannot masquerade as existing chat',async f=>{const h=await makeHarness(f);h.enqueue(A,response({assistants:{length:2}}));await h.event({signedIn:true,hosts:online});return unknown(h);});
add('pending string cannot masquerade as approved device or install evidence',async f=>{const h=await makeHarness(f);h.enqueue(P,response({pending:'yes'}));h.enqueue(A,ap(0));await h.event({signedIn:true,hosts:empty});return unknown(h)&&!h.snapshot().ready;});
add('pending missing property cannot create install step',async f=>{const h=await makeHarness(f);h.enqueue(P,response({}));h.enqueue(A,ap(0));await h.event({signedIn:true,hosts:empty});return unknown(h);});
add('independent successful pending but assistant failure remains uncertain',async f=>{const h=await makeHarness(f);h.enqueue(P,pe(1));h.enqueue(A,response(null,403));await h.event({signedIn:true,hosts:empty});return unknown(h)&&!h.snapshot().ready;});
add('known offline then server unknown then online recovers',async f=>{const h=await makeHarness(f);h.enqueue(P,pe(0));h.enqueue(A,ap(0),ap(1));await h.event({signedIn:true,hosts:offline});if(!current(h,'approve'))return false;await h.event({signedIn:true,hosts:null});const a=unknown(h);await h.event({signedIn:true,hosts:online});return a&&current(h,null)&&!h.snapshot().notice;});
add('newer online empty chat beats older online ready delayed result',async f=>{const h=await makeHarness(f);const late=deferred();h.enqueue(A,late.promise,ap(0));const a=h.event({signedIn:true,hosts:online});await h.flush();await h.event({signedIn:true,hosts:online});late.resolve(ap(1));await a;return current(h,'chat')&&h.requests.length===2;});
add('newer ready beats older late failed assistants response',async f=>{const h=await makeHarness(f);const late=deferred();h.enqueue(A,late.promise,ap(1));const a=h.event({signedIn:true,hosts:online});await h.flush();await h.event({signedIn:true,hosts:online});late.resolve(response(null,403));await a;return current(h,null)&&!h.snapshot().notice;});
add('older pending unknown cannot affect newer connected state',async f=>{const h=await makeHarness(f);const late=deferred();h.enqueue(P,late.promise);h.enqueue(A,ap(1));const a=h.event({signedIn:true,hosts:empty});await h.flush();await h.event({signedIn:true,hosts:online});late.resolve(response(null,503));await a;return current(h,null)&&h.requests.length===2;});
add('late offline assistant success cannot revert newer sign-in offline unknown',async f=>{const h=await makeHarness(f);const late=deferred();h.enqueue(P,pe(0),response(null,503));h.enqueue(A,late.promise,ap(1));const a=h.event({signedIn:true,hosts:offline});await h.flush();await h.event({signedIn:true,hosts:empty});late.resolve(ap(1));await a;return unknown(h)&&!h.snapshot().ready;});
add('three asynchronous account events latest wins regardless order',async f=>{const h=await makeHarness(f);const x=deferred(),y=deferred(),z=deferred();h.enqueue(A,x.promise,y.promise,z.promise);const a=h.event({signedIn:true,hosts:online});await h.flush();const b=h.event({signedIn:true,hosts:online});await h.flush();const c=h.event({signedIn:true,hosts:online});await h.flush();z.resolve(ap(0));await c;x.resolve(ap(1));await a;y.resolve(response(null,503));await b;return current(h,'chat')&&h.requests.length===3;});
add('unknown manual installed input survives later known empty but no approval',async f=>{const h=await makeHarness(f);h.enqueue(P,response(null,503),pe(0));h.enqueue(A,ap(0),ap(0));await h.event({signedIn:true,hosts:empty});await h.click('installed');if(!unknown(h))return false;await h.event({signedIn:true,hosts:empty});return current(h,'approve')&&!h.snapshot().approve;});
add('unknown English notice does not promise completion',async f=>{const h=await makeHarness(f,{language:'en-US'});h.enqueue(A,response(null,503));await h.event({signedIn:true,hosts:online});return unknown(h)&&!/kl(ar|art)|kunde|försök/i.test(h.snapshot().noticeText);});
add('poll recovery and subsequent real signout request count remains bounded',async f=>{const h=await makeHarness(f);h.enqueue(A,response(null,503),ap(1));await h.event({signedIn:true,hosts:online});if(!unknown(h))return false;await h.event({signedIn:true,hosts:online});if(!current(h,null))return false;await h.event({signedIn:false,hosts:null});return current(h,'signin')&&h.requests.length===2&&h.requests.every(x=>x.method==='GET'&&x.credentials==='same-origin');});
for(const [name,run] of cases)test("holdout: "+name,async()=>assert.equal(await run(guideFile),true));
}

test('continued polls with identical device snapshot do not starve successful slow replies',async()=>{
 const h=await makeHarness(guideFile);h.enqueue(A,response({assistants:[{}]}));await h.event({signedIn:true,hosts:online});assert.equal(h.snapshot().ready,true);await h.event({signedIn:true,hosts:null});
 const pending=Array.from({length:5},()=>deferred());h.enqueue(A,...pending.map(x=>x.promise));const running=[],observations=[];
 for(let i=0;i<5;i++){running.push(h.event({signedIn:true,hosts:online}));await h.flush();if(i){pending[i-1].resolve(response({assistants:[{}]}));await running[i-1];observations.push(h.snapshot().ready)}}
 pending[4].resolve(response({assistants:[{}]}));await running[4];assert.deepEqual(observations,[true,true,true,true]);assert.equal(h.snapshot().ready,true);assert.equal(h.requests.length,6);
});
