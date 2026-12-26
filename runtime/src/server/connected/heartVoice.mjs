import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const required = [
  'heart-worker.mjs', 'node_modules/kokoro-js/package.json',
  'models/heart/config.json', 'models/heart/tokenizer.json',
  'models/heart/tokenizer_config.json', 'models/heart/onnx/model_quantized.onnx',
];
export function createHeartVoice(root, { timeoutMs = 30_000, maxPending = 4 } = {}) {
  const available = () => required.every(file => fs.existsSync(path.join(root, file)));
  let worker = null, nextId = 0;
  let queue = Promise.resolve();
  let active = null, queued = 0;
  function stop(reason = 'HEART_STOPPED') {
    const old = worker;
    worker = null;
    if (active) { clearTimeout(active.timer); active.reject(new Error(reason)); active = null; }
    void old?.terminate();
  }
  function ensureWorker() {
    if (worker) return worker;
    const w = new Worker(path.join(root, 'heart-worker.mjs'), { workerData: { root }, execArgv: [] });
    worker = w;
    w.unref();
    w.on('error', () => { if (worker === w) stop('HEART_WORKER_FAILED'); });
    w.on('exit', () => { if (worker === w) stop('HEART_WORKER_EXITED'); });
    w.on('message', reply => {
      if (worker !== w || !active || reply.id !== active.id) return;
      const job = active;
      active = null;
      clearTimeout(job.timer);
      if (reply.error || !(reply.audio instanceof ArrayBuffer)) return job.reject(new Error('HEART_SYNTHESIS_FAILED'));
      const wav = Buffer.from(reply.audio);
      if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
        return job.reject(new Error('HEART_WAV_INVALID'));
      }
      job.resolve(wav);
    });
    return w;
  }
  function synthesize(text, lang = 'en-US') {
    if (!/^en(?:-|$)/i.test(lang)) return Promise.reject(new Error('HEART_ENGLISH_ONLY'));
    if (typeof text !== 'string' || !text.trim() || text.length > 420) return Promise.reject(new Error('HEART_TEXT_INVALID'));
    if (!available()) return Promise.reject(new Error('HEART_NOT_PACKAGED'));
    if (queued >= maxPending) return Promise.reject(new Error('HEART_BUSY'));
    queued++;
    const run = queue.then(() => new Promise((resolve, reject) => {
      const w = ensureWorker();
      const id = ++nextId;
      const timer = setTimeout(() => stop('HEART_TIMEOUT'), timeoutMs);
      active = { id, timer, resolve, reject };
      try { w.postMessage({ id, text }); } catch { stop('HEART_WORKER_FAILED'); }
    })).finally(() => { queued--; });
    queue = run.catch(() => {});
    return run;
  }
  return { available, synthesize, stop };
}
