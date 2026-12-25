import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { mkdtempSync, existsSync, writeFileSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  decodePng, frameSignature, diffSignatures, createWitnessPerception, visualConsequence,
  readPublishedFrame, inspectPublishedFrame, clearPublishedFrame, continuousPerceptionEnabled, screenToImage, imageToScreen,
  witnessEnv, PERCEPTION_SCHEMA, LEGACY_PERCEPTION_SCHEMA,
} from '../../agents/lib/witness-perception.mjs';
import { verifiedSandboxGuest, virtualInputGrant } from '../../agents/lib/aura-desktop-virtual-input.mjs';

// Independent oracle: a straightforward PNG encoder (RGB, filter 0) built from the spec.
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, pixel) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b] = pixel(x, y); const i = y * (width * 3 + 1) + 1 + x * 3; raw[i] = r; raw[i + 1] = g; raw[i + 2] = b;
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const W = 160, H = 90;
const blank = encodePng(W, H, () => [20, 20, 20]);
// A "dialog" appears in the lower-right quadrant.
const dialog = encodePng(W, H, (x, y) => (x >= 100 && y >= 50 ? [230, 230, 230] : [20, 20, 20]));

test('decodes real PNG bytes and refuses non-PNG input', () => {
  const img = decodePng(dialog);
  assert.equal(img.width, W); assert.equal(img.height, H); assert.equal(img.channels, 3);
  assert.equal(img.data[(60 * W + 120) * 3], 230);
  assert.equal(img.data[(10 * W + 10) * 3], 20);
  assert.throws(() => decodePng(Buffer.from('not a png at all, definitely not')), /PNG_INVALID/);
});

test('change detection locates the changed region and ignores identical frames', () => {
  const a = frameSignature(decodePng(blank)), b = frameSignature(decodePng(dialog));
  assert.equal(diffSignatures(a, a).regions.length, 0);
  const diff = diffSignatures(a, b);
  assert.equal(diff.regions.length, 1);
  const r = diff.regions[0];
  assert.ok(r.x >= 95 && r.x <= 100 && r.y >= 45 && r.y <= 50, JSON.stringify(r));
  assert.ok(r.x + r.width >= W - 1 && r.y + r.height >= H - 1);
  assert.ok(diff.changedFraction > 0.1 && diff.changedFraction < 0.4);
});

test('screen and image coordinates round-trip through capture geometry', () => {
  const frame = { width: 960, height: 540, capture: { x: -1920, y: 0, width: 1920, height: 1080 } };
  const screen = { x: -1000, y: 200, width: 400, height: 300 };
  const back = imageToScreen(screenToImage(screen, frame), frame);
  assert.deepEqual(back, screen);
});

function fakeClock() {
  let t = 0; const timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer: h => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((x, y) => x.at - y.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift(); t = next.at; await next.fn();
        await new Promise(r => setImmediate(r));
      }
      t = end;
    },
  };
}
const shot = (png, sessionId = 1) => async () => ({ ok: true, sessionId, width: W, height: H, capture: { x: 0, y: 0, width: 1600, height: 900 }, png });

test('continuous loop publishes frames, and waitForChange reports the consequence inside the target window', async () => {
  const clock = fakeClock(); const dir = mkdtempSync(path.join(tmpdir(), 'lvp-'));
  let current = blank;
  const p = createWitnessPerception({ capture: () => shot(current)(), intervalMs: 400, publishDir: dir, ...clock });
  p.start(); await clock.advance(1);
  const base = p.latest(); assert.equal(base.seq, 1);
  assert.equal(readPublishedFrame(dir, { now: clock.now() })?.seq, 1);
  const meta = JSON.parse(readFileSync(path.join(dir, 'stream.json'), 'utf8'));
  assert.equal(meta.file, 'stream-1.png', 'metadata points at the versioned frame file');
  assert.equal(meta.sha256, createHash('sha256').update(readFileSync(path.join(dir, meta.file))).digest('hex'));
  // Target window in screen space covering the lower-right; change appears there.
  const wait = p.waitForChange({ sinceSeq: base.seq, region: { x: 1000, y: 500, width: 600, height: 400 }, timeoutMs: 2000 });
  current = dialog; await clock.advance(400);
  const outcome = await wait;
  assert.equal(outcome.observed, true);
  const receipt = visualConsequence(outcome, { baseSeq: base.seq, startedAt: 0, now: 400 });
  assert.equal(receipt.observed, true); assert.equal(receipt.postconditionVerified, false);
  assert.ok(receipt.regions[0].x >= 950 && receipt.regions[0].y >= 450, JSON.stringify(receipt.regions));
  await p.stop(); clearPublishedFrame(dir);
  assert.equal(existsSync(path.join(dir, 'stream.json')), false);
});

test('a change outside the target window is not reported as the action consequence', async () => {
  const clock = fakeClock(); let current = blank;
  const p = createWitnessPerception({ capture: () => shot(current)(), intervalMs: 400, ...clock });
  p.start(); await clock.advance(1);
  const wait = p.waitForChange({ sinceSeq: 1, region: { x: 0, y: 0, width: 400, height: 300 }, timeoutMs: 1000 });
  current = dialog; await clock.advance(1200);
  const outcome = await wait;
  assert.equal(outcome.observed, false); assert.equal(outcome.reason, 'NO_VISUAL_CHANGE_OBSERVED');
  await p.stop();
});

test('a session switch ends the wait instead of comparing different desktops', async () => {
  const clock = fakeClock(); let session = 1;
  const p = createWitnessPerception({ capture: () => shot(blank, session)(), intervalMs: 400, ...clock });
  p.start(); await clock.advance(1);
  const wait = p.waitForChange({ sinceSeq: 1, timeoutMs: 2000 });
  session = 2; await clock.advance(400);
  assert.equal((await wait).reason, 'SCREEN_SESSION_CHANGED');
  assert.equal(p.latest().sessionChanged, true);
  await p.stop();
});

test('capture failures back off and are reported in status', async () => {
  const clock = fakeClock(); let calls = 0;
  const p = createWitnessPerception({ capture: async () => { calls++; return { ok: false, error: 'SCREEN_LOCKED' }; }, intervalMs: 400, ...clock });
  p.start(); await clock.advance(3000);
  assert.ok(calls < 7, `backoff expected, got ${calls} captures`);
  assert.equal(p.status().lastError, 'SCREEN_LOCKED');
  await p.stop();
});

test('continuous perception runs whenever virtual input is allowed and can be switched off', () => {
  assert.equal(continuousPerceptionEnabled({ allowed: true, mode: 'virtualbox-guest' }, {}), true);
  assert.equal(continuousPerceptionEnabled({ allowed: true, mode: 'host-operator' }, {}), true);
  assert.equal(continuousPerceptionEnabled({ allowed: true, mode: 'virtualbox-guest' }, { JACO_WITNESS_CONTINUOUS: '0' }), false);
  assert.equal(continuousPerceptionEnabled({ allowed: false }, {}), false);
  // Rename compat: legacy env still read, canonical JACO_WITNESS_* wins.
  assert.equal(continuousPerceptionEnabled({ allowed: true }, { JACO_LASER_VISION_CONTINUOUS: '0' }), false);
  assert.equal(witnessEnv({ JACO_LASER_VISION_INTERVAL_MS: '900' }, 'INTERVAL_MS'), '900');
  assert.equal(witnessEnv({ JACO_WITNESS_INTERVAL_MS: '400', JACO_LASER_VISION_INTERVAL_MS: '900' }, 'INTERVAL_MS'), '400');
  assert.equal(PERCEPTION_SCHEMA, 'jaco.witness-frame/v1');
});

test('VirtualBox guest is accepted as Aura sandbox; mode must match the hypervisor', () => {
  const wmi = (Manufacturer, Model) => ({ ok: true, verified: true, schema: 'jaco.windows-wmi-read/v1', query: 'computer', source: 'windows-cim', data: [{ Manufacturer, Model }] });
  const vbox = wmi('innotek GmbH', 'VirtualBox'), hyperv = wmi('Microsoft Corporation', 'Virtual Machine');
  assert.equal(verifiedSandboxGuest(vbox, 'virtualbox-guest'), true);
  assert.equal(verifiedSandboxGuest(vbox, 'hyperv-guest'), false);
  assert.equal(verifiedSandboxGuest(hyperv, 'virtualbox-guest'), false);
  const session = { schema: 'jaco.desktop-session/v1', ok: true, verified: true, interactive: true, inputDesktop: 'Default', sessionId: 1, foregroundHwnd: 42 };
  const env = { JACO_ALLOW_COORDINATE_FALLBACK: '1', JACO_AURA_DESKTOP_SANDBOX: 'virtualbox-guest' };
  const grant = virtualInputGrant({ env, platform: 'win32', wmi: vbox, session });
  assert.equal(grant.allowed, true); assert.equal(grant.reason, 'VERIFIED_VIRTUALBOX_GUEST_OPERATOR_OPT_IN');
  assert.equal(virtualInputGrant({ env, platform: 'win32', wmi: wmi('Komplett', 'Gaming PC'), session }).reason, 'VIRTUAL_INPUT_VIRTUALBOX_GUEST_UNVERIFIED');
});

test('a timed-out capture worker is replaced instead of leaving perception blind', async () => {
  const { witnessCapture } = await import('../../agents/desktop-agentos.mjs');
  const created = [], timeouts = [];
  const createBridge = () => {
    const n = created.length;
    const bridge = { closed: false, close() { this.closed = true; },
      async send(_payload, timeout) { timeouts.push(timeout); return n === 0 ? { ok: false, error: 'BRIDGE_TIMEOUT' } : { ok: true, sessionId: 1 }; } };
    created.push(bridge); return bridge;
  };
  const capture = witnessCapture({ script: 'x', scratch: 'y', maxWidth: 1280, createBridge, read: () => Buffer.from('png'), unlink: () => {} });
  assert.equal((await capture()).error, 'BRIDGE_TIMEOUT');
  assert.equal(created.length, 2); assert.equal(created[0].closed, true);
  assert.equal((await capture()).ok, true);
  assert.equal((await capture()).ok, true);
  assert.deepEqual(timeouts, [30000, 30000, 8000]);
});

test('raw input receipt carries the visual consequence; failed or unknown dispatch is not watched', async () => {
  const { withVisualConsequence } = await import('../../agents/desktop-agentos.mjs');
  const waits = [];
  const watcher = { running: true, latest: () => ({ seq: 4, at: 't' }),
    waitForChange: async opts => { waits.push(opts); return { observed: false, reason: 'NO_VISUAL_CHANGE_OBSERVED' }; } };
  const task = { type: 'key-press', data: {} };
  const ok = await withVisualConsequence(task, {}, async () => ({ ok: true, verified: true }), watcher);
  assert.equal(ok.visualConsequence.observed, false);
  assert.equal(ok.visualConsequence.postconditionVerified, false);
  assert.equal(waits[0].sinceSeq, 4);
  const unknown = await withVisualConsequence(task, {}, async () => ({ ok: false, outcomeUnknown: true }), watcher);
  assert.equal(unknown.visualConsequence, undefined);
  assert.equal(waits.length, 1);
  const blind = await withVisualConsequence(task, {}, async () => ({ ok: true }), null);
  assert.equal(blind.visualConsequence, undefined);
});

test('target changes survive the region cap and a quiet center stays quiet', () => {
  const grid = () => ({ cols: 40, rows: 10, width: 40, height: 10, cells: new Uint8Array(400) });
  const a = grid(), b = grid();
  for (let x = 0; x < 40; x += 2) b.cells[x] = 100;
  b.cells[399] = 100;
  assert.equal(diffSignatures(a, b, { target: { x: 39, y: 9, width: 1, height: 1 } }).regions.length, 1);
  for (let i = 0; i < 10; i++) b.cells[40*i+i] = 100;
  assert.equal(diffSignatures(a, b, { target: { x: 2, y: 7, width: 1, height: 1 } }).regions.length, 0);
});

test('moving a same-size capture invalidates action evidence', async () => {
  const clock = fakeClock();
  let x = 0;
  const p = createWitnessPerception({ capture: async () => {
    const frame = await shot(x ? dialog : blank)();
    frame.capture.x = x;
    return frame;
  }, intervalMs: 400, ...clock });
  p.start(); await clock.advance(1);
  const wait = p.waitForChange({ sinceSeq: p.latest().seq, timeoutMs: 2000 });
  x = 100; await clock.advance(400);
  assert.equal((await wait).reason, 'CAPTURE_GEOMETRY_CHANGED');
  p.stop();
});

test('a dead stream names itself STALE, CORRUPT or MISSING instead of reading as live', async () => {
  const clock = fakeClock(); const dir = mkdtempSync(path.join(tmpdir(), 'lvp-dead-'));
  assert.deepEqual(inspectPublishedFrame(dir, { now: clock.now() }),
    { state: 'MISSING', error: 'WITNESS_STREAM_MISSING' });
  const p = createWitnessPerception({ capture: shot(blank), intervalMs: 400, publishDir: dir, ...clock });
  p.start(); await clock.advance(1);
  assert.equal(inspectPublishedFrame(dir, { now: clock.now() }).state, 'OK');
  const stale = inspectPublishedFrame(dir, { now: clock.now() + 60_000 });
  assert.equal(stale.state, 'STALE'); assert.equal(stale.error, 'WITNESS_STREAM_STALE');
  assert.equal(stale.ageMs, 60_001); assert.equal(readPublishedFrame(dir, { now: clock.now() + 60_000 }), null);
  // Corrupt the versioned frame bytes: hash no longer matches its metadata.
  const meta = JSON.parse(readFileSync(path.join(dir, 'stream.json'), 'utf8'));
  writeFileSync(path.join(dir, meta.file), dialog);
  const corrupt = inspectPublishedFrame(dir, { now: clock.now() });
  assert.equal(corrupt.state, 'CORRUPT'); assert.equal(corrupt.error, 'WITNESS_STREAM_HASH_MISMATCH');
  writeFileSync(path.join(dir, 'stream.json'), '{not json');
  assert.equal(inspectPublishedFrame(dir, { now: clock.now() }).error, 'WITNESS_STREAM_META_CORRUPT');
  // stop() clears the published frame: a stopped stream reads MISSING, never live.
  await p.stop();
  assert.equal(inspectPublishedFrame(dir, { now: clock.now() }).state, 'MISSING');
});

test('starting perception regenerates the stream instead of serving the previous run', async () => {
  const clock = fakeClock(); const dir = mkdtempSync(path.join(tmpdir(), 'lvp-regen-'));
  writeFileSync(path.join(dir, 'stream.json'), JSON.stringify({ schema: 'jaco.witness-frame/v1', at: new Date(0).toISOString() }));
  writeFileSync(path.join(dir, 'stream.png'), blank);
  writeFileSync(path.join(dir, 'stream-9.png'), blank);
  const p = createWitnessPerception({ capture: shot(dialog), intervalMs: 400, publishDir: dir, ...clock });
  p.start();
  assert.equal(existsSync(path.join(dir, 'stream.json')), false, 'stale stream cleared at start');
  assert.equal(existsSync(path.join(dir, 'stream-9.png')), false, 'stale versioned frame cleared at start');
  await clock.advance(1);
  const frame = inspectPublishedFrame(dir, { now: clock.now() });
  assert.equal(frame.state, 'OK'); assert.equal(frame.seq, 1);
  await p.stop();
});

test('versioned publish: reader mid-publish sees the previous valid frame; prune keeps previous', async () => {
  const clock = fakeClock(); const dir = mkdtempSync(path.join(tmpdir(), 'lvp-versioned-'));
  let current = blank;
  const p = createWitnessPerception({ capture: () => shot(current)(), intervalMs: 400, publishDir: dir, ...clock });
  p.start(); await clock.advance(1);
  assert.equal(inspectPublishedFrame(dir, { now: clock.now() }).seq, 1);
  // Simulate a publish in flight: new versioned pixels renamed, metadata not yet.
  writeFileSync(path.join(dir, 'stream-2.png'), dialog);
  const midPublish = inspectPublishedFrame(dir, { now: clock.now() });
  assert.equal(midPublish.state, 'OK'); assert.equal(midPublish.seq, 1, 'old metadata still verifies against its own file');
  current = dialog; await clock.advance(400);
  const second = inspectPublishedFrame(dir, { now: clock.now() });
  assert.equal(second.state, 'OK'); assert.equal(second.seq, 2); assert.equal(second.file, 'stream-2.png');
  assert.equal(existsSync(path.join(dir, 'stream-1.png')), true, 'previous frame kept for in-flight readers');
  await clock.advance(400);
  assert.equal(inspectPublishedFrame(dir, { now: clock.now() }).seq, 3);
  assert.equal(existsSync(path.join(dir, 'stream-1.png')), false, 'older than previous pruned');
  assert.equal(existsSync(path.join(dir, 'stream-2.png')), true);
  assert.equal(existsSync(path.join(dir, 'stream.png')), false, 'no legacy fixed-name frame written');
  assert.deepEqual(readdirSync(dir).filter(n => n.endsWith('.tmp')), [], 'tmp files cleaned');
  await p.stop();
  assert.deepEqual(readdirSync(dir), [], 'stop clears metadata and versioned frames');
});

test('legacy metadata without a file field still reads stream.png; traversal file refused', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lvp-legacy-'));
  const sha256 = createHash('sha256').update(blank).digest('hex');
  writeFileSync(path.join(dir, 'stream.png'), blank);
  writeFileSync(path.join(dir, 'stream.json'), JSON.stringify({
    schema: LEGACY_PERCEPTION_SCHEMA, seq: 7, at: new Date(0).toISOString(),
    sessionId: 1, sha256, changed: false, regions: [],
  }));
  const legacy = inspectPublishedFrame(dir, { now: 0 });
  assert.equal(legacy.state, 'OK'); assert.equal(legacy.seq, 7); assert.equal(legacy.file, 'stream.png');
  writeFileSync(path.join(dir, 'stream.json'), JSON.stringify({
    schema: PERCEPTION_SCHEMA, seq: 8, at: new Date(0).toISOString(), file: '../stream-8.png',
    sessionId: 1, sha256, changed: false, regions: [],
  }));
  assert.equal(inspectPublishedFrame(dir, { now: 0 }).error, 'WITNESS_STREAM_META_INVALID');
});

test('publish rename retries bounded on Windows EPERM and cleans tmp on failure', async () => {
  const clock = fakeClock(); const dir = mkdtempSync(path.join(tmpdir(), 'lvp-rename-'));
  let failuresLeft = 2, attempts = 0;
  const renameImpl = (from, to) => {
    attempts++;
    if (failuresLeft-- > 0) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    renameSync(from, to);
  };
  const p = createWitnessPerception({ capture: shot(blank), intervalMs: 400, publishDir: dir, renameImpl, renameRetryMs: 1, ...clock });
  p.start(); await clock.advance(1);
  assert.equal(inspectPublishedFrame(dir, { now: clock.now() }).state, 'OK');
  assert.ok(attempts >= 4, `retried renames, got ${attempts} attempts`);
  await p.stop();

  const dir2 = mkdtempSync(path.join(tmpdir(), 'lvp-rename-fail-'));
  let errors = 0;
  const alwaysBusy = () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
  const q = createWitnessPerception({ capture: shot(blank), intervalMs: 400, publishDir: dir2, renameImpl: alwaysBusy, renameRetryMs: 1, onError: () => errors++, ...clock });
  q.start(); await clock.advance(1);
  assert.equal(inspectPublishedFrame(dir2, { now: clock.now() }).state, 'MISSING');
  assert.equal(errors, 1);
  assert.deepEqual(readdirSync(dir2).filter(n => n.endsWith('.tmp')), [], 'tmp cleaned after failed publish');
  await q.stop();
});

test('stop clears the frame and a late capture publishes nothing; restart has no double tick', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lvp-stop-'));
  let release = null, calls = 0;
  const capture = () => {
    calls++;
    if (calls === 2) return new Promise(resolve => { release = () => resolve({ ok: true, sessionId: 1, width: W, height: H, capture: { x: 0, y: 0, width: 1600, height: 900 }, png: dialog }); });
    return shot(blank)();
  };
  const p = createWitnessPerception({ capture, intervalMs: 150, publishDir: dir });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  p.start(); await sleep(40);
  assert.equal(p.latest().seq, 1);
  assert.equal(inspectPublishedFrame(dir).state, 'OK');
  await sleep(180); // second tick in flight, capture pending
  const stopping = p.stop();
  assert.equal(inspectPublishedFrame(dir).state, 'MISSING', 'stop clears published frame immediately');
  release();
  await stopping;
  assert.equal(inspectPublishedFrame(dir).state, 'MISSING', 'late capture did not publish after stop');
  assert.equal(p.latest().seq, 1, 'late capture did not enter the ring');
  p.start(); await sleep(40);
  assert.equal(p.latest().seq, 2, 'restart captures once');
  await sleep(180);
  assert.equal(p.latest().seq, 3, 'exactly one tick chain after restart');
  await p.stop();
});

test('capture geometry drift is not an action consequence', async () => {
  for (const capture of [{ x: -1600, y: 0, width: 1600, height: 900 }, { x: 0, y: 0, width: 3200, height: 1800 }]) {
    const clock = fakeClock(); let current = null;
    const p = createWitnessPerception({ capture: async () => current || await shot(blank)(), ...clock });
    p.start(); await clock.advance(1);
    const wait = p.waitForChange({ sinceSeq: 1, timeoutMs: 2000 });
    current = { ...await shot(dialog)(), capture };
    await clock.advance(400);
    const outcome = await wait;
    await p.stop();
    assert.equal(outcome.observed, false);
    assert.equal(outcome.reason, 'CAPTURE_GEOMETRY_CHANGED');
  }
});

test('rejects capture metadata inconsistent with decoded PNG dimensions and recovers', async () => {
  const clock = fakeClock();
  let current = { ...await shot(blank)(), width: W + 1 };
  const p = createWitnessPerception({ capture: async () => current, ...clock });
  p.start(); await clock.advance(1);
  assert.equal(p.status().frames, 0);
  assert.equal(p.latest(), null);
  assert.equal(p.status().lastError, 'WITNESS_CAPTURE_DIMENSIONS_MISMATCH');
  current = await shot(blank)();
  await clock.advance(1000);
  assert.equal(p.status().frames, 1);
  assert.equal(p.status().failures, 0);
  assert.equal(p.latest().width, W);
  await p.stop();
});

test('capture interruption invalidates the baseline and published frame', async () => {
  const clock = fakeClock();
  const dir = mkdtempSync(path.join(tmpdir(), 'lvp-interrupt-'));
  let current = await shot(blank)();
  const p = createWitnessPerception({ capture: async () => current, publishDir: dir, ...clock });
  p.start(); await clock.advance(1);
  const base = p.latest();
  const pending = p.waitForChange({ sinceSeq: base.seq, timeoutMs: 2000 });
  current = { ok: false, error: 'SCREEN_LOCKED' };
  await clock.advance(400);
  const oldFrame = p.latest();
  const published = readPublishedFrame(dir, { now: clock.now() });
  current = await shot(dialog)();
  await clock.advance(900);
  await clock.advance(1000);
  const outcome = await pending;
  assert.equal(outcome.observed, false);
  assert.equal(outcome.reason, 'SCREEN_CAPTURE_INTERRUPTED');
  assert.equal(oldFrame, null);
  assert.equal(published, null);
  assert.equal(p.status().failures, 0);
  assert.ok(p.latest().seq > base.seq);
  assert.equal((await p.waitForChange({ sinceSeq: base.seq })).reason, 'BASELINE_FRAME_UNAVAILABLE');
  await p.stop(); clearPublishedFrame(dir);
});
