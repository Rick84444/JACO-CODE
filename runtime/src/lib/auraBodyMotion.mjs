import {COUNT_ACTIONS,SOCIAL_MOTIONS,fingerCount,parseMotionIntent,normalizeMotionStyle} from './auraBodyLanguage.mjs';
// Presentation-only motion. Distances are metres in V31's authored Y-up stage.
export const BODY_ACTIONS=Object.freeze(['present-left','present-right','explain','advance','return','smile',...COUNT_ACTIONS,...SOCIAL_MOTIONS]);
export const WALK_DISTANCE=.48;
// Where a hand rests when she stands still: hanging a little out from the thigh and slightly forward, within the
// measured arm reach. The model's own rest pose holds the arms out like a mannequin (operator 2026-11-28).
export function relaxedHandTarget(shoulder,aPoseHand,reach){
  const out=Math.sign(aPoseHand.x-shoulder.x)||1;
  return {x:shoulder.x+out*.10,y:shoulder.y-.92*reach,z:shoulder.z+.05};
}
const clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v));
const ease=t=>{t=clamp(t);return t*t*(3-2*t);};
const mix=(a,b,t)=>a+(b-a)*t;
const STEP=.50,INTRO=.65;
const steps=[[.16,0],[.16,.32],[.48,.32],[.48,.48]];
export function sampleWalk(seconds,from=0,to=WALK_DISTANCE){
  const u=clamp((seconds-INTRO)/STEP,0,4),i=Math.min(3,Math.floor(u)),f=ease(u-i);
  const old=i?steps[i-1]:[0,0],next=steps[i];
  const left=mix(old[0],next[0],f)/WALK_DISTANCE,right=mix(old[1],next[1],f)/WALK_DISTANCE;
  const height=Math.sin(Math.PI*f)*.065;
  const l=from+(to-from)*left,r=from+(to-from)*right;
  // Continuous pelvis progression, independent of the foot swing easing.
  // The earlier midpoint-of-feet path stopped at every step boundary.
  const rootZ=mix(from,to,ease(u/4));
  // Transfer weight across double support with continuous first derivatives.
  let shift=(i%2===0?-1:1)*.035;
  const phase=u-i;
  if(i>0&&phase<.16)shift=mix(-shift,shift,ease((phase+.16)/.32));
  if(i<3&&phase>.84)shift=mix(shift,-shift,ease((phase-.84)/.32));
  if(i===3&&phase>.75)shift*=1-ease((phase-.75)/.25);
  if(u>=4)shift=0;
  const preparation=seconds<INTRO?-.035*ease(seconds/INTRO):0;
  return {rootZ,leftZ:l,rightZ:r,leftLift:next[0]!==old[0]?height:0,rightLift:next[1]!==old[1]?height:0,
    hipDrop:.045*Math.sin(Math.PI*clamp(u/4))**2,weightX:seconds<INTRO?preparation:shift,swing:Math.sin(Math.PI*u)*.12*Math.sin(Math.PI*u/4),wide:ease(seconds/INTRO),done:u>=4};
}
// When she shows something: the forearms come up over 0.9 s, hold for 1.3 s and go back down over 0.9 s.
export const PRESENT_TIMING=Object.freeze({raise:.9,hold:1.3,lower:.9});
export function samplePresentation(seconds,t=PRESENT_TIMING){
  return ease(seconds/t.raise)*(1-ease((seconds-t.raise-t.hold)/t.lower));
}
// Idle life (operator 2026-11-28: "she looks like a doll if she just stands there"): a centimetre of postural sway,
// a slow weight shift, breathing in the hands and a drift of the hair. Arm gestures belong to moments when she shows
// something (see samplePresentation), not to a loop while she stands. Animation only.
export function createIdleLife(){
  let time=0;
  const out={activity:'rest',shift:0,swayX:0,swayZ:0,handL:[0,0,0],handR:[0,0,0],hair:0};
  return {
    update(dt,_state={},reduced=false){
      dt=Number.isFinite(dt)?clamp(dt,0,.1):0;
      if(reduced){for(const k of ['shift','swayX','swayZ','hair'])out[k]=0;out.handL.fill(0);out.handR.fill(0);return out;}
      time+=dt;
      out.shift=Math.sin(time*.21)*.7;
      out.swayX=.006*Math.sin(time*.83)+.004*Math.sin(time*.31+1.1);
      out.swayZ=.008*Math.sin(time*.57+.4)+.004*Math.sin(time*1.13);
      const bl=Math.sin(time*1.05),br=Math.sin(time*1.05+.7);
      out.handL[0]=.006*bl;out.handL[1]=.004*Math.sin(time*2.1);out.handL[2]=.010*Math.sin(time*.61+.3);
      out.handR[0]=-.006*br;out.handR[1]=.004*Math.sin(time*2.1+.5);out.handR[2]=.010*Math.sin(time*.67+1.9);
      out.hair=.05*Math.sin(time*.47)+.025*Math.sin(time*1.21+.6);
      return out;
    }
  };
}
// Exponential smoothing for a 3-vector, so an arm never jumps between targets.
export function dampVector(current,target,dt,tau){
  const k=-Math.expm1(-clamp(Number.isFinite(dt)?dt:0,0,.1)/tau);
  for(let i=0;i<3;i++)current[i]+=(target[i]-current[i])*k;
  return current;
}
export function createBodyMotion(){
  let action=null,elapsed=0,position=0,wide=0,queue=[],style=normalizeMotionStyle(),smileRequested=false;
  function finish(){action=queue.shift()||null;elapsed=0;if(!action)smileRequested=false;}
  return {
    request(kind){
      let plan=parseMotionIntent(kind,{internal:true});if(!plan||action)return false;
      const withSmile=plan.length>1&&plan.at(-1)==='smile';if(withSmile)plan=plan.slice(0,-1);
      const skip=plan[0]==='advance'&&position===WALK_DISTANCE||plan[0]==='return'&&position===0;
      const steps=skip?plan.slice(1):plan;
      if(!steps.length)return false;
      action=steps[0];queue=steps.slice(1);smileRequested=withSmile;elapsed=0;return true;
    },
    setStyle(next){style=normalizeMotionStyle(next);},
    reset(){action=null;queue=[];smileRequested=false;elapsed=0;position=wide=0;},
    update(dt,reduced=false){
      if(reduced){this.reset();}
      elapsed+=(Number.isFinite(dt)?clamp(dt,0,.1):0)*(['advance','return'].includes(action)?1:style.pace);
      let pose={action,rootZ:position,leftZ:position,rightZ:position,leftLift:0,rightLift:0,hipDrop:0,weightX:0,swing:0,gesture:0,side:0,fingerCount:null,smileCue:0,headNod:0,headShake:0,wave:0,point:0,shrug:0,wide};
      if(action==='advance'||action==='return'){
        const target=action==='advance'?WALK_DISTANCE:0;
        const walk=sampleWalk(elapsed,position,target);
        pose={...pose,...walk};
        wide=Math.max(wide,walk.wide);
        if(walk.done){position=target;finish();}
      }else if(action){
        pose.fingerCount=fingerCount(action);
        const timing=pose.fingerCount!==null?{raise:.85,hold:2.1,lower:.85}:action==='nod'||action==='shake-head'?{raise:.18,hold:.85,lower:.32}:action==='wave'?{raise:.65,hold:1.55,lower:.65}:PRESENT_TIMING;
        const envelope=samplePresentation(elapsed,timing);
        const headOnly=['smile','nod','shake-head'].includes(action);
        pose.gesture=headOnly?0:envelope;
        const local=Math.max(0,elapsed-timing.raise);
        if(action==='nod')pose.headNod=.10*envelope*Math.sin(Math.PI*Math.min(1,local/timing.hold))**2;
        if(action==='shake-head')pose.headShake=.12*envelope*Math.sin(2*Math.PI*local/.78);
        if(action==='wave')pose.wave=envelope*Math.sin(2*Math.PI*local/.64);
        if(action==='point')pose.point=envelope;
        if(action==='shrug')pose.shrug=envelope;
        pose.smileCue=action==='smile'||smileRequested?envelope:0;
        pose.side=pose.fingerCount!==null||action==='wave'||action==='point'?-1:action==='present-left'?-1:action==='present-right'?1:0;
        if(elapsed>=timing.raise+timing.hold+timing.lower+.05)finish();
      }
      const targetWide=(action&&!['smile','nod','shake-head'].includes(action))||position>0?1:0;
      wide=mix(wide,targetWide,1-Math.exp(-clamp(dt||0,0,.1)*7));
      if(Math.abs(wide-targetWide)<.001)wide=targetWide;
      pose.wide=wide;return pose;
    }
  };
}
