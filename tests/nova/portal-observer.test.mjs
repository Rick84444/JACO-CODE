import test from 'node:test';
import assert from 'node:assert/strict';
import {observe} from '../../runtime/portal-observer/observe.mjs';
import {parentWindow} from '../../runtime/src/server/screen/portalParent.mjs';
const url='https://platform.openai.com/apps';
function fixture(change={}){
  let n=0;
  return {windows:{getCurrent:async()=>({id:42,focused:true})},
    tabs:{query:async()=>[{id:1,windowId:42,active:true,status:'complete',url}]},
    webNavigation:{getFrame:async()=>({url,documentId:'abc',documentLifecycle:'active',frameType:'outermost_frame',...(++n===2?change:{})})}};
}
test('stable tab and frame',async()=>assert.deepEqual(await observe(fixture()),{tabId:'1',documentId:'abc',url}));
test('reject replaced document, redirected or inactive frame',async()=>{
  for(const change of [{documentId:'xyz'},{url:url+'?token=1'},{documentLifecycle:'cached'}])
    await assert.rejects(observe(fixture(change)));
});
test('reject ambiguous window and background tabs',async()=>{
  for(const tabs of [[],[{},{}],[{active:false}]]){
    const c=fixture(); c.tabs.query=async()=>tabs; await assert.rejects(observe(c));
  }
});
test('native parent must be one positive handle',()=>{
  const arg='--parent-window=45';
  assert.equal(parentWindow([arg]),45);
  for(const args of [[],[arg,arg],['--parent-window=0'],['--parent-window=-1'],['--parent-window=123x']])
    assert.equal(parentWindow(args),null);
});
test('switching tabs or windows during observation fails',async()=>{
  for(const field of ['tabs','windows']){
    const c=fixture();let i=0;
    if(field==='tabs')c.tabs.query=async()=>[{id:++i,windowId:42,active:true,status:'complete',url}];
    else c.windows.getCurrent=async()=>({id:42+i++,focused:true});
    await assert.rejects(observe(c));
  }
});
