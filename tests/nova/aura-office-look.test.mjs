import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { warmCoolSkin, FACE_ATLAS_REGION, OFFICE_ENVIRONMENT_INTENSITY, OFFICE_DESK_BOUNCE } from '../../runtime/src/lib/auraOfficeLook.mjs';
import { createMicroSaccades, EYE_GAIN_X, EYE_LIMIT_X, EYE_LIMIT_Y, resolveEyeFixation } from '../../runtime/src/lib/auraHumanBehavior.mjs';

const pixels = (w, h, rgb) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < d.length; i += 4) { d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]; d[i + 3] = 255; } return d; };
const at = (d, w, x, y) => Array.from(d.slice((y * w + x) * 4, (y * w + x) * 4 + 3));
const all = [0, 0, 1, 1];

test('blue-grey skin is warmed and lifted towards the skin tone', () => {
  const d = pixels(4, 4, [150, 152, 160]);
  assert.equal(warmCoolSkin(d, 4, 4, all), 16);
  const [r, g, b] = at(d, 4, 1, 1);
  assert.ok(r - b > 20, `warm after correction, got r-b=${r - b}`);
  assert.ok((r + g + b) / 3 >= 150, 'not darkened');
});

test('already warm skin, lashes and highlights are left alone', () => {
  for (const rgb of [[212, 169, 150], [30, 28, 32], [250, 248, 250]]) {
    const d = pixels(2, 2, rgb), before = Array.from(d);
    assert.equal(warmCoolSkin(d, 2, 2, all), 0, String(rgb));
    assert.deepEqual(Array.from(d), before);
  }
});

test('pixels outside the face block are never touched', () => {
  const w = 20, h = 20, d = pixels(w, h, [150, 152, 160]);
  warmCoolSkin(d, w, h, FACE_ATLAS_REGION);
  assert.deepEqual(at(d, w, 0, 0), [150, 152, 160]);
  assert.notDeepEqual(at(d, w, 15, 10), [150, 152, 160]);
  assert.throws(() => warmCoolSkin(new Uint8ClampedArray(3), 2, 2), /AURA_SKIN_BUFFER/);
});

test('office lighting stays a soft fill, not a replacement for the authored lights', () => {
  assert.ok(OFFICE_ENVIRONMENT_INTENSITY > 0 && OFFICE_ENVIRONMENT_INTENSITY <= 0.3);
  assert.ok(OFFICE_DESK_BOUNCE > 0 && OFFICE_DESK_BOUNCE <= 0.5);
  const rig = fs.readFileSync(new URL('../../runtime/src/lib/auraRigLightform.mjs', import.meta.url), 'utf8');
  assert.match(rig, /const look=applyOfficeLook\(scene,model,renderer\);/);
  const assets = fs.readFileSync(new URL('../../runtime/operator-stage/assets.mjs', import.meta.url), 'utf8');
  assert.match(assets, /"vendor\/auraOfficeLook\.mjs": "src\/lib\/auraOfficeLook\.mjs"/);
});

test('eyes hold fixations between small jumps instead of drifting every frame', () => {
  const m = createMicroSaccades(7);
  let changes = 0, prev = null, maxJump = 0;
  for (let i = 0; i <= 600; i++) {
    const p = m.update(i / 60);
    if (prev && (p.x !== prev.x || p.y !== prev.y)) { changes++; maxJump = Math.max(maxJump, Math.abs(p.x - prev.x), Math.abs(p.y - prev.y)); }
    prev = { ...p };
  }
  assert.ok(changes >= 6 && changes <= 30, `about one jump per 0.35-1.4 s over 10 s, got ${changes}`);
  assert.ok(maxJump <= 0.07, 'jumps stay microsaccade-sized');
  assert.deepEqual(m.update(1, true), { x: 0, y: 0 });
});

test('an ordinary glance turns the eyes about halfway, never into the corners', () => {
  const glance = resolveEyeFixation(0.3, 0, 0, 0).x * EYE_GAIN_X;
  assert.ok(glance > 0.3 && glance <= EYE_LIMIT_X, `glance ${glance}`);
  assert.ok(EYE_LIMIT_X <= 0.6 && EYE_LIMIT_Y <= 0.45);
});

test('the chin seam is filled from the skin on both sides and lips are left alone', async () => {
  const { smoothChinShading, smoothUnderChin, CHIN_ATLAS } = await import('../../runtime/src/lib/auraOfficeLook.mjs');
  const w = 2048, h = 2048, d = pixels(w, h, [200, 160, 140]);
  const set = (x, y, rgb) => { const i = (y * w + x) * 4; d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]; };
  for (let y = 1000; y < 1100; y += 7) set(1960, y, [60, 40, 35]);       // dark stitch dots
  set(1880, 1060, [230, 120, 130]);                                         // a lip pixel at the edge
  assert.ok(smoothChinShading(d, w, h) > 0);
  const dot = at(d, w, 1960, 1000);
  assert.ok(dot[0] > 150, `seam dot filled, got ${dot}`);
  assert.deepEqual(at(d, w, 1880, 1060), [230, 120, 130]);
  assert.ok(CHIN_ATLAS.seamLeft < CHIN_ATLAS.seamRight);
  const n = pixels(w, h, [190, 150, 130]);
  for (let x = 700; x < 860; x++) for (let y = 94; y < 140; y++) { const i = (y * w + x) * 4; n[i] = 120; n[i + 1] = 110; n[i + 2] = 105; }
  smoothUnderChin(n, w, h);
  const under = at(n, w, 782, 118);
  assert.ok((under[0] + under[1] + under[2]) / 3 > 140, `under-chin lifted towards the neck, got ${under}`);
  assert.throws(() => smoothChinShading(new Uint8ClampedArray(4), 2, 2), /AURA_SKIN_BUFFER/);
});

test('lower-face normals are smoothed without touching the rest of the mesh', async () => {
  const { smoothLowerFaceNormals, LOWER_FACE_UV } = await import('../../runtime/src/lib/auraOfficeLook.mjs');
  // A strip of four vertices: two inside the lower face with a sharp crease, one outside.
  const u = x => x / 2048, inside = LOWER_FACE_UV.cx, outside = 200;
  const uv = [u(inside), u(LOWER_FACE_UV.cy), u(inside + 4), u(LOWER_FACE_UV.cy), u(inside + 8), u(LOWER_FACE_UV.cy + 4), u(outside), u(outside)];
  const position = [0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 5];
  const normal = [0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 1, 0];
  const out = smoothLowerFaceNormals([0, 1, 2, 2, 1, 3], position, normal, uv);
  assert.ok(out[3] < 0.95, 'creased normal pulled towards its neighbours');
  assert.deepEqual(Array.from(out.slice(9, 12)), [0, 1, 0], 'vertex outside the lower face untouched');
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(Math.hypot(out[i * 3], out[i * 3 + 1], out[i * 3 + 2]) - 1) < 1e-5);
});

test('the skin layer pore field is deterministic, tileable-sized and has real relief', async () => {
  const { poreHeightField, PORE_BUMP, PORE_REPEAT } = await import('../../runtime/src/lib/auraOfficeLook.mjs');
  const a = poreHeightField(64), b = poreHeightField(64);
  assert.deepEqual(a, b);
  let min = 255, max = 0; for (let i = 0; i < a.length; i += 4) { min = Math.min(min, a[i]); max = Math.max(max, a[i]); }
  assert.ok(max - min > 200, 'full height range used');
  assert.ok(PORE_BUMP > 0 && PORE_BUMP <= 1 && PORE_REPEAT >= 20);
});

test('the grey under-layer hair is tinted to the front hair colour', async () => {
  const { UNDER_HAIR, UNDER_HAIR_TINT } = await import('../../runtime/src/lib/auraOfficeLook.mjs');
  assert.equal(UNDER_HAIR, 'Aura V26 neutral platinum photo hair');
  assert.ok(UNDER_HAIR_TINT[0] > UNDER_HAIR_TINT[1] && UNDER_HAIR_TINT[1] > UNDER_HAIR_TINT[2], 'warmer: red kept most, blue reduced most');
  assert.ok(UNDER_HAIR_TINT.every(x => x > 0.7 && x < 1));
  const src = fs.readFileSync(new URL('../../runtime/src/lib/auraOfficeLook.mjs', import.meta.url), 'utf8');
  assert.match(src, /material\.color\.setRGB\(\.\.\.UNDER_HAIR_TINT, THREE\.SRGBColorSpace\)/);
});

test('the Blender scalp mask decodes, covers only the scalp and colours it with the hair-root tone', async () => {
  const { scalpMask, SCALP_MASK_SIZE } = await import('../../runtime/src/lib/auraScalpMask.mjs');
  const { tintScalp, SCALP_ROOT } = await import('../../runtime/src/lib/auraOfficeLook.mjs');
  const m = scalpMask(); assert.equal(m.data.length, SCALP_MASK_SIZE ** 2);
  const at = (X, Y) => m.data[Math.floor(Y / 2048 * SCALP_MASK_SIZE) * SCALP_MASK_SIZE + Math.floor(X / 2048 * SCALP_MASK_SIZE)];
  assert.ok(at(1400, 700) > 0.5, 'crown is covered');
  assert.equal(at(1700, 1050), 0, 'forehead between the temples is not');
  assert.equal(at(1880, 1050), 0, 'mouth and chin are not');
  assert.equal(at(400, 1000), 0, 'the body is not');
  const w = 512, d = new Uint8ClampedArray(w * w * 4).fill(200);
  const changed = tintScalp(d, w, w);
  assert.ok(changed > 0);
  const i = (Math.floor(700 / 4) * w + Math.floor(1400 / 4)) * 4;
  assert.ok(Math.abs(d[i] - SCALP_ROOT[0] * 1.0111) < 25 && d[i + 2] < 140, `crown pixel tinted, got ${d[i]},${d[i + 1]},${d[i + 2]}`);
  const f = (Math.floor(1050 / 4) * w + Math.floor(1880 / 4)) * 4;
  assert.deepEqual([d[f], d[f + 1], d[f + 2]], [200, 200, 200]);
});
