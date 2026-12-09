// 2026-11-25: Aura's speech through Gemini's speech model, budgeted; and no web addresses read aloud.
// 2026-12-05: the whole-file path is the 3.8 stream collected into WAV (the old 2.5 preview model timed out).
import test from 'node:test';
import assert from 'node:assert/strict';
import { geminiSpeak, geminiVoiceQuote, geminiStreamPrice, pcmToWav, GEMINI_TTS_STREAM_MODEL } from '../../runtime/src/server/connected/geminiVoice.mjs';
import { speechParts } from '../../runtime/src/lib/speechParts.mjs';

function governor(allowed = true) {
  const log = [];
  return { log, authorizeCloud: a => { log.push(['reserve', a]); return allowed ? { allowed: true, reservationId: 'r1' } : { allowed: false, reason: 'DAILY_BUDGET_LIMIT' }; },
    settleCloud: (id, usd) => log.push(['settle', id, usd]), releaseReservation: (id, why) => log.push(['release', id, why]),
    markCloudOutcomeUnknown: (id, why) => log.push(['unknown', id, why]) };
}
const events = list => new Response(list.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n');
const audio = bytes => ({ event_type: 'step.delta', delta: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24000, data: Buffer.from(bytes).toString('base64') } });
const completed = { event_type: 'interaction.completed', interaction: { usage: { total_input_tokens: 30, total_output_tokens: 250 } } };
const now = () => Date.parse('2026-12-05');

test('a whole file is the 3.8 stream collected into playable WAV, reserved first and settled from usage', async () => {
  const economic = governor(); let sent;
  const fetchImpl = async (url, init) => { sent = { url, init }; return events([audio(Buffer.alloc(2400, 1)), audio(Buffer.alloc(2400, 2)), completed]); };
  const wav = await geminiSpeak('Hej, jag heter Aura.', { apiKey: 'k', economic, fetchImpl, now });
  assert.equal(sent.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  const body = JSON.parse(sent.init.body);
  assert.equal(body.model, GEMINI_TTS_STREAM_MODEL);
  assert.equal(body.input[0].content[0].text, 'Hej, jag heter Aura.');
  assert.equal(sent.init.headers['x-goog-api-key'], 'k');
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF'); assert.equal(wav.subarray(8, 12).toString(), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24000); assert.equal(wav.length, 44 + 4800);
  assert.equal(wav[44], 1); assert.equal(wav[44 + 2400], 2, 'pieces keep their order');
  assert.equal(economic.log[0][0], 'reserve'); assert.equal(economic.log[0][1].metadata.model, GEMINI_TTS_STREAM_MODEL);
  assert.deepEqual(economic.log[1], ['settle', 'r1', (30 * 0.5 + 250 * 9) / 1e6]);
});

test('no call when the budget says no, and no billing claim on a refused request', async () => {
  let called = false;
  await assert.rejects(geminiSpeak('x', { apiKey: 'k', economic: governor(false), now, fetchImpl: async () => { called = true; } }), /GEMINI_VOICE_DENIED:DAILY_BUDGET_LIMIT/);
  assert.equal(called, false);
  const economic = governor();
  await assert.rejects(geminiSpeak('x', { apiKey: 'k', economic, now, fetchImpl: async () => new Response('no', { status: 429 }) }), /GEMINI_VOICE_HTTP_429/);
  assert.equal(economic.log[1][0], 'release');
  const lost = governor();
  await assert.rejects(geminiSpeak('x', { apiKey: 'k', economic: lost, now, fetchImpl: async () => { throw new TypeError('fetch failed'); } }), /UNREACHABLE/);
  assert.equal(lost.log[1][0], 'unknown', 'a dispatched call without an answer may have been billed');
  await assert.rejects(geminiSpeak('x', { apiKey: 'k', economic: governor(), now, fetchImpl: async () => events([audio([1, 0])]) }), /GEMINI_VOICE_INCOMPLETE/);
  await assert.rejects(geminiSpeak('x', { apiKey: '', economic: governor() }), /GEMINI_KEY_MISSING/);
});

test('the quote is an upper bound for a typical sentence', () => {
  const q = geminiVoiceQuote('Jag har sökt på Kiruna åt dig och första träffen var kommunens webbplats.', geminiStreamPrice(now()));
  assert.ok(q.estimatedUsd > 0 && q.estimatedUsd < 0.01);
  assert.equal(pcmToWav(Buffer.alloc(2)).length, 46);
});

test('web addresses, link targets and source notes are not read aloud', () => {
  const parts = speechParts('Trend ett är agenter **i företag** (Källa: https://cloud.google.com/x). Läs [rapporten](https://example.com/r) eller www.salesforce.com/blog idag.');
  const spoken = parts.join(' ');
  assert.doesNotMatch(spoken, /https?:|www\.|\*\*/);
  assert.match(spoken, /Trend ett är agenter i företag\./);
  assert.match(spoken, /Läs rapporten eller idag\./);
});
