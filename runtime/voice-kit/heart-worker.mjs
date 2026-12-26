import { parentPort, workerData } from 'node:worker_threads';
import { env } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import path from 'node:path';

if (!parentPort || !workerData?.root) throw new Error('HEART_PRIVATE_WORKER_REQUIRED');
env.localModelPath = path.resolve(workerData.root, 'models') + path.sep;
env.allowLocalModels = true;
env.allowRemoteModels = false;
env.useFSCache = false;
const localFetch = globalThis.fetch;
globalThis.fetch = (input, ...options) => {
  if (/^https?:/i.test(String(input?.url ?? input))) throw new Error('HEART_NETWORK_FORBIDDEN');
  return localFetch(input, ...options);
};
const model = KokoroTTS.from_pretrained('heart', { device: 'cpu', dtype: 'q8' });
model.catch(() => {});
parentPort.on('message', async ({ id, text }) => {
  try {
    const tts = await model;
    const audio = (await tts.generate(text, { voice: 'af_heart', speed: 1.04 })).toWav();
    parentPort.postMessage({ id, audio }, [audio]);
  } catch {
    parentPort.postMessage({ id, error: 'HEART_SYNTHESIS_FAILED' });
  }
});
