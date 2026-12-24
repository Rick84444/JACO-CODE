import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuraCallBroker, mountAuraCallRoutes, validSdp } from '../../runtime/src/server/connected/auraCallBroker.mjs';
import { createAuraCallHost, parseCallMessage } from '../../runtime/src/lib/auraCallHost.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';
import { withHeaders } from '../../site/jacocode.com/worker.mjs';

const SDP = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n';

test('phone may start and end a call but never answer or poll one', () => {
  assert.equal(permittedRemoteCall('POST', '/api/aura/call/offer'), true);
  assert.equal(permittedRemoteCall('POST', '/api/aura/call/end'), true);
  assert.equal(permittedRemoteCall('POST', '/api/aura/call/answer'), false);
  assert.equal(permittedRemoteCall('GET', '/api/aura/call/pending'), false);
});

test('broker hands one offer to the local window and returns its answer', async () => {
  const broker = createAuraCallBroker({ randomId: () => 'call-id-0001', timeoutMs: 1000 });
  const offered = broker.offer(SDP);
  assert.deepEqual(broker.pending(), { callId: 'call-id-0001', sdp: SDP });
  await assert.rejects(broker.offer(SDP), /CALL_BUSY/);
  assert.equal(broker.answer('wrong-id-xx', SDP), false);
  assert.equal(broker.answer('call-id-0001', 'garbage'), false);
  assert.equal(broker.answer('call-id-0001', SDP), true);
  assert.deepEqual(await offered, { callId: 'call-id-0001', sdp: SDP });
  assert.equal(broker.pending(), null);
  assert.equal(broker.end('call-id-0001'), true);
  assert.equal(broker.state().state, 'idle');
});

test('an unanswered or declined call fails and frees the line', async () => {
  const broker = createAuraCallBroker({ timeoutMs: 20 });
  await assert.rejects(broker.offer(SDP), /CALL_NOT_ANSWERED/);
  const declined = broker.offer(SDP);
  broker.end();
  await assert.rejects(declined, /CALL_DECLINED/);
  await assert.rejects(broker.offer('x'.repeat(41000)), /CALL_OFFER_INVALID/);
  assert.equal(validSdp(SDP), true);
});

test('routes keep answer and pending local to the Aura window guard', async () => {
  const routes = {};
  const app = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; } };
  const guard = () => {};
  mountAuraCallRoutes(app, createAuraCallBroker(), guard);
  for (const key of Object.keys(routes)) assert.equal(routes[key][0], guard, key);
  assert.deepEqual(Object.keys(routes).sort(), ['GET /api/aura/call/pending', 'POST /api/aura/call/answer', 'POST /api/aura/call/end', 'POST /api/aura/call/offer']);
});

test('phone speech is bounded text, nothing else', () => {
  assert.deepEqual(parseCallMessage('{"type":"say","text":" hej "}'), { text: 'hej' });
  assert.equal(parseCallMessage('{"type":"say","text":"   "}'), null);
  assert.equal(parseCallMessage('{"type":"exec","text":"calc"}'), null);
  assert.equal(parseCallMessage('not json'), null);
  assert.equal(parseCallMessage('{"type":"say","text":"' + 'a'.repeat(5000) + '"}'), null);
});

test('host answers a ringing call with the portrait stream and relays phone text', async () => {
  const posts = [];
  const listeners = {};
  let channelHandler;
  class FakePeer {
    constructor() { this.iceGatheringState = 'complete'; this.connectionState = 'new'; this.localDescription = { sdp: SDP }; this.tracks = []; }
    addTrack(t) { this.tracks.push(t); }
    addEventListener(name, fn) { listeners[name] = fn; }
    async setRemoteDescription(d) { this.remote = d; }
    async createAnswer() { return { type: 'answer', sdp: SDP }; }
    async setLocalDescription() {}
    close() { this.closed = true; }
  }
  globalThis.MediaStream = class { constructor(t) { this.t = t; } };
  const canvas = { captureStream: () => ({ getVideoTracks: () => [{ kind: 'video' }] }) };
  class FakeAudio { constructor() {} createMediaStreamDestination() { return { stream: { getAudioTracks: () => [{ kind: 'audio' }] } }; } async close() {} }
  const texts = [], states = [];
  let polled = 0;
  const fetchImpl = async (path, options) => {
    if (path === '/api/aura/call/pending') return { json: async () => (polled++ ? {} : { call: { callId: 'call-id-0001', sdp: SDP } }) };
    posts.push([path, JSON.parse(options.body)]);
    return { json: async () => ({ accepted: true }) };
  };
  let tick;
  const host = createAuraCallHost({ getCanvas: () => canvas, onUserText: t => texts.push(t), onState: s => states.push(s), fetchImpl,
    PeerConnection: FakePeer, AudioContextImpl: FakeAudio, setRepeat: fn => { tick = fn; return 1; }, clearRepeat() {}, setTimer: fn => { fn(); return 1; }, clearTimer() {} });
  host.start();
  tick(); await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(posts[0], ['/api/aura/call/answer', { callId: 'call-id-0001', sdp: SDP }]);
  assert.equal(host.active, true);
  const channel = { readyState: 'open', sent: [], send(v) { this.sent.push(v); }, addEventListener: (n, fn) => { channelHandler = fn; } };
  listeners.datachannel({ channel });
  channelHandler({ data: '{"type":"say","text":"hej Aura"}' });
  assert.deepEqual(texts, ['hej Aura']);
  host.sendReply('Hej!');
  assert.equal(channel.sent[0], '{"type":"reply","text":"Hej!"}');
  await host.hangUp();
  assert.deepEqual(posts.at(-1), ['/api/aura/call/end', { callId: 'call-id-0001' }]);
  assert.equal(host.active, false);
  assert.equal(states.at(-1), 'idle');
});

test('only the remote page may ask for the microphone', () => {
  const headers = path => withHeaders(new Response('x'), path).headers.get('permissions-policy');
  assert.match(headers('/link/remote.html'), /microphone=\(self\)/);
  assert.match(headers('/index.html'), /microphone=\(\)/);
});

test('decline reason reaches the phone instead of a silent generic failure', async () => {
  const broker = createAuraCallBroker({ timeoutMs: 1000 });
  const offered = broker.offer(SDP);
  const id = broker.pending().callId;
  assert.equal(broker.end(id, 'AURA_PORTRAIT_UNAVAILABLE'), true);
  await assert.rejects(offered, /CALL_DECLINED:AURA_PORTRAIT_UNAVAILABLE/);
  const again = broker.offer(SDP);
  broker.end(broker.pending().callId, 'not a code!');
  await assert.rejects(again, /^Error: CALL_DECLINED$/);
});

test('host answers audio-only when the avatar is off (no portrait canvas)', async () => {
  const posts = [], states = [], tracks = [];
  let tick, polled = 0, channelHandler;
  class FakePeer {
    constructor() { this.iceGatheringState = 'complete'; this.connectionState = 'new'; this.localDescription = { sdp: SDP }; }
    addTrack(t) { tracks.push(t.kind); }
    addEventListener(name, fn) { if (name === 'datachannel') this.onChannel = fn; }
    async setRemoteDescription() {}
    async createAnswer() { return { type: 'answer', sdp: SDP }; }
    async setLocalDescription() {}
    close() {}
  }
  class FakeAudio { createMediaStreamDestination() { return { stream: { getAudioTracks: () => [{ kind: 'audio' }] } }; } async close() {} }
  globalThis.MediaStream = class { constructor(t) { this.t = t; } };
  const host = createAuraCallHost({
    getCanvas: () => null, onUserText() {}, onState: (s, d) => states.push([s, d]),
    fetchImpl: async (path, options) => {
      if (path === '/api/aura/call/pending') return { ok: true, json: async () => (polled++ ? {} : { call: { callId: 'call-id-0002', sdp: SDP } }) };
      posts.push([path, JSON.parse(options.body)]);
      return { ok: true, json: async () => ({ accepted: true }) };
    },
    PeerConnection: FakePeer, AudioContextImpl: FakeAudio,
    setRepeat: fn => { tick = fn; return 1; }, clearRepeat() {}, setTimer: fn => { fn(); return 1; }, clearTimer() {},
  });
  host.start(); tick(); await new Promise(r => setTimeout(r, 10));
  // Answered, not declined: no AURA_PORTRAIT_UNAVAILABLE, audio track only.
  assert.deepEqual(posts, [['/api/aura/call/answer', { callId: 'call-id-0002', sdp: SDP }]]);
  assert.deepEqual(tracks, ['audio']);
  assert.equal(host.active, true);
  assert.ok(!states.some(([, d]) => d === 'AURA_PORTRAIT_UNAVAILABLE'));
  await host.hangUp();
  assert.equal(host.active, false);
});

test('host reports the exact reason when WebRTC itself is unavailable', async () => {
  const posts = [], states = [];
  let tick, polled = 0;
  const host = createAuraCallHost({
    getCanvas: () => null, onUserText() {}, onState: (s, d) => states.push([s, d]),
    fetchImpl: async (path, options) => {
      if (path === '/api/aura/call/pending') return { ok: true, json: async () => (polled++ ? {} : { call: { callId: 'call-id-0003', sdp: SDP } }) };
      posts.push([path, JSON.parse(options.body)]);
      return { ok: true, json: async () => ({}) };
    },
    // null, not undefined: undefined would fall back to globalThis.RTCPeerConnection,
    // which another test in this file sets, making this case order-dependent.
    PeerConnection: null, setRepeat: fn => { tick = fn; return 1; }, clearRepeat() {},
  });
  host.start(); tick(); await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(states, [['error', 'AURA_WEBRTC_UNAVAILABLE']]);
  assert.deepEqual(posts, [['/api/aura/call/end', { callId: 'call-id-0003', reason: 'AURA_WEBRTC_UNAVAILABLE' }]]);
  assert.equal(host.active, false);
});

test('host poll failure is visible once, not silent, and clears on recovery', async () => {
  const states = [];
  let tick, fail = true;
  const host = createAuraCallHost({
    getCanvas: () => null, onUserText() {}, onState: (s, d) => states.push([s, d]),
    fetchImpl: async () => fail ? { ok: false, status: 401, json: async () => ({}) } : { ok: true, json: async () => ({}) },
    PeerConnection: class {}, setRepeat: fn => { tick = fn; return 1; }, clearRepeat() {},
  });
  host.start();
  tick(); await new Promise(r => setTimeout(r, 5));
  tick(); await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(states, [['error', 'CALL_PENDING_HTTP_401']]);
  fail = false;
  tick(); await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(states.at(-1), ['idle', undefined]);
});

test('a press on Call Aura answers at once and every failure shows its exact cause', async () => {
  const statuses = [];
  let sendImpl, peerImpl;
  class FakePeer {
    constructor() { if (peerImpl) return peerImpl(); this.iceGatheringState = 'complete'; this.localDescription = { sdp: SDP }; }
    addTransceiver() {} addEventListener() {}
    createDataChannel() { return { readyState: 'connecting', addEventListener() {}, close() {} }; }
    async createOffer() { return { type: 'offer', sdp: SDP }; }
    async setLocalDescription() {} async setRemoteDescription() {} close() {}
  }
  globalThis.window = { RTCPeerConnection: FakePeer, SpeechRecognition: class {} };
  globalThis.RTCPeerConnection = FakePeer;
  globalThis.MediaStream = class { getVideoTracks() { return []; } addTrack() {} };
  globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'sv-SE' }, configurable: true });
  const { createCall } = await import('../../site/jacocode.com/public/link/call.js');
  const el = () => ({ classList: { toggle() {}, remove() {} }, hidden: false, textContent: '', controls: false, srcObject: null, play: async () => {} });
  let ended = 0;
  const make = () => createCall({
    send: (...a) => sendImpl(...a), video: el(), portrait: el(), cover: el(),
    log() {}, status: m => statuses.push(m), onEnd: () => { ended++; },
  });

  // Failure path: exact cause, UI released through onEnd, never silent.
  sendImpl = async () => { throw Error('CALL_NOT_ANSWERED'); };
  await make().start();
  assert.equal(statuses[0], 'Calling Aura on your computer…');
  assert.match(statuses.at(-1), /CALL_NOT_ANSWERED/);
  assert.equal(ended, 1);

  // Decline with reason from the computer.
  statuses.length = 0;
  sendImpl = async () => { throw Error('CALL_DECLINED:AURA_PORTRAIT_UNAVAILABLE'); };
  await make().start();
  assert.match(statuses.at(-1), /AURA_PORTRAIT_UNAVAILABLE/);

  // Setup itself throws (previously outside the try: silent, button stuck hidden).
  statuses.length = 0;
  peerImpl = () => { throw Object.assign(new Error('webrtc blocked'), { name: 'NotAllowedError' }); };
  await make().start();
  assert.equal(statuses[0], 'Calling Aura on your computer…');
  assert.match(statuses.at(-1), /webrtc blocked/);
  peerImpl = null;

  // Success path: connecting states are visible before Connected.
  statuses.length = 0;
  sendImpl = async () => ({ callId: 'call-id-0003', sdp: SDP });
  const call = make();
  await call.start();
  assert.deepEqual(statuses, ['Calling Aura on your computer…', 'Aura answered. Connecting…']);
  assert.equal(call.active, true);
  // A second press while connecting also answers visibly.
  await call.start();
  assert.match(statuses.at(-1), /already connecting/);
  await call.hangUp();
});
