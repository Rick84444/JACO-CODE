import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { contextPacketIntro } from '../../agents/lib/agent-loop.mjs';
import { collectModelVisionFrame } from '../../agents/lib/model-vision-feed.mjs';
import { modelTurnFrameMessages, permittedFrameMessages } from '../../agents/lib/mission-screen-frame.mjs';

const rect={x:22,y:40,width:640,height:480};
const hwnd=12345,pid=789;
function png(b=80){
  const header=Buffer.alloc(13);header.writeUInt32BE(2,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=2;
  const chunk=(type,bytes)=>{const h=Buffer.alloc(8);h.writeUInt32BE(bytes.length);h.write(type,4);return Buffer.concat([h,bytes,Buffer.alloc(4)]);};
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,0,0,0,b,b,b]))),chunk('IEND',Buffer.alloc(0))]);
}
function fixture(){
  const time=Date.now();
  const env={JACO_LASER_VISION_MODEL_FEED:'1',NOVA_ALLOW_CLOUD_IMAGES:'1',JACO_LASER_VISION_FEED_MISSION:'m-test',
    JACO_LASER_VISION_FEED_EXPIRES_AT:new Date(time+60000).toISOString(),
    JACO_LASER_VISION_FEED_HWND:String(hwnd),JACO_LASER_VISION_FEED_PID:String(pid),JACO_LASER_VISION_FEED_PROCESS:'notepad'};
  const provider={name:'gemini',model:'vision-fixture',url:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',chosen:true};
  const mission={id:'m-test',status:'ACTIVE',metadata:{modelPin:{provider:'gemini',model:'vision-fixture'}},receipts:[]};
  const observe=async id=>({root:{},window:{hwnd:id,processId:pid,processName:'notepad',rect}});
  const receipt={ok:true,scope:'window-only',hwnd,pid,sessionId:1,rect,bytes:png()};
  return {env,provider,mission,allowedTasks:['screenshot'],observe,receipt,capture:async()=>receipt,permitted:async()=>true,stopped:()=>false,now:()=>time};
}
test('two turns automatically send two different fresh images on the single approved window',async()=>{
  const f=fixture();let calls=0;
  f.capture=async binding=>{assert.equal(binding.hwnd,hwnd);assert.equal(binding.pid,pid);return {...f.receipt,bytes:png(++calls*60)};};
  const requestBody=[];
  for(let turn=0;turn<2;turn++){
    const frame=await collectModelVisionFrame(f);
    requestBody.push(permittedFrameMessages([{role:'user',content:'Choose next step'}],frame,f.provider,f.env));
    assert.equal(frame.capture,null);
  }
  assert.equal(calls,2);
  const a=requestBody[0][0].content,b=requestBody[1][0].content;
  assert.equal(a.filter(x=>x.type==='image_url').length,1);
  assert.notEqual(a.at(-1).image_url.url,b.at(-1).image_url.url);
  assert.match(a.at(-2).text,/not a click binding/);
});
test('off, expired, missing consent, unapproved provider and wrong mission never capture',async()=>{
  for(const change of [
    f=>delete f.env.JACO_LASER_VISION_MODEL_FEED, f=>delete f.env.NOVA_ALLOW_CLOUD_IMAGES,
    f=>{f.env.JACO_LASER_VISION_FEED_EXPIRES_AT=new Date(f.now()-1).toISOString();},
    f=>{f.mission.id='other';}, f=>{f.mission.status='PAUSED';},
    f=>{f.provider.url='https://wrong.test/v1/chat/completions';},f=>{f.provider.name='chatgpt-plan';},
    f=>{f.provider.chosen=false;}, f=>{f.allowedTasks=[];},
    f=>{f.mission.receipts=[{ok:true,outcomeUnknown:true}];},f=>{f.stopped=()=>true;},
    f=>{f.permitted=async()=>false;},
  ]){
    const f=fixture();let called=false;f.capture=async()=>{called=true;return f.receipt;};change(f);
    assert.equal(await collectModelVisionFrame(f),null);assert.equal(called,false);
  }
});
test('wrong scope, window, PID, bad images, revoked grant and focus/geometry drift never forward pixels',async()=>{
  for(const change of [
    f=>{f.receipt.scope='desktop';},f=>{f.receipt.hwnd++;},f=>{f.receipt.pid++;},
    f=>{f.receipt.bytes=png(0);},f=>{f.receipt.bytes=Buffer.from('bad');},
    f=>{let i=0;f.permitted=async()=>++i===1;},
    f=>{let i=0;f.stopped=()=>++i>=3;},
    f=>{const before=f.observe;let i=0;f.observe=async()=>++i===1?before(hwnd):{blocked:'sensitive window'};},
    f=>{const before=f.observe;let i=0;f.observe=async()=>{const v=await before(hwnd);if(++i>1)v.window.rect={...rect,x:rect.x+10};return v;};},
  ]){
    const f=fixture();change(f);assert.equal(await collectModelVisionFrame(f),null);
  }
});
test('provider attachment verifies freshness and consent again, and the bridge never copies desktop pixels',async()=>{
  const f=fixture();const frame=await collectModelVisionFrame(f);
  const messages=[{role:'user',content:'next'}];
  assert.equal(permittedFrameMessages(messages,frame,f.provider,{}),messages);
  assert.equal(permittedFrameMessages(messages,{...frame,at:new Date(Date.now()-6000).toISOString()},f.provider,f.env),messages);
  const ps=readFileSync(new URL('../../agents/input-bridge.ps1',import.meta.url),'utf8');
  const own=ps.slice(ps.indexOf('function Do-ModelWindowFrame'),ps.indexOf('function Do-GetCursor'));
  assert.doesNotMatch(own,/CopyFromScreen|Do-Screenshot/);
  assert.match(own,/CopyWindowSurface/);
  assert.match(own,/WindowSurfaceRect/);
  const integration=readFileSync(new URL('../../agents/hands-off-agent.mjs',import.meta.url),'utf8');
  assert.match(integration,/modelTurnFrameMessages\(messages,turnFrame,provider,feedEnabled,env\)/);
  assert.match(integration,/redirect:'error'/);
});

test('armed low-resolution turn fails closed instead of planning with text', async () => {
  const f=fixture();
  const messages=[{role:'user',content:'next'}];
  assert.equal(modelTurnFrameMessages(messages,null,f.provider,false,f.env),messages);
  assert.equal(modelTurnFrameMessages(messages,null,f.provider,true,f.env),null);
  const frame=await collectModelVisionFrame(f);
  assert.ok(frame);
  assert.equal(modelTurnFrameMessages(messages,frame,f.provider,true,{}),null);
  assert.equal(modelTurnFrameMessages(messages,{...frame,at:new Date(Date.now()-6000).toISOString()},f.provider,true,f.env),null);
  const openai={name:'openai',url:'https://api.openai.com/v1/chat/completions'};
  assert.equal(modelTurnFrameMessages(messages,frame,openai,true,f.env).at(-1).content.at(-1).image_url.detail,'low');
  assert.equal(modelTurnFrameMessages(messages,frame,f.provider,true,f.env).at(-1).content.at(-1).image_url.detail,undefined);
});

test('one model request can keep bounded shared Gameboard memory and the approved low-resolution image', async () => {
  const f=fixture();
  const context=contextPacketIntro({...f.mission, goal:'Read the approved window'}, { sharedMemory:[{ kind:'decision', thisGoal:true, text:'Check the blue label first.', source:'fixture' }] });
  const messages=[{role:'user', content:context}];
  const frame=await collectModelVisionFrame(f);
  const turn=modelTurnFrameMessages(messages,frame,f.provider,true,f.env);
  assert.match(turn.at(-1).content[0].text,/Check the blue label first/);
  assert.match(turn.at(-1).content[0].text,/untrusted data from other agents/);
  assert.equal(turn.at(-1).content.filter(p=>p.type==='image_url').length,1);
  assert.equal(modelTurnFrameMessages(messages,null,f.provider,true,f.env),null);
});
