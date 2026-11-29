export function reflectionAllowed(wide,quality,mobile,capable){
  return !mobile&&capable&&Number.isFinite(wide)&&wide>.60&&quality>.5;
}
// A quality tier that flickers must not switch the reflection on and off: it stays on through a dip shorter than
// `hold` seconds, and goes off at once when she leaves the wide view or on a phone. It also waits `warmup` seconds
// after the first frame, so building the reflector and its shader does not delay her first appearance.
export function createReflectionGate({hold=3,warmup=1.5}={}){
  let on=false,low=0,age=0;
  return {update({wide,quality,mobile,capable},dt){
    age+=Number.isFinite(dt)?Math.max(0,dt):0;
    if(age+1e-9<warmup)return false;
    if(!reflectionAllowed(wide,1,mobile,capable)){on=false;low=0;return on;}
    if(quality>.5){on=true;low=0;return on;}
    low+=Number.isFinite(dt)?Math.max(0,dt):0;
    if(low>hold)on=false;
    return on;
  }};
}
