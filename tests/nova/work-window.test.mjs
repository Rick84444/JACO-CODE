import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { createWorkWindow, workWindowEnabled, plainText, VIEWER, OPENER } from '../../runtime/src/server/connected/workWindow.mjs';

const windows = process.platform === 'win32';
function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco work ')), bus = new DurableMissionBus(root), opened = [];
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const clock = { at: Date.now() };
  const window = createWorkWindow({ bus, dir: path.join(root, 'Räksmörgås & co'), enabled: true, language: () => 'sv', now: () => clock.at,
    spawnImpl: (file, args, how) => { opened.push({ file, args, how }); return { on() {}, unref() {} }; }, ...options });
  const rows = (n = -1) => fs.readFileSync(opened.at(n).args.at(-2), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { root, bus, window, opened, rows, clock };
}

test('only the full JACO on Windows opens the window, and it can be switched off', () => {
  assert.equal(workWindowEnabled({ JACO_START_MODE: 'production' }, 'win32'), true);
  assert.equal(workWindowEnabled({ JACO_START_MODE: 'production', JACO_VISIBLE_WORK: '0' }, 'win32'), false);
  assert.equal(workWindowEnabled({}, 'win32'), false);
  assert.equal(workWindowEnabled({ JACO_START_MODE: 'production' }, 'linux'), false);
});

test('a tool is shown before it runs, then its output and outcome, and the caller gets the same result or error', async t => {
  const { window, rows, opened } = setup(t);
  let seen;
  const result = { status: 'DONE', output: 'rad 1\r\nrad 2', exitCode: 0 };
  assert.equal(await window.during('ChatGPT', 'exec', 'powershell: Get-Date', async () => { seen = rows().map(r => r.t); return result; }), result);
  assert.ok(seen.includes('exec powershell: Get-Date'), 'visible while it runs');
  assert.deepEqual(rows().slice(-4), [{ k: 'cmd', p: 'ChatGPT > ', t: 'exec powershell: Get-Date' }, { k: 'out', t: '  rad 1' }, { k: 'out', t: '  rad 2' }, { k: 'ok', end: true, t: '  = exec: klart (exit 0)' }]);
  await assert.rejects(window.during('Claude', 'write', 'a.txt', async () => { throw new Error('MANDATE_REQUIRED'); }), /MANDATE_REQUIRED/);
  assert.deepEqual(rows().slice(-2).map(r => r.t), ['  MANDATE_REQUIRED', '  = write: misslyckades']);
  await window.during('Claude', 'write', 'a.txt', async () => ({ status: 'PENDING_APPROVAL' }));
  assert.match(rows().at(-1).t, /väntar på ditt godkännande/);
  assert.equal(opened.length, 1, 'one window for all of it');
  assert.equal(opened[0].how.windowsHide, true);
});

test('what a program prints is shown line by line while it runs, and not again at the end', async t => {
  const { window, rows } = setup(t);
  const texts = () => rows().filter(r => r.k === 'out').map(r => r.t);
  await window.during('Claude', 'exec', 'node', async print => {
    print(Buffer.from('ett\ntv')); assert.deepEqual(texts(), ['  ett']);
    const bytes = Buffer.from('å\n'); print(bytes.subarray(0, 1)); print(bytes.subarray(1)); assert.deepEqual(texts(), ['  ett', '  två']);
    print('-----BEGIN ' + 'PRIVATE KEY-----\nabc123\n'); assert.equal(texts().length, 2, 'a key waits for its last line');
    print('def\n-----END ' + 'PRIVATE KEY-----\nsist');
    return { output: 'ett\ntvå\nsist', exitCode: 0 };
  });
  assert.deepEqual(texts(), ['  ett', '  två', '  [secret]', '  sist']);
  assert.doesNotMatch(JSON.stringify(rows()), /abc123|def/);
  await window.during('Claude', 'exec', 'node', async print => { print('x\n'.repeat(1000)); return {}; });
  assert.equal(texts().length, 404);
  assert.match(rows().at(-2).t, /600 rader till/);
});

test('every mission tool is shown from its event, with Aura\u2019s words and the proof', t => {
  const { window, bus, rows, opened } = setup(t);
  const mission = bus.createMission({ goal: 'x' }).id;
  window.start(); window.stop();
  for (const [type, data] of [['shell', { command: 'dir' }], ['repo-edit', { path: 'a.txt' }], ['mouse-click', {}], ['web-fetch', { url: 'https://example.com/x' }]]) {
    bus.event('NOVA_ACTION_STARTED', { missionId: mission, payload: { say: 'Jag kör ' + type, action: { type, data } } });
    bus.event('NOVA_ACTION_RESULT', { missionId: mission, payload: { type, ok: true, verified: type !== 'mouse-click', result: { output: 'ut ' + type } } });
  }
  window.look();
  const text = rows().map(r => r.t).join('\n');
  for (const part of ['Aura: Jag kör shell', 'shell dir', 'ut shell', 'repo-edit a.txt', 'web-fetch example.com', '= shell: klart och kontrollerat', '= mouse-click: klart, men inte kontrollerat']) assert.ok(text.includes(part), part);
  assert.equal(rows().filter(r => r.k === 'cmd').length, rows().filter(r => r.end).length);
  window.look();
  assert.equal(opened.length, 1);
});

test('text can neither steer the terminal nor show a key', async t => {
  assert.equal(plainText('a\x1b]0;evil\x07b\x1b[2Jc\u202Ed\x07\x08'), 'abcd');
  const { window, rows } = setup(t);
  await window.during('chat', 'exec', 'node: "\x1b[2J' + 'ghp_' + 'a'.repeat(36), async () => ({ output: 'OPENAI_API_KEY=sk-' + 'b'.repeat(40) + '\n' + 'x\n'.repeat(100) }));
  const raw = JSON.stringify(rows());
  assert.doesNotMatch(raw, /ghp_a|sk-b|\\u001b/);
  assert.match(raw, /rader till visas inte/);
});

test('a window the person closed stays closed for a while, one that finished opens again', async t => {
  const { window, opened, clock } = setup(t);
  const run = () => window.during('chat', 'read', 'a', async () => ({}));
  await run();
  const feed = opened[0].args.at(-2);
  fs.writeFileSync(feed + '.closed', '1');
  await run();
  assert.equal(opened.length, 2, 'finished by itself: the next tool opens a new one');
  const second = opened[1].args.at(-2);
  fs.writeFileSync(second + '.alive', '1');
  clock.at = Date.now() + 60_000;
  await run();
  assert.equal(opened.length, 2, 'the beat stopped: the person closed it');
  assert.equal(fs.existsSync(second), false, 'nothing is left on disk');
  clock.at += 16 * 60_000;
  await run();
  assert.equal(opened.length, 3);
});

test('a window that cannot open never stops the work', async t => {
  const { window } = setup(t, { spawnImpl: () => { throw new Error('no desktop'); } });
  assert.deepEqual(await window.during('chat', 'read', 'a', async () => ({ ok: 1 })), { ok: 1 });
});

test('the viewer only reads, and opens without taking the keyboard', () => {
  assert.match(VIEWER + OPENER, /^[\x00-\x7f]*$/);
  assert.doesNotMatch(VIEWER, /Read-Host|ReadKey|Invoke-Expression|\biex\b|Start-Process|ReadLine\(\)\s*\|/);
  assert.match(OPENER, /, 0, False/, 'the PowerShell host never shows');
  assert.doesNotMatch(VIEWER, /RawUI|Clear-Host|Write-Host|ForegroundColor/, 'no raw console colours');
  assert.match(VIEWER, /RichTextBox/); assert.match(VIEWER, /ReadOnly = \$true/);
  assert.match(VIEWER, /ShowWindow\(\$form\.Handle, 4\)/, 'shows without taking focus');
  assert.match(VIEWER, /#000000/, 'black terminal');
  assert.match(VIEWER, /jaco-logo\.png/);
  assert.match(VIEWER, /PictureBox/);
});

test('the glass window reads the feed and closes by itself', { skip: !windows }, t => {
  const { root } = setup(t);
  const script = path.join(root, 'show-work.ps1'), feed = path.join(root, 'feed å.jsonl');
  fs.writeFileSync(script, VIEWER);
  fs.writeFileSync(feed, [{ k: 'title', t: 'x' }, { k: 'cmd', p: 'aura > ', t: 'shell dir' }, { k: 'out', t: '  Räksmörgås $(1+1) `n' }, { k: 'ok', end: true, t: '  = klart' }].map(r => JSON.stringify(r) + '\n').join(''));
  const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Feed', feed, '-Owner', String(process.pid), '-Linger', '1'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '', 'nothing is printed to a console');
  assert.deepEqual([fs.existsSync(feed), fs.existsSync(feed + '.alive'), fs.existsSync(feed + '.closed')], [false, false, true]);
});

test('the real window opens on Windows, reads everything and closes', { skip: !windows, timeout: 90_000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco work real ')), bus = new DurableMissionBus(root), dir = path.join(root, 'fönster');
  t.after(() => { bus.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const window = createWorkWindow({ bus, dir, enabled: true });
  const until = async (check, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
  const files = end => fs.existsSync(dir) && fs.readdirSync(dir).some(name => name.endsWith(end));
  await window.during('test', 'exec', 'powershell: Get-Date', async () => { assert.ok(await until(() => files('.alive'), 40_000), 'the window did not start'); return { status: 'DONE', output: 'x', exitCode: 0 }; });
  assert.ok(await until(() => files('.closed'), 30_000), 'the window did not close');
  // It says that it is closed first, so that no row is written to it any more, and removes its feed right after.
  assert.ok(await until(() => !files('.jsonl'), 10_000), 'the window left its feed behind');
});


test('real process output and command targets are displayed with known credentials masked', async t=>{
  const {window,rows}=setup(t,{secrets:()=>['private-fixture-token-39']});
  const result={output:'private-fixture-token-39',exitCode:0};
  assert.equal(await window.during('chat','exec','print private-fixture-token-39',async print=>{
    print('private-fixture-');print('token-39\n');return result;
  }),result,'the display never changes the receipt');
  assert.doesNotMatch(JSON.stringify(rows()),/private-fixture-token-39/);
  assert.match(JSON.stringify(rows()),/\[secret\]/);
});
