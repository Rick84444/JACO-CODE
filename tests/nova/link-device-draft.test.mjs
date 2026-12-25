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
