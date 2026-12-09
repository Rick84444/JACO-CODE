// Everyday clothes on the V31 figure (operator 2026-11-29: clothes that read as more human than the tech suit).
// The model has no skin under its suit, so the fitted suit mesh stays and is dressed as a knitted sweater and dark
// trousers: the add-ons (zipper, knee pads, belt, pocket plates, seams, light lines) are hidden and the fabric is
// matte. Geometry, skinning and the model file are unchanged.
import * as THREE from 'three';
import {WAIST_HEIGHT,OUTFIT_COLOURS,outfitPart,keepTriangles,loosenCloth,tailorUpperBody,sleeveVertices,trimCuffs,bodyPhotoUv,sleevePhotoUv} from './auraOutfitParts.mjs';
export {WAIST_HEIGHT,OUTFIT_COLOURS,outfitPart,keepTriangles};
function fabric(source){
  const m=new THREE.MeshPhysicalMaterial({name:source.name,roughness:.94,metalness:0,side:THREE.DoubleSide,
    sheen:.16,sheenRoughness:.92,sheenColor:new THREE.Color(0x9aa0a8),envMapIntensity:.55});
  // The authored normal map carries the folds of the cloth.
  m.normalMap=source.normalMap||null;if(source.normalScale)m.normalScale.copy(source.normalScale).multiplyScalar(.08);
  const top=new THREE.Color(OUTFIT_COLOURS.sweater),bottom=new THREE.Color(OUTFIT_COLOURS.trousers);
  // Cloth cut from the operator's photo replaces the drawn pattern when it is present (see auraPhotoSkin.mjs).
  const cloth={uKnit:{value:null},uWool:{value:null},uPhoto:{value:0},uBodyFront:{value:null},uBodyBack:{value:null},uBody:{value:0}};m.userData.auraFabric=cloth;
  m.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,cloth);
    shader.uniforms.uOutfitTop={value:top};shader.uniforms.uOutfitBottom={value:bottom};
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>','#include <common>\nvarying vec3 vOutfitBind;\nattribute vec4 auraCloth;\nvarying vec4 vAuraCloth;\nvarying float vClothFront;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\n  vOutfitBind=position;vAuraCloth=auraCloth;vClothFront=smoothstep(-.3,.3,normal.z);');
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\nuniform vec3 uOutfitTop;\nuniform vec3 uOutfitBottom;\nuniform sampler2D uKnit;\nuniform sampler2D uWool;\nuniform float uPhoto;\nuniform sampler2D uBodyFront;\nuniform sampler2D uBodyBack;\nuniform float uBody;\nvarying vec3 vOutfitBind;\nvarying vec4 vAuraCloth;\nvarying float vClothFront;')
      .replace('#include <color_fragment>',`#include <color_fragment>
  // Ribbed knit above the waist, a tight twill below; both fade out when finer than a pixel.
  float topPart=step(${WAIST_HEIGHT.toFixed(3)},vOutfitBind.y);
  float ribPhase=(vOutfitBind.x+vOutfitBind.z*.6)*900.0;
  float ribFade=1.0-smoothstep(1.2,2.6,fwidth(ribPhase));
  float knit=1.0+.10*sin(ribPhase)*ribFade+.04*sin(vOutfitBind.y*700.0+sin(ribPhase))*ribFade;
  float twillPhase=(vOutfitBind.y+vOutfitBind.x)*1300.0;
  float twill=1.0+.07*sin(twillPhase)*(1.0-smoothstep(1.2,2.6,fwidth(twillPhase)));
  // A hem where the sweater ends over the trousers.
  float hem=1.0-.35*(1.0-smoothstep(.0,.008,abs(vOutfitBind.y-${(WAIST_HEIGHT+.004).toFixed(3)})));
  vec3 drawn=mix(uOutfitBottom*twill,uOutfitTop*knit,topPart);
  vec2 clothFrontUv=vec2(vOutfitBind.x,vOutfitBind.y);
    vec2 clothSideUv=vec2(vOutfitBind.z,vOutfitBind.y);
  float frontWeight=smoothstep(.0,.45,abs(vClothFront-.5));
  vec3 knitTex=mix(texture2D(uKnit,clothSideUv*vec2(4.,8.)).rgb,texture2D(uKnit,clothFrontUv*vec2(4.,8.)).rgb,frontWeight);
  vec3 woolTex=mix(texture2D(uWool,clothSideUv*vec2(8.,3.)).rgb,texture2D(uWool,clothFrontUv*vec2(8.,3.)).rgb,frontWeight);
  vec3 photographed=mix(woolTex*1.30,knitTex*.92,topPart);
  // Soft folds where loose cloth gathers: across the body, bunching toward elbows, waist and knees.
  float gather=sin(vOutfitBind.y*95.0+sin(vOutfitBind.x*38.0+vOutfitBind.z*25.0)*2.2)*.5+.5;
  float drape=sin((vOutfitBind.x+vOutfitBind.z)*55.0+vOutfitBind.y*14.0)*.5+.5;
  float folds=1.0-.07*gather*(1.0-smoothstep(1.2,2.6,fwidth(vOutfitBind.y*95.0)))-.04*drape;
  vec3 cloth=mix(drawn,photographed,uPhoto)*hem*folds;
  // The operator's own clothes, cut from her front and back photos, with their folds and light.
  vec3 worn=mix(texture2D(uBodyBack,vAuraCloth.zw).rgb,texture2D(uBodyFront,vAuraCloth.xy).rgb,vClothFront)*1.25;
  // Projection confidence fades into the authored fabric at the collar and side seams.
  // At the collar the source photo clamps to one row; repeating it creates vertical streaks.
  float collarTrust=1.0-smoothstep(1.465,1.505,vOutfitBind.y);
  float sideTrust=mix(.58,1.0,smoothstep(.0,.42,abs(vClothFront-.5)));
  float sleeveTrust=1.0-.25*smoothstep(.20,.36,abs(vOutfitBind.x))*topPart;
  vec3 stableCloth=mix(cloth,drawn,.18*topPart);

  // Matte tailored-jacket material prototype, with a separate-looking inset and notch lapels.
  // The actual garment still uses the existing skinned surface.
  float y=vOutfitBind.y;
  float ax=abs(vOutfitBind.x);
  float front=smoothstep(.56,.94,vClothFront);
  float insetWidth=mix(.018,.074,smoothstep(1.15,1.49,y));
  float inset=(1.0-smoothstep(insetWidth-.004,insetWidth+.004,ax))*front*smoothstep(1.12,1.18,y);
  float lapelWidth=mix(.009,.047,smoothstep(1.15,1.42,y))*(1.0-.52*smoothstep(1.42,1.49,y));
  float lapel=smoothstep(insetWidth-.002,insetWidth+.004,ax)*(1.0-smoothstep(insetWidth+lapelWidth-.003,insetWidth+lapelWidth+.003,ax))*front*smoothstep(1.13,1.21,y);
  vec3 jacket=vec3(.040,.045,.053)*(.96+.04*twill);
  jacket=mix(jacket,vec3(.086,.092,.102),lapel*.85);
  jacket=mix(jacket,vec3(.18,.19,.205),inset);
  vec3 original=mix(stableCloth,worn,uBody*collarTrust*sideTrust*sleeveTrust*mix(.78,.28,topPart));
  diffuseColor.rgb*=mix(original,jacket,topPart);`);
  };
  m.customProgramCacheKey=()=>'aura-v31-tailored-preview-v10';
  return m;
}
// Where each sleeve ends: a little above the wrist joint, facing along the forearm, in the mesh's bind space.
function wristPlanes(mesh,bones){
  const toMesh=mesh.bindMatrix.clone().invert(),matrix=new THREE.Matrix4();
  const joint=i=>new THREE.Vector3().setFromMatrixPosition(matrix.copy(mesh.skeleton.boneInverses[i]).invert()).applyMatrix4(toMesh);
  return ['Left','Right'].flatMap(side=>{
    const elbow=bones.indexOf(side+'ForeArm'),hand=bones.indexOf(side+'Hand');
    if(elbow<0||hand<0)return [];
    const wrist=joint(hand),axis=wrist.clone().sub(joint(elbow)).normalize();
    return [{side,at:wrist.addScaledVector(axis,CUFF.end).toArray(),axis:axis.toArray()}];
  });
}
// The cuff reaches the base of the thumb (CUFF.end beyond the wrist joint) and starts CUFF.length before that.
const CUFF=Object.freeze({end:.024,length:.065});
// How wide the cuff is at both ends: the forearm's cloth where the cuff starts (most of it, so a stray fold does not
// flare the cuff), narrowing a little toward the hand.
function cuffRadii(attributes,bones,{side,at,axis}){
  const p=attributes.position,v=new THREE.Vector3(),o=new THREE.Vector3(...at),d=new THREE.Vector3(...axis),around=[];
  for(let i=0;i<p.count;i++){
    let share=0;for(let j=0;j<4;j++)if(bones[attributes.skinIndex.array[i*4+j]]===side+'ForeArm')share+=attributes.skinWeight.array[i*4+j];
    if(share<.5)continue;
    v.fromBufferAttribute(p,i).sub(o);const t=v.dot(d);
    if(Math.abs(t+CUFF.length)<.016)around.push(v.addScaledVector(d,-t).length());
  }
  around.sort((a,b)=>a-b);
  const wide=Math.min(.05,Math.max(.03,(around[Math.floor(around.length*.8)]||0)+.0015));
  return [wide,Math.max(.029,wide*.88)];
}
// Where each point of the garment is found in the operator's front and back photos.
function clothPhotoUv(mesh,a,bones){
  const toMesh=mesh.bindMatrix.clone().invert(),matrix=new THREE.Matrix4();
  const joint=name=>{const i=bones.indexOf(name);return i<0?null:new THREE.Vector3().setFromMatrixPosition(matrix.copy(mesh.skeleton.boneInverses[i]).invert()).applyMatrix4(toMesh);};
  const arms=['Left','Right'].map(side=>({side,sign:side==='Left'?1:-1,top:joint(side+'Arm'),wrist:joint(side+'Hand'),
    bones:bones.map(n=>n===side+'Arm'||n===side+'ForeArm'||String(n).startsWith(side+'Hand'))}));
  const p=a.position,out=new Float32Array(p.count*4),v=new THREE.Vector3(),axis=new THREE.Vector3(),across=new THREE.Vector3();
  for(let i=0;i<p.count;i++){
    v.fromBufferAttribute(p,i);
    let uv=bodyPhotoUv(v.x,v.y);
    for(const arm of arms){
      if(!arm.top||!arm.wrist)continue;
      let share=0;for(let j=0;j<4;j++)if(arm.bones[a.skinIndex.array[i*4+j]])share+=a.skinWeight.array[i*4+j];
      if(share<.5)continue;
      axis.copy(arm.wrist).sub(arm.top);const length=axis.length();axis.normalize();
      const t=v.clone().sub(arm.top).dot(axis)/length;
      across.set(-axis.y,axis.x,0).normalize();if(across.x*arm.sign<0)across.negate();
      uv=sleevePhotoUv(arm.sign,t,v.clone().sub(arm.top).dot(across)*arm.sign*-1);
    }
    out.set(uv,i*4);
  }
  return out;
}
// A small piece of the same cloth, skinned to one bone: it closes openings between the separate pieces of the suit.
// Patches take the cloth's colour near them (the sleeve's cuff, the side under the arm).
function clothPatchUv(geometry,bone,mesh){
  const p=geometry.attributes.position,out=new Float32Array(p.count*4),name=mesh.skeleton.bones[bone]?.name||'';
  for(let i=0;i<p.count;i++){
    const side=name.startsWith('Left')?1:-1;
    out.set(name.endsWith('ForeArm')?sleevePhotoUv(side,.97,0):bodyPhotoUv(p.getX(i),p.getY(i)),i*4);
  }
  return out;
}
function clothPatch(mesh,geometry,bone,material,name){
  const count=geometry.attributes.position.count,joints=new Uint16Array(count*4),weights=new Float32Array(count*4);
  for(let i=0;i<count;i++){joints[i*4]=bone;weights[i*4]=1;}
  geometry.setAttribute('auraCloth',new THREE.BufferAttribute(clothPatchUv(geometry,bone,mesh),4));
  geometry.setAttribute('skinIndex',new THREE.BufferAttribute(joints,4));geometry.setAttribute('skinWeight',new THREE.BufferAttribute(weights,4));
  const patch=new THREE.SkinnedMesh(geometry,material);
  patch.name=name;patch.position.copy(mesh.position);patch.quaternion.copy(mesh.quaternion);patch.scale.copy(mesh.scale);
  patch.bind(mesh.skeleton,mesh.bindMatrix);patch.frustumCulled=false;
  mesh.parent.add(patch);
}
function closeOpenings({mesh,wrists,bones}){
  if(!mesh.parent)return;
  for(const {side,at,axis,radii} of wrists){
    // The cuff: an open tube over the ragged sleeve end.
    const direction=new THREE.Vector3(...axis),tube=new THREE.CylinderGeometry(radii[1],radii[0],CUFF.length,28,1,true);
    tube.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),direction));
    const centre=new THREE.Vector3(...at).addScaledVector(direction,-CUFF.length/2+.001);tube.translate(centre.x,centre.y,centre.z);
    clothPatch(mesh,tube,bones.indexOf(side+'ForeArm'),mesh.material,'aura-cuff-'+side);
  }
  const chest=bones.indexOf('Spine2');
  if(chest<0)return;
  // Under each arm the pieces leave a notch that showed the dark room through her; cloth sits behind it.
  for(const x of [-1,1]){
    const gusset=new THREE.PlaneGeometry(.042,.05);gusset.translate(x*.128,1.348,.012);
    clothPatch(mesh,gusset,chest,mesh.material,'aura-underarm');
  }
}
export function dressAura(model){
  const owned=[],retired=new Set(),patches=[];let garment=false;
  model.traverse(o=>{
    if(!o.isMesh||!o.material||Array.isArray(o.material))return;
    const part=outfitPart(o.material.name);
    if(!part)return;
    if(part==='hidden'){o.userData.auraOutfitHidden=true;o.visible=false;return;}
    const g=o.geometry;
    // Stitches stay only as boot laces. The pocket surfaces of the fabric are part of the garment and stay.
    if(part==='thread'&&g.index&&g.attributes.position)g.setIndex(keepTriangles(g.index.array,g.attributes.position.array,c=>c[1]<.40));
    const source=o.material;let next;
    if(part==='garment'){
      next=fabric(source);garment=true;
      const a=g.attributes;
      if(o.isSkinnedMesh&&!g.userData.auraLoose&&a.position&&a.normal&&a.skinIndex&&a.skinWeight){
        const bones=o.skeleton.bones.map(b=>b.name);
        const sleeves=g.index?sleeveVertices(a.position.array,g.index.array):null;
        a.position.array.set(loosenCloth(a.position.array,a.normal.array,a.skinIndex.array,a.skinWeight.array,bones,sleeves));
        a.position.array.set(tailorUpperBody(a.position.array,a.skinIndex.array,a.skinWeight.array,bones));
        const wrists=wristPlanes(o,bones);
        for(const wrist of wrists)wrist.radii=cuffRadii(a,bones,wrist);
        trimCuffs(a.position.array,a.skinIndex.array,a.skinWeight.array,bones,wrists);
        g.setAttribute('auraCloth',new THREE.BufferAttribute(clothPhotoUv(o,a,bones),4));
        patches.push({mesh:o,wrists,bones});
        a.position.needsUpdate=true;g.computeBoundingSphere();g.userData.auraLoose=true;
      }
    }
    else{
      const colour={boot:OUTFIT_COLOURS.boots,sole:OUTFIT_COLOURS.sole,thread:OUTFIT_COLOURS.laces}[part];
      next=new THREE.MeshStandardMaterial({name:source.name,color:colour,roughness:part==='boot'?.62:.88,metalness:0,side:THREE.DoubleSide});
      next.normalMap=source.normalMap||null;if(source.normalScale)next.normalScale.copy(source.normalScale);
    }
    o.material=next;owned.push(next);retired.add(source);
  });
  // Added after the walk, so the new pieces are not themselves visited.
  for(const patch of patches)closeOpenings(patch);
  return {garment,materials:owned,retired};
}
