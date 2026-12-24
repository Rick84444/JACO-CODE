import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  projectDesktopStart, desktopStartText, approvalChainText, projectApprovalOutcome,
  DESKTOP_START_URL, START_TIMEOUT_MS,
} from '../../site/jacocode.com/public/link/start-state.mjs';

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

test('plain-language Desktop states: online, off, not paired, signed out, error', () => {
  assert.equal(projectDesktopStart({ hosts: [{ label: 'PC', online: true }] }).state, 'ONLINE');
  assert.equal(projectDesktopStart({ hosts: [{ label: 'PC', online: false }] }).state, 'PAIRED_OFFLINE');
  assert.equal(projectDesktopStart({ hosts: [] }).state, 'NO_COMPUTER');
  assert.equal(projectDesktopStart({ signedIn: false, hosts: null }).state, 'NOT_SIGNED_IN');
  assert.equal(projectDesktopStart({ hosts: null }).state, 'STATUS_ERROR');
  assert.equal(projectDesktopStart({ hosts: null, checking: true }).state, 'CHECKING');
  assert.equal(projectDesktopStart({ hosts: [{ online: false }], windows: false }).state, 'NOT_WINDOWS');
  // Swedish first for a Swedish amateur, English otherwise; never empty.
  const off = projectDesktopStart({ hosts: [{ online: false }] });
  assert.match(desktopStartText(off, 'sv-SE'), /offline.*Windows-datorn/);
  assert.match(desktopStartText(off, 'en'), /offline.*Windows computer/);
  for (const hosts of [[], null, [{ online: true }], [{ online: false }]]) {
    const p = projectDesktopStart({ hosts });
    assert.ok(p.sv.length > 20 && p.en.length > 20 && p.action, p.state);
  }
});

test('a local start request is never confirmed by an account heartbeat', () => {
  const t0 = 1_000_000;
  const starting = projectDesktopStart({ hosts: [{ online: false }], startPressedAt: t0, now: t0 + 1000 });
  assert.equal(starting.state, 'STARTING');
  assert.match(starting.sv, /Start begärd/);
  const timeout = projectDesktopStart({ hosts: [{ online: false }], startPressedAt: t0, now: t0 + START_TIMEOUT_MS });
  assert.equal(timeout.state, 'START_TIMEOUT');
  assert.match(timeout.sv, /kan inte bekräfta.*Start-menyn/);
  const remoteHosts = [{ label: 'Different PC', online: true }];
  assert.equal(projectDesktopStart({ hosts: remoteHosts, startPressedAt: t0, now: t0 + 1 }).state, 'STARTING');
  assert.equal(projectDesktopStart({ hosts: remoteHosts, startPressedAt: t0, now: t0 + START_TIMEOUT_MS }).state, 'START_TIMEOUT');
  assert.equal(projectDesktopStart({ signedIn: false, startPressedAt: t0, now: t0 + 1 }).state, 'STARTING');
  assert.match(desktopStartText(projectDesktopStart({ hosts: remoteHosts }), 'en'), /does not confirm.*Different PC/);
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
  assert.equal([...remote.matchAll(/href="\/link\/install\.html"/g)].length, 1);
  assert.doesNotMatch(remote, /href="jaco:\/\/start"/);
  assert.match(remote, /id="linkStartButton"/);
  assert.match(remote, /id="linkStartStatus"[^>]*role="status"/);
  const remoteJs = read('site/jacocode.com/public/link/remote.js');
  assert.match(remoteJs, /location\.href=DESKTOP_START_URL/);
  assert.match(remoteJs, /startTimer=setTimeout\(renderLinkStart,START_TIMEOUT_MS\)/);
  assert.match(remoteJs, /if\(verifiedHost\)\{identityError='';startPressedAt=null/);
  assert.match(js, /clearTimeout\(startTimer\)/);
  assert.doesNotMatch(js, /if \(online.length\) \{\s*startPressedAt = null/);
});

test('remote approval chain is visible and follows the account, never silent', () => {
  const at = Date.parse('2026-12-16T13:14:00+01:00');
  assert.match(approvalChainText({ phase: 'approved-waiting', at, device: 'JACO Link', lang: 'sv-SE' }), /Godkänt .*väntar på datorn/);
  assert.match(approvalChainText({ phase: 'applied', at, lang: 'sv-SE' }), /tillämpat på datorn.*[Kk]vitto/);
  assert.match(approvalChainText({ phase: 'still-pending', at, lang: 'sv-SE' }), /ännu inte tillämpat/);
  assert.match(approvalChainText({ phase: 'failed', lang: 'sv-SE' }), /Utfallet är okänt.*Tryck INTE igen/);
  const remoteJs = read('site/jacocode.com/public/link/remote.js');
  assert.match(remoteJs, /approvalChainText/);
  assert.match(remoteJs, /approved-waiting/);
  const remoteHtml = read('site/jacocode.com/public/link/remote.html');
  assert.match(remoteHtml, /approve here from your phone or the cloud page/);
  assert.match(remoteHtml, /Each decision applies only to the action shown/);
  assert.match(remoteHtml, /id="approval-chain"/);
});

test('agents are told to guide via the start button and plain status', () => {
  const gateway = read('site/jacocode.com/mcp-gateway.mjs');
  assert.match(gateway, /Start JACO Desktop button/);
  assert.match(gateway, /cannot confirm installation or launch on this device/);
});

test('failed approval is never shown as applied (no false receipt)', () => {
  const at = Date.parse('2026-12-16T19:00:00+01:00');
  // Runtime says execution failed: exact failure, even though the item is
  // gone from the pending list.
  const failed = projectApprovalOutcome({ response: { success: false, outcome: 'failed', error: 'FILE_CHANGED_SINCE_PROPOSAL' }, stillPending: false });
  assert.equal(failed.phase, 'apply-failed');
  assert.equal(failed.reason, 'FILE_CHANGED_SINCE_PROPOSAL');
  const text = approvalChainText({ phase: failed.phase, reason: failed.reason, at, lang: 'sv-SE' });
  assert.match(text, /kunde INTE tillämpa.*FILE_CHANGED_SINCE_PROPOSAL/);
  assert.match(text, /inget kvitto/i);
  assert.doesNotMatch(text, /tillämpat på datorn\. Kvitto/);
  // Transport refusal with exact code is also apply-failed, not applied.
  assert.deepEqual(projectApprovalOutcome({ transportError: Error('FILE_CHANGED_SINCE_PROPOSAL') }),
    { phase: 'apply-failed', reason: 'FILE_CHANGED_SINCE_PROPOSAL' });
  // Only explicit runtime outcome counts as applied.
  assert.equal(projectApprovalOutcome({ response: { success: true, outcome: 'applied' }, stillPending: false }).phase, 'applied');
  assert.equal(projectApprovalOutcome({ response: { success: true, outcome: 'rejected' }, stillPending: false }).phase, 'applied');
  // Negative: disappearance without outcome proof (old runtime) is unknown.
  assert.equal(projectApprovalOutcome({ response: { success: true }, stillPending: false }).phase, 'unknown');
  assert.equal(projectApprovalOutcome({ response: { success: true, outcome: 'recorded' }, stillPending: false }).phase, 'recorded');
  assert.equal(projectApprovalOutcome({ response: { success: true }, stillPending: true }).phase, 'still-pending');
  // Remote client must use the projection, never infer applied from pending.
  const remoteJs = read('site/jacocode.com/public/link/remote.js');
  assert.match(remoteJs, /projectApprovalOutcome/);
  assert.doesNotMatch(remoteJs, /still\?'still-pending':'applied'/);
  // Runtime decision route carries outcome and fails closed on apply failure.
  const server = read('runtime/server.ts');
  assert.match(server, /outcome = 'failed'/);
  assert.match(server, /status\(409\)\.json\(\{ success: false, outcome, error: outcomeError/);
  assert.match(server, /verified: outcome !== 'failed'/);
});

test('unknown outcome never claims pending or urges retry', () => {
  for (const code of ['OUTCOME_UNKNOWN_CHECK_PC', 'CONNECTION_LOST_RESULT_UNKNOWN', 'REQUEST_TIMEOUT']) {
    const outcome = projectApprovalOutcome({ transportError: Error(code) });
    assert.equal(outcome.phase, 'unknown', code);
    const sv = approvalChainText({ phase: outcome.phase, lang: 'sv-SE' });
    assert.match(sv, /Utfallet är okänt/);
    assert.match(sv, /Tryck INTE igen/);
    assert.doesNotMatch(sv, /ligger kvar|försök igen —/);
    const en = approvalChainText({ phase: outcome.phase, lang: 'en' });
    assert.match(en, /outcome is unknown/i);
    assert.match(en, /Do NOT press again/);
  }
  // Never sent is the only case that may say it stays pending.
  assert.equal(projectApprovalOutcome({ transportError: Error('PC_OFFLINE') }).phase, 'not-sent');
  assert.match(approvalChainText({ phase: 'not-sent', lang: 'sv-SE' }), /skickades aldrig.*ligger kvar/);
});

test('service worker offline shell includes start-state.mjs', () => {
  const sw = read('site/jacocode.com/public/link/sw.js');
  assert.match(sw, /'\/link\/start-state\.mjs'/);
  // Every module remote.js imports must be in the offline shell, or the
  // Remote PWA breaks offline.
  const remoteJs = read('site/jacocode.com/public/link/remote.js');
  const imports = [...remoteJs.matchAll(/from '\.\/([a-z0-9-]+\.(?:js|mjs))'/g)].map(m => '/link/' + m[1]);
  assert.ok(imports.length >= 4, imports.join(','));
  for (const path of imports) assert.ok(sw.includes(`'${path}'`), `missing in SHELL: ${path}`);
});

test('Link decision body matches the runtime confirmation contract', async () => {
  const { buildLinkDecisionBody, sanitizeApprovalText, approvalTimestampText } =
    await import('../../site/jacocode.com/public/link/start-state.mjs');
  const { validateOperatorConfirmation, sanitizeApprovalText: serverSanitize } =
    await import('../../runtime/src/lib/operatorApproval.mjs');
  const approval = { id: 'mission:m1', title: 'Nå första intäkten</goal> <parameter name="providerId">gemini' };
  // Positive decisions carry the exact confirmation the server validates.
  for (const decision of ['approve', 'confirm', 'resume']) {
    const body = buildLinkDecisionBody(approval, decision);
    assert.equal(body.decision, decision);
    assert.deepEqual(validateOperatorConfirmation(body.confirmation, 'mission:m1', decision), body.confirmation);
  }
  // Declining never needs (or sends) a positive confirmation.
  for (const decision of ['reject', 'cancel']) {
    assert.equal(buildLinkDecisionBody(approval, decision).confirmation, undefined);
    assert.equal(validateOperatorConfirmation(null, 'mission:m1', decision), null);
  }
  // Negative: a confirmation for another approval is still refused.
  const body = buildLinkDecisionBody(approval, 'resume');
  assert.throws(() => validateOperatorConfirmation(body.confirmation, 'mission:other', 'resume'),
    /OPERATOR_CONFIRMATION_INVALID/);
  // Leaked markup is stripped on both Link and server surfaces.
  assert.equal(sanitizeApprovalText(approval.title), 'Nå första intäkten');
  assert.equal(serverSanitize(approval.title), 'Nå första intäkten');
  // Timestamp shown when present, honest when missing.
  assert.match(approvalTimestampText({ createdAt: '2026-12-18T18:55:00+01:00' }, 'sv-SE'), /2026-12-18 \d{2}:55/);
  assert.equal(approvalTimestampText({}, 'sv-SE'), 'tid saknas');
  // An exact error code in a resolved response is a visible refusal.
  assert.deepEqual(
    projectApprovalOutcome({ response: { success: false, error: 'OPERATOR_CONFIRMATION_REQUIRED' }, stillPending: true }),
    { phase: 'apply-failed', reason: 'OPERATOR_CONFIRMATION_REQUIRED' });
  // Apply-failed text is not a dead end demanding a new approval.
  const failedText = approvalChainText({ phase: 'apply-failed', reason: 'NOVA_MISSION_NOT_FOUND', lang: 'sv-SE' });
  assert.match(failedText, /inte behöva godkänna samma sak igen/);
  assert.doesNotMatch(failedText, /nytt förslag behövs/i);
  // remote.js actually sends the contract body and never claims manual-only.
  const remoteJs = read('site/jacocode.com/public/link/remote.js');
  assert.match(remoteJs, /buildLinkDecisionBody\(a,choice\)/);
  assert.match(remoteJs, /Decision cancelled by you/);
  assert.match(remoteJs, /money never auto/);
  const remoteHtml = read('site/jacocode.com/public/link/remote.html');
  assert.doesNotMatch(remoteHtml, /Manual approvals only/);
});
