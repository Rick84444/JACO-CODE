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
  result: { stopReason: string; iterations: number; firstPass: number | null; total: number | null; spentUsd: number; costComplete?: boolean } | null;
};
const PROVIDERS = [['claude-cli', 'Claude'], ['codex-cli', 'Codex'], ['gemini-cli', 'Gemini']] as const;
const STATE_SV: Record<string, string> = { RUNNING: 'Pågår', ACCEPTED: 'Godkänt', NOT_ACCEPTED: 'Inte godkänt', FAILED: 'Misslyckades', UNKNOWN: 'Okänt – avbröts' };
type Assignment = {
  id: string; stage: string; round: number; task: { id: string; spec: string }; testsBy: string | null; codeBy: string | null;
  auto: { tests: string | null; code: string | null }; lease: { agent: string; stage: string; until: string } | null;
  cases: number | null; lastFailure: { passed: number | null; total: number | null } | null; note: string | null; updatedAt: string;
};
const STAGE_SV: Record<string, string> = { TESTS: 'Tester skrivs', CODE: 'Kod skrivs', DEBUG: 'Felsöks', DONE: 'Klart', BLOCKED: 'Blockerat' };
const STAGE_EN: Record<string, string> = { TESTS: 'Writing tests', CODE: 'Writing code', DEBUG: 'Debugging', DONE: 'Done', BLOCKED: 'Blocked' };
const newRequestId = () => 'gameboard-' + (crypto.randomUUID?.() ?? String(Date.now()) + Math.random().toString(16).slice(2));

export function ToolWorkshopPanel({ goalId, standalone = false }: { goalId: string | null; standalone?: boolean }) {
  const { tr } = useUiLanguage();
  const [open, setOpen] = useState(false);
  if (standalone) return <WorkshopDetails goalId={goalId}/>;
  return <details className="mt-4" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-xs text-neutral-300">{tr('Verktygsverkstad (experiment)', 'Tool workshop (experimental)')}</summary>
    {open && <WorkshopDetails goalId={goalId}/>}
  </details>;
}

function WorkshopDetails({ goalId }: { goalId: string | null }) {
  const { tr } = useUiLanguage();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [modelsEnabled, setModelsEnabled] = useState(false);
  const [tasks, setTasks] = useState<WorkshopTask[]>([]);
  const [jobs, setJobs] = useState<WorkshopJob[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const [taskId, setTaskId] = useState('');
  const [provider, setProvider] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/aura/workbench/develop', { cache: 'no-store', signal: AbortSignal.timeout(8000) }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      setEnabled(r.enabled === true); setModelsEnabled(r.modelEnabled === true); setError('');
      setTasks(r.tasks || []); setJobs((r.jobs || []).filter((j: WorkshopJob) => Boolean(goalId) && j.goalId === goalId)); setRunning(r.running || null);
      setTaskId(current => current || r.tasks?.[0]?.id || '');
    } catch (e: any) { setEnabled(null); setModelsEnabled(false); setTasks([]); setJobs([]); setRunning(null); setError(String(e?.message || e)); }
  }, [goalId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!running) return; const t = window.setInterval(() => void load(), 5000); return () => window.clearInterval(t); }, [running, load]);
  const start = async () => {
    if (!goalId || !enabled || !modelsEnabled || !taskId || !provider || busy || running) return;
    if (!window.confirm(tr('Starta ett experiment med vald modell? Det kan använda modellkvot eller medföra kostnad. Körningen stoppas före nästa anrop om kostnaden är okänd.', 'Start one experiment with the selected model? It can use model quota or cost money. The run stops before the next request if cost is unknown.'))) return;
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
    {enabled === false && <p role="status" className="mt-2 text-xs text-neutral-300">{tr('Avstängd i förhandsversionen. Inga modelljobb startas här som standard.', 'Off in the preview. No model job starts here by default.')}</p>}
    {enabled === null && !error && <p role="status">{tr('Läser verkstadens status…', 'Checking workshop status…')}</p>}
    {enabled && !modelsEnabled && <p role="status" className="mt-2 text-xs text-neutral-300">{tr('Verifieringsläge: inga modelljobb eller modellkostnader i verkstaden.', 'Review-only: no workshop model jobs or model charges.')}</p>}
    {goalId && enabled && modelsEnabled && <div className="mt-2 flex flex-wrap gap-1">
      <select aria-label={tr('Uppgift', 'Task')} value={taskId} onChange={e => setTaskId(e.target.value)} className="rounded border border-neutral-700 bg-black px-2 py-1 text-sm">
        {tasks.map(t => <option key={t.id} value={t.id}>{t.id}</option>)}
      </select>
      <select aria-label={tr('Modell', 'Model')} value={provider} onChange={e => setProvider(e.target.value)} className="rounded border border-neutral-700 bg-black px-2 py-1 text-sm">
        <option value="">{tr('Välj modell', 'Choose a model')}</option>
        {PROVIDERS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <button type="button" disabled={!taskId || !provider || busy || Boolean(running)} onClick={() => void start()} className="rounded border border-neutral-600 px-3 text-sm disabled:opacity-50">
        {running ? tr('Ett jobb pågår', 'A job is running') : tr('Starta utveckling', 'Start development')}
      </button>
    </div>}
    {enabled && spec && <details className="mt-1 text-xs text-neutral-400"><summary>{tr('Vad som ska byggas', 'What to build')}</summary><pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap">{spec.slice(0, 2000)}</pre></details>}
    {error && <p role="alert" className="mt-1 text-xs text-amber-300">{error}</p>}
    {enabled && goalId && <WorkshopAssignments goalId={goalId} modelsEnabled={modelsEnabled}/>}
    {jobs.length > 0 && <ul className="mt-2 space-y-1 text-sm">{jobs.map(j => <li key={j.id} className={j.state === 'ACCEPTED' ? 'text-emerald-300' : j.state === 'RUNNING' ? 'text-sky-300' : 'text-amber-200'}>
      {j.task.id} · {tr(STATE_SV[j.state] ?? j.state, j.state)}
      {j.result && <> · {tr('modellförsök', 'model attempts')} {j.result.iterations}{j.result.firstPass !== null && j.result.total !== null && <> · {tr('första försöket', 'first attempt')} {j.result.firstPass}/{j.result.total}</>} · {j.result.costComplete === true ? '$' + j.result.spentUsd.toFixed(4) : tr('Kostnad ej verifierad', 'Cost unverified')}</>}
      {j.error && <> · {j.error}</>}
    </li>)}</ul>}
  </section>;
}

// Development assignments on this goal: one agent writes the hidden tests, another the code, a third debugs if needed.
// Chats take open roles with jaco_develop_next; a role given to a model here is taken by that model on this computer.
function WorkshopAssignments({ goalId, modelsEnabled }: { goalId: string; modelsEnabled: boolean }) {
  const { tr } = useUiLanguage();
  const [items, setItems] = useState<Assignment[]>([]);
  const [taskId, setTaskId] = useState('');
  const [spec, setSpec] = useState('');
  const [tests, setTests] = useState(modelsEnabled ? 'codex-cli' : '');
  const [code, setCode] = useState(modelsEnabled ? 'claude-cli' : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/aura/workbench/develop/assignments?goalId=' + encodeURIComponent(goalId), { cache: 'no-store', signal: AbortSignal.timeout(8000) }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      setItems(r.assignments || []); setError('');
    } catch (e: any) { setError(String(e?.message || e)); }
  }, [goalId]);
  useEffect(() => { void load(); }, [load]);
  const active = items.some(a => a.stage !== 'DONE' && a.stage !== 'BLOCKED');
  useEffect(() => { if (!active) return; const t = window.setInterval(() => void load(), 5000); return () => window.clearInterval(t); }, [active, load]);
  const selectedTests = modelsEnabled ? tests : '';
  const selectedCode = modelsEnabled ? code : '';
  const sameModel = Boolean(selectedTests) && selectedTests === selectedCode;
  const valid = /^[a-z][a-z0-9-]{0,47}$/.test(taskId) && spec.trim().length >= 10 && !sameModel;
  const create = async () => {
    if (!valid || busy) return;
    if ((selectedTests || selectedCode) && !window.confirm(tr('Modellerna du valt kör på den här datorn och kan använda modellkvot eller medföra kostnad. Skapa uppdraget?', 'The models you chose run on this computer and can use model quota or cost money. Create the assignment?'))) return;
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/aura/workbench/develop/assignments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: newRequestId(), goalId, task: { id: taskId, spec }, roles: { tests: selectedTests || null, code: selectedCode || null } }) }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      setTaskId(''); setSpec(''); await load();
    } catch (e: any) { setError(String(e?.message || e)); } finally { setBusy(false); }
  };
  const roleSelect = (label: string, value: string, set: (v: string) => void) => <label className="flex items-center gap-1 text-xs text-neutral-300">{label}
    <select value={value} onChange={e => set(e.target.value)} className="rounded border border-neutral-700 bg-black px-2 py-1 text-sm">
      <option value="">{tr('Chattar', 'Chats')}</option>
      {modelsEnabled && PROVIDERS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>;
  const who = (agent: string | null) => agent ? agent.replace(/^chat:/, '').replace(/^computer:/, tr('dator: ', 'computer: ')) : '–';
  return <div className="mt-3 border-t border-neutral-800 pt-2" data-testid="workshop-assignments">
    <div className="text-xs uppercase tracking-widest text-neutral-400">{tr('Uppdrag med roller', 'Assignments with roles')}</div>
    <p className="mt-1 text-xs text-neutral-400">{tr('En skriver de dolda testerna, en annan skriver koden och en tredje felsöker om koden inte går igenom. Chattar tar nästa öppna roll med jaco_develop_next.', 'One writes the hidden tests, another writes the code and a third debugs if the code does not pass. Chats take the next open role with jaco_develop_next.')}</p>
    <div className="mt-2 grid gap-1">
      <input aria-label={tr('Uppgiftens id', 'Task id')} placeholder={tr('id, t.ex. clamp', 'id, e.g. clamp')} value={taskId} onChange={e => setTaskId(e.target.value.toLowerCase())} className="rounded border border-neutral-700 bg-black px-2 py-1 text-sm"/>
      <textarea aria-label={tr('Vad som ska byggas', 'What to build')} placeholder={tr('Beskriv verktyget: funktionens namn, indata, utdata och fel.', 'Describe the tool: function name, input, output and errors.')} value={spec} onChange={e => setSpec(e.target.value)} rows={3} className="rounded border border-neutral-700 bg-black px-2 py-1 text-sm"/>
      <div className="flex flex-wrap items-center gap-2">
        {roleSelect(tr('Tester:', 'Tests:'), selectedTests, setTests)}
        {roleSelect(tr('Kod:', 'Code:'), selectedCode, setCode)}
        <button type="button" disabled={!valid || busy} onClick={() => void create()} className="rounded border border-neutral-600 px-3 text-sm disabled:opacity-50">{tr('Skapa uppdrag', 'Create assignment')}</button>
      </div>
      {sameModel && <p role="alert" className="text-xs text-amber-300">{tr('Tester och kod måste komma från olika modeller, annars är testerna inte oberoende.', 'Tests and code must come from different models, or the tests are not independent.')}</p>}
    </div>
    {error && <p role="alert" className="mt-1 text-xs text-amber-300">{error}</p>}
    {items.length > 0 && <ul className="mt-2 space-y-1 text-sm">{items.map(a => <li key={a.id} className={a.stage === 'DONE' ? 'text-emerald-300' : a.stage === 'BLOCKED' ? 'text-amber-300' : 'text-sky-300'}>
      {a.task.id} · {tr(STAGE_SV[a.stage] ?? a.stage, STAGE_EN[a.stage] ?? a.stage)} · {tr('runda', 'round')} {a.round}
      {a.lease && <> · {tr('tas av', 'taken by')} {who(a.lease.agent)}</>}
      <span className="block text-xs text-neutral-400">{tr('Tester', 'Tests')}: {who(a.testsBy)}{a.cases !== null && <> ({a.cases} {tr('fall', 'cases')})</>} · {tr('Kod', 'Code')}: {who(a.codeBy)}
        {a.lastFailure && a.lastFailure.total !== null && <> · {tr('senast', 'last')} {a.lastFailure.passed ?? '?'}/{a.lastFailure.total}</>}</span>
      {a.note && <span className="block text-xs text-neutral-400">{tr('Felsökning', 'Debugging')}: {a.note.slice(0, 300)}</span>}
    </li>)}</ul>}
  </div>;
}
