// Splits a reply into parts Aura speaks one after another: whole sentences, short ones joined up to about
// 220 characters, very long ones cut at a comma or space. The first part is kept short so speech starts fast.
const MAX = 220, FIRST = 140;

/** @param {string} text @returns {string[]} */
export function speechParts(text) {
  // Spoken text has no code, link targets or web addresses (she read whole source URLs aloud, 2026-11-25).
  const clean = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|www\.)[^)]*\)/g, '$1')
    .replace(/\(?\s*(?:källa|source)\s*:\s*(?:https?:\/\/|www\.)[^\s)]+\s*\)?/gi, ' ')
    .replace(/(?:https?:\/\/|www\.)[^\s)\]]+/g, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/[*_#>`]+/g, '').replace(/\s+([.,;:!?])/g, '$1').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?…]+(?:[.!?…]+["')\]]*|$)/g)?.map(s => s.trim()).filter(Boolean) || [clean];
  const pieces = [];
  for (const sentence of sentences) {
    let rest = sentence;
    while (rest.length > MAX) {
      const window = rest.slice(0, MAX);
      const cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(' '));
      const at = cut > MAX / 3 ? cut + 1 : MAX;
      pieces.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) pieces.push(rest);
  }
  const parts = [];
  for (const piece of pieces) {
    const last = parts.length - 1;
    const limit = last === 0 ? FIRST : MAX;
    if (last >= 0 && parts[last].length + 1 + piece.length <= limit) parts[last] += ' ' + piece;
    else parts.push(piece);
  }
  return parts;
}

/**
 * 16-bit little-endian mono sound to the numbers the browser plays. A network piece can end in the middle of a
 * sample; that byte is carried to the next piece.
 * @param {Uint8Array | null} carry @param {Uint8Array} chunk
 * @returns {{ samples: Float32Array, carry: Uint8Array | null }}
 */
export function pcmSamples(carry, chunk) {
  const bytes = carry ? new Uint8Array([...carry, ...chunk]) : chunk;
  const count = bytes.length >> 1, samples = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  return { samples, carry: bytes.length % 2 ? bytes.slice(-1) : null };
}


// Browser recognition can hear the speakers. Suppress matching playback text.
const normalizeSpeech = text => String(text || '').toLocaleLowerCase().replace(/[^\p{L}\p{N}\s]/gu,' ').replace(/\s+/g,' ').trim();
export function isPlaybackEcho(text, playback) {
  const spoken=normalizeSpeech(text), output=normalizeSpeech(playback);
  return Boolean(spoken && output && (spoken.length>=6 || spoken.includes(' ')) && (' '+output+' ').includes(' '+spoken+' '));
}
export function recognitionText(results) {
  return Array.from(results || [], result=>String(result[0]?.transcript || '').trim()).filter(Boolean).join(' ');
}
export function createSpeechTurn({onStart,onText,onSubmit,delay=1250,schedule=setTimeout,unschedule=clearTimeout}) {
  let timer=null, text='', accepted=false, closed=false, final=false;
  const clear=()=>{if(timer!==null)unschedule(timer);timer=null;};
  const finish=()=>{if(closed)return;closed=true;clear();if(accepted&&final&&text)onSubmit(text);};
  return {
    result(value,playback='',{final:isFinal=true}={}){
      if(closed)return false;
      const next=String(value||'').trim();
      if(!next||isPlaybackEcho(next,playback))return false;
      if(!accepted){accepted=true;onStart();}
      text=next;final=isFinal;onText(text);clear();if(final)timer=schedule(finish,delay);return true;
    },
    speechStart(){if(!closed)clear();},
    finish,
    cancel(){closed=true;clear();},
    get active(){return accepted&&!closed;}
  };
}

// Request a final recognition result after a pause instead of discarding an interim
// result by aborting the recognizer. An interim result is never itself a command.
export function createRecognitionFlush({stop, onTimeout=()=>{}, delay=1500, schedule=setTimeout, unschedule=clearTimeout}){
  let timer=null,closed=false,flushed=false;
  const clear=()=>{if(timer!==null)unschedule(timer);timer=null;};
  const flush=()=>{if(closed||flushed)return;flushed=true;clear();try{stop();}catch(e){onTimeout(e);}};
  return {
    result({final=false}={}){if(closed||flushed)return;clear();if(!final)timer=schedule(flush,delay);},
    speechEnd(){if(closed||flushed)return;clear();timer=schedule(flush,300);},
    speechStart(){clear();},
    close(){closed=true;clear();},
  };
}

// Final, distinct operator speech can interrupt playback. Interim guesses and short
// echo fragments cannot. This is a conservative browser-STT gate, not acoustic AEC.
function isPlaybackStopCommand(spoken) {
  return /^(?:stopp|stop|vanta|v\u00e4nta|paus|pause|tyst|avbryt|interrupt)(?: aura)?$/.test(spoken);
}
export function acceptDuringPlayback(text, playback, final) {
  if(!playback)return true;
  if(!final)return false;
  const spoken=normalizeSpeech(text),output=normalizeSpeech(playback);
  if(!spoken)return false;
  const words=spoken.split(' ');
  if((' '+output+' ').includes(' '+spoken+' '))return false;
  if(isPlaybackStopCommand(spoken))return true;
  if(words.length<3)return false;
  const known=new Set(output.split(' '));
  return words.filter(w=>w.length>=3&&!known.has(w)).length>=2;
}

// Aggregate finalized segments across recognition restarts. A browser end event
// is not an operator turn boundary. Incomplete text stays a draft, never a command.
export function createConversationSpeech({onStart,onText,onSubmit,onPlaybackInterrupt=()=>{},delay=2300,schedule=setTimeout,unschedule=clearTimeout}){
  let finalText=[],draft='',timer=null,active=false,closed=false,speaking=false;
  const clear=()=>{if(timer!==null)unschedule(timer);timer=null;};
  const text=()=>[...finalText,draft].filter(Boolean).join(' ');
  const submit=()=>{clear();if(closed||speaking||draft||!finalText.length)return;const value=finalText.join(' ');finalText=[];active=false;onSubmit(value);};
  const arm=()=>{clear();if(!closed&&!speaking&&!draft&&finalText.length)timer=schedule(submit,delay);};
  return {
    result(value,{final=false,playback='',playbackActive=false}={}){
      if(closed)return false;
      const next=String(value||'').trim();
      if(!next||!acceptDuringPlayback(next,playback,final))return false;
      // Only an accepted final transcript can interrupt active playback. An isolated
      // stop command controls local audio, not the mission or chat execution engine.
      if(final&&playbackActive){
        const stopOnly=!active&&isPlaybackStopCommand(normalizeSpeech(next));
        onPlaybackInterrupt({stopOnly});
        if(stopOnly)return true;
      }
      if(!active){active=true;onStart();}
      clear();
      if(final){finalText.push(next);draft='';}else draft=next;
      onText(text());if(final)arm();return true;
    },
    speechStart(){if(closed)return;speaking=true;clear();},
    speechEnd(){if(closed)return;speaking=false;arm();},
    sessionEnded(){if(closed)return;speaking=false;arm();},
    cancel(){closed=true;clear();finalText=[];draft='';active=false;},
    get active(){return active;},
    get hasDraft(){return Boolean(draft);}
  };
}
