import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = path.dirname(fileURLToPath(import.meta.url));
const base = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/';
const files = [
  ['config.json','df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f'],
  ['tokenizer.json','77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34'],
  ['tokenizer_config.json','be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20'],
  ['onnx/model_quantized.onnx','fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478'],
];
const hash = async file => {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
};
for (const [file, digest] of files) {
  const destination = path.join(root, 'models', 'heart', file);
  if (await hash(destination).catch(() => null) === digest) continue;
  await mkdir(path.dirname(destination), { recursive: true });
  const temp = destination + '.' + process.pid + '.tmp';
  try {
    const response = await fetch(base + file, { signal: AbortSignal.timeout(150_000) });
    if (!response.ok || !response.body) throw new Error('HEART_DOWNLOAD_FAILED:' + file);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temp, { flags: 'wx' }));
    if (await hash(temp) !== digest) throw new Error('HEART_CHECKSUM_FAILED:' + file);
    await rename(temp, destination);
  } finally { await rm(temp, { force: true }); }
}
if (await hash(path.join(root, 'node_modules', 'kokoro-js', 'voices', 'af_heart.bin')) !== 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b') {
  throw new Error('HEART_VOICE_CHECKSUM_FAILED');
}
console.log('HEART_BUNDLE_VERIFIED: af_heart, q8, Apache-2.0');
