import React, { useEffect, useState } from 'react';
import { useUiLanguage } from '../i18n/UiLanguage';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { compareGraph, observeGraph } from '../lib/goalObservation.mjs';
import type { CycleStatus } from './AutonomousCyclesPanel';

function LabObservation() {
  const { tr } = useUiLanguage();
  const [report,setReport] = useState<CycleStatus | null>(null);
  const [error,setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch('/api/aura/workbench/autonomous-cycles', {
          cache:'no-store', signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])
        });
        const data = await readAuraResponse(response) as CycleStatus;
        if (!response.ok || !data.success || data.schema !== 'jaco.autonomous-cycle-board/v1' ||
            data.mode !== 'DETERMINISTIC_SIMULATION' || data.source !== 'LOCAL_LEDGER') throw Error();
        if (!controller.signal.aborted) setReport(data);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void read();
    return () => controller.abort();
  }, []);
  const s = report?.summary;
  return <p role="status" className="text-sm text-neutral-300">
    {error ? tr('Labbrapport saknas','Lab report unavailable') : !report ? tr('Läser…','Reading…') :
      !s ? tr('Inga registrerade cykler','No recorded cycles') :
      <>{s.cycles} {tr('cykler','cycles')} · {s.reviewCasesPassed}/{s.reviewCasesExecuted} {tr('testfall godkända','cases passed')} · {report.observedAt}</>}
  </p>;
}

export function GoalEvolution({plan, fresh, inspect}:{
  plan: {id:string;nodes:{key:string;title:string}[]} | null;
  fresh:boolean;
  inspect:(key:string)=>void;
}) {
  const { tr } = useUiLanguage();
  const now = observeGraph(plan,fresh);
  const [base,setBase] = useState<ReturnType<typeof observeGraph>>(null);
  const [lab,setLab] = useState(false);
  const delta = compareGraph(base,now);
  return <section data-testid="goal-evolution" className="grid gap-5 rounded-xl border border-sky-900/60 bg-slate-950/60 p-4 text-sm lg:grid-cols-2">
    <div className="min-w-0 space-y-3">
      <h3 className="font-semibold text-sky-200">Evolution · {tr('Verifierade steg','Verified steps')}</h3>
      {!now ? <p>{tr('Väntar på en aktuell graf','Waiting for a fresh graph')}</p> : <>
        <code className="block break-all text-xs text-neutral-400">{now.id}</code>
        <div className="flex flex-wrap items-center gap-3">
          <strong data-testid="goal-delta" className="text-xl tabular-nums">
            {base && delta && <>{base.verified}/{base.total} → </>}{now.verified}/{now.total}
          </strong>
          <button type="button" className="rounded border border-sky-800 px-3 py-2 text-sky-100" onClick={()=>setBase(now)}>
            {base ? tr('Ny baslinje','Reset baseline') : tr('Spara baslinje','Set baseline')}
          </button>
        </div>
        <p className="text-neutral-400">{tr('Jämför kvitton medan målet är öppet. Framsteg visar inte i sig bättre modellförmåga.','Compare receipts while this goal is open. Progress alone does not establish model improvement.')}</p>
        {delta && (['gained','lost','added','removed'] as const).map(kind=>{
          const labels = {gained:tr('Verifierat','Verified'),lost:tr('Verifiering saknas nu','Verification lost'),added:tr('Tillagt','Added'),removed:tr('Borttaget','Removed')};
          return delta[kind].map((key:string)=><div key={key} className={kind==='lost'?'text-amber-300':'text-neutral-200'}>
            {labels[kind]} · {kind==='removed' ? base?.steps.get(key)?.title :
              <button type="button" className="underline" onClick={()=>inspect(key)}>{now.steps.get(key)?.title || key}</button>}
          </div>);
        })}
      </>}
    </div>
    <div className="space-y-3">
      <h3 className="font-semibold text-sky-200">Cognitive Lab · {tr('Simulering','Simulation')}</h3>
      <p className="text-neutral-400">{tr('Global labbrapport. Saknar koppling till mål-ID och räknas aldrig som målbevis.','Global lab report. No goal ID linkage. Never counted as goal evidence.')}</p>
      <button type="button" aria-expanded={lab} onClick={()=>setLab(!lab)} className="text-sky-200 underline">{lab ? tr('Dölj rapport','Hide report') : tr('Läs labbrapport','Read lab report')}</button>
      {lab && <LabObservation />}
    </div>
  </section>;
}
