// Everyday clothes on the V31 figure (operator 2026-11-29: clothes that read as more human than the tech suit).
// The model has no skin under its suit, so the fitted suit mesh stays and is dressed as a knitted sweater and dark
// trousers: the add-ons (zipper, knee pads, belt, pocket plates, seams, light lines) are hidden and the fabric is
// matte. Geometry, skinning and the model file are unchanged.
import * as THREE from 'three';
import {WAIST_HEIGHT,OUTFIT_COLOURS,outfitPart,keepTriangles,loosenCloth} from './auraOutfitParts.mjs';
export {WAIST_HEIGHT,OUTFIT_COLOURS,outfitPart,keepTriangles};
function fabric(source){
  const m=new THREE.MeshPhysicalMaterial({name:source.name,roughness:.96,metalness:0,side:THREE.DoubleSide,
    sheen:.35,sheenRoughness:.8,sheenColor:new THREE.Color(0x9aa0a8),envMapIntensity:.55});
  // The authored normal map carries the folds of the cloth.
  m.normalMap=source.normalMap||null;if(source.normalScale)m.normalScale.copy(source.normalScale).multiplyScalar(.8);
  const top=new THREE.Color(OUTFIT_COLOURS.sweater),bottom=new THREE.Color(OUTFIT_COLOURS.trousers);
  // Cloth cut from the operator's photo replaces the drawn pattern when it is present (see auraPhotoSkin.mjs).
  const cloth={uKnit:{value:null},uWool:{value:null},uPhoto:{value:0}};m.userData.auraFabric=cloth;
  m.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,cloth);
    shader.uniforms.uOutfitTop={value:top};shader.uniforms.uOutfitBottom={value:bottom};
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>','#include <common>\nvarying vec3 vOutfitBind;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\n  vOutfitBind=position;');
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\nuniform vec3 uOutfitTop;\nuniform vec3 uOutfitBottom;\nuniform sampler2D uKnit;\nuniform sampler2D uWool;\nuniform float uPhoto;\nvarying vec3 vOutfitBind;')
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
  vec2 clothUv=vec2(vOutfitBind.x+vOutfitBind.z*.6,vOutfitBind.y)*12.0;
  vec3 photographed=mix(texture2D(uWool,clothUv*1.6).rgb*1.30,texture2D(uKnit,clothUv).rgb*.92,topPart);
  // Soft folds where loose cloth gathers: across the body, bunching toward elbows, waist and knees.
  float gather=sin(vOutfitBind.y*95.0+sin(vOutfitBind.x*38.0+vOutfitBind.z*25.0)*2.2)*.5+.5;
  float drape=sin((vOutfitBind.x+vOutfitBind.z)*55.0+vOutfitBind.y*14.0)*.5+.5;
  float folds=1.0-.07*gather*(1.0-smoothstep(1.2,2.6,fwidth(vOutfitBind.y*95.0)))-.04*drape;
  diffuseColor.rgb*=mix(drawn,photographed,uPhoto)*hem*folds;`);
  };
  m.customProgramCacheKey=()=>'aura-v31-casual-outfit-v3';
  return m;
}
export function dressAura(model){
  const owned=[],retired=new Set();let garment=false;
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
        a.position.array.set(loosenCloth(a.position.array,a.normal.array,a.skinIndex.array,a.skinWeight.array,o.skeleton.bones.map(b=>b.name)));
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
  return {garment,materials:owned,retired};
}
