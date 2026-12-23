// One local transport, one in-flight request, never retry a dispatched mutation.
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
const MUTATING=new Set(['mouse_move','mouse_click','mouse_scroll','key_press','type_text']);
const OPS=new Set([...MUTATING,'get_cursor','screenshot','window_frame','session_status','input_activity','self_test']);
const MAX=64*1024;
export function createInputBridgeDaemon(scriptPath,{spawnImpl=spawn,platform=process.platform,idleMs=600000,retireTimeoutMs=5000,onStage=null}={}){
  let child=null,pending=null,closed=false,queue=Promise.resolve(),queued=0;
  let idle=null,retiring=null,epoch=0;
  const retireMs=Math.max(10,Math.min(60000,Number(retireTimeoutMs)||5000));
  const fail=(error,unknown=false)=>({ok:false,verified:false,error,outcomeUnknown:unknown});
  function settle(p,result){if(pending!==p)return;pending=null;clearTimeout(p.timer);p.resolve(result);}
  // Admission stays shut from the moment a worker starts retiring until its exit is
  // confirmed. Sends arriving in that gap queue behind the exit instead of being
  // refused; a second worker never runs beside the retiring one.
  function retire(c,killNow=false){
    if(retiring?.child===c){
      if(killNow&&!retiring.killed)retiring.killAndWait();
      return retiring;
    }
    let resolveExit;
    const promise=new Promise(resolve=>{resolveExit=resolve;});
    const r={child:c,promise,resolveExit,killed:false,timer:null,killAndWait:null};
    retiring=r;
    const failClosed=()=>{
      if(retiring!==r)return;
      retiring=null;if(child===c)child=null;closed=true;r.resolveExit(false);
    };
    r.killAndWait=()=>{
      if(retiring!==r)return;
      r.killed=true;clearTimeout(r.timer);
      try{c.kill();}catch{}
      // Even a kill that produces no exit fails closed: no new worker may start
      // while the old one might still be able to dispatch input.
      r.timer=setTimeout(failClosed,retireMs);r.timer.unref?.();
    };
    if(killNow)r.killAndWait();
    else{
      // PowerShell exits its ReadLine loop on EOF. Never signal an arbitrary PID.
      // If EOF does not end it within the bound, kill and wait for the exit.
      r.timer=setTimeout(r.killAndWait,retireMs);r.timer.unref?.();
      try{c.stdin.end();}catch{r.killAndWait();}
    }
    return r;
  }
  function scheduleIdle(){
    clearTimeout(idle);idle=null;
    if(closed||queued||pending||!child||retiring||!idleMs)return;
    const owner=child;
    idle=setTimeout(()=>{
      idle=null;
      if(closed||queued||pending||child!==owner||retiring)return;
      retire(owner);
    },idleMs);
    idle.unref?.();
  }
  function invalidate(c,reason){
    if(child!==c)return;
    if(retiring?.child===c){
      // Already on its way out; late noise from it must not refuse queued sends.
      const p=pending;
      if(p?.child===c)settle(p,fail(reason,p.mutating));
      return;
    }
    const p=pending;
    if(p?.child===c)settle(p,fail(reason,p.mutating));
    // Work queued behind a failed worker was admitted against its outcome and is
    // never dispatched onto a replacement; only sends arriving after the failure
    // may use a fresh worker, and only once this worker's exit is confirmed.
    epoch++;
    retire(c,true);
  }
  function start(){
    if(child)return child;
    const c=spawnImpl('powershell',['-NoProfile','-NonInteractive','-File',scriptPath,'-Daemon'],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    child=c;let buffer='';
    c.stdout.setEncoding('utf8');
    c.stdout.on('data',chunk=>{
      if(child!==c||retiring?.child===c)return;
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
      if(retiring?.child===c){
        const r=retiring;retiring=null;clearTimeout(r.timer);
        if(child===c)child=null;
        r.resolveExit(true);
        return;
      }
      if(child!==c)return;
      child=null;
      const p=pending;
      if(p?.child===c)settle(p,fail('BRIDGE_EXITED',p.mutating));
    });
    c.stdin.on('error',()=>invalidate(c,'BRIDGE_WRITE_FAILED'));
    return c;
  }
  function send(payload,timeoutMs=10000){
    if(platform!=='win32'||closed)return Promise.resolve(fail('BRIDGE_UNAVAILABLE'));
    if(!payload||!OPS.has(payload.op)||queued>=8)return Promise.resolve(fail('BRIDGE_REQUEST_REFUSED'));
    const deadline=Date.now()+Math.max(100,Math.min(60000,Number(timeoutMs)||10000));
    let body;try{body=JSON.stringify({...payload,DeadlineMs:deadline,reqId:randomUUID()});}catch{return Promise.resolve(fail('BRIDGE_INVALID_REQUEST'));}
    if(body.length>MAX)return Promise.resolve(fail('BRIDGE_REQUEST_TOO_LARGE'));
    const reqId=JSON.parse(body).reqId;
    const admittedEpoch=epoch;
    clearTimeout(idle);idle=null;queued++;
    const run=async()=>{
      // Wait out a retiring worker inside this request's own deadline. Passing the
      // deadline means not dispatched, never a late dispatch on the fresh worker.
      while(retiring&&!closed&&admittedEpoch===epoch){
        const remain=deadline-Date.now();
        if(remain<=0)return fail('BRIDGE_NOT_DISPATCHED');
        const r=retiring;
        const exited=await Promise.race([r.promise,new Promise(resolve=>{
          const t=setTimeout(()=>resolve(null),remain);t.unref?.();
        })]);
        if(exited!==true)return fail('BRIDGE_NOT_DISPATCHED');
      }
      if(closed||admittedEpoch!==epoch||Date.now()>=deadline)return fail('BRIDGE_NOT_DISPATCHED');
      return new Promise(resolve=>{
        let c;try{c=start();}catch{resolve(fail('BRIDGE_START_FAILED'));return;}
        const p={child:c,reqId,resolve,mutating:MUTATING.has(payload.op),staged:payload.Stage===true&&typeof onStage==='function'};
        pending=p;p.timer=setTimeout(()=>invalidate(c,'BRIDGE_TIMEOUT'),Math.max(1,deadline-Date.now()));
        try{c.stdin.write(body+'\n');}catch{invalidate(c,'BRIDGE_WRITE_FAILED');}
      });
    };
    const next=queue.then(run,run).finally(()=>{queued--;scheduleIdle();});queue=next.catch(()=>{});return next;
  }
  return {send,close(){
    clearTimeout(idle);idle=null;closed=true;
    const c=child;child=null;
    const p=pending;if(p)settle(p,fail('BRIDGE_CLOSED',p.mutating));
    if(retiring){const r=retiring;retiring=null;clearTimeout(r.timer);r.resolveExit(false);}
    if(c){try{c.stdin.end();}catch{}try{c.kill();}catch{}}
  }};
}
