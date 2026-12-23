// The voice window of the glass chat: it hears the person and speaks Aura's answers. The chat itself is on the glass.
import { speechParts, pcmSamples, createConversationSpeech } from '/vendor/speech-parts.mjs';

const [key, language] = location.hash.slice(1).split('.');
history.replaceState(null, '', location.pathname);
const swedish = language === 'sv', tr = (sv, en) => (swedish ? sv : en);
document.documentElement.lang = swedish ? 'sv' : 'en';
const $ = id => document.getElementById(id);
const WORDS = {
  starting: tr('Startar mikrofonen …', 'Starting the microphone …'), on: tr('Aura lyssnar', 'Aura is listening'), speaking: tr('Aura pratar', 'Aura is speaking'),
  tap: tr('Klicka här en gång, så hörs Aura.', 'Click here once to hear Aura.'),
  blocked: tr('Mikrofonen är blockerad. Klicka på låset i adressfältet, tillåt mikrofonen och tryck på mikrofonen i chatten igen.', 'The microphone is blocked. Click the lock in the address bar, allow the microphone and press the microphone in the chat again.'),
  missing: tr('Den här webbläsaren kan inte lyssna. Använd Chrome eller Edge.', 'This browser cannot listen. Use Chrome or Edge.'),
  failed: tr('Taligenkänningen svarar inte. Kontrollera internet och försök igen.', 'Speech recognition is not answering. Check the internet connection and try again.'), off: tr('Samtalet är avslutat.', 'The conversation has ended.'),
};
$('note').textContent = tr('Stäng fönstret för att stänga av mikrofonen. Webbläsarens taltjänst gör om talet till text.', 'Close this window to turn the microphone off. The browser\'s speech service turns speech into text.');
$('tap').textContent = tr('Hör Aura', 'Hear Aura');

const post = (path, body) => fetch('/api/aura/glass-voice/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, side: 'page', ...body }) });
let order = Promise.resolve();
const send = row => { order = order.then(() => post('send', { row })).catch(() => {}); };
let shown = '', ended = false;
function state(now) { if (now === shown) return; shown = now; document.body.dataset.state = now; $('say').textContent = WORDS[now]; send({ t: 'mic', s: now }); }
function end(now) { if (ended) return; ended = true; stopSpeaking(); try { recognition?.abort(); } catch { /* ended */ } microphone?.getTracks().forEach(t => t.stop()); state(now); }

// When something is wrong the window stays, so the reason can be read.
function leave() { if (ended) return; end('off'); window.close(); }

// ── Speaking: the first sentence is asked for at once and plays while the rest is made ──
const sound = new AudioContext();
let playing = null, lastSaid = '', lastUntil = 0;
function stopSpeaking() { const p = playing; playing = null; p?.stop(); if (p) { lastSaid = p.text; lastUntil = Date.now() + 1500; } }
const saidNow = () => playing?.text || (Date.now() < lastUntil ? lastSaid : '');
$('tap').addEventListener('click', () => { void sound.resume(); $('tap').hidden = true; });
async function speak(text) {
  stopSpeaking();
  const parts = speechParts(text); if (!parts.length || ended) return;
  const lang = /[åäö]|\b(och|jag|det|är|inte|du|har)\b/i.test(text) ? 'sv-SE' : 'en-US', control = new AbortController(), sources = new Set(), audio = new Audio();
  const mine = playing = { text, stop() { control.abort(); audio.pause(); sources.forEach(s => { try { s.stop(); } catch { /* not started */ } }); } };
  if (sound.state !== 'running') { await Promise.race([sound.resume(), new Promise(r => setTimeout(r, 300))]); if (sound.state !== 'running') { $('tap').hidden = false; state('tap'); } }
  const ask = (route, part) => fetch('/api/aura/voice/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: control.signal, body: JSON.stringify({ text: part, lang }) });
  let at = 0, from = 0;
  try {
    let next = ask('stream', parts[0]);
    for (let i = 0; i < parts.length; i++) {
      const answer = await next; if (!answer.ok) break;
      const reader = answer.body.getReader(); let carry = null, asked = false;
      for (;;) {
        const { done, value } = await reader.read(); if (playing !== mine) return; if (done) break;
        if (!asked) { asked = true; if (i + 1 < parts.length) { next = ask('stream', parts[i + 1]); next.catch(() => {}); } }
        const read = pcmSamples(carry, value); carry = read.carry; if (!read.samples.length) continue;
        const buffer = sound.createBuffer(1, read.samples.length, 24000); buffer.copyToChannel(read.samples, 0);
        const source = sound.createBufferSource(); source.buffer = buffer; source.connect(sound.destination);
        at = Math.max(at, sound.currentTime + 0.04); source.start(at); at += buffer.duration; sources.add(source); source.onended = () => sources.delete(source);
        if (sound.state === 'running') state('speaking');
      }
      if (!asked) break; from = i + 1;
    }
    // Before the first click the browser may hold the sound back. Wait a while for it, then let the text on the glass do.
    const patience = Date.now() + 20_000;
    while (playing === mine && (sound.state === 'running' ? sound.currentTime < at : at > 0 && Date.now() < patience)) await new Promise(r => setTimeout(r, 60));
    // No streamed voice on this computer: whole sentences from the voice that is there.
    for (let i = from; i < parts.length && playing === mine; i++) {
      const answer = await ask('speak', parts[i]); if (!answer.ok) break;
      const url = URL.createObjectURL(await answer.blob()); if (playing !== mine) { URL.revokeObjectURL(url); return; }
      audio.src = url; state('speaking');
      await new Promise((ok, no) => { audio.onended = ok; audio.onerror = no; control.signal.addEventListener('abort', ok, { once: true }); audio.play().catch(no); }).finally(() => URL.revokeObjectURL(url));
    }
  } catch { /* the text is on the glass */ }
  if (playing === mine) { stopSpeaking(); if (!ended && recognition) state('on'); }
}

// ── Listening ──
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null, microphone = null, quickEnds = 0, networkErrors = 0;
const turn = createConversationSpeech({ delay: 800, onStart() {}, onPlaybackInterrupt: () => { stopSpeaking(); if (!ended) state('on'); }, onText: s => send({ t: 'heard', s }), onSubmit: s => send({ t: 'heard', s, final: true }) });
function listen() {
  if (ended) return;
  const r = recognition = new Recognition(), begun = Date.now(); let done = 0;
  r.lang = swedish ? 'sv-SE' : 'en-US'; r.continuous = true; r.interimResults = true;
  r.onaudiostart = () => { if (recognition === r && !playing) state('on'); };
  r.onspeechstart = () => turn.speechStart(); r.onspeechend = () => turn.speechEnd();
  r.onresult = e => {
    if (recognition !== r) return; networkErrors = quickEnds = 0;
    const interim = [];
    for (let i = done; i < e.results.length; i++) {
      const words = String(e.results[i][0]?.transcript || '').trim();
      if (e.results[i].isFinal) { done = i + 1; turn.result(words, { final: true, playback: saidNow(), playbackActive: Boolean(playing) }); } else if (words) interim.push(words);
    }
    if (interim.length) turn.result(interim.join(' '), { playback: saidNow() });
  };
  r.onerror = e => { if (recognition !== r) return; if (['not-allowed', 'service-not-allowed'].includes(e.error)) end('blocked'); else if (e.error === 'network' && ++networkErrors >= 3) end('failed'); };
  // The browser ends recognition after a pause. That is not the end of the conversation.
  r.onend = () => { if (recognition !== r || ended) return; turn.sessionEnded(); quickEnds = Date.now() - begun < 800 ? quickEnds + 1 : 0; if (quickEnds >= 5) return end('failed'); setTimeout(listen, quickEnds ? 400 * quickEnds : 60); };
  try { r.start(); } catch { end('failed'); }
}

const inbox = await post('listen', {}).catch(() => null);
if (!inbox?.ok) { $('say').textContent = WORDS.off; document.body.dataset.state = 'off'; ended = true; setTimeout(() => window.close(), 600); }
else {
  $('say').textContent = WORDS.starting;
  void (async () => {
    const reader = inbox.body.pipeThrough(new TextDecoderStream()).getReader(); let rest = '';
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true })); if (done) break; rest += value;
      for (let cut; (cut = rest.indexOf('\n')) >= 0;) {
        const line = rest.slice(0, cut); rest = rest.slice(cut + 1); if (!line) continue;
        const row = JSON.parse(line); if (row.t === 'say') void speak(row.s); else if (row.t === 'hush') { stopSpeaking(); if (!ended) state('on'); } else if (row.t === 'close') leave();
      }
    }
    leave();
  })();
  if (!Recognition) end('missing');
  else {
    // Kept open with echo cancellation for as long as the window is, so the person always sees the browser's own microphone sign.
    try { microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); listen(); void sound.resume(); }
    catch (error) { end(error?.name === 'NotAllowedError' ? 'blocked' : 'failed'); }
  }
}
