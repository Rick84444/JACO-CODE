// The glass keyboard and pointer a person sees while Aura uses this computer (operator 2026-12-23: "a small keyboard at
// the bottom, in crystal glass, where you see the keys being pressed"). This side turns what the input bridge reports into
// rows for agents/computer-stage.ps1. It shows only what Windows accepted, goes through a private pipe and is never stored,
// and nothing it does can change, delay or fail an action.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { createGlassChat, glassChatWords } from './aura-glass-chat.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'computer-stage.ps1');
const MAX_WAITING = 64 * 1024, MAX_FAILURES = 2;
const WORDS = {
  sv: { type: 'Aura skriver', press: 'Aura trycker', move: 'Aura flyttar musen', click: ['Aura klickar', 'Aura högerklickar', 'Aura klickar med mittknappen'], scroll: 'Aura rullar', hidden: 'Hemligt fält: tecknen visas inte',
    invoke: 'Aura trycker på', toggle: 'Aura växlar', select: 'Aura väljer', expand: 'Aura öppnar', collapse: 'Aura stänger', set_value: 'Aura fyller i', scrolled: 'Aura rullar i' },
  en: { type: 'Aura is typing', press: 'Aura presses', move: 'Aura moves the mouse', click: ['Aura clicks', 'Aura right-clicks', 'Aura clicks the middle button'], scroll: 'Aura scrolls', hidden: 'Secret field: characters are not shown',
    invoke: 'Aura presses', toggle: 'Aura switches', select: 'Aura selects', expand: 'Aura opens', collapse: 'Aura closes', set_value: 'Aura fills in', scrolled: 'Aura scrolls in' },
};
const KEY_NAMES = { 8: 'Backspace', 9: 'Tab', 13: 'Enter', 16: 'Shift', 17: 'Ctrl', 18: 'Alt', 27: 'Esc', 32: 'Space', 33: 'PgUp', 34: 'PgDn', 35: 'End', 36: 'Home', 37: '←', 38: '↑', 39: '→', 40: '↓', 46: 'Del', 91: 'Windows' };
const keyName = vk => KEY_NAMES[vk] || (vk >= 112 && vk <= 123 ? 'F' + (vk - 111) : /^[0-9A-Z]$/.test(String.fromCharCode(vk)) ? String.fromCharCode(vk) : '');

export const computerStageEnabled = (env = process.env, platform = process.platform) =>
  platform === 'win32' && env.JACO_GLASS_KEYBOARD !== '0' && (env.JACO_GLASS_KEYBOARD === '1' || env.JACO_START_MODE === 'production');

export function createComputerStage({ enabled = computerStageEnabled(), language = () => 'en', spawnImpl = spawn, script = SCRIPT, chat = null, onStatus = () => {} } = {}) {
  let child = null, failures = 0, said = '', task = '';
  // chat: { runtimeUrl, place: { read, write }, fetchImpl }. Without it the glass is only the keyboard and the pointer.
  const talk = chat && createGlassChat({ ...chat, language, task: () => task, show: value => { if (child) row(value); } });
  const words = () => WORDS[language() === 'sv' ? 'sv' : 'en'];
  // Surface only readiness metadata. No typed characters, stdout snippets or window contents in diagnostics.
  const report = status => { try { onStatus(status); } catch { /* a diagnostic must not fail the work */ } };
  function start() {
    if (child || !enabled || failures >= MAX_FAILURES) return child;
    try {
      const c = spawnImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      let readinessFailed = false;
      const gone = (failed, code) => {
        if (child !== c) return;
        child = null; said = ''; talk?.close(); if (failed) failures++;
        if (!readinessFailed) report(failed
          ? { surface: 'keyboard', state: 'UNAVAILABLE', reason: code === 3 ? 'GLASS_PROTECTION_NOT_READY' : 'GLASS_PROCESS_FAILED', exitCode: Number.isInteger(code) ? code : null }
          : { surface: 'keyboard', state: 'IDLE' });
      };
      // It leaves by itself when nothing happens (code 0). Code 3: this Windows cannot keep the glass out of the way.
      c.on('exit', code => { if (code === 3) failures = MAX_FAILURES; gone(code !== 0, code); });
      c.on('error', () => gone(true, null));
      c.stdin.on('error', () => {});
      child = c;
      report({ surface: 'keyboard', state: 'STARTING' });
      listen(c, () => { readinessFailed = true; });
      if (talk) {
        c.stdin.write(JSON.stringify({ t: 'chat', on: true, w: glassChatWords(language()), p: chat.place?.read?.() || undefined }) + '\n');
        c.stdin.write(JSON.stringify({ t: 'task', s: task }) + '\n'); talk.rest();
      }
    } catch { failures = MAX_FAILURES; report({ surface: 'keyboard', state: 'UNAVAILABLE', reason: 'GLASS_SPAWN_FAILED' }); }
    return child;
  }
  // The chat's own lines: what a person wrote, where they put it, and stop. Anything else is ignored.
  function listen(c, markReadinessFailed) {
    const text = new StringDecoder('utf8'); let rest = '';
    c.stdout?.on('data', chunk => {
      rest += text.write(chunk);
      for (let end; (end = rest.indexOf('\n')) >= 0;) {
        const line = rest.slice(0, end); rest = rest.slice(end + 1);
        let value; try { value = JSON.parse(line); } catch { continue; }
        if (child !== c) continue;
        if (value?.t === 'chat_status') {
          report({ surface: 'chat', state: value.ready === true ? 'READY' : 'UNAVAILABLE', ...(value.ready === true ? {} : { reason: 'GLASS_CHAT_NOT_READY' }) });
          continue;
        }
        if (typeof value?.ready === 'boolean') {
          const protection = { leftOutOfScreenshots: value.leftOutOfScreenshots === true, clicksPassThrough: value.clicksPassThrough === true, visible: value.visible === true };
          const ready = value.ready && Object.values(protection).every(Boolean);
          if (!ready) markReadinessFailed();
          report({ surface: 'keyboard', state: ready ? 'READY' : 'UNAVAILABLE', ...(ready ? {} : { reason: 'GLASS_PROTECTION_NOT_READY' }), ...protection });
          continue;
        }
        if (!talk) continue;
        if (value?.t === 'place') chat.place?.write?.(value.p);
        else Promise.resolve(talk.heard(value)).catch(() => {});
      }
      if (rest.length > MAX_WAITING) rest = '';
    });
    c.stdout?.on('error', () => {});
  }
  function row(value) {
    try {
      const c = start();
      if (!c || c.stdin.writableLength > MAX_WAITING) return;
      c.stdin.write(JSON.stringify(value) + '\n');
    } catch { /* the work matters more than the picture of it */ }
  }
  const say = text => { if (text !== said) { said = text; row({ t: 'say', s: text }); } };
  return {
    enabled,
    /** Authenticated Harness work is visible, but never invents keyboard input. */
    harnessActivity({tool,state,active,text}) {
      const labels={sv:{read:'l\u00e4ser fil',write:'skriver fil',edit:'redigerar fil',search:'s\u00f6ker',command:'k\u00f6r kommando',exec:'k\u00f6r kod',activate:'aktiverar',processes:'l\u00e4ser processer','kill-process':'stoppar process','screen-see':'observerar sk\u00e4rm','screen-act':'sk\u00e4rmsteg'},en:{read:'reading file',write:'writing file',edit:'editing file',search:'searching',command:'running command',exec:'executing code',activate:'activating',processes:'reading processes','kill-process':'stopping process','screen-see':'observing screen','screen-act':'screen step'}};
      const statuses={sv:{RUNNING:'arbetar',VERIFIED:'verifierat',DONE:'klart',FAILED:'misslyckat',UNKNOWN:'ok\u00e4nt resultat',WAITING:'v\u00e4ntar',REFUSED:'stoppat'},en:{RUNNING:'working',VERIFIED:'verified',DONE:'done',FAILED:'failed',UNKNOWN:'unknown outcome',WAITING:'waiting',REFUSED:'refused'}};
      const lang=language()==='sv'?'sv':'en',label=labels[lang][tool],status=statuses[lang][state];
      if(!Object.hasOwn(labels[lang],tool)||!Object.hasOwn(statuses[lang],state)||!label||!status)return;
      if(state==='RUNNING')row({t:'warm'});
      say('JACO Harness: '+label+' - '+status+(active>1?' ('+active+')':'')+(text?(lang==='sv'?' \u00b7 spelar upp texten':' \u00b7 replaying the text'):''));
      // The glow only says that work is running. No key press is reported.
      row({t:'work',v:[state==='RUNNING'||active>0?1:0]});
      // A playback of text that is already in the file.
      if(text)row({t:'replay',s:text});
    },
    /** Get it ready while Aura is still looking, so the first key is seen. */
    warm() { row({ t: 'warm' }); },
    /** One event from the input bridge, reported after Windows accepted it (the aim is reported before the click). */
    show({ kind, values = [] } = {}) {
      const v = values.filter(Number.isSafeInteger), w = words();
      if (kind === 'aim') say(w.move);
      else if (kind === 'click') say(w.click[v[2]] || w.click[0]);
      else if (kind === 'scroll') say(w.scroll);
      else if (kind === 'keys') say(`${w.press} ${v.map(keyName).filter(Boolean).join(' + ')}`);
      else if (kind === 'char') say(w.type);
      else if (kind === 'hidden') say(w.hidden);
      else return;
      // A character carries the keys that were really pressed for it, if any.
      row({ t: kind, v });
    },
    /** An action the program itself carried out (UI Automation). No key was pressed, so no key lights up. */
    did(type, element) {
      const word = words()[type === 'scroll' ? 'scrolled' : type];
      if (!word || type === 'press') return;
      const name = String(element?.name || '').replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 40), r = element?.rect;
      say(name ? `${word} ”${name}”` : word);
      if (r && [r.x, r.y, r.width, r.height].every(Number.isSafeInteger) && r.width > 0 && r.height > 0) row({ t: 'mark', v: [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)] });
    },
    /** The mission that runs now, so the chat can steer or stop it. Empty when none does. */
    task(id) { const next = id || ''; if (next === task) return; task = next; if (child && talk) { row({ t: 'task', s: task }); talk.rest(); } },
    close() { const c = child; child = null; talk?.close(); try { c?.stdin.end(); } catch { /* already gone */ } },
  };
}
