// Office V40 look corrections applied at load time, without changing the pinned GLB.
//
// 1. Soft image-based fill. The office has three warm point lights and a weak hemisphere light, so any face
//    region that points away from all three (the fold under the lower lip) rendered black: a dark "goatee"
//    under the mouth. A low-intensity room environment gives every surface some light, as a real room does.
// 2. Skin tone. The face texture carries blue-grey patches around the jaw, temples and hairline from the
//    photo projection; on screen they read as stubble or bruising. Cool pixels are pulled towards the
//    skin's own warm tone and lifted slightly, keeping a share of their original detail.
//    A weak warm light from the desk in front of her fills the remaining fold under the lower lip.
// 3. Hair edges. The hair cards use alpha testing, which leaves jagged, pixel-stepped edges. Alpha to
//    coverage uses the existing multisampling to soften them at no extra draw cost.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const OFFICE_ENVIRONMENT_INTENSITY = 0.2;
export const OFFICE_DESK_BOUNCE = 0.35;
// Face block of the MakeHuman body atlas, as fractions of the texture (x0, y0, x1, y1).
export const FACE_ATLAS_REGION = Object.freeze([0.63, 0.17, 0.985, 0.82]);
// Median of clearly warm, mid-luminance face pixels in the V40 body texture.
const SKIN = [212, 169, 150];

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Warm the cool grey areas of an RGBA pixel buffer in place, inside a fractional region.
 * Pure; returns how many pixels were changed noticeably (weight above 0.05).
 * @param {Uint8ClampedArray} data RGBA bytes
 * @param {number} width
 * @param {number} height
 * @param {readonly number[]} [region]
 */
export function warmCoolSkin(data, width, height, region = FACE_ATLAS_REGION) {
  if (!(data?.length >= width * height * 4)) throw Error('AURA_SKIN_BUFFER');
  const [fx0, fy0, fx1, fy1] = region;
  const x0 = Math.floor(fx0 * width), x1 = Math.ceil(fx1 * width), y0 = Math.floor(fy0 * height), y1 = Math.ceil(fy1 * height);
  const sL = (SKIN[0] + SKIN[1] + SKIN[2]) / 3, cr = SKIN[0] - sL, cg = SKIN[1] - sL, cb = SKIN[2] - sL;
  let changed = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
      const L = (r + g + b) / 3;
      // 0 for skin that is already warm, 1 for blue-grey; very dark or bright pixels (lashes, highlights) stay.
      const w = (1 - smoothstep(22, 50, r - b)) * smoothstep(55, 85, L) * (1 - smoothstep(220, 245, L));
      if (w <= 0) continue;
      const L2 = L + (Math.max(L, Math.min(sL, L * 1.18)) - L) * w * 0.85, k = L2 / sL;
      const mix = (c, chroma) => c * (1 - w) + (L2 + chroma * k + (c - L) * 0.35) * w;
      data[i] = mix(r, cr); data[i + 1] = mix(g, cg); data[i + 2] = mix(b, cb);
      if (w > 0.05) changed++;
    }
  }
  return changed;
}

/** Replace a material's base colour map with the skin-corrected copy. Returns the changed pixel count. */
function correctSkinMap(material) {
  const image = material?.map?.image;
  const width = image?.naturalWidth || image?.width, height = image?.naturalHeight || image?.height;
  if (!width || !height || typeof document === 'undefined') return 0;
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height);
  const changed = warmCoolSkin(pixels.data, width, height);
  context.putImageData(pixels, 0, 0);
  const source = material.map, texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = source.colorSpace; texture.flipY = source.flipY; texture.wrapS = source.wrapS; texture.wrapT = source.wrapT;
  texture.anisotropy = source.anisotropy; texture.channel = source.channel;
  material.map = texture; material.needsUpdate = true; source.dispose();
  return changed;
}

/**
 * Apply the Office V40 corrections to a loaded model. Returns a status for telemetry and a dispose function.
 * @param {THREE.Scene} scene
 * @param {THREE.Object3D} model
 * @param {THREE.WebGLRenderer} renderer
 */
export function applyOfficeLook(scene, model, renderer) {
  const status = { environment: false, skinPixels: 0, hairMaterials: 0, deskBounce: false };
  let environment = null, bounce = null;
  // Light reflected up from the desk in front of her. The three authored lights all sit above the face, so
  // the fold under the lower lip stayed dark even with the environment fill; a desk bounce is what lights
  // that area in a real office.
  model.updateMatrixWorld(true);
  const head = model.getObjectByName('Head');
  if (head) {
    const at = head.getWorldPosition(new THREE.Vector3());
    bounce = new THREE.PointLight(0xffe2c8, OFFICE_DESK_BOUNCE, 3, 2);
    bounce.name = 'Aura desk bounce';
    bounce.position.set(at.x, at.y - 0.35, at.z + 0.55);
    scene.add(bounce); status.deskBounce = true;
  }
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    scene.environment = environment; scene.environmentIntensity = OFFICE_ENVIRONMENT_INTENSITY;
    status.environment = true;
  } catch (error) { console.warn('Aura office environment unavailable', error); }
  const seen = new Set();
  model.traverse(object => {
    if (!object.isSkinnedMesh) return;
    for (const material of [].concat(object.material)) {
      if (!material || seen.has(material)) continue; seen.add(material);
      if (material.name === 'Human.body') {
        try { status.skinPixels = correctSkinMap(material); } catch (error) { console.warn('Aura skin correction skipped', error); }
      }
      if (material.alphaTest > 0 && /hair|ponytail|groom/i.test(material.name)) { material.alphaToCoverage = true; material.needsUpdate = true; status.hairMaterials++; }
    }
  });
  return { status, dispose() { if (scene.environment === environment) scene.environment = null; environment?.dispose(); if (bounce) scene.remove(bounce); } };
}
