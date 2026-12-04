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
import { patchSkinLighting, shaderPatch } from './auraSurfaceDetail.mjs';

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
export const CHIN_ATLAS = Object.freeze({ cx: 1922, cy: 1060, rx: 125, ry: 300, lips: { cx: 1858, cy: 1050, rx: 30, ry: 80 }, seamLeft: 1948, seamRight: 1972, seamTop: 900, seamBottom: 1240 });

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
  const cx = chin.cx * sx, cy = chin.cy * sy, rx = chin.rx * sx, ry = chin.ry * sy;
  const lcx = chin.lips.cx * sx, lcy = chin.lips.cy * sy, lrx = chin.lips.rx * sx, lry = chin.lips.ry * sy;
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(width, Math.ceil(cx + rx)), y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(height, Math.ceil(cy + ry));
  const w = x1 - x0, h = y1 - y0; if (w <= 0 || h <= 0) return changed;
  // Frequency separation, as a retoucher does it: the streaks, patches and grey stubble-like texture live in
  // the low and middle frequencies, so those are replaced by a heavily blurred, warmed fill; a share of the
  // finest grain (pores) is laid back on top so the skin does not look like plastic.
  const weights = new Float32Array(w * h), channels = [0, 1, 2].map(() => new Float32Array(w * h));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + x0, py = y + y0, i = at(px, py), r = data[i], g = data[i + 1], b = data[i + 2];
    channels[0][y * w + x] = r; channels[1][y * w + x] = g; channels[2][y * w + x] = b;
    const d = ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2; if (d >= 1) continue;
    const k = Math.min(1, (1 - d) / 0.45);
    const lip = ((px - lcx) / lrx) ** 2 + ((py - lcy) / lry) ** 2;
    weights[y * w + x] = k * k * (3 - 2 * k) * smoothstep(1, 1.6, lip);
  }
  const wide = Math.max(2, Math.round(22 * sx)), grain = Math.max(1, Math.round(2 * sx));
  const lows = channels.map(c => boxBlur(c, w, h, wide)), fines = channels.map(c => boxBlur(c, w, h, grain));
  const sL = (SKIN[0] + SKIN[1] + SKIN[2]) / 3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const n = y * w + x, weight = weights[n]; if (weight <= 0) continue;
    const i = at(x + x0, y + y0), L = (lows[0][n] + lows[1][n] + lows[2][n]) / 3;
    for (let c = 0; c < 3; c++) {
      const fill = lows[c][n] * 0.4 + (L + (SKIN[c] - sL) * L / sL) * 0.6;
      const detail = (channels[c][n] - fines[c][n]) * 0.5;
      data[i + c] = channels[c][n] * (1 - weight) + (fill + detail) * weight;
    }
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

// Face shape towards the operator's reference portrait (operator 2026-12-03: "too masculine, wrong proportions").
// Measured on a near-orthographic front render against the reference, in units of the interpupillary distance:
// jaw width 1.94 vs 1.51, mouth width 0.87 vs 0.73, eye-to-chin 1.66 vs 1.80, and thin lips. The warp tapers the
// jaw, narrows and lengthens the chin, narrows the mouth and fills the lips. Landmarks are texture positions on the
// body (the photo projection fixes them), so the frame follows the face whatever the mesh's own axes are.
export const FACE_LANDMARKS_UV = Object.freeze({ cornerA: [1866, 865], cornerB: [1866, 1255], lip: [1858, 1050], chin: [1965, 1062], nose: [1795, 1045] });
// lowerLength stretches mouth-to-chin: eye-to-chin had to grow by about 8 %, i.e. mouth-to-chin by about 19 %.
export const FACE_SHAPE = Object.freeze({ jaw: 0.32, chinNarrow: 0.25, chinDrop: 0.12, lowerLength: 0.17, mouthNarrow: 0.16, lipFull: 0.55, lipForward: 0.08 });

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** The face frame from body landmarks: origin at the lips, x across the mouth, y up, z forward; m = scale unit. */
export function faceFrame(position, uv, landmarks = FACE_LANDMARKS_UV, size = 2048) {
  const near = ([U, V]) => { let best = 0, bd = Infinity; for (let i = 0; i < uv.length / 2; i++) { const d = (uv[i * 2] * size - U) ** 2 + (uv[i * 2 + 1] * size - V) ** 2; if (d < bd) { bd = d; best = i; } } return [position[best * 3], position[best * 3 + 1], position[best * 3 + 2]]; };
  const a = near(landmarks.cornerA), b = near(landmarks.cornerB), origin = near(landmarks.lip), chin = near(landmarks.chin), nose = near(landmarks.nose);
  const ex = unit(sub(b, a)), m = Math.hypot(...sub(b, a)) / 2;
  let up = sub(nose, chin); const k = dot(up, ex); up = unit([up[0] - ex[0] * k, up[1] - ex[1] * k, up[2] - ex[2] * k]);
  let ez = unit([ex[1] * up[2] - ex[2] * up[1], ex[2] * up[0] - ex[0] * up[2], ex[0] * up[1] - ex[1] * up[0]]);
  if (dot(sub(nose, origin), ez) < 0) ez = [-ez[0], -ez[1], -ez[2]];
  return { origin, ex, ey: up, ez, m };
}

/**
 * Warp positions with the face-shape field. Positions are in the same space as the frame. Pure; returns a new array.
 * @param {ArrayLike<number>} position xyz per vertex
 */
export function warpFaceShape(position, frame, shape = FACE_SHAPE) {
  const out = Float32Array.from(position), { origin, ex, ey, ez, m } = frame;
  for (let i = 0; i < position.length / 3; i++) {
    const d = [position[i * 3] - origin[0], position[i * 3 + 1] - origin[1], position[i * 3 + 2] - origin[2]];
    const u = dot(d, ex) / m, v = dot(d, ey) / m, w = dot(d, ez) / m;
    const front = smoothstep(-3.2, -1.2, w);
    if (front <= 0 || v > 1.2 || v < -3.4) continue;
    const below = (1 - smoothstep(-1.4, 0.4, v)) * smoothstep(-3.4, -2.2, v);
    let du = -u * shape.jaw * below * front, dv = 0, dw = 0;
    // Stretch everything below the lips downwards, fading out into the neck so the throat does not move.
    if (v < 0) dv += v * (shape.lowerLength || 0) * front * smoothstep(-3.6, -2.4, v);
    const chin = Math.exp(-((u / 1.1) ** 2)) * (1 - smoothstep(-1.6, -0.6, v)) * smoothstep(-3.0, -2.0, v) * front;
    du += -u * shape.chinNarrow * chin; dv += -shape.chinDrop * chin;
    const mouth = Math.exp(-((v / 0.45) ** 2)) * (1 - smoothstep(0.6, 1.6, Math.abs(u))) * front;
    du += -u * shape.mouthNarrow * mouth;
    const lips = Math.exp(-((v / 0.28) ** 2)) * Math.exp(-((u / 0.95) ** 2)) * front;
    dv += v * shape.lipFull * lips; dw += shape.lipForward * lips;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = position[i * 3 + c] + (ex[c] * du + ey[c] * dv + ez[c] * dw) * m;
  }
  return out;
}

// Lower face in UV space (2048 atlas, rows from the top as glTF stores them). The photo fit left creases in
// the mesh between the mouth corners and the jaw; with a flat skin colour they still shaded like stubble.
export const LOWER_FACE_UV = Object.freeze({ cx: 1922, cy: 1060, rx: 140, ry: 320 });

/**
 * Smooth vertex normals over the lower face without moving any vertex: the silhouette and mouth shape stay,
 * crease shading softens. Vertices that share a position (UV seams) are kept in agreement. Pure on arrays;
 * returns the new normal array.
 * @param {ArrayLike<number>} index triangle indices
 * @param {ArrayLike<number>} position xyz per vertex
 * @param {ArrayLike<number>} normal xyz per vertex
 * @param {ArrayLike<number>} uv uv per vertex
 */
export function smoothLowerFaceNormals(index, position, normal, uv, { iterations = 14, area = LOWER_FACE_UV, size = 2048 } = {}) {
  const count = normal.length / 3, selected = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const d = ((uv[i * 2] * size - area.cx) / area.rx) ** 2 + ((uv[i * 2 + 1] * size - area.cy) / area.ry) ** 2;
    if (d < 1) selected[i] = Math.min(1, (1 - d) / 0.4);
  }
  const neighbours = new Map();
  const link = (a, b) => { if (!selected[a]) return; let s = neighbours.get(a); if (!s) neighbours.set(a, s = new Set()); s.add(b); };
  for (let t = 0; t + 2 < index.length; t += 3) { const a = index[t], b = index[t + 1], c = index[t + 2]; link(a, b); link(a, c); link(b, a); link(b, c); link(c, a); link(c, b); }
  const twins = new Map();
  for (const i of neighbours.keys()) { const key = `${position[i * 3].toFixed(5)},${position[i * 3 + 1].toFixed(5)},${position[i * 3 + 2].toFixed(5)}`; const list = twins.get(key); if (list) list.push(i); else twins.set(key, [i]); }
  let current = Float32Array.from(normal);
  for (let it = 0; it < iterations; it++) {
    const next = Float32Array.from(current);
    for (const [i, around] of neighbours) {
      let x = current[i * 3], y = current[i * 3 + 1], z = current[i * 3 + 2];
      for (const j of around) { x += current[j * 3]; y += current[j * 3 + 1]; z += current[j * 3 + 2]; }
      const l = Math.hypot(x, y, z) || 1, w = selected[i];
      next[i * 3] = current[i * 3] * (1 - w) + x / l * w; next[i * 3 + 1] = current[i * 3 + 1] * (1 - w) + y / l * w; next[i * 3 + 2] = current[i * 3 + 2] * (1 - w) + z / l * w;
    }
    for (const list of twins.values()) {
      if (list.length < 2) continue;
      let x = 0, y = 0, z = 0; for (const i of list) { x += next[i * 3]; y += next[i * 3 + 1]; z += next[i * 3 + 2]; }
      const l = Math.hypot(x, y, z) || 1; for (const i of list) { next[i * 3] = x / l; next[i * 3 + 1] = y / l; next[i * 3 + 2] = z / l; }
    }
    current = next;
  }
  return current;
}

/**
 * Skin micro-relief: a tileable height field of fine grain and small pores, used as a bump map so smoothed
 * areas keep the broken-up highlights of real skin instead of reading as painted plastic. Deterministic.
 * @returns {Uint8ClampedArray} RGBA bytes, height in all channels
 */
export function poreHeightField(size = 256, seed = 0x51c1) {
  let s = seed >>> 0; const random = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const h = new Float32Array(size * size);
  for (const [cells, amp] of [[16, 0.5], [32, 0.3], [64, 0.2]]) {
    const grid = Array.from({ length: cells * cells }, random), step = size / cells;
    const v = (a, b) => grid[((b + cells) % cells) * cells + ((a + cells) % cells)];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const gx = x / step, gy = y / step, x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      h[y * size + x] += amp * ((v(x0, y0) * (1 - sx) + v(x0 + 1, y0) * sx) * (1 - sy) + (v(x0, y0 + 1) * (1 - sx) + v(x0 + 1, y0 + 1) * sx) * sy);
    }
  }
  for (let p = 0; p < size * size / 90; p++) {
    const cx = random() * size, cy = random() * size, r = 0.8 + random() * 1.2, depth = 0.25 + random() * 0.35;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const d = Math.hypot(dx, dy) / r; if (d >= 1) continue;
      const x = (Math.round(cx) + dx + size) % size, y = (Math.round(cy) + dy + size) % size;
      h[y * size + x] -= depth * (1 - d * d);
    }
  }
  let min = Infinity, max = -Infinity; for (const v of h) { if (v < min) min = v; if (v > max) max = v; }
  const out = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < h.length; i++) { const v = (h[i] - min) / (max - min || 1) * 255; out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v; out[i * 4 + 3] = 255; }
  return out;
}
export const PORE_REPEAT = 46, PORE_BUMP = 0.8;

function poreTexture() {
  const size = 256, texture = new THREE.DataTexture(poreHeightField(size), size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.repeat.set(PORE_REPEAT, PORE_REPEAT);
  texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter; texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** Skin layer: pore relief plus a softened light falloff (the existing wrapped-diffuse patch, not true SSS). */
function wrapSkin(material) {
  const pores = poreTexture();
  if (!material.bumpMap) { material.bumpMap = pores; material.bumpScale = PORE_BUMP; }
  const chunk = patchSkinLighting(THREE.ShaderChunk.lights_physical_pars_fragment);
  let wrapped = false;
  if (chunk) {
    material.onBeforeCompile = shader => { const patched = shaderPatch(shader.fragmentShader, 'lights_physical_pars_fragment', chunk); if (patched) { shader.fragmentShader = patched; wrapped = true; } };
    material.customProgramCacheKey = () => 'aura-office-skin-wrap-v1';
  }
  material.needsUpdate = true;
  return { pores, wrapped: () => wrapped };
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
// Browser-compatible subset of the V43 Blender material study.
// Keep the original geometry, skinning, textures and morph targets intact.
// Only suppress the legacy groom when the photographic front layer is present.
export function applyPortraitRefinement(model) {
  const materials = object => [].concat(object.material ?? []).filter(Boolean);
  const photoName = 'V39.2 continuous front photographic hair';
  const legacy = new Set(['Human.ponytail01', 'Aura platinum hair cards']);
  const meshes = [];
  model.traverse(o => { if (o.isMesh) meshes.push(o); });
  const photoReady = meshes.some(o => o.visible !== false && materials(o).some(m => m.name === photoName && m.map?.image && m.alphaTest > 0));
  const values = {
    'Human.body': {ior:1.42, specularIntensity:0.72},
    'Human.high-poly': {roughness:0.19, ior:1.376, specularIntensity:0.88},
    'Human.teeth_base': {roughness:0.28, specularIntensity:0.72},
    'Human.tongue01': {roughness:0.52, specularIntensity:0.64},
    'Human.ponytail01': {roughness:0.57, specularIntensity:0.70},
    [photoName]: {roughness:0.74, specularIntensity:0.60}
  };
  const seen = new Set();
  let hidden = 0, refined = 0;
  for (const o of meshes) {
    const ms = materials(o);
    // glTF splits multi-material groom meshes; never hide a mixed or unknown mesh.
    if (photoReady && o.visible !== false && ms.length && ms.every(m => legacy.has(m.name))) { o.visible = false; hidden++; }
    for (const m of ms) {
      if (seen.has(m)) continue;
      seen.add(m);
      const settings = Object.hasOwn(values,m.name) ? values[m.name] : null;
      if (!settings) continue;
      let changed = false;
      for (const [k,v] of Object.entries(settings)) {
        if (typeof m[k] === 'number' && m[k] !== v) { m[k] = v; changed = true; }
      }
      if (changed) {m.needsUpdate = true; refined++;}
    }
  }
  return {photoReady,hidden,refined};
}

export function applyOfficeLook(scene, model, renderer) {
  const status = { environment: false, skinPixels: 0, hairMaterials: 0, deskBounce: false, faceNormals: false, skinLayer: false, faceShape: false };
  let environment = null, bounce = null, skin = null;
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
  // Face shape first, on every skinned part that shares the head (body, brows, lashes, teeth, hair), so they stay together.
  try {
    let body = null; model.traverse(o => { if (o.isSkinnedMesh && o.name === 'Human') body = o; });
    const g = body?.geometry;
    if (g?.attributes.position && g.attributes.uv) {
      const frame = faceFrame(g.attributes.position.array, g.attributes.uv.array);
      model.traverse(o => {
        if (!o.isSkinnedMesh || !o.geometry?.attributes.position) return;
        const p = o.geometry.attributes.position; p.array.set(warpFaceShape(p.array, frame)); p.needsUpdate = true; o.geometry.computeBoundingSphere();
      });
      status.faceShape = true;
    }
  } catch (error) { console.warn('Aura face shape skipped', error); }
  const seen = new Set();
  model.traverse(object => {
    if (!object.isSkinnedMesh) return;
    for (const material of [].concat(object.material)) {
      if (!material || seen.has(material)) continue; seen.add(material);
      if (material.name === 'Human.body') {
        try { status.skinPixels = correctSkinMap(material); } catch (error) { console.warn('Aura skin correction skipped', error); }
        try {
          const geometry = object.geometry, attrs = geometry.attributes;
          if (geometry.index && attrs.normal && attrs.uv && attrs.position) {
            attrs.normal.array.set(smoothLowerFaceNormals(geometry.index.array, attrs.position.array, attrs.normal.array, attrs.uv.array));
            attrs.normal.needsUpdate = true; status.faceNormals = true;
          }
        } catch (error) { console.warn('Aura face normal smoothing skipped', error); }
        try { skin = wrapSkin(material); status.skinLayer = true; } catch (error) { console.warn('Aura skin layer skipped', error); }
      }
      if (material.alphaTest > 0 && /hair|ponytail|groom/i.test(material.name)) { material.alphaToCoverage = true; material.needsUpdate = true; status.hairMaterials++; }
    }
  });
  status.portraitRefinement = applyPortraitRefinement(model);
  return { status, skinWrapped: () => Boolean(skin?.wrapped()), dispose() { if (scene.environment === environment) scene.environment = null; environment?.dispose(); if (bounce) scene.remove(bounce); skin?.pores.dispose(); } };
}
