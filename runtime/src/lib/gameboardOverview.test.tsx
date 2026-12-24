import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UiLanguageProvider } from '../i18n/UiLanguage';
import { BoardOverview, moneyIn, whoDoesWhat, waitingForYou } from '../components/BoardOverview';

const sv = (swedish: string) => swedish;
const live = (over: Record<string, unknown> = {}) => ({ status: 'fresh' as const, data: { configured: true, mode: 'live', fetchedAt: '2026-12-23T19:00:00Z', last30Days: { revenue: {}, complete: true }, ...over } });
const task = (over: Record<string, unknown>) => ({ id: 'U-1', subject: 'Rätta skärmfelen', who: ['claude'], status: 'TAKEN', note: null, proof: null, updatedAt: null, ...over });
const team = (tasks: any[], over = {}) => ({ status: 'fresh' as const, data: { connected: true, paused: false, tasks, ...over } });

test('money: unknown is never 0 kr, and 0 kr only when Stripe has answered in live mode', () => {
  const amount = (feed: any) => moneyIn(feed, sv);
  assert.equal(amount(live()).known, true); assert.match(amount(live()).value, /^0 kr$/);
  assert.match(amount(live({ last30Days: { revenue: { SEK: 1250.5, EUR: 10 }, complete: true } })).value, /1\s250,50 SEK · 10,00 EUR/);
  for (const feed of [{ status: 'loading', data: null }, { status: 'unavailable', data: null }, live({ configured: false, mode: 'missing' }), live({ mode: 'test', last30Days: { revenue: { SEK: 900 }, complete: true } }), live({ mode: 'unknown' }), live({ error: 'STRIPE_500' }), live({ last30Days: undefined }), live({ last30Days: { revenue: { SEK: null }, complete: true } }), live({ last30Days: { revenue: {}, complete: false } })]) {
    const shown = amount(feed); assert.equal(shown.known, false, JSON.stringify(feed)); assert.doesNotMatch(shown.value + shown.note, /\d+\s?(kr|SEK)/);
  }
  assert.match(amount(live({ last30Days: { revenue: { SEK: 5 }, complete: false } })).value, /^Minst /);
  assert.match(amount({ ...live({ last30Days: { revenue: { SEK: 5 }, complete: true } }), status: 'stale' }).note, /Senast kända/);
});

test('who does what: names and subjects, no ids, and an unread list is not an idle team', () => {
  const doing = whoDoesWhat(team([task({}), task({ id: 'U-2', status: 'OPEN', who: ['muse'], subject: 'Mät starten' }), task({ id: 'U-3', status: 'DONE' })]), [{ goal: 'Sälj en tjänst', state: 'working' }], true, sv);
  assert.deepEqual(doing.rows, [{ who: 'Claude', what: 'Rätta skärmfelen' }, { who: 'Aura', what: 'Sälj en tjänst' }]); assert.deepEqual(doing.next, { who: 'Muse', what: 'Mät starten' });
  assert.match(whoDoesWhat(team([]), [], true, sv).empty!, /Ingen arbetar/);
  assert.match(whoDoesWhat({ status: 'unavailable', data: null }, [], true, sv).empty!, /kan inte läsas/);
  assert.match(whoDoesWhat(team([]), [], false, sv).empty!, /kan inte läsas/);
  assert.match(whoDoesWhat(team([task({})], { paused: true }), [], true, sv).note!, /pausat/i);
});

test('waiting for you: approvals and questions from the team; unread is not nothing', () => {
  const asks = team([task({ status: 'BLOCKED', note: 'Vilket pris?' }), task({ id: 'U-9' })]);
  assert.deepEqual(waitingForYou({ status: 'fresh', data: [{ id: 'a', title: 'Skicka offerten' }] }, asks, sv).items, ['Skicka offerten', 'Claude frågar: Vilket pris?']);
  assert.match(waitingForYou({ status: 'fresh', data: [] }, team([]), sv).empty!, /Inget väntar/);
  for (const [a, b] of [[{ status: 'unavailable', data: null }, team([])], [{ status: 'stale', data: [] }, team([])], [{ status: 'fresh', data: [] }, { status: 'unavailable', data: null }]] as any) assert.match(waitingForYou(a, b, sv).empty!, /kan inte läsas/);
  assert.equal(waitingForYou({ status: 'fresh', data: [] }, team([], { connected: false }), sv).empty, 'Inget väntar på dig.', 'without a team list there is no team to ask');
});

test('the overview answers four questions in order and shows no technical ids', () => {
  const html = renderToStaticMarkup(<UiLanguageProvider initialLanguage="sv"><BoardOverview goal={{ text: 'Första betalande kunden', verified: 2, total: 5 }} goalState="fresh" team={team([task({ note: 'P-ce882c5d' })])} missions={[]} missionsCurrent decisions={{ status: 'fresh', data: [] }} money={live()} onWaiting={() => {}} /></UiLanguageProvider>);
  const at = ['Målet', 'Teamet gör nu', 'Väntar på dig', 'Pengar in'].map(word => html.indexOf(word));
  assert.ok(at.every((v, i) => v >= 0 && (i === 0 || v > at[i - 1])), String(at)); assert.match(html, /Första betalande kunden/); assert.match(html, /2 av 5 steg/);
  assert.doesNotMatch(html, /U-1|P-ce882c5d|sha|mandate/i);
});
