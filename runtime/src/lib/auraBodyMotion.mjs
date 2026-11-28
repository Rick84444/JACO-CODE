// Presentation-only motion. Distances are metres in V31's authored Y-up stage.
export const BODY_ACTIONS=Object.freeze(['present-left','present-right','explain','advance','return']);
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
export function samplePresentation(seconds){
  return ease(seconds/.7)*(1-ease((seconds-2.25)/.8));
}
// Idle life (operator 2026-11-28: "she looks like a doll if she just stands there"). While nobody talks to her she
// does small everyday things on her own: clasps her hands in front or behind her back and shifts her weight; while
// she is thinking she clasps her hands in front. Always a postural sway and breathing in the hands. Animation only.
// Gestures that show the hand near the face are left out: the rig does not drive wrist rotation.
export const IDLE_ACTIVITIES=Object.freeze(['clasp','behind','shift']);
const IDLE_SPAN={clasp:[5,8],behind:[5,9],shift:[6,9]};
export function idleEnvelope(age,duration,fade=.85){
  if(!(duration>0))return 0;
  return ease(age/fade)*(1-ease((age-(duration-fade))/fade));
}
export function createIdleLife(seed=0x1d1e){
  let s=seed>>>0;
  const random=()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/4294967296;};
  let time=0,activity=null,side=1,age=0,duration=0,nextAt=2.5+random()*2,last=null,thinkFor=0,queue=[];
  const out={activity:'rest',clasp:0,behind:0,shift:0,side:1,swayX:0,swayZ:0,handL:[0,0,0],handR:[0,0,0],hair:0};
  function start(kind){activity=kind;age=0;side=random()<.5?-1:1;const [a,b]=IDLE_SPAN[kind];duration=a+random()*(b-a);last=kind;}
  return {
    update(dt,{mode='idle',busy=false}={},reduced=false){
      dt=Number.isFinite(dt)?clamp(dt,0,.1):0;
      if(reduced){activity=null;for(const k of ['clasp','behind','shift','swayX','swayZ','hair'])out[k]=0;out.handL.fill(0);out.handR.fill(0);out.activity='rest';return out;}
      time+=dt;
      const free=!busy&&(mode==='idle'||mode==='thinking');
      thinkFor=mode==='thinking'?thinkFor+dt:0;
      if(activity){
        age+=dt;
        // Speaking, listening or a body action ends an activity early, through its fade-out.
        if(!free&&age<duration-.85)age=duration-.85;
        if(activity==='clasp'&&mode==='thinking'&&age>duration-1)age=duration-1;
        if(age>=duration){activity=null;nextAt=time+(free?3+random()*6:4);}
      }else if(free&&thinkFor>1.2){start('clasp');}
      else if(free&&time>=nextAt){
        // Every activity comes round once per cycle, in a fresh order, never the same one twice in a row.
        if(!queue.length){queue=[...IDLE_ACTIVITIES];for(let i=queue.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[queue[i],queue[j]]=[queue[j],queue[i]];}if(queue[0]===last)queue.push(queue.shift());}
        start(queue.shift());
      }
      const e=activity?idleEnvelope(age,duration):0;
      out.activity=activity||'rest';out.side=side;
      out.clasp=activity==='clasp'?e:0;out.behind=activity==='behind'?e:0;
      out.shift=activity==='shift'?e*side:0;
      // Quiet stance: the body sways about a centimetre, the hands drift with the breath.
      out.swayX=.006*Math.sin(time*.83)+.004*Math.sin(time*.31+1.1);
      out.swayZ=.008*Math.sin(time*.57+.4)+.004*Math.sin(time*1.13);
      const bl=Math.sin(time*1.05),br=Math.sin(time*1.05+.7);
      out.handL[0]=.006*bl;out.handL[1]=.004*Math.sin(time*2.1);out.handL[2]=.012*Math.sin(time*.61+.3);
      out.handR[0]=-.006*br;out.handR[1]=.004*Math.sin(time*2.1+.5);out.handR[2]=.012*Math.sin(time*.67+1.9);
      // A slow drift of the hair.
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
  let action=null,elapsed=0,position=0,wide=0;
  return {
    request(kind){
      if(!BODY_ACTIONS.includes(kind))return false;
      if(action&&(action==='advance'||action==='return'))return false;
      if(kind==='advance'&&position===WALK_DISTANCE||kind==='return'&&position===0)return false;
      action=kind;elapsed=0;return true;
    },
    reset(){action=null;elapsed=0;position=wide=0;},
    update(dt,reduced=false){
      if(reduced){this.reset();}
      elapsed+=Number.isFinite(dt)?clamp(dt,0,.1):0;
      let pose={action,rootZ:position,leftZ:position,rightZ:position,leftLift:0,rightLift:0,hipDrop:0,weightX:0,swing:0,gesture:0,side:0,wide};
      if(action==='advance'||action==='return'){
        const target=action==='advance'?WALK_DISTANCE:0;
        const walk=sampleWalk(elapsed,position,target);
        pose={...pose,...walk};
        wide=Math.max(wide,walk.wide);
        if(walk.done){position=target;action=null;}
      }else if(action){
        pose.gesture=samplePresentation(elapsed);
        pose.side=action==='present-left'?-1:action==='present-right'?1:0;
        if(elapsed>=3.05)action=null;
      }
      const targetWide=action||position>0?1:0;
      wide=mix(wide,targetWide,1-Math.exp(-clamp(dt||0,0,.1)*7));
      if(Math.abs(wide-targetWide)<.001)wide=targetWide;
      pose.wide=wide;return pose;
    }
  };
}
