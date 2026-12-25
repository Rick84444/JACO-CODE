import React, { useCallback, useEffect, useState } from 'react';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { useUiLanguage } from '../i18n/UiLanguage';

export type TeamTask = { id: string; subject: string; who: string[]; status: string; note: string | null; proof: string | null; updatedAt: string | null };
export type Team = { connected: boolean; paused: boolean; tasks: TeamTask[] };

export type TeamFeed = { status: 'loading' | 'fresh' | 'stale' | 'unavailable'; data: Team | null; error: string };

/** The assistants' shared task list, read once for the whole board. */
export function useTeamFeed(): TeamFeed {
  const [feed, setFeed] = useState<TeamFeed>({ status: 'loading', data: null, error: '' });
  const load = useCallback(async () => {
    if (document.hidden) return;
    try {
      const data = await readAuraResponse(await fetch('/api/aura/gameboard/team', { cache: 'no-store' }));
      if (!Array.isArray(data.tasks)) throw new Error('TEAM_FEED_INVALID');
      setFeed({ status: 'fresh', data, error: '' });
    } catch (e: any) { setFeed(old => ({ status: old.data ? 'stale' : 'unavailable', data: old.data, error: String(e?.message || e) })); }
  }, []);
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 15000); return () => window.clearInterval(t); }, [load]);
  return feed;
}

// What the connected assistants do right now, from their shared task list.
export function TeamPanel({ feed: { data: team, error } }: { feed: TeamFeed }) {
  const { tr } = useUiLanguage();
  if (!team?.connected && !error) return null;
  const words: Record<string, string> = { TAKEN: tr('Pågår', 'In progress'), OPEN: tr('Väntar på agent', 'Waiting for an agent'), BLOCKED: tr('Behöver dig', 'Needs you'), DONE: tr('Klar', 'Done') };
  const colors: Record<string, string> = { TAKEN: 'text-cyan-300', BLOCKED: 'text-amber-300', OPEN: 'text-neutral-400', DONE: 'text-teal-300' };
  const tasks = team?.tasks || [];
  const row = (t: TeamTask) => <article key={t.id} className="rounded border border-neutral-700 bg-[#0b192b] p-2 text-xs">
    <div className="flex flex-wrap justify-between gap-2"><span className="text-neutral-100">{t.subject}</span><span className={colors[t.status] || 'text-neutral-400'}>{words[t.status] || t.status}</span></div>
    <div className="text-neutral-400">{t.who.join(', ')}{t.updatedAt ? ` · ${new Date(t.updatedAt).toLocaleString()}` : ''}</div>
    {t.note && t.status === 'BLOCKED' && <p className="mt-1 break-words text-neutral-100">{t.note}</p>}
    {(t.proof || (t.note && t.status !== 'BLOCKED')) && <details className="mt-1 text-neutral-300"><summary className="cursor-pointer">{t.proof ? tr('Visa bevis', 'Show proof') : tr('Visa anteckning', 'Show note')}</summary><p className="mt-1 break-words">{t.proof || t.note}</p></details>}
  </article>;
  const done = tasks.filter(t => t.status === 'DONE');
  return <section aria-label={tr('Teamet', 'The team')} data-testid="gameboard-team" className="space-y-2">
    <div className="text-xs font-semibold uppercase tracking-widest text-cyan-300">{tr('Teamet', 'The team')}{team?.paused ? ` · ${tr('pausat', 'paused')}` : ''}</div>
    {error && <p role="status" className="text-xs text-amber-300">{tr('Teamets uppgifter kan inte läsas just nu.', 'The team’s tasks cannot be read right now.')} ({error})</p>}
    {tasks.filter(t => t.status !== 'DONE').map(row)}
    {done.length > 0 && <details className="text-xs text-neutral-300"><summary className="cursor-pointer">{tr('Klart', 'Done')} · {done.length}</summary><div className="mt-2 space-y-2">{done.map(row)}</div></details>}
    {!error && !tasks.length && <p className="text-xs text-neutral-400">{tr('Inga uppgifter ännu.', 'No tasks yet.')}</p>}
  </section>;
}

export function BoardStartOver({ startedAt, onDone }: { startedAt: string | null; onDone: () => void }) {
  const { tr } = useUiLanguage();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (undo: boolean) => {
    setBusy(true); setError('');
    try {
      await readAuraResponse(await fetch('/api/aura/gameboard/start-over', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ undo }) }));
      setAsking(false); onDone();
    } catch (e: any) { setError(String(e?.message || e)); } finally { setBusy(false); }
  };
  const style = 'rounded border border-cyan-900 px-2 py-1 text-xs text-cyan-200 disabled:opacity-50';
  return <span className="flex flex-wrap items-center gap-2">
    {asking ? <>
      <span className="text-xs text-neutral-300">{tr('Dölj alla tidigare mål? Historiken sparas.', 'Hide all earlier goals? The history is kept.')}</span>
      <button type="button" disabled={busy} onClick={() => void send(false)} className={style}>{tr('Ja, börja om', 'Yes, start over')}</button>
      <button type="button" disabled={busy} onClick={() => setAsking(false)} className={style}>{tr('Avbryt', 'Cancel')}</button>
    </> : <button type="button" onClick={() => setAsking(true)} className={style}>{tr('Börja om', 'Start over')}</button>}
    {startedAt && !asking && <button type="button" disabled={busy} onClick={() => void send(true)} className={style}>{tr('Visa tidigare mål', 'Show earlier goals')}</button>}
    {error && <span role="status" className="text-xs text-amber-300">{error}</span>}
  </span>;
}
