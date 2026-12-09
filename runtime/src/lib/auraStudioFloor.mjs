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
  const floorMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x252a32, vertexColors: true, roughness: .28, metalness: .24,
    clearcoat: .72, clearcoatRoughness: .22, envMapIntensity: .52,
  });
  const floorHeight = .008;
  const pulse = {value: .64};
  const highlight = {value: .34};
  const reflectedLogo = {
    uLogoMap: {value: null},
    uLogoVisible: {value: 0},
    uLogoHighlight: highlight,
    uLogoMirror: {value: new THREE.Vector3()},
    uLogoFrame: {value: new THREE.Vector4(0, 1, .74, .247)},
    uStudioFloorHeight: {value: floorHeight},
  };
  floorMaterial.onBeforeCompile = shader => {
    shader.uniforms.uStudioPulse = pulse;
    Object.assign(shader.uniforms, reflectedLogo);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vStudioFloor;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStudioFloor = vec2(position.x, -position.y);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vStudioFloor;
        uniform float uStudioPulse;
        uniform sampler2D uLogoMap;
        uniform float uLogoVisible, uLogoHighlight, uStudioFloorHeight;
        uniform vec3 uLogoMirror;
        uniform vec4 uLogoFrame;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec2 left = (vStudioFloor - vec2(-1.32, -1.72)) / vec2(.18, .92);
        vec2 right = (vStudioFloor - vec2(1.08, -1.78)) / vec2(.18, .92);
        float reflection = exp(-dot(left,left)) + exp(-dot(right,right));
        totalEmissiveRadiance += vec3(.083,.108,.150) * reflection * uStudioPulse;
        vec3 floorPoint = vec3(vStudioFloor.x, uStudioFloorHeight, vStudioFloor.y);
        vec3 ray = floorPoint - cameraPosition;
        vec3 logoNormal = vec3(uLogoFrame.x, 0., uLogoFrame.y);
        float planeRate = dot(ray, logoNormal);
        if (uLogoVisible > .5 && abs(planeRate) > .001) {
          float distanceBeyondFloor = dot(uLogoMirror - floorPoint, logoNormal) / planeRate;
          vec3 offset = floorPoint + ray * distanceBeyondFloor - uLogoMirror;
          vec3 logoAcross = vec3(uLogoFrame.y, 0., -uLogoFrame.x);
          vec2 uv = vec2(dot(offset,logoAcross), -offset.y) / uLogoFrame.zw + .5;
          if (distanceBeyondFloor > 0. && all(greaterThan(uv,vec2(0.))) && all(lessThan(uv,vec2(1.)))) {
            vec4 center = texture2D(uLogoMap, uv);
            vec4 a = texture2D(uLogoMap, uv + vec2(-.016,.055));
            vec4 b = texture2D(uLogoMap, uv + vec2(.016,-.055));
            vec3 color = center.rgb * center.a * .5 + (a.rgb*a.a+b.rgb*b.a)*.25;
            float gleam = 1. - smoothstep(.02,.19,abs(uv.x + .18*(uv.y-.5) - uLogoHighlight));
            float edge = smoothstep(0.,.09,min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y)));
            totalEmissiveRadiance += color * (.13 + .07 * gleam) * edge;
          }
        }
        #ifdef USE_COLOR
          totalEmissiveRadiance += vec3(.034,.042,.054) * vColor.rgb;
        #endif`);
  };
  floorMaterial.customProgramCacheKey = () => 'operator-studio-light-and-logo-reflections';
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
  const floor = surface(floorGeometry, floorMaterial, 0, floorHeight, 0);
  floor.rotation.x = -Math.PI / 2;
  const wallMaterial = new THREE.MeshStandardMaterial({color: 0x303743, roughness: .98, emissive: 0x101925, emissiveIntensity: .28, side: THREE.BackSide});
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
        vec3 color = mix(vec3(.48,.64,.89),vec3(.91,.95,1.),core);
        gl_FragColor=vec4(color,(core*.68+halo*.29)*ends*uStudioPulse);
      }`,
  });
  for (const [x, z, angle] of [[-1.32, -2.49, .26], [1.08, -2.57, -.22]]) {
    const strip = surface(new THREE.PlaneGeometry(.22, 1.58), stripMaterial, x, 1.15, z);
    strip.rotation.y = angle;
  }
  const emblem = new THREE.MeshBasicMaterial({color: 0xe0e7ef, transparent: true, alphaTest: .05, depthWrite: false});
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
  texture('/branding/jaco-logo.png', emblem, () => {
    logo.visible = true;
    reflectedLogo.uLogoMap.value = emblem.map;
  });
  let seconds = 0;
  const anchor = new THREE.Vector3();
  scene.add(room);
  return {
    update(dt, reduced, camera) {
      if (!reduced && Number.isFinite(dt)) seconds += Math.min(.1, Math.max(0, dt));
      pulse.value = reduced ? .64 : .64 + .075 * Math.sin(seconds * Math.PI / 4.3);
      if (!logo.visible) return false;
      const travel = reduced ? 0 : .5 - .5 * Math.cos(seconds * Math.PI / 10);
      // The sign keeps its size on screen when the camera comes closer (4.05 m is the whole-figure distance).
      const near = camera ? Math.min(1, Math.max(.3, (camera.position.z + 1.68) / 5.73)) : 1;
      if (camera) {
        camera.updateMatrixWorld();
        const compact = camera.aspect < 1;
        anchor.set(compact ? -.71 : -.82, .89, .5).unproject(camera).sub(camera.position);
        anchor.multiplyScalar((-1.68 - camera.position.z) / anchor.z).add(camera.position);
        logo.position.copy(anchor);
        logo.scale.setScalar((compact ? .66 : 1) * near);
      } else {
        logo.position.z = -2.58;
      }
      logo.position.z += .40 * travel * near;
      logo.rotation.y = .18 - .30 * travel;
      highlight.value = .34 + .52 * travel;
      reflectedLogo.uLogoMirror.value.copy(logo.position);
      reflectedLogo.uLogoMirror.value.y = 2 * floorHeight - logo.position.y;
      reflectedLogo.uLogoFrame.value.set(Math.sin(logo.rotation.y), Math.cos(logo.rotation.y), .74 * logo.scale.x, .247 * logo.scale.y);
      reflectedLogo.uLogoVisible.value = camera ? 1 : 0;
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
