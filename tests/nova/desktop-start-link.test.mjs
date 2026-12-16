import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  projectDesktopStart, desktopStartText, approvalChainText,
  DESKTOP_START_URL, START_TIMEOUT_MS,
} from '../../site/jacocode.com/public/link/start-state.mjs';

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

test('plain-language Desktop states: online, off, not paired, signed out, error', () => {
  assert.equal(projectDesktopStart({ hosts: [{ label: 'PC', online: true }] }).state, 'ONLINE');
  assert.equal(projectDesktopStart({ hosts: [{ label: 'PC', online: false }] }).state, 'PAIRED_OFFLINE');
  assert.equal(projectDesktopStart({ hosts: [] }).state, 'NO_COMPUTER');
  assert.equal(projectDesktopStart({ signedIn: false, hosts: null }).state, 'NOT_SIGNED_IN');
  assert.equal(projectDesktopStart({ hosts: null }).state, 'STATUS_ERROR');
  assert.equal(projectDesktopStart({ hosts: [{ online: false }], windows: false }).state, 'NOT_WINDOWS');
  // Swedish first for a Swedish amateur, English otherwise; never empty.
  const off = projectDesktopStart({ hosts: [{ online: false }] });
  assert.match(desktopStartText(off, 'sv-SE'), /avstängd.*stora knappen/);
  assert.match(desktopStartText(off, 'en'), /off.*big button/);
  for (const hosts of [[], null, [{ online: true }], [{ online: false }]]) {
    const p = projectDesktopStart({ hosts });
    assert.ok(p.sv.length > 20 && p.en.length > 20 && p.action, p.state);
  }
});

test('start press answers at once, then exact timeout instead of silence', () => {
  const t0 = 1_000_000;
  const starting = projectDesktopStart({ hosts: [{ online: false }], startPressedAt: t0, now: t0 + 1000 });
  assert.equal(starting.state, 'STARTING');
  assert.match(starting.sv, /Startar JACO Desktop/);
  const timeout = projectDesktopStart({ hosts: [{ online: false }], startPressedAt: t0, now: t0 + START_TIMEOUT_MS });
  assert.equal(timeout.state, 'START_TIMEOUT');
  assert.match(timeout.sv, /inte installerat|avböjde/);
  assert.match(timeout.sv, /Inget har gått sönder/);
  // Online always wins over a pending start press.
  assert.equal(projectDesktopStart({ hosts: [{ label: 'PC', online: true }], startPressedAt: t0, now: t0 + 999999 }).state, 'ONLINE');
  assert.equal(DESKTOP_START_URL, 'jaco://start');
});

test('installer registers the jaco:// protocol handler per user, launch only', () => {
  const iss = read('windows/product/JACO.iss');
  assert.match(iss, /Software\\Classes\\jaco"; ValueType: string; ValueName: "URL Protocol"/);
  assert.match(iss, /Software\\Classes\\jaco\\shell\\open\\command/);
  assert.match(iss, /JACO-launch\.vbs"" ""%1""/);
  assert.match(iss, /uninsdeletekey/);
  const vbs = read('windows/product/JACO-launch.vbs');
  // The URL is never forwarded to PowerShell or any shell.
  assert.doesNotMatch(vbs, /command = command & .*Arguments/);
  assert.match(vbs, /never passed to PowerShell/);
});

test('web pages show one big start path and Desktop as the main system', () => {
  const install = read('site/jacocode.com/public/link/install.html');
  assert.match(install, /id="start-desktop"[^>]*href="jaco:\/\/start"/);
  assert.match(install, /id="desktop-status"/);
  assert.match(install, /Desktop on your computer is the main system/);
  const js = read('site/jacocode.com/public/link/install.js');
  assert.match(js, /projectDesktopStart/);
  assert.doesNotMatch(js, /\.click\(\)/);
  const remote = read('site/jacocode.com/public/link/remote.html');
  assert.match(remote, /href="jaco:\/\/start"/);
  assert.match(remote, /main system; this page only opens it/);
});

test('remote approval chain is visible and follows the account, never silent', () => {
  const at = Date.parse('2026-12-16T13:14:00+01:00');
  assert.match(approvalChainText({ phase: 'approved-waiting', at, device: 'JACO Link', lang: 'sv-SE' }), /Godkänt .*väntar på datorn/);
  assert.match(approvalChainText({ phase: 'applied', at, lang: 'sv-SE' }), /tillämpat på datorn.*[Kk]vitto/);
  assert.match(approvalChainText({ phase: 'still-pending', at, lang: 'sv-SE' }), /ännu inte tillämpat/);
  assert.match(approvalChainText({ phase: 'failed', lang: 'sv-SE' }), /kunde inte bekräftas.*inget har godkänts automatiskt/i);
  const remoteJs = read('site/jacocode.com/public/link/remote.js');
  assert.match(remoteJs, /approvalChainText/);
  assert.match(remoteJs, /approved-waiting/);
  const remoteHtml = read('site/jacocode.com/public/link/remote.html');
  assert.match(remoteHtml, /approve here from your phone or the cloud page/);
  assert.match(remoteHtml, /no agent can stop it/);
  assert.match(remoteHtml, /id="approval-chain"/);
});

test('agents are told to guide via the start button and plain status', () => {
  const gateway = read('site/jacocode.com/mcp-gateway.mjs');
  assert.match(gateway, /Start JACO Desktop button/);
  assert.match(gateway, /online, off, or not installed/);
});
