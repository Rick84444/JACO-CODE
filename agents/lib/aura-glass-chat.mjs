// What happens to the words a person writes in the small chat above the glass keyboard (operator 2026-12-23: "a small chat
// terminal where you can write or talk"). It adds no second chat: a message goes to Aura's own chat route and is kept in
// the same conversation as in JACO. While a mission runs, the message also steers that mission.
import fs from 'node:fs';
import path from 'node:path';

const WORDS = {
  sv: { hint: 'Skriv till Aura', stop: 'Stoppa', sure: 'Säker?', keys: 'Mindre eller större tangentbord', fold: 'Fäll ihop', unfold: 'Fäll ut', thinking: 'tänker', working: 'arbetar', using: 'använder',
    queued: 'Aura tar med det i nästa steg.', steerFailed: 'Uppdraget kunde inte ta emot det.', failed: 'Aura svarar inte just nu. Försök igen om en stund.',
    stopped: 'Uppdraget är stoppat.', stopping: 'Stopp begärt. Aura avslutar steget hon är i.', stopFailed: 'Stoppet kunde inte bekräftas. Kontrollera uppdraget i JACO.', busy: 'Aura svarar redan. Vänta ett ögonblick.' },
  en: { hint: 'Write to Aura', stop: 'Stop', sure: 'Sure?', keys: 'Smaller or larger keyboard', fold: 'Fold', unfold: 'Unfold', thinking: 'thinking', working: 'working', using: 'using',
    queued: 'Aura includes it in her next step.', steerFailed: 'The mission could not take it.', failed: 'Aura is not answering right now. Try again in a moment.',
    stopped: 'The mission is stopped.', stopping: 'Stop requested. Aura finishes the step she is in.', stopFailed: 'The stop could not be confirmed. Check the mission in JACO.', busy: 'Aura is already answering. Wait a moment.' },
};
export const glassChatWords = language => WORDS[language === 'sv' ? 'sv' : 'en'];

const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
/** Where the person left the chat. Only plain numbers and switches are kept. */
export const glassPlace = p => ({ x: number(p?.x), y: number(p?.y), w: number(p?.w) ?? 400, h: number(p?.h) ?? 210, folded: p?.folded === true, small: p?.small === true });
export function glassPlaceStore(file) {
  return {
    read() { try { return glassPlace(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return null; } },
    write(p) { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(glassPlace(p)), { mode: 0o600 }); } catch { /* it opens above the keyboard next time */ } },
  };
}

export function createGlassChat({ runtimeUrl = () => 'http://127.0.0.1:3000', fetchImpl = fetch, language = () => 'en', task = () => '', show = () => {}, stepEvery = 700 } = {}) {
  let answering = false;
  const words = () => glassChatWords(language());
  const line = (who, s) => show({ t: 'line', who, s });
  const state = s => show({ t: 'state', s });
  const rest = () => state(task() ? words().working : '');
  async function call(route, body, timeout = 270_000) {
    const response = await fetchImpl(runtimeUrl().replace(/\/$/, '') + route, { redirect: 'error', signal: AbortSignal.timeout(timeout),
      ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => null);
    return response.ok && data?.success !== false ? data : null;
  }
  const quiet = promise => promise.catch(() => null);

  async function answer(text, steered) {
    if (answering) return line('note', words().busy);
    answering = true; state(words().thinking);
    const turnId = crypto.randomUUID();
    const steps = setInterval(async () => {
      const step = (await quiet(call('/api/aura/chat/progress/' + turnId, null, 3000)))?.steps?.findLast(s => s.state === 'running');
      const now = step ? `${words().using} ${String(step.name).replace(/_/g, ' ')}` : words().thinking;
      if (answering) state(now); // also keeps the glass open while she thinks
    }, stepEvery);
    try {
      const earlier = (await quiet(call('/api/aura/chat/session', null, 8000)))?.messages;
      const messagesHistory = (Array.isArray(earlier) ? earlier : []).filter(m => ['user', 'assistant'].includes(m?.role)).slice(-8)
        .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', content: String(m.content || '') }));
      // A message that already steers the running mission is only answered in words, so it can never start a second one.
      const data = await quiet(call('/api/aura/chat', { message: text, interactionMode: steered ? 'question' : 'action', turnId, messagesHistory, connectedSession: { id: 'glass-' + turnId, source: 'Aura Eyes & Hands' } }));
      const reply = String(data?.reply || data?.text || '').trim();
      line(reply ? 'aura' : 'note', reply || words().failed);
      return reply;
    } finally { clearInterval(steps); answering = false; rest(); }
  }
  return {
    /** One row from the glass. The task is the mission the person saw when they pressed the key. */
    async heard(row) {
      const id = typeof row?.task === 'string' ? row.task : '';
      if (id && !/^mission-[A-Za-z0-9-]{1,140}$/.test(id)) return;
      if (row?.t === 'send' && typeof row.s === 'string' && row.s.trim()) {
        const text = row.s.trim().slice(0, 2000);
        if (id && id === task()) {
          const steered = await quiet(call(`/api/aura/workbench/missions/${encodeURIComponent(id)}/steer`, { instruction: text, requestId: crypto.randomUUID() }, 15_000));
          line('note', steered?.queuedForNextPlanningBoundary && steered.missionId === id ? words().queued : words().steerFailed);
          return answer(text, true);
        }
        return answer(text, false);
      }
      if (row?.t === 'stop' && id) {
        const result = await quiet(call(`/api/aura/workbench/missions/${encodeURIComponent(id)}/cancel`, { reason: 'Stopped from the glass chat' }, 30_000));
        line('note', !result ? words().stopFailed : result.missions?.some(m => m.id === id && m.status === 'CANCELLED') ? words().stopped : words().stopping);
      }
    },
    rest,
  };
}
