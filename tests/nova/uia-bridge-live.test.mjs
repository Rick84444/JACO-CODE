// The Windows bridge against a real window. Runs only on Windows; elsewhere it is skipped, not passed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const file = name => fileURLToPath(new URL(name, import.meta.url));
const bridge = file('../../runtime/scripts/windows/jaco-uia-bridge.ps1'), windowScript = file('../fixtures/uia-test-window.ps1');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('the bridge on a real window', { skip: process.platform !== 'win32' && 'needs Windows', timeout: 240_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-uia-live-'));
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', windowScript, '-Folder', dir], { stdio: 'ignore' });
  t.after(async () => { child.kill(); await wait(300); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')); } catch { return null; } };
  const until = async check => { for (let i = 0; i < 300; i++) { const s = state(); if (s && check(s)) return s; await wait(100); } throw new Error('the test window did not answer'); };
  const change = async (title, body) => { fs.writeFileSync(path.join(dir, 'command.tmp'), JSON.stringify({ title, body })); fs.renameSync(path.join(dir, 'command.tmp'), path.join(dir, 'command.json')); await until(s => s.title === title && s.body === body); };
  const pressed = () => { try { return fs.readFileSync(path.join(dir, 'pressed.log'), 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } };
  const { hwnd } = await until(s => s.hwnd);
  const ask = (request, script = bridge) => {
    const requestFile = path.join(dir, 'request.json');
    fs.writeFileSync(requestFile, JSON.stringify({ hwnd, allowedProcesses: ['powershell'], blockedProcesses: ['keepass'], secretFieldPattern: '(?i)password', ...request }));
    const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-RequestFile', requestFile], { encoding: 'utf8', timeout: 60_000 });
    return JSON.parse(out.stdout.trim().split('\n').at(-1));
  };
  const nodes = node => node ? [node, ...[].concat(node.children || []).flatMap(nodes)] : [];
  const seen = ask({ command: 'observe', maxDepth: 5, maxNodes: 200 }).data, find = name => nodes(seen.root).find(n => n.name === name);
  t.diagnostic(`observed: ${JSON.stringify(seen).slice(0, 3000)}`);
  assert.ok(find('Open') && find('Field two'), 'the test window is not readable, so nothing below would prove anything');
  assert.equal(seen.truncated, false); assert.equal(seen.passwordPresent, true);
  assert.equal(ask({ command: 'observe', maxDepth: 0, maxNodes: 200 }).data.truncated, true, 'a tree that was cut says so');
  const listed = ask({ command: 'windows' }).data, own = listed.stack.find(w => w.hwnd === hwnd);
  assert.ok(own?.rect.width > 300, JSON.stringify(listed).slice(0, 1500));
  const expected = { title: seen.window.name, processId: seen.window.processId };
  const w=seen.window;
  assert.ok(w.processBirth&&w.windowRuntimeId&&w.className&&w.rect,'real native observation has window incarnation');
  const incarnation={hwnd:w.hwnd,processId:w.processId,process:String(w.processName).toLowerCase().replace(/\.exe$/,''),title:w.name,
    processBirth:w.processBirth,windowRuntimeId:w.windowRuntimeId,className:w.className,rect:w.rect};
  await t.test('stale process birth or UIA runtime identity refuses before any button is pressed',()=>{
    for(const patch of [{processBirth:'2000-01-01T00:00:00.0000000Z'},{windowRuntimeId:'999,999'}]){
      const answer=ask({command:'invoke',selector:{name:'Open',controlType:'Button'},expected:{...expected,windowIncarnation:{...incarnation,...patch}}});
      assert.equal(answer.refusal,'DESKTOP_TRACTION_WINDOW_CHANGED',JSON.stringify(answer));assert.deepEqual(pressed(),[]);
    }
  });


  await t.test('control: the named button is pressed', async () => {
    const answer = ask({ command: 'invoke', selector: { name: 'Open', controlType: 'Button' }, expected:{...expected,windowIncarnation:incarnation} });
    assert.equal(answer.ok, true, JSON.stringify(answer)); await wait(300); assert.deepEqual(pressed(), ['Open']);
  });
  await t.test('a button whose name only contains the wanted name is not pressed', async () => {
    const answer = ask({ command: 'invoke', selector: { name: 'Save', controlType: 'Button' } });
    await wait(300); assert.equal(answer.ok, false, 'pressed "Save as" when asked for "Save"'); assert.deepEqual(pressed(), ['Open']);
  });
  await t.test('a password box without a telling name is redacted and never typed in', async () => {
    const field = find('Field two'); assert.equal(field.isPassword, true); assert.ok(!JSON.stringify(seen).includes('topsecret'));
    assert.match(String(ask({ command: 'set_value', selector: { name: 'Field two', controlType: 'Edit' }, text: 'x' }).refusal), /password/);
    assert.equal((await until(()=>true)).hidden, 'topsecret');
  });
  await t.test('control: the field is typed in when nothing changed', async () => {
    const answer = ask({ command: 'set_value', selector: { name: 'Body', controlType: 'Edit' }, text: 'mine', expected: { ...expected, value: 'old' } });
    assert.equal(answer.ok, true, JSON.stringify(answer)); assert.equal(answer.data.readBack, true); await until(s => s.body === 'mine');
  });
  await t.test('a field that someone else changed is left alone', async () => {
    await change('Doc A', 'theirs');
    assert.equal(ask({ command: 'set_value', selector: { name: 'Body', controlType: 'Edit' }, text: 'x', expected: { ...expected, value: 'mine' } }).refusal, 'DESKTOP_TRACTION_VALUE_CHANGED');
    await wait(300);
    // The timer rewrites state.json in place. Wait only for a readable snapshot, never for the expected value.
    assert.equal((await until(()=>true)).body, 'theirs');
  });
  await t.test('another document in the same window stops the press', async () => {
    await change('Doc B', 'theirs');
    assert.equal(ask({ command: 'invoke', selector: { name: 'Send', controlType: 'Button' }, expected }).refusal, 'DESKTOP_TRACTION_WINDOW_CHANGED');
    await wait(300); assert.deepEqual(pressed(), ['Open']);
  });
  // Negative control: the same window and requests against the faults these checks exist for.
  await t.test('this test notices the old faults', async () => {
    const source = fs.readFileSync(bridge, 'utf8'), broken = (name, from, to) => { assert.ok(source.includes(from)); const copy = path.join(dir, name); fs.writeFileSync(copy, source.replace(from, to)); return copy; };
    const wildcard = broken('wildcard.ps1', 'if (-not (Test-SameText -Left $name.Trim() -Right $wantedName.Trim())) { continue }', 'if ($name -notlike "*$wantedName*") { continue }');
    ask({ command: 'invoke', selector: { name: 'Save', controlType: 'Button' } }, wildcard); await wait(300);
    assert.deepEqual(pressed(), ['Open', 'Save as']);
    const unchecked = broken('unchecked.ps1', 'if ($mismatch) {', 'if ($false) {');
    ask({ command: 'invoke', selector: { name: 'Send', controlType: 'Button' }, expected }, unchecked); await wait(300);
    assert.deepEqual(pressed(), ['Open', 'Save as', 'Send']);
  });
});
