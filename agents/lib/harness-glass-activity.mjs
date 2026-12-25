// Display-only bridge from the authenticated Link workspace executor to the
// existing, single glass stage in the desktop executor. No task text, file paths,
// output, pixels, credentials or control grants cross this bridge. The one thing
// it carries besides status is a short excerpt of text that a write or edit really
// put in a file, so the glass can play it back; anything that looks secret is left out.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {looksSecret} from './secret-capture.mjs';

const TOOLS=new Set(['read','write','edit','search','command','exec','activate','processes','kill-process','screen-see','screen-act']);
const STATES=new Set(['RUNNING','VERIFIED','DONE','FAILED','UNKNOWN','WAITING','REFUSED']);
const MAX_BYTES=4096, TTL=6500, MAX_EXCERPT=120;
const SECRET_PATH=/(^|[\\/])(\.env[^\\/]*|\.npmrc|\.netrc|id_[a-z0-9]+|[^\\/]*(secret|credential|password|token|vault|apikey)[^\\/]*)$|\.(pem|key|pfx|p12|kdbx)$/i;
const SECRET_TEXT=/pass(word|wd|phrase)|l\u00f6senord|secret|token|api[_-]?key|authorization|bearer|cookie|private[ _-]?key|client[_-]?id|:\/\/[^\s/]+:[^\s/]+@|\b(sk|pk|rk|hf|gsk|xai|ghp|gho|ghs|ghu|github_pat|xox[abprs])[-_][A-Za-z0-9_-]{8,}|\bAKIA[0-9A-Z]{12,}|\bAIza[A-Za-z0-9_-]{20,}|\beyJ[A-Za-z0-9_-]{8,}\./i;
/** The start of what was written, or '' when the file or anything in the text looks secret. */
export function glassExcerpt(file,text){
  if(typeof text!=='string'||!text.trim()||SECRET_PATH.test(String(file||''))||SECRET_TEXT.test(text))return '';
  if((text.match(/[A-Za-z0-9_\-+/=]{20,}/g)||[]).some(looksSecret)||/[a-f0-9]{48,}/i.test(text))return '';
  return text.replace(/\r\n?/g,'\n').replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g,' ').slice(0,MAX_EXCERPT);
}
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
    return {id:v.id,tool:v.tool,state:v.state,at:v.at,active:v.active,
      ...(typeof v.text==='string'&&v.text&&v.text.length<=MAX_EXCERPT?{text:v.text}:{})};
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
export function createHarnessGlassPublisher({file=harnessGlassPath(),now=Date.now,write=writeSnapshot,every=setInterval,cancel=clearInterval,later=setTimeout}={}){
  const active=new Map();let timer=null,emitted=0;
  const emit=(event)=>{
    const turn=++emitted;
    try{write(file,{schema:1,...event,at:now(),active:active.size});}catch{/* display never changes execution */}
    // The excerpt does not stay on disk after the glass has had time to read it.
    if(event.text)later(()=>{if(turn===emitted){const {text:_text,...rest}=event;emit(rest);}},TTL)?.unref?.();
  };
  const beat=()=>{const v=[...active.values()].at(-1);if(v)emit(v);};
  async function during(tool,run,written){
    if(!file||!TOOLS.has(tool))return run();
    const id=randomUUID(),v={id,tool,state:'RUNNING'};
    active.set(id,v);emit(v);
    if(!timer){timer=every(beat,1000);timer.unref?.();}
    let terminal='FAILED';
    try{const result=await run();terminal=stateOf(result);return result;}
    finally{
      const text=written&&['VERIFIED','DONE'].includes(terminal)?glassExcerpt(written.path,written.text):'';
      active.delete(id);emit({id,tool,state:terminal,...(text?{text}:{})});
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
