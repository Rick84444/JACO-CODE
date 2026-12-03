// Office V40 look corrections applied at load time, without changing the pinned GLB.
//
// 1. Soft image-based fill. The office has three warm point lights and a weak hemisphere light, so any face
//    region that points away from all three (the fold under the lower lip) rendered black: a dark "goatee"
//    under the mouth. A low-intensity room environment gives every surface some light, as a real room does.
// 2. Skin tone. The face texture carries blue-grey patches around the jaw, temples and hairline from the
//    photo projection; on screen they read as stubble or bruising. Cool pixels are pulled towards the
//    skin's own warm tone and lifted slightly, keeping a share of their original detail. On the chin, the
//    painted shadow ring and patch seam are smoothed out while pore detail stays.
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

// Chin in the body atlas (the face is stored rotated: the chin points to +x), located by ray-casting screen
// points on the rendered chin to texture coordinates. Values are for a 2048 atlas and scale with the texture.
// The photo projection left a stitched seam of dark dots (x 1948-1972) and painted brown shading in front of
// it, which read as stubble under the mouth.
export const CHIN_ATLAS = Object.freeze({ cx: 1935, cy: 1062, rx: 80, ry: 150, lipEdge: 1878, seamLeft: 1948, seamRight: 1972, seamTop: 900, seamBottom: 1240 });

// Three passes of a separable box blur approximate a Gaussian; float buffer, edge-clamped.
function boxBlur(src, w, h, r) {
  let a = Float32Array.from(src), b = new Float32Array(a.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      let sum = 0; const row = y * w;
      for (let k = -r; k <= r; k++) sum += a[row + Math.min(w - 1, Math.max(0, k))];
      for (let x = 0; x < w; x++) { b[row + x] = sum / (2 * r + 1); sum += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)]; }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += b[Math.min(h - 1, Math.max(0, k)) * w + x];
      for (let y = 0; y < h; y++) { a[y * w + x] = sum / (2 * r + 1); sum += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x]; }
    }
  }
  return a;
}

/**
 * Remove the painted shading on the chin. The stitched seam is filled by interpolating across it from the skin
 * on either side; then, inside a feathered ellipse, the local tone is drawn towards the chin's median brightness
 * and warmed while pore-level detail stays. Lips are protected. Pure; returns the noticeably changed pixel count.
 * @param {Uint8ClampedArray} data RGBA bytes
 * @param {number} width
 * @param {number} height
 */
export function smoothChinShading(data, width, height, chin = CHIN_ATLAS) {
  if (!(data?.length >= width * height * 4)) throw Error('AURA_SKIN_BUFFER');
  const sx = width / 2048, sy = height / 2048, at = (x, y) => (y * width + x) * 4;
  let changed = 0;
  const xl = Math.round(chin.seamLeft * sx), xr = Math.round(chin.seamRight * sx), probe = Math.max(1, Math.round(5 * sx));
  if (xl - probe >= 0 && xr + probe <= width) {
    for (let y = Math.round(chin.seamTop * sy); y < Math.min(height, Math.round(chin.seamBottom * sy)); y++) {
      const left = [0, 0, 0], right = [0, 0, 0];
      for (let k = 1; k <= probe; k++) for (let c = 0; c < 3; c++) { left[c] += data[at(xl - k, y) + c] / probe; right[c] += data[at(xr + k - 1, y) + c] / probe; }
      for (let x = xl; x < xr; x++) { const t = (x - xl) / (xr - xl), i = at(x, y); for (let c = 0; c < 3; c++) data[i + c] = left[c] * (1 - t) + right[c] * t; changed++; }
    }
  }
  const cx = chin.cx * sx, cy = chin.cy * sy, rx = chin.rx * sx, ry = chin.ry * sy, lipEdge = chin.lipEdge * sx;
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(width, Math.ceil(cx + rx)), y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(height, Math.ceil(cy + ry));
  const w = x1 - x0, h = y1 - y0; if (w <= 0 || h <= 0) return changed;
  const lum = new Float32Array(w * h), weights = new Float32Array(w * h), histogram = new Uint32Array(256);
  let counted = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + x0, py = y + y0, i = at(px, py), r = data[i], g = data[i + 1], b = data[i + 2], L = (r + g + b) / 3;
    lum[y * w + x] = L;
    const d = ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2; if (d >= 1) continue;
    const k = Math.min(1, (1 - d) / 0.5);
    const wt = k * k * (3 - 2 * k) * (1 - smoothstep(45, 60, r - g)) * smoothstep(lipEdge, lipEdge + 12 * sx, px);
    weights[y * w + x] = wt;
    if (wt > 0.5) { histogram[Math.round(L)]++; counted++; }
  }
  if (!counted) return changed;
  let median = 0;
  for (let seen = histogram[0]; median < 255 && seen < counted / 2;) seen += histogram[++median];
  const low = boxBlur(lum, w, h, Math.max(1, Math.round(3 * sx))), sL = (SKIN[0] + SKIN[1] + SKIN[2]) / 3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const weight = weights[y * w + x]; if (weight <= 0) continue;
    const i = at(x + x0, y + y0), shift = (median - low[y * w + x]) * 0.75 * weight;
    const R = data[i] + shift, G = data[i + 1] + shift, B = data[i + 2] + shift, L = (R + G + B) / 3, warm = 0.45 * weight;
    data[i] = R * (1 - warm) + (L + (SKIN[0] - sL) * L / sL) * warm;
    data[i + 1] = G * (1 - warm) + (L + (SKIN[1] - sL) * L / sL) * warm;
    data[i + 2] = B * (1 - warm) + (L + (SKIN[2] - sL) * L / sL) * warm;
    if (weight > 0.05) changed++;
  }
  return changed;
}

// Underside of the chin: the top of the neck island in the atlas. Its grey-brown patch and dark island edge
// met the chin island along a visible grey line under the jaw (ray-cast to x 709-850, y 100-118).
export const UNDER_CHIN_ATLAS = Object.freeze({ cx: 782, cy: 118, rx: 92, ry: 30, edgeTop: 94, edgeRow: 102, refY0: 150, refY1: 170 });

/**
 * Even out the underside of the chin towards the neck tone just below it, and extend the island's first clean
 * row over its dark edge so texture filtering no longer pulls a grey line into the render. Pure; returns the
 * noticeably changed pixel count.
 * @param {Uint8ClampedArray} data RGBA bytes
 * @param {number} width
 * @param {number} height
 */
export function smoothUnderChin(data, width, height, area = UNDER_CHIN_ATLAS) {
  if (!(data?.length >= width * height * 4)) throw Error('AURA_SKIN_BUFFER');
  const sx = width / 2048, sy = height / 2048, at = (x, y) => (y * width + x) * 4;
  const cx = area.cx * sx, cy = area.cy * sy, rx = area.rx * sx, ry = area.ry * sy;
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(width, Math.ceil(cx + rx));
  const ref = [0, 0, 0]; let n = 0;
  for (let y = Math.round(area.refY0 * sy); y < Math.round(area.refY1 * sy); y++) for (let x = Math.round(cx - rx * 0.6); x < Math.round(cx + rx * 0.6); x++) {
    const i = at(x, y); for (let c = 0; c < 3; c++) ref[c] += data[i + c]; n++;
  }
  if (!n) return 0;
  for (let c = 0; c < 3; c++) ref[c] /= n;
  const refL = (ref[0] + ref[1] + ref[2]) / 3;
  let changed = 0;
  const edgeRow = Math.round(area.edgeRow * sy);
  for (let y = Math.round(area.edgeTop * sy); y < edgeRow; y++) for (let x = x0; x < x1; x++) {
    if (((x - cx) / rx) ** 2 >= 1) continue;
    const s = at(x, edgeRow), i = at(x, y); for (let c = 0; c < 3; c++) data[i + c] = data[s + c]; changed++;
  }
  for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(height, Math.ceil(cy + ry)); y++) for (let x = x0; x < x1; x++) {
    const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2; if (d >= 1) continue;
    const k = Math.min(1, (1 - d) / 0.6), weight = k * k * (3 - 2 * k) * 0.8, i = at(x, y);
    const L = (data[i] + data[i + 1] + data[i + 2]) / 3, lift = (refL - L) * weight;
    for (let c = 0; c < 3; c++) data[i + c] = (data[i + c] + lift) * (1 - 0.4 * weight) + (ref[c] + (data[i + c] - L) * 0.6) * 0.4 * weight;
    if (weight > 0.05) changed++;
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
  const changed = warmCoolSkin(pixels.data, width, height) + smoothChinShading(pixels.data, width, height) + smoothUnderChin(pixels.data, width, height);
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
