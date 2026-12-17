// Aura phone call, desktop side. The phone sends a WebRTC offer through JACO Link; this host answers it
// from the open Aura window and streams Aura's voice back, plus the live portrait
// canvas only when the avatar gate has enabled it. With the avatar off (release
// gate) the call is answered audio-only: ringing, answering and hang-up must
// never depend on a portrait model being loaded.
// Phone speech arrives as text over a data channel and goes through the normal chat composer, so the
// call adds no second agent, planner or voice engine. Nothing is recorded or stored.
const POLL_MS = 2000;
const ICE_WAIT_MS = 4000;
const MAX_TEXT = 2000;
export const CALL_ICE_SERVERS = Object.freeze([{ urls: 'stun:stun.cloudflare.com:3478' }]);

export function parseCallMessage(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_TEXT + 100) return null;
  let value; try { value = JSON.parse(raw); } catch { return null; }
  if (value?.type !== 'say' || typeof value.text !== 'string') return null;
  const text = value.text.trim().slice(0, MAX_TEXT);
  return text ? { text } : null;
}

export function createAuraCallHost({
  getCanvas, onUserText, onState = (state) => { void state; }, fetchImpl = globalThis.fetch?.bind(globalThis),
  PeerConnection = globalThis.RTCPeerConnection, AudioContextImpl = globalThis.AudioContext || globalThis.webkitAudioContext,
  setTimer = setTimeout, clearTimer = clearTimeout, setRepeat = setInterval, clearRepeat = clearInterval,
} = {}) {
  let pc = null, channel = null, callId = null, ctx = null, dest = null, poller = null, busy = false, stopped = false;
  const taps = new Map();

  const post = (path, body) => fetchImpl(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  let stopPortrait = () => {};
  async function hangUp(notify = true) {
    stopPortrait();
    const id = callId, peer = pc;
    callId = null; pc = null; channel = null;
    for (const node of taps.values()) { try { node.disconnect(); } catch { /* already gone */ } }
    taps.clear();
    try { peer?.close(); } catch { /* already closed */ }
    try { await ctx?.close(); } catch { /* already closed */ }
    ctx = null; dest = null;
    if (id && notify) { try { await post('/api/aura/call/end', { callId: id }); } catch { /* phone already gone */ } }
    if (id && notify) onState('idle');
  }

  const gathered = peer => new Promise(resolve => {
    if (peer.iceGatheringState === 'complete') return resolve();
    const timer = setTimer(resolve, ICE_WAIT_MS);
    peer.addEventListener('icegatheringstatechange', () => {
      if (peer.iceGatheringState === 'complete') { clearTimer(timer); resolve(); }
    });
  });

  const reasonCode = error => String(error?.name || error?.message || 'CALL_ACCEPT_FAILED').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 60) || 'CALL_ACCEPT_FAILED';
  async function accept(call) {
    const canvas = getCanvas();
    if (!PeerConnection) {
      const reason = 'AURA_WEBRTC_UNAVAILABLE';
      onState('error', reason);
      await post('/api/aura/call/end', { callId: call.callId, reason }).catch(() => {});
      return;
    }
    callId = call.callId;
    onState('connecting');
    const peer = pc = new PeerConnection({ iceServers: CALL_ICE_SERVERS });
    try {
      // Avatar off => no canvas => audio-only answer, never a declined call.
      const video = canvas?.captureStream ? canvas.captureStream(24).getVideoTracks()[0] : null;
      if (video) {
        peer.addTrack(video, new MediaStream([video]));
        stopPortrait = () => { video.stop?.(); };
      }
      ctx = new AudioContextImpl();
      dest = ctx.createMediaStreamDestination();
      peer.addTrack(dest.stream.getAudioTracks()[0], dest.stream);
      peer.addEventListener('datachannel', event => {
        if (pc !== peer) return;
        channel = event.channel;
        const link = channel;
        // Only the original hash-checked portrait is eligible. No model bytes leave Windows.
        let reported;
        const report = () => {
          if (peer !== pc || link.readyState !== 'open') return;
          const version = canvas?.dataset?.avatarVersion === '333E2' ? '333E2' : null;
          if (reported === version) return;
          try { link.send(JSON.stringify({ type: 'portrait', version })); reported = version; } catch { /* closing */ }
        };
        link.addEventListener('open', report);
        const watcher = typeof MutationObserver === 'function' && canvas?.nodeType === 1 ? new MutationObserver(report) : null;
        if (canvas) watcher?.observe(canvas, { attributes: true, attributeFilter: ['data-avatar-version'] });
        const previous = stopPortrait;
        stopPortrait = () => { watcher?.disconnect(); previous(); };
        // Only report a portrait version when a gate-enabled canvas exists;
        // audio-only (avatar off) sends no portrait message at all.
        if (link.readyState === 'open' && canvas?.dataset) report();
        channel.addEventListener('message', message => {
          const parsed = parseCallMessage(message.data);
          if (parsed) onUserText(parsed.text);
        });
      });
      let lost = null;
      peer.addEventListener('connectionstatechange', () => {
        if (pc !== peer) return;
        if (peer.connectionState === 'connected') { clearTimer(lost); onState('active'); }
        else if (peer.connectionState === 'disconnected') lost = setTimer(() => { if (pc === peer) void hangUp(); }, 8000);
        else if (['failed', 'closed'].includes(peer.connectionState)) void hangUp();
      });
      await peer.setRemoteDescription({ type: 'offer', sdp: call.sdp });
      await peer.setLocalDescription(await peer.createAnswer());
      await gathered(peer);
      if (pc !== peer) return;
      const response = await post('/api/aura/call/answer', { callId: call.callId, sdp: peer.localDescription.sdp });
      const result = await response.json().catch(() => ({}));
      if (!result.accepted) { onState('error', 'AURA_ANSWER_REJECTED'); await hangUp(false); }
    } catch (error) {
      const reason = reasonCode(error);
      onState('error', reason);
      const id = callId;
      await hangUp(false);
      if (id) await post('/api/aura/call/end', { callId: id, reason }).catch(() => {});
    }
  }

  let pollError = null;
  async function poll() {
    if (busy || pc || stopped) return;
    busy = true;
    try {
      const response = await fetchImpl('/api/aura/call/pending', { cache: 'no-store' });
      if (response.ok === false) throw Object.assign(new Error('CALL_PENDING_HTTP_' + response.status), { name: 'CALL_PENDING_HTTP_' + response.status });
      const data = await response.json();
      if (pollError) { pollError = null; onState('idle'); }
      if (data?.call?.callId && data.call.sdp) await accept(data.call);
    } catch (error) {
      // Visible, not silent: the portrait shows why a ringing call cannot be seen. Retried next tick.
      const reason = reasonCode(error);
      if (reason !== pollError) { pollError = reason; onState('error', reason); }
    } finally { busy = false; }
  }

  return {
    start() { if (!poller) { stopped = false; poller = setRepeat(() => void poll(), POLL_MS); } },
    stop() { stopped = true; if (poller) clearRepeat(poller); poller = null; void hangUp(); },
    hangUp: () => hangUp(),
    get active() { return Boolean(pc); },
    // Aura's voice: feed the audio element that is playing her reply into the call.
    attachAudio(element) {
      if (!ctx || !dest || typeof element?.captureStream !== 'function') return;
      try {
        taps.get(element)?.disconnect();
        const source = ctx.createMediaStreamSource(element.captureStream());
        source.connect(dest);
        taps.set(element, source);
      } catch { /* Voice still plays on this computer; the phone only misses the audio. */ }
    },
    sendReply(text) {
      if (channel?.readyState !== 'open' || typeof text !== 'string') return;
      try { channel.send(JSON.stringify({ type: 'reply', text: text.slice(0, MAX_TEXT) })); } catch { /* channel closing */ }
    },
  };
}
