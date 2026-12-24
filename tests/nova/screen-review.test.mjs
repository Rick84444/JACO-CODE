// One test per finding from the review of jaco_see and jaco_act (2026-12-22).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createScreenSession } from '../../runtime/src/server/screen/screenSession.mjs';
import { createScreenTurn } from '../../runtime/src/server/screen/screenTurn.mjs';
import { encodePng } from '../../runtime/src/server/connected/liveImage.mjs';
import { createWitnessPerception, inspectPublishedFrame } from '../../agents/lib/witness-perception.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const GRANT = { enabled: true, allowed_processes: ['notepad'], allow_invoke: true, allow_value_set: true, allow_toggle: true, allow_select: true, allow_scroll: true, expires_at: '2099-01-01T00:00:00Z' };
const button = (name, extra = {}) => ({ name, automationId: '', controlType: 'Button', className: 'Button', enabled: true, offscreen: false, patterns: ['Invoke'], rect: { x: 10, y: 10, width: 60, height: 20 }, ...extra });
const field = (name, extra = {}) => button(name, { controlType: 'Edit', className: 'Edit', patterns: ['Value'], value: '', ...extra });
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-review-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

// The real desktop client, compiled from TypeScript, with only the PowerShell process replaced.
let clientModule;
async function realClient(t, state) {
  clientModule ||= (async () => {
    // The TypeScript compiler, since CI installs without optional packages and so without esbuild.
    const ts = createRequire(path.join(root, 'runtime/package.json'))('typescript'), source = path.join(root, 'runtime/src/server/desktop/desktopHandsOff.ts');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-client-')), outfile = path.join(dir, 'client.mjs');
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    const { outputText } = ts.transpileModule(fs.readFileSync(source, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    fs.writeFileSync(outfile, outputText.replace(/from '(\.[^']+)'/g, (_, name) => `from '${new URL(name, pathToFileURL(source)).href}'`));
    return import(pathToFileURL(outfile).href);
  })();
  const { DesktopHandsOffClient } = await clientModule, dir = temp(t), client = new DesktopHandsOffClient(dir);
  client.configureGrant({ ...GRANT, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  client.requests = [];
  client.runBridge = async request => {
    client.requests.push(structuredClone(request)); state.onRequest?.(request);
    if (request.command === 'observe') return state.window ? { ok: true, data: structuredClone({ ...state.extra, window: state.window, root: { name: state.window.name, controlType: 'Window', children: state.children } }) } : { ok: false, error: 'gone' };
    if (request.command === 'windows') { const windows = structuredClone(state.windows || [state.window]); await new Promise(r => setTimeout(r, 20)); const stack = state.noStack ? undefined : state.stack || windows.filter(Boolean).map(({ hwnd, processId, rect }) => ({ hwnd, processId, rect })); return { ok: true, data: { windows, stack } }; }
    return state.act(request);
  };
  return { client, ledger: () => fs.readFileSync(path.join(dir, '.jaco/state/desktop-hands-off/action-ledger.jsonl'), 'utf8') };
}
const notes = (children, extra = {}) => ({ window: { hwnd: 7, processId: 70, processName: 'notepad', name: 'Notes', rect: { x: 0, y: 0, width: 200, height: 100 } }, children, act: () => ({ ok: true, data: {} }), ...extra });
const session = (client, extra = {}) => createScreenSession({ observe: hwnd => client.observe(hwnd), execute: action => client.executeVerified(action), listWindows: () => client.listWindows(-1), grant: () => GRANT, frame: () => null, imagesAllowed: () => false, taskEnabled: () => true, ...extra });
const see = (s, options = {}) => s.see({ holder: 'a', ...options });
const act = (s, view, label, action, extra = {}) => s.act({ holder: 'a', viewId: view.viewId, element: view.elements.find(e => e.label === label).n, action, image: false, ...extra });

test('1. the bridge compares the whole name', () => {
  const bridge = fs.readFileSync(path.join(root, 'runtime/scripts/windows/jaco-uia-bridge.ps1'), 'utf8');
  assert.doesNotMatch(bridge, /-notlike "\*\$wantedName\*"/); // the behaviour itself is tested in uia-bridge-live.test.mjs
});

test('2. a document or a field that changed after the last look is not touched', async t => {
  for (const [label, action, change] of [
    ['Save', 'click', s => { s.window.name = 'Payroll'; }],
    ['Body', 'type', s => { s.children[1].value = 'written by the user'; }],
  ]) {
    let dispatched = 0;
    const state = notes([button('Save'), field('Body', { value: 'old' })], { act: () => { dispatched++; return { ok: true, data: {} }; } });
    const { client } = await realClient(t, state), s = session(client), view = await see(s);
    // The session's own check is the first observe after see(). The change comes right after it.
    let looks = 0; state.onRequest = r => { if (r.command === 'observe' && ++looks === 2) change(state); };
    await assert.rejects(act(s, view, label, action, { text: 'x' }), /SCREEN_CHANGED/); assert.equal(dispatched, 0);
  }
  // The bridge gets what was seen, so it can check once more in the same moment as it acts.
  const state = notes([field('Body', { value: 'old' })]), { client } = await realClient(t, state), s = session(client);
  await act(s, await see(s), 'Body', 'type', { text: 'x' });
  assert.deepEqual(client.requests.find(r => r.command === 'set_value').expected, { title: 'Notes', processId: 70, value: 'old' });
  // A field already changed before the action is refused as well.
  const view = await see(s); state.children[0].value = 'new'; await assert.rejects(act(s, view, 'Body', 'type', { text: 'x' }), /SCREEN_CHANGED/);
});

test('3. secrets and payments are left to the user, however the label is written', async t => {
  const secret = ['Säkerhetskod', 'Sa\u0308kerhetskod', 'BankID', 'Kortnummer', 'Card number', 'ＣＶＣ', 'CVV2', 'PIN-kod', 'Pass\u00adword', 'Engångskod', 'Verifieringskod', 'Security code', 'Personnummer', 'API-nyckel'];
  const secretIds = ['txtSecurityCode', 'card_number', 'loginPwd', 'OTPCode', 'cvc'];
  const payment = ['Slutför beställning', 'Purchase', 'Betala nu', 'Köp', 'Ko\u0308p nu', 'Ｐａｙ', 'Buy\u200b now', 'Bekräfta köp', 'Place your order', 'Godkänn betalning', 'Swisha 200 kr', 'Pay $20', 'Start my subscription'];
  const paymentIds = ['btnBuyNow', 'PlaceOrderButton', 'checkout_submit'];
  const fine = ['Kopiera', 'Payments overview', 'Spara', 'Pinned tabs', 'Shopping list', 'Secretary', 'Tokenizer', 'Reorder rows', 'Bekräfta'];
  const state = notes([...secret.map(n => field(n, { value: 'v-secret' })), ...secretIds.map((id, i) => field(`Field ${i}`, { automationId: id, value: 'v-secret' })), field('Unnamed', { isPassword: true, value: 'v-secret' }),
    ...payment.map(n => button(n)), ...paymentIds.map((id, i) => button(`Go ${i}`, { automationId: id })), ...fine.map(n => button(n))]);
  const { client } = await realClient(t, state), view = await see(session(client));
  assert.ok(!JSON.stringify(view).includes('v-secret'));
  const blocked = view.elements.map(e => [e.label, e.blocked]);
  assert.deepEqual(blocked.slice(0, 20).filter(([, b]) => b !== 'SECRET_FIELD'), []);
  assert.deepEqual(blocked.slice(20, 20 + payment.length + paymentIds.length).filter(([, b]) => b !== 'PAYMENT_NEEDS_OPERATOR'), []);
  // "Bekräfta" next to a card number field commits a payment. In an ordinary window it does not.
  assert.deepEqual(blocked.slice(-fine.length).filter(([, b]) => b), [['Bekräfta', 'PAYMENT_NEEDS_OPERATOR']]);
  state.children = [button('Bekräfta'), field('Body')]; const s = session(client), plain = await see(s);
  assert.deepEqual(plain.elements[0].can, ['click']);
  await assert.rejects(act(s, plain, 'Body', 'type', { text: '4242 4242 4242 4242' }), /SCREEN_SECRET_FIELD/);
  // The payment step can appear after the look.
  state.children = [button('Bekräfta'), field('Kortnummer')]; await assert.rejects(act(s, plain, 'Bekräfta', 'click'), /SCREEN_CHANGED/);
});

test('4. what the operator switched off in Capabilities stays off', async t => {
  const state = notes([button('Save'), field('Body')]), { client } = await realClient(t, state), off = new Set();
  const s = session(client, { taskEnabled: id => !off.has(id), imagesAllowed: () => true });
  const view = await see(s, { image: false }); off.add('desktop-invoke');
  await assert.rejects(act(s, view, 'Save', 'click'), /SCREEN_TURNED_OFF_BY_OPERATOR/);
  off.add('desktop-action'); await assert.rejects(act(s, view, 'Body', 'type', { text: 'x' }), /SCREEN_TURNED_OFF_BY_OPERATOR/);
  assert.ok((await see(s, { image: false })).elements.every(e => !e.can.length));
  off.add('screenshot'); assert.equal((await see(s)).imageUnavailable, 'SCREEN_IMAGES_TURNED_OFF');
  off.add('desktop-observe'); await assert.rejects(see(s), /SCREEN_TURNED_OFF_BY_OPERATOR/);
  assert.ok(client.requests.every(r => ['observe', 'windows'].includes(r.command)));
  assert.throws(() => createScreenSession({}), /taskEnabled/, 'a forgotten switch is an error, not a yes');
});

test('5. typed text that becomes a window title, a tab or an error never reaches the action log', async t => {
  const state = notes([field('Body'), button('private words', { controlType: 'TabItem', patterns: ['SelectionItem'] }), button('Save')]);
  state.act = r => { state.window.name = 'private words - Notepad'; return r.command === 'select' ? { ok: false, error: "element 'private words' is disabled" } : { ok: true, data: { element: { ...r.selector }, window: { name: state.window.name } } }; };
  const { client, ledger } = await realClient(t, state), s = session(client);
  await act(s, await see(s), 'Body', 'type', { text: 'private words' });
  state.children.push(button('Anna: private words', { automationId: 'msg-private words' })); await act(s, await see(s), 'Anna: private words', 'click');
  await act(s, await see(s), 'private words', 'click'); await act(s, await see(s), 'private words', 'select'); await act(s, await see(s), 'Save', 'click');
  assert.ok(!ledger().includes('private words'), ledger());
  assert.match(ledger(), /"processName":"notepad"/); assert.match(ledger(), /"controlType":"Button"/, 'what kind of control was used is still on record');
});

const picture = (width = 200, height = 100) => encodePng({ width, height, data: Buffer.alloc(width * height * 3, 120) });
test('6. the picture reaches the chat, and never while a secret can be on screen', async t => {
  // A frame as the real publisher writes it.
  const dir = temp(t), perception = createWitnessPerception({ publishDir: dir, intervalMs: 150, capture: async () => ({ ok: true, sessionId: 1, width: 200, height: 100, capture: { x: 0, y: 0, width: 200, height: 100 }, png: picture() }) });
  perception.start(); t.after(() => perception.stop());
  for (let i = 0; i < 50 && inspectPublishedFrame(dir).state !== 'OK'; i++) await new Promise(r => setTimeout(r, 50));
  const state = notes([button('Save')]), { client } = await realClient(t, state);
  const live = (extra = {}) => session(client, { frame: () => inspectPublishedFrame(dir), imagesAllowed: () => true, blockedProcesses: ['keepass'], blockedTitle: /windows security/i, ...extra });
  const view = await see(live()); assert.ok(view.image?.data, view.imageUnavailable); assert.equal(view.image.width, 200);

  const vault = { hwnd: 9, processId: 90, processName: 'KeePass', name: 'Vault' }, prompt = { hwnd: 9, processId: 91, processName: 'explorer', name: 'Windows Security' };
  for (const extra of [vault, prompt]) { state.windows = [state.window, extra]; const v = await see(live()); assert.equal(v.imageUnavailable, 'CREDENTIAL_WINDOW_OPEN'); assert.ok(!v.windows.some(w => w.hwnd === 9)); }
  // Open only at the first or only at the last listing: the frame may still show it.
  for (const when of [1, 2]) { let n = 0; state.onRequest = r => { if (r.command === 'windows') state.windows = ++n === when ? [state.window, vault] : [state.window]; }; assert.equal((await see(live())).imageUnavailable, 'CREDENTIAL_WINDOW_OPEN', `listing ${when}`); }
  state.onRequest = null; state.windows = null;
  state.children = [field('Kortnummer')]; assert.equal((await see(live())).imageUnavailable, 'SECRET_FIELD_IN_WINDOW');
  state.children = [button('Save')]; await perception.stop();
  assert.equal((await see(live({ frameWaitMs: 300 }))).image, undefined, 'a frame from before the check is not used');
});

test('6b. a fresh window list is never an answer that was already on its way', async t => {
  const state = notes([]), { client } = await realClient(t, state);
  const old = client.listWindows(); await new Promise(r => setTimeout(r, 5));
  state.windows = [state.window, { hwnd: 9, processName: 'KeePass', name: 'Vault' }];
  assert.equal((await client.listWindows(-1)).data.windows.length, 2); await old;
});

test('7. an active assistant gives way when others have waited two minutes', () => {
  let at = 0; const turn = createScreenTurn({ now: () => at });
  turn.claim('claude', 'Claude'); turn.finish('claude');
  for (; at < 3_600_000; at += 20_000) { assert.equal(turn.claim('claude', 'Claude').ok, true, 'alone it keeps the screen'); turn.finish('claude'); }
  const from = at; let served = null;
  for (; at < from + 600_000 && served === null; at += 20_000) {
    if (turn.claim('gpt', 'ChatGPT').ok) { served = at - from; break; }
    if (turn.claim('claude', 'Claude').ok) turn.finish('claude');
  }
  assert.ok(served !== null && served <= 160_000, `served after ${served}`);
  assert.equal(turn.claim('claude', 'Claude').position, 1, 'the first one waits its turn'); at += 200_000;
  assert.equal(turn.claim('claude', 'Claude').ok, false, 'a running action is never cut off');
});

test('8. an outcome nobody could read is UNKNOWN, also when the executor breaks', async t => {
  const state = notes([button('Save')]); state.act = () => { state.window = null; return { ok: true, data: {} }; };
  const { client } = await realClient(t, state), s = session(client);
  assert.equal((await act(s, await see(s), 'Save', 'click')).outcome, 'UNKNOWN');
  const again = notes([button('Save')]), other = (await realClient(t, again)).client;
  const broken = session(other, { execute: async () => { throw new Error('pipe closed'); } });
  assert.equal((await act(broken, await see(broken), 'Save', 'click')).outcome, 'UNKNOWN');
});

// Second, independent review (2026-12-23).
const liveSession = (client, extra = {}) => { let seq = 0; return session(client, { imagesAllowed: () => true, frameWaitMs: 1000,
  frame: () => ({ state: 'OK', sessionId: 1, seq: ++seq, at: new Date().toISOString(), width: 200, height: 100, capture: { x: 0, y: 0, width: 200, height: 100 }, png: picture() }), ...extra }); };

test('9. no picture when the check could not see everything, or when something lies on top', async t => {
  const state = notes([button('Save')]), { client } = await realClient(t, state), why = async () => (await see(liveSession(client))).imageUnavailable;
  assert.equal(await why(), undefined);
  for (const [key, reason] of [['truncated', 'WINDOW_NOT_FULLY_READ'], ['passwordPresent', 'SECRET_FIELD_IN_WINDOW']]) { state.extra = { [key]: true }; assert.equal(await why(), reason); }
  state.extra = {};
  const target = { hwnd: 7, processId: 70, rect: { x: 0, y: 0, width: 200, height: 100 } }, bank = { hwnd: 8, processId: 80, rect: { x: 50, y: 20, width: 100, height: 60 } };
  state.stack = [bank, target]; assert.equal(await why(), 'WINDOW_COVERED');
  state.stack = [target, bank]; assert.equal(await why(), undefined, 'a window behind does not matter');
  state.stack = [{ ...bank, rect: { x: 190, y: 0, width: 300, height: 100 } }, target]; assert.equal(await why(), undefined, 'borders of neighbours overlap a little');
  state.stack = [bank]; assert.equal(await why(), 'WINDOW_COVERED', 'a window missing from the list is not known to be on top');
  state.stack = undefined; state.noStack = true; assert.equal(await why(), 'WINDOWS_NOT_READABLE');
});

test('10. a secret shown as text gives no picture and is not listed', async t => {
  const label = name => button(name, { controlType: 'Text', patterns: [] });
  const state = notes([{ ...label(''), controlType: 'Group', children: [label('Recovery codes'), label('8f3a-99c1-22bd')] }, label('Hello 2026')]);
  const { client } = await realClient(t, state), view = await see(liveSession(client));
  assert.equal(view.imageUnavailable, 'SECRET_FIELD_IN_WINDOW'); assert.ok(!JSON.stringify(view).includes('8f3a')); assert.ok(JSON.stringify(view).includes('Hello 2026'));
});

test('11. more ways to write a payment or a secret, and ordinary words that only look like one', async t => {
  const payment = ['Placera order', 'Attestera', 'Ta ut pengar', 'Skicka 500 kr', 'Send $500', 'Boka nu', 'Go Premium', 'Donera', 'Sälj', 'Withdraw', 'Förnya abonnemanget', 'Renew subscription', 'Join now', '99 € / month'];
  const secret = ['Lösen', 'Ange kod', 'SMS-kod', 'Aktiveringskod', 'Access code', 'Confirmation code', '6-digit code', 'txtPass', 'Access key', 'Portkod', 'Card #', 'Kortets nummer', 'Kontonummer', 'IBAN', 'Security answer'];
  const fine = ['Pin tab', 'Pin to taskbar', 'Compass', 'Kodexempel', 'Footprint', 'Passage', 'Sellers guide'];
  const state = notes([...payment, ...fine].map(n => button(n)).concat(secret.map(n => field(n)))), { client } = await realClient(t, state);
  const got = Object.fromEntries((await see(session(client))).elements.map(e => [e.label, e.blocked]));
  assert.deepEqual(payment.filter(n => got[n] !== 'PAYMENT_NEEDS_OPERATOR'), []); assert.deepEqual(secret.filter(n => got[n] !== 'SECRET_FIELD'), []); assert.deepEqual(fine.filter(n => got[n]), []);
  for (const title of ['Till betalningen', 'Payments']) { state.window.name = title; state.children = [button('Confirm')]; assert.equal((await see(session(client))).elements[0].blocked, 'PAYMENT_NEEDS_OPERATOR', title); }
  state.window.name = 'Notes'; state.children = [field('Body')]; const s = session(client);
  for (const text of ['4111  1111  1111  1111', '1 4111 1111 1111 1111', '4111.1111.1111.1111', '4111\u00a01111\u00a01111\u00a01111']) await assert.rejects(act(s, await see(s), 'Body', 'type', { text }), /SCREEN_SECRET_FIELD/);
  for (const text of ['Our carbon footprint report', 'Hotpot on Friday', 'Meeting with the secretary']) await act(s, await see(s), 'Body', 'type', { text });
});

test('12. the same button that now answers another question is not pressed', async t => {
  const ask = question => [{ ...button(''), controlType: 'Pane', patterns: [], children: [button(question, { controlType: 'Text', patterns: [] }), button('12:04:31', { controlType: 'Text', patterns: [] }), button('Yes')] }];
  const state = notes(ask('Delete draft.txt?')), { client } = await realClient(t, state), s = session(client), view = await see(s);
  state.children = ask('Delete payroll.xlsx permanently?'); await assert.rejects(act(s, view, 'Yes', 'click'), /SCREEN_CHANGED/);
  const next = await see(s); state.children[0].children[1].name = '12:04:35'; await act(s, next, 'Yes', 'click'); // a clock is not a question
});

test('13. a waiting assistant that follows the advice gets its turn', () => {
  let at = 0; const turn = createScreenTurn({ now: () => at });
  turn.claim('a', 'A'); turn.finish('a'); const told = turn.claim('b', 'B'); at += 1000; turn.release('a');
  at += told.retryAfterMs; turn.claim('a', 'A'); assert.equal(turn.claim('b', 'B').ok, true);
});

test('14. text that did not land as asked is not reported as changed', async t => {
  const state = notes([field('Body')]); state.act = () => { state.children[0].value = '12'; return { ok: true, data: { readBack: false } }; };
  const { client } = await realClient(t, state), s = session(client);
  assert.equal((await act(s, await see(s), 'Body', 'type', { text: '12 apples' })).outcome, 'UNKNOWN');
});

// The same reviewer again, after the fixes.
const say = (name, extra = {}) => button(name, { controlType: 'Text', patterns: [], ...extra });
const pane = (...children) => ({ ...say(''), controlType: 'Pane', children });
test('15. a code is hidden wherever in the window it stands, and ordinary words hide nothing', async t => {
  const state = notes([]), { client } = await realClient(t, state);
  for (const [children, secret] of [[[say('Your API key: sk-live-9aF3kQ7')], '9aF3kQ7'], [[say('Password: Sommar2026!')], 'Sommar'], [[pane(say('Recovery codes')), pane(say('8f3a-99c1-22bd'), say('abcd-efgh-ijkl'), say('8f3a 99c1'))], /8f3a|efgh/]]) {
    state.children = children; const view = await see(liveSession(client)); assert.equal(view.imageUnavailable, 'SECRET_FIELD_IN_WINDOW'); assert.doesNotMatch(JSON.stringify(view.elements), new RegExp(secret));
  }
  state.children = [say('All 28 tests pass'), say('Boarding pass'), say('Tokens: 1,234'), say('Manage your tokens'), say('app.v2.ts'), button('Run1')];
  const view = await see(liveSession(client)); assert.ok(view.image, view.imageUnavailable); assert.ok(!JSON.stringify(view).includes('[hidden]')); assert.deepEqual(view.elements.at(-1).can, ['click']);
});
test('16. the question counts wherever it stands in a dialog; counters and clocks do not', async t => {
  const state = notes([]), { client } = await realClient(t, state), s = session(client);
  const asks = [q => [say(q), pane(button('Yes'))], q => [pane(pane(say(q))), pane(say('Choose'), button('Yes'))], q => [field('Question', { value: q, readOnly: true }), pane(button('Yes'))]];
  for (const ask of asks) { state.children = ask('Delete draft.txt?'); const view = await see(s); state.children = ask('Delete payroll.xlsx?'); await assert.rejects(act(s, view, 'Yes', 'click'), /SCREEN_CHANGED/); }
  for (const [a, b] of [['CPU 3 %', 'CPU 14 %'], ['2 min ago', '3 min ago'], ['1:59 PM', '2:00 PM'], ['Downloading 41%', 'Downloading 42%'], ['Elapsed 0:00:07 s', 'Elapsed 0:00:09 s']]) {
    state.children = [say(a), button('Yes')]; const view = await see(s); state.children = [say(b), button('Yes')]; await act(s, view, 'Yes', 'click');
  }
});
test('17. amounts in rows, dates and phone numbers are not payments or cards', async t => {
  const row = name => button(name, { controlType: 'ListItem' }), state = notes([row('Anna: lunchen kostade 99 kr'), row('invoice.pdf 4 500 kr'), button('Köp nu 500:-'), button('Sätt in 500'), button('Fortsätt kr 500'), field('Säkerhetsfråga'), field('Skriv in koden'), field('Body')]);
  const { client } = await realClient(t, state), s = session(client), view = await see(s);
  assert.deepEqual(view.elements.map(e => e.blocked || ''), ['', '', ...Array(3).fill('PAYMENT_NEEDS_OPERATOR'), 'SECRET_FIELD', 'SECRET_FIELD', '']);
  for (const text of ['Leave 2026-12-23 - 2026-12-31', 'Call 070-123 45 67 / 08-765 43 21', 'Version 10.0.19045.3803.1234', 'Phone time is 3pm']) await act(s, await see(s), 'Body', 'type', { text });
});
test('18. views stay small, and an odd window entry does not break the look', async t => {
  const state = notes(Array.from({ length: 480 }, (_, i) => i % 2 ? button(`B${i}`) : say(`${i} ${'x'.repeat(290)}`))), { client } = await realClient(t, state);
  state.stack = [null, { hwnd: 7, rect: { x: 0, y: 0, width: 200, height: 100 } }]; assert.ok((await see(liveSession(client))).viewId);
  const { describeElements } = await import('../../runtime/src/server/screen/screenSession.mjs');
  const started = Date.now(), { targets } = describeElements({ name: 'Notes', children: state.children }, GRANT);
  assert.ok(targets.every(target => target.context.length <= 64)); assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`);
});
