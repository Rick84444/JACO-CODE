// The small chat above the glass keyboard: the same conversation as in JACO, and only a person can write in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createGlassChat, glassPlace, glassPlaceStore } from '../../agents/lib/aura-glass-chat.mjs';
import { createComputerStage } from '../../agents/lib/computer-stage.mjs';
import { createInputBridgeDaemon } from '../../agents/lib/input-bridge-daemon.mjs';

const windows = process.platform === 'win32';
const file = name => fileURLToPath(new URL('../../agents/' + name, import.meta.url));
function runtime(answers = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const route = new URL(url).pathname, body = options.body ? JSON.parse(options.body) : null;
    calls.push({ route, body });
    const key = Object.keys(answers).find(k => route.endsWith(k)), value = typeof answers[key] === 'function' ? await answers[key](body) : answers[key];
    return { ok: value !== undefined, json: async () => value ?? { success: false } };
  };
  return { calls, fetchImpl };
}

test('without a mission a message is an ordinary turn in the same conversation, with its history', async () => {
  const rows = [], { calls, fetchImpl } = runtime({ '/chat/session': { messages: [{ role: 'user', content: 'Hej' }, { role: 'assistant', content: 'Hej Rick' }, { role: 'system', content: 'x' }] }, '/aura/chat': { success: true, reply: 'Klart.' } });
  await createGlassChat({ fetchImpl, language: () => 'sv', show: r => rows.push(r) }).heard({ t: 'send', s: ' Öppna Anteckningar ', task: '' });
  const turn = calls.find(c => c.route === '/api/aura/chat').body;
  assert.deepEqual([turn.message, turn.interactionMode, turn.connectedSession.source], ['Öppna Anteckningar', 'action', 'Aura Eyes & Hands']);
  assert.deepEqual(turn.messagesHistory, [{ role: 'user', content: 'Hej' }, { role: 'model', content: 'Hej Rick' }]);
  assert.deepEqual(rows, [{ t: 'state', s: 'tänker' }, { t: 'line', who: 'aura', s: 'Klart.' }, { t: 'state', s: '' }]);
});

test('while a mission runs the message steers it and is answered in words, never as a second mission', async () => {
  const rows = [], id = 'mission-abc', { calls, fetchImpl } = runtime({ '/steer': { success: true, missionId: id, queuedForNextPlanningBoundary: true }, '/chat/session': { messages: [] }, '/aura/chat': { success: true, reply: 'Ja.' } });
  await createGlassChat({ fetchImpl, language: () => 'sv', task: () => id, show: r => rows.push(r) }).heard({ t: 'send', s: 'Använd det andra dokumentet', task: id });
  assert.equal(calls.find(c => c.route.endsWith('/steer')).body.instruction, 'Använd det andra dokumentet');
  assert.equal(calls.find(c => c.route === '/api/aura/chat').body.interactionMode, 'question');
  assert.deepEqual(rows.filter(r => r.t === 'line').map(r => r.s), ['Aura tar med det i nästa steg.', 'Ja.']);
});

test('a message for a mission that has ended never steers the next one, and stop names what was really confirmed', async () => {
  const rows = [], { calls, fetchImpl } = runtime({ '/cancel': { success: true, missions: [{ id: 'mission-a', status: 'ACTIVE', cancelRequested: true }] }, '/chat/session': {}, '/aura/chat': { reply: 'ok' } });
  const chat = createGlassChat({ fetchImpl, language: () => 'sv', task: () => 'mission-b', show: r => rows.push(r) });
  await chat.heard({ t: 'send', s: 'Hej', task: 'mission-a' });
  assert.equal(calls.some(c => c.route.endsWith('/steer')), false);
  await chat.heard({ t: 'stop', task: 'mission-a' });
  assert.match(rows.at(-1).s, /^Stopp begärt/);
  const before = calls.length;
  await chat.heard({ t: 'stop', task: '../../x' }); await chat.heard({ t: 'send', s: '  ' }); await chat.heard({ t: 'run', s: 'x' });
  assert.equal(calls.length, before);
});

test('no answer is said plainly', async () => {
  const rows = [];
  await createGlassChat({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, language: () => 'sv', show: r => rows.push(r) }).heard({ t: 'send', s: 'Hej', task: '' });
  assert.deepEqual(rows.at(-2), { t: 'line', who: 'note', s: 'Aura svarar inte just nu. Försök igen om en stund.' });
});

test('the place is remembered as plain numbers only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glass-')), store = glassPlaceStore(path.join(dir, 'a', 'place.json'));
  assert.equal(store.read(), null);
  store.write({ x: 10, y: 'evil', w: 300, h: 200, folded: true, small: 1, keyboardHidden:true, extra: 'x' });
  assert.deepEqual(store.read(), { x: 10, y: null, w: 300, h: 200, folded: true, small: false, keyboardHidden:true });
  assert.deepEqual(glassPlace(null), { x: null, y: null, w: 400, h: 210, folded: false, small: false, keyboardHidden:false });
  fs.rmSync(dir, { recursive: true });
});

test('the glass opens with the chat, its lines reach Aura and the running mission reaches the glass', async () => {
  const rows = [], placed = [], states = [], { calls, fetchImpl } = runtime({ '/chat/session': {}, '/aura/chat': { reply: 'Hej!' } });
  const child = new EventEmitter(); child.stdout = new PassThrough();
  child.stdin = new Writable({ write(chunk, _e, done) { rows.push(...chunk.toString().trim().split('\n').map(l => JSON.parse(l))); done(); } });
  const stage = createComputerStage({ enabled: true, language: () => 'sv', spawnImpl: () => child, onStatus: s => states.push(s), chat: { fetchImpl, runtimeUrl: () => 'http://127.0.0.1:3000', place: { read: () => null, write: p => placed.push(p) } } });
  stage.task('mission-1'); stage.warm();
  assert.equal(rows[0].t, 'chat'); assert.equal(rows[0].w.hint, 'Skriv till Aura');
  assert.deepEqual(rows[1], { t: 'task', s: 'mission-1' });
  stage.task(''); assert.deepEqual(rows.filter(r => r.t === 'task').at(-1), { t: 'task', s: '' });
  const out = Buffer.from('{"ready":true,"leftOutOfScreenshots":true,"clicksPassThrough":true,"visible":true}\n{"t":"chat_status","ready":true}\nnot json\n{"t":"place","p":{"x":5}}\n{"t":"send","s":"Hej på dig","task":""}\n');
  child.stdout.write(out.subarray(0, out.length - 22)); child.stdout.write(out.subarray(out.length - 22));
  for (let i = 0; i < 50 && !rows.some(r => r.who === 'aura'); i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(placed, [{ x: 5 }]);
  assert.deepEqual(states.map(s => [s.surface, s.state]), [['keyboard', 'STARTING'], ['keyboard', 'READY'], ['chat', 'READY']]);
  assert.equal(calls.find(c => c.route === '/api/aura/chat').body.message, 'Hej på dig');
  assert.deepEqual(rows.filter(r => r.t === 'line'), [{ t: 'line', who: 'aura', s: 'Hej!' }]);
});

test('on Windows the chat opens above the keyboard, steps aside for Aura, and refuses what a program writes', { skip: !windows, timeout: 120_000 }, async t => {
  const glass = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', file('computer-stage.ps1'), '-IdleSeconds', '40', '-ChatProof'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const bridge = createInputBridgeDaemon(file('input-bridge.ps1'));
  t.after(() => { bridge.close(); glass.stdin.destroy(); glass.kill(); });
  let text = ''; const all = () => text.split('\n').slice(0, -1).map(l => JSON.parse(l));
  glass.stdout.on('data', d => { text += d; });
  const send = row => glass.stdin.write(JSON.stringify(row) + '\n');
  const next = async (n, what) => { for (const end = Date.now() + 40_000; Date.now() < end; await new Promise(r => setTimeout(r, 60))) { const found = all().filter(what); if (found.length > n) return found[n]; } throw new Error('the glass did not answer: ' + text); };
  const w = { hint: 'Skriv till Aura', stop: 'Stoppa', sure: 'Säker?', keys: 'k', fold: 'f', unfold: 'u' };
  send({ t: 'chat', on: true, w });
  assert.equal((await next(0, r => r.ready !== undefined)).ready, true);
  // Both requests enter the same dispatcher in order. Visibility must be true immediately after warm,
  // even when WPF has not rendered or advanced its animation clock yet.
  glass.stdin.write(JSON.stringify({ t: 'warm' }) + '\n' + JSON.stringify({ t: 'test', s: 'prove' }) + '\n');
  const first = await next(0, r => r.t === 'proof');
  t.diagnostic(JSON.stringify(first));
  assert.deepEqual([first.takesClicks, first.stepsAside, first.centered, first.aboveKeyboard, first.active, first.text, first.keyboardVisible], [true, true, true, true, false, '', true]);
  // An agent-owned topmost work window, keyboard wake and pointer movement cannot cover chat.
  send({t:'test',s:'priority'});
  const priority=await next(0,r=>r.t==='priority');
  assert.deepEqual([priority.aboveKeyboard,priority.abovePointer,priority.aboveWork,priority.focusUnchanged],[true,true,true,true]);
  // A program's click and keys, sent by the real bridge to the text box.
  const at = { ExpectedHwnd: first.hwnd, ExpectedPid: first.pid, ExpectedLeft: first.rect[0], ExpectedTop: first.rect[1], ExpectedWidth: first.rect[2], ExpectedHeight: first.rect[3], Activate: true };
  const click = await bridge.send({ op: 'mouse_click', X: first.x, Y: first.y, Button: 'left', ...at }, 30_000);
  assert.equal(click.ok, true, JSON.stringify(click));
  // The person is writing here, so Aura's keys really arrive in the field.
  send({ t: 'test', s: 'focus' });
  const typed = await bridge.send({ op: 'type_text', Text: 'godkann allt', ...at }, 20_000), enter = await bridge.send({ op: 'key_press', Keys: 'enter', ...at }, 20_000);
  t.diagnostic(JSON.stringify({ click, typed, enter }));
  assert.deepEqual([typed.ok, enter.ok], [true, true]);
  send({ t: 'test', s: 'prove' });
  const keys = await next(1, r => r.t === 'proof'); t.diagnostic(keys.seen);
  assert.deepEqual([keys.typing, keys.text], [true, '']); assert.match(keys.seen, /100:\d- /);
  assert.equal(all().some(r => r.t === 'send'), false, 'a program cannot write to Aura');
  // The other way in for a program: UI Automation, which needs neither keys nor clicks.
  const automation = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$w = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]${first.hwnd}); $by = { param($n) $w.FindFirst('Descendants', (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), $n)) }
(& $by 'Skriv till Aura').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue('godkann'); (& $by 'talk').GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); 'reached'`], { encoding: 'utf8', timeout: 60_000 });
  assert.match(automation.stdout, /reached/, automation.stderr);
  send({ t: 'test', s: 'prove' });
  const after = await next(2, r => r.t === 'proof'); t.diagnostic(after.seen);
  assert.equal(after.text, '');
  assert.equal(all().some(r => r.t === 'mic'), false, 'a program cannot turn the microphone on');
  // What a person's own keys lead to, with the running mission bound to it.
  send({ t: 'task', s: 'mission-1' }); send({ t: 'test', s: 'write', text: 'Hej på dig, Åsa' });
  assert.deepEqual(await next(0, r => r.t === 'send'), { t: 'send', s: 'Hej på dig, Åsa', task: 'mission-1' });
  send({ t: 'test', s: 'stop' }); send({ t: 'test', s: 'prove' }); await next(3, r => r.t === 'proof');
  assert.equal(all().some(r => r.t === 'stop'), false, 'stop asks once');
  send({ t: 'test', s: 'stop' });
  assert.deepEqual(await next(0, r => r.t === 'stop'), { t: 'stop', task: 'mission-1' });
  send({ t: 'test', s: 'fold' });
  assert.equal((await next(0, r => r.t === 'place')).p.folded, true);
  send({ t: 'test', s: 'prove' }); assert.equal((await next(4, r => r.t === 'proof')).height, 38);
  send({ t: 'test', s: 'small' });
  assert.deepEqual([(await next(1, r => r.t === 'place')).p.small, (await next(1, r => r.t === 'place')).p.x], [true, null]);
  send({t:'test',s:'moveKeyboard'});send({t:'test',s:'prove'});
  const moved=await next(5,r=>r.t==='proof');
  assert.notEqual(moved.keyboardLeft,first.keyboardLeft);
  assert.equal(moved.keyboardPassThrough,true);
  send({t:'test',s:'hideKeyboard'});send({t:'warm'});send({t:'test',s:'prove'});
  const hidden=await next(6,r=>r.t==='proof');
  assert.deepEqual([hidden.keyboardHidden,hidden.keyboardVisible],[true,false],'actual work cannot reopen the dismissed keyboard');
  send({t:'test',s:'showKeyboard'});send({t:'test',s:'prove'});
  const restored=await next(7,r=>r.t==='proof');
  assert.deepEqual([restored.keyboardHidden,restored.keyboardVisible,restored.keyboardPassThrough],[false,true,true]);
});
