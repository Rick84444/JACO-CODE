const invalid=()=>({status:'INVALID',step:null,attempt:null});
const good=x=>typeof x==='string'&&x.length>0&&x.length<=128;
const int=x=>Number.isSafeInteger(x)&&x>=0;
const arr=a=>Array.isArray(a)&&a.length<=4096&&Array.from({length:a.length},(_,i)=>Object.hasOwn(a,i)).every(Boolean);
const keys=(e,expected)=>e&&typeof e==='object'&&!Array.isArray(e)&&Object.keys(e).sort().join(',')===expected;
export function recover(steps,events,now){
 if(!arr(steps)||!steps.length||!steps.every(good)||new Set(steps).size!==steps.length||!arr(events)||!int(now))return invalid();
 let i=0,active=null;
 const seen=new Map();
 for(const e of events){
   if(!e||!good(e.attempt)||!good(e.step))return invalid();
   if(e.type==='START'){
     if(!keys(e,'attempt,expiresAt,step,type')||!int(e.expiresAt))return invalid();
     const old=seen.get(e.attempt);
     if(old){if(old.step===e.step&&old.expiresAt===e.expiresAt)continue;return invalid();}
     if(active||i>=steps.length||steps[i]!==e.step)return invalid();
     active={step:e.step,attempt:e.attempt,expiresAt:e.expiresAt};seen.set(e.attempt,active);
   } else if(e.type==='RECEIPT'){
     if(!keys(e,'attempt,resultHash,step,type,verified')||e.verified!==true||typeof e.resultHash!=='string'||!/^[0-9a-f]{64}$/.test(e.resultHash))return invalid();
     const old=seen.get(e.attempt);
     if(!old||old.step!==e.step)return invalid();
     if(old.hash!==undefined){if(old.hash===e.resultHash)continue;return invalid();}
     if(active!==old||steps[i]!==e.step)return invalid();
     old.hash=e.resultHash;active=null;i++;
   } else return invalid();
 }
 if(active)return {status:now>=active.expiresAt?'UNKNOWN':'RUNNING',step:active.step,attempt:active.attempt};
 if(i===steps.length)return {status:'COMPLETE',step:null,attempt:null};
 return {status:'READY',step:steps[i],attempt:null};
}
