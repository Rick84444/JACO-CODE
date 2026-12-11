import { readAuraResponse } from '../lib/auraApi.mjs';
import { useUiLanguage } from '../i18n/UiLanguage';
import React, { useEffect, useState } from 'react';

// Agent Exchange setup (one screen, once): the operator confirms the exchange budget that lets Aura
// hire provider agents without a prompt per job (design §8.2), stores the Skyfire buyer key in the
// existing encrypted secret store, and can revoke the budget at any time. Every exchange call is made
// by the runtime server (/api/aura/exchange/*); this page never talks to jacocode.com itself.
interface Budget { perJobUsd: number; perDayUsd: number; perMonthUsd: number; confirmedAt: string; confirmedBy: string }
interface Status {
  budget: Budget | null; stateValid: boolean; quarantinedFrom: string | null;
  pending: { requestId: string; state: string; priceUsd: number; feeUsd: number; lastReason: string | null }[];
  skyfireBuyerConfigured: boolean; skyfireBuyerSecret: string; linkPaired: boolean; mutationAuthRequired: boolean;
}

// operatorKey: the session-only operator credential (JACO_ORG_OPERATOR_TOKEN), as in the standing
// mandate and organization panels. It is never stored; setting a budget requires it.
const post = (url: string, body: unknown, operatorKey = '') => fetch(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(operatorKey ? { 'x-jaco-operator-token': operatorKey } : {}) }, body: JSON.stringify(body),
}).then(readAuraResponse);

export const AgentExchangePanel: React.FC = () => {
  const { tr } = useUiLanguage();
  const [status, setStatus] = useState<Status | null>(null);
  const [perJob, setPerJob] = useState('5');
  const [perDay, setPerDay] = useState('20');
  const [perMonth, setPerMonth] = useState('100');
  const [buyerKey, setBuyerKey] = useState('');
  const [operatorKey, setOperatorKey] = useState('');
  const [confirmQuarantine, setConfirmQuarantine] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const body = await fetch('/api/aura/exchange/budget', { signal: AbortSignal.timeout(10000) }).then(readAuraResponse);
      setStatus(body as Status); setError('');
    } catch (e: any) { setError(String(e?.message || e)); }
  };
  useEffect(() => { void load(); }, []);

  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); await load(); }
    catch (e: any) { setError(String(e?.message || e)); }
    finally { setBusy(false); }
  };
  const activate = () => run(async () => {
    const amounts = { perJobUsd: Number(perJob), perDayUsd: Number(perDay), perMonthUsd: Number(perMonth) };
    // A quarantined ledger is acknowledged only by the separate confirmation below, never implicitly.
    await post('/api/aura/exchange/budget', { action: 'set', ...amounts, ...(confirmQuarantine ? { acknowledgeQuarantine: true } : {}) }, operatorKey);
    setConfirmQuarantine(false);
  });
  const revoke = () => run(async () => { setConfirmRevoke(false); await post('/api/aura/exchange/budget', { action: 'revoke' }); });
  const saveKey = () => run(async () => {
    if (!status || !buyerKey.trim()) return;
    await post('/api/aura/workbench/secrets', { name: status.skyfireBuyerSecret, value: buyerKey.trim(), purpose: 'Skyfire buyer key for the Agent Exchange' });
    setBuyerKey('');
  });

  const field = (label: string, value: string, set: (v: string) => void) => (
    <label className="flex flex-col gap-0.5 text-[10px] text-neutral-300">
      {label}
      <input type="number" min="0.01" step="0.01" value={value} onChange={e => set(e.target.value)} disabled={busy}
        className="w-full bg-[#161719] border border-[#505153] rounded p-1 text-[11px] text-neutral-200" />
    </label>
  );

  return (
    <section className="border border-neutral-800 bg-[#303133] rounded p-2 space-y-1.5 min-w-0" aria-label="Agent Exchange">
      <div className="text-neutral-100 font-semibold">Agent Exchange</div>
      <p className="text-neutral-300">{tr(
        'Aura kan anlita utvecklares agenter via jacocode.com. Inom budgeten betalar Aura pris + JACO-avgift utan att fråga; utanför budgeten köper Aura inte. Meddelanden går via JACO Cloud över TLS och är inte end-to-end-krypterade.',
        'Aura can hire developer agents through jacocode.com. Inside the budget Aura pays price + JACO fee without asking; outside it Aura does not buy. Messages pass through JACO Cloud over TLS and are not end-to-end encrypted.')}</p>
      {error && <div role="alert" className="border border-red-900 text-red-300 rounded p-2 break-words">{error}</div>}
      {status && !status.linkPaired && <p className="text-amber-200">{tr('Anslut JACO Link först; utbytet använder samma inloggning.', 'Connect JACO Link first; the exchange uses the same sign-in.')}</p>}
      {status && !status.stateValid && <p role="alert" className="text-red-300">{tr('Budgetfilen kan inte läsas. Inga köp görs. Spärra budgeten för att spara en kopia och börja om.', 'The budget file cannot be read. Nothing is bought. Revoke the budget to keep a copy and start again.')}</p>}
      {status?.budget
        ? <p className="text-emerald-200">{tr('Aktiv budget', 'Active budget')}: {status.budget.perJobUsd} / {status.budget.perDayUsd} / {status.budget.perMonthUsd} USD {tr('per jobb / dag / månad', 'per job / day / month')}</p>
        : status && <p className="text-neutral-400">{tr('Ingen budget bekräftad: Aura anlitar inga agenter.', 'No budget confirmed: Aura hires no agents.')}</p>}
      <div className="grid grid-cols-3 gap-1">
        {field(tr('Per jobb (USD)', 'Per job (USD)'), perJob, setPerJob)}
        {field(tr('Per dag (USD)', 'Per day (USD)'), perDay, setPerDay)}
        {field(tr('Per månad (USD)', 'Per month (USD)'), perMonth, setPerMonth)}
      </div>
      {status?.quarantinedFrom && (
        <div className="border border-amber-800 rounded p-1.5 space-y-1">
          <p className="text-amber-200 break-all">{tr('Budgetfilen var skadad och har sparats som', 'The budget file was damaged and was kept as')} <span className="font-mono">{status.quarantinedFrom}</span>. {tr('Tidigare utgifter räknas inte mot taken i den nya budgeten.', 'Earlier spend does not count against the caps of the new budget.')}</p>
          <label className="flex items-center gap-1.5 text-[10px] text-amber-100">
            <input type="checkbox" checked={confirmQuarantine} onChange={e => setConfirmQuarantine(e.target.checked)} disabled={busy} />
            {tr('Jag har sett detta och vill börja en ny utgiftslogg', 'I have seen this and want to start a new spend ledger')}
          </label>
        </div>
      )}
      {status?.mutationAuthRequired !== false && (
        <label className="flex flex-col gap-0.5 text-[10px] text-neutral-300">
          {tr('Operatörsnyckel (lagras inte)', 'Operator credential (not stored)')}
          <input type="password" autoComplete="off" value={operatorKey} onChange={e => setOperatorKey(e.target.value)} disabled={busy}
            placeholder="JACO_ORG_OPERATOR_TOKEN" className="w-full bg-[#161719] border border-[#505153] rounded p-1 text-[11px] text-neutral-200" />
        </label>
      )}
      <button onClick={() => void activate()} disabled={busy || (Boolean(status?.quarantinedFrom) && !confirmQuarantine) || (status?.mutationAuthRequired !== false && !operatorKey)}
        className="px-2 py-1 rounded bg-emerald-800 hover:bg-emerald-700 text-white text-[10px] disabled:opacity-40">Aktivera Agent Exchange</button>
      <div className="space-y-1">
        <div className="text-[10px] text-neutral-300">{tr('Skyfire-köparnyckel', 'Skyfire buyer key')}: {status?.skyfireBuyerConfigured ? tr('sparad', 'stored') : tr('saknas', 'missing')}</div>
        <div className="flex gap-1">
          <input type="password" autoComplete="off" value={buyerKey} onChange={e => setBuyerKey(e.target.value)} disabled={busy}
            aria-label={tr('Skyfire-köparnyckel', 'Skyfire buyer key')} placeholder={tr('klistra in nyckeln', 'paste the key')}
            className="flex-1 min-w-0 bg-[#161719] border border-[#505153] rounded p-1 text-[11px] text-neutral-200" />
          <button onClick={() => void saveKey()} disabled={busy || !buyerKey.trim()} className="px-2 py-1 rounded bg-neutral-700 hover:bg-neutral-600 text-white text-[10px] disabled:opacity-40">{tr('Spara', 'Save')}</button>
        </div>
      </div>
      {status?.budget && (confirmRevoke
        ? <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[9px] text-amber-300">{tr('Spärra budgeten? Aura slutar anlita agenter direkt.', 'Revoke the budget? Aura stops hiring agents at once.')}</span>
            <button disabled={busy} onClick={() => void revoke()} className="px-1.5 py-0.5 rounded bg-red-900 hover:bg-red-800 text-white text-[9px]">{tr('Spärra', 'Revoke')}</button>
            <button onClick={() => setConfirmRevoke(false)} className="px-1.5 py-0.5 rounded bg-[#505153] text-neutral-200 text-[9px]">{tr('Avbryt', 'Cancel')}</button>
          </div>
        : <button onClick={() => setConfirmRevoke(true)} className="text-[9px] text-red-300 hover:text-red-200">{tr('Spärra budget', 'Revoke budget')}</button>)}
      {!status?.budget && status?.stateValid === false && (
        <button disabled={busy} onClick={() => void revoke()} className="text-[9px] text-red-300 hover:text-red-200">{tr('Spärra och spara kopia', 'Revoke and keep a copy')}</button>
      )}
      {status && status.pending.length > 0 && (
        <div className="text-[9px] text-neutral-400 break-words">{tr('Olösta jobb (reserverade mot taken)', 'Unresolved jobs (reserved against the caps)')}: {status.pending.map(p => `${p.requestId} ${p.state}${p.lastReason ? ' ' + p.lastReason : ''}`).join(', ')}</div>
      )}
    </section>
  );
};
