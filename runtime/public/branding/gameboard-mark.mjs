import * as THREE from "/vendor/three/build/three.module.js";
import { GLTFLoader } from "/vendor/three/addons/loaders/GLTFLoader.js";
const marks = /* @__PURE__ */ new Set();
let disposeScene = null;
let generation = 0;
const asset = "/branding/gameboard-v2-icon.glb";
function start() {
  const serial = ++generation;
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
  } catch {
    return;
  }
  renderer.setSize(160, 160, false);
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1.16, 1.16, 1.16, -1.16, 0.1, 10);
  camera.position.set(0, 0.12, 3);
  camera.lookAt(0, 0, 0);
  scene.add(new THREE.AmbientLight(0xb1d1ff, 1.05));
  const keyLight = new THREE.DirectionalLight(0xc9e3ff, 1.25);
  keyLight.position.set(-2, 2.4, 3); scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x608eff, 0.8);
  rimLight.position.set(2, 0.4, -2); scene.add(rimLight);
  const loader = new GLTFLoader().register((parser) => {
    parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
    return { name: "JACO_image_element_textures" };
  });
  let frame = 0, model = null, mixer = null;
  let last = -Infinity, startTime = 0;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const visible = (c) => {
    const r = c.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  };
  const disposeObject = (obj) => {
    const materials = /* @__PURE__ */ new Set(), textures = /* @__PURE__ */ new Set();
    obj.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) materials.add(m);
      }
    });
    materials.forEach((m) => {
      for (const v of Object.values(m)) if (v instanceof THREE.Texture) textures.add(v);
      m.dispose();
    });
    textures.forEach((t) => t.dispose());
  };
  function render(now) {
    if (serial !== generation) return;
    frame = requestAnimationFrame(render);
    if (document.hidden || now - last < 1e3 / 24 - 1) return;
    for (const c of marks) if (!c.isConnected) marks.delete(c);
    if (!marks.size) {
      disposeScene?.();
      return;
    }
    const targets = [...marks].filter(visible);
    if (!targets.length || !mixer) return;
    if (motion.matches && targets.every((c) => c.dataset.gameboardReady === "true")) return;
    if (!startTime) startTime = now;
    last = now;
    const t = motion.matches ? 0 : (now - startTime) / 1e3 % 16;
    mixer.setTime(t);
    const lamp = model?.getObjectByName("CenterLamp");
    if (lamp instanceof THREE.PointLight) lamp.intensity = 0.43 + 0.045 * Math.sin(Math.PI * t / 2);
    renderer.render(scene, camera);
    for (const c of targets) {
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(renderer.domElement, 0, 0, c.width, c.height);
      c.dataset.gameboardReady = "true";
      c.style.opacity = "1";
      if (c.previousElementSibling) c.previousElementSibling.style.opacity = "0";
    }
  }
  disposeScene = () => {
    generation++;
    cancelAnimationFrame(frame);
    mixer?.stopAllAction();
    if (model) {
      mixer?.uncacheRoot(model);
      disposeObject(model);
    }
    renderer.dispose();
    renderer.forceContextLoss();
    disposeScene = null;
  };
  loader.load(asset, (gltf) => {
    if (serial !== generation) {
      disposeObject(gltf.scene);
      return;
    }
    model = gltf.scene;
    scene.add(model);
    const clip = gltf.animations.find((c) => c.name === "Seamless 16s orbit");
    if (!clip || !model.getObjectByName("CenterLamp")) {
      disposeScene?.();
      return;
    }
    const soft = document.createElement("canvas");
    soft.width = soft.height = 64;
    const ctx = soft.getContext("2d");
    const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(165,215,255,.72)");
    gradient.addColorStop(0.16, "rgba(80,165,255,.48)");
    gradient.addColorStop(0.48, "rgba(38,110,255,.12)");
    gradient.addColorStop(1, "rgba(0,40,255,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(soft);
    tex.colorSpace = THREE.SRGBColorSpace;
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, opacity: 0.78 }));
    glow.scale.set(0.46, 0.46, 1);
    glow.renderOrder = 10;
    scene.add(glow);
    const originalDispose = disposeScene;
    disposeScene = () => {
      tex.dispose();
      glow.material.dispose();
      originalDispose?.();
    };
    for (const name of ["orbital_ring_1", "orbital_ring_2"]) {
      const ring = model.getObjectByName(name);
      if (ring instanceof THREE.Mesh) {
        const halo = new THREE.Mesh(ring.geometry, new THREE.MeshBasicMaterial({ color: 8698623, transparent: true, opacity: 0.21, blending: THREE.AdditiveBlending, depthWrite: false }));
        halo.scale.setScalar(1.012);
        ring.add(halo);
      }
    }
    mixer = new THREE.AnimationMixer(model);
    mixer.clipAction(clip).play();
    frame = requestAnimationFrame(render);
  }, void 0, () => {
    if (serial === generation) disposeScene?.();
  });
}
function attachGameboardMark(canvas) {
  if (!canvas.isConnected) return () => {
  };
  marks.add(canvas);
  if (!disposeScene) start();
  return () => {
    marks.delete(canvas);
    if (!marks.size) disposeScene?.();
  };
}
export {
  attachGameboardMark
};
