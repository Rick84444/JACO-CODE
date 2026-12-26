import React, { useEffect, useRef, useState } from 'react';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { useUiLanguage } from '../i18n/UiLanguage';

// Computer Health: internet, memory, disk, processor, the AI clients set up on this computer, and what JACO
// recommends. A local opt-in enables the existing guardian maintenance cycle. POST /health/run is same-origin
// only and is not reachable through JACO Link. Chats can only add a suggestion to the list below.
interface Recommendation { id: string; level: 'info' | 'warn' | 'critical'; title: string; detail: string; action: { id: string; label: string } | null }
interface Suggestion { id: string; action: string; reason: string; from: string; at: string | null }
interface Health {
  collectedAt: string | null;
  computer: { name: string; platform: string; arch: string; node: string; uptimeHours: number | null };
  memory: { totalMb: number | null; freeMb: number | null; usedPct: number | null };
  virtualMemory?: { sampledAt:string; committedMb:number; limitMb:number; usedPct:number; pageAllocatedMb:number; pageUsedMb:number };
  cpu: { cores: number | null; loadPct: number | null };
  disk: { totalGb: number | null; freeGb: number | null; usedPct: number | null };
  internet: { ok: boolean; latencyMs: number | null };
  link: { state: string };
  clients: { id: string; name: string; kind: string; connected: boolean }[];
  topProcesses?: { pid: number; name: string; ramMb: number; protected: boolean }[];
  recommendations: Recommendation[];
  pending: Suggestion[];
  maintenance?: { enabled: boolean; checkedAt: string | null; lastAction: string; archiveId: string | null; savedBytes: number | null; candidateCount: number | null; cpuLoadPct: number | null };
}

const tone = (pct: number | null, warn: number, crit: number) => pct === null ? 'bg-neutral-600' : pct >= crit ? 'bg-red-500' : pct >= warn ? 'bg-amber-500' : 'bg-cyan-400';
const LEVEL = { info: 'text-neutral-300', warn: 'text-amber-300', critical: 'text-red-300' } as const;

const Meter: React.FC<{ label: string; pct: number | null; detail: string; warn: number; crit: number; unavailable: string }> = ({ label, pct, detail, warn, crit, unavailable }) => (
  <div className="space-y-1">
    <div className="flex justify-between"><span>{label}</span><span className="text-neutral-400">{pct === null ? unavailable : detail}</span></div>
    <div className="h-1.5 rounded bg-neutral-800 overflow-hidden" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === null ? undefined : Math.round(pct)}>
      <div className={'h-full ' + tone(pct, warn, crit)} style={{ width: (pct ?? 0) + '%' }} />
    </div>
  </div>
);

export const ComputerHealthView: React.FC = () => {
  const { tr } = useUiLanguage();
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const loading = useRef(false);

  const load = async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const body = await fetch('/api/aura/workbench/health', { signal: AbortSignal.timeout(15000) }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'HEALTH_UNAVAILABLE');
      setHealth(body.health); setError('');
    } catch (e: any) { setError(String(e?.message || e)); }
    finally { loading.current = false; }
  };
  useEffect(() => { void load(); const t = setInterval(() => void load(), 30000); return () => clearInterval(t); }, []);

  const post = async (path: 'run' | 'dismiss', payload: Record<string, string>, key: string) => {
    setBusy(key); setNote('');
    try {
      const body = await fetch('/api/aura/workbench/health/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }).then(readAuraResponse);
      if (!body.success) throw new Error(body.error || 'HEALTH_ACTION_FAILED');
      if (body.health) setHealth(body.health); else await load();
      if (body.detail) setNote(body.detail);
      setError('');
    } catch (e: any) { setError(String(e?.message || e)); }
    finally { setBusy(''); }
  };

  const na = tr('Inte tillgängligt här', 'Not available on this computer');
  return (
    <section className="flex flex-col min-h-0 flex-1" aria-label="Computer Health">
      <div className="px-3 py-2 text-[11px] uppercase tracking-wider text-neutral-300 flex items-center justify-between">
        <span>Computer Health</span>
        <button onClick={() => void load()} className="text-[9px] text-neutral-200 hover:text-white">{tr('Uppdatera', 'Refresh')}</button>
      </div>
      <div className="flex-1 overflow-auto px-3 pb-3 space-y-3 text-[11px] min-w-0">
        {error && <div role="alert" className="border border-red-900 text-red-300 rounded p-2 break-words">{error}</div>}
        {note && <div role="status" className="border border-cyan-900 text-cyan-200 rounded p-2">{note}</div>}
        {!health && !error && <div className="text-neutral-400">{tr('Kontrollerar datorn…', 'Checking this computer…')}</div>}
        {health && <>
          <div className="text-neutral-400 break-words">{health.computer.name} · {health.computer.platform} {health.computer.arch} · Node.js {health.computer.node}</div>
          {health.maintenance && <div className="border border-neutral-700 rounded p-2 space-y-2">
            <div className="flex items-center justify-between gap-2"><strong>Cognitive Health</strong><span className={health.maintenance.enabled ? 'text-emerald-300' : 'text-neutral-400'}>{health.maintenance.enabled ? tr('Aktivt', 'Active') : tr('Pausat', 'Paused')}</span></div>
            <div className="text-neutral-400">{tr('Lokalt underhåll: komprimerar JACO-väktarens logg med verifierad återställningskopia, och söker efter möjliga förbättringar. Inga privata filer eller externa program avslutas.', 'Local maintenance: compresses the JACO guardian log with a verified restore copy and searches for candidate improvements. No private files or external programs are stopped.')}</div>
            <button disabled={Boolean(busy)} onClick={() => void post('run', {action: health.maintenance!.enabled ? 'disable-health-maintenance' : 'enable-health-maintenance'}, 'maintenance')} className="px-2 py-1 rounded bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50">{health.maintenance.enabled ? tr('Pausa underhåll', 'Pause maintenance') : tr('Aktivera underhåll', 'Enable maintenance')}</button>
            {health.maintenance.checkedAt && <div>{tr('Senaste kontroll', 'Last check')}: {new Date(health.maintenance.checkedAt).toLocaleString()} · {health.maintenance.lastAction}</div>}
            {health.maintenance.savedBytes !== null && <div>{tr('Senast komprimerat', 'Latest compression')}: {(health.maintenance.savedBytes / (1024*1024)).toFixed(2)} MB</div>}
            {health.maintenance.archiveId && <div className="break-all text-neutral-500">{tr('Återställnings-ID', 'Restore ID')}: {health.maintenance.archiveId}</div>}
            <div>{tr('GitHub-kandidater (ej verifierade)', 'GitHub candidates (unverified)')}: {health.maintenance.candidateCount ?? 0}</div>
          </div>}
          <div className="space-y-2">
            <div className="flex justify-between"><span>{tr('Internet', 'Internet')}</span>
              <span className={health.internet.ok ? 'text-emerald-300' : 'text-red-300'}>{health.internet.ok ? tr(`Uppe, ${Math.round(health.internet.latencyMs ?? 0)} ms`, `Reachable, ${Math.round(health.internet.latencyMs ?? 0)} ms`) : tr('Ingen anslutning', 'Not reachable')}</span></div>
            <Meter label={tr('RAM-minne', 'Physical RAM')} pct={health.memory.usedPct} detail={`${Math.round(health.memory.usedPct ?? 0)}% · ${Math.round(health.memory.freeMb ?? 0)} MB ${tr('lediga', 'free')}`} warn={80} crit={90} unavailable={na} />
            {health.virtualMemory && <><Meter label={tr('Reserverat minne', 'Committed memory')} pct={health.virtualMemory.usedPct} detail={`${Math.round(health.virtualMemory.committedMb)} / ${Math.round(health.virtualMemory.limitMb)} MB`} warn={85} crit={95} unavailable={na}/><div className="text-neutral-400">{tr('Växlingsfiler (reserverat/använt)', 'Page files (allocated/used)')}: {Math.round(health.virtualMemory.pageAllocatedMb)} / {Math.round(health.virtualMemory.pageUsedMb)} MB · {new Date(health.virtualMemory.sampledAt).toLocaleTimeString()}</div></>}
            <Meter label={tr('Disk', 'Disk')} pct={health.disk.usedPct} detail={`${Math.round(health.disk.usedPct ?? 0)}% · ${(health.disk.freeGb ?? 0).toFixed(1)} GB ${tr('lediga', 'free')}`} warn={85} crit={95} unavailable={na} />
            <Meter label={tr('Processor', 'Processor')} pct={health.cpu.loadPct} detail={`${Math.round(health.cpu.loadPct ?? 0)}% · ${health.cpu.cores} ${tr('kärnor', 'cores')}`} warn={80} crit={90} unavailable={na} />
            <div className="flex justify-between"><span>JACO Link</span><span className="text-neutral-300">{health.link.state || tr('Inte ihopkopplad', 'Not paired')}</span></div>
          </div>

          <div>
            <div className="uppercase tracking-wider text-neutral-300 mb-1">{tr('AI-klienter på den här datorn', 'AI clients on this computer')}</div>
            <ul className="space-y-1">
              {health.clients.map(c => <li key={c.id} className="flex justify-between"><span>{c.name}</span><span className={c.connected ? 'text-emerald-300' : 'text-amber-300'}>{c.connected ? tr('Uppsatt', 'Set up') : tr('Installerad, inte uppsatt', 'Installed, not set up')}</span></li>)}
              {!health.clients.length && <li className="text-neutral-400">{tr('Inga hittades. Kör jaco-lite connect.', 'None found. Run jaco-lite connect.')}</li>}
            </ul>
            <div className="text-neutral-500 mt-1">{tr('Webbchattar som ChatGPT och claude.ai syns på jacocode.com/link/health.html.', 'Web chats such as ChatGPT and claude.ai are listed at jacocode.com/link/health.html.')}</div>
          </div>

          {Boolean(health.topProcesses?.length) && <div>
            <div className="uppercase tracking-wider text-neutral-300 mb-1">{tr('Största processer efter minne', 'Largest processes by memory')}</div>
            <ul className="space-y-1">
              {health.topProcesses!.map(p => <li key={p.pid} className="flex justify-between gap-2"><span className="break-words">{p.name} <span className="text-neutral-500">pid {p.pid}</span></span><span className={p.protected ? 'text-amber-300' : 'text-neutral-300'}>{Math.round(p.ramMb)} MB{p.protected ? ' · ' + tr('skyddad', 'protected') : ''}</span></li>)}
            </ul>
          </div>}

          {health.pending.length > 0 && <div>
            <div className="uppercase tracking-wider text-neutral-300 mb-1">{tr('Förslag från dina chattar', 'Suggested by your chats')}</div>
            <ul className="space-y-2">
              {health.pending.map(p => <li key={p.id} className="border border-neutral-800 rounded p-2 space-y-1">
                <div className="break-words"><strong>{p.from}</strong>: {p.reason}</div>
                <div className="flex gap-2">
                  <button disabled={Boolean(busy)} onClick={() => void post('run', { action: p.action }, 'p' + p.id)} className="px-2 py-1 rounded bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50">{tr('Kör', 'Run')}: {p.action}</button>
                  <button disabled={Boolean(busy)} onClick={() => void post('dismiss', { id: p.id }, 'd' + p.id)} className="px-2 py-1 rounded border border-neutral-700 hover:bg-neutral-800 disabled:opacity-50">{tr('Avvisa', 'Dismiss')}</button>
                </div>
              </li>)}
            </ul>
          </div>}

          <div>
            <div className="uppercase tracking-wider text-neutral-300 mb-1">{tr('JACO rekommenderar', 'What JACO recommends')}</div>
            <ul className="space-y-2">
              {health.recommendations.map(r => <li key={r.id} className="border border-neutral-800 rounded p-2 space-y-1">
                <div className={'font-medium ' + LEVEL[r.level]}>{r.title}</div>
                <div className="text-neutral-400 break-words">{r.detail}</div>
                {r.action && <button disabled={Boolean(busy)} onClick={() => void post('run', { action: r.action!.id }, r.id)} className="px-2 py-1 rounded bg-cyan-700 hover:bg-cyan-600 disabled:opacity-50">{busy === r.id ? '…' : r.action.label}</button>}
              </li>)}
            </ul>
            <div className="text-neutral-500 mt-2">{tr('Lokala åtgärder kräver ett klick. Automatiskt underhåll använder den lokala inställningen ovan.', 'Local actions require a click. Automatic maintenance uses the local setting above.')}</div>
          </div>
        </>}
      </div>
    </section>
  );
};

