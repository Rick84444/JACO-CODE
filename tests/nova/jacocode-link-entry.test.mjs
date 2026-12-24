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
  const { default: worker, LINK_REMOTE } = await import('../../site/jacocode.com/worker.mjs');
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
  assert.match(wrangler, /"vars": \{ "LINK_ENABLED": "1" \}/);
  const llms = readFileSync(new URL('../../site/jacocode.com/public/llms.txt', import.meta.url), 'utf8');
  assert.match(llms, /^# JACO\n/);
  assert.match(llms, /https:\/\/jacocode\.com\/login/);
  assert.match(llms, /no public hosted Aura API/);
  assert.match(llms, /not end-to-end encrypted/);
});
