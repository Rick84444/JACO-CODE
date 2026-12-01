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
const forwardSteps=[[.16,0],[.16,.34],[.48,.34],[.48,.48]];
const backwardSteps=[[0,.13],[.29,.13],[.29,.48],[.48,.48]];
export const WALK_TIMING=Object.freeze({
  forward:Object.freeze([.27,.43,.39,.44,.32]),
  backward:Object.freeze([.32,.44,.43,.48,.36]),
});
export function sampleWalk(seconds,from=0,to=WALK_DISTANCE){
  const reverse=to<from, timings=reverse?WALK_TIMING.backward:WALK_TIMING.forward;
  const steps=reverse?backwardSteps:forwardSteps;
  const intro=timings[0], walking=timings[1]+timings[2]+timings[3]+timings[4];
  const progress=clamp((seconds-intro)/walking);
  let i=0, stepTime=Math.max(0,seconds-intro);
  while(i<3&&stepTime>=timings[i+1]) stepTime-=timings[++i];
  const phase=clamp(stepTime/timings[i+1]),u=i+phase,f=ease(phase);
  const old=i?steps[i-1]:[0,0],next=steps[i];
  const left=mix(old[0],next[0],f)/WALK_DISTANCE,right=mix(old[1],next[1],f)/WALK_DISTANCE;
  const leftMoves=next[0]!==old[0],rightMoves=next[1]!==old[1];
  const flight=Math.sin(Math.PI*phase)**2;
  const height=flight*(reverse?.041:i===3?.029:.052);
  const ankle=(reverse?-.7:1)*Math.sin(2*Math.PI*phase)*flight*.23;
  const l=from+(to-from)*left,r=from+(to-from)*right;
  const rootZ=mix(from,to,ease(progress));
  const direction=reverse?-1:1;
  const movement=progress===1?0:Math.sin(Math.PI*progress)**.85;
  const support=progress===1?0:direction*-.032*Math.sin(Math.PI*(u+.22))*(1-ease((u-3.45)/.55));
  const preparation=direction*-.032*Math.sin(Math.PI*.22)*ease(seconds/intro);
  const swing=direction*(reverse?.058:.085)*Math.sin(Math.PI*u)*movement;
  return {rootZ,leftZ:l,rightZ:r,leftLift:leftMoves?height:0,rightLift:rightMoves?height:0,
    leftPitch:leftMoves?ankle:0,rightPitch:rightMoves?ankle:0,
    hipDrop:(.015+.010*flight)*movement,weightX:seconds<intro?preparation:support,
    torsoYaw:-swing*.55,torsoPitch:direction*.065*movement,torsoRoll:support*.7,
    swing,wide:ease(seconds/intro),done:progress>=1};
}
// How close the stage camera stands: 0 shows the whole figure, 1 frames her from the waist up. She is framed closer
// while a conversation goes on and for a little after it; walking and standing idle are seen whole.
export const STAGE_FRAMING=Object.freeze({linger:8,tau:.7});
export function createStageFraming(timing=STAGE_FRAMING){
  let quiet=Infinity,close=0;
  return {
    update(dt,{conversing=false,moving=false}={},reduced=false){
      if(reduced){quiet=Infinity;close=0;return 0;}
      dt=Number.isFinite(dt)?clamp(dt,0,.1):0;
      quiet=conversing?0:quiet+dt;
      const target=!moving&&quiet<timing.linger?1:0;
      close+=(target-close)*(-Math.expm1(-dt/timing.tau));
      if(close<1e-4)close=0;
      return close;
    }
  };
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
  let blend=1;
  const out={activity:'rest',shift:0,swayX:0,swayZ:0,chestPitch:0,chestRoll:0,handL:[0,0,0],handR:[0,0,0],hair:0};
  return {
    update(dt,state={},reduced=false){
      dt=Number.isFinite(dt)?clamp(dt,0,.1):0;
      if(reduced){for(const k of ['shift','swayX','swayZ','chestPitch','chestRoll','hair'])out[k]=0;out.activity='rest';out.handL.fill(0);out.handR.fill(0);return out;}
      time+=dt;
      blend+=((state.walking?0:1)-blend)*(-Math.expm1(-dt/.32));
      const shift=Math.sin(time*.47)+.31*Math.sin(time*.25+.7);
      out.activity=state.walking?'walking':state.mode==='thinking'||state.mode==='verifying'?'attending':'rest';
      out.shift=blend*shift*.76;
      out.swayX=blend*(.010*Math.sin(time*.83)+.006*Math.sin(time*.31+1.1));
      out.swayZ=blend*(.008*Math.sin(time*.57+.4)+.004*Math.sin(time*1.13));
      out.chestPitch=blend*(.017*Math.sin(time*1.16)+.012*Math.sin(time*.49+.6));
      out.chestRoll=blend*.033*shift;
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

// Relaxed fingers follow the measured authored bend, not an assumed bone axis.
// The little and ring fingers curl more than the index; small phase offsets avoid a synchronized hand.
export function relaxedFingerCurl(digit,index,bend,open=0,beat=0,phase=0){
  const base={Index:.13,Middle:.17,Ring:.21,Pinky:.25,Thumb:.055}[digit]??.12;
  const joint=[.72,1,.48][index]??0;
  const flex=Math.max(0,base-Math.max(0,bend-.18)*.22)*joint;
  const ripple=Math.sin(phase+index*.8+(['Index','Middle','Ring','Pinky','Thumb'].indexOf(digit))*.57)*.018;
  return Math.max(-.035,Math.min(.31,flex*(1-.82*clamp(open))+.028*clamp(beat,-1,1)*joint+ripple*joint));
}
