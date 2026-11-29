// The operator's photograph, cut out and laid over the 3D figure (2026-11-29). The face is projected from the front
// onto the head and eyes in the bind pose, so it moves with every expression and with speech, and it is shown with
// the photo's own light. Knit and wool cut from the same photo dress the figure. The images are local files that are
// never part of the repository; without them the figure is left as it was.
import * as THREE from 'three';
import {fitSpline,fitLowerFace,photoAttribute,PHOTO_TONES,toneWeight,hairSheet} from './auraPhotoParts.mjs';
export const PHOTO_FILES=Object.freeze({face:'/branding/aura-photo-albedo.jpg',knit:'/branding/aura-photo-knit.jpg',wool:'/branding/aura-photo-wool.jpg',hair:'/branding/aura-photo-hair.png'});
const MODEL_HAIR=Object.freeze(['Aura V26 neutral platinum photo hair','Aura platinum hair cards','Human.ponytail01']);
// The cut-out hair as a skinned sheet: it follows the head at the top and the chest at its ends.
function wearHair(body,texture,operatorStudio){
  const bones=body.skeleton?.bones||[],head=bones.findIndex(b=>b.name==='Head'),chest=bones.findIndex(b=>b.name==='Spine2');
  if(head<0||chest<0)return null;
  const sheet=hairSheet(),count=sheet.headWeight.length,joints=new Uint16Array(count*4),weights=new Float32Array(count*4);
  for(let i=0;i<count;i++){joints[i*4]=head;joints[i*4+1]=chest;weights[i*4]=sheet.headWeight[i];weights[i*4+1]=1-sheet.headWeight[i];}
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(sheet.position,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(sheet.uv,2));
  g.setAttribute('skinIndex',new THREE.BufferAttribute(joints,4));g.setAttribute('skinWeight',new THREE.BufferAttribute(weights,4));
  g.setIndex(sheet.index);
  const properties={name:'Aura photo hair sheet',map:texture,color:new THREE.Color(.93,.93,.93),transparent:true,depthWrite:false,alphaTest:.012,side:THREE.DoubleSide};
  const material=operatorStudio
    ? new THREE.MeshStandardMaterial({...properties,roughness:.87,emissive:0xffffff,emissiveMap:texture,emissiveIntensity:.18,envMapIntensity:.28})
    : new THREE.MeshBasicMaterial({...properties,toneMapped:false});
  const mesh=new THREE.SkinnedMesh(g,material);
  mesh.name='aura-photo-hair';mesh.position.copy(body.position);mesh.quaternion.copy(body.quaternion);mesh.scale.copy(body.scale);
  mesh.bind(body.skeleton,body.bindMatrix);mesh.frustumCulled=false;mesh.renderOrder=3;
  body.parent.add(mesh);
  return mesh;
}
// The model's own front strands would show through the cut-out; the volume behind the head stays.
function keepBackHair(geometry){
  const index=geometry.index,position=geometry.attributes.position;
  if(!index||!position||geometry.userData.auraBackHair)return;
  const kept=[];
  for(let k=0;k+2<index.count;k+=3){
    const tri=[index.getX(k),index.getX(k+1),index.getX(k+2)];
    const y=(position.getY(tri[0])+position.getY(tri[1])+position.getY(tri[2]))/3,z=(position.getZ(tri[0])+position.getZ(tri[1])+position.getZ(tri[2]))/3;
    // Beside the jaw the strands sit almost level with the cheek and showed as a dark line along it.
    if((y<1.63?z<-.025:z<.012)||(y>1.748&&z<.08))kept.push(...tri);
  }
  geometry.setIndex(kept);geometry.userData.auraBackHair=true;
}
const srgb=c=>{const l=new THREE.Color().setRGB(c[0]/255,c[1]/255,c[2]/255,THREE.SRGBColorSpace);return new THREE.Vector3(l.r,l.g,l.b);};
function overlay(material,texture,gain){
  const previous=material.onBeforeCompile,key=material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile=(shader,renderer)=>{
    previous?.call(material,shader,renderer);
    shader.uniforms.uAuraPhoto={value:texture};shader.uniforms.uAuraPhotoGain={value:gain};
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>','#include <common>\nattribute vec3 auraPhoto;\nattribute vec2 auraTone;\nvarying vec3 vAuraPhoto;\nvarying vec2 vAuraTone;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\n  vAuraPhoto=auraPhoto;\n  vAuraTone=auraTone;');
    shader.uniforms.uToneNeck={value:srgb(PHOTO_TONES.neck)};shader.uniforms.uToneFace={value:srgb(PHOTO_TONES.face)};shader.uniforms.uToneTop={value:srgb(PHOTO_TONES.forehead)};
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\nuniform sampler2D uAuraPhoto;\nuniform float uAuraPhotoGain;\nuniform vec3 uToneNeck;\nuniform vec3 uToneFace;\nuniform vec3 uToneTop;\nvarying vec3 vAuraPhoto;\nvarying vec2 vAuraTone;')
      // The de-lit photograph is the skin's colour before lighting, so the scene's lights shade it by the head's
      // shape. vAuraTone: x = how much of the photo's skin tone, y = bind height. Texture and tones are linear.
      .replace('#include <color_fragment>',`#include <color_fragment>
  vec3 auraSkin=mix(mix(uToneNeck,uToneFace,smoothstep(1.52,1.58,vAuraTone.y)),uToneTop,smoothstep(1.65,1.70,vAuraTone.y))*uAuraPhotoGain;
  diffuseColor.rgb=mix(diffuseColor.rgb,auraSkin,clamp(vAuraTone.x,0.0,1.0)*0.96);
  // Toward the edge of the outline the portrait has the ear, its folds and the background close by; anything darker
  // than her skin is lifted to it there, so no stray line from the photo shows on the side of the face.
  float auraW=clamp(vAuraPhoto.z,0.0,1.0);
  vec3 auraPhotoRgb=texture2D(uAuraPhoto,vAuraPhoto.xy).rgb*uAuraPhotoGain;
  auraPhotoRgb=mix(max(auraPhotoRgb,auraSkin*.92),auraPhotoRgb,smoothstep(.55,.98,auraW));
  diffuseColor.rgb=mix(diffuseColor.rgb,auraPhotoRgb,auraW);
  // Tone mapping deepens saturated skin; the albedo is eased toward grey so the lit result keeps the photo's colour.
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(dot(diffuseColor.rgb,vec3(.2126,.7152,.0722))),.22*max(clamp(vAuraTone.x,0.0,1.0),clamp(vAuraPhoto.z,0.0,1.0)));`)
      // The photograph carries the skin's fine detail; the model's own normal map has UV seams along the side of
      // the face that the scene's light drew as a dark line on the cheek and jaw.
      .replace('#include <normal_fragment_begin>','#include <normal_fragment_begin>\n  vec3 auraGeomNormal=normal;')
      .replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
  normal=normalize(mix(normal,auraGeomNormal,max(clamp(vAuraTone.x,0.0,1.0),clamp(vAuraPhoto.z,0.0,1.0))));`)
      // A soft fill under the chin and along the jaw, where the head's shape casts a deeper shadow than the photo shows.
      .replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
  float auraSkinPart=max(clamp(vAuraTone.x,0.0,1.0),clamp(vAuraPhoto.z,0.0,1.0));
  float auraUnderChin=smoothstep(1.48,1.53,vAuraTone.y)*(1.0-smoothstep(1.56,1.60,vAuraTone.y));
  totalEmissiveRadiance+=diffuseColor.rgb*auraSkinPart*(.06+.22*auraUnderChin);`);
  };
  material.customProgramCacheKey=()=>(key?key():material.type)+'|aura-photo-albedo-v1';
  material.needsUpdate=true;
}
export function applyPhotoLikeness(model,{onState,operatorStudio=false,loader=new THREE.TextureLoader()}={}){
  const textures=[];let disposed=false,hairMesh=null;
  const load=url=>new Promise((resolve,reject)=>loader.load(url,t=>{textures.push(t);resolve(t);},undefined,reject));
  // The hair is optional on its own: without it the model keeps its hair.
  const ready=Promise.all([load(PHOTO_FILES.face),load(PHOTO_FILES.knit),load(PHOTO_FILES.wool),load(PHOTO_FILES.hair).catch(()=>null)]).then(([face,knit,wool,hair])=>{
    if(disposed)return;
    face.colorSpace=THREE.SRGBColorSpace;face.anisotropy=4;
    if(hair){hair.colorSpace=THREE.SRGBColorSpace;hair.anisotropy=4;}
    let body=null;const modelHair=[];
    for(const t of [knit,wool]){t.colorSpace=THREE.SRGBColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.anisotropy=4;}
    const spline=fitSpline();
    model.traverse(o=>{
      if(!o.isMesh||!o.material||Array.isArray(o.material))return;
      const name=o.material.name,g=o.geometry;
      // Head, teeth, tongue and lashes are shortened together to the operator's proportions before the photo is placed.
      if(/^Human\./.test(name)&&!g.userData.auraLowerFace&&g.attributes.position){
        if(fitLowerFace(g.attributes.position.array)){g.attributes.position.needsUpdate=true;g.computeBoundingSphere();}
        g.userData.auraLowerFace=true;
      }
      if(name==='Human.body'||name==='Human.high-poly'){
        const p=g.attributes.position?.array,n=g.attributes.normal?.array;
        if(!p||!n)return;
        const photo=photoAttribute(p,n,spline),count=p.length/3,tone=new Float32Array(count*2),eye=name==='Human.high-poly';
        for(let i=0;i<count;i++){
          tone[i*2]=eye?0:toneWeight(p[i*3+1]);tone[i*2+1]=p[i*3+1];
          // The eyeball sits deeper than the lids, so the iris is sampled a little higher to sit level in the opening.
          if(eye&&photo[i*3+2]>0)photo[i*3+1]+=7/960;
        }
        g.setAttribute('auraPhoto',new THREE.BufferAttribute(photo,3));
        g.setAttribute('auraTone',new THREE.BufferAttribute(tone,2));
        overlay(o.material,face,1.55);
        if(!eye)body=o;
      }else if(name==='Human.tongue01'){
        // The tongue came out over the lower lip when the mouth opened wide; it sits a little further back.
        if(!g.userData.auraTongueBack){g.translate(0,-.0035,-.015);g.userData.auraTongueBack=true;}
      }else if(/eyebrows/i.test(name)){o.visible=false;o.userData.auraPhotoHidden=true;}
      else if(o.material.userData.auraFabric){
        o.material.userData.auraFabric.uKnit.value=knit;o.material.userData.auraFabric.uWool.value=wool;o.material.userData.auraFabric.uPhoto.value=1;
      }else if(MODEL_HAIR.includes(name)){
        // All three hair meshes are trimmed in front: single strands of the cards and ponytail lay over the cheek
        // and jaw as a thin dark line, and they cast it as a shadow now that the face is lit by the scene.
        if(name==='Aura V26 neutral platinum photo hair')o.material.color.setRGB(1.0,.90,.76);
        o.castShadow=false;modelHair.push(g);
      }
      else if(name==='Aura suit / boot_upper'){o.material.color.set(0x2b2829);o.material.roughness=.28;}
      else if(name==='Aura suit / boot_outsole'){o.material.color.set(0x0e0d0d);}
      else if(name==='Aura stitch thread'){o.visible=false;}
    });
    if(hair&&body){hairMesh=wearHair(body,hair,operatorStudio);if(hairMesh)for(const g of modelHair)keepBackHair(g);}
    onState?.(hairMesh?'applied-with-hair':'applied');
  }).catch(()=>{if(!disposed)onState?.('absent');});
  return {ready,dispose(){disposed=true;if(hairMesh){hairMesh.removeFromParent();hairMesh.geometry.dispose();hairMesh.material.dispose();hairMesh=null;}for(const t of textures)t.dispose();}};
}
