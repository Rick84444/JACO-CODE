// V31-only surface refinement. Preserve the authored albedo, UVs and geometry.
export const PHOTO_HAIR='Aura V26 neutral platinum photo hair';
export const HAIR_CUTOFF=.36;
// A double-sided material flips the normal on back faces. The V26 photo hair has outward normals but inward
// winding, so every strand seen from outside was shaded as if it faced into the head and rendered dark grey
// instead of platinum (2026-11-28). When most triangles disagree with their normals, reverse the winding.
export function alignWindingToNormals(index,position,normal){
  if(!index||!position||!normal||index.length<3)return false;
  let agree=0,total=0;
  const at=(arr,i,c)=>arr[i*3+c];
  for(let k=0;k+2<index.length;k+=3){
    const a=index[k],b=index[k+1],c=index[k+2];
    const ux=at(position,b,0)-at(position,a,0),uy=at(position,b,1)-at(position,a,1),uz=at(position,b,2)-at(position,a,2);
    const vx=at(position,c,0)-at(position,a,0),vy=at(position,c,1)-at(position,a,1),vz=at(position,c,2)-at(position,a,2);
    const gx=uy*vz-uz*vy,gy=uz*vx-ux*vz,gz=ux*vy-uy*vx;
    const nx=at(normal,a,0)+at(normal,b,0)+at(normal,c,0),ny=at(normal,a,1)+at(normal,b,1)+at(normal,c,1),nz=at(normal,a,2)+at(normal,b,2)+at(normal,c,2);
    const d=gx*nx+gy*ny+gz*nz;
    if(d>0)agree++;
    if(d!==0)total++;
  }
  if(!total||agree*2>=total)return false;
  for(let k=0;k+2<index.length;k+=3){const t=index[k+1];index[k+1]=index[k+2];index[k+2]=t;}
  return true;
}
export const HAIR_ATLAS_WIDTH=832;
export const HAIR_ATLAS_COLUMNS=13;
export const SKIN_WRAP=Object.freeze([.20,.10,.055]);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export function isPhotoHair(name){return name===PHOTO_HAIR;}
export function wrappedDiffuse(n,wrap){
  n=clamp(Number.isFinite(n)?n:0,-1,1);
  wrap=clamp(Number.isFinite(wrap)?wrap:0,0,.25);
  return clamp((n+wrap)/(1+wrap),0,1);
}
export function fiberDetail(u,v,footprint){
  if(![u,v,footprint].every(Number.isFinite))return 1;
  const frequency=HAIR_ATLAS_WIDTH*.40;
  const wave=Math.cos(2*Math.PI*(u*frequency+.18*Math.sin(v*18)));
  const fade=1-clamp((footprint*frequency-.20)/.30,0,1);
  return 1+.055*wave*fade;
}
// Fail closed if Three changes the pinned r186 shader anchors.
export function patchSkinLighting(source){
  const anchor='reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );';
  if(typeof source!=='string'||source.split(anchor).length!==2)return null;
  return source.replace(anchor,`// A bounded spectral wrapped-diffuse approximation; not true SSS.
  vec3 auraWrap=vec3(${SKIN_WRAP.join(',')});
  float auraSignedNL=dot(geometryNormal,directLight.direction);
  vec3 auraWrapped=clamp((vec3(auraSignedNL)+auraWrap)/(1.0+auraWrap),0.0,1.0);
  vec3 auraDiffuse=mix(vec3(dotNL),auraWrapped,0.65)*directLight.color;
  reflectedLight.directDiffuse += auraDiffuse * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );`);
}
export function patchHairMap(source){
  const anchor='diffuseColor *= sampledDiffuseColor;';
  if(typeof source!=='string'||source.split(anchor).length!==2)return null;
  return source.replace(anchor,`// Subtle longitudinal fibers, attenuated at subpixel scale.
  float auraFrequency=${HAIR_ATLAS_WIDTH*.40};
  float auraFiber=cos(6.2831853*(vMapUv.x*auraFrequency+0.18*sin(vMapUv.y*18.0)));
  float auraFootprint=fwidth(vMapUv.x)*auraFrequency;
  float auraFade=1.0-clamp((auraFootprint-0.20)/0.30,0.0,1.0);
  sampledDiffuseColor.rgb *= 1.0+0.055*auraFiber*auraFade;
  // Depth between locks (operator 2026-11-28: "the hair should get some shadows"): broader clumps darken
  // between them and the darker strands of the atlas are pushed down, so the hair is no longer one flat sheet.
  float auraClumpF=${HAIR_ATLAS_COLUMNS*2.5};
  float auraClump=0.5+0.5*cos(6.2831853*(vMapUv.x*auraClumpF+0.35*sin(vMapUv.y*7.0+vMapUv.x*40.0)));
  float auraClumpFade=1.0-clamp((fwidth(vMapUv.x)*auraClumpF-0.35)/0.40,0.0,1.0);
  sampledDiffuseColor.rgb *= mix(1.0,0.62+0.38*auraClump,${HAIR_DEPTH}*auraClumpFade);
  float auraLum=dot(sampledDiffuseColor.rgb,vec3(.2126,.7152,.0722));
  sampledDiffuseColor.rgb *= mix(1.0,smoothstep(0.08,0.65,auraLum)*0.55+0.45,${HAIR_DEPTH});
  diffuseColor *= sampledDiffuseColor;`);
}
// Fuller cheeks (operator 2026-11-28: "change the shape of the cheeks, make them fuller"). The V31 face falls away
// steeply below the cheekbone; a smooth bulge of a few millimetres is added along the surface normal, in the
// body mesh's bind space, before skinning. Morph targets are relative, so expressions still apply on top.
export const HAIR_DEPTH=.85;
export const CHEEK_FILL=Object.freeze({x:.050,y:1.588,z:.100,sx:.020,sy:.026,amount:.0085});
export function cheekFillWeight(x,y,z,c=CHEEK_FILL){
  if(![x,y,z].every(Number.isFinite)||z<c.z-.05)return 0;
  const dx=(Math.abs(x)-c.x)/c.sx,dy=(y-c.y)/c.sy;
  return Math.exp(-.5*(dx*dx+dy*dy));
}
export function fillCheeks(position,normal,c=CHEEK_FILL){
  if(!position||!normal||position.length!==normal.length)return 0;
  let moved=0;
  for(let i=0;i<position.length;i+=3){
    const w=cheekFillWeight(position[i],position[i+1],position[i+2],c);
    if(w<.01)continue;
    let nx=normal[i]+Math.sign(position[i])*.35,ny=normal[i+1]*.4,nz=normal[i+2];
    const l=Math.hypot(nx,ny,nz)||1;
    position[i]+=c.amount*w*nx/l;position[i+1]+=c.amount*w*ny/l;position[i+2]+=c.amount*w*nz/l;moved++;
  }
  return moved;
}
// A slightly narrower jaw (operator 2026-11-28: "reduce the width a little between the jaws and take the ears
// along"). Bind-space x is scaled toward the midline by up to JAW_NARROW across the lower face and the ears, fading
// out above the cheekbones, into the neck and toward the back of the skull, so there is no seam.
export const JAW_NARROW=.08;
const band=(v,a,b,c,d)=>v<=a||v>=d?0:v<b?smooth01((v-a)/(b-a)):v<=c?1:1-smooth01((v-c)/(d-c));
function smooth01(t){t=clamp(t,0,1);return t*t*(3-2*t);}
export function jawNarrowWeight(x,y,z){
  if(![x,y,z].every(Number.isFinite))return 0;
  const lower=band(y,1.49,1.53,1.60,1.645);
  const ear=Math.abs(x)>.055?band(y,1.57,1.59,1.665,1.69):0;
  const front=smooth01((z+.085)/.06);
  return Math.max(lower,ear)*front;
}
export function narrowJaw(position,amount=JAW_NARROW){
  if(!position)return 0;
  let moved=0;
  for(let i=0;i<position.length;i+=3){
    const w=jawNarrowWeight(position[i],position[i+1],position[i+2]);
    if(w<.01)continue;
    position[i]*=1-amount*w;moved++;
  }
  return moved;
}
// Even skin on the face (operator 2026-11-28: "redo the skin on the cheeks, the shading ruins the realism"). The
// MakeHuman atlas paints grey-brown shading on the cheeks and jaw. On the face part of the atlas (u > FACE_U), dark
// texels are lifted toward her own median face tone; saturated texels (lips) and normally lit skin stay as authored.
// Values are linear RGB, as the texture is after sRGB decoding.
export const FACE_U=.62;
export const FACE_TONE=Object.freeze([.597,.381,.337]);
export const FACE_EVEN=.8;
const lumOf=c=>.2126*c[0]+.7152*c[1]+.0722*c[2];
export function evenFaceSkin(c,u){
  const l=lumOf(c),tone=lumOf(FACE_TONE),hi=Math.max(...c),sat=hi>0?(hi-Math.min(...c))/hi:0;
  const lift=FACE_EVEN*smooth01((u-FACE_U)/.02)*(1-smooth01((l-tone*.62)/(tone*.38)))*(1-smooth01((sat-.68)/.12));
  const scale=Math.max(l,tone*.9)/tone;
  return c.map((v,i)=>v+(FACE_TONE[i]*scale-v)*lift);
}
export function patchFaceSkin(source){
  const anchor='diffuseColor *= sampledDiffuseColor;';
  if(typeof source!=='string'||source.split(anchor).length!==2)return null;
  const tone=FACE_TONE.map(v=>v.toFixed(3)).join(',');
  return source.replace(anchor,[
    `vec3 auraTone=vec3(${tone});`,
    'float auraToneL=dot(auraTone,vec3(.2126,.7152,.0722));',
    'float auraL=dot(sampledDiffuseColor.rgb,vec3(.2126,.7152,.0722));',
    'float auraHi=max(sampledDiffuseColor.r,max(sampledDiffuseColor.g,sampledDiffuseColor.b));',
    'float auraSat=auraHi>0.0?(auraHi-min(sampledDiffuseColor.r,min(sampledDiffuseColor.g,sampledDiffuseColor.b)))/auraHi:0.0;',
    `float auraLift=${FACE_EVEN.toFixed(2)}*smoothstep(${FACE_U.toFixed(3)},${(FACE_U+.02).toFixed(3)},vMapUv.x)*(1.0-smoothstep(auraToneL*.62,auraToneL,auraL))*(1.0-smoothstep(.68,.80,auraSat));`,
    // The lips keep their own colour.
    `auraLift*=smoothstep(.9,1.6,length((vMapUv-vec2(${LIP_UV.x},${LIP_UV.y}))/vec2(${LIP_UV.rx*1.5},${LIP_UV.ry*1.5})));`,
    'sampledDiffuseColor.rgb=mix(sampledDiffuseColor.rgb,auraTone*(max(auraL,auraToneL*.9)/auraToneL),auraLift);',
    anchor
  ].join('\n  '));
}
export function shaderPatch(fragment,include,replacement){
  const anchor='#include <'+include+'>';
  return typeof replacement==='string'&&fragment.split(anchor).length===2?fragment.replace(anchor,replacement):null;
}

// The rotated lip island in the original 2048px skin atlas. Keep the mask local.
export const LIP_UV=Object.freeze({x:.909,y:.515,rx:.014,ry:.023});
export function lipWetness(u,v){
  if(![u,v].every(Number.isFinite))return 0;
  const r=Math.hypot((u-LIP_UV.x)/LIP_UV.rx,(v-LIP_UV.y)/LIP_UV.ry);
  const t=clamp((r-.45)/.55,0,1);
  return 1-t*t*(3-2*t);
}
export function patchLipCoat(source){
  const anchor='material.clearcoatRoughness = clearcoatRoughness;';
  if(typeof source!=='string'||source.split(anchor).length!==2)return null;
  return source.replace(anchor,anchor+`
  #ifdef USE_MAP
    float auraLipMask=1.0-smoothstep(0.45,1.0,length((vMapUv-vec2(${LIP_UV.x},${LIP_UV.y}))/vec2(${LIP_UV.rx},${LIP_UV.ry})));
    material.clearcoat=mix(material.clearcoat,0.27,auraLipMask);
    material.clearcoatRoughness=mix(material.clearcoatRoughness,0.31,auraLipMask);
  #endif`);
}

// Reduce hand girth around measured bind-pose bone axes; never shorten fingers or move their joints.
export function refineHandGirth(position,joints,weights,axes){
  const out=new Float32Array(position);
  if(!position||!joints||!weights)return out;
  for(let i=0;i<position.length/3;i++){
    const p=[position[i*3],position[i*3+1],position[i*3+2]];
    for(let j=0;j<4;j++){
      const a=axes[joints[i*4+j]],w=weights[i*4+j];
      if(!a||!w)continue;
      const d=p.map((v,k)=>v-a.origin[k]);
      const along=d.reduce((v,n,k)=>v+n*a.axis[k],0);
      for(let k=0;k<3;k++)out[i*3+k]-=w*a.amount*(d[k]-along*a.axis[k]);
    }
  }
  return out;
}
