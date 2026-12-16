// JACO Desktop is the main system and the start. This web page only opens it
// and shows its status in plain language; it never controls anything itself.
// Status and memory truth live in the runtime on the computer. Nothing here
// is a separate agent or motor that can block the start: every state says
// exactly what is happening and what the next step is, never silence.
//
// A chat agent can use the same projection: read the account hosts, project
// the state, tell the user the one next step, and re-check. Starting an
// installed Desktop from the web uses the jaco:// protocol handler
// (deep link) registered by the Windows installer; it only launches Desktop.

export const DESKTOP_START_URL = 'jaco://start';
export const START_TIMEOUT_MS = 45000;

const TEXT = {
  ONLINE: {
    sv: 'JACO Desktop är online. Allt är igång — gå tillbaka till chatten eller öppna Remote.',
    en: 'JACO Desktop is online. Everything is running — go back to your chat or open Remote.',
    action: 'open-remote',
  },
  STARTING: {
    sv: 'Startar JACO Desktop på datorn… Godkänn i webbläsaren om den frågar. Den här sidan uppdateras själv när datorn är online.',
    en: 'Starting JACO Desktop on the computer… Approve in the browser if it asks. This page updates itself when the computer is online.',
    action: 'wait',
  },
  START_TIMEOUT: {
    sv: 'Datorn svarade inte. JACO är troligen inte installerat på den här datorn, eller så avböjde webbläsaren starten. Installera nedan, eller starta JACO CODE från Start-menyn. Inget har gått sönder.',
    en: 'The computer did not answer. JACO is probably not installed on this computer, or the browser declined the start. Install below, or start JACO CODE from the Start menu. Nothing is broken.',
    action: 'install-or-start-menu',
  },
  PAIRED_OFFLINE: {
    sv: 'Din dator är kopplad men JACO Desktop är avstängd. Tryck på den stora knappen så startar den. Ingen ominstallation behövs.',
    en: 'Your computer is paired but JACO Desktop is off. Press the big button to start it. No reinstall is needed.',
    action: 'start-desktop',
  },
  NO_COMPUTER: {
    sv: 'Ingen dator är kopplad till kontot än. Är JACO installerat på den här datorn: tryck på stora knappen, så startar Desktop och visar hur du kopplar. Annars installera nedan först.',
    en: 'No computer is paired with this account yet. If JACO is installed on this computer, press the big button: Desktop starts and shows how to pair. Otherwise install below first.',
    action: 'start-or-install',
  },
  NOT_SIGNED_IN: {
    sv: 'Logga in med Google så ser sidan om din dator är online. Inloggningen installerar ingenting.',
    en: 'Sign in with Google so this page can see whether your computer is online. Signing in installs nothing.',
    action: 'sign-in',
  },
  STATUS_ERROR: {
    sv: 'Kunde inte kontrollera datorns status just nu. Det betyder inte att något är fel på datorn. Sidan försöker igen själv; du kan också starta JACO CODE från Start-menyn.',
    en: 'Could not check the computer status right now. That does not mean anything is wrong on the computer. This page retries by itself; you can also start JACO CODE from the Start menu.',
    action: 'retry',
  },
  NOT_WINDOWS: {
    sv: 'JACO Desktop körs på Windows. Öppna den här sidan på Windows-datorn du vill använda, eller godkänn och följ arbetet härifrån mobilen när datorn är online.',
    en: 'JACO Desktop runs on Windows. Open this page on the Windows computer you want to use, or approve and follow the work from your phone once that computer is online.',
    action: 'open-on-windows',
  },
};

// hosts: account hosts from /link/v1/hosts (null = not checked / error).
// signedIn: false only on a verified 401. startPressedAt: ms epoch or null.
export function projectDesktopStart({ signedIn = true, hosts = null, windows = true, startPressedAt = null, now = Date.now() } = {}) {
  let state;
  const online = Array.isArray(hosts) ? hosts.filter(h => h?.online === true) : [];
  if (online.length) state = 'ONLINE';
  else if (!signedIn) state = 'NOT_SIGNED_IN';
  else if (startPressedAt != null && windows) {
    state = now - startPressedAt >= START_TIMEOUT_MS ? 'START_TIMEOUT' : 'STARTING';
  } else if (!windows && Array.isArray(hosts) && hosts.length && !online.length) state = 'NOT_WINDOWS';
  else if (!Array.isArray(hosts)) state = 'STATUS_ERROR';
  else if (hosts.length) state = windows ? 'PAIRED_OFFLINE' : 'NOT_WINDOWS';
  else state = windows ? 'NO_COMPUTER' : 'NOT_WINDOWS';
  const labels = online.map(h => (typeof h.label === 'string' && h.label ? h.label : 'Windows computer'));
  return { state, ...TEXT[state], onlineLabels: labels };
}

export function desktopStartText(projection, lang = 'en') {
  const base = String(lang || 'en').toLowerCase().startsWith('sv') ? projection.sv : projection.en;
  return projection.state === 'ONLINE' && projection.onlineLabels?.length
    ? `${base} (${projection.onlineLabels.join(', ')})`
    : base;
}

// Remote approval: the approval follows the user/account, not the device.
// Dick approves from the phone or the cloud page; no agent may stop or block
// the flow. The visible chain is APPROVED (time/device) -> waiting for the
// computer -> applied -> receipt. Approving requires the computer online
// today because the decision is applied by the runtime; if it is offline the
// chain must say so exactly instead of failing silently.
export function approvalChainText({ phase, decision = 'approve', at = null, device = null, lang = 'en', reason = null } = {}) {
  const sv = String(lang || 'en').toLowerCase().startsWith('sv');
  const when = at ? new Date(at).toLocaleTimeString(sv ? 'sv-SE' : 'en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  const from = device ? (sv ? ` från ${device}` : ` from ${device}`) : '';
  const approved = decision === 'approve' || decision === 'confirm' || decision === 'resume';
  if (phase === 'approved-waiting') {
    return sv
      ? `${approved ? 'Godkänt' : 'Beslutat'} ${when}${from} — väntar på datorn. Stäng inte sidan förrän kvittot syns.`
      : `${approved ? 'Approved' : 'Decided'} ${when}${from} — waiting for the computer. Keep this page open until the receipt shows.`;
  }
  if (phase === 'applied') {
    return sv
      ? `${approved ? 'Godkänt' : 'Beslutat'} ${when}${from} — tillämpat på datorn. Kvitto finns i Desktop/Gameboard.`
      : `${approved ? 'Approved' : 'Decided'} ${when}${from} — applied on the computer. The receipt is in Desktop/Gameboard.`;
  }
  if (phase === 'still-pending') {
    return sv
      ? `${approved ? 'Godkänt' : 'Beslutat'} ${when}${from} — datorn har ännu inte tillämpat det. Det ligger kvar som väntande; inget har utförts dubbelt.`
      : `${approved ? 'Approved' : 'Decided'} ${when}${from} — the computer has not applied it yet. It stays pending; nothing ran twice.`;
  }
  if (phase === 'apply-failed') {
    const code = reason ? ` (${reason})` : '';
    return sv
      ? `${approved ? 'Godkänt' : 'Beslutat'} ${when}${from} — datorn kunde INTE tillämpa det${code}. Inget har utförts och det är inget kvitto. Ett nytt förslag behövs innan du godkänner igen.`
      : `${approved ? 'Approved' : 'Decided'} ${when}${from} — the computer could NOT apply it${code}. Nothing was carried out and this is not a receipt. A new proposal is needed before you approve again.`;
  }
  if (phase === 'recorded') {
    return sv
      ? `${approved ? 'Godkänt' : 'Beslutat'} ${when}${from} — beslutet är registrerat på datorn. Följ kvittot i Desktop/Gameboard; det är ännu inte bevisat tillämpat.`
      : `${approved ? 'Approved' : 'Decided'} ${when}${from} — the decision is recorded on the computer. Follow the receipt in Desktop/Gameboard; it is not yet proven applied.`;
  }
  if (phase === 'not-sent') {
    return sv
      ? 'Beslutet skickades aldrig — datorn var inte nåbar. Det ligger kvar som väntande och du kan försöka igen när datorn är online.'
      : 'The decision was never sent — the computer was not reachable. It stays pending and you can try again when the computer is online.';
  }
  if (phase === 'failed' || phase === 'unknown') {
    // The answer was lost on the way: the decision may already have reached
    // the computer and been applied. Never claim it is still pending and
    // never urge a retry before the pending list / receipt is checked.
    return sv
      ? 'Utfallet är okänt — svaret tappades på vägen. Beslutet kan redan ha nått datorn och tillämpats. Tryck INTE igen förrän du kontrollerat väntande beslut och kvittot i Desktop/Gameboard.'
      : 'The outcome is unknown — the answer was lost on the way. The decision may already have reached the computer and been applied. Do NOT press again until you have checked the pending decisions and the receipt in Desktop/Gameboard.';
  }
  return sv ? 'Väntar på ditt beslut.' : 'Waiting for your decision.';
}

// Project the approval chain from proof, never from disappearance. An item
// leaving the pending list is NOT proof it was applied: a failed execution
// (e.g. FILE_CHANGED_SINCE_PROPOSAL) also leaves the list. Only an explicit
// outcome from the runtime counts as applied; anything else is unknown.
export function projectApprovalOutcome({ response = null, stillPending = null, transportError = null } = {}) {
  if (transportError) {
    const code = String(transportError?.message || transportError);
    // Never sent: safe to say it stays pending. Exact runtime refusal: the
    // computer answered and did not apply it. Anything else: unknown.
    if (code === 'PC_OFFLINE' || code === 'REMOTE_BUSY') return { phase: 'not-sent', reason: code };
    if (/^[A-Z][A-Z0-9_]{2,}$/.test(code) && !code.includes('UNKNOWN') && code !== 'CONNECTION_LOST_RESULT_UNKNOWN' && code !== 'REQUEST_TIMEOUT') {
      return { phase: 'apply-failed', reason: code };
    }
    return { phase: 'unknown', reason: code };
  }
  const outcome = response?.outcome;
  if (outcome === 'failed' || response?.success === false) {
    return { phase: 'apply-failed', reason: response?.error || 'APPLY_FAILED' };
  }
  if (outcome === 'applied' || outcome === 'rejected') return { phase: 'applied', reason: null };
  if (stillPending === true) return { phase: 'still-pending', reason: null };
  if (outcome === 'recorded') return { phase: 'recorded', reason: null };
  // Gone from pending without outcome proof (old runtime): unknown, never applied.
  return { phase: 'unknown', reason: 'NO_OUTCOME_PROOF' };
}
