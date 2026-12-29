import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../../site/jacocode.com/public/index.html', import.meta.url), 'utf8');
test('Android onboarding is Cloud-first and explicitly a preview', () => {
  const section = /<section id="link"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1];
  assert.ok(section, 'Link entry section must exist');
  assert.match(html, /href="#link">JACO Link<\/a>/);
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
  assert.match(html, /id="signin" href="\/login">Sign in<\/a>/);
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

test('Windows setup is available by explicit click, never on a page visit', () => {
  const html = readFileSync('site/jacocode.com/public/link/install.html', 'utf8');
  const js = readFileSync('site/jacocode.com/public/link/install.js', 'utf8');
  assert.match(html, /id="download"[^>]*href="\/download\/JACO-Setup\.exe"/);
  assert.match(html, /id="download-lite"[^>]*href="\/install\.ps1"/);
  assert.ok(html.indexOf('id="download"') < html.indexOf('id="download-lite"'));
  assert.match(html, /not the full Desktop installation/);
  assert.match(html, /releases\/latest/);
  assert.match(html, /src="\/link\/install\.js"/);
  assert.doesNotMatch(html + js, /\.click\(\)|download starts by itself|startDownload/);
  assert.match(html, /Start menu/);
});

test('install page shows the terms link before the download button', () => {
  const html = readFileSync('site/jacocode.com/public/link/install.html', 'utf8');
  assert.match(html, /id="terms-link" href="\/link\/terms\.html"/);
  assert.ok(html.indexOf('id="terms-link"') < html.indexOf('id="download"'));
});

test('install page never confuses account presence with this device, including repeat visits', async () => {
  const rawJs = readFileSync('site/jacocode.com/public/link/install.js', 'utf8');
  // install.js imports the pure start-state projection; inline it for the VM.
  const projection = readFileSync('site/jacocode.com/public/link/start-state.mjs', 'utf8')
    .replace(/^export /gm, '');
  const js = projection + rawJs.replace(/^import .*$/m, '');
  const { runInNewContext } = await import('node:vm');
  const cases = [
    { status: 401, hosts: [], expected: /until you sign in/ },
    { status: 200, hosts: [{ label: 'Offline PC', online: false }], expected: /No reinstall is needed/ },
    { status: 200, hosts: [{ label: 'Another PC', online: true }], expected: /Another PC.*does not confirm JACO is installed on this device/ },
    { status: 200, hosts: [], expected: /Start JACO if it is already installed/ },
  ];
  for (const { status, hosts, expected } of cases) {
    for (let visit = 0; visit < 2; visit += 1) {
      const nodes = new Map(), timers = [];
      const document = {
        createElement: () => ({}),
        getElementById(id) {
          if (!nodes.has(id)) nodes.set(id, { textContent: '', addEventListener() {}, replaceChildren(...children) { this.children = children; } });
          return nodes.get(id);
        },
      };
      const fetch = async path => {
        assert.equal(path, '/link/v1/hosts');
        return { status, ok: status === 200, json: async () => ({ hosts }) };
      };
      await runInNewContext(js, {
        document, fetch, AbortSignal, navigator: { platform: 'Win32', userAgent: 'Windows' },
        setTimeout: fn => timers.push(fn),
      });
      assert.match(nodes.get('done-text').textContent, expected);
      assert.equal(timers.length, 1, 'polling stays useful after account status changes');
      if (status === 401) assert.match(nodes.get('account').children[1].href, /^\/auth\/google\?next=/);
    }
  }
});

test('Windows Setup explains local installation without invoking remote consent', () => {
  const onboarding = readFileSync('windows/product/install-local.txt', 'utf8');
  const iss = readFileSync('windows/product/JACO.iss', 'utf8');
  assert.match(iss, /InfoBeforeFile=\{#SourcePath\}install-local\.txt/);
  assert.doesNotMatch(iss, /FullAccessPage|terms-full-access|CreateInputOptionPage/);
  assert.match(onboarding, /No account, model provider, or assistant connection is required to install/);
  assert.match(onboarding, /Setup does not grant remote read or write access/);
  assert.match(onboarding, /To use ChatGPT, Claude, or another remote assistant later/);
  assert.match(onboarding, /any write approval is separate/);
  assert.match(readFileSync('windows/product/Prepare-Release.ps1', 'utf8'), /'package\.json', 'package-lock\.json', 'LICENSE'/);
  const wf = readFileSync('.github/workflows/jaco-windows-release.yml', 'utf8');
  assert.match(wf, /JACO-Setup-win-x64\.exe/);
  assert.match(readFileSync('site/jacocode.com/worker.mjs', 'utf8'), /releases\/latest\/download\/JACO-Setup-win-x64\.exe/);
});

test('Devices defaults to local guidance and separates pairing, workspace access and connection writes', () => {
  const card = readFileSync('runtime/src/components/JacoLinkCard.tsx', 'utf8');
  assert.match(card, /useState<'local' \| 'manual' \| 'guided'>\('local'\)/);
  assert.match(card, /Connect it myself/);
  assert.match(card, /Let Aura guide me/);
  assert.match(card, /manually import existing JACO keys from Windows Credential Manager/);
  assert.match(card, /external assistant needs a separate OAuth connection/);
  assert.equal(card.match(/act\('start'\)/g)?.length, 1, 'pairing is started in the click handler only');
  assert.match(card, /onClick=\{\(\) => void act\('start'\)\}/);
  assert.match(card, /if \(connected\) void loadConnections\(\)/);
  assert.match(card, /scope: \['read', 'write', 'edit'\]/, 'new file mandates do not grant command, process or activation permissions');
  assert.match(card, /if \(access === 'read' && mandate\) return/, 'a preserved mandate cannot be relabeled read-only');
  assert.match(card, /Approve write access/);
  assert.match(card, /onClick=\{\(\) => void share\(pendingWriteConnection, 'full'\)\}/);
});

test('Link terms explain scoped consent and do not claim a billing deployment', () => {
  const page = readFileSync('site/jacocode.com/public/link/terms.html', 'utf8');
  assert.match(page, /does not create a file mandate or give an assistant general access/);
  assert.match(page, /choose the permissions as described in section 2/i);
  assert.match(page, /Owner is not liable for problems it may cause/);
  assert.match(page, /If payment is available/);
  assert.doesNotMatch(page, /I give full access|Payment is not switched on yet/);
});
