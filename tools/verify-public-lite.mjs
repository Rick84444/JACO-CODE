import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const staticFiles = [
  'download/jaco-lite.zip.sha256', 'download/jaco-lite-windows.zip.sha256',
  'download/jaco-lite-android.zip.sha256', 'download/latest.json',
  'install.sh', 'install.ps1', 'index.html', 'style.css', 'brand/jaco-logo.png',
  'agents.html', 'agent-services.json', 'llms.txt', 'sitemap.xml',
];
const archiveNames = ['jaco-lite.zip', 'jaco-lite-windows.zip', 'jaco-lite-android.zip'];
const webMcpTag = '<script type="module" async fetchpriority="low" src="https://jacocode.com/.webmcp/bridge.js" data-packs="c2pa,mcp-server-client"></script>';
const waitSchedule = [0, 5_000, 10_000, 20_000, 35_000, 60_000, 80_000, 100_000];
const sha256 = data => createHash('sha256').update(data).digest('hex');

function edgeDetails(response) {
  // Avoid logging arbitrary header values or the GitHub asset URL, which can carry signed credentials.
  return ['cf-cache-status', 'age', 'cf-ray'].map(key => {
    const value = response.headers.get(key);
    return value && /^[A-Za-z0-9-]{1,40}$/.test(value) ? `${key}=${value}` : null;
  }).filter(Boolean).join(' ');
}

async function probe(url, asset, timeoutMs, diagnostic = false) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      ...(diagnostic ? { headers: { 'cache-control': 'no-cache', pragma: 'no-cache' } } : {}),
    });
    const details = edgeDetails(response);
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return { ok: false, note: `HTTP ${response.status} ${details}`.trim() };
    }
    let bytes = 0;
    const hash = createHash('sha256');
    const chunks = [];
    // Buffer the small site files for literal comparison. ZIPs are hashed
    // and counted in the stream, and an oversized response cannot pass.
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > asset.bytes + (asset.html ? 65_536 : 0)) {
        return { ok: false, note: `exceeds expected ${asset.bytes} bytes ${details}`.trim() };
      }
      if (asset.expected) chunks.push(chunk);
      else hash.update(chunk);
    }
    let identical = true;
    if (asset.expected) {
      let content = Buffer.concat(chunks);
      // Remove only the exact existing Cloudflare injection. All other bytes are still compared.
      if (asset.html) content = Buffer.from(content.toString('latin1').replaceAll(webMcpTag, ''), 'latin1');
      bytes = content.length;
      identical = content.equals(asset.expected);
      hash.update(content);
    }
    const digest = hash.digest('hex');
    return { ok: identical && bytes === asset.bytes && digest === asset.sha256, note: `bytes=${bytes} sha256=${digest} ${details}`.trim() };
  } catch (error) {
    // Network exceptions can embed signed redirect URLs; report the class, not its message.
    return { ok: false, note: error?.name === 'TimeoutError' ? 'request timed out' : 'request or stream failed' };
  }
}

async function waitForCanonical(asset, { origin, log, timeoutMs, waitMs, delays }, deadline) {
  const url = new URL(asset.path, origin);
  let result;
  let fresh;
  for (const [index, delay] of delays.entries()) {
    if (Date.now() + delay >= deadline) break;
    await sleep(delay);
    const remaining = () => Math.min(timeoutMs, deadline - Date.now());
    if (remaining() <= 0) break;
    result = await probe(url, asset, remaining());
    if (result.ok) {
      log(`PUBLIC_CANONICAL_VERIFIED ${asset.path} attempt=${index + 1} ${result.note}`);
      return;
    }
    log(`PUBLIC_CANONICAL_PENDING ${asset.path} attempt=${index + 1} expected=${asset.bytes}/${asset.sha256} actual=${result.note}`);
    if (fresh === undefined && remaining() > 0) {
      const cacheBust = new URL(url);
      cacheBust.searchParams.set('_jaco_verify', randomUUID());
      fresh = await probe(cacheBust, asset, remaining(), true);
      log(`PUBLIC_DIAGNOSTIC_ONLY ${asset.path} cache-busted=${fresh.ok ? 'match' : 'mismatch'} ${fresh.note}; canonical must still pass`);
    }
  }
  throw new Error(`PUBLIC_CANONICAL_MISMATCH ${asset.path} after at most ${waitMs}ms; ${result?.note ?? 'no eligible attempt'}; cache-busted=${fresh ? (fresh.ok ? 'match' : 'mismatch') : 'not checked'}`);
}

export async function verifyPublicLite(siteDir, {
  origin = 'https://jacocode.com',
  delays = waitSchedule,
  timeoutMs = 90_000,
  waitMs = 330_000,
  log = console.log,
} = {}) {
  const expectedFiles = await Promise.all(staticFiles.map(async file => {
    const expected = await readFile(join(siteDir, file));
    return { path: file === 'index.html' ? '/' : '/' + file, expected, bytes: expected.length, sha256: sha256(expected), html: file.endsWith('.html') };
  }));
  const manifest = JSON.parse(await readFile(join(siteDir, 'download/latest.json'), 'utf8'));
  const archives = archiveNames.map(name => {
    const matches = Object.values(manifest.files ?? {}).filter(entry => entry.file === name);
    if (matches.length !== 1 || !Number.isSafeInteger(matches[0].bytes) || matches[0].bytes < 1 || !/^[a-f0-9]{64}$/.test(matches[0].sha256)) {
      throw new Error(`EXPECTED_PUBLIC_ARCHIVE_INVALID ${name}`);
    }
    return { path: '/download/' + name, bytes: matches[0].bytes, sha256: matches[0].sha256 };
  });
  const options = { origin, delays, timeoutMs, waitMs, log };
  // Each phase has one common deadline, not a separate five-minute budget per asset.
  for (const assets of [expectedFiles, archives]) {
    const deadline = Date.now() + waitMs;
    const results = await Promise.allSettled(assets.map(asset => waitForCanonical(asset, options, deadline)));
    const failures = results.filter(result => result.status === 'rejected').map(result => result.reason.message);
    if (failures.length) throw new Error(failures.join('\n'));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  verifyPublicLite(process.argv[2] || 'site/jacocode.com/public').catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
