// The microphone in the glass chat. The voice window runs in the person's own browser, because that is where JACO's Swedish
// speech recognition is. This side opens it, shows the words while they are spoken and hands a finished sentence to the chat.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chromeExecutable } from './chrome-bootstrap.mjs';

const NOTES = {
  sv: { blocked: 'Mikrofonen är blockerad i webbläsaren. Tillåt den och försök igen.', missing: 'Webbläsaren kan inte lyssna. Installera Chrome eller Edge.', failed: 'Taligenkänningen svarar inte. Kontrollera internet och försök igen.', starting: 'Startar mikrofonen …', on: 'Lyssnar …' },
  en: { blocked: 'The microphone is blocked in the browser. Allow it and try again.', missing: 'The browser cannot listen. Install Chrome or Edge.', failed: 'Speech recognition is not answering. Check the internet connection and try again.', starting: 'Starting the microphone …', on: 'Listening …' },
};
export function openVoiceWindow(url, { env = process.env, spawnImpl = spawn } = {}) {
  const browser = chromeExecutable(env); if (!browser) return false;
  const child = spawnImpl(browser, [`--app=${url}`, '--window-size=340,250'], { detached: true, stdio: 'ignore' });
  child.on?.('error', () => {}); child.unref?.(); return true;
}

export function createGlassMicrophone({ runtimeUrl, fetchImpl = fetch, language = () => 'en', openWindow = openVoiceWindow, show, onSentence, newKey = () => randomBytes(24).toString('hex') }) {
  let live = null;
  const words = () => NOTES[language() === 'sv' ? 'sv' : 'en'];
  const post = (path, body, signal) => fetchImpl(runtimeUrl().replace(/\/$/, '') + '/api/aura/glass-voice/' + path, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const send = row => { const now = live; if (now) post('send', { key: now.key, side: 'glass', row }, AbortSignal.timeout(5000)).catch(() => {}); };
  const draft = s => show({ t: 'draft', s });
  function off(now, note) {
    if (live !== now) return;
    live = null; clearInterval(now.keep); clearTimeout(now.late); now.control.abort();
    draft(''); show({ t: 'mic', on: false }); if (note) show({ t: 'line', who: 'note', s: note });
  }
  function hear(now, row) {
    if (row.t === 'heard') { if (row.final) { draft(words().on); onSentence(row.s); } else draft(row.s); return; }
    if (row.t !== 'mic') return;
    if (row.s !== 'off') clearTimeout(now.late);
    if (['blocked', 'missing', 'failed'].includes(row.s)) off(now, words()[row.s]);
    else if (row.s === 'off') off(now);
    else if (row.s === 'on') draft(words().on);
    else if (row.s === 'starting') draft(words().starting);
  }
  async function start() {
    const now = live = { key: newKey(), control: new AbortController() };
    show({ t: 'mic', on: true }); draft(words().starting);
    try {
      if (!(await post('open', { key: now.key }, AbortSignal.timeout(5000))).ok) throw new Error('VOICE_NOT_OPENED');
      const inbox = await post('listen', { key: now.key, side: 'glass' }, now.control.signal);
      if (!inbox.ok) throw new Error('VOICE_NOT_OPENED');
      if (live !== now) return;
      // The key goes after the # so that it is never sent to a server or written to a log.
      if (!openWindow(`${runtimeUrl().replace(/\/$/, '')}/talk.html#${now.key}.${language() === 'sv' ? 'sv' : 'en'}`)) return off(now, words().missing);
      now.late = setTimeout(() => off(now, words().failed), 30_000); now.late.unref?.();
      now.keep = setInterval(() => show({ t: 'warm' }), 30_000); now.keep.unref?.();
      const decoder = new TextDecoder(); let rest = '';
      for await (const chunk of inbox.body) {
        rest += decoder.decode(chunk, { stream: true });
        for (let cut; (cut = rest.indexOf('\n')) >= 0;) { const line = rest.slice(0, cut); rest = rest.slice(cut + 1); if (line && live === now) { try { hear(now, JSON.parse(line)); } catch { /* not a row */ } } }
      }
      off(now);
    } catch { off(now, words().failed); }
  }
  return {
    get on() { return Boolean(live); },
    toggle() { if (live) { send({ t: 'close' }); const now = live; setTimeout(() => off(now), 150); } else void start(); },
    say: s => send({ t: 'say', s }),
    hush: () => send({ t: 'hush' }),
    close() { if (live) off(live); },
  };
}
