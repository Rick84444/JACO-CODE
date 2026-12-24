// See Aura's hands at work on this computer, in a practice window: she clicks, types with real keys, fills in a password
// field without showing it and presses a button. The same bridge and glass keyboard as in a mission, no model and no network.
// Nothing outside the practice window is touched: the bridge refuses input when another window is in front.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInputBridgeDaemon } from './lib/input-bridge-daemon.mjs';
import { createComputerStage } from './lib/computer-stage.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), sv = !process.argv.includes('--en'), slow = !process.argv.includes('--fast');
const L = (swedish, english) => (sv ? swedish : english), code = text => Buffer.from(text, 'utf8').toString('base64');
const wait = ms => new Promise(resolve => setTimeout(resolve, slow ? ms : 0));
const SENTENCE = L('Hej! Jag är Aura. Nu trycker jag på riktiga tangenter @ 100 %.', 'Hi! I am Aura. These are real key presses @ 100 %.');

export async function tryHands({ log = console.log } = {}) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_REQUIRED');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-try-hands-')), stop = path.join(dir, 'stop');
  const form = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'try-hands.ps1'), '-Stop', stop,
    '-Title', code(L('JACO: prova Aura Eyes & Hands', 'JACO: try Aura Eyes & Hands')), '-TextLabel', code(L('Här skriver Aura', 'Aura types here')),
    '-SecretLabel', code(L('Lösenord (påhittat, visas aldrig)', 'Password (made up, never shown)')), '-ButtonLabel', code(L('Klar', 'Done')), '-DoneLabel', code(L('Aura tryckte på knappen.', 'Aura pressed the button.'))],
  { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: false });
  const glass = createComputerStage({ enabled: true, language: () => (sv ? 'sv' : 'en') }), shown = [];
  const bridge = createInputBridgeDaemon(path.join(here, 'input-bridge.ps1'), { onStage: event => { shown.push(event.kind); glass.show(event); } });
  let out = '';
  form.stdout.on('data', data => { out += data; });
  const line = async n => { for (const end = Date.now() + 40_000; Date.now() < end;) { const rows = out.split('\n').filter(row => row.trim()); if (rows.length > n) return JSON.parse(rows[n]); await new Promise(r => setTimeout(r, 80)); } throw new Error('WINDOW_DID_NOT_ANSWER'); };
  const steps = [];
  try {
    glass.warm();
    const [w] = await Promise.all([line(0), bridge.send({ op: 'self_test', Stage: true }, 30_000)]);
    const target = { ExpectedHwnd: w.hwnd, ExpectedPid: w.pid, ExpectedLeft: w.x, ExpectedTop: w.y, ExpectedWidth: w.w, ExpectedHeight: w.h, Activate: true, Stage: true };
    const act = async (words, op, data) => {
      const result = await bridge.send({ op, ...data, ...target }, 30_000);
      steps.push({ op, ...result });
      log(`  ${result.ok ? 'ok ' : 'NEJ'}  ${words}${result.ok ? '' : ': ' + result.error}`);
      if (!result.ok) throw new Error(result.error);
      await wait(700);
      return result;
    };
    await wait(2500);
    await act(L('Klickar i fältet', 'Clicks the field'), 'mouse_click', { X: w.text[0], Y: w.text[1], Button: 'left' });
    const typed = await act(L('Skriver en mening', 'Types a sentence'), 'type_text', { Text: SENTENCE });
    await act(L('Klickar i lösenordsfältet', 'Clicks the password field'), 'mouse_click', { X: w.secret[0], Y: w.secret[1], Button: 'left' });
    const secret = await act(L('Skriver ett påhittat lösenord, glaset visar bara prickar', 'Types a made-up password, the glass shows only dots'), 'type_text', { Text: 'Pahittat123' });
    await act(L('Trycker på knappen', 'Presses the button'), 'mouse_click', { X: w.button[0], Y: w.button[1], Button: 'left' });
    await wait(3000);
    fs.writeFileSync(stop, '');
    const seen = await line(1);
    const checks = {
      text: seen.text === SENTENCE && typed.effect?.text === 'PRESENT',
      realKeys: typed.effect?.realKeys === SENTENCE.length,
      secretHidden: seen.secretLength === 11 && secret.effect?.text === 'SECRET_FIELD' && shown.filter(kind => kind === 'hidden').length === 11,
      button: seen.clicked === 1,
    };
    log('');
    log(`${checks.text ? 'ok ' : 'NEJ'}  ${L('Fönstret fick exakt rätt text', 'The window received exactly the right text')}`);
    log(`${checks.realKeys ? 'ok ' : '-- '}  ${L(`Riktiga tangenttryckningar: ${typed.effect?.realKeys ?? 0} av ${SENTENCE.length} tecken`, `Real key presses: ${typed.effect?.realKeys ?? 0} of ${SENTENCE.length} characters`)}`);
    log(`${checks.secretHidden ? 'ok ' : 'NEJ'}  ${L('Lösenordet visades inte', 'The password was not shown')}`);
    log(`${checks.button ? 'ok ' : 'NEJ'}  ${L('Knappen trycktes en gång', 'The button was pressed once')}`);
    return { ok: checks.text && checks.secretHidden && checks.button, checks, steps };
  } catch (error) {
    if (/OPERATOR_ACTIVE/.test(error.message)) log(L('Du rörde musen, så Aura lämnade över till dig. Starta igen och låt musen vara.', 'You moved the mouse, so Aura handed over to you. Start again and leave the mouse.'));
    throw error;
  } finally {
    try { fs.writeFileSync(stop, ''); } catch { /* the folder may be gone */ }
    bridge.close(); glass.close();
    setTimeout(() => form.kill(), 1500).unref();
    fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }, () => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(L('Aura tar musen om ett par sekunder. Låt mus och tangentbord vara i en halv minut.\n', 'Aura takes the mouse in a few seconds. Leave the mouse and keyboard for half a minute.\n'));
  tryHands().then(result => { console.log('\n' + (result.ok ? L('Allt stämde.', 'Everything was right.') : L('Något stämde inte, se raderna ovan.', 'Something was wrong, see above.'))); process.exitCode = result.ok ? 0 : 1; },
    error => { console.log('\n' + L('Testet stannade: ', 'The test stopped: ') + error.message); process.exitCode = 1; });
}
