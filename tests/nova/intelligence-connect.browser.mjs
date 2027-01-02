// Controlled browser test of Intelligence Connect: the production client against the real shared-memory store.
// No model, agent or network outside this process. Chat addresses are synthetic and are never opened.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createSharedMemory } from '../../runtime/src/server/connected/sharedMemory.mjs';
import { boardConversation } from '../../runtime/src/server/connected/boardConversation.mjs';

const release = fileURLToPath(new URL('../../runtime/', import.meta.url));
const require = createRequire(path.join(release, 'package.json'));
const express = require('express');
const { chromium } = await import(process.env.JACO_PLAYWRIGHT_MODULE || require.resolve('playwright'));
const shots = process.env.JACO_UI_SCREENSHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });

let clock = Date.now() - 5 * 3600_000, teamDown = false;
const memory = createSharedMemory({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-ic-ui-')), 'm.json'), now: () => new Date(clock) });
const say = (minutesAgo, entry) => { clock = Date.now() - minutesAgo * 60_000; memory.add(entry); };
say(240, { chat: 'Research chat', kind: 'fact', goalId: 'g-pilot', text: 'Three small firms still copy hours from paper into a spreadsheet.' });
say(35, { chat: 'Claude', kind: 'todo', goalId: 'g-pilot', chatUrl: 'https://claude.ai/chat/synthetic-1', text: JSON.stringify({ goalId: 'g-pilot', step: 'Check the invoice sample', state: 'WORKING', next: 'Add a negative quantity' }) });
say(12, { chat: 'ChatGPT', kind: 'result', goalId: 'g-pilot', text: 'The sample passed its own seven checks. ' + 'Three added error cases were not stopped and need a rule each. '.repeat(5) });
say(5, { chat: 'Project thread', app: 'claude', kind: 'note', text: 'Ready for the next task.' });
say(4, { chat: 'Muse', kind: 'note', goalId: 'g-site', text: 'Install page read back: the download link works.' });
// What the goal needs, in two chats' notes: the tree grows from the intuition down.
say(60, { chat: 'Research chat', goalId: 'g-pilot', text: JSON.stringify({ subgoals: [
  { id: 'pay', title: 'A customer can pay and gets access', under: null, doneWhen: 'A test purchase opens access' },
  { id: 'terms', title: 'Price, tax and refunds are decided', under: 'pay' }, { id: 'sandbox', title: 'A test payment environment exists', under: 'pay' },
  { id: 'value', title: 'JACO solves a problem the customer owns', under: null }, { id: 'trial', title: 'One outsider finishes the first task alone', under: 'value' }] }) });
say(50, { chat: 'Claude', goalId: 'g-pilot', text: JSON.stringify({ subgoals: [{ id: 'sandbox', state: 'working' }, { id: 'keep', title: 'Customers come back and renew', under: null }] }) });
clock = Date.now();

const step = (key, title, status, dependencies = [], evidenceRefs = []) => ({ key, title, objective: title, status, statusText: status, failure: null, dependencies, needs: [], comments: [], evidenceRefs });
const plan = (id, intuition, objective, nodes) => ({ id, strategicGoalId: id, title: objective, intuition, objective, status: 'ACTIVE', progress: { done: 0, total: nodes.length }, needsApproval: [], nodes, changes: [], comments: [] });
const plans = [
  plan('g-pilot', 'A first independent customer pays and uses JACO', 'Prove the invoice pilot on a synthetic sample', [
    step('sample', 'Build a synthetic sample', 'VERIFIED', [], ['action-1']), step('errors', 'Stop wrong rows', 'RUNNING', ['sample']), step('offer', 'Write the pilot offer', 'READY', ['errors'])]),
  plan('g-site', 'A first independent customer pays and uses JACO', 'Make installation easy to finish', [step('install', 'Read back the install page', 'VERIFIED')]),
  plan('g-disk', 'Free space on the computer', 'Free space on the computer', []),
];

const app = express(); app.use(express.json());
const ok = (res, value) => res.json({ success: true, ...value });
app.get('/api/aura/plan', (_q, res) => ok(res, { plans }));
app.get('/api/aura/workbench/gameboard', (_q, res) => ok(res, { schema: 'jaco.gameboard-fabric/v1', missions: [], linkReceipts: [] }));
app.get('/api/aura/workbench/approvals', (_q, res) => ok(res, { decisions: [] }));
app.get('/api/aura/gameboard/team', (_q, res) => ok(res, { connected: true, paused: false, tasks: [] }));
app.get('/api/aura/gameboard/conversation', (_q, res) => ok(res, boardConversation({ memory, readTeam: () => { if (teamDown) throw new Error('down'); return { talk: [] }; } })));
const write = run => (req, res) => { try { clock = Date.now(); ok(res, run(req.body)); } catch (e) { res.status(e.status || 500).json({ success: false, error: e.message }); } };
app.post('/api/aura/gameboard/conversation/link', write(b => ({ link: memory.linkChat(b) })));
app.post('/api/aura/gameboard/conversation/message', write(b => ({ entry: memory.add({ text: b.text, goalId: b.goalId, kind: 'todo', chat: 'Operator', source: 'operator', to: b.to, fallback: b.fallback }) })));
app.use('/api', (_q, res) => res.status(503).json({ success: false, error: 'TEST_ENDPOINT_UNAVAILABLE' }));
const dist = process.env.JACO_UI_DIST || path.join(release, 'dist');
app.use(express.static(dist));
app.get('*', (_q, res) => res.sendFile(path.join(dist, 'index.html')));
const server = await new Promise(done => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
const url = `http://127.0.0.1:${server.address().port}/?surface=intelligence-connect`;
const browser = await chromium.launch({ headless: true, ...(process.env.JACO_BROWSER_EXECUTABLE ? { executablePath: process.env.JACO_BROWSER_EXECUTABLE, args: ['--no-sandbox'] } : {}) });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, locale: 'en-US' });
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  const view = page.getByTestId('intelligence-tree');
  await view.waitFor();
  const roots = view.locator('.jaco-ic-root');
  await view.getByRole('link', { name: /Claude/ }).first().waitFor();
  assert.equal(await roots.count(), 2, 'two plans with one intuition share a root');
  assert.equal(await view.locator('.jaco-ic-plan').count(), 2);
  assert.match(await view.locator('.jaco-ic-step', { hasText: 'Read back the install page' }).innerText(), /bevis saknas|no evidence/, 'a claim without evidence is not verified');

  // Two clicks from the board to the right chat: the goal, then its chat.
  await view.locator('.jaco-ic-plan').filter({ hasText: 'invoice pilot' }).click();
  const chats = view.getByTestId('intelligence-chats'), messages = view.getByTestId('intelligence-messages');
  const claude = chats.locator('[data-chat="Claude"] a');
  assert.equal(await claude.getAttribute('href'), 'https://claude.ai/chat/synthetic-1');
  assert.deepEqual([await claude.getAttribute('target'), await claude.getAttribute('rel')], ['_blank', 'noopener noreferrer']);
  assert.equal(await messages.locator('li').count(), 5, 'only the chosen goal\'s messages');
  assert.match(await messages.innerText(), /Check the invoice sample · WORKING/);
  assert.equal(await chats.locator('[data-chat="Muse"]').count(), 0);

  // The tree grows from the intuition: every need, and what each need rests on.
  const map = page.getByTestId('subgoal-map'), needs = view.getByTestId('intelligence-needs').first();
  assert.equal(await map.getByTestId('intuition-step').count(), 6);
  assert.match(await map.getByTestId('intuition-root').innerText(), /first independent customer/);
  assert.match(await needs.locator('li', { hasText: 'test payment environment' }).innerText(), /a chat is working on it|en chatt arbetar/);
  await map.getByTestId('intuition-step').filter({ hasText: 'test payment environment' }).click();
  assert.match(await needs.locator('li[data-focus]').innerText(), /test payment environment/, 'a box on the map finds its line');
  await needs.locator('li', { hasText: 'One outsider finishes' }).getByRole('button', { name: /Add a subgoal/ }).click();
  await needs.locator('form input').fill('A guide a stranger can follow');
  await needs.locator('form button').click();
  await map.getByText('A guide a stranger can follow').waitFor();
  await needs.locator('.jaco-ic-actions button').nth(2).click();
  await needs.locator('form input').fill('A stranger pays because JACO helped');
  await needs.locator('form button').click();
  await map.getByTestId('intuition-root').getByText('A stranger pays because JACO helped').waitFor();
  assert.match(await view.locator('.jaco-ic-root').first().innerText(), /A stranger pays/);

  await needs.locator('li', { hasText: 'test payment environment' }).getByRole('button', { name: /Give to a chat/ }).click();
  await page.waitForFunction(() => document.querySelector('.jaco-ic-write input')?.value, null, { timeout: 5000 });
  assert.match(await view.locator('.jaco-ic-write input').inputValue(), /Subgoal sandbox: A test payment environment exists/, 'a subgoal becomes a task to send');

  // A chat without a known address shows no link until the operator adds one; a wrong address is refused.
  const gpt = chats.locator('[data-chat="ChatGPT"]');
  assert.equal(await gpt.locator('a').count(), 0);
  await gpt.locator('button').first().click();
  await gpt.locator('input').fill('https://evil.example/c/1');
  await gpt.locator('button[type=submit]').click();
  await gpt.getByRole('alert').waitFor();
  await gpt.locator('input').fill('https://chatgpt.com/c/synthetic-2');
  await gpt.locator('button[type=submit]').click();
  await gpt.locator('a[href="https://chatgpt.com/c/synthetic-2"]').waitFor();

  await view.locator('.jaco-ic-write input').fill('Start with the negative quantity.');
  await view.locator('.jaco-ic-write button').click();
  await messages.getByText('Start with the negative quantity.').waitFor();
  // The task waits for a chat, is handed over, taken and reported done, and the board says each of them.
  const task = messages.locator('li').filter({ hasText: 'Start with the negative quantity.' }).first(), stage = task.locator('.jaco-ic-delivery');
  assert.match(await stage.innerText(), /Waiting for the chat/);
  assert.match(await view.locator('.jaco-ic-wake').first().getAttribute('href'), /^https:\/\/chatgpt\.com\/\?q=/);
  clock = Date.now();
  const [handed] = memory.deliver('chatgpt');
  assert.equal(handed.text, 'Start with the negative quantity.');
  // Handover in #941 is the durable pickup; a text acknowledgement is optional.
  await stage.getByText('ChatGPT took the task').waitFor({ timeout: 20_000 });
  assert.equal(memory.deliver('chatgpt').some(x => x.id === handed.id),false,'a picked task is not sent again');
  memory.add({ chat: 'ChatGPT', app: 'chatgpt', kind: 'note', text: `RE ${handed.id} PICKUP: ChatGPT, checking the negative quantity first` });
  await stage.getByText('ChatGPT took the task').waitFor({ timeout: 20_000 });
  memory.add({ chat: 'ChatGPT', app: 'chatgpt', kind: 'result', text: `RE ${handed.id} DONE: the rule stops negative quantities, 9 of 9 checks pass` });
  await stage.getByText('ChatGPT reports it done').waitFor({ timeout: 20_000 });
  if (shots) await view.getByTestId('intelligence-messages').screenshot({ path: path.join(shots, 'intelligence-connect-task.png') });
  // One exact chat, and who gets it otherwise: silence moves the task, and the board says where it went.
  const [toWhom, otherwise] = [view.locator('.jaco-ic-to select').nth(0), view.locator('.jaco-ic-to select').nth(1)];
  await toWhom.selectOption('claude / Project thread');
  await otherwise.selectOption('chatgpt');
  await view.locator('.jaco-ic-write input').fill('Read the offer back.');
  await view.locator('.jaco-ic-write button').click();
  const routed = messages.locator('li').filter({ hasText: 'Read the offer back.' }).first();
  await routed.getByText('Claude: Project thread').waitFor();
  assert.match(await routed.locator('.jaco-ic-route').innerText(), /Next: ChatGPT/);
  assert.deepEqual(memory.deliver('claude', { chat: 'Another chat' }), []);
  clock = Date.now() + 31 * 60_000;
  assert.equal(memory.deliver('chatgpt', { chat: 'ChatGPT' })[0].text, 'Read the offer back.');
  await routed.getByText('Claude: Project thread did not take it in time').waitFor({ timeout: 20_000 });
  if (shots) await view.getByTestId('intelligence-messages').screenshot({ path: path.join(shots, 'intelligence-connect-route.png') });
  clock = Date.now();
  memory.add({ chat: 'Project thread', app: 'chatgpt', kind: 'note', text: 'Same name, another app.' });
  for (const app of ['chatgpt', 'claude']) await toWhom.locator(`option[value="${app} / Project thread"]`).waitFor({ state: 'attached', timeout: 20_000 });
  await toWhom.selectOption('all');
  assert.equal(memory.list({ goalId: 'g-pilot' }).entries.filter(e => e.text === 'Start with the negative quantity.').at(-1).source, 'operator');

  if (shots) await view.screenshot({ path: path.join(shots, 'intelligence-connect-desktop.png') });
  if (shots) await map.screenshot({ path: path.join(shots, 'intelligence-connect-map.png') });
  await view.locator('.jaco-ic-step', { hasText: 'Stop wrong rows' }).click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');

  await view.locator('.jaco-ic-switch button').nth(1).click();
  await messages.getByText('Install page read back').waitFor();
  teamDown = true;
  await page.reload();
  await view.locator('.jaco-ic-warn').waitFor();
  assert.ok(await messages.locator('li').count() > 0, 'memory messages stay when the team list is down');
  teamDown = false;

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  phone.on('pageerror', e => errors.push(e.message));
  await phone.goto(url);
  const small = phone.getByTestId('intelligence-tree');
  await small.locator('.jaco-ic-plan').first().waitFor();
  await small.getByTestId('intelligence-messages').waitFor();
  const over = await small.evaluate(el => [...el.querySelectorAll('*')].filter(n => n.getBoundingClientRect().right > innerWidth + 1).map(n => n.className || n.tagName));
  assert.deepEqual(over, [], 'nothing runs off a phone screen');
  const low = await small.locator('button, .jaco-ic-chat a').evaluateAll(all => all.filter(n => n.getClientRects().length && n.getBoundingClientRect().height < 44).length);
  assert.equal(low, 0, 'touch targets are at least 44 px');
  if (shots) await phone.setViewportSize({ width: 390, height: 2400 });
  if (shots) await small.screenshot({ path: path.join(shots, 'intelligence-connect-phone.png') });
  assert.deepEqual(errors, []);
  console.log('Intelligence Connect browser test passed');
} finally { await browser.close(); server.close(); }
