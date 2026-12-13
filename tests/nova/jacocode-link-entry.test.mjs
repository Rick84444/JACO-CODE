import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../../site/jacocode.com/public/index.html', import.meta.url), 'utf8');
test('Android onboarding is Cloud-first and explicitly a preview', () => {
  const section = /<section id="link"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1];
  assert.ok(section, 'Link entry section must exist');
  assert.match(html, /href="#link">Use JACO on Android<\/a>/);
  assert.match(section, /href="\/cloud">Open JACO Cloud on Android \(preview\)/);
  assert.match(section, /same Google account/);
  assert.match(section, /approve the computer once/);
  assert.match(section, /No Termux installation is needed for remote access/);
  assert.match(section, /Google sign-in alone does not grant remote control/);
  assert.match(section, /public availability and mobile voice calls are not yet verified/);
  assert.match(html, /href="\/download\/JACO-Cloud.cmd"/);
  assert.match(html, /optional local Termux runtime/);
});

test('JACO Link sign-in has one stable address on the origin the Windows host pairs with', async () => {
  const entry = await import('../../site/jacocode.com/worker.mjs');
  // workerd does not start the site when its entry module exports a plain value.
  for (const [name, value] of Object.entries(entry)) assert.ok(name === 'default' || typeof value === 'function', name);
  const { default: worker } = entry, { LINK_REMOTE } = await import('../../site/jacocode.com/site-routes.mjs');
  assert.equal(LINK_REMOTE, '/link/remote.html');
  assert.match(html, /id="signin" href="\/login">JACO Link sign-in<\/a>/);
  const section = /<section id="link"[^>]*>([\s\S]*?)<\/section>/.exec(html)[1];
  assert.match(section, /class="btn" href="\/login">Sign in to JACO Link/);
  assert.match(section, /not end-to-end encrypted/);
  for (const path of ['/login', '/login/', '/link', '/link/', '/login?next=https://example.invalid']) {
    const res = await worker.fetch(new Request('https://jacocode.com' + path), {});
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get('location'), 'https://jacocode.com/link/remote.html', path);
  }
  const host = readFileSync(new URL('../../runtime/src/server/connected/jacoLinkHost.mjs', import.meta.url), 'utf8');
  assert.match(host, /const DEFAULT_ORIGIN = 'https:\/\/jacocode\.com'/);
});

test('header opens Link when signed in and signs out only from a separate button', () => {
  const js = readFileSync(new URL('../../site/jacocode.com/public/auth.js', import.meta.url), 'utf8');
  assert.match(js, /'\/link\/remote\.html'/);
  assert.match(js, /className = 'signout'/);
  assert.match(js, /fetch\('\/auth\/logout', \{ method: 'POST'/);
  const remote = readFileSync(new URL('../../site/jacocode.com/public/link/remote.html', import.meta.url), 'utf8');
  assert.match(remote, /id="signout"[^>]*hidden/);
  const remoteJs = readFileSync(new URL('../../site/jacocode.com/public/link/remote.js', import.meta.url), 'utf8');
  assert.match(remoteJs, /fetch\('\/auth\/logout',\{method:'POST'/);
});

test('a site deploy keeps JACO Link enabled, and llms.txt states the local-first boundary', () => {
  const wrangler = readFileSync(new URL('../../site/jacocode.com/wrangler.jsonc', import.meta.url), 'utf8');
  // LINK_ENABLED is dashboard-owned; keep_vars must stay so a release cannot drop it.
  assert.match(wrangler, /"keep_vars": true/);
  assert.match(wrangler, /LINK_ENABLED: "private" admits only LINK_OWNER_EMAIL/);
  const llms = readFileSync(new URL('../../site/jacocode.com/public/llms.txt', import.meta.url), 'utf8');
  assert.match(llms, /^# JACOcode\r?\n/);
  assert.match(llms, /https:\/\/jacocode\.com\/login/);
  assert.match(llms, /no public hosted Aura API/);
  assert.match(llms, /not end-to-end encrypted/);
});

test('the Windows host shows a JACO Link pairing code and approval link in Devices, through local-only routes', () => {
  const card = readFileSync('runtime/src/components/JacoLinkCard.tsx', 'utf8');
  const devices = readFileSync('runtime/src/components/DevicesView.tsx', 'utf8');
  assert.match(devices, /import \{ JacoLinkCard \} from '\.\/JacoLinkCard'/);
  assert.match(devices, /\{!viewer\.remote && <JacoLinkCard \/>\}/, 'pairing must not be offered to a remote viewer');
  for (const route of ['link/status', "link/' + path"]) assert.ok(card.includes('/api/aura/workbench/' + route), route);
  assert.match(card, /status\.pairing\.code/);
  assert.match(card, /status\.pairing\.approvalUrl/);
  assert.doesNotMatch(card, /hostToken|pollToken/, 'the card never handles Link credentials');
  const server = readFileSync('runtime/server.ts', 'utf8');
  for (const p of ['status', 'start', 'stop'])
    assert.match(server, new RegExp(`app\\.(get|post)\\('/api/aura/workbench/link/${p}', requireLocalUiSameOrigin`));
});

test('Render is retired as a Link path: no live entry point or host trust points at a Render relay', () => {
  const files = ['site/jacocode.com/worker.mjs', 'site/jacocode.com/public/download/JACO-Cloud.cmd',
    'site/jacocode.com/public/index.html', 'runtime/src/server/connected/jacoLinkHost.mjs', 'runtime/server.ts'];
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /onrender\.com|cloud\.jacocode\.com/, f);
  assert.match(readFileSync('docs/architecture/LINK_CONTROL_PLANE.md', 'utf8'), /Cloudflare is production/);
});

test('the install page starts the Windows installer download by itself and tells when the computer connected', () => {
  const html = readFileSync('site/jacocode.com/public/link/install.html', 'utf8');
  const js = readFileSync('site/jacocode.com/public/link/install.js', 'utf8');
  assert.match(html, /href="\/download\/JACO-Setup\.exe"/, 'the manual button points at the same installer');
  assert.match(html, /src="\/link\/install\.js"/, 'no inline script: the site CSP only allows its own scripts');
  assert.match(js, /FILE = '\/download\/JACO-Setup\.exe'/);
  assert.match(js, /a\.click\(\)/, 'the download starts without a click');
  assert.match(js, /!windows/, 'other systems are not given a Windows installer on their own');
  assert.match(js, /\/link\/v1\/hosts/, 'the page waits for the computer to connect');
  assert.doesNotMatch(html + js, /\.cmd/, 'a real setup program, not a script');
});

test('the Windows Setup shows the same terms and version as the site and asks for full access on its own page', async () => {
  const { TERMS_VERSION } = await import('../../site/jacocode.com/terms.mjs');
  const txt = readFileSync('windows/product/terms-full-access.txt', 'utf8');
  const terms = readFileSync('site/jacocode.com/public/link/terms.html', 'utf8');
  const iss = readFileSync('windows/product/JACO.iss', 'utf8');
  assert.match(txt, new RegExp('Terms version: ' + TERMS_VERSION + ' '), 'change terms.mjs and the setup text together');
  for (const id of ['t2', 't3']) {
    const sentence = new RegExp('<h2 id="' + id + '"[^>]*>.*?</h2>\\s*<p data-sv="[^"]*">([^<]+)</p>', 's').exec(terms)[1].trim();
    assert.ok(txt.includes(sentence.replace(/&[a-z]+;/g, '')) || txt.includes(sentence), 'section ' + id + ' is the same text');
  }
  assert.match(iss, /LicenseFile=\{#SourcePath\}terms-full-access\.txt/);
  assert.match(iss, /CreateInputOptionPage\(wpLicense, 'Full access to this computer'/);
  assert.match(iss, /if not FullAccessPage\.Values\[0\]/);
  const wf = readFileSync('.github/workflows/jaco-windows-release.yml', 'utf8');
  assert.match(wf, /JACO-Setup-win-x64\.exe/);
  assert.match(readFileSync('site/jacocode.com/worker.mjs', 'utf8'), /releases\/latest\/download\/JACO-Setup-win-x64\.exe/);
});
