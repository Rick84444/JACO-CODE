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
