// One local transport, one in-flight request, never retry a dispatched mutation.
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
const MUTATING=new Set(['mouse_move','mouse_click','mouse_scroll','key_press','type_text']);
const OPS=new Set([...MUTATING,'get_cursor','screenshot','window_frame','session_status','input_activity','self_test']);
const MAX=64*1024;
export function createInputBridgeDaemon(scriptPath,{spawnImpl=spawn,platform=process.platform,idleMs=600000,onStage=null}={}){
  let child=null,pending=null,closed=false,queue=Promise.resolve(),queued=0;
  let idle, retiring=null;
  function scheduleIdle(){
    if(closed||queued||pending||!child||retiring||!idleMs)return;
    const owner=child;
    idle=setTimeout(()=>{
      if(closed||queued||pending||child!==owner)return;
      // PowerShell exits its ReadLine loop on EOF. Never signal an arbitrary PID.
      retiring=owner;
      owner.stdin.end();
    },idleMs);
    idle.unref?.();
  }
  const fail=(error,unknown=false)=>({ok:false,verified:false,error,outcomeUnknown:unknown});
  function settle(p,result){if(pending!==p)return;pending=null;clearTimeout(p.timer);p.resolve(result);}
  function invalidate(c,reason){
    if(child!==c)return;
    child=null;
    const p=pending;
    if(p?.child===c)settle(p,fail(reason,p.mutating));
    // Stop admission if the old worker cannot be confirmed dead. No new
    // concurrent input worker may start after a timeout or protocol failure.
    closed=true;
    try{c.kill();}catch{}
  }
  function start(){
    if(child)return child;
    const c=spawnImpl('powershell',['-NoProfile','-NonInteractive','-File',scriptPath,'-Daemon'],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    child=c;let buffer='';
    c.stdout.setEncoding('utf8');
    c.stdout.on('data',chunk=>{
      if(child!==c)return;
      buffer+=chunk;
      if(buffer.length>MAX){invalidate(c,'BRIDGE_FRAME_TOO_LARGE');return;}
      let i;
      while((i=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,i).trim();buffer=buffer.slice(i+1);
        let value;try{value=JSON.parse(line);}catch{invalidate(c,'BRIDGE_INVALID_JSON');return;}
        const p=pending;
        // What the worker just did, for the glass keyboard. It never settles a request and never counts as proof.
        if(p?.staged&&p.child===c&&value?.reqId===p.reqId&&typeof value.stage==='string'&&value.ok===undefined){
          try{onStage({kind:value.stage,values:Array.isArray(value.v)?value.v:[]});}catch{}
          continue;
        }
        if(!p||p.child!==c||value?.reqId!==p.reqId||typeof value.ok!=='boolean'||typeof value.verified!=='boolean'){
          invalidate(c,'BRIDGE_INVALID_RESPONSE');return;
        }
        const {reqId,...receipt}=value;
        settle(p,{...receipt,verified:receipt.ok===true&&receipt.verified===true,outcomeUnknown:receipt.outcomeUnknown===true||(p.mutating&&receipt.ok!==true&&receipt.outcomeUnknown!==false)});
      }
    });
    c.stderr.on('data',()=>{}); // drain; never log potentially sensitive input
    c.on('error',()=>invalidate(c,'BRIDGE_PROCESS_ERROR'));
    c.on('exit',()=>{
      if(retiring===c && child===c){child=null;retiring=null;return;}
      invalidate(c,'BRIDGE_EXITED');
    });
    c.stdin.on('error',()=>invalidate(c,'BRIDGE_WRITE_FAILED'));
    return c;
  }
  function send(payload,timeoutMs=10000){
    if(retiring)return Promise.resolve(fail('BRIDGE_NOT_DISPATCHED'));
    if(platform!=='win32'||closed)return Promise.resolve(fail('BRIDGE_UNAVAILABLE'));
    if(!payload||!OPS.has(payload.op)||queued>=8)return Promise.resolve(fail('BRIDGE_REQUEST_REFUSED'));
    const deadline=Date.now()+Math.max(100,Math.min(60000,Number(timeoutMs)||10000));
    let body;try{body=JSON.stringify({...payload,DeadlineMs:deadline,reqId:randomUUID()});}catch{return Promise.resolve(fail('BRIDGE_INVALID_REQUEST'));}
    if(body.length>MAX)return Promise.resolve(fail('BRIDGE_REQUEST_TOO_LARGE'));
    const reqId=JSON.parse(body).reqId;
    clearTimeout(idle);queued++;
    const run=()=>new Promise(resolve=>{
      if(closed||Date.now()>=deadline){resolve(fail('BRIDGE_NOT_DISPATCHED'));return;}
      let c;try{c=start();}catch{resolve(fail('BRIDGE_START_FAILED'));return;}
      const p={child:c,reqId,resolve,mutating:MUTATING.has(payload.op),staged:payload.Stage===true&&typeof onStage==='function'};
      pending=p;p.timer=setTimeout(()=>invalidate(c,'BRIDGE_TIMEOUT'),Math.max(1,deadline-Date.now()));
      try{c.stdin.write(body+'\n');}catch{invalidate(c,'BRIDGE_WRITE_FAILED');}
    });
    const next=queue.then(run,run).finally(()=>{queued--;scheduleIdle();});queue=next.catch(()=>{});return next;
  }
  return {send,close(){clearTimeout(idle);closed=true;if(child&&!retiring)invalidate(child,'BRIDGE_CLOSED');}};
}

