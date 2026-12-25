// JACO Witness — continuous, read-only perception with verified receipts.
//
// Naming: JACO Compute acts, JACO Witness proves. The user-facing name in Link and
// Desktop is AI Run Computer. Legacy Laser Vision schema strings and
// JACO_LASER_VISION_* environment variables are still read (never written), so
// receipts, published frames and operator configuration from before the rename
// keep working.
//
// One read-only capture loop over the existing Win32 screenshot bridge. It keeps a short
// in-memory ring of frames, detects which screen regions changed between frames, and lets the
// executor wait for the visual consequence of an input it just dispatched. It never dispatches
// input, never sends pixels to a model and never upgrades a dispatch into a verified effect:
// a visible change in the target window is evidence that *something* happened there, not that
// the intended outcome was reached.
import { createHash, randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { missionScreenshotPath } from './mission-screen-frame.mjs';

// Same state root as the mission screenshot, so the runtime view and the executor agree.
export function witnessStreamDir(env = process.env) {
  return join(dirname(missionScreenshotPath(env)), 'witness');
}

// Canonical JACO_WITNESS_* wins; legacy JACO_LASER_VISION_* is read as fallback.
export function witnessEnv(env, name) {
  return env?.[`JACO_WITNESS_${name}`] ?? env?.[`JACO_LASER_VISION_${name}`];
}

// Continuous perception runs whenever Aura has virtual input; JACO_WITNESS_CONTINUOUS=0 turns it off.
export function continuousPerceptionEnabled(grant, env = process.env) {
  return Boolean(grant?.allowed) && witnessEnv(env, 'CONTINUOUS') !== '0';
}

export const PERCEPTION_SCHEMA = 'jaco.witness-frame/v1';
export const CONSEQUENCE_SCHEMA = 'jaco.witness-consequence/v1';
// Read-only legacy aliases: frames published before the rename stay readable.
export const LEGACY_PERCEPTION_SCHEMA = 'jaco.laser-vision-frame/v1';
export const LEGACY_CONSEQUENCE_SCHEMA = 'jaco.laser-vision-consequence/v1';
const ACCEPTED_PERCEPTION_SCHEMAS = new Set([PERCEPTION_SCHEMA, LEGACY_PERCEPTION_SCHEMA]);
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_BYTES = 8_000_000;

// Minimal decoder for the PNGs System.Drawing writes: 8-bit, non-interlaced, RGB/RGBA/grey.
// Anything else is refused rather than guessed.
export function decodePng(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || bytes.length > MAX_PNG_BYTES || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('PNG_INVALID');
  }
  let offset = 8, width = 0, height = 0, colorType = -1, header = false;
  const idat = [];
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8, end = start + length;
    if (end + 4 > bytes.length) throw new Error('PNG_TRUNCATED');
    if (type === 'IHDR') {
      width = bytes.readUInt32BE(start); height = bytes.readUInt32BE(start + 4);
      const depth = bytes[start + 8]; colorType = bytes[start + 9];
      if (depth !== 8 || bytes[start + 12] !== 0 || ![0, 2, 4, 6].includes(colorType)) throw new Error('PNG_FORMAT_UNSUPPORTED');
      if (!width || !height || width * height > 40_000_000) throw new Error('PNG_DIMENSIONS_INVALID');
      header = true;
    } else if (type === 'IDAT') idat.push(bytes.subarray(start, end));
    else if (type === 'IEND') break;
    offset = end + 4;
  }
  if (!header || !idat.length) throw new Error('PNG_INCOMPLETE');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== (stride + 1) * height) throw new Error('PNG_DATA_LENGTH');
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride, prev = out - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[out + x - channels] : 0;
      const b = y > 0 ? data[prev + x] : 0;
      const c = y > 0 && x >= channels ? data[prev + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error('PNG_FILTER_INVALID');
      data[out + x] = v & 255;
    }
  }
  return { width, height, channels, data };
}

// Mean luminance per grid cell. Coarse on purpose: cursor blinks and anti-aliasing noise stay
// below the change threshold while a window, dialog or typed line does not.
export function frameSignature(image, { cols = 64, rows = 36 } = {}) {
  const { width, height, channels, data } = image;
  const c = Math.max(1, Math.min(cols, width)), r = Math.max(1, Math.min(rows, height));
  const sums = new Float64Array(c * r), counts = new Uint32Array(c * r);
  for (let y = 0; y < height; y++) {
    const row = Math.min(r - 1, Math.floor(y * r / height));
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels;
      const lum = channels >= 3 ? 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] : data[i];
      const cell = row * c + Math.min(c - 1, Math.floor(x * c / width));
      sums[cell] += lum; counts[cell]++;
    }
  }
  const cells = new Float32Array(c * r);
  for (let i = 0; i < cells.length; i++) cells[i] = counts[i] ? sums[i] / counts[i] : 0;
  return { cols: c, rows: r, width, height, cells };
}

// Changed cells between two signatures of the same geometry, grouped into bounding boxes
// (image pixel coordinates) by 8-connected flood fill.
export function diffSignatures(before, after, { threshold = 6, target = null } = {}) {
  if (!before || !after || before.cols !== after.cols || before.rows !== after.rows ||
      before.width !== after.width || before.height !== after.height) {
    return { comparable: false, changedFraction: 1, regions: [] };
  }
  const { cols, rows, width, height } = after;
  const changed = new Uint8Array(cols * rows);
  let count = 0;
  for (let i = 0; i < changed.length; i++) {
    // Restrict cells before clustering and truncation. An enclosing box of
    // unrelated changes must not count as a change inside a quiet window.
    if (target) {
      const x = i % cols, y = Math.floor(i / cols);
      if (!intersects({ x: x * width / cols, y: y * height / rows,
        width: width / cols, height: height / rows }, target)) continue;
    }
    if (Math.abs(after.cells[i] - before.cells[i]) >= threshold) { changed[i] = 1; count++; }
  }
  const regions = [], seen = new Uint8Array(changed.length);
  for (let i = 0; i < changed.length; i++) {
    if (!changed[i] || seen[i]) continue;
    let minX = cols, minY = rows, maxX = -1, maxY = -1, cells = 0;
    const stack = [i]; seen[i] = 1;
    while (stack.length) {
      const k = stack.pop(), cx = k % cols, cy = (k - cx) / cols;
      cells++; minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const n = ny * cols + nx;
        if (changed[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
      }
    }
    const x = Math.floor(minX * width / cols), y = Math.floor(minY * height / rows);
    regions.push({ x, y, width: Math.ceil((maxX + 1) * width / cols) - x, height: Math.ceil((maxY + 1) * height / rows) - y, cells });
  }
  regions.sort((a, b) => b.cells - a.cells);
  return { comparable: true, changedFraction: count / changed.length, regions: regions.slice(0, 16) };
}

// Map an image-space rectangle back to real (virtual desktop) screen coordinates and back.
export function imageToScreen(rect, frame) {
  const sx = frame.capture.width / frame.width, sy = frame.capture.height / frame.height;
  return { x: Math.round(frame.capture.x + rect.x * sx), y: Math.round(frame.capture.y + rect.y * sy), width: Math.round(rect.width * sx), height: Math.round(rect.height * sy) };
}
export function screenToImage(rect, frame) {
  const sx = frame.width / frame.capture.width, sy = frame.height / frame.capture.height;
  return { x: Math.floor((rect.x - frame.capture.x) * sx), y: Math.floor((rect.y - frame.capture.y) * sy), width: Math.ceil(rect.width * sx), height: Math.ceil(rect.height * sy) };
}
function sameCaptureGeometry(a, b) {
  return a.width === b.width && a.height === b.height &&
    ['x', 'y', 'width', 'height'].every(key => a.capture[key] === b.capture[key]);
}

function intersects(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

// The bridge result must describe a real interactive-session capture before it enters the ring.
function validCapture(result) {
  const c = result?.capture;
  return result?.ok === true && Number.isSafeInteger(result.sessionId) && result.sessionId > 0 &&
    Number.isSafeInteger(result.width) && result.width > 0 && Number.isSafeInteger(result.height) && result.height > 0 &&
    c && [c.x, c.y, c.width, c.height].every(Number.isSafeInteger) && c.width > 0 && c.height > 0;
}

/**
 * capture(): Promise<{ok, sessionId, width, height, capture, png: Buffer}> — a read-only screenshot.
 * publishDir: when set, the newest frame is published for the authenticated operator view;
 * nothing else is persisted. Publication is versioned: stream-<seq>.png is renamed into place
 * first, then stream.json is atomically renamed over the old metadata pointing at that file
 * with its sha256. A reader therefore always sees either the previous complete frame or the
 * new one, never new pixels under old metadata (the old stream.png-first order produced
 * hash-mismatch windows, and renaming over an open stream.png can fail on Windows).
 * Legacy metadata without a file field still reads stream.png.
 */
export function createWitnessPerception({
  capture, intervalMs = 400, ringSize = 8, threshold = 6, publishDir = null,
  now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {},
  renameImpl = renameSync, renameRetryMs = 15,
} = {}) {
  if (typeof capture !== 'function') throw new Error('WITNESS_CAPTURE_REQUIRED');
  const period = Math.max(150, Math.min(Number(intervalMs) || 400, 5000));
  const ring = [];
  const waiters = new Set();
  let running = false, timer = null, seq = 0, failures = 0, lastError = null, inFlight = null;
  // Generation invalidates in-flight ticks on stop/start: a capture that
  // resolves after stop must not publish, settle waiters or schedule a tick.
  let generation = 0, lastPublishedSeq = 0, publishChain = Promise.resolve();

  // Bounded retry for Windows rename-over-open-file failures. The delay uses
  // the real clock on purpose: an injected fake timer must not stall publish.
  async function renameWithRetry(from, to, gen) {
    for (let attempt = 0; ; attempt++) {
      try { renameImpl(from, to); return; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code) || attempt >= 6) throw error;
        await new Promise(r => setTimeout(r, renameRetryMs * (attempt + 1)));
        if (gen !== generation) throw Object.assign(new Error('WITNESS_PUBLISH_SUPERSEDED'), { code: 'WITNESS_PUBLISH_SUPERSEDED' });
      }
    }
  }

  async function doPublish(frame, gen) {
    // Serialized by publishChain; an older seq never overwrites a newer one,
    // and a stopped generation never publishes.
    if (gen !== generation || frame.seq <= lastPublishedSeq) return;
    const file = `stream-${frame.seq}.png`;
    const unique = `${process.pid}-${frame.seq}-${randomUUID()}`;
    const pngTmp = join(publishDir, `.stream-${unique}.png.tmp`);
    const metaTmp = join(publishDir, `.stream-${unique}.json.tmp`);
    try {
      mkdirSync(publishDir, { recursive: true });
      writeFileSync(pngTmp, frame.png);
      await renameWithRetry(pngTmp, join(publishDir, file), gen);
      if (gen !== generation) return; // stop() cleared the stream; orphan pruned later
      const { png: _bytes, signature: _sig, ...rest } = frame;
      writeFileSync(metaTmp, JSON.stringify({ ...rest, file }));
      await renameWithRetry(metaTmp, join(publishDir, 'stream.json'), gen);
      lastPublishedSeq = frame.seq;
      prunePublished(publishDir, frame.seq);
    } catch (error) {
      if (error?.code !== 'WITNESS_PUBLISH_SUPERSEDED') onError(error);
    } finally {
      for (const tmp of [pngTmp, metaTmp]) { try { unlinkSync(tmp); } catch {} }
    }
  }

  function publish(frame, gen) {
    if (!publishDir) return Promise.resolve();
    publishChain = publishChain.then(() => doPublish(frame, gen), () => doPublish(frame, gen));
    return publishChain;
  }

  function settleWaiters(frame) {
    for (const waiter of waiters) {
      const base = waiter.base;
      if (frame.seq <= waiter.sinceSeq) continue;
      if (frame.sessionId !== base.sessionId) { waiter.finish({ observed: false, reason: 'SCREEN_SESSION_CHANGED', frame }); continue; }
      if (!sameCaptureGeometry(base, frame)) { waiter.finish({ observed: false, reason: 'CAPTURE_GEOMETRY_CHANGED', frame }); continue; }
      const target = waiter.region ? screenToImage(waiter.region, frame) : null;
      const diff = diffSignatures(base.signature, frame.signature, { threshold, target });
      if (!diff.comparable) { waiter.finish({ observed: false, reason: 'CAPTURE_GEOMETRY_CHANGED', frame }); continue; }
      const hits = diff.regions;
      if (hits.length) waiter.finish({ observed: true, frame, diff, hits });
    }
  }

  function scheduleTick(gen, delay) {
    if (!running || gen !== generation) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => { timer = null; return tick(gen); }, delay);
  }

  async function tick(gen) {
    if (!running || gen !== generation) return;
    const flight = (async () => capture())();
    inFlight = flight;
    try {
      const result = await flight;
      // Stopped or restarted while capturing: discard, never publish/settle.
      if (!running || gen !== generation) return;
      if (!validCapture(result) || !Buffer.isBuffer(result.png)) throw new Error(result?.error || 'WITNESS_CAPTURE_INVALID');
      const image = decodePng(result.png);
      if (image.width !== result.width || image.height !== result.height) throw new Error('WITNESS_CAPTURE_DIMENSIONS_MISMATCH');
      const signature = frameSignature(image);
      const previous = ring.at(-1);
      const sameSession = previous && previous.sessionId === result.sessionId;
      const diff = sameSession && sameCaptureGeometry(previous, result) ? diffSignatures(previous.signature, signature, { threshold }) : { comparable: false, changedFraction: 1, regions: [] };
      const frame = {
        schema: PERCEPTION_SCHEMA, seq: ++seq, at: new Date(now()).toISOString(),
        sha256: createHash('sha256').update(result.png).digest('hex'),
        sessionId: result.sessionId, width: result.width, height: result.height, capture: { ...result.capture },
        changed: !previous || !sameSession || !diff.comparable || diff.regions.length > 0,
        sessionChanged: Boolean(previous && !sameSession),
        changedFraction: diff.changedFraction, regions: diff.regions.map(r => imageToScreen(r, { ...result, capture: result.capture })),
        png: result.png, signature,
      };
      ring.push(frame);
      if (ring.length > ringSize) ring.shift();
      failures = 0; lastError = null;
      await publish(frame, gen);
      if (!running || gen !== generation) return;
      settleWaiters(frame);
    } catch (error) {
      if (!running || gen !== generation) return;
      failures++; lastError = error instanceof Error ? error.message : String(error);
      // An interrupted capture makes what was seen before it stale: forget it, end
      // anyone waiting on it and withdraw the published frame.
      ring.length = 0;
      for (const waiter of [...waiters]) waiter.finish({ observed: false, reason: 'SCREEN_CAPTURE_INTERRUPTED' });
      if (publishDir) clearPublishedFrame(publishDir);
      onError(error);
    } finally { if (inFlight === flight) inFlight = null; }
    // Back off on repeated failures (locked screen, session switch) instead of spinning.
    scheduleTick(gen, failures ? Math.min(period * 2 ** Math.min(failures, 5), 10_000) : period);
  }

  return {
    start() {
      if (running) return;
      generation++;
      if (publishDir) clearPublishedFrame(publishDir);
      running = true;
      scheduleTick(generation, 0);
    },
    async stop() {
      // Invalidate the in-flight tick first, clear the published frame at
      // once so it cannot be served as live, then wait for the tick and any
      // serialized publish to settle and clear again.
      generation++;
      running = false;
      if (timer) clearTimer(timer);
      timer = null;
      for (const waiter of waiters) waiter.finish({ observed: false, reason: 'PERCEPTION_STOPPED' });
      if (publishDir) clearPublishedFrame(publishDir);
      await inFlight?.catch?.(() => {});
      await publishChain.catch(() => {});
      if (publishDir && !running) clearPublishedFrame(publishDir);
    },
    get running() { return running; },
    latest() { return ring.at(-1) || null; },
    status() {
      const last = ring.at(-1);
      return { schema: PERCEPTION_SCHEMA, running, frames: seq, intervalMs: period, failures, lastError,
        latest: last ? { seq: last.seq, at: last.at, sha256: last.sha256, sessionId: last.sessionId, changed: last.changed } : null };
    },
    // Resolve with the first frame after `sinceSeq` that differs from it inside `region`
    // (screen coordinates), or { observed:false } on timeout, session change or stop.
    waitForChange({ sinceSeq, region = null, timeoutMs = 2000 } = {}) {
      const base = ring.find(f => f.seq === sinceSeq);
      if (!base) return Promise.resolve({ observed: false, reason: 'BASELINE_FRAME_UNAVAILABLE' });
      return new Promise(resolve => {
        const waiter = {
          sinceSeq, base, region,
          finish(outcome) {
            if (!waiters.delete(waiter)) return;
            clearTimer(waiter.timer);
            resolve(outcome);
          },
        };
        waiter.timer = setTimer(() => waiter.finish({ observed: false, reason: 'NO_VISUAL_CHANGE_OBSERVED' }), Math.max(100, Math.min(timeoutMs, 15_000)));
        waiters.add(waiter);
        // A frame captured after the baseline may already show the change.
        for (const frame of [...ring]) if (frame.seq > sinceSeq && waiters.has(waiter)) settleWaiters(frame);
      });
    },
  };
}

// The receipt annotation for a dispatched raw input. Never claims the intended outcome.
export function visualConsequence(outcome, { baseSeq, startedAt, now = Date.now() } = {}) {
  const base = { schema: CONSEQUENCE_SCHEMA, baseFrameSeq: baseSeq ?? null, postconditionVerified: false };
  if (!outcome?.observed) return { ...base, observed: false, reason: outcome?.reason || 'NO_VISUAL_CHANGE_OBSERVED', frameSeq: outcome?.frame?.seq ?? null };
  const { frame, diff, hits } = outcome;
  return {
    ...base, observed: true, frameSeq: frame.seq, frameSha256: frame.sha256, observedAt: frame.at,
    latencyMs: Number.isFinite(startedAt) ? Math.max(0, now - startedAt) : null,
    changedFraction: Number(diff.changedFraction.toFixed(4)),
    regions: hits.slice(0, 8).map(r => imageToScreen(r, frame)),
  };
}

// Inspect the published frame and name exactly why it cannot be served as live.
// A dead stream must read STALE or CORRUPT with its cause, never as OK over old data.
export function inspectPublishedFrame(dir, { maxAgeMs = 3000, now = Date.now(), read = readFileSync } = {}) {
  let meta;
  try { meta = JSON.parse(read(join(dir, 'stream.json'), 'utf8')); }
  catch (error) {
    return error?.code === 'ENOENT'
      ? { state: 'MISSING', error: 'WITNESS_STREAM_MISSING' }
      : { state: 'CORRUPT', error: 'WITNESS_STREAM_META_CORRUPT' };
  }
  // Versioned metadata names its frame file; legacy metadata reads stream.png.
  // Anything else is refused, never resolved as a path.
  const file = meta?.file === undefined ? 'stream.png' : meta.file;
  if (file !== 'stream.png' && !/^stream-\d+\.png$/.test(file))
    return { state: 'CORRUPT', error: 'WITNESS_STREAM_META_INVALID', at: meta?.at ?? null };
  let png;
  try { png = read(join(dir, file)); }
  catch (error) {
    return error?.code === 'ENOENT'
      ? { state: 'MISSING', error: 'WITNESS_STREAM_MISSING', at: meta?.at ?? null }
      : { state: 'CORRUPT', error: 'WITNESS_STREAM_FRAME_CORRUPT', at: meta?.at ?? null };
  }
  const ageMs = now - Date.parse(meta?.at || '');
  if (!ACCEPTED_PERCEPTION_SCHEMAS.has(meta?.schema)) return { state: 'CORRUPT', error: 'WITNESS_STREAM_SCHEMA_INVALID', at: meta?.at ?? null };
  if (!Number.isFinite(ageMs) || ageMs < 0) return { state: 'CORRUPT', error: 'WITNESS_STREAM_TIME_INVALID', at: meta.at ?? null };
  if (!Number.isSafeInteger(meta.sessionId) || meta.sessionId <= 0 || !/^[a-f0-9]{64}$/.test(meta.sha256 || ''))
    return { state: 'CORRUPT', error: 'WITNESS_STREAM_META_INVALID', at: meta.at, ageMs };
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE) || createHash('sha256').update(png).digest('hex') !== meta.sha256)
    return { state: 'CORRUPT', error: 'WITNESS_STREAM_HASH_MISMATCH', at: meta.at, ageMs, seq: meta.seq ?? null };
  if (ageMs > maxAgeMs) return { state: 'STALE', error: 'WITNESS_STREAM_STALE', at: meta.at, ageMs, seq: meta.seq ?? null, sha256: meta.sha256 };
  return { state: 'OK', error: null, at: meta.at, ageMs, seq: meta.seq, sessionId: meta.sessionId,
    sha256: meta.sha256, changed: meta.changed === true, regions: meta.regions || [],
    // Where on the screen the pixels are; without it nobody can cut out one window.
    width: meta.width, height: meta.height, capture: meta.capture, file, png };
}

// Read the published frame for the operator view. Verified against its own metadata.
export function readPublishedFrame(dir, options = {}) {
  const frame = inspectPublishedFrame(dir, options);
  if (frame.state !== 'OK') return null;
  const { state, error, ageMs, ...rest } = frame;
  return rest;
}

const VERSIONED_FRAME = /^stream-(\d+)\.png$/;
const PUBLISH_TMP = /^\.stream-.*\.tmp$|^stream\.(?:png|json)\.tmp$/;

// Keep the current and previous versioned frames (a reader that just read the
// previous metadata must still find its file); drop older frames and tmp files.
function prunePublished(dir, currentSeq) {
  let names;
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    const versioned = VERSIONED_FRAME.exec(name);
    if ((versioned && Number(versioned[1]) < currentSeq - 1) || PUBLISH_TMP.test(name)) {
      try { unlinkSync(join(dir, name)); } catch {}
    }
  }
}

// Remove published frames when perception stops, so a stale view is never served as live.
export function clearPublishedFrame(dir) {
  for (const name of ['stream.json', 'stream.png']) { try { unlinkSync(join(dir, name)); } catch {} }
  let names;
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (VERSIONED_FRAME.test(name) || PUBLISH_TMP.test(name)) {
      try { unlinkSync(join(dir, name)); } catch {}
    }
  }
}
