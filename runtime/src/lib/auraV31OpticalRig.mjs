import {HAIR_CUTOFF,isPhotoHair,patchSkinLighting,patchHairMap,shaderPatch,patchLipCoat,alignWindingToNormals,fillCheeks,narrowJaw,patchFaceSkin,refineHandGirth} from './auraSurfaceDetail.mjs';
import * as THREE from 'three';
import {dressAura} from './auraOutfit.mjs';
import {applyPhotoLikeness} from './auraPhotoSkin.mjs';
import {EYE_ATLAS,STUDIO_LIGHT,approachPupil,pupilScaleForLight,materialRole} from './auraOptics.mjs';

// A small authored photographic lightbox, baked once to a filtered environment.
// No network, external HDR asset, post-process pass or extra eye mesh.
function makeStudioEnvironment(renderer){
  const room=new THREE.Scene();
  room.background=new THREE.Color(0x10141b);
  const geo=new THREE.PlaneGeometry(1,1);
  const panels=[];
  const add=(color,intensity,x,y,z,w,h)=>{
    const mat=new THREE.MeshBasicMaterial({color,toneMapped:false,side:THREE.DoubleSide});
    mat.color.multiplyScalar(intensity);
    const panel=new THREE.Mesh(geo,mat);
    panel.position.set(x,y,z);panel.scale.set(w,h,1);panel.lookAt(0,0,0);
    room.add(panel);panels.push(panel);
  };
  add(0xfff1e6,4.2,-2.5,2.2,3.8,2.3,3.6);
  add(0xc9dfff,1.1,3.0,.6,2.8,2.5,3.2);
  add(0xd1e4ff,2.0,-.8,3.0,-2.7,2.6,1.3);
  const pmrem=new THREE.PMREMGenerator(renderer);
  try{return pmrem.fromScene(room,.06,.1,20,{size:128});}
  finally{pmrem.dispose();for(const p of panels)p.material.dispose();geo.dispose();}
}
function physicalFrom(source){
  // Copy common material parameters including original texture references, alpha mode,
  // UV mapping, depth behavior, roughness and normal map. Do not copy identity.
  const target=new THREE.MeshPhysicalMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(target,source);
  // Standard.copy resets defines; restore the physical shader contract in r186.
  target.defines={STANDARD:'',PHYSICAL:''};
  target.name=source.name;return target;
}
function installPupil(material,uniform){
  const original=THREE.ShaderChunk.map_fragment;
  const anchor='texture2D( map, vMapUv )';
  if(!original.includes(anchor))return false;
  const [a,b]=EYE_ATLAS.centers;
  const remap=original.replace(anchor,'texture2D( map, auraEyeUv(vMapUv) )');
  material.onBeforeCompile=shader=>{
    shader.uniforms.uAuraPupilScale=uniform;
    shader.fragmentShader=`uniform float uAuraPupilScale;
vec2 auraEyeUv(vec2 uv) {
  vec2 a=vec2(${a[0]},${a[1]}), b=vec2(${b[0]},${b[1]});
  vec2 center=distance(uv,a)<distance(uv,b)?a:b;
  vec2 d=uv-center;
  float r=length(d),iris=${EYE_ATLAS.iris},pupil=${EYE_ATLAS.pupil};
  if(r>=iris||r<0.000001)return uv;
  float p=pupil*clamp(uAuraPupilScale,0.76,1.28);
  float oldR=r<p?r*pupil/p:pupil+(r-p)*(iris-pupil)/(iris-p);
  return center+d*(oldR/r);
}
`+shader.fragmentShader.replace('#include <map_fragment>',remap);
  };
  material.customProgramCacheKey=()=> 'aura-v31-eye-atlas-v1';
  return true;
}

function refineHandMesh(mesh){
  const g=mesh.geometry,a=g.attributes;
  if(g.userData.auraHandGirth||!mesh.isSkinnedMesh||!a.position||!a.skinIndex||!a.skinWeight)return;
  const sk=mesh.skeleton,inv=mesh.bindMatrix.clone().invert();
  const names=sk.bones.map(b=>b.name),points=sk.boneInverses.map(m=>new THREE.Vector3().setFromMatrixPosition(m.clone().invert()).applyMatrix4(inv));
  const axes=sk.bones.map((bone,i)=>{
    const match=/^(Left|Right)Hand(?:(Thumb|Index|Middle|Ring|Pinky)([123]))?$/.exec(bone.name);
    if(!match)return null;
    const [,side,digit,index]=match;
    let next=names.indexOf(digit?side+'Hand'+digit+(Number(index)+1):side+'HandMiddle1');
    let direction=next>=0?points[next].clone().sub(points[i]):null;
    if(!direction||direction.lengthSq()<1e-8){
      const parent=sk.bones.indexOf(bone.parent);
      if(parent<0)return null;
      direction=points[i].clone().sub(points[parent]);
    }
    if(direction.lengthSq()<1e-8)return null;
    return {origin:points[i].toArray(),axis:direction.normalize().toArray(),amount:digit ? .16 : .13};
  });
  if(!axes.some(Boolean))return;
  a.position.array.set(refineHandGirth(a.position.array,a.skinIndex.array,a.skinWeight.array,axes));
  a.position.needsUpdate=true;g.computeBoundingSphere();g.userData.auraHandGirth=true;
}

export function createV31OpticalRig(scene,model,renderer,{operatorStudio=false,authored=false}={}){
  const owned=new Set(),replaced=new Map(),uniform={value:1};
  let pupilReady=false,environment=null;
  let skinDetailReady=false,hairDetailReady=false;
  const antialias=renderer.getContext().getContextAttributes()?.antialias===true;
  const lights=[];
  const direct=(color,intensity,x,y,z)=>{
    const light=new THREE.DirectionalLight(color,intensity);light.position.set(x,y,z);lights.push(light);scene.add(light);return light;
  };
  const ambient=new THREE.HemisphereLight(0xe4eeff,0x37303a,STUDIO_LIGHT.ambient*(operatorStudio?1.12:1));
  lights.push(ambient);scene.add(ambient);
  const at=STUDIO_LIGHT.positions;
  direct(0xfff1e6,STUDIO_LIGHT.key*(operatorStudio?.92:1),...at.key);
  direct(0xd0e3ff,STUDIO_LIGHT.fill*(operatorStudio?1.02:1),...at.fill);
  direct(0xfff6ee,STUDIO_LIGHT.front*(operatorStudio?1.08:1),...at.front);
  direct(0xb9d6ff,STUDIO_LIGHT.rim*(operatorStudio?1.15:1),...at.rim);
  // Soft cheek fill (operator 2026-11-28: "softer and lighter on the cheeks"): two weak point lights beside the face.
  // Their falloff keeps them on the head; the cheeks no longer drop into half-shadow when they turn from the front.
  for(const side of [-1,1]){const p=new THREE.PointLight(0xfff1e8,.32,1.1,2);p.position.set(side*.32,1.60,.42);lights.push(p);scene.add(p);}
  try{environment=makeStudioEnvironment(renderer);scene.environment=environment.texture;scene.environmentIntensity=STUDIO_LIGHT.environment;}
  catch(error){console.warn('Aura optical environment unavailable',error);}
  renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure=STUDIO_LIGHT.exposure;
  // V39.1 already carries the fitted skin and photographic garment geometry.
  // Never apply V31's destructive fit/overlay or dress replacement to this asset.
  if(authored)return {ready:Promise.resolve(),view:()=>0,update:()=>({outfit:'authored',photo:'embedded',pupilScale:1,pupilReady:false,environmentReady:Boolean(environment),surfaceCount:0,skinDetailReady:false,hairDetailReady:false}),dispose(){scene.remove(...lights);scene.environment=null;environment?.dispose();}};
  const convert=source=>{
    const role=materialRole(source?.name);
    const photoHair=isPhotoHair(source?.name);
    if((role==='authored'&&!photoHair)||!source?.isMeshStandardMaterial)return source;
    if(replaced.has(source))return replaced.get(source);
    const m=physicalFrom(source);
    // Restrained surface response: not subsurface scattering or an anatomy edit.
    if(role==='skin'){
      m.ior=1.42;m.specularIntensity=.67;m.clearcoat=.08;m.clearcoatRoughness=.58;
      if(source.normalMap)m.clearcoatNormalMap=source.normalMap;
      m.clearcoatNormalScale.copy(source.normalScale).multiplyScalar(.45);
      const chunk=patchSkinLighting(THREE.ShaderChunk.lights_physical_pars_fragment);
      const lip=patchLipCoat(THREE.ShaderChunk.lights_physical_fragment);
      const even=source.map?patchFaceSkin(THREE.ShaderChunk.map_fragment):null;
      if(chunk){m.onBeforeCompile=shader=>{const patched=shaderPatch(shader.fragmentShader,'lights_physical_pars_fragment',chunk);if(patched){shader.fragmentShader=patched;skinDetailReady=true;}const wet=shaderPatch(shader.fragmentShader,'lights_physical_fragment',lip);if(wet)shader.fragmentShader=wet;const face=shaderPatch(shader.fragmentShader,'map_fragment',even);if(face)shader.fragmentShader=face;};m.customProgramCacheKey=()=> 'aura-v31-skin-wrap-lips-face-v3';}
    }else if(photoHair){
      m.alphaTest=HAIR_CUTOFF;m.alphaToCoverage=antialias;m.transparent=false;m.depthWrite=true;
      // The crown faced the sky light and the environment and burned out to white, so she looked almost bald
      // (operator 2026-11-28). Less sheen and environment on the hair, and the albedo slightly toned down.
      m.roughness=Math.min(m.roughness,.85);m.specularIntensity=.22;m.envMapIntensity=.35;m.color.setRGB(.98,.87,.66);/* platinum blonde, warmer than white (operator 2026-11-28) */
      const chunk=patchHairMap(THREE.ShaderChunk.map_fragment);
      if(chunk&&m.map){m.onBeforeCompile=shader=>{const patched=shaderPatch(shader.fragmentShader,'map_fragment',chunk);if(patched){shader.fragmentShader=patched;hairDetailReady=true;}};m.customProgramCacheKey=()=> 'aura-v31-hair-fibers-v1';}
    }else if(role==='teeth'){
      m.ior=1.53;m.specularIntensity=.65;m.roughness=.32;m.clearcoat=.12;m.clearcoatRoughness=.24;
    }else if(role==='tongue'){
      m.ior=1.36;m.specularIntensity=.62;m.roughness=.48;m.clearcoat=.24;m.clearcoatRoughness=.32;
    }else{
      m.ior=1.376;m.specularIntensity=.9;m.clearcoat=.62;m.clearcoatRoughness=.12;
      if(source.map&&!source.map.flipY)pupilReady=installPupil(m,uniform);
    }
    replaced.set(source,m);owned.add(m);return m;
  };
  const outfit=dressAura(model);
  for(const m of outfit.materials)owned.add(m);
  model.traverse(o=>{
    if(!o.isMesh||!o.material)return;
    // Eyebrows (operator 2026-11-28: "eyebrows are needed"). The model ships the brow mesh with a fully transparent
    // 2x2 texture; it gets a soft blonde-brown material of its own.
    if(!Array.isArray(o.material)&&/eyebrows/i.test(o.material.name)&&!o.userData.auraBrows){
      // Finer strands: each triangle of the brow cards shrinks toward its own centre, so every stroke is thinner.
      const g=o.geometry.index?o.geometry.toNonIndexed():o.geometry,pos=g.attributes.position.array;
      for(let i=0;i<pos.length;i+=9)for(let c=0;c<3;c++){const m=(pos[i+c]+pos[i+3+c]+pos[i+6+c])/3;for(let k=0;k<3;k++)pos[i+3*k+c]=m+(pos[i+3*k+c]-m)*.55;}
      g.attributes.position.needsUpdate=true;if(g!==o.geometry){o.geometry.dispose();o.geometry=g;}
      o.material=new THREE.MeshStandardMaterial({name:o.material.name,color:new THREE.Color(.78,.66,.50),roughness:.85,transparent:true,opacity:.6,depthWrite:false,side:THREE.DoubleSide});
      o.visible=true;o.userData.auraBrows=true;owned.add(o.material);return;
    }
    if(!Array.isArray(o.material)&&materialRole(o.material.name)==='skin'&&!o.geometry.userData.auraCheeks){
      const g=o.geometry;
      refineHandMesh(o);
      narrowJaw(g.attributes.position?.array);
      if(fillCheeks(g.attributes.position?.array,g.attributes.normal?.array)){g.attributes.position.needsUpdate=true;g.computeBoundingSphere();g.userData.auraCheeks=true;}
    }
    if(!Array.isArray(o.material)&&isPhotoHair(o.material.name)){
      const g=o.geometry,idx=g.index;
      if(idx&&alignWindingToNormals(idx.array,g.attributes.position?.array,g.attributes.normal?.array))idx.needsUpdate=true;
    }
    o.material=Array.isArray(o.material)?o.material.map(convert):convert(o.material);
  });
  let photoState='loading';
  const likeness=applyPhotoLikeness(model,{operatorStudio,onState:state=>{photoState=state;}});
  // Old materials are detached but their shared textures remain owned by the model.
  for(const old of replaced.keys())old.dispose();
  return {
    ready:likeness.ready,
    view:camera=>likeness.view(camera),
    update(dt,reduced){
      uniform.value=reduced?1:approachPupil(uniform.value,pupilScaleForLight(STUDIO_LIGHT.lightProxy),dt);
      return {outfit:outfit.garment?'casual':'authored',photo:photoState,pupilScale:uniform.value,pupilReady,environmentReady:Boolean(environment),surfaceCount:owned.size,skinDetailReady,hairDetailReady};
    },
    dispose(){
      likeness.dispose();
      scene.remove(...lights);
      scene.environment=null;environment?.dispose();
      // The model's existing disposer owns the attached materials and textures; replaced suit maps are freed here.
      for(const m of outfit.retired){for(const value of Object.values(m))if(value?.isTexture&&!outfit.materials.some(n=>n.normalMap===value))value.dispose();m.dispose();}
      owned.clear();replaced.clear();
    }
  };
}
