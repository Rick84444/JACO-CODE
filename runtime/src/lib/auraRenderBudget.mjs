// Observes delivered render intervals, not GPU utilization or GPU completion.
// Changes only pixel budget; the animation and audio clocks remain untouched.
export function createRenderBudget({targetMs=1000/30}={}){
 const scales=[1,.85,.7];
 let tier=0,last=null,samples=[],lastChange=-Infinity,good=0,bad=0;
 let snapshot=null;
 return {
  reset(){last=null;samples=[];good=bad=0;snapshot=null;},
  observe(now,{economy=false,still=false}={}){
   if(!Number.isFinite(now)||still||economy){this.reset();return false;}
   if(last===null||now<=last){last=now;samples=[];good=bad=0;return false;}
   const dt=now-last;last=now;
   samples.push(dt);
   if(samples.length<45)return false;
   const sorted=samples.slice().sort((a,b)=>a-b);
   const elapsed=samples.reduce((a,b)=>a+b,0);
   const p95=sorted[Math.ceil(sorted.length*.95)-1];
   const mean=elapsed/samples.length;
   snapshot={fps:1000/mean,p95Ms:p95,meanMs:mean,sampleCount:samples.length,at:now,scale:scales[tier]};
   samples=[];
   if(mean>targetMs*1.35||p95>targetMs*1.8){bad++;good=0;}
   else if(mean<=targetMs*1.1&&p95<=targetMs*1.25){good++;bad=0;}
   else{good=bad=0;}
   let next=tier;
   if(now-lastChange>=5000&&bad>=2)next=Math.min(scales.length-1,tier+1);
   // Slow recovery prevents visual oscillations with concurrent inference.
   if(now-lastChange>=12000&&good>=6)next=Math.max(0,tier-1);
   if(next===tier)return false;
   tier=next;lastChange=now;good=bad=0;snapshot.scale=scales[tier];return true;
  },
  scale(){return scales[tier];},
  snapshot(){return snapshot?{...snapshot}:null;}
 };
}
