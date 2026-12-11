import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readRemoteLaserFrame} from '../../agents/lib/remote-laser-vision.mjs';
import {createRemoteBridge} from '../../agents/remote-bridge.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=','base64');
const at=new Date().toISOString();
const hash=createHash('sha256').update(png).digest('hex');
const token='test-remote-bridge-123456789';
const headers={'content-type':'image/png','x-jaco-mission-id':'mission-1','x-jaco-frame-sha256':hash,'x-jaco-frame-observed-at':at,'x-jaco-windows-session-id':'2'};
const frame=(overrides={},body=png,status=200)=>new Response(body,{status,headers:{...headers,...overrides}});
const opts={enabled:true,args:{missionId:'mission-1'},runtimeUrl:'http://127.0.0.1:3000',token};
const err=r=>JSON.parse(r.content[0].text).error;
test('canonical verified PNG becomes MCP image and evidence',async()=>{
  const result=await readRemoteLaserFrame({...opts,fetchImpl:async(url,init)=>{
    assert.equal(url,opts.runtimeUrl+'/api/aura/desktop/live-frame');
    assert.equal(init.headers['x-gateway-token'],token);
    assert.equal(init.redirect,'error');return frame();
  }});
  assert.equal(result.isError,undefined);
  assert.equal(result.content[0].type,'image');
  assert.equal(result.content[0].data,png.toString('base64'));
  assert.equal(JSON.parse(result.content[1].text).sha256,hash);
});
test('disabled and malformed calls do not access the runtime',async()=>{
  const fetchImpl=async()=>{assert.fail('unexpected fetch');};
  assert.equal(err(await readRemoteLaserFrame({...opts,enabled:false,fetchImpl})),'REMOTE_SCREEN_VIEW_DISABLED');
  assert.equal(err(await readRemoteLaserFrame({...opts,args:{missionId:'mission-1',path:'x'},fetchImpl})),'INVALID_MISSION_ID');
});
for(const [name,overrides] of Object.entries({mission:{'x-jaco-mission-id':'other'},stale:{'x-jaco-frame-observed-at':'2000-01-01T00:00:00Z'},session:{'x-jaco-windows-session-id':'0'},hash:{'x-jaco-frame-sha256':'0'.repeat(64)},mime:{'content-type':'text/html'}})){
  test('reject '+name+' evidence',async()=>assert.equal(err(await readRemoteLaserFrame({...opts,fetchImpl:async()=>frame(overrides)})),'FRAME_EVIDENCE_INVALID'));
}
test('deny upstream 401, never bypass canonical route',async()=>{
  assert.equal(err(await readRemoteLaserFrame({...opts,fetchImpl:async()=>frame({},null,401)})),'CANONICAL_FRAME_NOT_AUTHORIZED_OR_UNAVAILABLE');
});
test('bounded frame size even without content-length',async()=>{
  assert.equal(err(await readRemoteLaserFrame({...opts,fetchImpl:async()=>frame({},Buffer.alloc(2*1024*1024+1))})),'FRAME_SIZE_INVALID');
});
test('MCP opt-in discovery and authenticated image call',async()=>{
  for(const allowScreenView of [false,true]){
    const server=createRemoteBridge({token,allowScreenView,fetchImpl:async()=>frame()});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const rpc=async(method,params={})=>(await fetch('http://127.0.0.1:'+server.address().port+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json();
    try{
      assert.equal((await rpc('tools/list')).result.tools.some(t=>t.name==='remote_laser_vision'),allowScreenView);
      const result=(await rpc('tools/call',{name:'remote_laser_vision',arguments:{missionId:'mission-1'}})).result;
      if(allowScreenView)assert.equal(result.content[0].type,'image');
      else assert.equal(err(result),'REMOTE_SCREEN_VIEW_DISABLED');
    }finally{server.close();}
  }
});
