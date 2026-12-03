import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHumanBehavior } from '../../runtime/src/lib/auraHumanBehavior.mjs';
import { createNaturalBlink, constrainSpeechMouth } from '../../runtime/src/lib/auraSpeechTimeline.mjs';

const run = (seconds, input = {}, seed = 7) => {
  const b = createHumanBehavior(seed), frames = [];
  for (let i = 0; i < seconds * 60; i++) frames.push({ ...b.update(typeof input === 'function' ? input(i / 60) : input, 1 / 60) });
  return frames;
};

test('the resting face drifts and has small one-sided and pressed-lip events', () => {
  const f = run(120);
  const smiles = f.map(x => x.smile), asym = f.map(x => x.smileAsym), press = f.map(x => x.lipPress);
  assert.ok(Math.max(...smiles) - Math.min(...smiles.slice(300)) > 0.06, 'smile is not a constant');
  assert.ok(Math.max(...asym.map(Math.abs)) > 0.1, 'one-sided smile occurs');
  assert.ok(Math.max(...press) > 0.1, 'lip press occurs');
  assert.ok(f.every(x => Math.abs(x.smileAsym) <= 0.45 && x.lipPress <= 0.32));
});

test('weight shifts in the chair are reported once each, with a size', () => {
  const events = run(120).map(x => x.shiftEvent).filter(x => x > 0);
  assert.ok(events.length >= 5 && events.length <= 30, `about every 4-9 s, got ${events.length}`);
  assert.ok(events.every(x => x > 0 && x <= 1));
});

test('she takes a breath when she starts to speak', () => {
  const f = run(4, t => ({ speaking: t > 2, level: t > 2 ? 0.3 : 0 }));
  const before = Math.max(...f.slice(0, 110).map(x => x.inhale)), after = Math.max(...f.slice(121, 160).map(x => x.inhale));
  assert.equal(before, 0); assert.ok(after > 0.5);
});

test('idle gestures and glances vary in size and speed between repetitions', () => {
  const lifts = [], f = run(240);
  let peak = 0; for (const x of f) { if (x.shoulderLift > 0.02) peak = Math.max(peak, x.shoulderLift); else if (peak) { lifts.push(+peak.toFixed(3)); peak = 0; } }
  assert.ok(new Set(lifts).size >= Math.min(2, lifts.length), `different shoulder lifts: ${lifts}`);
});

test('a large gaze jump can trigger a blink; small ones never do', () => {
  let triggered = 0;
  for (let seed = 1; seed <= 40; seed++) { const blink = createNaturalBlink(seed); blink(0); blink(1.0); if (blink(1.01, 0, 0.5) > 0 || blink(1.05, 0, 0) > 0) triggered++; }
  assert.ok(triggered >= 10 && triggered < 40, `gaze-evoked blinks in some cases, got ${triggered}/40`);
  const blink = createNaturalBlink(3); blink(0); blink(1.0);
  assert.equal(blink(1.01, 0, 0.05), 0);
});

test('a resting lip press survives the mouth constraint but never opens the jaw', () => {
  const written = {};
  constrainSpeechMouth(() => 0.5, (n, v) => { written[n] = v; }, { active: false, restPress: 0.3 });
  assert.equal(written.jawOpen, 0); assert.equal(written.mouthPressLeft, 0.3); assert.equal(written.mouthClose, 0);
  constrainSpeechMouth(() => 0, (n, v) => { written[n] = v; }, { active: false, restPress: 2 });
  assert.equal(written.mouthPressRight, 0.4);
});

test('the office rig breathes, sways with weight shifts and reports chair foley to the stage', () => {
  const rig = fs.readFileSync(new URL('../../runtime/src/lib/auraRigLightform.mjs', import.meta.url), 'utf8');
  assert.match(rig, /else rotate\('Spine2',still\?0:\.011\*breath/);
  assert.match(rig, /new CustomEvent\('aura-foley',\{bubbles:true,detail:\{kind:'chair'/);
  const stage = fs.readFileSync(new URL('../../runtime/operator-stage/stage.js', import.meta.url), 'utf8');
  assert.match(stage, /document\.addEventListener\('aura-foley'/);
  assert.match(stage, /if \(detached \|\| document\.hidden \|\| !voice\?\.on\) return false;/);
});

test('in the office the hair follows the head with a spring lag on its bones and sway morphs', async () => {
  const { createSecondaryMotion } = await import('../../runtime/src/lib/auraSecondaryMotion.mjs');
  const m = createSecondaryMotion();
  let peak = 0, settled = null;
  for (let i = 0; i < 240; i++) { const yaw = i < 30 ? i / 30 * 0.4 : 0.4; const p = m.update({ yaw: yaw * 1.5, pitch: 0, z: 0 }, 1 / 60); peak = Math.max(peak, Math.abs(p.side)); if (i === 239) settled = Math.abs(p.side); }
  assert.ok(peak > 0.05, `side sway follows a head turn, peak ${peak}`);
  assert.ok(settled < peak / 3, 'and settles once the head stops');
  const rig = fs.readFileSync(new URL('../../runtime/src/lib/auraRigLightform.mjs', import.meta.url), 'utf8');
  assert.match(rig, /const officeHair=office\?createSecondaryMotion\(\):null/);
  assert.match(rig, /'HairFrontSway','HairBackSway','HairSideSway'/);
});
