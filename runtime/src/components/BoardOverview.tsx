import React from 'react';
import { useUiLanguage } from '../i18n/UiLanguage';
import type { Team } from './TeamPanel';

// The first thing on the Gameboard: the goal, who does what, what waits for the operator, and money that came in.
// Everything here is read from the board's own sources. What could not be read says so; it is never shown as nothing or as 0.
type Tr = (swedish: string, english: string) => string;
export type OverviewFeed<T> = { status: 'loading' | 'fresh' | 'stale' | 'unavailable'; data: T | null };
export type Money = { configured?: boolean; mode?: string; error?: string; fetchedAt?: string; last30Days?: { revenue?: Record<string, number>; complete?: boolean } };
type Ask = { id: string; title: string };
type Doing = { who: string; what: string };

const NAMES: Record<string, string> = { claude: 'Claude', chatgpt: 'ChatGPT', muse: 'Muse', gemini: 'Gemini', rick: 'Rick' };
const nameOf = (who: string) => NAMES[who.toLowerCase()] || who.charAt(0).toUpperCase() + who.slice(1);
const namesOf = (who: string[]) => who.map(nameOf).join(', ');

export function moneyIn(feed: OverviewFeed<Money>, tr: Tr): { known: boolean; value: string; note: string } {
  const unknown = (note: string) => ({ known: false, value: tr('Okänt', 'Unknown'), note });
  const m = feed.data;
  if (feed.status === 'loading') return unknown(tr('Läser från Stripe…', 'Reading from Stripe…'));
  if (!m || m.error) return unknown(tr('Stripe kan inte läsas just nu.', 'Stripe cannot be read right now.'));
  if (!m.configured) return unknown(tr('Stripe är inte anslutet.', 'Stripe is not connected.'));
  if (m.mode === 'test') return unknown(tr('Stripe är i testläge. Testbetalningar räknas inte.', 'Stripe is in test mode. Test payments do not count.'));
  const revenue = m.last30Days?.revenue, amounts = Object.entries(revenue || {});
  if (!String(m.mode).startsWith('live') || !revenue || amounts.some(([, amount]) => !Number.isFinite(amount))) return unknown(tr('Stripe gav inget säkert svar.', 'Stripe gave no certain answer.'));
  const complete = m.last30Days?.complete === true;
  if (!amounts.length && !complete) return unknown(tr('Alla betalningar är inte lästa.', 'Not all payments have been read.'));
  const sum = amounts.length ? amounts.map(([currency, amount]) => `${amount.toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`).join(' · ') : '0 kr';
  const when = feed.status === 'stale' ? tr('Senast kända, ', 'Last known, ') : '';
  return { known: true, value: complete ? sum : `${tr('Minst', 'At least')} ${sum}`, note: `${when}${tr('betalt via Stripe de senaste 30 dagarna', 'paid through Stripe in the last 30 days')}` };
}

export function whoDoesWhat(team: OverviewFeed<Team>, missions: Array<{ goal: string; state: string }>, missionsCurrent: boolean, tr: Tr): { rows: Doing[]; next: Doing | null; empty: string | null; note: string | null } {
  const tasks = team.data?.tasks || [], current = team.status === 'fresh' && missionsCurrent;
  const rows = [...tasks.filter(t => t.status === 'TAKEN').map(t => ({ who: namesOf(t.who), what: t.subject })),
    ...missions.filter(m => m.state === 'working').map(m => ({ who: 'Aura', what: m.goal }))];
  const open = tasks.find(t => t.status === 'OPEN');
  const loading = team.status === 'loading';
  return { rows, next: open ? { who: namesOf(open.who), what: open.subject } : null,
    empty: rows.length ? null : loading ? tr('Läser…', 'Reading…') : current ? tr('Ingen arbetar just nu.', 'Nobody is working right now.') : tr('Teamets läge kan inte läsas just nu.', 'The team’s status cannot be read right now.'),
    note: team.data?.paused ? tr('Teamet är pausat.', 'The team is paused.') : rows.length && !current && !loading ? tr('Senast känt. Läget kan ha ändrats.', 'Last known. This may have changed.') : null };
}

export function waitingForYou(decisions: OverviewFeed<Ask[]>, team: OverviewFeed<Team>, tr: Tr): { items: string[]; empty: string | null; partial: boolean; asked: boolean } {
  const questions = (team.data?.tasks || []).filter(t => t.status === 'BLOCKED');
  const items = [...(decisions.data || []).map(d => d.title), ...questions.map(t => `${namesOf(t.who)} ${tr('frågar', 'asks')}: ${t.note || t.subject}`)];
  const current = decisions.status === 'fresh' && team.status === 'fresh', loading = !current && [decisions.status, team.status].every(s => s === 'fresh' || s === 'loading');
  const unread = tr('Allt som väntar på dig kan inte läsas just nu.', 'Everything waiting for you cannot be read right now.');
  return { items, asked: questions.length > 0, partial: !current && !loading, empty: items.length ? null : loading ? tr('Läser…', 'Reading…') : current ? tr('Inget väntar på dig.', 'Nothing is waiting for you.') : unread };
}

export function BoardOverview({ goal, goalState, team, missions, missionsCurrent, decisions, money, onWaiting }: {
  goal: { text: string; verified?: number; total?: number } | null; goalState: OverviewFeed<unknown>['status'];
  team: OverviewFeed<Team>; missions: Array<{ goal: string; state: string }>; missionsCurrent: boolean;
  decisions: OverviewFeed<Ask[]>; money: OverviewFeed<Money>; onWaiting: () => void;
}) {
  const { tr } = useUiLanguage();
  const doing = whoDoesWhat(team, missions, missionsCurrent, tr), waiting = waitingForYou(decisions, team, tr), paid = moneyIn(money, tr);
  return <section data-testid="gameboard-overview" aria-label={tr('Läget just nu', 'Where things stand')} className="jaco-overview">
    <div className="jaco-overview-goal">
      <h3>{tr('Målet', 'The goal')}</h3>
      <p className="jaco-overview-main">{goal ? goal.text : goalState === 'fresh' ? tr('Inget mål än. Ge Aura ett mål i chatten.', 'No goal yet. Give Aura a goal in the chat.') : goalState === 'loading' ? tr('Läser…', 'Reading…') : tr('Målet kan inte läsas just nu.', 'The goal cannot be read right now.')}</p>
      {goal?.total ? <p className="jaco-overview-note">{goal.verified} {tr('av', 'of')} {goal.total} {tr('steg klara och kontrollerade', 'steps done and checked')}{goalState === 'stale' ? ` · ${tr('senast känt', 'last known')}` : ''}</p> : null}
    </div>
    <div>
      <h3>{tr('Teamet gör nu', 'The team is doing')}</h3>
      {doing.empty && <p>{doing.empty}</p>}
      {doing.rows.length > 0 && <ul>{doing.rows.slice(0, 4).map((row, i) => <li key={i}><b>{row.who}</b> {row.what}</li>)}</ul>}
      {doing.rows.length > 4 && <p className="jaco-overview-note">+ {doing.rows.length - 4} {tr('till', 'more')}</p>}
      {doing.next && <p className="jaco-overview-note">{tr('Sedan', 'Next')}: {doing.next.who}, {doing.next.what}</p>}
      {doing.note && <p className="jaco-overview-note">{doing.note}</p>}
    </div>
    <div data-waiting={waiting.items.length > 0 || undefined}>
      <h3>{tr('Väntar på dig', 'Waiting for you')}{waiting.items.length > 0 ? ` (${waiting.items.length})` : ''}</h3>
      {waiting.empty && <p>{waiting.empty}</p>}
      {waiting.items.length > 0 && <><ul>{waiting.items.slice(0, 3).map((item, i) => <li key={i}>{item}</li>)}</ul>
        {waiting.items.length > 3 && <p className="jaco-overview-note">+ {waiting.items.length - 3} {tr('till', 'more')}</p>}
        {decisions.data?.length ? <button type="button" onClick={onWaiting}>{tr('Godkänn eller avslå', 'Approve or decline')}</button> : null}
        {waiting.asked && <p className="jaco-overview-note">{tr('Frågor från teamet: skriv svaret i en chatt som är ansluten till JACO.', 'Questions from the team: write the answer in a chat connected to JACO.')}</p>}
        {waiting.partial && <p className="jaco-overview-note">{tr('Listan kan vara ofullständig just nu.', 'The list may be incomplete right now.')}</p>}</>}
    </div>
    <div data-testid="gameboard-money" data-known={paid.known}>
      <h3>{tr('Pengar in', 'Money in')}</h3>
      <p className="jaco-overview-main">{paid.value}</p>
      <p className="jaco-overview-note">{paid.note}</p>
    </div>
  </section>;
}
