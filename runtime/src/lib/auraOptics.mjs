// Calibrated against the two pupil islands in V31's original 1024px eye atlas.
// glTF's UV origin is the texture's upper-left; GLTFLoader sets flipY=false.
export const EYE_ATLAS=Object.freeze({
  centers:Object.freeze([Object.freeze([.70753,.29754]),Object.freeze([.29175,.70956])]),
  pupil:.0393,iris:.108
});
const clamp=(v,a,b)=>Number.isFinite(v)?Math.max(a,Math.min(b,v)):a;
export function pupilScaleForLight(light){
  // Relative illuminance proxy from the authored key/fill rig, not a medical model.
  return 1.28-.52*Math.sqrt(clamp(light,0,1));
}
export function approachPupil(current,target,dt){
  current=clamp(current,.76,1.28);target=clamp(target,.76,1.28);
  return current+(target-current)*(-Math.expm1(-clamp(dt,0,.1)/(target<current?.32:1.05)));
}
export function remapEyeRadius(radius,scale){
  const {pupil,iris}=EYE_ATLAS;
  const r=clamp(radius,0,10),p=pupil*clamp(scale,.76,1.28);
  if(r>=iris)return r;
  return r<p?r*pupil/p:pupil+(r-p)*(iris-pupil)/(iris-p);
}
export function materialRole(name){
  if(name==='Human.body')return 'skin';
  if(name==='Human.high-poly')return 'eyes';
  if(name==='Human.teeth_base')return 'teeth';
  if(name==='Human.tongue01')return 'tongue';
  return 'authored';
}
// Directional lights shine from their position toward the origin, so a position sets a direction. The key had a
// 47-degree elevation and carved a shadow under the cheekbones (operator 2026-11-28: "the shadow bothers me").
// Key now about 19 degrees up and off to her right, a stronger fill from her left at about 11 degrees and a near-level
// frontal light, so the cheeks are lit from the front and the sides. 2026-11-29 ("lower the light so she does not
// look pasted on"): less exposure, frontal light and rim, so she sits in the dark room instead of glowing in front of it.
export const STUDIO_LIGHT=Object.freeze({key:.85,fill:.70,front:.42,rim:.5,ambient:.5,environment:.40,exposure:.58,lightProxy:.5,
  positions:Object.freeze({key:Object.freeze([-1.2,1.0,2.6]),fill:Object.freeze([1.6,.5,2.0]),front:Object.freeze([0,.3,3.0]),rim:Object.freeze([-.65,2.1,-.8])})});
