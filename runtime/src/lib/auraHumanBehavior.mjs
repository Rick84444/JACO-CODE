import {normalizeMotionStyle} from './auraBodyLanguage.mjs';
// Presentation director: one clock, bounded cues, no authority or tool execution.
// All channels describe animation, never claims about the runtime's actual reasoning.
const clamp=(v,a=0,b=1)=>Number.isFinite(v)?Math.max(a,Math.min(b,v)):0;
const damp=(a,b,dt,tau)=>a+(b-a)*(-Math.expm1(-dt/tau));
const smooth=x=>{x=clamp(x);return x*x*(3-2*x);};
const pulse=(t,start,duration)=>{const u=(t-start)/duration;return u>0&&u<1?Math.sin(Math.PI*u)**2:0;};
// The eye target is a stage direction, not a detected user's eye position.
// Compensate for the *rendered* head angle (including the outer head spring),
// so the eye pose does not follow a stale internal head target.
export function resolveEyeFixation(attentionX,attentionY,renderedYaw,renderedPitch){
 const x=clamp(attentionX,-.35,.35),y=clamp(attentionY,-.18,.18);
 return {x:clamp((x-clamp(renderedYaw,-.5,.5)*1.04)*1.6,-.38,.38),
         y:clamp((y-clamp(renderedPitch,-.5,.5)*1.08)*1.5,-.22,.22)};
}
// Eye-morph gain applied to the fixation above. A glance (fixation about .3) now turns the eyes to roughly
// half their range instead of into the corners; the limits keep the iris clear of the lids.
export const EYE_GAIN_X=1.45,EYE_GAIN_Y=1.35,EYE_LIMIT_X=.6,EYE_LIMIT_Y=.45;
// Fixational eye movement: the eyes hold still for 0.35-1.4 s, then make a small jump (a microsaccade)
// to a new nearby point. Deterministic for a seed; offsets are in eye-morph units.
export function createMicroSaccades(seed=0x5acc){
  let s=seed>>>0,next=0,x=0,y=0;
  const random=()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/4294967296;};
  return {update(time,reduced=false){
    if(reduced||!Number.isFinite(time)){x=y=0;return {x,y};}
    if(time>=next){x=(random()-.5)*.07;y=(random()-.5)*.05;next=time+.35+random()*1.05;}
    return {x,y};
  }};
}
export function createHumanBehavior(seed=0xa031){
  let s=seed>>>0;
  const random=()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/4294967296;};
  let time=0,mode='idle',age=0,attentionX=0,attentionY=0,nextGlance=3.5,glanceUntil=0,glanceX=0,glanceY=0;
  let hadPresentationTarget=false, viewerHoldUntil=0;
  let cue=null,priorLevel=0,accent=0,accentPeak=0,nextAccent=0,accentAt=-10,breathPhase=0,headX=0,headY=0,oldHeadX=0,oldHeadY=0,hairX=0,hairY=0,weight=0,nextWeight=4,weightTarget=0;
  let brow=0,smile=0,cheek=0,roll=0,nodPose=0,style=normalizeMotionStyle();
  let nextIdleGesture=6.5,idleGestureAt=-20,idleGestureKind=0,shoulderLift=0,smilePulse=0,tiltPulse=0;
  // Variation (review 2026-12-03): no gesture, glance or expression repeats with the same size and tempo.
  let idleGestureAmp=1,idleGestureDur=2.1,glanceTau=.065,moodSmile=0,moodBrow=0,inhaleAt=-10;
  let micro={kind:-1,at:-20,dur:1,amp:0,side:1},nextMicro=5;
  const out={mode:'idle',headYaw:0,headPitch:0,headRoll:0,eyeX:0,eyeY:0,attentionX:0,attentionY:0,brow:0,smile:0,cheek:0,breath:0,handBeat:0,weight:0,hairYaw:0,hairPitch:0,accent:0,shoulderLift:0,inhale:0,smileAsym:0,lipPress:0,shiftEvent:0};
  function neutral(){for(const key of Object.keys(out))if(key!=='mode')out[key]=0;out.mode='idle';return out;}
  return {
    setStyle(next){style=normalizeMotionStyle(next);},
    cue(action){
      if(!['present-left','present-right','explain','advance','return'].includes(action))return false;
      cue={action,until:time+2.7};return true;
    },
    update(input={},delta=.033,reduced=false){
      const dt=clamp(delta,0,.1);
      if(reduced){hadPresentationTarget=false;viewerHoldUntil=0;micro={kind:-1,at:-20,dur:1,amp:0,side:1};moodSmile=moodBrow=0;inhaleAt=-10;cue=null;mode='idle';age=0;accent=accentPeak=0;accentAt=-10;priorLevel=0;headX=headY=oldHeadX=oldHeadY=attentionX=attentionY=hairX=hairY=weight=0;weightTarget=0;brow=smile=cheek=roll=nodPose=0;glanceUntil=0;nextGlance=time+3;nextWeight=time+4;nextIdleGesture=time+6;idleGestureAt=-20;shoulderLift=smilePulse=tiltPulse=0;return neutral();}
      time+=dt;
      // Listening interrupts a presentation's attention, speaking wins over work telemetry.
      const next=input.listening?'listening':input.speaking?'speaking':input.phase==='awaiting_decision'?'decision':input.phase==='verifying'?'verifying':input.active||input.phase==='analyzing'?'thinking':'idle';
      // People take a breath before they start to speak.
      if(next!==mode){if(mode==='listening'&&(next==='thinking'||next==='verifying'||next==='speaking'))viewerHoldUntil=time+.85;if(next==='speaking')inhaleAt=time;mode=next;age=0;glanceUntil=0;nextGlance=time+2.8+random()*2.2;if(mode==='listening')cue=null;}
      else age+=dt;
      if(cue&&time>=cue.until)cue=null;
      const level=input.speaking&&!input.listening?clamp(input.level):0;
      const rise=Math.max(0,level-priorLevel);
      priorLevel=level;
      accent*=Math.exp(-dt/.19);
      if(mode==='speaking'&&rise>.085&&time>=nextAccent){accent=accentPeak=Math.min(1,rise*2.7);accentAt=time;nextAccent=time+.62+random()*.35;}
      if(mode!=='speaking'){accent=accentPeak=0;accentAt=-10;}
      const explicitX=clamp(input.x,-1,1),explicitY=clamp(input.y,-1,1);
      const hasTarget=Math.abs(explicitX)+Math.abs(explicitY)>.035;
      const presentationTarget=mode!=='listening'&&hasTarget;
      if(hadPresentationTarget&&!presentationTarget){glanceUntil=0;nextGlance=Math.max(nextGlance,time+1.6);viewerHoldUntil=Math.max(viewerHoldUntil,time+1.6);}
      hadPresentationTarget=presentationTarget;
      if(time>=nextGlance){
        const direction=random()<.5?-1:1;
        const idle=mode==='idle'||mode==='thinking'||mode==='verifying';
        glanceX=direction*(idle?.22+random()*.12:.055+random()*.06);glanceY=(random()-.55)*(idle?.20:.07);
        glanceUntil=time+(idle?1.7+random()*1.25:.26+random()*.38);
        glanceTau=.045+random()*.07; // some glances are quick, some lazy
        nextGlance=time+(mode==='listening'?4.4:idle?5.0:2.9)+random()*3.8;
      }
      if(mode==='idle'&&time>=nextIdleGesture){idleGestureAt=time;idleGestureKind=Math.floor(random()*3);idleGestureAmp=.55+random()*.6;idleGestureDur=1.5+random()*1.4;nextIdleGesture=time+7+random()*8;}
      const idleEnvelope=mode==='idle'?pulse(time,idleGestureAt,idleGestureDur)*idleGestureAmp:0;
      // Small facial events between words or while she listens: a one-sided smile, a brow flash, pressed lips.
      if(mode!=='speaking'&&time>=nextMicro){micro={kind:Math.floor(random()*3),at:time,dur:.6+random()*1.1,amp:.5+random()*.5,side:random()<.5?-1:1};nextMicro=time+5+random()*8;}
      const microEnvelope=mode!=='speaking'?pulse(time,micro.at,micro.dur)*micro.amp:0;
      // Slow mood drift (mean-reverting random walk) so the resting face is never exactly the same.
      const rootDt=Math.sqrt(dt);
      moodSmile=clamp(moodSmile-moodSmile*dt/7+(random()-.5)*rootDt*.06,-.07,.07);
      moodBrow=clamp(moodBrow-moodBrow*dt/5+(random()-.5)*rootDt*.03,-.025,.03);
      shoulderLift=damp(shoulderLift,idleGestureKind===0?idleEnvelope:0,dt,.22);
      smilePulse=damp(smilePulse,idleGestureKind===1?idleEnvelope:0,dt,.25);
      tiltPulse=damp(tiltPulse,idleGestureKind===2?idleEnvelope:0,dt,.28);
      let tx=0,ty=0;
      if(mode!=='listening'&&hasTarget){tx=explicitX*.35;ty=-explicitY*.18;}
      else if(mode!=='listening'&&cue&&(cue.action==='present-left'||cue.action==='present-right'))tx=cue.action==='present-left'?-.28:.28;
      else if(time<viewerHoldUntil){/* hold viewer fixation across a conversational turn */}
      else if(mode==='thinking'&&age>.32&&age<1.65){tx=.11;ty=.055;}
      else if(time<glanceUntil&&(mode==='listening'||!hasTarget)){tx=glanceX;ty=glanceY;}
      attentionX=damp(attentionX,tx,dt,glanceTau);attentionY=damp(attentionY,ty,dt,glanceTau*1.15);
      headX=damp(headX,attentionX*(mode==='idle'||mode==='thinking'||mode==='verifying'?.84:.72),dt,.28);headY=damp(headY,attentionY*.75,dt,.27);
      const nod=mode==='listening'?pulse(age,.55,.72)*.045:mode==='speaking'?pulse(time,accentAt+.045,.4)*accent*.028:0;
      const breathRate=mode==='speaking'?.82:mode==='listening'?1.04:.94;
      breathPhase=(breathPhase+dt*breathRate)%(Math.PI*2);
      const inhale=pulse(time,inhaleAt,.55);
      const breath=Math.sin(breathPhase)*.75+.16*Math.sin(2*breathPhase-.5)+inhale*.9;
      // A weight shift in the chair; its size is reported once so the stage can play a matching creak.
      out.shiftEvent=0;
      if(time>=nextWeight){const previous=weightTarget;weightTarget=(random()-.5)*.026;nextWeight=time+4+random()*5;const moved=Math.abs(weightTarget-previous);if(moved>.008)out.shiftEvent=clamp(moved/.026);}
      weight=damp(weight,weightTarget,dt,.95);
      // Secondary hair lag follows head acceleration; no constant wind oscillation.
      const dx=dt>0?(headX-oldHeadX)/dt:0,dy=dt>0?(headY-oldHeadY)/dt:0;
      oldHeadX=headX;oldHeadY=headY;
      hairX=damp(hairX,clamp(-dx*.06,-.07,.07),dt,.16);
      hairY=damp(hairY,clamp(-dy*.05,-.055,.055),dt,.18);
      nodPose=damp(nodPose,nod,dt,.085);
      roll=damp(roll,clamp(-headX*.12+(mode==='listening'?.018:0)+tiltPulse*.075,-.095,.095),dt,.22);
      out.mode=mode;out.headYaw=headX;out.headPitch=headY+nodPose;out.headRoll=roll;
      out.attentionX=attentionX;out.attentionY=attentionY;
      const eyes=resolveEyeFixation(attentionX,attentionY,headX,headY+nodPose);
      out.eyeX=eyes.x;out.eyeY=eyes.y;
      const tone=mode==='speaking'?input.presentationTone:'neutral';
      // A subtle orienting response at listening onset; not semantic agreement,
      // emotion recognition, or a claim that the operator's words were understood.
      const orienting=mode==='listening'?pulse(age,.10,.95)*.042:0;
      const browTarget=clamp((mode==='decision'?.075:mode==='listening'?.035:0)+orienting+accent*.065+((tone==='focused'||tone==='concerned')?.025:0)+moodBrow+(micro.kind===1?microEnvelope*.11:0),0,.15);
      // A friendly resting expression with smiling eyes (operator 2026-11-28); concern still reads as serious.
      const smileTarget=mode==='listening'?.36:mode==='speaking'?(tone==='warm'?.30:tone==='concerned'?.03:.20)+accent*.04:mode==='decision'?.12:.27+.035*Math.sin(time*.7)+.15*smilePulse;
      brow=damp(brow,clamp(browTarget*style.expressiveness,0,.15),dt,.17/style.pace);smile=damp(smile,clamp((smileTarget+(mode==='speaking'?0:moodSmile))*style.expressiveness,0,.45),dt,.45/style.pace);
      out.smileAsym=micro.kind===0?microEnvelope*.45*micro.side:0;
      out.lipPress=micro.kind===2?microEnvelope*.32:0;out.inhale=inhale;
      cheek=damp(cheek,clamp(smile*.62+accent*.027,0,.24),dt,.19);
      out.brow=brow;out.smile=smile;out.cheek=cheek;
      out.breath=breath;out.handBeat=mode==='speaking'?pulse(time,accentAt+.07,.65)*accentPeak:0;
      out.shoulderLift=shoulderLift;out.weight=weight;out.hairYaw=hairX;out.hairPitch=hairY;out.accent=accent;
      return out;
    }
  };
}
