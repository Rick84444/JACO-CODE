import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, Link2, Send } from 'lucide-react';
import { useUiLanguage } from '../i18n/UiLanguage';
import { readAuraResponse } from '../lib/auraApi.mjs';
import { chatApp, chatUrl } from '../lib/chatLink.mjs';
import { intuitionTree, planIds, readMessage, wroteRecently } from '../lib/intelligenceTree.mjs';

// Intelligence Connect's first view: every goal as intuition, plans and subgoals, what the assistants write about
// them, and a way back into each chat. It reads what the runtime reports; choosing a plan or step here drives the
// board's own canvas and cards.
type Message = { id: string; at: string | null; kind: string; from: string; to: string[]; text: string; goalId: string | null; source: string; on?: string };
type Chat = { name: string; lastAt: string | null; count: number; url: string | null; linkedBy: 'operator' | 'chat' | null; goalIds: string[] };
type Conversation = { messages: Message[]; chats: Chat[]; teamError: string | null };
export type ConversationFeed = { data: Conversation | null; error: string };
type PlanRow = { id: string; title: string; status: string; progress: { verified: number; total: number }; messages: number; steps: Array<{ key: string; title: string; state: string; depth: number }> };
type Root = { key: string; text: string; plans: PlanRow[] };
type PlanLike = { id: string; strategicGoalId?: string; nodes: unknown[] };

const counted = (n: number, tr: (sv: string, en: string) => string) => `${n} ${n === 1 ? tr('meddelande', 'message') : tr('meddelanden', 'messages')}`;
const records = <T,>(value: unknown): T[] => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') as T[] : [];

export function useConversationFeed(): { feed: ConversationFeed; reload: () => Promise<void> } {
  const [feed, setFeed] = useState<ConversationFeed>({ data: null, error: '' });
  const reload = useCallback(async () => {
    if (document.hidden) return;
    try {
      const value = await readAuraResponse(await fetch('/api/aura/gameboard/conversation', { cache: 'no-store', signal: AbortSignal.timeout(7000) }));
      if (!Array.isArray(value?.messages) || !Array.isArray(value?.chats)) throw new Error('CONVERSATION_FEED_INVALID');
      setFeed({ data: { messages: records<Message>(value.messages), chats: records<Chat>(value.chats), teamError: value.teamError || null }, error: '' });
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
  const chats = (feed.data?.chats || []).filter(c => showAll || (c.goalIds || []).some(id => ids.has(id)));

  return <section data-testid="intelligence-tree" aria-label={tr('Mål och samtal', 'Goals and conversation')} className="jaco-ic">
    <div className="jaco-ic-goals">
      <h3>{tr('Intuitionsträd', 'Intuition tree')}</h3>
      {!roots.length && <p className="jaco-ic-quiet">{tr('Inga mål visas ännu.', 'No goals shown yet.')}</p>}
      <ul role="tree" aria-label={tr('Mål, planer och undermål', 'Goals, plans and subgoals')}>
        {roots.map(root => <React.Fragment key={root.key}><RootRow root={root} selected={selected?.id || null} openStep={openStep} onPlan={onPlan} /></React.Fragment>)}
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
      <Write goalId={selected?.strategicGoalId || selected?.id || null} reload={reload} />
      <React.Fragment key={showAll ? 'all' : selected?.id}><Messages messages={showAll ? messages : mine} chats={feed.data?.chats || []} loaded={Boolean(feed.data)} /></React.Fragment>
    </div>
  </section>;
}

function RootRow({ root, selected, openStep, onPlan }: { root: Root; selected: string | null; openStep: string | null; onPlan: (planId: string, stepKey: string | null) => void }) {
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
      <span className="jaco-ic-clamp">{root.text || tr('Mål utan beskrivning', 'Goal without description')}</span>
    </button>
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

function Write({ goalId, reload }: { goalId: string | null; reload: () => Promise<void> }) {
  const { tr } = useUiLanguage();
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (text.trim().length < 2 || busy) return;
    setBusy(true);
    try {
      await send('/api/aura/gameboard/conversation/message', { text: text.trim(), goalId });
      setText(''); setNote(tr('Sparat. Chattarna ser det nästa gång de läser det delade minnet.', 'Saved. The chats see it the next time they read the shared memory.'));
      await reload();
    } catch (e: any) { setNote(String(e?.message || e)); }
    finally { setBusy(false); }
  };
  return <form className="jaco-ic-write" onSubmit={event => void submit(event)}>
    <input value={text} maxLength={2000} onChange={e => setText(e.target.value)} aria-label={tr('Meddelande till chattarna', 'Message to the chats')} placeholder={goalId ? tr('Skriv till chattarna om målet…', 'Write to the chats about this goal…') : tr('Skriv till chattarna…', 'Write to the chats…')} />
    <button type="submit" disabled={busy || text.trim().length < 2} aria-label={tr('Skicka', 'Send')}><Send size={16} aria-hidden="true" /></button>
    {note && <p role="status" className="jaco-ic-quiet">{note}</p>}
  </form>;
}

function Messages({ messages, chats, loaded }: { messages: Message[]; chats: Chat[]; loaded: boolean }) {
  const { tr } = useUiLanguage();
  const ago = useAgo();
  const [shown, setShown] = useState(12);
  const kinds: Record<string, string> = { todo: tr('uppdrag', 'task'), result: tr('resultat', 'result'), decision: tr('beslut', 'decision'), fact: tr('fakta', 'fact'), note: tr('anteckning', 'note'), message: tr('meddelande', 'message') };
  if (!messages.length) return loaded ? <p className="jaco-ic-quiet">{tr('Inga meddelanden här ännu.', 'No messages here yet.')}</p> : null;
  return <div data-testid="intelligence-messages">
    <ol className="jaco-ic-messages">{messages.slice(0, shown).map(m => {
      const { headline, body } = readMessage(m.text);
      const href = m.source === 'memory' ? chatUrl(chats.find(c => c.name === m.from)?.url) : null;
      return <li key={`${m.source}:${m.id}`} data-kind={m.kind}>
        <div className="jaco-ic-by">{href ? <a href={href} target="_blank" rel="noopener noreferrer">{m.from}</a> : <b>{m.source === 'operator' ? tr('Du', 'You') : m.from}</b>}
          {m.to?.length > 0 && <span>{tr('till', 'to')} {m.to.join(', ')}</span>}<span>{kinds[m.kind] || m.kind}</span><time dateTime={m.at || undefined}>{ago(m.at)}</time></div>
        <p>{headline}</p>
        {body && <details><summary>{tr('Läs allt', 'Read all')}</summary><p className="jaco-ic-body">{body}</p></details>}
      </li>;
    })}</ol>
    {messages.length > shown && <button type="button" className="jaco-ic-more" onClick={() => setShown(n => n + 20)}>{tr('Visa fler', 'Show more')} ({messages.length - shown})</button>}
  </div>;
}
