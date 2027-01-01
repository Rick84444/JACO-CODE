// Crash fuzz for the production client: every Desktop view must survive empty, null and partial API data.
// The server below answers EVERY /api/* request with a hostile payload. A view that throws while rendering
// shows the page-level crash screen or a per-view "could not be shown" notice; both fail this test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const release = fileURLToPath(new URL('../../runtime/', import.meta.url));
const require = createRequire(path.join(release, 'package.json'));
const express = require('express');
const { chromium } = await import(process.env.JACO_PLAYWRIGHT_MODULE || require.resolve('playwright'));
const clientDist = process.env.JACO_UI_DIST || path.join(release, 'dist');
const KEYS = ['plans', 'nodes', 'decisions', 'items', 'missions', 'events', 'receipts', 'comments', 'needs', 'dependencies', 'actions',
  'changes', 'providers', 'models', 'tools', 'skills', 'files', 'entries', 'agents', 'workers', 'activity', 'chats', 'messages', 'sessions',
  'mandates', 'activeMandates', 'linkReceipts', 'financialOptions', 'moves', 'abilities', 'missing', 'needsApproval', 'devices', 'repos',
  'tabs', 'results', 'sources', 'servers', 'catalog', 'history', 'ledger', 'budget', 'changes', 'tacticalStrategy', 'position', 'exchange'];
const nulls = Object.fromEntries(KEYS.map(key => [key, null]));
const modes = {
  'null body': () => ({ status: 200, body: 'null' }),
  'empty object': () => ({ status: 200, body: '{}' }),
  'empty array': () => ({ status: 200, body: '[]' }),
  'all lists null': () => ({ status: 200, body: JSON.stringify({ success: true, ...nulls }) }),
  'partial records': () => ({ status: 200, body: JSON.stringify({ success: true, ...nulls,
    plans: [{ id: 'p1', title: 'Goal', status: 'ACTIVE', nodes: [{ key: 'a', title: 'Step', status: 'ACTIVE', dependencies: null, needs: null, comments: null, evidenceRefs: null }, null],
      needsApproval: null, changes: null, comments: null, abilities: { missing: null } }],
    decisions: [{ id: 'd1', kind: 'TOOL', title: 'Approve', actions: null }],
    missions: [{ identity: 'm1', goal: 'x', tacticalStrategy: { status: 'GO', moves: null } }] }) }),
  'server error': () => ({ status: 500, body: '{"success":false,"error":"TEST_DOWN"}' }),
};
const VIEWS = [['Intelligence Connect', 'Intelligens Connect'], ['Work', 'Arbete'], ['Runtime details', 'Driftstatus'], ['Code', 'Kod'], ['Preview', 'Förhandsvisa'],
  ['Evidence', 'Belägg'], ['Connections', 'Anslutningar'], ['Economy', 'Ekonomi'], ['Show conversation', 'Visa samtal']];
const RAW = /SIWC_[A-Z_]+|AURA_CLOUD_DENIED|TypeError|Cannot read properties|undefined is not|\[object Object\]/;

let mode = 'null body';
const app = express();
app.use('/api', (req, res) => {
  if (req.path.includes('/live') || req.path.endsWith('/stream')) { res.status(503).end(); return; }
  const { status, body } = modes[mode]();
  res.status(status).type('application/json').send(body);
});
app.use(express.static(clientDist));
app.get('*', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ headless: true, ...(process.env.JACO_BROWSER_EXECUTABLE ? { executablePath: process.env.JACO_BROWSER_EXECUTABLE, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] } : {}) });
const failures = [];
try {
  for (const name of Object.keys(modes)) {
    mode = name;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
    const check = async where => {
      const text = await page.evaluate(() => document.body.innerText);
      if (/The screen stopped working/.test(text)) failures.push(`[${name}] ${where}: page crash screen`);
      if (await page.locator('[data-testid="view-guard"]').count()) failures.push(`[${name}] ${where}: a view threw while rendering (${(await page.locator('[data-testid="view-guard"]').first().innerText()).replace(/\s+/g, ' ').slice(0, 200)})`);
      const raw = RAW.exec(text);
      if (raw) failures.push(`[${name}] ${where}: raw error text visible: ${raw[0]}`);
    };
    // Each view starts from a fresh page: the full-screen Gameboard covers the navigation.
    for (const [english, swedish] of VIEWS) {
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);
      await check("start");
      const target = page.getByRole('button', { name: new RegExp(`^(${english}|${swedish})$`, 'i') }).first();
      if (!(await target.count())) { failures.push(`[${name}] ${english}: navigation button not found`); continue; }
      await target.click({ timeout: 8000 }).catch(error => failures.push(`[${name}] ${english}: click failed ${error.message.split('\n')[0]}`));
      await page.waitForTimeout(900);
      await check(english);
    }
    for (const [surface, marker] of [['intelligence-connect','strategy-board'], ['cognitive-lab','cognitive-lab-workspace']]) {
      await page.goto(base + 'ide?surface=' + surface, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);
      if (!(await page.locator('[data-testid="' + marker + '"]').count())) failures.push(`[${name}] ${surface}: focused workspace missing`);
      await check(surface);
    }
    for (const error of errors) failures.push(`[${name}] ${error}`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
fs.mkdirSync(path.join(os.tmpdir(), 'jaco-view-fuzz'), { recursive: true });
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(`PASS: ${Object.keys(modes).length} hostile API modes x ${VIEWS.length+2} views, no crash`);
