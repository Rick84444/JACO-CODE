import {createRecordedMotion,loadMotionLibrary} from './auraRecordedMotion.mjs';
// Stage-aligned, shoulder-relative vectors in units of measured arm reach.
// x points to the performer's left; y up; z forward. No absolute body dimensions.
export const BODY_CHANNELS=Object.freeze(['leftWristX','leftWristY','leftWristZ','leftElbowX','leftElbowY','leftElbowZ','rightWristX','rightWristY','rightWristZ','rightElbowX','rightElbowY','rightElbowZ']);
const N=BODY_CHANNELS.length;
const modes=['idle','listening','speaking'];
export function parseBodyCapture(raw){
 if(raw?.schema!=='jaco.body-capture.v1'||raw.source!=='authorized-video'||!Array.isArray(raw.channels)||raw.channels.length!==N||raw.channels.some((n,i)=>n!==BODY_CHANNELS[i])||!Array.isArray(raw.clips)||raw.clips.length<1||raw.clips.length>6)return null;
 const clips=[];
 for(const c of raw.clips){
  if(!modes.includes(c?.mode)||typeof c.id!=='string'||!/^[a-zA-Z0-9_-]{1,48}$/.test(c.id)||clips.some(x=>x.id===c.id)||!Array.isArray(c.frames)||c.frames.length<20||c.frames.length>1801)return null;
  let previous=-1;
  for(const frame of c.frames){
   if(!Array.isArray(frame)||frame.length!==N+1||!frame.every(Number.isFinite)||frame[0]<=previous||frame[0]<0||frame[0]>30||previous>=0&&frame[0]-previous>.15)return null;
   for(const k of [1,7]){
    const wrist=frame.slice(k,k+3),elbow=frame.slice(k+3,k+6);
    if(Math.hypot(...wrist)>1.12||Math.hypot(...elbow)>.76||Math.hypot(...elbow)<.20||Math.hypot(...wrist.map((v,i)=>v-elbow[i]))>.76)return null;
   }
   previous=frame[0];
  }
  if(c.frames[0][0]!==0||previous<3)return null;
  clips.push({id:c.id,mode:c.mode,duration:previous,frames:c.frames.map(f=>Float32Array.from(f))});
 }
 return clips;
}
export function createBodyCapture(clips=[]){return createRecordedMotion(clips,N);}
export function loadBodyCapture(signal){return loadMotionLibrary('/api/aura/motion/body-capture',parseBodyCapture,signal);}
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
// Retarget the capture to this avatar's own arm length; the IK solver preserves bone lengths.
// Reject unreliable near-collinear elbow planes rather than inventing bend directions.
export function capturedArmTarget(weights,side,reach,shoulder){
 if(!weights||weights.length!==N||!Number.isFinite(reach)||reach<=0||!shoulder||!shoulder.every(Number.isFinite))return null;
 const k=side==='Left'?0:side==='Right'?6:-1;if(k<0)return null;
 const sign=side==='Left'?1:-1;
 const w=Array.from(weights.slice(k,k+3)),e=Array.from(weights.slice(k+3,k+6));
 if(!w.every(Number.isFinite)||!e.every(Number.isFinite))return null;
 // Keep early upper-body clips beside the same side of the torso. Crossing the torso
 // and object contact require a separate collision/contact solver.
 w[0]=sign*clamp(sign*w[0],.06,.96);w[1]=clamp(w[1],-.98,.42);w[2]=clamp(w[2],-.12,.90);
 const d=Math.hypot(...w);if(d<.12)return null;
 const dir=w.map(v=>v/d),along=e.reduce((s,v,i)=>s+v*dir[i],0),pole=e.map((v,i)=>v-dir[i]*along);
 const len=Math.hypot(...pole);if(len<.025)return null;
 const r=Math.min(d,.97)*reach;
 return {target:dir.map((v,i)=>shoulder[i]+v*r),pole:pole.map(v=>v/len)};
}
