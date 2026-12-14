import React, { useEffect, useState } from 'react';
import { useUiLanguage } from '../i18n/UiLanguage';

type Snapshot = {
  launcher: { state: string; observedAt: string | null; services: {id: string; state: string}[] };
  link: {state: string};
};

const linkDetails: Record<string, [string, string]> = {
  CONNECTED: ['Datorns Link-anslutning är öppen. Kontrollera i Link att datorn visas online.', 'Local Link connection is open. Check Link to verify the computer is online.'],
  NOT_PAIRED: ['Datorn är inte parkopplad. Öppna Anslutningar.', 'This computer is not paired. Open Connections.'],
  AWAITING_ACCOUNT_APPROVAL: ['Väntar på godkännande i ditt Link-konto.', 'Waiting for approval in your Link account.'],
  CONNECTING: ['Ansluter till Link.', 'Connecting to Link.'],
  RECONNECTING: ['Försöker återansluta till Link.', 'Trying to reconnect to Link.'],
  PAIRING_EXPIRED: ['Parkopplingen gick ut. Börja om under Anslutningar.', 'Pairing expired. Start again in Connections.'],
  AUTH_REQUIRED: ['Link behöver ny inloggning eller parkoppling.', 'Link needs a new sign-in or pairing.'],
  REVOKED: ['Datorns Link-åtkomst har återkallats.', 'Link access for this computer was revoked.'],
  DISABLED: ['Link är avstängt i konfigurationen.', 'Link is disabled in configuration.'],
  UNAVAILABLE: ['Den här lokala körningen saknar en tillgänglig Link-värd.', 'This local runtime has no available Link host.'],
  STOPPED: ['Link är stoppat. Öppna Anslutningar för att starta det.', 'Link is stopped. Open Connections to start it.'],
};

export function JacoStartupChecklist({ openConnections }: {openConnections: () => void}) {
  const { tr } = useUiLanguage();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFailed(false);
    setSnapshot(null);
    void fetch('/api/aura/workbench/startup-checklist', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('status unavailable');
        const result = await response.json();
        if (!result?.launcher || !result?.link) throw new Error('invalid status');
        if (!controller.signal.aborted) setSnapshot(result);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [open, request]);
  const details = snapshot && (linkDetails[snapshot.link.state] ?? ['Link-status behöver kontrolleras i Anslutningar.', 'Check Link status in Connections.']);
  return <details onToggle={event => setOpen(event.currentTarget.open)} style={{position:'relative'}}>
    <summary>{tr('Uppstart', 'Startup')}</summary>
    {open && <section aria-label={tr('Uppstartsstatus','Startup status')} style={{position:'absolute',right:0,zIndex:50,minWidth:'20rem',padding:12,border:'1px solid #444',background:'#17191d',color:'#f4f4f4'}}>
      <p>{tr('Det lokala gränssnittet är öppet. Det betyder inte att Link är anslutet.', 'The local interface is open. This does not mean Link is connected.')}</p>
      {failed && <p role="status">{tr('Kunde inte läsa status. Försök igen.', 'Could not read status. Try again.')}</p>}
      {!snapshot && !failed && <p role="status">{tr('Läser status…','Reading status…')}</p>}
      {snapshot && <>
        <p><strong>JACO Link:</strong> {details ? tr(...details) : null}</p>
        <p>{tr('Senaste uppstartskvitto (inte live):', 'Latest startup receipt (not live):')} {snapshot.launcher.state} {snapshot.launcher.observedAt ?? ''}</p>
        {snapshot.launcher.services.length > 0 && <ul>{snapshot.launcher.services.map(row => <li key={row.id}>{row.id}: {row.state}</li>)}</ul>}
      </>}
      <button type="button" onClick={()=>setRequest(n=>n+1)}>{tr('Läs status igen','Refresh status')}</button>{' '}
      <button type="button" onClick={openConnections}>{tr('Öppna Anslutningar','Open Connections')}</button>
    </section>}
  </details>;
}
