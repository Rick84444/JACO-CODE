// Final presentation layer: coordinate upper-face and smile channels without
// touching jaw, phonemes, lip closure, tongue or gaze. Not a muscle simulation.
export const COORDINATED_CHANNELS=Object.freeze([
 'eyeBlinkLeft','eyeBlinkRight','eyeSquintLeft','eyeSquintRight','eyeWideLeft','eyeWideRight',
 'cheekSquintLeft','cheekSquintRight','mouthSmileLeft','mouthSmileRight',
 'browInnerUp','browOuterUpLeft','browOuterUpRight','browDownLeft','browDownRight'
]);
const bound=(v,a=0,b=1)=>Number.isFinite(v)?Math.max(a,Math.min(b,v)):a;
const damp=(a,b,dt,tau)=>a+(b-a)*(-Math.expm1(-dt/tau));
export function createFaceCoordination(seed=0xa031){
 let rng=seed>>>0;
 const random=()=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng/4294967296;};
 let age=0,mode='',nextShift=0,bias=0,targetBias=0,relax=1,targetRelax=1,guard=0,engagement=0;
 const out=Object.fromEntries(COORDINATED_CHANNELS.map(n=>[n,0]));
 return {update(base,input={},delta=0,reduced=false){
  const dt=bound(delta,0,.1);
  if(reduced){age=0;mode='';nextShift=0;bias=targetBias=0;relax=targetRelax=1;guard=engagement=0;for(const n of COORDINATED_CHANNELS)out[n]=0;return out;}
  age+=dt;
  const next=input.mode||'idle',speaking=Boolean(input.speaking);
  if(next!==mode){mode=next;nextShift=age;}
  if(age>=nextShift){
   // Slow, non-periodic variation in resting expression; never randomize jaw or gaze.
   targetBias=(random()-.5)*.12;
   targetRelax=mode==='idle'?.52+random()*.42:mode==='listening'?.75+random()*.25:1;
   nextShift=age+1.8+random()*3.5;
  }
  bias=damp(bias,targetBias,dt,.55);relax=damp(relax,targetRelax,dt,.65);
  // Release more slowly than attack so lip closure is not pulled apart by a smile.
  const closure=speaking?Math.max(bound(input.close),bound(input.press)*.85):0;
  guard=damp(guard,closure,dt,closure>guard?.018:.11);
  const smileCue=bound(input.smileCue);
  engagement=damp(engagement,mode==='listening'?.03:0,dt,.22);
  const captured=bound(input.capturedBlend),neural=bound(input.neuralBlend);
  const procedural=(1-captured)*(1-neural);
  const read=n=>bound(base?.[n]);
  out.browInnerUp=read('browInnerUp');
  for(const [side,sign] of [['Left',1],['Right',-1]]){
   const blink=read('eyeBlink'+side);
   const upper=read('browOuterUp'+side),down=read('browDown'+side);
   // Lower the conflicting brow activation instead of stacking opposite poses.
   out['browOuterUp'+side]=Math.max(0,upper-down*.7);
   out['browDown'+side]=Math.max(0,down-upper*.7);
   const authoredSmile=read('mouthSmile'+side);
   const requestedSmile=Math.max(authoredSmile*(1-procedural+procedural*relax),.40*smileCue);
   // A strong closure gets immediate priority; the filtered guard controls release.
   const smile=bound(requestedSmile*(1+sign*bias*procedural)*(1-.82*Math.max(closure,guard)),0,.50);
   out['mouthSmile'+side]=smile;
   const cheek=bound(Math.max(read('cheekSquint'+side)*(1-procedural+procedural*relax),smile*.55,smileCue*.18),0,.38);
   const squint=bound(Math.max(read('eyeSquint'+side)*(1-procedural+procedural*relax),cheek*.8+engagement),0,.42);
   out['eyeBlink'+side]=blink;
   out['cheekSquint'+side]=cheek;
   out['eyeSquint'+side]=squint*(1-blink);
   out['eyeWide'+side]=read('eyeWide'+side)*(1-blink)*(1-squint);
  }
  return out;
 }};
}
