// The operator's photograph, cut out and laid over the 3D figure (2026-11-29). The face is projected from the front
// onto the head and eyes in the bind pose, so it moves with every expression and with speech, and the scene's lights
// shade it by the head's shape. The cut-out hair is shown while she faces the viewer. Knit and wool cut from the same photo dress the figure. The images are local files that are
// never part of the repository; without them the figure is left as it was.
import * as THREE from 'three';
import {fitSpline,fitFace,photoAttribute,PHOTO_TONES,toneWeight,hairSheet,INNER_HAIR_SHEET,sideSheet,sideHairOpacity,hairSheetOpacity,frontStrandsTrimmed,neckShade,mouthInside,PHOTO_CROP} from './auraPhotoParts.mjs';
export const PHOTO_FILES=Object.freeze({face:'/branding/aura-photo-albedo.jpg',knit:'/branding/aura-photo-knit.jpg',wool:'/branding/aura-photo-wool.jpg',hair:'/branding/aura-photo-hair.png',hairInner:'/branding/aura-photo-hair-inner.png',hairSide:'/branding/aura-photo-hair-side.png',bodyFront:'/branding/aura-photo-body-front.jpg',bodyBack:'/branding/aura-photo-body-back.jpg'});
const MODEL_HAIR=Object.freeze(['Aura V26 neutral platinum photo hair','Aura platinum hair cards','Human.ponytail01']);
// The cut-out hair as a skinned sheet: it follows the head at the top and the chest at its ends.
function wearHair(body,texture,tint,sheet=hairSheet(),name='aura-photo-hair',order=3){
  const bones=body.skeleton?.bones||[],head=bones.findIndex(b=>b.name==='Head'),chest=bones.findIndex(b=>b.name==='Spine2');
  if(head<0||chest<0)return null;
  const count=sheet.headWeight.length,joints=new Uint16Array(count*4),weights=new Float32Array(count*4);
  for(let i=0;i<count;i++){joints[i*4]=head;joints[i*4+1]=chest;weights[i*4]=sheet.headWeight[i];weights[i*4+1]=1-sheet.headWeight[i];}
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(sheet.position,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(sheet.uv,2));
  g.setAttribute('skinIndex',new THREE.BufferAttribute(joints,4));g.setAttribute('skinWeight',new THREE.BufferAttribute(weights,4));
  g.setIndex(sheet.index);
  const properties={name:'Aura photo hair sheet',map:texture,color:new THREE.Color(tint,tint,tint),transparent:true,depthWrite:false,alphaTest:.012,side:THREE.DoubleSide};
  const material=new THREE.MeshBasicMaterial({...properties,toneMapped:false});
  const mesh=new THREE.SkinnedMesh(g,material);
  mesh.name=name;mesh.position.copy(body.position);mesh.quaternion.copy(body.quaternion);mesh.scale.copy(body.scale);
  mesh.bind(body.skeleton,body.bindMatrix);mesh.frustumCulled=false;mesh.renderOrder=order;
  body.parent.add(mesh);
  return mesh;
}
// The model's own front strands would show through the cut-out; the volume behind the head stays. Both versions of
// the triangle list are kept so the strands return when she turns and the flat cut-out fades.
function frontTrim(geometry){
  const index=geometry.index,position=geometry.attributes.position;
  if(!index||!position)return null;
  if(geometry.userData.auraHairIndex)return geometry.userData.auraHairIndex;
  const kept=[];
  for(let k=0;k+2<index.count;k+=3){
    const tri=[index.getX(k),index.getX(k+1),index.getX(k+2)];
    const y=(position.getY(tri[0])+position.getY(tri[1])+position.getY(tri[2]))/3,z=(position.getZ(tri[0])+position.getZ(tri[1])+position.getZ(tri[2]))/3;
    // Beside the jaw the strands sit almost level with the cheek and showed as a dark line along it.
    if((y<1.63?z<-.025:z<.012)||(y>1.748&&z<.08))kept.push(...tri);
  }
  const Index=position.count>65535?THREE.Uint32BufferAttribute:THREE.Uint16BufferAttribute;
  return geometry.userData.auraHairIndex={full:index,back:new Index(kept,1)};
}
// Takes the gloss off a material; shade darkens its colour.
function matte(material,{shade,tint,specularIntensity,envMapIntensity,roughness}){
  if('clearcoat' in material)material.clearcoat=0;
  if(specularIntensity!==undefined&&'specularIntensity' in material)material.specularIntensity=specularIntensity;
  if(envMapIntensity!==undefined)material.envMapIntensity=envMapIntensity;
  if(roughness!==undefined)material.roughness=roughness;
  if(shade!==undefined)material.color?.multiplyScalar(shade);
  // Natural ivory teeth and a pink, slightly moist tongue, as in the operator's mouth reference (2026-11-29).
  if(tint)material.color?.setRGB(...tint);
  material.needsUpdate=true;
}
// Scales a part about its own middle, in the bind pose.
function shrink(geometry,sx,sy,sz){
  geometry.computeBoundingBox();
  const c=geometry.boundingBox.getCenter(new THREE.Vector3());
  geometry.translate(-c.x,-c.y,-c.z);geometry.scale(sx,sy,sz);geometry.translate(c.x,c.y,c.z);
}
const srgb=c=>{const l=new THREE.Color().setRGB(c[0]/255,c[1]/255,c[2]/255,THREE.SRGBColorSpace);return new THREE.Vector3(l.r,l.g,l.b);};
function overlay(material,texture,gain,blend){
  const previous=material.onBeforeCompile,key=material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile=(shader,renderer)=>{
    previous?.call(material,shader,renderer);
    shader.uniforms.uAuraPhoto={value:texture};shader.uniforms.uAuraPhotoGain={value:gain};
    shader.uniforms.uAuraPhotoBlend=blend;
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>','#include <common>\nattribute vec3 auraPhoto;\nattribute vec4 auraTone;\nvarying vec3 vAuraPhoto;\nvarying vec4 vAuraTone;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\n  vAuraPhoto=auraPhoto;\n  vAuraTone=auraTone;');
    shader.uniforms.uToneNeck={value:srgb(PHOTO_TONES.neck)};shader.uniforms.uToneFace={value:srgb(PHOTO_TONES.face)};shader.uniforms.uToneTop={value:srgb(PHOTO_TONES.forehead)};
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\nuniform sampler2D uAuraPhoto;\nuniform float uAuraPhotoGain;\nuniform float uAuraPhotoBlend;\nuniform vec3 uToneNeck;\nuniform vec3 uToneFace;\nuniform vec3 uToneTop;\nvarying vec3 vAuraPhoto;\nvarying vec4 vAuraTone;')
      // The de-lit photograph is the skin's colour before lighting, so the scene's lights shade it by the head's
      // shape. vAuraTone: x = how much of the photo's skin tone, y = bind height, z = the neck's shadow. Texture and tones are linear.
      .replace('#include <color_fragment>',`#include <color_fragment>
  vec3 auraSkin=mix(mix(uToneNeck,uToneFace,smoothstep(1.52,1.58,vAuraTone.y)),uToneTop,smoothstep(1.65,1.70,vAuraTone.y))*uAuraPhotoGain;
  // Beside the jaw the portrait is in shadow; the plain skin there matched the lit cheek and showed as a pale strip.
  auraSkin*=mix(.79,1.0,smoothstep(1.565,1.635,vAuraTone.y));
  diffuseColor.rgb=mix(diffuseColor.rgb,auraSkin,clamp(vAuraTone.x,0.0,1.0)*0.96);
  // Toward the edge of the outline the portrait has the ear, its folds and the background close by; anything darker
  // than her skin is lifted to it there, so no stray line from the photo shows on the side of the face.
  // w: inside the mouth, where the photograph has closed lips.
  float auraW=clamp(vAuraPhoto.z,0.0,1.0)*(1.0-clamp(vAuraTone.w,0.0,1.0));
  vec3 auraPhotoRgb=texture2D(uAuraPhoto,vAuraPhoto.xy).rgb*uAuraPhotoGain;
  // Not below the mouth, where the dark edge is the portrait's own jaw line.
  auraPhotoRgb=mix(auraPhotoRgb,mix(max(auraPhotoRgb,auraSkin*.92),auraPhotoRgb,smoothstep(.55,.98,auraW)),smoothstep(1.585,1.61,vAuraTone.y));
  diffuseColor.rgb=mix(diffuseColor.rgb,auraPhotoRgb,auraW*uAuraPhotoBlend);
  // Tone mapping deepens saturated skin; the albedo is eased toward grey so the lit result keeps the photo's colour.
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(dot(diffuseColor.rgb,vec3(.2126,.7152,.0722))),.18*max(clamp(vAuraTone.x,0.0,1.0),clamp(vAuraPhoto.z,0.0,1.0)));
  // Where the photograph does not reach, the neck gets the jaw shadow it has there.
  // The inside of the mouth is a warm dark red, as in the operator's mouth reference, not black.
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.30,.075,.07),clamp(vAuraTone.w,0.0,1.0));
  diffuseColor.rgb*=1.0-vec3(.22,.24,.26)*clamp(vAuraTone.z,0.0,1.0)*(1.0-auraW);`)
      // Skin as matte as in the portrait; the model's own gloss showed as shine on the forehead and nose.
      .replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
  roughnessFactor=mix(roughnessFactor,max(roughnessFactor,.76),max(clamp(vAuraTone.x,0.0,1.0),clamp(vAuraPhoto.z,0.0,1.0)));`)
      // The photograph carries the skin's fine detail; the model's own normal map has UV seams along the side of
      // the face that the scene's light drew as a dark line on the cheek and jaw.
      .replace('#include <normal_fragment_begin>','#include <normal_fragment_begin>\n  vec3 auraGeomNormal=normal;')
      .replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
  float auraSkinNormal=max(clamp(vAuraTone.x,0.0,1.0),clamp(vAuraPhoto.z,0.0,1.0));
  normal=normalize(mix(normal,auraGeomNormal,uAuraPhotoBlend*auraSkinNormal));
  // Below the mouth the photograph carries its own light, so the head's shape must not shade it a second time: the
  // model's chin showed as a separate knob and the jaw line disappeared.
  float auraLower=(1.0-smoothstep(1.575,1.605,vAuraTone.y))*auraSkinNormal;
  normal=normalize(mix(normal,vec3(0.0,0.05,1.0),.48*auraLower*auraW));`)
      // An even fill, so the skin keeps its colour in the dark studio.
      .replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
  totalEmissiveRadiance+=diffuseColor.rgb*max(clamp(vAuraTone.x,0.0,1.0),clamp(vAuraPhoto.z,0.0,1.0))*.06;`);
  };
  material.customProgramCacheKey=()=>(key?key():material.type)+'|aura-photo-albedo-v10';
  material.needsUpdate=true;
}
export function applyPhotoLikeness(model,{onState,operatorStudio=false,loader=new THREE.TextureLoader()}={}){
  const textures=[];let disposed=false,hairMesh=null,headBone=null,headInverse=null,trimmed=false,innerMesh=null;const sides=[];
  // From the side the front projection stretches, so the studio eases it a little as she turns away.
  const blend={value:operatorStudio?.88:1},strands=[];
  const facing=new THREE.Vector3(),toCamera=new THREE.Vector3(),delta=new THREE.Matrix4();
  const load=url=>new Promise((resolve,reject)=>loader.load(url,t=>{textures.push(t);resolve(t);},undefined,reject));
  // The hair is optional on its own: without it the model keeps its hair.
  const ready=Promise.all([load(PHOTO_FILES.face),load(PHOTO_FILES.knit),load(PHOTO_FILES.wool),
    load('/branding/aura-photo-knit-v2.jpg').catch(()=>null),load('/branding/aura-photo-wool-v2.jpg').catch(()=>null),
    ...[PHOTO_FILES.hair,PHOTO_FILES.hairInner,PHOTO_FILES.hairSide,PHOTO_FILES.bodyFront,PHOTO_FILES.bodyBack].map(url=>load(url).catch(()=>null))]).then(([face,knit,wool,knitV2,woolV2,hair,hairInner,hairSide,bodyFront,bodyBack])=>{
    if(disposed)return;
    face.colorSpace=THREE.SRGBColorSpace;face.anisotropy=4;
    for(const t of [hair,hairInner,hairSide,bodyFront,bodyBack])if(t){t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;}
    let body=null;const modelHair=[];
    for(const t of [knit,wool,knitV2,woolV2].filter(Boolean)){t.colorSpace=THREE.SRGBColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.anisotropy=4;}
    const spline=fitSpline();
    model.traverse(o=>{
      if(!o.isMesh||!o.material||Array.isArray(o.material))return;
      const name=o.material.name,g=o.geometry;
      // Head, teeth, tongue and lashes are shortened together to the operator's proportions before the photo is placed.
      if(/^Human\./.test(name)&&!g.userData.auraLowerFace&&g.attributes.position){
        if(fitFace(g.attributes.position.array)){g.attributes.position.needsUpdate=true;g.computeBoundingSphere();}
        g.userData.auraLowerFace=true;
      }
      if(name==='Human.body'||name==='Human.high-poly'){
        const p=g.attributes.position?.array,n=g.attributes.normal?.array;
        if(!p||!n)return;
        const photo=photoAttribute(p,n,spline),count=p.length/3,tone=new Float32Array(count*4),eye=name==='Human.high-poly';
        for(let i=0;i<count;i++){
          tone[i*4]=eye?0:toneWeight(p[i*3+1]);tone[i*4+1]=p[i*3+1];tone[i*4+2]=eye?0:neckShade(p[i*3+1],p[i*3+2]);tone[i*4+3]=eye?0:mouthInside(p[i*3],p[i*3+1],p[i*3+2],n[i*3+2]);
          // The eyeball sits deeper than the lids, so the iris is sampled a little higher to sit level in the opening.
          if(eye&&photo[i*3+2]>0)photo[i*3+1]+=7/PHOTO_CROP.height;
        }
        g.setAttribute('auraPhoto',new THREE.BufferAttribute(photo,3));
        g.setAttribute('auraTone',new THREE.BufferAttribute(tone,4));
        overlay(o.material,face,1.55,blend);
        // The photograph already carries its own shine and catchlights; the model's gloss doubled them and made the
        // skin and lips look like plastic.
        matte(o.material,eye?{specularIntensity:.08,envMapIntensity:.04,roughness:.7}:{specularIntensity:.3});
        if(!eye)body=o;
      }else if(name==='Human.tongue01'){
        // The tongue came out over the lower lip when the mouth opened wide; it sits further back, in shadow.
        if(!g.userData.auraTongueBack){g.translate(0,-.0045,-.018);g.userData.auraTongueBack=true;matte(o.material,{tint:[.62,.32,.32],specularIntensity:.18,envMapIntensity:.05,roughness:.55});}
      }else if(name==='Human.teeth_base'){
        // Smaller, dimmer teeth: at full size and brightness they read as a denture.
        if(!g.userData.auraTeeth){
          shrink(g,.9,.80,.96);
          // Set a little lower behind the lips (operator 2026-11-29: the teeth showed too much while she speaks).
          g.translate(0,-.0022,-.001);g.userData.auraTeeth=true;
          matte(o.material,{tint:[.94,.90,.82],specularIntensity:.35,envMapIntensity:.12,roughness:.38});
        }
      }else if(/eyebrows|eyelashes/i.test(name)){o.visible=false;o.userData.auraPhotoHidden=true;} // both are in the photo
      else if(o.material.userData.auraFabric){
        o.material.userData.auraFabric.uKnit.value=knitV2||knit;o.material.userData.auraFabric.uWool.value=woolV2||wool;// The tiled photo knit stretched into zigzags over the arms (operator 2026-11-29: the clothes look unreal);
        // the drawn rib, in the photo's colour, reads as knitwear.
        o.material.userData.auraFabric.uPhoto.value=(knitV2&&woolV2)?0.65:0;
        // Her own clothes from the full-figure photos, when both are present.
        if(bodyFront&&bodyBack){const f=o.material.userData.auraFabric;f.uBodyFront.value=bodyFront;f.uBodyBack.value=bodyBack;f.uBody.value=1;}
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
    if(hair&&body){
      // Unlit, so in the darker studio it is toned down to sit in the same light as her.
      hairMesh=wearHair(body,hair,operatorStudio?.86:.93);
      if(hairMesh){
        const head=body.skeleton.bones.findIndex(b=>b.name==='Head');
        headBone=body.skeleton.bones[head];headInverse=body.skeleton.boneInverses[head];
        for(const g of modelHair){const trim=frontTrim(g);if(trim){strands.push([g,trim]);g.setIndex(trim.back);}}
        trimmed=true;
        const tint=operatorStudio?.86:.93;
        if(hairInner)innerMesh=wearHair(body,hairInner,tint*.9,hairSheet(INNER_HAIR_SHEET),'aura-photo-hair-inner',2);
        // The side view is mirrored for her other side.
        if(hairSide)for(const side of [-1,1]){
          const mesh=wearHair(body,hairSide,tint*.88,sideSheet(side),'aura-photo-hair-side',3);
          if(mesh){mesh.material.opacity=0;sides.push([side,mesh]);}
        }
      }
    }
    onState?.(hairMesh?'applied-with-hair':'applied');
  }).catch(()=>{if(!disposed)onState?.('absent');});
  // Called once per frame after the pose: how much of the flat cut-out can be shown from where the camera stands.
  function view(camera){
    if(!hairMesh||!headBone)return 0;
    facing.set(0,0,1).transformDirection(delta.multiplyMatrices(headBone.matrixWorld,headInverse));
    toCamera.setFromMatrixPosition(headBone.matrixWorld).negate().add(camera.position);
    const turn=Math.atan2(facing.x,facing.z)-Math.atan2(toCamera.x,toCamera.z);
    const opacity=hairSheetOpacity(Math.atan2(Math.sin(turn),Math.cos(turn)));
    hairMesh.material.opacity=opacity;
    if(innerMesh)innerMesh.material.opacity=opacity;
    toCamera.normalize();
    for(const [side,mesh] of sides){
      facing.set(side,0,0).transformDirection(delta.multiplyMatrices(headBone.matrixWorld,headInverse));
      mesh.material.opacity=sideHairOpacity(facing.dot(toCamera));
    }
    if(operatorStudio)blend.value=.88+.12*opacity;
    // With hair hung at both sides the straight model strands stay out of the way at every angle.
    const next=sides.length?true:frontStrandsTrimmed(opacity,trimmed);
    if(next!==trimmed){trimmed=next;for(const [g,trim] of strands)g.setIndex(next?trim.back:trim.full);}
    return opacity;
  }
  return {ready,view,dispose(){disposed=true;for(const mesh of [hairMesh,innerMesh,...sides.map(s=>s[1])])if(mesh){mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose();}hairMesh=innerMesh=null;sides.length=0;for(const t of textures)t.dispose();}};
}
