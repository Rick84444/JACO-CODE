import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const { chromium } = await import(pathToFileURL(process.env.JACO_PLAYWRIGHT_MODULE).href);
const browser = await chromium.launch({ executablePath: process.env.JACO_CHROMIUM_EXECUTABLE || undefined });
const root = new URL('../../site/jacocode.com/public/', import.meta.url);
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', locale: 'en-US', userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36' });
  page.setDefaultTimeout(7500);
  let hostOnline = false;
  let hostReads = 0;
  await page.route('**/*', async route => {
    const { pathname, origin } = new URL(route.request().url());
    if (origin !== 'https://remote.test') return route.abort();
    if (pathname === '/link/v1/hosts') {
      hostReads++;
      return route.fulfill({ json: { hosts: [{ label: 'Test PC', deviceId: 'abcdefghijklmnopqr', online: hostOnline }] } });
    }
    if (pathname.startsWith('/link/v1/')) return route.fulfill({ json: { email: 'fixture@example.invalid', computers: [], assistants: [] } });
    const path = pathname.slice(1);
    const mime = { mjs: 'text/javascript', js: 'text/javascript', html: 'text/html', css: 'text/css', png: 'image/png' };
    try { await route.fulfill({ body: await readFile(new URL(path, root)), contentType: mime[path.split('.').pop()] || 'application/octet-stream' }); }
    catch { await route.abort(); }
  });
  await page.addInitScript(() => {
    window.fixtureIdentityOk = false;
    window.fixtureIdentityError = 'RUNTIME_UNAVAILABLE';
    window.WebSocket = class extends EventTarget {
      static OPEN = 1;
      constructor() { super(); this.readyState = 0; setTimeout(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }, 10); }
      send(data) {
        const { id, path } = JSON.parse(data);
        if (path !== '/api/runtime/identity') return;
        const status = window.fixtureIdentityOk ? 200 : 503;
        const body = window.fixtureIdentityOk ? { success: true, version: '0.25.26', executionProfile: 'full' } : { error: window.fixtureIdentityError };
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'rpc_result', id, status, body }) })));
      }
    };
  });
  await page.goto('https://remote.test/link/remote.html');
  await page.locator('#pair:visible').waitFor();
  await page.getByText(/JACO Desktop runs on Windows/i).waitFor();
  assert.equal(await page.locator('#linkStartButton').textContent(), 'Retry connection');
  assert.equal(await page.locator('#state').getAttribute('data-connected'), 'false');
  const before = hostReads;
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/link/v1/hosts')),
    page.locator('#linkStartButton').click(),
  ]);
  assert.ok(hostReads > before);
  assert.equal(await page.locator('#state').getAttribute('data-connected'), 'false');

  hostOnline = true;
  await page.locator('#linkStartButton').click();
  await page.getByText(/Runtime identity check failed: RUNTIME_UNAVAILABLE/).waitFor();
  assert.equal(await page.locator('#workspace').isHidden(), true);
  await page.evaluate(() => { window.fixtureIdentityError = 'RUNTIME_UNAVAILABLE_RETRY'; });
  await page.locator('#retry').click();
  await page.getByText(/Runtime identity check failed: RUNTIME_UNAVAILABLE_RETRY/).waitFor();
  assert.equal(await page.locator('#state').getAttribute('data-connected'), 'false');
  assert.equal(await page.locator('#pair').isVisible(), true);

  await page.evaluate(() => { window.fixtureIdentityOk = true; });
  await page.locator('#linkStartButton').click();
  await page.locator('#workspace:visible').waitFor();
  assert.equal(await page.locator('#state').getAttribute('data-connected'), 'true');
  assert.equal(await page.locator('#pair').isHidden(), true);
  await page.close();
} finally { await browser.close(); }
