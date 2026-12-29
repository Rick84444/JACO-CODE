import { GoalEvolution } from './GoalEvolution';
import { FinancialOptionsPanel, type FinancialOptions } from './FinancialOptionsPanel';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldAlert, MessageSquare, GitBranch, X } from 'lucide-react';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { boardPlanChoiceLabel, createBoardFeedReader, normalizeBoardDecisions, normalizeBoardPlans, updateBoardFeed } from '../lib/gameboardFeeds.mjs';
import { assertDecisionReceipt, approvalDecisions, buildOperatorConfirmation, requiresOperatorConfirmation } from '../lib/operatorApproval.mjs';
import { useUiLanguage } from '../i18n/UiLanguage';
import { LocalMemoryPanel } from './LocalMemoryPanel';
import { MetaLessonsPanel } from './MetaLessonsPanel';
import { verifiedPlanProgress } from '../lib/reverseGoalLayout.mjs';
import { ReverseGoalCanvas } from './ReverseGoalCanvas';
import { GameboardMark } from './GameboardMark';
import { ToolWorkshopPanel } from './ToolWorkshopPanel';
import { BoardStartOver, TeamPanel, useTeamFeed } from './TeamPanel';
import { BoardOverview, type Money } from './BoardOverview';
import { IntelligenceTree, useConversationFeed } from './IntelligenceTree';

// The Gameboard: one plan at a time, drawn like a family tree read backwards. The goal (what the operator wants) is
// always first, at the top. Below it hang the subgoals that lead to it, and below each subgoal what it needs first;
// that is how Aura is meant to think: from the goal back to what has to happen. The subgoal being worked on is marked
// as active and glows faint blue. Clicking any box opens a large card with the whole description, why it is there,
// what it builds on and leads to, what it needs, and the notes Aura and its helpers left; the operator can answer
// there, and Aura takes it into the next steps.
type Need = { kind: string; label: string; approval: boolean; state?: 'have' | 'missing' | 'approval' | null };
type Comment = { id: string; nodeKey: string | null; text: string; at: string; author?: 'aura' | 'operator' | 'assistant' | 'unknown' };
type Node = { key: string; title: string; objective: string; status: string; statusText: string; failure: string | null; dependencies: string[]; needs: Need[]; comments: Comment[]; missionId?: string | null; evidenceRefs?: string[]; updatedAt?: number | string | null };
// A decision waiting for the operator (the runtime's approval center), tied to a step through its mission.
export type Decision = { id: string; kind: string; title: string; risk: string; reason: string; actions: string[]; details?: Record<string, any> };
const decisionMission = (d: Decision): string | null => d.details?.missionId || d.details?.mission_id || (d.id.startsWith('mission:') ? d.id.slice(8) : null);
// A mission as the board observes it (from /api/aura/workbench/gameboard): its ledger state decides which operator
// controls the board may offer. Nothing here is inferred from the goal's wording.
type TacticalStrategy = { status: 'HOLD' | 'RECOMMENDATION_ONLY'; reason: string; receiptCount: number; steeringRevision: number; recommendedMove: string | null; moves: Array<{ id: string; title: string; score: number; preferred: boolean }> };
// A chat receipt as the runtime projects it: the identical actionId/status/SHA-256/mandateId
// the chat harness reports. Null hash or mandateId is shown as missing, never filled in.
export type LinkReceipt = { actionId: string; createdAt: string | null; type: string | null; label: string; status: string; verified: boolean; sha256: string | null; mandateId: string | null; path: string | null; bytes: number | null };
export type ObservedMission = { tacticalStrategy?: TacticalStrategy; identity: string; goal: string; status: string; phase?: string | null; planningDeferral?: { code: string; retryAt: number | null } | null; verifiedActions: number; paused?: { at: string | null } | null; cancelRequested?: boolean; steeringRevision?: number | null; graphId?: string | null };
export type MissionControlState = { live: boolean; pause: boolean; resume: boolean; steer: boolean; end: boolean; endGoal: boolean; state: 'working' | 'waiting' | 'paused' | 'blocked' | 'verifying' | 'ending' | 'closed' };
// Pure, so the rules are testable: pause only while Aura may act, resume only while paused, a change only while the
// mission plans, end while it is not already ending, and end the goal only when the mission belongs to one.
export function missionControlState(m: ObservedMission): MissionControlState {
  const live = ['ACTIVE', 'BLOCKED', 'AWAITING_VERIFICATION'].includes(m.status) && !m.cancelRequested;
  const paused = Boolean(m.paused);
  return {
    live,
    pause: live && m.status === 'ACTIVE' && !paused,
    resume: live && paused,
    steer: live && m.status === 'ACTIVE',
    end: live,
    endGoal: live && Boolean(m.graphId),
    state: !live ? (m.cancelRequested ? 'ending' : 'closed') : paused ? 'paused' : m.status === 'ACTIVE' ? (m.planningDeferral?.code || m.phase === 'READY' ? 'waiting' : 'working') : m.status === 'BLOCKED' ? 'blocked' : 'verifying',
  };
}
export const UNDO_SECONDS = 8;
const MISSION_STATE_WORD: Record<MissionControlState['state'], [string, string]> = {
  working: ['arbetar', 'working'], waiting: ['väntar', 'waiting'], paused: ['pausat', 'paused'], blocked: ['blockerat', 'blocked'],
  verifying: ['väntar på verifiering', 'awaiting verification'], ending: ['avslutas', 'ending'], closed: ['avslutat', 'closed'],
};
type Plan = { id: string; source?: string; pausedAt?: string | null; pickup?: { cause?: string; next?: string }; strategicGoalId?: string; title: string; objective: string; intuition?:string;intuitionId?:string|null; status: string; progress: { done: number; total: number }; needsApproval: Need[]; nodes: Node[]; changes: Array<{ at: string | null; reason: string | null; replaced: string | null }>; comments: Comment[]; abilities?: { missing: string[]; text: string } | null };

// Aura's text never uses emoji: the state of a need is a word and a colour.
const STATE_WORD: Record<string, [string, string]> = { have: ['påslagen', 'enabled'], missing: ['saknas', 'missing'], approval: ['ditt ja', 'your yes'] };
const chip = (state?: string | null, approval?: boolean) => state === 'have' ? 'bg-emerald-950 text-emerald-200' : state === 'missing' ? 'bg-rose-950 text-rose-200' : state === 'approval' || approval ? 'bg-amber-950 text-amber-200' : 'bg-neutral-800 text-neutral-300';
// Every box is white; the one being worked on is blue and blinks. Whether a step is done or failed is a word.
const STATUS_TEXT: Record<string, string> = { FAILED: 'text-rose-300', VERIFIED: 'text-white/60' };
const working = (status: string) => status === 'RUNNING' || status === 'DISPATCHED';

// Inactive lines stay quiet white; every active dependency route pulses faint blue toward the goal.
const LINE = 'rgba(255,255,255,.28)';
const PATH = 'rgba(88,180,240,.88)';
const PATH_GLOW = 'drop-shadow(0 0 3px rgba(65,172,240,.6))';
const BOARD_CSS = `
@keyframes jaco-working{0%,100%{border-color:rgba(56,189,248,.55);box-shadow:0 0 0 0 rgba(56,189,248,0)}50%{border-color:rgba(56,189,248,1);box-shadow:0 0 18px 2px rgba(56,189,248,.55)}}
.jaco-working{animation:jaco-working 1.8s ease-in-out infinite}
@media (prefers-reduced-motion: reduce){.jaco-working{animation:none;border-color:rgb(56,189,248);box-shadow:0 0 14px 2px rgba(56,189,248,.45)}}
.jaco-goal{box-shadow:0 0 28px 6px rgba(255,255,255,.16),0 0 2px rgba(253,224,71,.6)}
.jaco-tree ul{position:relative;display:flex;justify-content:center;margin:0;padding:26px 0 0}
.jaco-tree li{position:relative;list-style:none;display:flex;flex-direction:column;align-items:center;padding:26px 8px 0}
.jaco-tree li::before,.jaco-tree li::after{content:'';position:absolute;top:0;right:50%;width:50%;height:26px;border-top:1px solid ${LINE}}
.jaco-tree li::after{right:auto;left:50%;border-left:1px solid ${LINE}}
.jaco-tree li:only-child::before,.jaco-tree li:only-child::after{display:none}
.jaco-tree li:only-child{padding-top:0}
.jaco-tree li:first-child::before,.jaco-tree li:last-child::after{border:0 none}
.jaco-tree li:last-child::before{border-right:1px solid ${LINE};border-radius:0 8px 0 0}
.jaco-tree li:first-child::after{border-radius:8px 0 0 0}
.jaco-tree ul ul::before{content:'';position:absolute;top:0;left:50%;height:26px;border-left:1px solid ${LINE}}
.jaco-tree li.jp-l::before{border-top-color:${PATH};filter:${PATH_GLOW}}
.jaco-tree li.jp-r::after{border-top-color:${PATH};filter:${PATH_GLOW}}
.jaco-tree li.jp-v::after{border-left-color:${PATH};filter:${PATH_GLOW}}
.jaco-tree li.jp-v:last-child::before{border-right-color:${PATH};filter:${PATH_GLOW}}
.jaco-tree ul.jaco-path-ul::before{border-color:${PATH};filter:${PATH_GLOW}}
@keyframes jaco-live-path{0%,100%{opacity:.50}50%{opacity:.95}}
.jaco-tree li.jp-l::before,.jaco-tree li.jp-r::after,.jaco-tree li.jp-v::after,.jaco-tree ul.jaco-path-ul::before{animation:jaco-live-path 2.5s ease-in-out infinite}
@media(prefers-reduced-motion:reduce){.jaco-tree li.jp-l::before,.jaco-tree li.jp-r::after,.jaco-tree li.jp-v::after,.jaco-tree ul.jaco-path-ul::before{animation:none;opacity:.85}}
.jaco-tree > ul{padding-top:0;width:max-content;min-width:100%}`;

// True when the work is somewhere in this branch: its line up to the goal glows.
const onPath = (item: TreeItem): boolean => !item.repeat && (working(item.node.status) || item.children.some(onPath));
// Which line pieces above child i glow: its own drop (v), and the bar from it to the middle where the parent's line
// comes down (l = left half, r = right half of each box's share of the bar).
export function litLine(items: TreeItem[]): string[] {
  const active = items.flatMap((item, index) => onPath(item) ? [index] : []);
  const c = (items.length - 1) / 2;
  // The union of paths is required when Aura works on several independent subgoals.
  // Each path connects its active branch to the middle of the parent bar.
  return items.map((_, i) => !active.length ? '' : [
    active.includes(i) ? 'jp-v' : '',
    active.some(p => i - 0.5 >= Math.min(p, c) && i <= Math.max(p, c)) ? 'jp-l' : '',
    active.some(p => i >= Math.min(p, c) && i + 0.5 <= Math.max(p, c)) ? 'jp-r' : '',
  ].filter(Boolean).join(' '));

}

const LIVE = (n: Node) => n.status !== 'SUPERSEDED' && n.status !== 'CANCELLED';
export type TreeItem = { node: Node; children: TreeItem[]; repeat: boolean };
// The plan's steps as a tree read backwards from the goal: the subgoals nothing else builds on hang directly under the
// goal, and each box has what it needs first below it. A step that several subgoals need is drawn in full once and
// named again where it recurs, so the tree stays a tree. Replaced steps leave the tree; the goal's card says why.
export function planTree(nodes: Node[]): TreeItem[] {
  const live = nodes.filter(LIVE);
  const byKey = new Map(live.map(n => [n.key, n]));
  const builtOn = new Set(live.flatMap(n => n.dependencies.filter(k => byKey.has(k))));
  const seen = new Set<string>();
  const grow = (node: Node, path: Set<string>): TreeItem => {
    if (seen.has(node.key) || path.has(node.key)) return { node, children: [], repeat: true };
    seen.add(node.key);
    const next = new Set(path).add(node.key);
    const below = node.dependencies.map(k => byKey.get(k)).filter((n): n is Node => Boolean(n));
    return { node, repeat: false, children: below.map(n => grow(n, next)) };
  };
  const roots = live.filter(n => !builtOn.has(n.key));
  const tree = (roots.length ? roots : live.slice(-1)).map(n => grow(n, new Set()));
  // Anything a cycle kept out of reach still gets a place under the goal.
  for (const n of live) if (!seen.has(n.key)) tree.push(grow(n, new Set()));
  return tree;
}

// The plan to show first: the one asked for, else the one Aura is working on, else the newest.
export function pickPlan(plans: Plan[], focus: string | null): Plan | null {
  return plans.find(p => p.id === focus) || plans.find(p => p.nodes.some(n => working(n.status))) || plans.find(p => p.status === 'ACTIVE') || plans[0] || null;
}

// The thinker at the board: the mark of the goal and of the Gameboard itself.
const GoalMark = GameboardMark;

function CommentBox({ graphId, nodeKey, onSaved }: { graphId: string; nodeKey: string | null; onSaved: () => void }) {
  const { tr } = useUiLanguage();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    if (text.trim().length < 2) return;
    try {
      const r = await fetch('/api/aura/plan/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ graphId, nodeKey, text }) }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      setText(''); setError(''); onSaved();
    } catch (e: any) { setError(String(e?.message || e)); }
  };
  return <div className="mt-3 flex gap-1">
    <input value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save(); }}
      placeholder={nodeKey ? tr('Din synpunkt på det här steget…', 'Your view on this step…') : tr('Din synpunkt på hela planen…', 'Your view on the whole plan…')}
      className="flex-1 rounded border border-neutral-700 bg-black px-2 py-1.5 text-sm" />
    <button type="button" onClick={() => void save()} className="rounded border border-neutral-600 px-3 text-sm">{tr('Skicka', 'Send')}</button>
    {error && <span role="alert" className="text-xs text-amber-300">{error}</span>}
  </div>;
}

function Notes({ comments }: { comments: Comment[] }) {
  const { tr } = useUiLanguage();
  if (!comments.length) return null;
  return <div className="mt-3 space-y-1.5">{comments.map(c => <div key={c.id} className="flex gap-1.5 text-sm">
    {c.author === 'aura' ? <img src="/branding/aura-memory.png" alt="" aria-hidden="true" width={20} height={20} className="mt-0.5 h-5 w-5 shrink-0 rounded-full" title={tr('Sparat i minnet', 'Saved to memory')} /> : <MessageSquare size={14} className="mt-0.5 text-neutral-300" />}
    <span><strong className="font-medium">{c.author === 'aura' ? 'Aura' : c.author === 'operator' ? tr('Du', 'You') : tr('Observation', 'Observation')}:</strong> {c.text}</span>
  </div>)}</div>;
}

const ACTION_WORD: Record<string, [string, string]> = {
  approve: ['Godkänn', 'Approve'], reject: ['Avslå', 'Reject'], confirm: ['Bekräfta resultatet', 'Confirm the result'],
  resume: ['Fortsätt', 'Continue'], cancel: ['Avsluta uppdraget', 'End the mission'],
};

export function decisionGuidance(decision: Decision, language: 'sv' | 'en' = 'en') {
  const positive = decision.actions.find(requiresOperatorConfirmation) || 'approve';
  const sv = language === 'sv';
  const effect = decision.kind === 'MISSION'
    ? positive === 'confirm'
      ? (sv ? 'markerar uppdragets verifierade resultat som godkänt' : 'mark the mission’s verified result as approved')
      : (sv ? 'fortsätter uppdraget en gång från det senast sparade läget' : 'continue the mission once from its latest saved state')
    : decision.kind === 'TOOL'
      ? (sv ? 'lägga till verktyget hon föreslår, med läsåtkomst' : 'add the tool she proposes, with read access')
    : decision.kind === 'MCP_SOURCE'
      ? (sv ? 'aktiverar den här avgränsade verktygskällan' : 'activate this bounded tool source')
      : decision.kind === 'MANDATE'
        ? (sv ? 'aktiverar detta mandat inom den omfattning som visas' : 'activate this mandate within the scope shown')
        : decision.kind === 'JOB'
          ? (sv ? 'startar detta avgränsade arbete' : 'start this bounded work')
          : (sv ? 'utför den här avgränsade åtgärden en gång' : 'perform this bounded action once');
  const safer = decision.kind === 'MISSION'
    ? (sv ? 'Öppna evidensen först eller avsluta uppdraget utan att fortsätta.' : 'Review the evidence first, or end the mission without continuing it.')
    : decision.kind === 'TOOL'
      ? (sv ? 'Avslå och be Aura lösa steget med de verktyg hon har, eller lägg till verktyget själv i inställningarna.' : 'Reject and ask Aura to solve the step with the tools she has, or add the tool yourself in the settings.')
    : decision.kind === 'MCP_SOURCE'
      ? (sv ? 'Låt verktyget vara avstängt och granska källan innan den aktiveras.' : 'Keep the tool disabled and inspect its source before activating it.')
      : decision.kind === 'MANDATE'
        ? (sv ? 'Begränsa mandatets tid eller omfattning innan det aktiveras.' : 'Narrow the mandate’s duration or scope before activating it.')
        : (sv ? 'Be Aura begränsa åtgärden eller börja med en skrivskyddad kontroll.' : 'Ask Aura to narrow the action or begin with a read-only check.');
  return {
    what: sv ? `Aura vill ${effect}: ${decision.title}.` : `Aura wants to ${effect}: ${decision.title}.`,
    why: decision.reason,
    safer,
    acknowledgement: sv ? `Jag förstår detta och godkänner att Aura ${effect}.` : `I understand this and approve Aura to ${effect}.`,
  };
}

// One decision with its buttons. The operator's click goes to the same approval center as the rest of JACO.
function DecisionRow({ decision, onDone, compact = false }: { decision: Decision; onDone: () => void; compact?: boolean }) {
  const { tr, language } = useUiLanguage();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const guidance = decisionGuidance(decision, language);
  const decide = async (action: string) => {
    if (requiresOperatorConfirmation(action) && !acknowledged) {
      setError(tr('Bocka i bekräftelsen först.', 'Check the confirmation box first.'));
      return;
    }
    setBusy(action); setError('');
    try {
      const r = await fetch(`/api/aura/workbench/approvals/${encodeURIComponent(decision.id)}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        decision: action,
        note: `Operator decision from the Gameboard: ${action}`,
        confirmation: buildOperatorConfirmation(decision.id, action, acknowledged, guidance.acknowledgement),
      }) }).then(readAuraResponse);
      assertDecisionReceipt(r,decision.id,action);
      onDone();
    } catch (e: any) { setError(String(e?.message || e)); }
    finally { setBusy(null); }
  };
  const hasPositive = decision.actions.some(requiresOperatorConfirmation);
  return <div className="rounded-lg border border-amber-300/70 bg-amber-950/20 p-3 text-sm">
    {!compact && <div className="font-medium text-amber-100">{decision.title.split('\n')[0].slice(0, 160)}</div>}
    <div className="mt-2 space-y-2 text-[15px] leading-relaxed text-amber-50/90">
      <p><strong>{tr('Vad Aura vill göra:', 'What Aura wants to do:')}</strong> {guidance.what}</p>
      <p><strong>{tr('Varför Aura frågar:', 'Why Aura is asking:')}</strong> {guidance.why}</p>
      <p><strong>{tr('Säkrare väg:', 'Safer option:')}</strong> {guidance.safer}</p>
    </div>
    {hasPositive && <label className="mt-3 flex cursor-pointer items-start gap-2 rounded border border-amber-200/30 bg-black/30 p-2.5 text-sm leading-relaxed text-amber-50">
      <input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} className="mt-1 h-4 w-4 accent-amber-300" />
      <span>{guidance.acknowledgement}</span>
    </label>}
    <div className="mt-2 flex flex-wrap gap-1.5">{decision.actions.map(a => <button key={a} type="button" disabled={busy !== null || (requiresOperatorConfirmation(a) && !acknowledged)} onClick={() => void decide(a)}
      aria-disabled={requiresOperatorConfirmation(a) && !acknowledged || undefined}
      className={`rounded px-3 py-1.5 text-sm font-semibold disabled:opacity-50 ${requiresOperatorConfirmation(a) && !acknowledged ? 'cursor-not-allowed opacity-40' : ''} ${a === 'cancel' || a === 'reject' ? 'border border-white/40 text-white' : 'bg-amber-300 text-black hover:bg-amber-200'}`}>{busy === a ? '…' : tr(...(ACTION_WORD[a] || [a, a]))}</button>)}</div>
    {error && <p role="alert" className="mt-1 text-xs text-rose-300">{error}</p>}
  </div>;
}

// A need that only the operator can allow: one click records the yes on the step, where Aura and her helpers read
// it as the operator's direction. Money is never allowed in advance: the payment itself still asks.
function AllowNeed({ graphId, node, need, onSaved }: { graphId: string; node: Node; need: Need; onSaved: () => void }) {
  const { tr } = useUiLanguage();
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const allowed = node.comments.some(c => c.author === 'operator' && c.text.includes(need.label) && /^(Ja|Yes):/.test(c.text));
  if (allowed || state === 'saved') return <span className="rounded bg-emerald-950 px-2 py-0.5 text-xs text-emerald-200">{need.label}: {tr('ditt ja finns', 'you said yes')}</span>;
  const text = need.kind === 'payment'
    ? tr(`Ja: ${need.label} får förberedas i det här steget. Fråga mig vid själva betalningen.`, `Yes: ${need.label} may be prepared in this step. Ask me at the payment itself.`)
    : tr(`Ja: ${need.label} i det här steget. Säg till vad du gjorde.`, `Yes: ${need.label} in this step. Tell me what you did.`);
  const save = async () => {
    setState('saving');
    try {
      const r = await fetch('/api/aura/plan/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ graphId, nodeKey: node.key, text }) }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      setState('saved'); onSaved();
    } catch { setState('idle'); }
  };
  return <button type="button" disabled={state === 'saving'} onClick={() => void save()} title={text}
    className="rounded bg-amber-300 px-2 py-0.5 text-xs font-semibold text-black hover:bg-amber-200 disabled:opacity-50">{tr('Ja, det får du', 'Yes, you may')}: {need.label}</button>;
}

// The operator's hand on a mission, from the board: pause, resume, send a change, end the mission, end the goal.
// Pause and the change are recorded on the mission ledger and never abort a running step. Ending is confirmed in
// place, with what it does spelled out, before anything is sent. Every call goes to the same workbench routes as
// the rest of JACO, so the board grants no authority of its own.
function MissionControls({ mission, onDone, compact = false }: { mission: ObservedMission; onDone: () => void; compact?: boolean }) {
  const { tr } = useUiLanguage();
  const can = missionControlState(mission);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [change, setChange] = useState('');
  const [ask, setAsk] = useState<'end' | 'goal' | null>(null);
  const post = async (action: string, route: string, body: Record<string, unknown>) => {
    setBusy(action); setError(''); setNote('');
    try {
      const r = await fetch(`/api/aura/workbench/missions/${encodeURIComponent(mission.identity)}/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      return r;
    } catch (e: any) { setError(String(e?.message || e)); return null; }
    finally { setBusy(null); }
  };
  const pause = async () => { if (await post('pause', 'pause', {})) onDone(); };
  const resume = async () => { if (await post('resume', 'resume', {})) onDone(); };
  const steer = async () => {
    const instruction = change.trim();
    if (instruction.length < 2) return;
    const r = await post('steer', 'steer', { instruction, requestId: crypto.randomUUID() });
    if (r) {
      setChange('');
      setNote(tr(`Aura läser ändringen vid nästa planeringssteg (revision ${r.steering?.revision ?? '?'}). Ett steg som redan kör avbryts inte.`, `Aura reads the change at the next planning step (revision ${r.steering?.revision ?? '?'}). A step already running is not interrupted.`));
      onDone();
    }
  };
  // Ending is held here for UNDO_SECONDS before anything is sent: a wrong click is taken back without reaching the
  // runtime, where a cancelled mission cannot be reopened.
  const [pending, setPending] = useState<{ kind: 'end' | 'goal'; left: number } | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) window.clearInterval(timer.current); }, []);
  const undo = () => { if (timer.current) window.clearInterval(timer.current); timer.current = null; setPending(null); };
  const schedule = (kind: 'end' | 'goal') => {
    if (timer.current) return;
    setAsk(null); setPending({ kind, left: UNDO_SECONDS });
    timer.current = window.setInterval(() => setPending(current => {
      if (!current) return null;
      if (current.left > 1) return { ...current, left: current.left - 1 };
      if (timer.current) window.clearInterval(timer.current); timer.current = null;
      void (current.kind === 'end' ? post('end', 'cancel', {}) : post('goal', 'end-goal', { confirm: true })).then(r => { if (r) onDone(); });
      return null;
    }), 1000);
  };
  const end = async () => schedule('end');
  const endGoal = async () => schedule('goal');
  const button = 'rounded border px-2.5 py-1 text-xs font-medium disabled:opacity-50';
  const stateColour = can.state === 'paused' ? 'text-amber-200' : can.state === 'blocked' ? 'text-rose-200' : can.state === 'working' ? 'text-sky-200' : 'text-neutral-300';
  return <div data-testid="mission-controls" data-mission-id={mission.identity} data-mission-state={can.state}
    className={`rounded-lg border bg-neutral-950 p-3 text-sm ${can.state === 'paused' ? 'border-amber-400/60' : 'border-neutral-700'}`}>
    {!compact && <div className="flex flex-wrap items-baseline justify-between gap-2">
      <div className="font-medium text-white" title={mission.goal}>{short(mission.goal, 110)}</div>
      <span className={`text-xs uppercase tracking-widest ${stateColour}`}>{tr(...MISSION_STATE_WORD[can.state])}{mission.paused?.at ? ` · ${new Date(mission.paused.at).toLocaleTimeString()}` : ''}</span>
    </div>}
    {compact && <div className={`text-xs uppercase tracking-widest ${stateColour}`}>{tr('Uppdraget', 'The mission')} · {tr(...MISSION_STATE_WORD[can.state])}</div>}
    {can.state==='waiting'&&mission.planningDeferral?.code&&<p className="text-xs text-amber-200">{tr('Väntar på planeringsåterhämtning','Waiting for planning recovery')}: {mission.planningDeferral.code}</p>}
    <div className="mt-2 flex flex-wrap gap-1.5">
      {can.pause && <button type="button" disabled={busy !== null} onClick={() => void pause()} className={`${button} border-amber-300/60 text-amber-100 hover:bg-amber-950/40`}>{busy === 'pause' ? '…' : tr('Pausa', 'Pause')}</button>}
      {can.resume && <button type="button" disabled={busy !== null} onClick={() => void resume()} className={`${button} border-sky-300/60 bg-sky-300 text-black hover:bg-sky-200`}>{busy === 'resume' ? '…' : tr('Återuppta', 'Resume')}</button>}
      {can.end && <button type="button" disabled={busy !== null} aria-pressed={ask === 'end'} onClick={() => setAsk(ask === 'end' ? null : 'end')} className={`${button} border-white/40 text-white hover:bg-white/10`}>{tr('Avsluta uppdraget', 'End the mission')}</button>}
      {can.endGoal && <button type="button" disabled={busy !== null} aria-pressed={ask === 'goal'} onClick={() => setAsk(ask === 'goal' ? null : 'goal')} className={`${button} border-rose-300/50 text-rose-100 hover:bg-rose-950/40`}>{tr('Avsluta målet', 'End the goal')}</button>}
    </div>
    {mission.tacticalStrategy && <div data-testid="gameboard-tactical-strategy" className="mt-2 space-y-1 rounded border border-sky-900/60 bg-sky-950/20 p-2 text-xs">
      <div className="font-semibold text-sky-200">{tr('Strategiskt nästa drag', 'Strategic next move')} · {mission.tacticalStrategy.receiptCount} {tr('kvitton', 'receipts')}</div>
      <p className="text-neutral-400">{tr('Rekommendation från uppdragsloggen, inte ett utfört steg.', 'Recommendation from the mission ledger, not an executed step.')}</p>
      {mission.tacticalStrategy.status === 'HOLD' ? <p className="text-amber-200">{tr('Avvaktar befintlig kontroll', 'Waiting for existing control')} · {mission.tacticalStrategy.reason}</p>
        : <div className="flex flex-wrap gap-1.5">{(Array.isArray(mission.tacticalStrategy.moves) ? mission.tacticalStrategy.moves : []).map(move => {
          const labels: Record<string, [string, string]> = { inspect: ['Undersök orsaken', 'Inspect evidence'], 'change-approach': ['Byt strategi', 'Change approach'], verify: ['Verifiera', 'Verify'], advance: ['Fortsätt mot målet', 'Advance toward goal'] };
          const label = labels[move.id] ? tr(...labels[move.id]) : move.title;
          return <button key={move.id} type="button" disabled={!can.steer || busy !== null} title={move.title}
            onClick={() => setChange(tr('Anpassa nästa drag inom befintligt mandat: ', 'Adapt the next move within the existing mandate: ') + move.title)}
            className={`${button} ${move.preferred ? 'border-sky-400/70 text-sky-100' : 'border-neutral-700 text-neutral-300'}`}>{label}{move.preferred ? tr(' · rek.', ' · rec.') : ''}</button>;
        })}</div>}
    </div>}
    {can.steer && <div className="mt-2 flex gap-1">
      <input value={change} onChange={e => setChange(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void steer(); }} maxLength={2000} disabled={busy !== null}
        aria-label={tr('Ändring till Aura', 'Change for Aura')} placeholder={tr('Uppdatera körande strategi: vad Aura ska göra annorlunda…', 'Update running strategy: what Aura should do differently…')}
        className="flex-1 rounded border border-neutral-700 bg-black px-2 py-1.5 text-sm" />
      <button type="button" disabled={busy !== null || change.trim().length < 2} onClick={() => void steer()} className={`${button} border-neutral-600 text-neutral-100`}>{busy === 'steer' ? '…' : tr('Uppdatera', 'Update')}</button>
    </div>}
    {can.steer && <p className="mt-1 text-xs text-neutral-400">{tr('Ändringen gäller nästa säkra planeringssteg. Aura kan byta strategi utan att avbryta ett verktyg som redan kör.', 'The change applies at the next safe planning step. Aura can switch strategy without interrupting an in-flight tool.')}</p>}
    {ask === 'end' && <div role="group" aria-label={tr('Bekräfta avslut', 'Confirm ending')} className="mt-2 rounded border border-amber-200/30 bg-black/30 p-2.5 text-sm leading-relaxed text-amber-50">
      <p>{tr('Uppdraget avslutas: ett steg som redan kör får bli klart, inget nytt startas, och målet finns kvar på spelplanen.', 'The mission ends: a step already running may finish, nothing new starts, and the goal stays on the board.')}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" disabled={busy !== null} onClick={() => void end()} className={`${button} border-white/40 bg-white text-black`}>{busy === 'end' ? '…' : tr('Ja, avsluta uppdraget', 'Yes, end the mission')}</button>
        <button type="button" onClick={() => setAsk(null)} className={`${button} border-neutral-600 text-neutral-200`}>{tr('Ångra', 'Keep it')}</button>
      </div>
    </div>}
    {ask === 'goal' && <div role="group" aria-label={tr('Bekräfta avslut av målet', 'Confirm ending the goal')} className="mt-2 rounded border border-rose-300/30 bg-black/30 p-2.5 text-sm leading-relaxed text-rose-50">
      <p>{tr('Hela målet avslutas: allt arbete för målet stoppas, dess uppdrag avslutas och målet planeras inte igen. Det som redan är gjort finns kvar som evidens.', 'The whole goal ends: all work for it stops, its missions end, and the goal is not planned again. What was done stays as evidence.')}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" disabled={busy !== null} onClick={() => void endGoal()} className={`${button} border-rose-300/60 bg-rose-300 text-black`}>{busy === 'goal' ? '…' : tr('Ja, avsluta målet', 'Yes, end the goal')}</button>
        <button type="button" onClick={() => setAsk(null)} className={`${button} border-neutral-600 text-neutral-200`}>{tr('Ångra', 'Keep it')}</button>
      </div>
    </div>}
    {pending && <div role="status" data-testid="mission-end-undo" className="mt-2 flex items-center justify-between gap-2 rounded border border-amber-300/50 bg-amber-950/30 p-2 text-sm text-amber-50">
      <span>{pending.kind === 'end' ? tr(`Uppdraget avslutas om ${pending.left} s.`, `The mission ends in ${pending.left} s.`) : tr(`Målet avslutas om ${pending.left} s.`, `The goal ends in ${pending.left} s.`)}</span>
      <button type="button" onClick={undo} className={`${button} border-amber-200 bg-amber-200 text-black`}>{tr('Ångra', 'Undo')}</button>
    </div>}
    {note && <p role="status" className="mt-2 text-xs text-sky-200">{note}</p>}
    {error && <p role="alert" className="mt-2 text-xs text-rose-300">{error}</p>}
  </div>;
}

// The large card a click opens, over the tree. Escape or the cross closes it.
function Card({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const { tr } = useUiLanguage();
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/75 p-4 pt-12" onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label={label} onClick={e => e.stopPropagation()}
      className="relative w-full max-w-2xl rounded-xl border border-neutral-600 bg-neutral-950 p-5 text-neutral-100 shadow-2xl">
      <button type="button" onClick={onClose} aria-label={tr('Stäng', 'Close')} className="absolute right-3 top-3 text-neutral-400 hover:text-white"><X size={18} /></button>
      {children}
    </div>
  </div>;
}

// Works for a goal that has not started too: there is no mission to pause yet.
function GoalPause({ plan, onDone }: { key?: string; plan: Plan; onDone: () => void }) {
  const { tr } = useUiLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (plan.source !== 'AGENT_BOARD' || !['ACTIVE', 'NEEDS_REPLAN'].includes(plan.status)) return null;
  const paused = Boolean(plan.pausedAt);
  const send = async () => {
    setBusy(true); setError('');
    try {
      const r = await fetch(`/api/aura/gameboard/missions/${encodeURIComponent('goal:' + plan.id)}/${paused ? 'resume' : 'pause'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(readAuraResponse);
      if (r.success === false) throw new Error(r.error);
      onDone();
    } catch (e: any) { setError(String(e?.message || e)); }
    finally { setBusy(false); }
  };
  return <div data-testid="goal-pause" className="flex flex-wrap items-center gap-2 text-xs">
    <button type="button" disabled={busy} onClick={() => void send()} className="rounded border border-amber-300/60 px-2.5 py-1 font-medium text-amber-100 disabled:opacity-50">{paused ? tr('Återuppta målet', 'Resume the goal') : tr('Pausa målet', 'Pause the goal')}</button>
    {paused && <span role="status" className="text-amber-200">{tr('Pausat. Inget nytt startar för målet.', 'Paused. Nothing new starts for this goal.')}</span>}
    {error && <span role="alert" className="text-rose-300">{error}</span>}
  </div>;
}

function StepCard({ plan, node, planCurrent, decisions, missions, onPick, onClose, onSaved }: { plan: Plan; node: Node; planCurrent: boolean; decisions: Decision[]; missions: ObservedMission[]; onPick: (key: string | null) => void; onClose: () => void; onSaved: () => void }) {
  const { tr } = useUiLanguage();
  const waiting = decisions.filter(d => node.missionId && decisionMission(d) === node.missionId);
  const askYes = planCurrent ? node.needs.filter(x => x.approval || x.state === 'approval') : [];
  const receipts = node.evidenceRefs || [];
  const stepMission = missions.find(m => node.missionId && m.identity === node.missionId && missionControlState(m).live) || null;
  const reportedWithoutReceipt = node.status === 'VERIFIED' && receipts.length === 0;
  const after = plan.nodes.filter(n => LIVE(n) && n.dependencies.includes(node.key));
  const before = plan.nodes.filter(n => LIVE(n) && node.dependencies.includes(n.key));
  const link = (n: Node) => <button key={n.key} type="button" onClick={() => onPick(n.key)} className="rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-sky-400">{n.title}</button>;
  return <Card label={node.title} onClose={onClose}>
    <div className="text-xs uppercase tracking-widest text-neutral-400">{working(node.status) ? tr('Aktivt delmål', 'Active subgoal') : tr('Delmål', 'Subgoal')} · {node.statusText}</div>
    <h3 className="mt-1 pr-6 text-xl font-semibold leading-snug">{node.title}</h3>
    {stepMission && <div className="mt-3"><MissionControls mission={stepMission} compact onDone={onSaved} /></div>}
    {waiting.length > 0 && <div className="mt-3 space-y-2"><div className="text-xs uppercase tracking-widest text-amber-300">{tr('Väntar på ditt beslut', 'Waiting for your decision')}</div>
      {waiting.map(d => <React.Fragment key={d.id}><DecisionRow decision={d} compact onDone={onSaved} /></React.Fragment>)}</div>}
    {askYes.length > 0 && <div className="mt-3"><div className="text-xs uppercase tracking-widest text-amber-300">{tr('Behöver ditt ja', 'Needs your yes')}</div>
      <div className="mt-1 flex flex-wrap gap-1.5">{askYes.map(x => <React.Fragment key={x.kind + x.label}><AllowNeed graphId={plan.id} node={node} need={x} onSaved={onSaved} /></React.Fragment>)}</div></div>}
    <p className="mt-3 whitespace-pre-wrap text-base leading-relaxed text-neutral-200">{node.objective}</p>
    <div className="mt-4 rounded-lg border border-neutral-800 p-3 text-sm">
      <div className="text-xs uppercase tracking-widest text-neutral-400">{tr('Varför', 'Why')}</div>
      <p className="mt-1">{after.length
        ? tr('Det behövs för att nå', 'It is needed to reach') + ': ' + after.map(n => n.title).join(', ') + '. ' + tr('Det leder i sin tur mot målet', 'That in turn leads to the goal') + ': '
        : tr('Det leder direkt till målet', 'It leads directly to the goal') + ': '}{plan.intuition || plan.objective}</p>
    </div>
    {before.length > 0 && <div className="mt-3 text-sm"><div className="text-xs uppercase tracking-widest text-neutral-400">{tr('Behöver först', 'Needs first')}</div><div className="mt-1 flex flex-wrap gap-1">{before.map(link)}</div></div>}
    {after.length > 0 && <div className="mt-3 text-sm"><div className="text-xs uppercase tracking-widest text-neutral-400">{tr('Leder vidare till', 'Leads on to')}</div><div className="mt-1 flex flex-wrap gap-1">{after.map(link)}</div></div>}
    {node.needs.length > 0 && <div className="mt-3"><div className="text-xs uppercase tracking-widest text-neutral-400">{tr('Vad steget behöver', 'What the step needs')}</div>
      <div className="mt-1 flex flex-wrap gap-1">{node.needs.map(x => <span key={x.kind + x.label} className={`rounded px-2 py-0.5 text-xs ${chip(x.state, x.approval)}`}>{x.label}{x.state ? ` (${tr(...STATE_WORD[x.state])})` : ''}</span>)}</div></div>}
    {reportedWithoutReceipt && <p role="status" className="mt-3 rounded border border-amber-900 bg-amber-950/20 p-2 text-sm text-amber-200">{tr('Aura har rapporterat att steget är klart, men ingen verifieringsreferens finns. Det visas därför inte som verifierat i trädet.', 'Aura reports completion but no verification reference exists. It is therefore not shown as verified in the tree.')}</p>}
    {receipts.length>0 && <section className="mt-3 rounded border border-blue-900/60 bg-[#0b192b] p-3" data-testid="gameboard-step-receipts">
      <div className="text-xs font-semibold text-blue-200">{tr('Verifieringsreferenser från runtime','Runtime verification references')} ({receipts.length})</div>
      <div className="mt-2 flex flex-wrap gap-1.5">{receipts.map((ref,i)=><code key={i} className="break-all rounded border border-blue-900 px-2 py-1 text-[11px] text-blue-100">{ref}</code>)}</div>
      {node.missionId && /^mission-[A-Za-z0-9-]+$/.test(node.missionId) &&
        <button type="button" className="mt-2 text-xs text-blue-300 underline" onClick={()=>{window.dispatchEvent(new CustomEvent('jaco:open-mission-evidence',{detail:node.missionId}));onClose();}}>
          {tr('Öppna fullständig uppdragsevidens','Open full mission evidence')}</button>}
    </section>}
    {node.failure && <p className="mt-3 text-sm text-rose-300">{node.failure.slice(0, 900)}</p>}
    <Notes comments={node.comments} />
    <CommentBox graphId={plan.id} nodeKey={node.key} onSaved={onSaved} />
    <button type="button" onClick={() => onPick(null)} className="mt-4 text-xs text-sky-300 hover:underline">{tr('Visa målet', 'Show the goal')}</button>
  </Card>;
}

function GoalCard({ plan, planCurrent, missions, onClose, onSaved }: { plan: Plan; planCurrent: boolean; missions: ObservedMission[]; onClose: () => void; onSaved: () => void }) {
  const { tr } = useUiLanguage();
  const progress = verifiedPlanProgress(plan.nodes);
  const mine = missions.filter(m => missionControlState(m).live && plan.nodes.some(n => n.missionId === m.identity));
  return <Card label={plan.objective} onClose={onClose}>
    <div className="flex items-center gap-2 text-xs uppercase tracking-widest text-yellow-300"><GoalMark size={40} />{tr('Målet', 'The goal')} · {tr('Verifierat', 'Verified')} {progress.verified}/{progress.total}</div>
    <h3 className="mt-1 pr-6 text-xl font-semibold leading-snug">{plan.intuition || plan.objective}</h3>
    {plan.intuition && plan.intuition !== plan.objective && <p className="mt-3 rounded border border-neutral-700 p-2 text-xs text-neutral-300">{tr('Nuvarande strategiskt delmål','Current strategic subgoal')}: {plan.objective}</p>}
    {plan.abilities && <p className={`mt-3 text-sm ${plan.abilities.missing.length ? 'text-amber-200' : 'text-emerald-300'}`} data-testid="aura-abilities">{plan.abilities.text}</p>}
    {mine.length > 0 && <div className="mt-3 space-y-2"><div className="text-xs uppercase tracking-widest text-neutral-400">{tr('Målets pågående uppdrag', 'The goal’s missions in progress')}</div>
      {mine.map(m => <React.Fragment key={m.identity}><MissionControls mission={m} onDone={onSaved} /></React.Fragment>)}</div>}
    {plan.needsApproval.length > 0 && <p className="mt-3 flex items-center gap-1.5 text-sm text-amber-300"><ShieldAlert size={14} />{tr('Behöver ditt godkännande när det blir aktuellt', 'Needs your approval when the time comes')}: {plan.needsApproval.map(n => n.label).join(', ')}</p>}
    {plan.changes.length > 0 && <div className="mt-4"><div className="flex items-center gap-1 text-xs uppercase tracking-widest text-neutral-400"><GitBranch size={12} />{tr('Ändringar i planen', 'Changes to the plan')}</div>
      {plan.changes.map((c, i) => <p key={i} className="mt-1 text-sm text-neutral-300">{c.reason}</p>)}</div>}
    {planCurrent && <ToolWorkshopPanel goalId={plan.id} />}
    <Notes comments={plan.comments} />
    <CommentBox graphId={plan.id} nodeKey={null} onSaved={onSaved} />
  </Card>;
}

function Branch({ item, order, onPick, lit = '', waitingOn }: { item: TreeItem; order: Map<string, number>; onPick: (key: string) => void; lit?: string; waitingOn: Set<string> }) {
  const { tr } = useUiLanguage();
  const n = item.node;
  const waits = Boolean(n.missionId && waitingOn.has(n.missionId));
  const active = working(n.status);
  const box = item.repeat
    ? <button type="button" onClick={() => onPick(n.key)} className="w-44 rounded-lg border border-dashed border-white/30 bg-black px-3 py-2 text-center text-xs text-white/60 hover:border-white/70">
        {tr('Samma som steg', 'Same as step')} {order.get(n.key)}: {n.title}</button>
    : <button type="button" onClick={() => onPick(n.key)} data-working={active || undefined}
        className={`w-52 rounded-lg border bg-black px-3 py-2.5 text-left transition-colors hover:bg-white/[.06] ${active ? 'jaco-working border-sky-400' : 'border-white/75'}`}>
        <div className={`text-[10px] font-medium uppercase tracking-[.18em] ${active ? 'text-sky-300' : STATUS_TEXT[n.status] || 'text-white/60'}`}>{active ? tr('Aktivt delmål', 'Active subgoal') : `${tr('Steg', 'Step')} ${order.get(n.key)}`} · {n.statusText}</div>
        <div className="mt-1 text-[13px] font-medium leading-snug text-white">{n.title}</div>
        {waits && <div className="mt-1.5 inline-block rounded bg-amber-300 px-1.5 py-0.5 text-[10px] font-semibold text-black">{tr('Väntar på ditt ja', 'Waiting for your yes')}</div>}
        {(n.needs.length > 0 || n.comments.length > 0) && <div className="mt-1.5 text-[10px] text-white/50">{n.needs.slice(0, 3).map(x => x.label).join(' · ')}{n.comments.length ? `${n.needs.length ? ' · ' : ''}${n.comments.length} ${tr('anteckningar', 'notes')}` : ''}</div>}
      </button>;
  const lines = litLine(item.children);
  return <li className={lit || undefined}>{box}{item.children.length > 0 && <ul className={item.children.some(onPath) ? 'jaco-path-ul' : undefined}>{item.children.map((c, i) => <React.Fragment key={c.node.key}><Branch item={c} order={order} onPick={onPick} lit={lines[i]} waitingOn={waitingOn} /></React.Fragment>)}</ul>}</li>;
}

const short = (text: string, max = 70) => text.length > max ? text.slice(0, max - 1) + '…' : text;

type BoardFeed<T> = { status: 'loading' | 'fresh' | 'stale' | 'unavailable'; data: T | null; error: string };
type BoardPosition = { operatorGoal?: { statement: string } | null; missions: ObservedMission[]; next?: { text: string }; financialOptions?: FinancialOptions; linkReceipts: LinkReceipt[] };
const unreadBoardFeed = { status: 'loading', data: null, error: '' } as const;

async function readBoardSource(path: string, signal: AbortSignal) {
  const response = await fetch(path, { cache: 'no-store', signal });
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error('HTTP_' + response.status), { status: response.status });
  }
  return readAuraResponse(response);
}

export function StrategyBoard({ focusPlanId = null, focusNodeKey = null, onClose, onPlanSelectionChange, eventRevision = null, liveConnection = 'unavailable' }: { focusPlanId?: string | null; focusNodeKey?: string | null; onClose?: () => void; onPlanSelectionChange?: (goalId: string) => void; eventRevision?: string | null; liveConnection?: string }) {
  const { tr, language } = useUiLanguage();
  const [planFeed, setPlanFeed] = useState<BoardFeed<Plan[]>>(unreadBoardFeed);
  const [positionFeed, setPositionFeed] = useState<BoardFeed<BoardPosition>>(unreadBoardFeed);
  const [approvalFeed, setApprovalFeed] = useState<BoardFeed<Decision[]>>(unreadBoardFeed);
  const [moneyFeed, setMoneyFeed] = useState<BoardFeed<Money>>(unreadBoardFeed);
  const teamFeed = useTeamFeed();
  const conversation = useConversationFeed();
  const [chosen, setChosen] = useState<string | null>(focusPlanId);
  const [pinned, setPinned] = useState(Boolean(focusPlanId));
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const readers = useRef<ReturnType<typeof createBoardFeedReader>[]>([]);
  const eventRefresh = useRef<number | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { if (focusPlanId) { setChosen(focusPlanId); setPinned(true); } setOpen(focusNodeKey); }, [focusPlanId,focusNodeKey]);
  const load = useCallback(() => readers.current.forEach(reader => reader.refresh()), []);
  useEffect(() => {
    readers.current = [
      createBoardFeedReader({
        read: async (signal: AbortSignal) => {
          const value = await readBoardSource(`/api/aura/plan?language=${encodeURIComponent(language)}`, signal);
          if (!Array.isArray(value.plans)) throw new Error('PLAN_FEED_INVALID');
          setStartedAt(typeof value.startedAt === 'string' ? value.startedAt : null);
          return normalizeBoardPlans(value.plans);
        },
        publish: result => setPlanFeed(previous => updateBoardFeed(previous, result)),
      }),
      createBoardFeedReader({
        read: async (signal: AbortSignal) => {
          const value = await readBoardSource('/api/aura/workbench/gameboard', signal);
          if (value.schema !== 'jaco.gameboard-fabric/v1' || !Array.isArray(value.missions) || !Array.isArray(value.linkReceipts)) {
            throw new Error('GAMEBOARD_POSITION_INVALID');
          }
          return value;
        },
        publish: result => setPositionFeed(previous => updateBoardFeed(previous, result)),
      }),
      createBoardFeedReader({
        read: async (signal: AbortSignal) => {
          const value = await readBoardSource('/api/aura/workbench/approvals', signal);
          if (!Array.isArray(value.decisions) && !Array.isArray(value.items)) throw new Error('APPROVAL_FEED_INVALID');
          return normalizeBoardDecisions(approvalDecisions(value));
        },
        publish: result => setApprovalFeed(previous => updateBoardFeed(previous, result)),
      }),
      createBoardFeedReader({
        read: (signal: AbortSignal) => readBoardSource('/api/revenue/stripe', signal),
        publish: result => setMoneyFeed(previous => updateBoardFeed(previous, result)),
      }),
    ];
    const visible = () => { if (!document.hidden) load(); };
    visible();
    const t = window.setInterval(visible, 10000);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearInterval(t);
      if (eventRefresh.current !== null) window.clearTimeout(eventRefresh.current);
      eventRefresh.current = null;
      document.removeEventListener('visibilitychange', visible);
      readers.current.forEach(reader => reader.stop());
      readers.current = [];
    };
  }, [language, load]);
  // Use the existing stream. A fixed coalescing window, unlike a resetting
  // debounce, still refreshes when missions continuously emit revisions.
  useEffect(() => {
    if (!eventRevision || document.hidden || eventRefresh.current !== null) return;
    eventRefresh.current = window.setTimeout(() => {
      eventRefresh.current = null;
      if (!document.hidden) load();
    }, 450);
  }, [eventRevision, load]);
  const plans = planFeed.data;
  const observed = positionFeed.data;
  const decisions = approvalFeed.data || [];
  const approvalsCurrent = approvalFeed.status === 'fresh';
  const positionCurrent = positionFeed.status === 'fresh';
  const planCurrent = planFeed.status === 'fresh';
  const observedMissions = Array.isArray(observed?.missions) ? observed.missions : [];
  const toolMissions = positionCurrent ? observedMissions : [];
  // Follow the live working graph as Aura evolves it; only an explicit
  // operator selection pins a historical graph. Never silently replace a
  // manually selected intuition while the person is reading it.
  const receiptFocus = pinned && chosen && chosen === focusPlanId;
  const plan: Plan | null = receiptFocus
    ? plans?.find(p => p.id === chosen || p.strategicGoalId === chosen) ?? null
    : pickPlan(plans || [], pinned ? chosen : null);
  // Stable node identities come from Aura's durable mission graph.
  // Tree layout is derived by ReverseGoalCanvas from the canonical DAG.
  const planMissions = new Set((plan?.nodes || []).map(n => n.missionId).filter((m): m is string => Boolean(m)));
  // Decisions for this plan's missions, and a tool Aura proposes for herself, which belongs to no single step.
  const planDecisions = decisions.filter(d => !plan || d.kind === 'TOOL' || planMissions.has(decisionMission(d) || ''));
  // Every decision waits for the operator, also one that belongs to another plan. This plan's come first.
  const allDecisions = [...planDecisions, ...decisions.filter(d => !planDecisions.includes(d))];
  const waitingOn = new Set<string>(approvalsCurrent ? planDecisions.map(d => String(decisionMission(d) || '')).filter(Boolean) : []);
  // Missions the operator can act on from the board: the plan's own first, then any other live mission.
  const liveMissions = toolMissions.filter(m => missionControlState(m).live)
    .sort((a, b) => Number(planMissions.has(b.identity)) - Number(planMissions.has(a.identity))).slice(0, 6);
  // Never infer an active line from a tool registration or simulation.
  const node = plan && open && open !== 'goal' ? plan.nodes.find(n => n.key === open) || null : null;
  const close = useCallback(() => setOpen(null), []);
  const goalText = plan ? plan.intuition || plan.objective : observed?.operatorGoal?.statement || '';

  return <section data-testid="strategy-board" className="min-h-full space-y-3 bg-black p-4 text-neutral-100">
    <style>{BOARD_CSS}</style>
    <header className="space-y-3">
      <div data-testid="gameboard-centered-logo" className="flex w-full items-center justify-center gap-3 text-center">
        <GoalMark size={34} />
        <h2 className="text-lg tracking-[.08em] font-medium text-sky-50">{tr('Intelligens Connect','Intelligence Connect')}</h2>
        <p className="hidden md:block text-xs uppercase tracking-widest text-sky-200/70">{tr('Aura · levande målmodell','Aura · living goal model')}</p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {plans && plans.length > 1 && <select aria-label={tr('Välj plan', 'Choose plan')} value={plan?.id || ''} onChange={e => { setChosen(e.target.value); setPinned(true); setOpen(null); onPlanSelectionChange?.(e.target.value); }}
          className="max-w-full md:max-w-[22rem] rounded border border-neutral-700 bg-black px-2 py-1 text-xs">
          {plans.map(p => <option key={p.id} value={p.id}>{short(boardPlanChoiceLabel(p, tr('Mål mottaget (beskrivning saknas)', 'Goal received (description unavailable)')))}</option>)}
        </select>}
        {pinned && <button type="button" onClick={()=>{setPinned(false);setChosen(null);setOpen(null);onPlanSelectionChange?.("@active");}} className="rounded border border-sky-900 px-2 py-1 text-xs text-sky-200">{tr('Följ Auras aktuella mål','Follow Aura’s current goal')}</button>}
        <BoardStartOver startedAt={startedAt} onDone={() => { setPinned(false); setChosen(null); setOpen(null); load(); }} />
        <button type="button" onClick={() => void load()} aria-label={tr('Uppdatera', 'Refresh')}><RefreshCw size={14} /></button>
        {onClose && <button type="button" onClick={onClose} title={tr('Tillbaka till Aura', 'Back to Aura')} aria-label={tr('Tillbaka till Aura', 'Back to Aura')} className="flex items-center gap-2 rounded-full border border-white/30 py-0.5 pl-0.5 pr-3 text-xs text-white/80 hover:border-sky-400">Aura</button>}
      </div>
    </header>
    <BoardOverview goal={goalText ? { text: goalText, ...(plan ? verifiedPlanProgress(plan.nodes) : {}) } : null} goalState={planFeed.status}
      team={teamFeed} missions={toolMissions.map(m => ({ goal: m.goal, state: missionControlState(m).state }))} missionsCurrent={positionCurrent}
      decisions={approvalFeed} money={moneyFeed}
      onWaiting={() => { const at = document.querySelector<HTMLElement>('[data-testid=gameboard-approvals]'); at?.focus({ preventScroll: true }); at?.scrollIntoView({ block: 'start' }); }} />
    <nav aria-label={tr('Gå till','Jump to')} className="sticky top-0 z-10 grid grid-cols-5 gap-1 rounded-xl border border-sky-900/50 bg-[#09131f] p-1 text-xs sm:text-sm">
      {[tr('Mål','Goals'),'Mission','Live','Evolution',tr('Bevis','Evidence')].map((label,i)=>
        <button type="button" key={label} className="rounded-lg py-2 text-sky-100 hover:bg-sky-900/50 focus:bg-sky-900/60"
          onClick={event=>{
            const section=(event.currentTarget as HTMLElement).closest('section')?.querySelectorAll<HTMLElement>('[data-board-stop]')[i];
            section?.querySelector<HTMLDetailsElement>('details[data-open-on-jump]')?.setAttribute('open','');
            section?.focus({preventScroll:true});
            section?.scrollIntoView({block:'start'});
          }}>{label}</button>)}
    </nav>
    {(allDecisions.length > 0 || approvalFeed.error) && <section aria-label={tr('Godkännanden', 'Approvals')} data-testid="gameboard-approvals" tabIndex={-1} data-feed-state={approvalFeed.status} className="scroll-mt-16 space-y-2">
      {approvalsCurrent && <div className="text-xs font-semibold uppercase tracking-widest text-amber-300">{tr('Godkännanden', 'Approvals')} ({allDecisions.length})</div>}
      {approvalFeed.error && <p role="status" className="text-xs text-amber-300">{approvalFeed.status === 'stale'
        ? tr('Senast kända godkännanden visas. Uppdatera innan du fattar ett beslut.', 'Showing last known approvals. Refresh before making a decision.')
        : tr('Godkännanden kan inte läsas just nu.', 'Approvals cannot be read right now.')} ({approvalFeed.error})</p>}
      {allDecisions.map(d => <React.Fragment key={d.id}>{approvalsCurrent ? <DecisionRow decision={d} onDone={load}/>
        : <p className="text-sm text-neutral-300">{d.title}</p>}</React.Fragment>)}
    </section>}
    <div tabIndex={-1} data-board-stop="" className="scroll-mt-16">
      <IntelligenceTree plans={plans || []} selected={plan} openStep={open} feed={conversation.feed} reload={conversation.reload}
        onPlan={(id, step) => { setChosen(id); setPinned(true); setOpen(step); onPlanSelectionChange?.(id); }} />
    </div>
    <div tabIndex={-1} data-board-stop="" className="scroll-mt-16 space-y-3">
    {planFeed.error && <p role="status" data-testid="gameboard-plan-error" className="text-sm text-amber-300">{planFeed.status === 'stale'
      ? tr('Senast kända plan visas. En ny läsning misslyckades.', 'Showing the last known plan. A new read failed.')
      : tr('Planen kunde inte läsas just nu.', 'The plan could not be read right now.')} ({planFeed.error})</p>}
    {planFeed.status === 'loading' && <p role="status" className="text-xs text-neutral-400">{tr('Läser planen…', 'Reading the plan…')}</p>}
    {receiptFocus && !plan && <div role="status" className="ic-receipt">
      <strong>{chosen}</strong><p>{tr('Ingen matchande plan syns ännu. Körstatus är okänd.','No matching plan visible yet. Execution status unknown.')}</p>
      <button type="button" onClick={()=>setPinned(false)}>{tr('Visa alla mål','Show all goals')}</button>
    </div>}
    {!receiptFocus && !plan && startedAt && planCurrent ? <p data-testid="gameboard-fresh" className="text-sm text-neutral-300">{tr('Tavlan är ny. Nästa mål visas här.', 'The board is new. The next goal shows here.')}</p>
      : !receiptFocus && !plan && (observed?.operatorGoal || observedMissions.length ? <article data-testid="strategy-goal-pending" className="space-y-3 rounded-lg border border-sky-800 bg-[#0b182c] p-4 text-center">
      <div className="flex flex-col items-center gap-3"><div>
        <div className="text-xs uppercase tracking-widest text-sky-300">INTUITION · {tr('registrerat mål','recorded goal')}</div>
        <div className="text-sm font-semibold text-white">{observed?.operatorGoal?.statement || observed?.missions?.[0]?.goal}</div>
      </div></div>
      <p className="text-xs text-amber-200">{planCurrent ? tr('Målet finns, men Aura har ännu inte rapporterat en plan med verifierbara delsteg.', 'The goal exists, but Aura has not yet reported a plan with verifiable steps.') : tr('Målet finns, men planen är inte bekräftad för tillfället.', 'The recorded goal is available, but its plan is not currently confirmed.')}</p>
      {observedMissions.filter(m=>!missionControlState(m).live).slice(0,4).map(m=><div key={m.identity} className="rounded border border-neutral-700 p-2 text-xs">
        <div className="text-neutral-100">{m.goal}</div><div className="text-neutral-400">{m.status} · {m.verifiedActions} {tr('verifierade verktygssteg', 'verified tool actions')}</div>
      </div>)}
      {observed?.next?.text&&<p className="text-xs text-neutral-300">{observed.next.text}</p>}
    </article>:planCurrent && positionCurrent && <p className="text-sm text-neutral-300">{tr('Inget aktivt mål eller plan observerat. Ge Aura ett mål i chatten.', 'No active goal or plan observed. Give Aura a goal in the chat.')}</p>)}

    {plan?.pickup?.cause==='WAITING_PLANNING_RECOVERY'&&<p role="status" className="text-xs text-amber-200">{tr('Väntar på planeringsåterhämtning. Andra behöriga agenter kan ta redo steg.','Waiting for planning recovery. Other authorized agents can take ready moves.')}</p>}
    {plan && <GoalPause key={plan.id} plan={plan} onDone={() => void load()} />}
    {plan && <div data-testid="plan-tree"><ReverseGoalCanvas plan={plan} executionFresh={planCurrent && liveConnection==='live'} waitingOn={waitingOn} onGoal={()=>setOpen('goal')} onSelect={setOpen}/></div>}
    </div>
    <div tabIndex={-1} data-board-stop="" className="scroll-mt-16 space-y-3">
      {!liveMissions.length && <p className="text-sm text-neutral-400">{tr('Inga pågående uppdrag visas','No live missions shown')}</p>}
    {liveMissions.length > 0 && <section aria-label={tr('Pågående uppdrag', 'Missions in progress')} data-testid="gameboard-mission-controls" className="space-y-2">
      <div className="text-xs font-semibold uppercase tracking-widest text-neutral-400">{tr('Pågående uppdrag', 'Missions in progress')} ({liveMissions.length})</div>
      {liveMissions.map(m => <React.Fragment key={m.identity}><MissionControls mission={m} onDone={() => void load()} /></React.Fragment>)}
    </section>}
      <TeamPanel feed={teamFeed} />
    </div>
    <div key={plan?.id} tabIndex={-1} data-board-stop="" className="scroll-mt-16">
      <GoalEvolution plan={plan} fresh={planCurrent} inspect={setOpen} />
    </div>
    <div tabIndex={-1} data-board-stop="" className="scroll-mt-16">
    <section aria-label={tr('Senaste kvitton från chattar', 'Latest receipts from chats')} data-testid="gameboard-link-receipts" data-feed-state={positionFeed.status} className="space-y-2">
      {positionFeed.error && <p role="status" className="text-xs text-amber-300">{positionFeed.status === 'stale'
        ? tr('Senast kända kvitton visas. Aktuellt uppdragsläge kan inte bekräftas.', 'Showing last known receipts. Current mission status cannot be confirmed.')
        : tr('Kvitton och uppdragsläge kan inte läsas just nu.', 'Receipts and mission status cannot be read right now.')} ({positionFeed.error})</p>}
      {positionFeed.status === 'loading' && <p role="status" className="text-xs text-neutral-400">{tr('Läser kvitton…', 'Reading receipts…')}</p>}
      <details data-open-on-jump="" className="rounded border border-neutral-800 p-3">
      <summary className="cursor-pointer text-sm text-neutral-200">{tr('Senaste kvitton från chattar', 'Latest receipts from chats')}{observed?.linkReceipts?.length ? ` · ${Math.min(10, observed.linkReceipts.length)}` : ''}</summary>
      <div className="mt-3 space-y-2">
      {Array.isArray(observed?.linkReceipts) && observed.linkReceipts.length ? observed.linkReceipts.slice(0, 10).map(receipt => <article key={receipt.actionId} className="rounded border border-neutral-700 bg-[#0b192b] p-2 text-xs space-y-1">
        <div className="flex flex-wrap justify-between gap-2">
          <span className="break-words text-sm text-neutral-100">{receipt.label}</span>
          <span className={receipt.status === 'DONE' && receipt.verified ? 'text-emerald-300' : receipt.status === 'FAILED' || receipt.status === 'REJECTED' ? 'text-rose-300' : 'text-amber-300'}>{receipt.status} · {tr('Verifierad', 'Verified')}: {receipt.verified ? tr('ja', 'yes') : tr('nej', 'no')}</span>
        </div>
        <div className="text-neutral-300 break-words">{receipt.createdAt ? new Date(receipt.createdAt).toLocaleString() : tr('Tid okänd', 'Time unknown')}{receipt.path ? ` · ${receipt.path}` : ''}{receipt.bytes !== null ? ` · ${receipt.bytes} byte` : ''}</div>
        <details className="text-neutral-400"><summary className="cursor-pointer">{tr('Tekniska uppgifter', 'Technical details')}</summary>
        <div>{tr('Kvitto', 'Receipt')}: <code className="break-all text-neutral-200">{receipt.actionId}</code></div>
        <div>SHA-256: {receipt.sha256 ? <code className="break-all text-neutral-200">{receipt.sha256}</code> : tr('saknas i kvittot', 'missing in receipt')}</div>
        <div className="text-neutral-400">mandateId: {receipt.mandateId ? <code className="break-all text-neutral-200">{receipt.mandateId}</code> : tr('saknas i kvittot', 'missing in receipt')}</div></details>
      </article>) : positionCurrent && <p className="text-xs text-neutral-400">{tr('Inga kvitton från chattar i den här körningen ännu. Skriv en fil från en chatt inom mandatet, så visas samma kvitto här.', 'No receipts from chats in this run yet. Write a file from a chat inside the mandate and the same receipt appears here.')}</p>}
      </div></details>
    </section>
    </div>
    {positionCurrent && <FinancialOptionsPanel options={observed?.financialOptions} missions={liveMissions.filter(m=>missionControlState(m).steer)} onSaved={load}/>}
    {plan?.changes?.length>0 && <details className="rounded border border-neutral-800 p-3 text-xs text-neutral-300" data-testid="gameboard-plan-history">
      <summary className="cursor-pointer">{tr('Planens versionshistorik','Plan revision history')} · {plan.changes.length}</summary>
      <div className="mt-2 space-y-2">{plan.changes.map((change,i)=><p key={i}>{change.at?new Date(change.at).toLocaleString():tr('Tid okänd','Time unknown')} · {change.reason || tr('Ändring utan orsak','Change without reason')}</p>)}</div>
    </details>}
    <details className="rounded border border-neutral-800 p-3 text-xs text-neutral-300" data-testid="gameboard-memory-section">
      <summary className="cursor-pointer">{tr('Tidigare erfarenheter och minne','Prior experience and memory')}</summary>
      <div className="mt-3"><LocalMemoryPanel missionIds={Array.from(planMissions)} /></div>
    </details>
    <details className="rounded border border-neutral-800 p-3 text-xs text-neutral-300" data-testid="gameboard-lessons-section">
      <summary className="cursor-pointer">{tr('Auras lärdomar om sina beslut','Aura’s lessons about her decisions')}</summary>
      <div className="mt-3"><MetaLessonsPanel /></div>
    </details>
    {plan && open === 'goal' && <GoalCard plan={plan} planCurrent={planCurrent} missions={toolMissions} onClose={close} onSaved={load} />}
    {plan && node && <StepCard plan={plan} node={node} planCurrent={planCurrent} decisions={approvalsCurrent ? decisions : []} missions={toolMissions} onPick={key => setOpen(key ?? 'goal')} onClose={close} onSaved={load} />}
  </section>;
}
