// Which parts of the suit mesh become which garment. Kept free of three.js so it can be tested without a renderer.
const HIDDEN=Object.freeze([
  'Aura suit / reinforced_textile','Aura suit / brushed_titanium','Aura suit / light_insert',
  'Aura seam graphite','Aura cyan narrow light guide'
]);
export const WAIST_HEIGHT=1.055;
export const OUTFIT_COLOURS=Object.freeze({sweater:0xc6c7c4,trousers:0x4a5260,boots:0x6a4f3f,sole:0x2a211b,laces:0x8a7666});
export function outfitPart(name){
  if(HIDDEN.includes(name))return 'hidden';
  return {'Aura suit / technical_textile':'garment','Aura suit / boot_upper':'boot','Aura suit / boot_outsole':'sole','Aura stitch thread':'thread'}[name]||null;
}
// How far the cloth stands off the fitted suit, in metres, by the bone it follows (operator 2026-11-29: "looser, not
// like a skin"). Hands, feet, neck and head stay where they are, so cuffs, collar and boots close on the body.
const LOOSE=[[/ForeArm$/,.015],[/Arm$/,.012],[/Shoulder$/,.008],[/Spine2$/,.017],[/Spine1$/,.019],[/Spine$/,.018],[/Hips$/,.012],[/UpLeg$/,.010],[/Leg$/,.014]];
export function boneLooseness(name){
  for(const [pattern,amount] of LOOSE)if(pattern.test(name||''))return amount;
  return 0;
}
// The sweater's hem stands a little further out where it falls over the trousers.
export function bootTuck(y){const t=Math.min(1,Math.max(0,(y-.40)/.12));return t*t*(3-2*t);}
export function hemLooseness(y){return y>WAIST_HEIGHT&&y<WAIST_HEIGHT+.06?.007*(1-(y-WAIST_HEIGHT)/.06):0;}
// Pushes each vertex out along its normal; normals are averaged over vertices that share a position so seams in the
// mesh stay closed. joints/weights are the skin attributes (4 per vertex), bones the skeleton's bone names.
export function loosenCloth(position,normal,joints,weights,bones){
  const count=position.length/3,key=i=>`${Math.round(position[i*3]*1e4)},${Math.round(position[i*3+1]*1e4)},${Math.round(position[i*3+2]*1e4)}`;
  const shared=new Map();
  for(let i=0;i<count;i++){const k=key(i),n=shared.get(k)||[0,0,0];n[0]+=normal[i*3];n[1]+=normal[i*3+1];n[2]+=normal[i*3+2];shared.set(k,n);}
  const amounts=bones.map(boneLooseness),out=new Float32Array(position);
  for(let i=0;i<count;i++){
    let d=0;for(let j=0;j<4;j++)d+=(amounts[joints[i*4+j]]||0)*weights[i*4+j];
    if(position[i*3+1]>WAIST_HEIGHT)d+=hemLooseness(position[i*3+1]);
    // The trouser legs close in at the boot tops, so they tuck in rather than stand over the shafts.
    d*=bootTuck(position[i*3+1]);
    const n=shared.get(key(i)),l=Math.hypot(n[0],n[1],n[2]);
    if(!d||!l)continue;
    for(let c=0;c<3;c++)out[i*3+c]+=n[c]/l*d;
  }
  return out;
}
// Keeps only the triangles the predicate accepts; used to drop the stitches on the former pockets.
export function keepTriangles(index,position,keep){
  const out=[];
  for(let k=0;k+2<index.length;k+=3){
    const tri=[index[k],index[k+1],index[k+2]];
    const centre=[0,1,2].map(c=>(position[tri[0]*3+c]+position[tri[1]*3+c]+position[tri[2]*3+c])/3);
    if(keep(centre))out.push(...tri);
  }
  return out;
}
