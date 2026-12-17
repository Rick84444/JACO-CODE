import React, { useCallback, useEffect, useState } from 'react';
import { Wrench } from 'lucide-react';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { useUiLanguage } from '../i18n/UiLanguage';

// The tool workshop on a Gameboard goal: start a development job (a model on this computer writes a tool, JACO tests
// it against hidden cases in a sandbox and feeds failures back) and see the jobs reported on this goal. The runtime's
// tool workshop owns the jobs; this panel only starts one and reads what the runtime recorded.
type WorkshopTask = { id: string; spec: string };
type WorkshopJob = {
  id: string; state: string; origin: string; goalId: string | null; task: { id: string }; provider: string; createdAt: string;
  finishedAt: string | null; error: string | null;
  result: { stopReason: string; iterations: number; firstPass: number | null; total: number | null; spentUsd: number } | null;
};
const PROVIDERS = [['claude-cli', 'Claude'], ['codex-cli', 'Codex'], ['gemini-cli', 'Gemini']] as const;
const STATE_SV: Record<string, string> = { RUNNING: 'Pågår', ACCEPTED: 'Godkänt', NOT_ACCEPTED: 'Inte godkänt', FAILED: 'Misslyckades', UNKNOWN: 'Okänt – avbröts' };
const newRequestId = () => 'gameboard-' + (crypto.randomUUID?.() ?? String(Date.now()) + Math.random().toString(16).slice(2));

export function ToolWorkshopPanel({ goalId }: { goalId: string }) {
  const { tr } = useUiLanguage();
  const [tasks, setTasks] = useState<WorkshopTask[]>([]);
  const [jobs, setJobs] = useState<WorkshopJob[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const [taskId, setTaskId] = useState('');
  const [provider, setProvider] = useState<string>('claude-cli');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/aura/workbench/develop', { cache: 'no-store' }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      setTasks(r.tasks || []); setJobs((r.jobs || []).filter((j: WorkshopJob) => j.goalId === goalId)); setRunning(r.running || null);
      setTaskId(current => current || r.tasks?.[0]?.id || '');
    } catch (e: any) { setError(String(e?.message || e)); }
  }, [goalId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!running) return; const t = window.setInterval(() => void load(), 5000); return () => window.clearInterval(t); }, [running, load]);
  const start = async () => {
    if (!taskId || busy) return;
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/aura/workbench/develop/start', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: newRequestId(), task: { ref: taskId }, provider, goalId }) }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      await load();
    } catch (e: any) { setError(String(e?.message || e)); } finally { setBusy(false); }
  };
  const spec = tasks.find(t => t.id === taskId)?.spec ?? '';
  return <section className="mt-4 rounded border border-neutral-700 p-2" data-testid="tool-workshop">
    <div className="flex items-center gap-1.5 text-xs uppercase tracking-widest text-neutral-400"><Wrench size={12} />{tr('Verktygsverkstad', 'Tool workshop')}</div>
    <p className="mt-1 text-xs text-neutral-400">{tr('En modell på den här datorn skriver verktyget; JACO testar det mot dolda tester i en sandlåda tills alla går igenom eller en gräns nås. Använder din modellkvot.', 'A model on this computer writes the tool; JACO tests it against hidden cases in a sandbox until all pass or a limit stops it. Uses your model quota.')}</p>
    <div className="mt-2 flex flex-wrap gap-1">
      <select aria-label={tr('Uppgift', 'Task')} value={taskId} onChange={e => setTaskId(e.target.value)} className="rounded border border-neutral-700 bg-black px-2 py-1 text-sm">
        {tasks.map(t => <option key={t.id} value={t.id}>{t.id}</option>)}
      </select>
      <select aria-label={tr('Modell', 'Model')} value={provider} onChange={e => setProvider(e.target.value)} className="rounded border border-neutral-700 bg-black px-2 py-1 text-sm">
        {PROVIDERS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <button type="button" disabled={!taskId || busy || Boolean(running)} onClick={() => void start()} className="rounded border border-neutral-600 px-3 text-sm disabled:opacity-50">
        {running ? tr('Ett jobb pågår', 'A job is running') : tr('Starta utveckling', 'Start development')}
      </button>
    </div>
    {spec && <details className="mt-1 text-xs text-neutral-400"><summary>{tr('Vad som ska byggas', 'What to build')}</summary><pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap">{spec.slice(0, 2000)}</pre></details>}
    {error && <p role="alert" className="mt-1 text-xs text-amber-300">{error}</p>}
    {jobs.length > 0 && <ul className="mt-2 space-y-1 text-sm">{jobs.map(j => <li key={j.id} className={j.state === 'ACCEPTED' ? 'text-emerald-300' : j.state === 'RUNNING' ? 'text-sky-300' : 'text-amber-200'}>
      {j.task.id} · {tr(STATE_SV[j.state] ?? j.state, j.state)}
      {j.result && <> · {tr('modellförsök', 'model attempts')} {j.result.iterations}{j.result.firstPass !== null && j.result.total !== null && <> · {tr('första försöket', 'first attempt')} {j.result.firstPass}/{j.result.total}</>} · ${Number(j.result.spentUsd || 0).toFixed(4)}</>}
      {j.error && <> · {j.error}</>}
    </li>)}</ul>}
  </section>;
}
