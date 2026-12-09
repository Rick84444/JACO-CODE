// Aura's voice through Gemini's speech model (operator 2026-11-25: "fix her speech, try Gemini's speech engine").
// Text in, 24 kHz mono speech out, wrapped as WAV. Every call is reserved and settled through the existing
// economic governor, so it counts against the operator's cloud budget like any other model call.

// Whole files and streamed speech both use the 3.8 Flash speech model. The earlier whole-file model
// (gemini-2.5-flash-preview-tts) stopped answering: on 2026-12-05 even "Hej." timed out after 30 s on the operator's
// laptop while the 3.8 stream gave first sound in 2.3 s, so Aura's mouth never moved on the V40 stage.
const SAMPLE_RATE = 24000;

/** Token counts as an upper bound before the call: about 25 audio tokens per second, Swedish speech about 12 characters a second. */
export function geminiVoiceQuote(text, price = geminiStreamPrice()) {
  const chars = String(text || '').length;
  const inputTokens = Math.ceil(chars / 3) + 40, outputTokens = Math.ceil(chars * 2.6) + 100;
  return { inputTokens, outputTokens, estimatedUsd: (inputTokens * price.input + outputTokens * price.output) / 1e6 };
}

/** 16-bit little-endian mono PCM to a WAV file the browser plays directly. */
export function pcmToWav(pcm, sampleRate = SAMPLE_RATE) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * The whole utterance as one WAV file. The V40 stage needs complete PCM before playback to build its mouth timeline,
 * so it asks for a file; the file is the same stream, collected. Budget, settlement and failures are the stream's.
 * @param {string} text @param {{ apiKey: string, economic: any, voice?: string, lang?: string, fetchImpl?: typeof fetch, now?: () => number }} options
 * @returns {Promise<Buffer>} WAV bytes
 */
export async function geminiSpeak(text, options) {
  const chunks = [];
  await geminiSpeakStream(text, { ...options, onChunk: pcm => chunks.push(pcm) });
  return pcmToWav(Buffer.concat(chunks), SAMPLE_RATE);
}

// Streamed speech: the first sound arrives while the rest is generated (measured 2026-11-27: 1.7-2.1 s to first
// sound against 2.9-5.4 s for a whole file). Only the 3.8 Flash speech model streams and supports Swedish.
export const GEMINI_TTS_STREAM_MODEL = 'gemini-3.8-flash-tts';
/** USD per million tokens, Google's published rates: the introductory price ends 2026-12-31. */
export const geminiStreamPrice = (at = Date.now()) => (at < Date.parse('2027-01-01T00:00:00Z') ? { input: 0.5, output: 9 } : { input: 1, output: 18 });

/**
 * @param {string} text
 * @param {{ apiKey: string, economic: any, onChunk: (pcm: Buffer) => void, voice?: string, lang?: string, fetchImpl?: typeof fetch, now?: () => number }} options
 * Raw 24 kHz mono 16-bit little-endian sound goes to onChunk as it arrives. Resolves when the whole text is spoken.
 */
export async function geminiSpeakStream(text, { apiKey, economic, onChunk, voice = 'Kore', lang = 'sv-SE', fetchImpl = fetch, now = Date.now }) {
  if (!apiKey) throw Error('GEMINI_KEY_MISSING');
  const price = geminiStreamPrice(now()), quote = geminiVoiceQuote(text, price);
  const auth = economic.authorizeCloud({ estimatedUsd: quote.estimatedUsd, purpose: 'manual-aura-chat',
    metadata: { providerId: 'gemini', model: GEMINI_TTS_STREAM_MODEL, purposeDetail: 'aura-voice', promptBytes: Buffer.byteLength(text), providerInvoiceVerified: false } });
  if (!auth.allowed) throw Error('GEMINI_VOICE_DENIED:' + auth.reason);
  const style = lang.startsWith('sv') ? 'Natural Swedish, calm, warm and clear' : 'Natural, calm, warm and clear';
  let response;
  try {
    response = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ model: GEMINI_TTS_STREAM_MODEL, stream: true, response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice }] },
        input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style }] }] }] }),
    });
  } catch (error) {
    economic.markCloudOutcomeUnknown(auth.reservationId, 'gemini voice request failed after dispatch');
    throw Error('GEMINI_VOICE_UNREACHABLE:' + (error?.name || 'Error'));
  }
  if (!response.ok) {
    economic.releaseReservation(auth.reservationId, `gemini voice HTTP ${response.status} without generation`);
    throw Error('GEMINI_VOICE_HTTP_' + response.status);
  }
  let buffer = '', spoken = 0, usage = null, completed = false;
  const decoder = new TextDecoder();
  const read = block => {
    const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
    if (!data || data === '[DONE]') return;
    const event = JSON.parse(data);
    if (event.delta?.type === 'audio' && event.delta.data) { const pcm = Buffer.from(event.delta.data, 'base64'); spoken += pcm.length; onChunk(pcm); }
    if (event.event_type === 'interaction.completed') completed = true;
    usage = event.interaction?.usage || event.usage || usage;
  };
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = /\r?\n\r?\n/.exec(buffer))) { read(buffer.slice(0, end.index)); buffer = buffer.slice(end.index + end[0].length); }
    }
  } catch {
    economic.markCloudOutcomeUnknown(auth.reservationId, 'gemini voice stream broke off');
    throw Error('GEMINI_VOICE_INCOMPLETE');
  }
  const input = Number(usage?.total_input_tokens), output = Number(usage?.total_output_tokens);
  if (Number.isFinite(input) && Number.isFinite(output)) economic.settleCloud(auth.reservationId, (input * price.input + output * price.output) / 1e6, usage);
  else economic.markCloudOutcomeUnknown(auth.reservationId, 'gemini voice usage missing');
  if (!completed) throw Error('GEMINI_VOICE_INCOMPLETE');
  if (!spoken) throw Error('GEMINI_VOICE_EMPTY');
}
