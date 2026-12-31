import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, Link2, Plus, Send } from 'lucide-react';
import { useUiLanguage } from '../i18n/UiLanguage';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { chatApp, chatUrl } from '../lib/chatLink.mjs';
import { intuitionTree, planIds, readMessage, wroteRecently } from '../lib/intelligenceTree.mjs';
import { readBreakdown, sharedBreakdown, subgoalOutline, subgoalPlan } from '../lib/subgoals.mjs';
import { ReverseGoalCanvas } from './ReverseGoalCanvas';

// Intelligence Connect's first view: every goal as intuition, plans and subgoals, what the assistants write about
// them, and a way back into each chat. It reads what the runtime reports; choosing a plan or step here drives the
// board's own canvas and cards.
type Message = { delivery?: Delivery; replyTo?: string; id: string; at: string | null; kind: string; from: string; to: string[]; text: string; goalId: string | null; source: string; on?: string };
type Chat = { name: string; lastAt: string | null; count: number; url: string | null; linkedBy: 'operator' | 'chat' | null; goalIds: string[]; apps?: string[] };
type Subgoal = { id: string; title: string; under: string | null; doneWhen: string; state: string; proof: string; from: string; byOperator: boolean };
type Breakdown = { goalId: string; intuition: string | null; changedAt?: string | null; subgoals: Subgoal[] };
type Delivery = { state: string; apps: { app: string; n?: number; state?: string; chat?: string }[]; toChat?: string; next?: { app: string; chat?: string }[]; tried?: { to: string[]; toChat?: string; outcome: string }[] };
type Conversation = { messages: Message[]; chats: Chat[]; breakdowns: Breakdown[]; teamError: string | null };
export type ConversationFeed = { data: Conversation | null; error: string };
type PlanRow = { id: string; title: string; status: string; progress: { verified: number; total: number }; messages: number; steps: Array<{ key: string; title: string; state: string; depth: number }> };
type Root = { key: string; text: string; plans: PlanRow[] };
type PlanLike = { id: string; strategicGoalId?: string; nodes: unknown[] };

const counted = (n: number, tr: (sv: string, en: string) => string) => `${n} ${n === 1 ? tr('meddelande', 'message') : tr('meddelanden', 'messages')}`;
const NOTHING = new Set<string>();
const records = <T,>(value: unknown): T[] => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') as T[] : [];

export function useConversationFeed(): { feed: ConversationFeed; reload: () => Promise<void> } {
  const [feed, setFeed] = useState<ConversationFeed>({ data: null, error: '' });
  const reload = useCallback(async () => {
    if (document.hidden) return;
    try {
      const value = await readAuraResponse(await fetch('/api/aura/gameboard/conversation', { cache: 'no-store', signal: AbortSignal.timeout(7000) }));
      if (!Array.isArray(value?.messages) || !Array.isArray(value?.chats)) throw new Error('CONVERSATION_FEED_INVALID');
      setFeed({ data: { messages: records<Message>(value.messages), chats: records<Chat>(value.chats),
        breakdowns: records<Breakdown>(value.breakdowns).map(b => ({ ...b, subgoals: records<Subgoal>(b.subgoals) })), teamError: value.teamError || null }, error: '' });
    } catch (e: any) { setFeed(old => ({ data: old.data, error: String(e?.message || e) })); }
  }, []);
  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => void reload(), 10000);
    const visible = () => void reload();
    document.addEventListener('visibilitychange', visible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [reload]);
  return { feed, reload };
}

async function send(path: string, body: unknown) {
  return readAuraResponse(await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
}

export function IntelligenceTree({ plans, selected, openStep, feed, reload, onPlan }: {
  plans: PlanLike[]; selected: PlanLike | null; openStep: string | null; feed: ConversationFeed; reload: () => Promise<void>;
  onPlan: (planId: string, stepKey: string | null) => void;
}) {
  const { tr } = useUiLanguage();
  const messages = feed.data?.messages || [];
  const roots = useMemo(() => intuitionTree(plans, messages) as Root[], [plans, messages]);
  const [everything, setEverything] = useState(false);
  const mine = useMemo(() => {
    const ids: Set<string> = selected ? planIds(selected) : new Set();
    return messages.filter(m => m.goalId && ids.has(m.goalId));
  }, [messages, selected]);
  const showAll = everything || !selected;
  const now = Date.now();
  const ids: Set<string> = selected ? planIds(selected) : new Set();
  const breakdowns = feed.data?.breakdowns || [];
  // Plans that share an intuition share its subgoals.
  const shared = (root: Root): Breakdown | null => {
    const known = new Set(root.plans.flatMap(p => [...planIds(plans.find(x => x.id === p.id) || p as any)]));
    return sharedBreakdown(breakdowns.filter(b => known.has(b.goalId))) as Breakdown | null;
  };
  const chosenRoot = roots.find(r => r.plans.some(p => p.id === selected?.id)) || null;
  const needed = chosenRoot && shared(chosenRoot);
  const drawn = useMemo(() => needed?.subgoals.length ? subgoalPlan(needed.goalId, needed.intuition || chosenRoot?.text || '', needed.subgoals) : null, [needed, chosenRoot?.text]);
  const [focus, setFocus] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ text: string } | null>(null);
  const chats = (feed.data?.chats || []).filter(c => showAll || (c.goalIds || []).some(id => ids.has(id)));

  return <section data-testid="intelligence-tree" aria-label={tr('Mål och samtal', 'Goals and conversation')} className="jaco-ic">
    {drawn && <div className="jaco-ic-map" data-testid="subgoal-map">
      <h3>{tr('Från intuitionen till det som behövs', 'From the intuition to what it needs')}</h3>
      <ReverseGoalCanvas plan={drawn as any} waitingOn={NOTHING} onGoal={() => setFocus(null)} onSelect={setFocus} />
    </div>}
    <div className="jaco-ic-goals">
      <h3>{tr('Intuitionsträd', 'Intuition tree')}</h3>
      {!roots.length && <p className="jaco-ic-quiet">{tr('Inga mål visas ännu.', 'No goals shown yet.')}</p>}
      <ul role="tree" aria-label={tr('Mål, planer och undermål', 'Goals, plans and subgoals')}>
        {roots.map(root => <React.Fragment key={root.key}><RootRow root={root} needed={shared(root)} focus={focus} reload={reload} onTask={text => setDraft({ text })} selected={selected?.id || null} openStep={openStep} onPlan={onPlan} /></React.Fragment>)}
      </ul>
    </div>
    <div className="jaco-ic-talk">
      <div className="jaco-ic-head">
        <h3>{tr('Samtal', 'Conversation')}</h3>
        {selected && <div role="group" aria-label={tr('Visa meddelanden', 'Show messages')} className="jaco-ic-switch">
          <button type="button" aria-pressed={!everything} onClick={() => setEverything(false)}>{tr('Valt mål', 'This goal')} ({mine.length})</button>
          <button type="button" aria-pressed={everything} onClick={() => setEverything(true)}>{tr('Alla', 'All')} ({messages.length})</button>
        </div>}
      </div>
      {feed.error && <p role="status" className="jaco-ic-warn">{feed.data ? tr('Senast kända samtal visas. En ny läsning misslyckades.', 'Showing the last known conversation. A new read failed.') : tr('Samtalen kan inte läsas just nu.', 'The conversation cannot be read right now.')} ({feed.error})</p>}
      {feed.data?.teamError && <p role="status" className="jaco-ic-warn">{tr('Teamets meddelanden kan inte läsas just nu.', 'The team’s messages cannot be read right now.')}</p>}
      <Chats chats={chats} now={now} reload={reload} />
      <Write chats={feed.data?.chats || []} goalId={selected?.strategicGoalId || selected?.id || null} draft={draft} reload={reload} />
      <React.Fragment key={showAll ? 'all' : selected?.id}><Messages messages={showAll ? messages : mine} chats={feed.data?.chats || []} loaded={Boolean(feed.data)} /></React.Fragment>
    </div>
  </section>;
}

function RootRow({ root, needed, focus, reload, onTask, selected, openStep, onPlan }: { root: Root; needed: Breakdown | null; focus: string | null; reload: () => Promise<void>; onTask: (text: string) => void; selected: string | null; openStep: string | null; onPlan: (planId: string, stepKey: string | null) => void }) {
  const { tr } = useUiLanguage();
  const holds = root.plans.some(p => p.id === selected);
  const [open, setOpen] = useState(holds);
  useEffect(() => { if (holds) setOpen(true); }, [holds]);
  const stateWord: Record<string, string> = {
    active: tr('pågår', 'in progress'), verified: tr('verifierat', 'verified'), reported: tr('rapporterat klart, bevis saknas', 'reported done, no evidence'),
    failed: tr('misslyckades', 'failed'), blocked: tr('väntar på annat steg', 'waiting on another step'), pending: tr('inte startat', 'not started'),
  };
  const planWord: Record<string, string> = { ACTIVE: tr('aktiv', 'active'), VERIFIED: tr('verifierad', 'verified'), RECEIVED_NOT_VERIFIED: tr('mottagen, ingen plan än', 'received, no plan yet') };
  return <li role="treeitem" aria-expanded={open} aria-selected={holds}>
    <button type="button" className="jaco-ic-root" onClick={() => setOpen(v => !v)} aria-expanded={open}>
      {open ? <ChevronDown size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
      <span className="jaco-ic-clamp">{needed?.intuition || root.text || tr('Mål utan beskrivning', 'Goal without description')}</span>
    </button>
    {open && <Needs goalId={needed?.goalId || root.plans[0].id.replace(/^goal:/, '')} text={root.text} needed={needed} focus={holds ? focus : null} reload={reload} onTask={text => { onPlan(selected && holds ? selected : root.plans[0].id, null); onTask(text); }} />}
    {open && <h4>{tr('Auras planer', 'Aura’s plans')}</h4>}
    {open && <ul role="group">{root.plans.map((plan, index) => <li key={plan.id} role="treeitem" aria-selected={plan.id === selected}>
      <button type="button" className="jaco-ic-plan" data-selected={plan.id === selected || undefined} onClick={() => onPlan(plan.id, null)}>
        <b className="jaco-ic-clamp">{plan.title || (root.plans.length > 1 ? `${tr('Plan', 'Plan')} ${index + 1}` : tr('Plan', 'Plan'))}</b>
        <span>{planWord[plan.status] || plan.status.toLowerCase()} · {plan.progress.verified}/{plan.progress.total} {tr('verifierade', 'verified')}{plan.messages ? ` · ${counted(plan.messages, tr)}` : ''}</span>
      </button>
      {plan.steps.length > 0 && <ul role="group">{plan.steps.map(step => <li key={step.key} role="treeitem" aria-selected={plan.id === selected && step.key === openStep} style={{ paddingLeft: Math.min(step.depth, 5) * 14 }}>
        <button type="button" className="jaco-ic-step" data-state={step.state} onClick={() => onPlan(plan.id, step.key)}>
          <span className="jaco-ic-clamp">{step.title}</span><small>{stateWord[step.state] || step.state}</small>
        </button>
      </li>)}</ul>}
    </li>)}</ul>}
  </li>;
}

// What the intuition needs, top down. Chats propose it and the operator corrects it; nothing here starts work.
function Needs({ goalId, text, needed, focus, reload, onTask }: { onTask: (text: string) => void; goalId: string; text: string; needed: Breakdown | null; focus: string | null; reload: () => Promise<void> }) {
  const { tr } = useUiLanguage();
  const [adding, setAdding] = useState<string | null>(null); // '' is directly under the intuition
  const [naming, setNaming] = useState(false);
  const chosen = useRef<HTMLLIElement>(null);
  useEffect(() => { if (focus) chosen.current?.scrollIntoView({ block: 'center' }); }, [focus]);
  const [error, setError] = useState('');
  const rows = subgoalOutline(needed?.subgoals || []) as Array<Subgoal & { depth: number }>;
  const save = async (note: unknown) => {
    setError('');
    try { await send('/api/aura/gameboard/conversation/message', { goalId, text: typeof note === 'string' ? note : JSON.stringify(note), to: typeof note === 'string' ? APPS.map(a => a[0]) : [] }); setAdding(null); setNaming(false); await reload(); }
    catch (e: any) { setError(String(e?.message || e)); }
  };
  const add = (title: string, under: string | null) => save({ subgoals: [{ id: `o-${crypto.randomUUID().slice(0, 8)}`, title, under, state: 'open' }] });
  const stateWord: Record<string, string> = { open: tr('återstår', 'remaining'), working: tr('en chatt arbetar med det', 'a chat is working on it'), done: tr('rapporterat klart', 'reported done') };
  const field = (label: string, start: string, done: (value: string) => void) => <Line label={label} start={start} onSave={done} />;
  return <div className="jaco-ic-needs" data-testid="intelligence-needs">
    <h4>{tr('Det här krävs för att nå intuitionen', 'What it takes to reach the intuition')}</h4>
    {rows.length > 0 ? <ul role="group">{rows.map(row => <li key={row.id} ref={row.id === focus ? chosen : undefined} role="treeitem" aria-selected={row.id === focus} data-state={row.state} data-focus={row.id === focus || undefined} style={{ marginLeft: Math.min(row.depth, 5) * 16 }}>
      <div><b>{row.title}</b>
        <small>{stateWord[row.state] || row.state}{row.state === 'done' && !row.proof ? ` · ${tr('bevis saknas', 'no evidence')}` : ''}{row.from ? ` · ${row.byOperator ? tr('ditt', 'yours') : `${tr('förslag från', 'proposed by')} ${row.from}`}` : ''}</small>
        {row.doneWhen && <small>{tr('Klart när', 'Done when')}: {row.doneWhen}</small>}
        {row.proof && <small>{tr('Bevis', 'Evidence')}: {row.proof}</small>}</div>
      <button type="button" aria-label={`${tr('Ge till en chatt', 'Give to a chat')}: ${row.title}`} onClick={() => onTask([`${tr('Delmål', 'Subgoal')} ${row.id}: ${row.title}.`, row.doneWhen && `${tr('Klart när', 'Done when')}: ${row.doneWhen}.`].filter(Boolean).join(' '))}><Send size={16} aria-hidden="true" /></button>
      <button type="button" aria-expanded={adding === row.id} aria-label={`${tr('Lägg till delmål under', 'Add a subgoal under')} ${row.title}`} onClick={() => setAdding(adding === row.id ? null : row.id)}><Plus size={16} aria-hidden="true" /></button>
      {adding === row.id && field(tr('Vad behövs först?', 'What does it need first?'), '', value => void add(value, row.id))}
    </li>)}</ul> : <p className="jaco-ic-quiet">{tr('Inga delmål än. Lägg till ett, eller be chattarna föreslå dem.', 'No subgoals yet. Add one, or ask the chats to propose them.')}</p>}
    <div className="jaco-ic-actions">
      <button type="button" aria-expanded={adding === ''} onClick={() => setAdding(adding === '' ? null : '')}>{tr('Lägg till delmål', 'Add subgoal')}</button>
      <button type="button" onClick={() => void save(ASK)}>{tr('Be chattarna föreslå delmål', 'Ask the chats for subgoals')}</button>
      <button type="button" aria-expanded={naming} onClick={() => setNaming(v => !v)}>{tr('Skriv intuitionen kortare', 'Shorten the intuition')}</button>
    </div>
    {adding === '' && field(tr('Vad måste vara sant för att nå målet?', 'What must be true to reach the goal?'), '', value => void add(value, null))}
    {naming && field(tr('Intuitionen i en mening', 'The intuition in one sentence'), needed?.intuition || '', value => void save({ intuition: value }))}
    {needed?.intuition && needed.intuition !== text && <details><summary>{tr('Ursprunglig text', 'Original text')}</summary><p className="jaco-ic-body">{text}</p></details>}
    {error && <p role="alert" className="jaco-ic-warn">{error}</p>}
  </div>;
}

const ASK = 'Reason backwards from this goal: what must be true to reach it, and what does each of those need first? Propose it as one or more notes on this goal with jaco_memory_write: {"subgoals":[{"id":"short-id","title":"...","under":null,"doneWhen":"how it is checked","state":"open"}]}. "under" is the id of the subgoal it serves, or null when it is directly under the goal. Reuse existing ids to change a subgoal. Planning updates within an already authorized goal do not require operator approval. Continue any work already explicitly assigned to you within its existing mandate; this planning-only request does not assign new execution or expand authority.';

function Line({ label, start, onSave }: { label: string; start: string; onSave: (value: string) => void }) {
  const { tr } = useUiLanguage();
  const [value, setValue] = useState(start);
  return <form className="jaco-ic-line" onSubmit={event => { event.preventDefault(); if (value.trim().length > 1) onSave(value.trim()); }}>
    <label>{label}<input autoFocus value={value} maxLength={200} onChange={e => setValue(e.target.value)} /></label>
    <button type="submit" disabled={value.trim().length < 2}>{tr('Spara', 'Save')}</button>
  </form>;
}

function useAgo() {
  const { tr } = useUiLanguage();
  return (at: string | null) => {
    const ms = Date.parse(at || '');
    if (!ms) return tr('okänd tid', 'unknown time');
    const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
    return minutes < 1 ? tr('nyss', 'just now') : minutes < 60 ? tr(`${minutes} min sedan`, `${minutes} min ago`)
      : minutes < 1440 ? tr(`${Math.round(minutes / 60)} h sedan`, `${Math.round(minutes / 60)} h ago`) : new Date(ms).toLocaleDateString();
  };
}

function Chats({ chats, now, reload }: { chats: Chat[]; now: number; reload: () => Promise<void> }) {
  const { tr } = useUiLanguage();
  const recent = chats.filter(c => wroteRecently(c, now)), earlier = chats.filter(c => !wroteRecently(c, now));
  const rows = (items: Chat[]) => <ul>{items.map(c => <React.Fragment key={c.name}><ChatRow chat={c} reload={reload} /></React.Fragment>)}</ul>;
  return <div className="jaco-ic-chats" data-testid="intelligence-chats">
    <h4>{tr('Skrev senaste timmen', 'Wrote in the last hour')} ({recent.length})</h4>
    {recent.length ? rows(recent) : <p className="jaco-ic-quiet">{tr('Ingen chatt har skrivit den senaste timmen.', 'No chat has written in the last hour.')}</p>}
    {earlier.length > 0 && <details><summary>{tr('Tidigare chattar', 'Earlier chats')} ({earlier.length})</summary>{rows(earlier)}</details>}
  </div>;
}

function ChatRow({ chat, reload }: { chat: Chat; reload: () => Promise<void> }) {
  const { tr } = useUiLanguage();
  const ago = useAgo();
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const href = chatUrl(chat.url);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (url.trim() && !chatUrl(url)) { setError(tr('Klistra in adressen till en chatt, till exempel https://chatgpt.com/c/…', 'Paste the address of a chat, for example https://chatgpt.com/c/…')); return; }
    try {
      await send('/api/aura/gameboard/conversation/link', { chat: chat.name, url: url.trim() });
      setEditing(false); setError(''); await reload();
    } catch (e: any) { setError(String(e?.message || e)); }
  };
  return <li data-chat={chat.name}>
    <div className="jaco-ic-chat">
      <span><b>{chat.name}</b><small>{ago(chat.lastAt)} · {counted(chat.count, tr)}</small></span>
      {href && <a href={href} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} aria-hidden="true" />{tr('Öppna', 'Open')} {chatApp(href)}</a>}
      <button type="button" aria-expanded={editing} aria-label={`${href ? tr('Ändra länk', 'Change link') : tr('Lägg till länk', 'Add link')}: ${chat.name}`} onClick={() => { setUrl(chat.linkedBy === 'operator' ? chat.url || '' : ''); setError(''); setEditing(v => !v); }}>
        <Link2 size={15} aria-hidden="true" />{href ? '' : tr('Lägg till länk', 'Add link')}</button>
    </div>
    {editing && <form onSubmit={event => void save(event)}>
      <label>{tr('Chattens adress', 'Chat address')}<input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://chatgpt.com/c/…" /></label>
      <button type="submit">{tr('Spara', 'Save')}</button>
    </form>}
    {error && <p role="alert" className="jaco-ic-warn">{error}</p>}
  </li>;
}

const APPS = [['chatgpt', 'ChatGPT', 'https://chatgpt.com/?q='], ['claude', 'Claude', 'https://claude.ai/new?q='], ['muse', 'Meta Muse', ''], ['gemini', 'Gemini', '']];
const appName = (key: string) => APPS.find(a => a[0] === key)?.[1] || key;
const PICK_UP = 'Use JACO: read the shared memory, pick up the task waiting for you there and tell me what it says before you start.';

function Write({ goalId, draft, chats, reload }: { goalId: string | null; chats: Chat[]; draft: { text: string } | null; reload: () => Promise<void> }) {
  const { tr } = useUiLanguage();
  const [to, setTo] = useState('all');
  const [next, setNext] = useState('');
  const [sentTo, setSentTo] = useState('');
  // One exact chat is addressed by its app and the name it writes under.
  const exact = chats.flatMap(c => (c.apps || []).filter(app => APPS.some(a => a[0] === app)).map(app => ({ value: `${app} / ${c.name}`, label: `${appName(app)}: ${c.name}` })));
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (draft) { setText(draft.text); setNote(''); field.current?.focus(); } }, [draft]);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (text.trim().length < 2 || busy) return;
    setBusy(true);
    try {
      await send('/api/aura/gameboard/conversation/message', { text: text.trim(), goalId, to: to === 'all' ? APPS.map(a => a[0]) : to ? [to] : [], ...(to && next && next !== to ? { fallback: [next] } : {}) });
      setSentTo(to.split(' / ')[0]);
      setText(''); setNote(to ? tr('Sparat. En chatt får det med svaret nästa gång den använder JACO.', 'Saved. A chat gets it with the answer the next time it uses JACO.') : tr('Sparat i minnet.', 'Saved in the memory.'));
      await reload();
    } catch (e: any) { setNote(String(e?.message || e)); }
    finally { setBusy(false); }
  };
  return <form className="jaco-ic-write" onSubmit={event => void submit(event)}>
    <label className="jaco-ic-to">{tr('Till', 'To')}<select value={to} onChange={e => setTo(e.target.value)}>
      <option value="all">{tr('Första chatten som svarar', 'The first chat that answers')}</option>
      {APPS.map(([key, name]) => <option key={key} value={key}>{name}: {tr('valfri chatt', 'any chat')}</option>)}
      {exact.length > 0 && <optgroup label={tr('En bestämd chatt', 'One exact chat')}>{exact.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup>}
      <option value="">{tr('Bara anteckna', 'Note only')}</option>
    </select></label>
    {to && <label className="jaco-ic-to">{tr('Annars', 'Otherwise')}<select value={next} aria-label={tr('Nästa mottagare om ingen tar uppgiften inom 30 minuter', 'Next recipient if nobody takes the task within 30 minutes')} onChange={e => setNext(e.target.value)}>
      <option value="">{tr('Fråga mig', 'Ask me')}</option>
      {APPS.filter(([key]) => key !== to).map(([key, name]) => <option key={key} value={key}>{name}: {tr('valfri chatt', 'any chat')}</option>)}
      {exact.filter(c => c.value !== to).map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
    </select></label>}
    <input ref={field} value={text} maxLength={2000} onChange={e => setText(e.target.value)} aria-label={tr('Meddelande till chattarna', 'Message to the chats')} placeholder={goalId ? tr('Skriv till chattarna om målet…', 'Write to the chats about this goal…') : tr('Skriv till chattarna…', 'Write to the chats…')} />
    <button type="submit" disabled={busy || text.trim().length < 2} aria-label={tr('Skicka', 'Send')}><Send size={16} aria-hidden="true" /></button>
    {note && <p role="status" className="jaco-ic-quiet">{note}</p>}
    {note && sentTo && APPS.filter(([key, , url]) => url && (sentTo === 'all' || sentTo === key)).map(([key, name, url]) =>
      <a key={key} className="jaco-ic-wake" href={url + encodeURIComponent(PICK_UP)} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} aria-hidden="true" />{tr('Väck', 'Wake')} {name}</a>)}
  </form>;
}

function deliveryWord(delivery: Delivery, tr: (sv: string, en: string) => string) {
  const who = delivery.apps.filter(a => delivery.state === 'delivered' ? a.n : a.state === delivery.state).map(a => a.chat && a.chat !== appName(a.app) ? `${appName(a.app)} (${a.chat})` : appName(a.app)).join(', ');
  return ({
    waiting: tr('Väntar på att chatten använder JACO', 'Waiting for the chat to use JACO'),
    delivered: tr(`Lämnat till ${who}, inget svar än`, `Handed to ${who}, no answer yet`),
    read: tr(`${who} har läst men inte tagit uppgiften`, `${who} read it but has not taken it`),
    work_stale: tr('Tagen, men inget resultat på över två timmar. Kontrollera vad som är gjort.', 'Taken, but no result for over two hours. Check what has been done.'),
    needs_check: tr('Arbete kan vara gjort. Kontrollera resultatet innan någon annan tar över.', 'Work may have been done. Check the result before anybody else takes over.'),
    accepted: tr(`${who} har tagit uppgiften`, `${who} took the task`),
    done: tr(`${who} rapporterar klart`, `${who} reports it done`),
    blocked: tr(`${who} har fastnat, läs svaret`, `${who} is blocked, read the answer`),
    declined: tr(`${who} tackade nej`, `${who} declined`),
    unanswered: tr('Lämnat flera gånger utan svar', 'Handed over several times without an answer'),
    pickup_stale: tr('Ingen pickup — eskalera eller ta biten själv', 'No pickup — escalate or take the bit yourself'),
    done_without_pickup: tr(`${who} rapporterar klart utan pickup`, `${who} reports done without a pickup`),
  } as Record<string, string>)[delivery.state] || delivery.state;
}

function routeWord(delivery: Delivery, tr: (sv: string, en: string) => string) {
  const name = (app: string, chat?: string) => chat ? `${appName(app)}: ${chat}` : appName(app);
  const outcome: Record<string, string> = { no_pickup: tr('tog den inte i tid', 'did not take it in time'), declined: tr('tackade nej', 'declined'), blocked: tr('var blockerad', 'was blocked') };
  return [...(delivery.tried || []).map(t => `${t.to.map(app => name(app, t.toChat)).join(', ')} ${outcome[t.outcome] || t.outcome}`),
    ...(delivery.next?.length && ['waiting', 'delivered', 'read'].includes(delivery.state) ? [`${tr('Nästa', 'Next')}: ${delivery.next.map(n => name(n.app, n.chat)).join(', ')}`] : [])].join(' · ');
}

function Messages({ messages, chats, loaded }: { messages: Message[]; chats: Chat[]; loaded: boolean }) {
  const { tr } = useUiLanguage();
  const ago = useAgo();
  const [shown, setShown] = useState(12);
  const kinds: Record<string, string> = { todo: tr('uppdrag', 'task'), result: tr('resultat', 'result'), decision: tr('beslut', 'decision'), fact: tr('fakta', 'fact'), note: tr('anteckning', 'note'), message: tr('meddelande', 'message') };
  if (!messages.length) return loaded ? <p className="jaco-ic-quiet">{tr('Inga meddelanden här ännu.', 'No messages here yet.')}</p> : null;
  return <div data-testid="intelligence-messages">
    <ol className="jaco-ic-messages">{messages.slice(0, shown).map(m => {
      const proposal = readBreakdown(m.text);
      const { headline, body } = proposal ? { headline: proposal.subgoals.length ? tr(`Delmål i trädet: ${proposal.subgoals.length}`, `Subgoals in the tree: ${proposal.subgoals.length}`) : tr('Intuitionen i kortare ord', 'The intuition in shorter words'),
        body: [proposal.intuition, ...proposal.subgoals.map((s: any) => `• ${s.title || s.id}`)].filter(Boolean).join('\n') } : readMessage(m.replyTo ? m.text.replace(/^RE m-[a-f0-9]{10} \w+[:\s]*/i, '') || m.text : m.text);
      const href = m.source === 'memory' ? chatUrl(chats.find(c => c.name === m.from)?.url) : null;
      return <li key={`${m.source}:${m.id}`} data-kind={m.kind}>
        <div className="jaco-ic-by">{href ? <a href={href} target="_blank" rel="noopener noreferrer">{m.from}</a> : <b>{m.source === 'operator' ? tr('Du', 'You') : m.from}</b>}
          {m.to?.length > 0 && <span>{tr('till', 'to')} {m.source === 'team' ? m.to.join(', ') : m.to.length >= APPS.length ? tr('första chatten som svarar', 'the first chat that answers') : m.to.map(appName).join(', ')}{m.delivery?.toChat ? `: ${m.delivery.toChat}` : ''}</span>}<span>{m.replyTo ? tr('svar', 'answer') : kinds[m.kind] || m.kind}</span><time dateTime={m.at || undefined}>{ago(m.at)}</time></div>
        <p>{headline}</p>
        {m.delivery && <p className="jaco-ic-delivery" data-state={m.delivery.state}>{deliveryWord(m.delivery, tr)}</p>}
        {m.delivery && routeWord(m.delivery, tr) && <p className="jaco-ic-quiet jaco-ic-route">{routeWord(m.delivery, tr)}</p>}
        {body && <details><summary>{tr('Läs allt', 'Read all')}</summary><p className="jaco-ic-body">{body}</p></details>}
      </li>;
    })}</ol>
    {messages.length > shown && <button type="button" className="jaco-ic-more" onClick={() => setShown(n => n + 20)}>{tr('Visa fler', 'Show more')} ({messages.length - shown})</button>}
  </div>;
}
