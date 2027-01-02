import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { createHeartVoice } from '../../runtime/src/server/connected/heartVoice.mjs';

const packaged = fileURLToPath(new URL('../../runtime/voice-kit', import.meta.url));

test('missing package is reported explicitly without contacting a provider', async t => {
  const absent = await fs.mkdtemp(path.join(os.tmpdir(), 'jaco-heart-missing-'));
  t.after(() => fs.rm(absent, { recursive: true, force: true }));
  const voice = createHeartVoice(absent);
  assert.equal(voice.available(), false);
  await assert.rejects(voice.synthesize('Hello.'), /HEART_NOT_PACKAGED/);
  await assert.rejects(voice.synthesize('Hej.', 'sv-SE'), /HEART_ENGLISH_ONLY/);
  await assert.rejects(voice.synthesize('a'.repeat(421)), /HEART_TEXT_INVALID/);
});

test('Heart is a packaged default for English; explicit choices are not overwritten', async () => {
  const runtime = await fs.readFile(new URL('../../runtime/server.ts', import.meta.url), 'utf8');
  const stage = await fs.readFile(new URL('../../runtime/operator-stage/stage.js', import.meta.url), 'utf8');
  assert.match(runtime, /selected === 'heart' \|\| \(selected === undefined && lang\.startsWith\('en'\) && heartVoice\.available\(\)\)/);
  assert.match(runtime, /X-Jaco-Voice', 'kokoro-af_heart'/);
  assert.match(stage, /let engine='auto'/);
  assert.match(stage, /localStorage\.getItem\('jaco\.stage\.voiceEngine'\)/);
  assert.match(stage, /engine==='auto'\?\{\}:\{engine\}/);
});

test('real bundled model produces PCM audio without a remote model', {
  skip: !createHeartVoice(packaged).available() && process.env.JACO_REQUIRE_HEART_BUNDLE !== '1',
}, async t => {
  const voice = createHeartVoice(packaged);
  t.after(() => voice.stop());
  const wav = await voice.synthesize("Hi, I'm Aura. I've checked the result, and we're ready for the next step.");
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24_000);
  assert.ok(wav.length > 12_000);
});
