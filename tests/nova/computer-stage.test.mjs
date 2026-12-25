// The glass keyboard shows what JACO pressed on this computer, only that, and never gets in the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInputBridgeDaemon } from '../../agents/lib/input-bridge-daemon.mjs';
import { createComputerStage, computerStageEnabled } from '../../agents/lib/computer-stage.mjs';

const windows = process.platform === 'win32';
const file = name => fileURLToPath(new URL('../../agents/' + name, import.meta.url));
const bridgeSource = fs.readFileSync(file('input-bridge.ps1'), 'utf8').replace(/\r\n/g, '\n');
const stageSource = fs.readFileSync(file('computer-stage.ps1'), 'utf8');

function glass(options = {}) {
  const started = [], rows = [];
  const spawnImpl = (...args) => {
    const c = new EventEmitter(); c.stdout = new PassThrough();
    c.stdin = new Writable({ write(chunk, _e, done) { rows.push(...chunk.toString().trim().split('\n').map(line => JSON.parse(line))); done(); } });
    started.push({ args, c });
    return c;
  };
  return { stage: createComputerStage({ enabled: true, language: () => 'sv', spawnImpl, ...options }), started, rows };
}
function worker(handler) {
  const c = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.kill = () => { c.emit('exit'); return true; };
  c.stdin = new Writable({ write(chunk, _e, done) { handler(JSON.parse(chunk.toString()), c); done(); } });
  return c;
}

test('only the full JACO on Windows shows the glass, and it can be switched off', () => {
  assert.equal(computerStageEnabled({ JACO_START_MODE: 'production' }, 'win32'), true);
  assert.equal(computerStageEnabled({ JACO_START_MODE: 'production', JACO_GLASS_KEYBOARD: '0' }, 'win32'), false);
  assert.equal(computerStageEnabled({}, 'win32'), false);
  assert.equal(computerStageEnabled({ JACO_START_MODE: 'production' }, 'linux'), false);
});

test('keys, characters and clicks become rows with plain words', () => {
  const { stage, rows, started } = glass();
  stage.show({ kind: 'keys', values: [17, 83] });
  stage.show({ kind: 'char', values: [97] });
  stage.show({ kind: 'char', values: [229] });
  stage.show({ kind: 'click', values: [10, 20, 1] });
  assert.deepEqual(rows, [{ t: 'say', s: 'Aura trycker Ctrl + S' }, { t: 'keys', v: [17, 83] }, { t: 'say', s: 'Aura skriver' }, { t: 'char', v: [97] }, { t: 'char', v: [229] },
    { t: 'say', s: 'Aura högerklickar' }, { t: 'click', v: [10, 20, 1] }]);
  assert.equal(started.length, 1);
  assert.equal(started[0].args[2].windowsHide, true);
});

test('a program that did the step itself lights no key', () => {
  const { stage, rows } = glass();
  stage.did('invoke', { name: 'Spara\u202E', rect: { x: 100, y: 80, width: 90, height: 34 } });
  stage.did('focus', {});
  assert.deepEqual(rows, [{ t: 'say', s: 'Aura trycker på ”Spara”' }, { t: 'mark', v: [145, 97] }]);
});

test('a glass that cannot open never disturbs the work, and is not tried forever', () => {
  let tries = 0;
  const broken = createComputerStage({ enabled: true, spawnImpl: () => { tries++; throw new Error('no desktop'); } });
  broken.show({ kind: 'char', values: [97] }); broken.warm();
  assert.equal(tries, 1);
  const { stage, started } = glass();
  stage.warm(); started[0].c.emit('exit', 0);
  stage.warm(); assert.equal(started.length, 2, 'it rested and comes back');
  started[1].c.emit('exit', 3);
  stage.warm(); assert.equal(started.length, 2, 'this Windows cannot keep it out of the way');
});

test('stage readiness distinguishes guard refusal, normal idle and spawn failures without exposing text', () => {
  const states = [];
  const { stage, started } = glass({ onStatus: s => states.push(s) });
  stage.warm();
  const first = started[0].c;
  first.stdout.write('{"ready":true,"leftOutOfScreenshots":true,"clicksPassThrough":true,"visible":true}\n');
  first.emit('exit', 0);
  stage.warm();
  started[1].c.stdout.write('{"ready":false,"leftOutOfScreenshots":false,"clicksPassThrough":true,"visible":true,"secret":"ignored"}\n');
  started[1].c.emit('exit', 3);
  assert.deepEqual(states.map(s => [s.surface, s.state, s.reason]), [
    ['keyboard', 'STARTING', undefined], ['keyboard', 'READY', undefined],
    ['keyboard', 'IDLE', undefined], ['keyboard', 'STARTING', undefined],
    ['keyboard', 'UNAVAILABLE', 'GLASS_PROTECTION_NOT_READY'],
  ]);
  assert.equal(states.at(-1).leftOutOfScreenshots, false);
  assert.equal(JSON.stringify(states).includes('secret'), false);
  const broken = createComputerStage({ enabled: true, spawnImpl: () => { throw Error('private data'); }, onStatus: s => states.push(s) });
  broken.warm();
  assert.deepEqual(states.at(-1), { surface: 'keyboard', state: 'UNAVAILABLE', reason: 'GLASS_SPAWN_FAILED' });
  assert.equal(JSON.stringify(states).includes('private data'), false);
});

test('a desktop warm reveals the keyboard without fabricated keys', () => {
  assert.match(stageSource, /if \(kind == "warm"\) \{ Wake\(true\); return; \}/);
  assert.match(stageSource, /if \(immediately\) \{[\s\S]*?Panel\.BeginAnimation\(UIElement\.OpacityProperty, null\);\s*Panel\.Opacity = 1;/);
  assert.match(stageSource, /quiet\.Stop\(\); quiet\.Start\(\); idle\.Stop\(\); idle\.Start\(\);/);
  const agentSource = fs.readFileSync(file('hands-off-agent.mjs'), 'utf8');
  assert.match(agentSource, /if \(phase === 'DESKTOP' && computerStage\.enabled\) computerStage\.warm\(\);/);
});

test('revealing glass never relaxes privacy or source-of-input guards', () => {
  assert.match(stageSource, /Ready = unseen && through && visible;/);
  assert.match(stageSource, /if \(!Ready\) return 3;/);
  assert.match(stageSource, /if \(!Native\.Chat\(handle\)\) \{\s*window\.Hide\(\); ComponentDispatcher\.ThreadFilterMessage -= Hand; return false;/);
  assert.match(stageSource, /public static bool Sent\(\) \{ return Origin\(\) == 2 \|\| \(GetMessageExtraInfo\(\)\.ToInt64\(\) & 0xFFFFFFFF\) == 0x4A41434F; \}/);
  assert.match(stageSource, /if \(sent\) handled = true; else handAt = Math\.Max/);
  assert.match(stageSource, /if \(!own && !ByHand\(\)\)/);
  assert.match(stageSource, /b\.Click \+= \(s, e\) => \{ if \(ByHand\(\)\) press\(\); \};/);
});

test('what the bridge shows never settles a request and never counts as proof', async () => {
  const seen = [];
  const bridge = createInputBridgeDaemon('fixture', { platform: 'win32', onStage: e => { seen.push(e); throw new Error('display failed'); }, spawnImpl: () => worker((r, c) => {
    c.stdout.write(JSON.stringify({ reqId: r.reqId, stage: 'char', v: [97] }) + '\n');
    setTimeout(() => c.stdout.write(JSON.stringify({ reqId: r.reqId, ok: false, verified: false, outcomeUnknown: true, error: 'X' }) + '\n'), 20);
  }) });
  try {
    const result = await bridge.send({ op: 'type_text', Stage: true });
    assert.deepEqual([result.ok, result.verified, result.outcomeUnknown], [false, false, true]);
    assert.deepEqual(seen, [{ kind: 'char', values: [97] }]);
  } finally { bridge.close(); }
  // Without a listener the same line is still a protocol fault.
  const strict = createInputBridgeDaemon('fixture', { platform: 'win32', spawnImpl: () => worker((r, c) => c.stdout.write(JSON.stringify({ reqId: r.reqId, stage: 'char', v: [97] }) + '\n')) });
  assert.equal((await strict.send({ op: 'type_text', Stage: true })).error, 'BRIDGE_INVALID_RESPONSE');
});

test('every field the bridge accepts reaches the action', () => {
  // -Activate was accepted but not a parameter of the action, so a window behind another was never brought forward (2026-12-23).
  const allowed = [...bridgeSource.match(/\$allowed=@\(([^)]*)\)/)[1].matchAll(/'(\w+)'/g)].map(m => m[1]);
  const start = bridgeSource.indexOf('function Invoke-BridgeRequest {');
  const params = bridgeSource.slice(start, bridgeSource.indexOf('\n)\n', start));
  for (const name of allowed) assert.match(params, new RegExp('\\$' + (name === 'Stage' ? 'StageId' : name) + '\\b'), name);
});

test('a key is shown after Windows accepted it, and a field that may be secret hides its characters', () => {
  const body = name => { const at = bridgeSource.indexOf(name); return bridgeSource.slice(at, bridgeSource.indexOf('\n  }\n', at)); };
  const typing = body('public static void TypeBatch');
  assert.ok(typing.indexOf('SendChecked(pair)') < typing.indexOf('Show("char"'));
  assert.match(typing, /if\(hidden\)Show\("hidden",""\);\s+else Show\("char"/);
  assert.match(typing, /pressed==null\?"":/, 'no key is reported for a character that was sent as text');
  const chord = body('public static void Chord');
  assert.ok(chord.indexOf('SendChecked(batch)') < chord.indexOf('Show("keys"'));
  assert.match(body('static bool Hidden()'), /SecretField==null\)return true[\s\S]*!look\.Wait\(700\)\|\|look\.Result[\s\S]*catch \{ return true; \}/);
});

test('the glass only shows: no input, no listening, no files', () => {
  assert.match(stageSource, /^[\x00-\x7f]*$/);
  assert.doesNotMatch(stageSource, /SendInput|keybd_event|mouse_event|SetCursorPos|SetWindowsHookEx|GetAsyncKeyState|GetKeyState|RegisterRawInput|Invoke-Expression|Start-Process/);
  assert.equal(stageSource.match(/File\.|WriteAll|Out-File|Set-Content/g).length, 1, 'only the review picture is written');
});

test('the keyboard stays centred at the bottom and can be made smaller', () => {
  assert.match(stageSource, /board\.Left = area\.Left \+ \(area\.Width - board\.Width\) \/ 2;/);
  assert.match(stageSource, /HorizontalAlignment = HorizontalAlignment\.Center, VerticalAlignment = VerticalAlignment\.Bottom/);
  assert.doesNotMatch(stageSource, /SkewTransform|RotateTransform/);
  assert.match(stageSource, /size\.ScaleX = size\.ScaleY = small \? 0\.6 : 1/);
});
const run = (args, options = {}) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', ...args], { encoding: 'utf8', timeout: 90_000, windowsHide: true, ...options });

test('Windows draws the glass keyboard', { skip: !windows }, () => {
  const png = process.env.JACO_STAGE_PICTURE || path.join(os.tmpdir(), `jaco-glass-${process.pid}.png`);
  const made = run([file('computer-stage.ps1'), '-Proof', png]);
  assert.equal(made.status, 0, made.stderr + made.stdout);
  assert.ok(fs.statSync(png).size > 10_000);
});

test('on Windows clicks pass through the glass and it is left out of screenshots', { skip: !windows }, () => {
  const shown = run([file('computer-stage.ps1'), '-IdleSeconds', '2'], { input: '{"t":"say","s":"Aura skriver"}\n{"t":"work","v":[1]}\n{"t":"work","v":[0]}\n{"t":"replay","s":"Hej @{\\n"}\n{"t":"char","v":[97]}\n{"t":"keys","v":[17,83]}\n{"t":"aim","v":[10,10,300,300]}\n{"t":"click","v":[300,300,0]}\n' });
  assert.equal(shown.status, 0, shown.stderr + shown.stdout);
  assert.deepEqual(JSON.parse(shown.stdout.trim()), { ready: true, leftOutOfScreenshots: true, clicksPassThrough: true, visible: true });
});

// A real window with one ordinary field and one password field, written to by the real bridge.
const FORM = `[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace JacoTest -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr LoadKeyboardLayout(string id, uint flags);'
$f = New-Object Windows.Forms.Form; $f.Text = 'JACO stage test'; $f.StartPosition = 'Manual'; $f.Left = 120; $f.Top = 90; $f.Width = 420; $f.Height = 220
$a = New-Object Windows.Forms.TextBox; $a.Left = 20; $a.Top = 20; $a.Width = 300
$b = New-Object Windows.Forms.TextBox; $b.Left = 20; $b.Top = 70; $b.Width = 300; $b.UseSystemPasswordChar = $true
$f.Controls.AddRange(@($a, $b))
$t = New-Object Windows.Forms.Timer; $t.Interval = 100
$t.Add_Tick({ if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'stop')) { $t.Stop(); [Console]::WriteLine((@{ a = $a.Text; b = $b.Text; down = $script:down } | ConvertTo-Json -Compress)); $f.Close() } })
$script:down = @(); $a.Add_KeyDown({ $script:down += [int]$_.KeyCode })
$f.Add_Shown({ $t.Start(); [void][JacoTest.Keys]::LoadKeyboardLayout('0000041D', 1); $f.Activate(); $p = $a.PointToScreen((New-Object Drawing.Point 10, 8))
  [Console]::WriteLine((@{ hwnd = [long]$f.Handle; pid = $PID; x = $f.Left; y = $f.Top; w = $f.Width; h = $f.Height; px = $p.X; py = $p.Y } | ConvertTo-Json -Compress)) })
[void]$f.ShowDialog()
`;
test('on Windows a real window gets the text while the glass gets the same keys, except in a password field', { skip: !windows, timeout: 120_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco stage ')), script = path.join(dir, 'form.ps1');
  fs.writeFileSync(script, FORM);
  const form = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const seen = [], bridge = createInputBridgeDaemon(file('input-bridge.ps1'), { onStage: e => seen.push(e) });
  t.after(() => { bridge.close(); form.kill(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  let text = '';
  form.stdout.on('data', d => { text += d; });
  const line = async n => { for (const end = Date.now() + 40_000; Date.now() < end;) { const all = text.split('\n').filter(l => l.trim()); if (all.length > n) return JSON.parse(all[n]); await new Promise(r => setTimeout(r, 100)); } throw new Error('the test window did not answer: ' + text); };
  const w = await line(0);
  const at = { ExpectedHwnd: w.hwnd, ExpectedPid: w.pid, ExpectedLeft: w.x, ExpectedTop: w.y, ExpectedWidth: w.w, ExpectedHeight: w.h, Activate: true, Stage: true };
  const ready = await bridge.send({ op: 'self_test', Stage: true }, 30_000);
  assert.deepEqual([ready.ok, ready.fieldReader], [true, 'READY']);
  const click = await bridge.send({ op: 'mouse_click', X: w.px, Y: w.py, Button: 'left', ...at }, 20_000);
  assert.equal(click.ok, true, JSON.stringify(click));
  assert.deepEqual([click.effect.clicked?.type, click.effect.keyboardIn?.type], ['Edit', 'Edit'], JSON.stringify(click));
  // Capital, Swedish letter, AltGr and a character no key makes.
  const Text = 'Hej då @ €→';
  const typed = await bridge.send({ op: 'type_text', Text, ...at }, 20_000);
  assert.equal(typed.ok, true, JSON.stringify(typed));
  assert.equal(seen.filter(e => e.kind === 'char').map(e => String.fromCharCode(e.values[0])).join(''), Text);
  const keysFor = c => seen.find(e => e.kind === 'char' && e.values[0] === c.charCodeAt(0)).values.slice(1);
  assert.deepEqual([keysFor('H'), keysFor('å'), keysFor('@'), keysFor('→')], [[0xA0, 72], [0xDD], [0xA5, 50], []]);
  t.diagnostic(JSON.stringify({ click: click.effect, typed: typed.effect, seen }));
  assert.doesNotMatch(JSON.stringify(typed), /Hej/, 'the receipt does not repeat what was typed');
  assert.deepEqual([typed.postconditionVerified, typed.effect.text, typed.effect.realKeys, typed.evidence], [true, 'PRESENT', Text.length - 1, 'text-read-back']);
  assert.deepEqual(seen.find(e => e.kind === 'aim').values.slice(2), [w.px, w.py]);
  assert.deepEqual(seen.find(e => e.kind === 'click').values, [w.px, w.py, 0]);
  // Someone takes the mouse while Aura is typing: she stops at once and does not claim to know the result.
  const take = spawn('powershell.exe', ['-NoProfile', '-Command', "Add-Type -Namespace T -Name M -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x, int y);'; [Console]::WriteLine('ready'); [void][Console]::ReadLine(); Start-Sleep -Milliseconds 600; [void][T.M]::SetCursorPos(420, 260)"], { stdio: ['pipe', 'pipe', 'ignore'] });
  await new Promise(resolve => take.stdout.once('data', resolve));
  const long = 'x'.repeat(80), count = seen.length;
  take.stdin.write('\n');
  const stopped = await bridge.send({ op: 'type_text', Text: long, ...at }, 20_000);
  assert.deepEqual([stopped.ok, stopped.error, stopped.outcomeUnknown], [false, 'OPERATOR_ACTIVE_AURA_YIELDED', true]);
  const got = seen.length - count;
  assert.ok(got > 0 && got < 80, 'typed ' + got);
  assert.equal((await bridge.send({ op: 'mouse_click', X: w.px, Y: w.py, Button: 'left', ...at }, 20_000)).ok, true);
  for (const Keys of ['end', ...Array(got).fill('backspace')]) assert.equal((await bridge.send({ op: 'key_press', Keys, ...at }, 20_000)).ok, true);
  assert.equal((await bridge.send({ op: 'key_press', Keys: 'tab', ...at }, 20_000)).ok, true);
  assert.deepEqual(seen.at(-1), { kind: 'keys', values: [9] });
  const before = seen.length;
  const secret = await bridge.send({ op: 'type_text', Text: 'hemligt', ...at }, 20_000);
  assert.deepEqual([secret.ok, secret.postconditionVerified, secret.effect.text], [true, false, 'SECRET_FIELD']);
  assert.deepEqual(seen.slice(before), Array.from({ length: 7 }, () => ({ kind: 'hidden', values: [] })));
  fs.writeFileSync(path.join(dir, 'stop'), '');
  const end = await line(1);
  assert.deepEqual([end.a, end.b], [Text, 'hemligt']);
  // The window itself saw the keys the glass showed (Windows reports left and right Shift, Ctrl and Alt under one name each).
  const plain = vk => ({ 0xA0: 16, 0xA5: 18 })[vk] ?? vk;
  const shown = seen.filter(e => ['char', 'keys'].includes(e.kind)).flatMap(e => e.kind === 'char' ? e.values.slice(1) : e.values).map(plain).filter(vk => vk !== 9);
  assert.deepEqual(end.down.filter(vk => ![9, 17, 231].includes(vk)), shown);
  t.diagnostic(`stopped after ${got} of 80 characters`);
});
