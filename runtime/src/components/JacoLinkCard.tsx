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

interface LinkConnection { id: string; name: string; role: string; available: boolean; shared: boolean }

const PAIRING_STATES = new Set(['AWAITING_ACCOUNT_APPROVAL', 'PAIRING_RETRY', 'CONNECTING']);

export const JacoLinkCard: React.FC = () => {
  const { tr } = useUiLanguage();
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [unavailable, setUnavailable] = useState('');
  const [busy, setBusy] = useState(false);
  const [connections, setConnections] = useState<LinkConnection[]>([]);
  const [shareError, setShareError] = useState('');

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
  const share = async (connection: string, shared: boolean) => {
    setBusy(true);
    try {
      const body = await fetch('/api/aura/workbench/link/connections/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ connection, shared }) }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'LINK_CONNECTIONS_UNAVAILABLE');
      await loadConnections();
    } catch (e: any) { setShareError(String(e?.message || e)); }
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
      {(connections.length > 0 || shareError) && (
        <fieldset className="border-t border-neutral-800 pt-1.5 space-y-1 min-w-0" disabled={busy}>
          <legend className="text-neutral-200">{tr('Delas med assistenter', 'Shared with assistants')}</legend>
          <p className="text-[10px] text-neutral-400">{tr('ChatGPT, Claude och andra assistenter på ditt JACO-konto får läsa genom det du kryssar för. De kan inte ändra något.', 'ChatGPT, Claude and other assistants on your JACO account may read through what you tick. They cannot change anything.')}</p>
          {connections.map(c => (
            <label key={c.id} className="flex items-start gap-2 text-neutral-200 min-w-0">
              <input type="checkbox" checked={c.shared} disabled={!c.available && !c.shared} onChange={e => void share(c.id, e.target.checked)} className="mt-0.5" />
              <span className="min-w-0 break-words">{c.name}{!c.available && <span className="text-neutral-500"> · {tr('avstängd för agenter', 'turned off for agents')}</span>}</span>
            </label>
          ))}
          {shareError && <p role="alert" className="text-[10px] text-amber-300 break-all">{shareError}</p>}
        </fieldset>
      )}
      {status?.error && !status.pairing && <p className="text-[9px] text-amber-300 break-all">{status.error}</p>}
    </section>
  );
};
