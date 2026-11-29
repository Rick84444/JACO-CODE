import * as THREE from 'three';
import {Reflector} from 'three/addons/objects/Reflector.js';
import {createReflectionGate} from './auraReflectionGate.mjs';
export {createReflectionGate,reflectionAllowed} from './auraReflectionGate.mjs';

export function createOperatorStudio(scene, onReady) {
  const room = new THREE.Group();
  room.name = 'Operator Studio';
  const loader = new THREE.TextureLoader();
  const textures = [];
  let disposed = false;
  const texture = (url, material, onLoad) => {
    const map = loader.load(url, loaded => {
      if (disposed) return;
      loaded.colorSpace = THREE.SRGBColorSpace;
      material.map = loaded;
      material.needsUpdate = true;
      onLoad?.();
      onReady?.();
    }, undefined, error => {
      if (!disposed) console.warn('Operator studio texture unavailable', url, error);
    });
    textures.push(map);
  };
  const surface = (geometry, material, x, y, z) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    room.add(mesh);
    return mesh;
  };
  const floorMaterial = new THREE.MeshStandardMaterial({color: 0x3c3e43, vertexColors: true, roughness: .86, metalness: .03});
  const pulse = {value: .68};
  floorMaterial.onBeforeCompile = shader => {
    shader.uniforms.uStudioPulse = pulse;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vStudioFloor;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStudioFloor = vec2(position.x, -position.y);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vStudioFloor;\nuniform float uStudioPulse;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec2 left = (vStudioFloor - vec2(-1.32, -1.72)) / vec2(.14, .71);
        vec2 right = (vStudioFloor - vec2(1.08, -1.78)) / vec2(.14, .71);
        float reflection = exp(-dot(left,left)) + exp(-dot(right,right));
        totalEmissiveRadiance += vec3(.052,.092,.15) * reflection * uStudioPulse;`);
  };
  floorMaterial.customProgramCacheKey = () => 'operator-studio-light-reflections';
  const floorGeometry = new THREE.PlaneGeometry(12, 12, 40, 40);
  const positions = floorGeometry.attributes.position;
  const floorColors = new Float32Array(positions.count * 3);
  for (let i = 0; i < positions.count; i++) {
    const across = positions.getX(i) / 1.35;
    const depth = (positions.getY(i) + .30) / 1.05;
    const pool = Math.exp(-(across * across + depth * depth));
    const value = .34 + .66 * pool;
    floorColors.fill(value, i * 3, i * 3 + 3);
  }
  floorGeometry.setAttribute('color', new THREE.BufferAttribute(floorColors, 3));
  const floor = surface(floorGeometry, floorMaterial, 0, .008, 0);
  floor.rotation.x = -Math.PI / 2;
  const wallMaterial = new THREE.MeshStandardMaterial({color: 0x34383e, roughness: .95, side: THREE.BackSide});
  const wall = new THREE.CylinderGeometry(5, 5, 3.6, 32, 1, true, Math.PI - 1.5, 3);
  surface(wall, wallMaterial, 0, 1.8, 2.25);
  // CC0 photography: https://polyhaven.com/a/rough_concrete
  texture('/branding/studio-concrete.jpg', wallMaterial);
  const stripMaterial = new THREE.ShaderMaterial({
    uniforms: {uStudioPulse: pulse},
    transparent: true,
    depthWrite: false,
    vertexShader: `varying vec2 vStrip;
      void main() { vStrip=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec2 vStrip;
      uniform float uStudioPulse;
      void main() {
        float across = abs(vStrip.x-.5);
        float ends = smoothstep(0.,.08,vStrip.y) * smoothstep(0.,.08,1.-vStrip.y);
        float core = 1.-smoothstep(.013,.068,across);
        float halo = exp(-across*12.) * (1.-smoothstep(.30,.50,across));
        vec3 color = mix(vec3(.16,.43,.85),vec3(.76,.88,1.),core);
        gl_FragColor=vec4(color,(core*.68+halo*.29)*ends*uStudioPulse);
      }`,
  });
  for (const [x, z, angle] of [[-1.32, -2.49, .26], [1.08, -2.57, -.22]]) {
    const strip = surface(new THREE.PlaneGeometry(.22, 1.58), stripMaterial, x, 1.15, z);
    strip.rotation.y = angle;
  }
  const highlight = {value: .34};
  const emblem = new THREE.MeshBasicMaterial({color: 0xc4cbd5, transparent: true, alphaTest: .05, depthWrite: false});
  emblem.onBeforeCompile = shader => {
    shader.uniforms.uLogoHighlight = highlight;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uLogoHighlight;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        #ifdef USE_MAP
          float streak = abs(vMapUv.x + .18 * (vMapUv.y - .5) - uLogoHighlight);
          float gleam = 1.0 - smoothstep(.015, .14, streak);
          diffuseColor.rgb += vec3(.48, .62, .78) * gleam * .29 * diffuseColor.a;
        #endif`);
  };
  emblem.customProgramCacheKey = () => 'operator-studio-logo-glint';
  const logo = surface(new THREE.PlaneGeometry(.74, .247), emblem, -.72, 1.96, -2.58);
  logo.name = 'JACO Studio Logo';
  logo.rotation.y = .18;
  logo.visible = false;
  texture('/branding/jaco-logo.png', emblem, () => { logo.visible = true; });
  let seconds = 0;
  const anchor = new THREE.Vector3();
  scene.add(room);
  return {
    update(dt, reduced, camera) {
      if (!reduced && Number.isFinite(dt)) seconds += Math.min(.1, Math.max(0, dt));
      pulse.value = reduced ? .68 : .68 + .10 * Math.sin(seconds * Math.PI / 3.4);
      if (!logo.visible) return false;
      const travel = reduced ? 0 : .5 - .5 * Math.cos(seconds * Math.PI / 10);
      if (camera) {
        camera.updateMatrixWorld();
        const compact = camera.aspect < 1;
        anchor.set(compact ? -.71 : -.82, .81, .5).unproject(camera).sub(camera.position);
        anchor.multiplyScalar((-1.68 - camera.position.z) / anchor.z).add(camera.position);
        logo.position.copy(anchor);
        logo.scale.setScalar(compact ? .66 : 1);
      } else {
        logo.position.z = -2.58;
      }
      logo.position.z += .40 * travel;
      logo.rotation.y = .18 - .30 * travel;
      highlight.value = .34 + .52 * travel;
      return true;
    },
    dispose() {
      disposed = true;
      scene.remove(room);
      for (const mesh of room.children) {
        mesh.geometry.dispose();
      }
      for (const material of new Set(room.children.map(mesh => mesh.material))) material.dispose();
      for (const map of textures) map.dispose();
    },
  };
}
const SHADER={
  name:'AuraStudioFloor',
  uniforms:{color:{value:null},tDiffuse:{value:null},textureMatrix:{value:null},uOpacity:{value:1}},
  // The floor fades out toward its edge; a hard-edged dark square showed behind her (2026-11-28).
  vertexShader:Reflector.ReflectorShader.vertexShader.replace('void main() {','varying vec2 vAuraLocal;\nvoid main() {\n\tvAuraLocal = position.xy;'),
  fragmentShader:`
    uniform vec3 color;
    uniform sampler2D tDiffuse;
    uniform float uOpacity;
    varying vec4 vUv;
    varying vec2 vAuraLocal;
    #include <logdepthbuf_pars_fragment>
    void main(){
      #include <logdepthbuf_fragment>
      vec2 uv=vUv.xy/vUv.w;
      vec2 d=vec2(0.005,0.005);
      vec3 r=texture2D(tDiffuse,uv).rgb*.40;
      r+=(texture2D(tDiffuse,uv+vec2(d.x,0.0)).rgb+texture2D(tDiffuse,uv-vec2(d.x,0.0)).rgb+texture2D(tDiffuse,uv+vec2(0.0,d.y)).rgb+texture2D(tDiffuse,uv-vec2(0.0,d.y)).rgb)*.15;
      float edge=1.0-smoothstep(.08,.50,length(vAuraLocal)/2.0);
      gl_FragColor=vec4(color+r*.23,uOpacity*edge);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
};
export function createStudioReflection(scene,renderer,mobile){
  const capable=!mobile&&Boolean(renderer.extensions.has('EXT_color_buffer_float'));
  let floor=null;
  const gate=createReflectionGate();
  return {
    update(wide,quality,dt=1/30){
      const on=gate.update({wide,quality,mobile,capable},dt);
      if(on&&!floor){
        floor=new Reflector(new THREE.PlaneGeometry(4,4),{textureWidth:256,textureHeight:256,multisample:0,clipBias:.001,color:0x020408,shader:SHADER});
        floor.rotation.x=-Math.PI/2;floor.position.y=.008;
        floor.material.transparent=true;floor.material.depthWrite=true;scene.add(floor);
      }
      if(floor){floor.visible=on;floor.material.uniforms.uOpacity.value=wide*.94;}
      return on;
    },
    get renderTarget(){return floor?.getRenderTarget()||null;},
    dispose(){if(floor){scene.remove(floor);floor.geometry.dispose();floor.dispose();floor=null;}}
  };
}
