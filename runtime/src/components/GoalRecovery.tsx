import React, { useRef, useState } from 'react';
import { useUiLanguage } from '../i18n/UiLanguage';
import { readAuraResponse } from '../lib/auraApi.mjs';

const key = 'jaco:pending-goal:v1';
function loadPending() {
  try {
    const id = sessionStorage.getItem(key);
    return id && /^[a-f0-9-]{36}$/.test(id) ? id : '';
  } catch { return ''; }
}

async function lookup(id: string) {
  try {
    const { receipt } = await readAuraResponse(await fetch('/api/aura/workbench/goal-receipt/' + id, {
      cache: 'no-store', signal: AbortSignal.timeout(6000),
    }));
    if (receipt?.requestId === id && typeof receipt.goalId === 'string' && receipt.goalId.trim()
      && ['nova','seer'].includes(receipt.engine) && receipt.execution === 'NOT_VERIFIED'
      && typeof receipt.blocked === 'boolean') return receipt;
  } catch { /* Missing evidence leaves the request pending. */ }
  return null;
}

export function useGoalRecovery() {
  const { tr } = useUiLanguage();
  const [pending, setPending] = useState(loadPending);
  const guard = useRef(pending);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState('');
  const unknown = tr('Kvittens saknas. Kontrollera Gameboard innan du skickar igen.', 'Receipt missing. Check Gameboard before sending again.');

  function save(id: string) {
    guard.current = id;
    try { if (id) sessionStorage.setItem(key,id); else sessionStorage.removeItem(key); } catch { /* Keep in memory. */ }
    setPending(id);
    setResult('');
  }

  async function send(id: string, post: () => Promise<Response>) {
    if (guard.current) throw new Error(unknown);
    setChecking(true);
    save(id);
    let response: Response | undefined;
    try {
      response = await post();
      const data = await readAuraResponse(response);
      const goalId = (data.goal || data.mission)?.id;
      if (typeof goalId !== 'string' || !goalId.trim() || (data.goalId !== undefined && data.goalId !== goalId)
        || (data.requestId !== undefined && data.requestId !== id)) throw new Error('GOAL_ACKNOWLEDGEMENT_INVALID');
      save('');
      return data;
    } catch (error) {
      if (response && [400,401,403,409,413,422].includes(response.status)) {
        save('');
        throw error;
      }
      const receipt = await lookup(id);
      if (!receipt) throw new Error(unknown);
      save('');
      return { goal: { id: receipt.goalId }, modelBlocker: receipt.blocked };
    } finally { setChecking(false); }
  }

  async function check() {
    setChecking(true);
    const receipt = await lookup(pending);
    setResult(receipt ? tr('Registrerat. Skicka inte igen.', 'Registered. Do not resend.') + ' ' + receipt.goalId +
      (receipt.blocked ? tr(' Kontrollera modellen i Desktop.', ' Check the model in Desktop.') : '') :
      tr('Ingen kvittens hittades. Uppdraget kan redan finnas.', 'No receipt found. The mission may already exist.'));
    setChecking(false);
  }

  const notice = pending && !checking && <aside role="status" data-testid="goal-recovery"
    className="fixed top-14 left-1/2 -translate-x-1/2 z-[110] w-[min(94vw,30rem)] rounded-xl border border-amber-400/40 bg-zinc-950 p-4 text-sm text-white shadow-xl">
    <p className="break-words">{result || unknown}</p>
    <div className="mt-3 flex flex-wrap gap-4">
      <button type="button" className="underline" onClick={check}>{tr('Kontrollera kvittens','Check receipt')}</button>
      <button type="button" onClick={()=>save('')}>{tr('Jag har kontrollerat – tillåt nya uppdrag','I checked – allow new missions')}</button>
    </div>
  </aside>;
  return { send, notice };
}
