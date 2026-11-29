// Optional, explicitly installed local recorded motion. No camera, network provider,
 // or executable instructions in the data. A clip is never proof of human realism.
export const RECORDED_CHANNELS=Object.freeze(['eyeBlinkLeft','eyeBlinkRight','eyeSquintLeft','eyeSquintRight','eyeWideLeft','eyeWideRight','browInnerUp','browOuterUpLeft','browOuterUpRight','browDownLeft','browDownRight','mouthSmileLeft','mouthSmileRight','cheekSquintLeft','cheekSquintRight']);
const modes=['idle','listening','speaking'];
const N=RECORDED_CHANNELS.length, MAX_BYTES=2*1024*1024;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const ease=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};
export function parseRecordedMotion(raw){
 if(raw?.schema!=='jaco.recorded-motion.v1'||raw.source!=='authorized-video'||!Array.isArray(raw.channels)||raw.channels.length!==N||raw.channels.some((n,i)=>n!==RECORDED_CHANNELS[i])||!Array.isArray(raw.clips)||raw.clips.length<1||raw.clips.length>6)return null;
 const clips=[];
 for(const clip of raw.clips){
  if(!modes.includes(clip?.mode)||typeof clip.id!=='string'||!/^[a-zA-Z0-9_-]{1,48}$/.test(clip.id)||clips.some(c=>c.id===clip.id)||!Array.isArray(clip.frames)||clip.frames.length<20||clip.frames.length>1801)return null;
  let previous=-1;
  for(const frame of clip.frames){
   if(!Array.isArray(frame)||frame.length!==1+N||!frame.every(Number.isFinite)||frame[0]<=previous||frame[0]<0||frame[0]>30||previous>=0&&frame[0]-previous>.15||frame.slice(1).some(v=>v<0||v>1))return null;
   previous=frame[0];
  }
  if(clip.frames[0][0]!==0||previous<3)return null;
  clips.push({id:clip.id,mode:clip.mode,duration:previous,frames:clip.frames.map(f=>Float32Array.from(f))});
 }
 return clips;
}
function sample(c,t,out){
 const frames=c.frames;let a=0,b=frames.length-1;
 while(b-a>1){const m=(a+b)>>1;if(frames[m][0]<=t)a=m;else b=m;}
 const u=clamp((t-frames[a][0])/(frames[b][0]-frames[a][0]),0,1);
 for(let i=0;i<out.length;i++)out[i]=frames[a][i+1]+(frames[b][i+1]-frames[a][i+1])*u;
}
export function createRecordedMotion(clips=[],channels=N){
 let library=clips,mode=null,clip=null,nextClip=null,time=0,blend=0,sequence=0;
 const weights=new Float32Array(channels),a=new Float32Array(channels),b=new Float32Array(channels),prior=new Float32Array(channels);
 let transition=1;
 const out={weights,blend:0,active:false,id:null};
 const fade=.65;
 function choose(m,avoid=null){const list=library.filter(c=>c.mode===m);if(!list.length)return null;const eligible=list.filter(c=>c!==avoid);return (eligible.length?eligible:list)[sequence++%(eligible.length||list.length)];}
 return {
  setLibrary(c){library=c||[];mode=null;},
  update(m,delta,reduced=false,blocked=false){
   const dt=Number.isFinite(delta)?clamp(delta,0,.1):0;
   if(reduced){clip=nextClip=null;mode=null;time=blend=0;transition=1;weights.fill(0);out.blend=0;out.active=false;out.id=null;return out;}
   const requested=blocked?null:m;
   if(requested!==mode){prior.set(weights);mode=requested;clip=choose(mode);nextClip=null;time=0;transition=0;}
   if(clip){
    time+=dt;
    if(time>=clip.duration){clip=nextClip||choose(mode,clip);nextClip=null;time=fade;}
    sample(clip,time,a);
    if(time>clip.duration-fade){
     nextClip=nextClip||choose(mode,clip);
     const overlap=time-(clip.duration-fade);
     sample(nextClip,overlap,b);
     const u=ease(overlap/fade);for(let i=0;i<channels;i++)a[i]+=(b[i]-a[i])*u;
    }
    transition=clamp(transition+dt/fade,0,1);
    const u=ease(transition);for(let i=0;i<channels;i++)weights[i]=prior[i]+(a[i]-prior[i])*u;
   }
   blend+=(Number(Boolean(clip))-blend)*(-Math.expm1(-dt/.22));
   if(!clip&&blend<.001){blend=0;weights.fill(0);}
   out.blend=blend;out.active=Boolean(clip);out.id=clip?.id||null;return out;
  }
 };
}
export async function loadMotionLibrary(url,parser,signal){
 try{
  const r=await fetch(url,{signal,cache:'no-store'});
  if(!r.ok||!r.body||Number(r.headers.get('content-length'))>MAX_BYTES)return null;
  const reader=r.body.getReader(),decoder=new TextDecoder();let size=0,body='';
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BYTES){await reader.cancel();return null;}body+=decoder.decode(value,{stream:true});}body+=decoder.decode();}
  finally{reader.releaseLock();}
  return parser(JSON.parse(body));
 }catch{return null;}
}

export function loadRecordedMotion(signal){return loadMotionLibrary('/api/aura/motion/recorded',parseRecordedMotion,signal);}
