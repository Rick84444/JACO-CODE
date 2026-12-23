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
  const ask = request => {
    const requestFile = path.join(dir, 'request.json');
    fs.writeFileSync(requestFile, JSON.stringify({ hwnd, allowedProcesses: ['powershell'], blockedProcesses: ['keepass'], secretFieldPattern: '(?i)password', ...request }));
    const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', bridge, '-RequestFile', requestFile], { encoding: 'utf8', timeout: 60_000 });
    return JSON.parse(out.stdout.trim().split('\n').at(-1));
  };
  const nodes = node => node ? [node, ...[].concat(node.children || []).flatMap(nodes)] : [];
  const seen = ask({ command: 'observe', maxDepth: 5, maxNodes: 200 }).data, find = name => nodes(seen.root).find(n => n.name === name);
  t.diagnostic(`observed: ${JSON.stringify(seen).slice(0, 3000)}`);
  const probe = path.join(dir, 'probe.ps1');
  fs.writeFileSync(probe, `
Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes
$ErrorActionPreference='Continue'
function Look($tag) { try { $w=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${hwnd}); $all=$w.FindAll('Descendants',[System.Windows.Automation.Condition]::TrueCondition); foreach($e in $all){ "observed: $tag $($e.Current.ControlType.ProgrammaticName) [$($e.Current.Name)] pw=$($e.Current.IsPassword) n=$(@($e.GetSupportedPatterns()).Count)" } } catch { "observed: $tag ERR $_" } }
if ($args[0] -eq 'a') { Look 'plain' }
if ($args[0] -eq 'b') { try { $a=[Reflection.Assembly]::Load('UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35'); "observed: loaded $($a.FullName)"; [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($a.GetName()) } catch { "observed: REGERR $($_.Exception.ToString())" }; Look 'reg' }
if ($args[0] -eq 'c') { try { $a=[Reflection.Assembly]::Load('UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35'); $t=$a.GetType('UIAutomationClientsideProviders.UIAutomationClientSideProviders'); $f=$t.GetField('ClientSideProviderDescriptionTable'); $table=$f.GetValue($null); "observed: table $($table.Length)"; [System.Windows.Automation.ClientSettings]::RegisterClientSideProviders($table) } catch { "observed: TABERR $($_.Exception.ToString())" }; Look 'table' }
if ($args[0] -eq 'd') { Look 'first'; try { $a=[Reflection.Assembly]::Load('UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35'); $t=$a.GetType('UIAutomationClientsideProviders.UIAutomationClientSideProviders'); [System.Windows.Automation.ClientSettings]::RegisterClientSideProviders($t.GetField('ClientSideProviderDescriptionTable').GetValue($null)) } catch { "observed: E $_" }; Look 'after' }
`);
  for (const mode of ['a', 'b', 'c', 'd']) for (const line of spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probe, mode], { encoding: 'utf8' }).stdout.split(/\r?\n/)) if (line) t.diagnostic(line.startsWith('observed') ? line : 'observed: ' + line);
  assert.ok(find('Open') && find('Field two'), 'the test window is not readable, so nothing below would prove anything');
  assert.equal(seen.truncated, false); assert.equal(seen.passwordPresent, true);
  assert.equal(ask({ command: 'observe', maxDepth: 0, maxNodes: 200 }).data.truncated, true, 'a tree that was cut says so');
  const listed = ask({ command: 'windows' }).data, own = listed.stack.find(w => w.hwnd === hwnd);
  assert.ok(own?.rect.width > 300, JSON.stringify(listed).slice(0, 1500));
  const expected = { title: seen.window.name, processId: seen.window.processId };

  await t.test('control: the named button is pressed', async () => {
    const answer = ask({ command: 'invoke', selector: { name: 'Open', controlType: 'Button' }, expected });
    assert.equal(answer.ok, true, JSON.stringify(answer)); await wait(300); assert.deepEqual(pressed(), ['Open']);
  });
  await t.test('a button whose name only contains the wanted name is not pressed', async () => {
    const answer = ask({ command: 'invoke', selector: { name: 'Save', controlType: 'Button' } });
    await wait(300); assert.equal(answer.ok, false, 'pressed "Save as" when asked for "Save"'); assert.deepEqual(pressed(), ['Open']);
  });
  await t.test('a password box without a telling name is redacted and never typed in', async () => {
    const field = find('Field two'); assert.equal(field.isPassword, true); assert.ok(!JSON.stringify(seen).includes('topsecret'));
    assert.match(String(ask({ command: 'set_value', selector: { name: 'Field two', controlType: 'Edit' }, text: 'x' }).refusal), /password/);
    assert.equal(state().hidden, 'topsecret');
  });
  await t.test('control: the field is typed in when nothing changed', async () => {
    const answer = ask({ command: 'set_value', selector: { name: 'Body', controlType: 'Edit' }, text: 'mine', expected: { ...expected, value: 'old' } });
    assert.equal(answer.ok, true, JSON.stringify(answer)); assert.equal(answer.data.readBack, true); await until(s => s.body === 'mine');
  });
  await t.test('a field that someone else changed is left alone', async () => {
    await change('Doc A', 'theirs');
    assert.equal(ask({ command: 'set_value', selector: { name: 'Body', controlType: 'Edit' }, text: 'x', expected: { ...expected, value: 'mine' } }).refusal, 'DESKTOP_TRACTION_VALUE_CHANGED');
    await wait(300); assert.equal(state().body, 'theirs');
  });
  await t.test('another document in the same window stops the press', async () => {
    await change('Doc B', 'theirs');
    assert.equal(ask({ command: 'invoke', selector: { name: 'Send', controlType: 'Button' }, expected }).refusal, 'DESKTOP_TRACTION_WINDOW_CHANGED');
    await wait(300); assert.deepEqual(pressed(), ['Open']);
  });
});
