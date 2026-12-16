// Aura phone call broker: hands one WebRTC offer from the phone (through JACO Link) to the local Aura
// window and returns its answer. It carries only session descriptions. The video and voice stream
// flows peer to peer; nothing is recorded, stored or sent to a model here.
const MAX_SDP = 40_000;
const ID = /^[A-Za-z0-9_-]{8,64}$/;
export const CALL_ANSWER_TIMEOUT_MS = 25_000;

export function validSdp(value) {
  return typeof value === 'string' && value.length > 20 && value.length <= MAX_SDP && value.startsWith('v=0');
}

export function createAuraCallBroker({ now = () => Date.now(), randomId = () => crypto.randomUUID().replaceAll('-', ''), timeoutMs = CALL_ANSWER_TIMEOUT_MS } = {}) {
  let call = null; // { id, offer, state: 'ringing'|'active', resolve, reject, timer }
  const clear = () => { if (call?.timer) clearTimeout(call.timer); call = null; };

  function offer(sdp) {
    if (!validSdp(sdp)) return Promise.reject(Object.assign(new Error('CALL_OFFER_INVALID'), { status: 400 }));
    if (call) return Promise.reject(Object.assign(new Error('CALL_BUSY'), { status: 409 }));
    const id = randomId();
    return new Promise((resolve, reject) => {
      const entry = { id, offer: sdp, state: 'ringing', resolve, reject, at: now(), timer: null };
      entry.timer = setTimeout(() => {
        if (call === entry) { clear(); reject(Object.assign(new Error('CALL_NOT_ANSWERED'), { status: 504 })); }
      }, timeoutMs);
      call = entry;
    });
  }
  // The local Aura window polls this. A ringing call is returned exactly once per poll until answered.
  function pending() {
    return call && call.state === 'ringing' ? { callId: call.id, sdp: call.offer } : null;
  }
  function answer(callId, sdp) {
    if (!call || call.id !== callId || call.state !== 'ringing') return false;
    if (!validSdp(sdp)) return false;
    const entry = call;
    entry.state = 'active';
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.resolve({ callId: entry.id, sdp });
    return true;
  }
  function end(callId, reason) {
    if (!call || (callId && call.id !== callId)) return false;
    const entry = call;
    clear();
    if (entry.state === 'ringing') {
      const code = typeof reason === 'string' && /^[A-Z0-9_]{3,60}$/.test(reason) ? ':' + reason : '';
      entry.reject(Object.assign(new Error('CALL_DECLINED' + code), { status: 410 }));
    }
    return true;
  }
  const state = () => (call ? { callId: call.id, state: call.state } : { state: 'idle' });
  return { offer, pending, answer, end, state };
}

export function mountAuraCallRoutes(app, broker, requireLocalUi) {
  const fail = (res, error) => res.status(error.status || 500).json({ success: false, error: String(error.message || 'CALL_FAILED').slice(0, 60) });
  // Phone side (through JACO Link): one offer in, one answer out.
  app.post('/api/aura/call/offer', requireLocalUi, async (req, res) => {
    try { res.json({ success: true, ...(await broker.offer(req.body?.sdp)) }); } catch (error) { fail(res, error); }
  });
  // Either side hangs up. A phone cannot name a call it does not own: the id comes from its own answer.
  app.post('/api/aura/call/end', requireLocalUi, (req, res) => {
    const id = req.body?.callId;
    if (id !== undefined && !ID.test(String(id))) return res.status(400).json({ success: false, error: 'CALL_ID_INVALID' });
    res.json({ success: true, ended: broker.end(id, req.body?.reason) });
  });
  // Local Aura window only.
  app.get('/api/aura/call/pending', requireLocalUi, (_req, res) => res.json({ success: true, call: broker.pending(), ...broker.state() }));
  app.post('/api/aura/call/answer', requireLocalUi, (req, res) => {
    if (!ID.test(String(req.body?.callId || ''))) return res.status(400).json({ success: false, error: 'CALL_ID_INVALID' });
    res.json({ success: true, accepted: broker.answer(req.body.callId, req.body.sdp) });
  });
}
