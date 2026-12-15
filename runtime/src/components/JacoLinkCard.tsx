import React, { useEffect, useState } from 'react';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { useUiLanguage } from '../i18n/UiLanguage';

// Pairs this computer with the JACO Link control plane on jacocode.com (Cloudflare).
// Uses only the local-only routes in runtime/server.ts (/api/aura/workbench/link/*); the status
// route never returns tokens, so this card only ever sees the one-time code and the approval link.
interface LinkStatus {
  state: string;
  error: string | null;
  configured: boolean;
  pairing: { code: string; approvalUrl: string; expiresAt: string } | null;
  remoteUrl: string;
}

type ShareAccess = 'off' | 'read' | 'full';
interface LinkConnection { id: string; name: string; role: string; command: string; fingerprint: string; available: boolean; changeable: boolean; access: ShareAccess; changed: boolean }

const PAIRING_STATES = new Set(['AWAITING_ACCOUNT_APPROVAL', 'PAIRING_RETRY', 'CONNECTING']);

export const JacoLinkCard: React.FC = () => {
  const { tr } = useUiLanguage();
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [unavailable, setUnavailable] = useState('');
  const [busy, setBusy] = useState(false);
  const [connections, setConnections] = useState<LinkConnection[]>([]);
  const [shareError, setShareError] = useState('');
  const [toolAccess, setToolAccess] = useState<'off' | 'read' | 'act'>('off');
  const [mission, setMission] = useState<{ goal: string; expiresAt: string } | null>(null);
  const [missionGoal, setMissionGoal] = useState('');
  const loadMission = () => fetch('/api/aura/workbench/link/workspace/mission', { signal: AbortSignal.timeout(10000) }).then(readAuraResponse)
    .then(body => { if (body.success) setMission(body.mission || null); }).catch(() => {});
  const changeMission = async (start: boolean) => {
    setBusy(true);
    try {
      const body = await fetch('/api/aura/workbench/link/workspace/mission', { method: start ? 'POST' : 'DELETE', headers: { 'content-type': 'application/json' }, body: start ? JSON.stringify({ goal: missionGoal, hours: 4 }) : undefined }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'LINK_MISSION_UNAVAILABLE');
      setShareError(''); setMissionGoal(''); await loadMission();
    } catch (e: any) { setShareError(String(e?.message || e)); }
    finally { setBusy(false); }
  };

  const load = async () => {
    try {
      const body = await fetch('/api/aura/workbench/link/status', { signal: AbortSignal.timeout(10000) }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'LINK_HOST_UNAVAILABLE');
      setStatus(body); setUnavailable('');
    } catch (e: any) { setUnavailable(String(e?.message || e)); }
  };
  // Poll faster while a code is waiting for approval in the browser.
  const waiting = Boolean(status?.pairing) || PAIRING_STATES.has(status?.state || '');
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), waiting ? 3000 : 15000);
    return () => clearInterval(t);
  }, [waiting]);

  const act = async (path: 'start' | 'stop') => {
    setBusy(true);
    try {
      const body = await fetch('/api/aura/workbench/link/' + path, { method: 'POST' }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'LINK_ACTION_FAILED');
      setStatus(body); setUnavailable('');
    } catch (e: any) { setUnavailable(String(e?.message || e)); }
    finally { setBusy(false); }
  };

  const connected = status?.state === 'CONNECTED';
  const loadConnections = async () => {
    try {
      const body = await fetch('/api/aura/workbench/link/connections/choices', { signal: AbortSignal.timeout(10000) }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'LINK_CONNECTIONS_UNAVAILABLE');
      setConnections(body.connections); setShareError('');
    } catch (e: any) { setShareError(String(e?.message || e)); }
  };
  useEffect(() => { void loadConnections(); }, [connected]);
  useEffect(() => {
    fetch('/api/aura/workbench/link/workspace/access', { signal: AbortSignal.timeout(10000) }).then(readAuraResponse)
      .then(body => { if (body.success) setToolAccess(body.access); }).catch(() => {});
    void loadMission();
  }, []);
  const chooseToolAccess = async (access: 'off' | 'read' | 'act') => {
    setBusy(true);
    try {
      const body = await fetch('/api/aura/workbench/link/workspace/access', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ access }) }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'LINK_WORKSPACE_UNAVAILABLE');
      setToolAccess(body.access); setShareError('');
    } catch (e: any) {
      const code = String(e?.message || e);
      setShareError(code === 'WORKSPACE_PROJECT_NOT_SELECTED'
        ? tr('Datorverktygen kunde inte skapa standardmappen. Öppna en projektmapp i JACO.', 'Computer tools could not create the default folder. Open a project folder in JACO.')
        : code === 'WORKSPACE_PROJECT_NOT_ALLOWED'
          ? tr('Välj en separat projektmapp. JACO:s datamapp kan inte delas.', 'Choose a separate project folder. JACO data folders cannot be shared.')
          : code);
    }
    finally { setBusy(false); }
  };
  const share = async (c: LinkConnection, access: ShareAccess) => {
    setBusy(true);
    try {
      const body = await fetch('/api/aura/workbench/link/connections/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ connection: c.id, access, fingerprint: c.fingerprint }) }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'LINK_CONNECTIONS_UNAVAILABLE');
      await loadConnections();
    } catch (e: any) {
      const code = String(e?.message || e);
      await loadConnections();
      setShareError(code.includes('CONNECTION_CHANGED') ? tr('Kopplingen har ändrats sedan listan lästes. Kontrollera den och välj igen.', 'The connection changed after the list was read. Check it and choose again.') : code);
    }
    finally { setBusy(false); }
  };
  return (
    <section className="jaco-link-pairing border border-neutral-800 bg-[#303133] rounded p-2 space-y-1.5 min-w-0" aria-label="JACO Link">
      <div className="flex items-center justify-between gap-2">
        <div className="text-neutral-100 font-semibold">JACO Link · jacocode.com</div>
        <span role="status" className={connected ? 'text-emerald-300' : 'text-neutral-400'}>{status ? status.state : '…'}</span>
      </div>
      <p className="text-neutral-300">{tr('Styr den här datorns Aura från mobilen eller en annan webbläsare. Aura körs fortfarande bara här; jacocode.com förmedlar förfrågningar över TLS (inte end-to-end-krypterat).', 'Control this computer\'s Aura from your phone or another browser. Aura still runs only here; jacocode.com relays requests over TLS (not end-to-end encrypted).')}</p>
      {unavailable && <p className="text-amber-300 break-all">{tr('JACO Link är inte tillgängligt:', 'JACO Link is unavailable:')} {unavailable}</p>}
      {status?.pairing ? (
        <div className="space-y-1">
          <div className="text-neutral-300">{tr('Parkopplingskod för den här datorn:', 'Pairing code for this computer:')}</div>
          <div className="jaco-link-code font-mono text-[16px] tracking-[0.12em] text-white text-center py-1 select-all break-all">{status.pairing.code}</div>
          <a href={status.pairing.approvalUrl} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline break-all">{tr('Godkänn på jacocode.com (logga in med Google)', 'Approve on jacocode.com (sign in with Google)')}</a>
          <div className="text-[9px] text-neutral-500">{tr('Koden gäller i 10 minuter, till', 'The code is valid for 10 minutes, until')} {new Date(status.pairing.expiresAt).toLocaleTimeString()}.</div>
        </div>
      ) : connected ? (
        <div className="space-y-1">
          <a href={status!.remoteUrl} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline break-all">{tr('Öppna JACO Link', 'Open JACO Link')}: {status!.remoteUrl}</a>
          <button disabled={busy} onClick={() => void act('stop')} className="block px-2 py-1 rounded bg-[#505153] text-neutral-200 text-[10px]">{tr('Koppla från', 'Disconnect')}</button>
        </div>
      ) : (
        <button disabled={busy || (!!unavailable && !status)} onClick={() => void act('start')}
          className="px-2 py-1 rounded bg-neutral-700 hover:bg-neutral-600 text-white text-[10px] disabled:opacity-40">
          {status?.configured ? tr('Återanslut till jacocode.com', 'Reconnect to jacocode.com') : tr('Anslut datorn till jacocode.com', 'Connect this computer to jacocode.com')}
        </button>
      )}
      <fieldset className="border-t border-neutral-800 pt-1.5 space-y-1 min-w-0" disabled={busy}>
        <legend className="text-neutral-200">{tr('Datorverktyg för assistenter', 'Computer tools for assistants')}</legend>
        <p className="text-[10px] text-neutral-400">{tr('Låt ChatGPT, Claude och andra assistenter på ditt JACO-konto läsa filer och föreslå ändringar i projektmappen du har öppnat. Välj åtkomst på nytt om du byter projekt. Hemligheter, .git och JACO:s eget tillstånd är spärrade. Filändringar tillämpas först när du godkänner dem i Approval Center. Kör kommandon själv i JACO-terminalen.', 'Let ChatGPT, Claude and other assistants on your JACO account read files and propose changes in the project folder you opened. Choose access again after switching projects. Secrets, .git and JACO state are blocked. File changes apply only after you approve them in the Approval Center. Run commands yourself in the local JACO Terminal.')}</p>
        <select aria-label={tr('Datorverktyg för assistenter', 'Computer tools for assistants')} value={toolAccess} onChange={e => void chooseToolAccess(e.target.value as 'off' | 'read' | 'act')} className="bg-neutral-800 text-neutral-100 rounded px-1 py-0.5">
          <option value="off">{tr('Av', 'Off')}</option>
          <option value="read">{tr('Läsa filer', 'Read files')}</option>
          <option value="act">{tr('Föreslå filändringar (kräver godkännande)', 'Propose file changes (needs approval)')}</option>
        </select>
        {toolAccess === 'act' && (mission ? (
          <div className="text-[10px] text-neutral-300 space-y-1">
            <p>{tr('Uppdrag godkänt: ', 'Mission approved: ')}{mission.goal} ({tr('till ', 'until ')}{new Date(mission.expiresAt).toLocaleTimeString()}). {tr('Ändringar i mappen tillämpas direkt med backup och kvitto.', 'Changes in the folder apply at once, with a backup and a receipt.')}</p>
            <button type="button" onClick={() => void changeMission(false)} className="bg-neutral-800 rounded px-1.5 py-0.5">{tr('Avsluta uppdraget', 'End mission')}</button>
          </div>
        ) : (
          <div className="text-[10px] text-neutral-300 space-y-1">
            <p>{tr('Godkänn ett uppdrag en gång (4 timmar) i stället för varje ändring. Kvitton och vad som godkändes sparas som minne.', 'Approve one mission (4 hours) instead of every change. Receipts and what was approved are kept as memory.')}</p>
            <input value={missionGoal} onChange={e => setMissionGoal(e.target.value)} maxLength={500} aria-label={tr('Uppdrag', 'Mission')} placeholder={tr('Vad ska göras?', 'What is the mission?')} className="bg-neutral-800 text-neutral-100 rounded px-1 py-0.5 w-full" />
            <button type="button" disabled={missionGoal.trim().length < 5} onClick={() => void changeMission(true)} className="bg-neutral-800 rounded px-1.5 py-0.5">{tr('Godkänn uppdrag', 'Approve mission')}</button>
          </div>
        ))}
      </fieldset>
      {(connections.length > 0 || shareError) && (
        <fieldset className="border-t border-neutral-800 pt-1.5 space-y-1 min-w-0" disabled={busy}>
          <legend className="text-neutral-200">{tr('Delas med assistenter', 'Shared with assistants')}</legend>
          <p className="text-[10px] text-neutral-400">{tr('Välj vad ChatGPT, Claude och andra assistenter på ditt JACO-konto får göra genom varje koppling. Full access låter dem även ändra och ta bort. Betalningsverktyg som JACO känner igen är spärrade.', 'Choose what ChatGPT, Claude and other assistants on your JACO account may do through each connection. Full access also lets them change and delete. Payment tools that JACO recognises are blocked.')}</p>
          <p className="text-[10px] text-neutral-400">{tr('En server som körs på den här datorn kan ha tillgång till dina filer. Dela bara sådana du litar på.', 'A server that runs on this computer may be able to reach your files. Share only those you trust.')}</p>
          {connections.map(c => (
            <div key={c.id} className="flex items-start justify-between gap-2 text-neutral-200 min-w-0">
              <label htmlFor={'jaco-share-' + c.id} className="min-w-0 break-words">{c.name}
                <span className="block text-[10px] text-neutral-400 break-all">{c.command}</span>
                {!c.available && <span className="block text-[10px] text-neutral-400">{tr('Avstängd för agenter', 'Turned off for agents')}</span>}
                {c.available && !c.changeable && <span className="block text-[10px] text-neutral-400">{tr('Full access kräver att Agent access är ”Read and write” för servern under MCP.', 'Full access needs Agent access “Read and write” for the server under MCP.')}</span>}
                {c.changed && <span className="block text-[10px] text-amber-300">{tr('Servern har ändrats och delas inte längre.', 'The server changed and is no longer shared.')}</span>}
              </label>
              <select id={'jaco-share-' + c.id} value={c.access} disabled={!c.available && c.access === 'off'} onChange={e => void share(c, e.target.value as ShareAccess)} className="shrink-0 bg-neutral-800 text-neutral-100 rounded px-1 py-0.5">
                <option value="off">{tr('Av', 'Off')}</option>
                <option value="read" disabled={!c.available}>{tr('Läsa', 'Read')}</option>
                <option value="full" disabled={!c.available || !c.changeable}>{tr('Full access', 'Full access')}</option>
              </select>
            </div>
          ))}
          {shareError && <p role="alert" className="text-[10px] text-amber-300 break-all">{shareError}</p>}
        </fieldset>
      )}
      {status?.error && !status.pairing && <p className="text-[9px] text-amber-300 break-all">{status.error}</p>}
    </section>
  );
};
