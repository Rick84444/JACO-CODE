import {createOperatorStudio,createStudioReflection} from './auraStudioFloor.mjs';
import * as THREE from 'three';
import {createSecondaryMotion,contactShadow} from './auraSecondaryMotion.mjs';
const HAIR=['HairFrontSway','HairBackSway','HairSideSway'];
export function createSecondaryRig(scene,model,bones,renderer,mobile,{operatorStudio=false,webcam=false,onStudioReady}={}){
  const studio=operatorStudio&&!webcam?createOperatorStudio(scene,onStudioReady):null;
  const reflection=studio||webcam?null:createStudioReflection(scene,renderer,mobile);
  const motion=createSecondaryMotion();
  const hair=[];const textiles=new Set();
  model.traverse(o=>{
    if(o.isSkinnedMesh&&HAIR.every(n=>n in (o.morphTargetDictionary||{})))hair.push(o);
    if(o.isMesh)for(const m of (Array.isArray(o.material)?o.material:[o.material])){
      if(m&&['Aura suit / technical_textile','Aura suit / reinforced_textile'].includes(m.name))textiles.add(m);
    }
  });
  const bases=[...textiles].map(m=>({m,roughness:m.roughness}));
  // A deliberately inexpensive ground-contact cue, not a ray-traced shadow or reflection.
  const geo=new THREE.PlaneGeometry(.31,.44);
  const shadows=['LeftFoot','RightFoot'].map(name=>{
    const mat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{opacity:{value:0}},vertexShader:'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',fragmentShader:'varying vec2 vUv;uniform float opacity;void main(){float r=length((vUv-.5)*2.0);float a=pow(max(0.0,1.0-r),2.0)*opacity;gl_FragColor=vec4(0.0,0.0,0.0,a);}'});
    const mesh=new THREE.Mesh(geo,mat);mesh.rotation.x=-Math.PI/2;mesh.visible=false;scene.add(mesh);
    return {entry:bones.get(name),mesh,mat};
  });
  const bodyShadow=studio&&shadows.some(shadow=>shadow.entry) ? shadows[0].mesh.clone() : null;
  if(bodyShadow){
    bodyShadow.name='Aura Floor Shadow';
    bodyShadow.material=shadows[0].mat.clone();
    bodyShadow.material.uniforms.opacity.value=.76;
    bodyShadow.scale.set(2.45,2.65,1);
    bodyShadow.renderOrder=-1;
    bodyShadow.visible=true;
    scene.add(bodyShadow);
  }
  // The fallback floor (used when the planar reflection is off, e.g. on the adaptive quality tier) fades out radially;
  // as a plain 4 m square it showed as a dark rectangle behind her legs (operator 2026-11-28).
  const fade=new Uint8Array(64*64*4);
  for(let y=0;y<64;y++)for(let x=0;x<64;x++){const r=Math.hypot(x-31.5,y-31.5)/31.5,a=Math.max(0,1-Math.min(1,Math.max(0,(r-.08)/.42)));const i=(y*64+x)*4;fade[i]=fade[i+1]=fade[i+2]=Math.round(255*a*a*(3-2*a));fade[i+3]=255;}
  const fadeMap=new THREE.DataTexture(fade,64,64);fadeMap.needsUpdate=true;fadeMap.magFilter=THREE.LinearFilter;
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(4,4),new THREE.MeshStandardMaterial({color:0x020408,metalness:.18,roughness:.72,transparent:true,opacity:.0,depthWrite:false,alphaMap:fadeMap}));
  floor.rotation.x=-Math.PI/2;floor.position.y=.008;floor.visible=false;scene.add(floor);
  const position=new THREE.Vector3(),euler=new THREE.Euler(),q=new THREE.Quaternion();
  return {update(input,dt,reduced){
    const p=motion.update(input,dt,reduced);
    for(let i=0;i<4;i++){
      const entry=bones.get(i?'Ponytail'+i:'PonytailRoot');
      if(entry)entry.bone.quaternion.copy(entry.base).multiply(q.setFromEuler(euler.set(p.pitch[i],p.yaw[i],0,'YXZ')));
    }
    // Signed weights are supported by glTF; retain the authored rest pose at zero.
    for(const o of hair)for(let i=0;i<3;i++)o.morphTargetInfluences[o.morphTargetDictionary[HAIR[i]]]=[p.front,p.back,p.side][i];
    for(const {m,roughness} of bases)m.roughness=Math.min(1,Math.max(0,roughness-p.fabric*.055));
    const wide=studio?1:reduced?0:Math.min(1,Math.max(0,input.wide||0));
    const studioLogo=studio?.update(dt,reduced,input.camera)??false;
    const reflected=reflection?.update(wide,input.quality||0,dt)??false;
    floor.visible=!studio&&wide>.01&&!reflected;floor.material.opacity=wide*.86;
    model.updateMatrixWorld(true);
    if(bodyShadow){
      model.getWorldPosition(position);
      bodyShadow.position.set(position.x+.035,.012,position.z-.14);
    }
    shadows.forEach(({entry,mesh,mat},i)=>{
      if(!entry||wide<.01){mesh.visible=false;return;}
      entry.bone.getWorldPosition(position);
      const h=contactShadow(i?input.rightLift:input.leftLift);
      mesh.visible=true;mesh.position.set(position.x,.014,position.z);
      mesh.scale.setScalar(h.scale*(studio?1.18:1));mat.uniforms.opacity.value=Math.min(.85,h.opacity*wide*(studio?2.1:1));
    });
    return {hairMeshes:hair.length,textileMaterials:bases.length,front:p.front,back:p.back,side:p.side,ground:Boolean(studio)||floor.visible||reflected,reflection:reflected,studioLogo};
  },dispose(){
    for(const {m,roughness} of bases)m.roughness=roughness;
    studio?.dispose();
    reflection?.dispose();
    if(bodyShadow){scene.remove(bodyShadow);bodyShadow.material.dispose();}
    scene.remove(floor,...shadows.map(x=>x.mesh));floor.geometry.dispose();floor.material.dispose();geo.dispose();for(const x of shadows)x.mat.dispose();
  }};
}
