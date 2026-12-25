// Display-only bridge from the authenticated Link workspace executor to the
// existing, single glass stage in the desktop executor. No task text, input,
// file paths, output, pixels, credentials or control grants cross this bridge.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const TOOLS=new Set(['read','write','edit','search','command','exec','activate','processes','kill-process','screen-see','screen-act']);
const STATES=new Set(['RUNNING','VERIFIED','DONE','FAILED','UNKNOWN','WAITING','REFUSED']);
const MAX_BYTES=4096, TTL=6500;
export const harnessGlassPath=(env=process.env)=>env.JACO_DATA_DIR?path.join(env.JACO_DATA_DIR,'work-window','harness-glass.json'):null;

function writeSnapshot(file,value){
  if(!file)return;
  const dir=path.dirname(file);
  if(!fs.existsSync(dir))fs.mkdirSync(dir,{recursive:true});
  if(!fs.lstatSync(dir).isDirectory()||fs.lstatSync(dir).isSymbolicLink())return;
  const scratch=file+'.'+randomUUID()+'.tmp';
  let owned=false;
  try {
    const fd=fs.openSync(scratch,'wx',0o600);owned=true;
    try{fs.writeFileSync(fd,JSON.stringify(value));}finally{fs.closeSync(fd);}
    fs.renameSync(scratch,file);owned=false;
  }finally{if(owned&&fs.existsSync(scratch))fs.unlinkSync(scratch);}
}
export function readHarnessGlass(file,now=Date.now()){
  if(!file)return null;
  try{
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.size>MAX_BYTES)return null;
    const raw=fs.readFileSync(file);
    if(raw.length>MAX_BYTES)return null;
    const v=JSON.parse(raw);
    if(v?.schema!==1||!TOOLS.has(v.tool)||!STATES.has(v.state)||!Number.isSafeInteger(v.at)||v.at>now||now-v.at>TTL||
      !Number.isSafeInteger(v.active)||v.active<0||v.active>1000||typeof v.id!=='string'||!/^[a-f0-9-]{36}$/.test(v.id))return null;
    return {id:v.id,tool:v.tool,state:v.state,at:v.at,active:v.active};
  }catch{return null;}
}
function stateOf(result){
  const status=result?.status??result?.state;
  if(['MANDATE_REQUIRED','REJECTED'].includes(status))return 'REFUSED';
  if(['NEEDS_APPROVAL','WAITING_FOR_TURN','PENDING_APPROVAL','PENDING'].includes(status))return 'WAITING';
  if(result?.outcomeUnknown===true||status==='UNKNOWN')return 'UNKNOWN';
  if(result?.success===false||result?.ok===false||result?.isError===true||status==='FAILED')return 'FAILED';
  if(['ACCEPTED','RUNNING'].includes(status))return 'WAITING';
  return result?.verified===true?'VERIFIED':'DONE';
}
export function createHarnessGlassPublisher({file=harnessGlassPath(),now=Date.now,write=writeSnapshot,every=setInterval,cancel=clearInterval}={}){
  const active=new Map();let timer=null;
  const emit=(event)=>{try{write(file,{schema:1,...event,at:now(),active:active.size});}catch{/* display never changes execution */}};
  const beat=()=>{const v=[...active.values()].at(-1);if(v)emit(v);};
  async function during(tool,run){
    if(!file||!TOOLS.has(tool))return run();
    const id=randomUUID(),v={id,tool,state:'RUNNING'};
    active.set(id,v);emit(v);
    if(!timer){timer=every(beat,1000);timer.unref?.();}
    let terminal='FAILED';
    try{const result=await run();terminal=stateOf(result);return result;}
    finally{
      active.delete(id);emit({id,tool,state:terminal});
      if(!active.size){cancel(timer);timer=null;}
    }
  }
  return {during,stop(){cancel(timer);timer=null;active.clear();}};
}
export function startHarnessGlassWatcher({file=harnessGlassPath(),show,now=Date.now,every=setInterval,cancel=clearInterval}={}){
  if(!file||typeof show!=='function')return ()=>{};
  let last='',lastShown=0;
  const tick=()=>{const v=readHarnessGlass(file,now());if(!v){last='';return;}
    const key=v.id+':'+v.state+':'+v.active;
    if(key!==last||(v.state==='RUNNING'&&now()-lastShown>=2500)){last=key;lastShown=now();try{show(v);}catch{/* visual only */}}
  };
  tick();const timer=every(tick,400);timer.unref?.();return ()=>cancel(timer);
}
