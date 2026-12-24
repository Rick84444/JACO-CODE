// Carries speech between the small voice window in the browser and the chat on the glass keyboard. The browser hears and
// speaks, the glass shows and decides. Only text passes, it is kept nowhere, and both sides must hold the key the glass
// made when the person pressed the microphone: a page Aura opens herself cannot speak for the person.
const KEY = /^[a-f0-9]{48}$/;
const ROWS = {
  page: { heard: r => ({ t: 'heard', s: text(r.s, 2000), final: r.final === true }), mic: r => (STATES.has(r.s) ? { t: 'mic', s: r.s } : null) },
  glass: { say: r => ({ t: 'say', s: text(r.s, 6000) }), hush: () => ({ t: 'hush' }), close: () => ({ t: 'close' }) },
};
const STATES = new Set(['starting', 'on', 'speaking', 'tap', 'blocked', 'missing', 'failed', 'off']);
const text = (value, most) => String(value ?? '').slice(0, most);

export function createGlassVoice() {
  let key = null, out = { page: null, glass: null };
  const put = (side, row) => { try { out[side]?.write(JSON.stringify(row) + '\n'); } catch { /* it has left */ } };
  const known = value => key !== null && value === key;
  return {
    /** A new conversation. An earlier one ends. */
    open(value) {
      if (!KEY.test(String(value || ''))) return false;
      put('page', { t: 'close' }); for (const side of ['page', 'glass']) { const old = out[side]; out[side] = null; old?.end?.(); }
      key = value; return true;
    },
    /** One listener per side: rows as lines of JSON until either side leaves. */
    listen(value, side, stream) {
      if (!known(value) || !ROWS[side] || out[side]) return false;
      out[side] = stream;
      stream.on('close', () => {
        if (out[side] !== stream) return;
        out[side] = null;
        if (side === 'page') put('glass', { t: 'mic', s: 'off' });
        else { put('page', { t: 'close' }); key = null; }
      });
      return true;
    },
    send(value, side, row) {
      const clean = known(value) && ROWS[side]?.[row?.t]?.(row);
      if (!clean) return false;
      put(side === 'page' ? 'glass' : 'page', clean); return true;
    },
  };
}

export function mountGlassVoice(app, voice, localOnly) {
  const refuse = res => res.status(403).json({ success: false, error: 'GLASS_VOICE_CLOSED' });
  app.post('/api/aura/glass-voice/open', localOnly, (req, res) => (voice.open(req.body?.key) ? res.json({ success: true }) : refuse(res)));
  app.post('/api/aura/glass-voice/send', localOnly, (req, res) => (voice.send(req.body?.key, req.body?.side, req.body?.row) ? res.json({ success: true }) : refuse(res)));
  app.post('/api/aura/glass-voice/listen', localOnly, (req, res) => {
    if (!voice.listen(req.body?.key, req.body?.side, res)) return refuse(res);
    res.setHeader('Cache-Control', 'no-store'); res.type('application/x-ndjson'); res.flushHeaders();
    const beat = setInterval(() => { if (!res.writableEnded) res.write('\n'); }, 15_000); res.on('close', () => clearInterval(beat));
  });
}
