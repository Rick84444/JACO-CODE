import React, { useEffect, useState } from 'react';
import { StrategyBoard } from './StrategyBoard';
import { useCognitiveLive } from '../hooks/useCognitiveLive';
import { ToolWorkshopPanel } from './ToolWorkshopPanel';
import { useUiLanguage } from '../i18n/UiLanguage';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { boardPlanChoiceLabel, normalizeBoardPlans } from '../lib/gameboardFeeds.mjs';

type Focus = { surface: string; goalId: string | null; unlinked: boolean };
type Goal = { id: string; strategicGoalId?: string | null; intuition?: string | null; objective?: string | null };

export default function FocusedWorkspaces({ focus }: { focus: Focus }) {
  const { tr } = useUiLanguage();
  const selectGoal = (goalId: string) => { if(window.parent !== window) window.parent.postMessage({type:"jaco:workspace-goal",goalId},window.location.origin); };
  return <div className="h-full overflow-auto bg-black text-neutral-100">
    {focus.surface === 'intelligence-connect'
      ? focus.unlinked
        ? <p className="p-4" role="status">{tr('Ingen plan kopplad till den här arbetsytan. Välj en plan i Sparade layouter.', 'No goal linked to this workspace. Select one in Saved layouts.')}</p>
        : <IntelligenceConnectWorkspace goalId={focus.goalId} onPlanSelectionChange={selectGoal}/>
      : <CognitiveLabWorkspace initialGoal={focus.unlinked ? null : focus.goalId} onGoalSelected={selectGoal}/>}
  </div>;
}

function IntelligenceConnectWorkspace({ goalId, onPlanSelectionChange }: { goalId: string | null; onPlanSelectionChange: (goalId: string) => void }) {
  // Observe the existing cognitive event stream exactly as the IDE does.
  const live = useCognitiveLive();
  return <StrategyBoard focusPlanId={goalId} onPlanSelectionChange={onPlanSelectionChange} eventRevision={live.events.at(-1)?.id || null} liveConnection={live.connection}/>;
}

export function CognitiveLabWorkspace({ initialGoal, onGoalSelected }: { initialGoal: string | null; onGoalSelected?: (goalId: string) => void }) {
  const { tr, language } = useUiLanguage();
  const [goals, setGoals] = useState<Goal[]>([]);
  const [selected, setSelected] = useState(initialGoal || '');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setLoaded(false); setError('');
    fetch('/api/aura/plan?language=' + encodeURIComponent(language), { cache: 'no-store', signal: controller.signal })
      .then(readAuraResponse)
      .then(value => {
        if(value.success === false || !Array.isArray(value.plans)) throw new Error(value.error || 'PLAN_FEED_INVALID');
        if(controller.signal.aborted) return;
        setGoals(normalizeBoardPlans(value.plans));
        setLoaded(true);
      })
      .catch(e => { if(!controller.signal.aborted){ setGoals([]); setError(String(e?.message || e)); } });
    return () => controller.abort();
  }, [language]);
  const goal = loaded ? goals.find(p => p.id === selected || p.strategicGoalId === selected) || null : null;
  return <section className="mx-auto max-w-5xl space-y-4 p-4" data-testid="cognitive-lab-workspace">
    <h1 className="text-xl font-medium text-sky-50">Cognitive Lab</h1>
    <p className="text-sm text-neutral-400">{tr('Experiment, dolda tester och verifierade resultat knyts till ett befintligt mål i Intelligens Connect.', 'Experiments, hidden tests and verified results are linked to an existing Intelligence Connect goal.')}</p>
    <label className="block text-sm">{tr('Välj mål', 'Choose goal')}
      <select aria-label={tr('Välj mål', 'Choose goal')} value={goal?.id || ''} disabled={!loaded} onChange={e => { setSelected(e.target.value); if(e.target.value)onGoalSelected?.(e.target.value); }}
        className="mt-1 block max-w-full rounded border border-neutral-700 bg-black px-2 py-1">
        <option value="">{tr('Inget mål valt', 'No goal selected')}</option>
        {goals.map(p => <option key={p.id} value={p.id}>{boardPlanChoiceLabel(p, tr('Mål mottaget (beskrivning saknas)', 'Goal received (description unavailable)'))}</option>)}
      </select>
    </label>
    {error ? <p role="alert" className="text-amber-300">{error}</p> : !loaded ? <p role="status">{tr('Läser mål…', 'Loading goals…')}</p> : !goal && <p role="status">{tr('Välj ett befintligt mål för att se dess experiment och utvecklingsuppdrag.', 'Select an existing goal to view its experiments and development assignments.')}</p>}
    <div key={goal?.id || 'no-goal'}><ToolWorkshopPanel goalId={goal?.id || null} standalone/></div>
  </section>;
}
