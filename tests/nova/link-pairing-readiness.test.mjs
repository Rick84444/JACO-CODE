import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../site/jacocode.com/public/link/connect.js', import.meta.url), 'utf8');
const id = 'abcdefghijklmnopqrst';
const other = 'zyxwvutsrqponmlkjihg';
const reply = (hosts) => ({ok:true,status:200,json:async()=>({hosts})});
const host = (deviceId, online) => ({deviceId,online});
async function harness(responses, {upgrade=false}={}) {
  const elements = new Map(), calls = [];
  function element(tag) {
    return {tag, textContent:'', children:[], append(...x){this.children.push(...x)},
      after(x){elements.set(x.id,x)}, replaceChildren(){this.children=[]},
      addEventListener(event,fn){this[event]=fn}};
  }
  const document = {hidden:false,getElementById(key){return elements.get(key)||null},createElement:element};
  for(const key of ['paircode','authorize','account','response']) elements.set(key,element(key));
  const context = vm.createContext({document,location:{search:upgrade?'':'?code='+id},URLSearchParams,AbortSignal,
    setTimeout:fn=>fn(),setInterval:()=>1,fetch:async(url,options)=>{
      calls.push({url,options});
      if(url.endsWith('/me'))return {ok:true,json:async()=>({email:'test@example.invalid'})};
      if(url.endsWith('/terms'))return {ok:true,json:async()=>({accepted:true})};
      if(url.endsWith('/pending'))return {ok:true,json:async()=>({pending:[{requestId:id,name:'Test',version:'0.25.4',createdAt:0,upgrade:true}]})};
      if(url.endsWith('/claim')||url.endsWith('/approve'))return {ok:true,json:async()=>({success:true,deviceId:id})};
      if(url.endsWith('/hosts')){const value=responses.shift();if(value instanceof Error)throw value;return value??reply([]);}
      throw Error('Unexpected endpoint '+url);
    }});
  await vm.runInContext(source.replace(/void run\(\);\s*$/, 'run();'),context);
  if(upgrade)await elements.get('pending-computers').children[0].children[1].click();
  else await elements.get('authorize').click();
  return {message:elements.get('response').textContent,calls};
}
for(const [name,responses,online,count,upgrade] of [
  ['offline',Array.from({length:6},()=>reply([host(id,false)])),false,6,false],
  ['wrong online device',Array.from({length:6},()=>reply([host(other,true)])),false,6,false],
  ['delayed connection',[reply([]),reply([host(id,true)])],true,2,false],
  ['authorization denied',[{ok:false,status:403}],false,1,false],
  ['network error then recovery',[new Error('network'),reply([host(id,true)])],true,2,false],
  ['upgrade: old device online is not new device',[reply([host(other,true)]),reply([host(id,true)])],true,2,true],
]) {
  test('pairing readiness: '+name,async()=>{
    const result=await harness(responses,{upgrade});
    assert.equal(result.calls.filter(c=>c.url.endsWith('/hosts')).length,count);
    assert.equal(result.calls.filter(c=>c.url.endsWith('/claim')||c.url.endsWith('/approve')).length,1);
    assert.match(result.message,online?/This computer is online.*Tool readiness has not yet been verified/:/Connection not yet verified/);
  });
}
