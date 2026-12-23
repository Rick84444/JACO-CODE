// One local transport, one in-flight request, never retry a dispatched mutation.
//
// Worker lifecycle: exactly one PowerShell worker may exist at a time. When a
// worker retires (idle EOF) or is invalidated (timeout/protocol failure), it
// becomes "departing": queued, undispatched sends wait for its confirmed exit
// (bounded by their own deadline) and only then dispatch on a fresh worker.
// A dispatched mutation is never replayed. If exit cannot be confirmed even
// after kill, admission fails closed with BRIDGE_WORKER_EXIT_UNCONFIRMED
// instead of starting a second concurrent input worker. close() is permanent,
// including while a worker is departing.
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
const MUTATING=new Set(['mouse_move','mouse_click','mouse_scroll','key_press','type_text']);
const OPS=new Set([...MUTATING,'get_cursor','screenshot','window_frame','session_status','input_activity','self_test']);
const MAX=64*1024;
export function createInputBridgeDaemon(scriptPath,{spawnImpl=spawn,platform=process.platform,idleMs=600000,retireTimeoutMs=5000,killTimeoutMs=5000,onStage=null}={}){
  let child=null,pending=null,closed=false,queue=Promise.resolve(),queued=0;
  let idle=null,departing=null;
  const fail=(error,unknown=false)=>({ok:false,verified:false,error,outcomeUnknown:unknown});
  function settle(p,result){if(pending!==p)return;pending=null;clearTimeout(p.timer);p.resolve(result);}
  // Mark a worker as departing before signalling it: a kill/EOF may emit exit
  // synchronously, and the exit handler must find the departure record.
  // killAfterMs=0 kills now; otherwise EOF gets that long before kill, and
  // kill gets killTimeoutMs before the departure is failed closed. A late
  // confirmed exit still reopens admission (unless close() was called).
  function beginDeparture(c,killAfterMs){
    if(departing?.child===c){if(killAfterMs===0)departing.killNow();return departing;}
    let resolve;const done=new Promise(r=>{resolve=r;});
    const d={child:c,done,resolve,timers:[],killed:false};
    departing=d;
    const kill=()=>{
      if(d.killed)return;d.killed=true;
      try{c.kill();}catch{}
      d.timers.push(setTimeout(()=>{if(departing===d)d.resolve(false);},Math.max(1,killTimeoutMs)));
      d.timers.at(-1).unref?.();
    };
    if(killAfterMs>0){
      d.timers.push(setTimeout(kill,killAfterMs));
      d.timers.at(-1).unref?.();
    }else kill();
    d.killNow=kill;
    return d;
  }
  function confirmExit(c){
    if(child===c)child=null;
    if(departing?.child===c){
      const d=departing;departing=null;
      for(const t of d.timers)clearTimeout(t);
      d.resolve(true);
    }
  }
  function invalidate(c,reason){
    if(child!==c)return;
    child=null;clearTimeout(idle);idle=null;
    const p=pending;
    if(p?.child===c)settle(p,fail(reason,p.mutating));
    // Admission reopens only after this worker's confirmed exit. Until then
    // queued sends wait (deadline-bounded); they are never dispatched to a
    // second worker while this one may still be alive.
    beginDeparture(c,0);
  }
  function scheduleIdle(){
    clearTimeout(idle);idle=null;
    if(closed||queued||pending||!child||departing||!idleMs)return;
    const owner=child;
    idle=setTimeout(()=>{
      idle=null;
      if(closed||queued||pending||child!==owner||departing)return;
      // PowerShell exits its ReadLine loop on EOF. Never signal an arbitrary PID.
      child=null;
      beginDeparture(owner,Math.max(1,retireTimeoutMs));
      try{owner.stdin.end();}catch{try{owner.kill();}catch{}}
    },idleMs);
    idle.unref?.();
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
    // 'close' also confirms death when spawn itself failed and 'exit' never fires.
    const onExit=()=>{
      const wasChild=child===c,wasDeparting=departing?.child===c;
      if(!wasChild&&!wasDeparting)return;
      const p=pending;
      confirmExit(c);
      if(wasChild&&p?.child===c)settle(p,fail('BRIDGE_EXITED',p.mutating));
    };
    c.on('exit',onExit);
    c.on('close',onExit);
    c.stdin.on('error',()=>invalidate(c,'BRIDGE_WRITE_FAILED'));
    return c;
  }
  // Wait for the departing worker, bounded by the send deadline. Returns
  // true (confirmed exit), false (exit unconfirmed, fail closed) or null
  // (deadline passed while waiting: never dispatch late).
  async function awaitDeparture(deadline){
    while(departing){
      const d=departing,remaining=deadline-Date.now();
      if(remaining<=0)return null;
      let timer;
      const confirmed=await Promise.race([
        d.done,
        new Promise(r=>{timer=setTimeout(()=>r(null),remaining);}),
      ]);
      clearTimeout(timer);
      if(confirmed===null)return null;
      if(confirmed===false)return false;
    }
    return true;
  }
  function send(payload,timeoutMs=10000){
    if(platform!=='win32'||closed)return Promise.resolve(fail('BRIDGE_UNAVAILABLE'));
    if(!payload||!OPS.has(payload.op)||queued>=8)return Promise.resolve(fail('BRIDGE_REQUEST_REFUSED'));
    const deadline=Date.now()+Math.max(100,Math.min(60000,Number(timeoutMs)||10000));
    let body;try{body=JSON.stringify({...payload,DeadlineMs:deadline,reqId:randomUUID()});}catch{return Promise.resolve(fail('BRIDGE_INVALID_REQUEST'));}
    if(body.length>MAX)return Promise.resolve(fail('BRIDGE_REQUEST_TOO_LARGE'));
    const reqId=JSON.parse(body).reqId;
    clearTimeout(idle);idle=null;queued++;
    const run=async()=>{
      const departed=await awaitDeparture(deadline);
      if(departed===null||closed||Date.now()>=deadline)return fail('BRIDGE_NOT_DISPATCHED');
      if(departed===false)return fail('BRIDGE_WORKER_EXIT_UNCONFIRMED');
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
    const c=child||departing?.child;
    if(child){const p=pending;child=null;if(p?.child===c)settle(p,fail('BRIDGE_CLOSED',p.mutating));}
    // Permanent even under retiring: kill the departing worker so close does
    // not hang on EOF, and queued sends see closed and never dispatch.
    if(c)beginDeparture(c,0);
  }};
}
