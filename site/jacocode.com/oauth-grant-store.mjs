// Assistant grants for ONE account, stored in that account's Link room (Durable Object storage).
// Only SHA-256 hashes of codes and tokens are stored. Nothing here can select another account.
import { identifyAssistant } from './assistant-apps.mjs';
const PREFIX = 'oauth:v2:grant:';
export const ACCESS_SECONDS = 3600;
const IDLE_SECONDS = 30 * 86400, TOTAL_SECONDS = 90 * 86400;
const ROTATION_GRACE = 60, MAX_GRANTS = 20, MAX_ACCESS = 10, MAX_REFRESH = 10; // parallel refreshes must not push each other out
const ID = /^[A-Za-z0-9_-]{22,43}$/, HASH = /^[A-Za-z0-9_-]{43}$/;

// In private mode a grant is bound to the owner it was given to. Without a required member every account is admitted.
const admitted = (g, member) => !member || g.member === member;
const live = (g, now) => Boolean(g) && g.expiresAt > now && g.idleUntil > now && (g.refresh.length > 0 || g.codeUntil > now);
const DIAGNOSTIC_DEVICE = /^[A-Za-z0-9_-]{18,28}$/;
const DIAGNOSTIC_TTL_MS = 15 * 60 * 1000;
import { OWNER_TASK_SESSION_MS,validOwnerDuration,validateOwnerScreenCandidates,validateOwnerScreenTask,ownerTaskScope } from './link-protocol.mjs';
// A pending intent is not a diagnostic preview, screen scope, or execution authority.
const SCREEN_HOLDER = /^[a-f0-9]{32}$/;
const SCREEN_INTENT_SCOPES = new Set(['read','read-image','task','task-image']);
const screenIntentEligible = (g,t,binding) => live(g,t) && g.codeUsed && g.exempt===true &&
  (!g.member || g.member===binding) && g.scopes.includes('jaco.read') && g.scopes.includes('jaco.tools');
const liveScreenIntent = (g,t,binding) => {
  const p=g?.screenViewIntent;
  return Boolean(p && HASH.test(String(binding||'')) && screenIntentEligible(g,t,binding) && p.ownerBinding===binding &&
    DIAGNOSTIC_DEVICE.test(p.deviceId) && SCREEN_HOLDER.test(p.holder) && SCREEN_INTENT_SCOPES.has(p.scope) && (ownerTaskScope(p.scope)?g.scopes.includes('jaco.write')&&Boolean(validateOwnerScreenTask(p.task)):!p.task) &&
    Number.isSafeInteger(p.issuedAtMs) && Number.isSafeInteger(p.expiresAtMs) &&
    p.issuedAtMs<=t*1000 && p.expiresAtMs>t*1000 && validOwnerDuration(p.scope,p.expiresAtMs-p.issuedAtMs) &&
    typeof p.revision==='string' && /^[a-f0-9-]{36}$/.test(p.revision));
};
const SCREEN_HOST_SESSION = /^[A-Za-z0-9_-]{8,100}$/;
const ephemeralOwnerLabels = new WeakMap();
const screenIntentSummary = (p,labels) => ({state:'PENDING_LOCAL_SELECTION',deviceId:p.deviceId,scope:p.scope,expiresAtMs:p.expiresAtMs,...(p.task?{task:p.task}:{}),
  ...(['DELIVERY_ATTEMPTED','HOST_RECEIVED_PENDING_UI','HOST_DISCONNECTED','HOST_SCOPE_SELECTED','HOST_SELECTION_REFUSED','SELECTION_ATTEMPTED'].includes(p.delivery?.state)?{delivery:p.delivery.state}:{}),
  ...(p.delivery?.state==='HOST_RECEIVED_PENDING_UI'&&p.selection?.expiresAtMs>Date.now()&&labels?.expiresAtMs===p.selection.expiresAtMs&&Array.isArray(labels.candidates)&&Array.isArray(p.selection.tokens)&&labels.candidates.length===p.selection.tokens.length&&labels.candidates.every((c,i)=>c.token===p.selection.tokens[i])?{candidates:labels.candidates.map(c=>({token:c.token,label:c.label,process:c.process})),candidateExpiresAtMs:p.selection.expiresAtMs}:{})});
const summary = (g,t,ownerBinding,labels) => ({ id: g.id, clientId: g.clientId, clientName: g.clientName, scopes: g.scopes,
  createdAt: g.createdAt, lastUsedAt: g.lastUsedAt, expiresAt: g.expiresAt, ...identifyAssistant(g),
  ...(g.diagnosticPreview && g.diagnosticPreview.expiresAtMs > Date.now() ? { diagnosticPreview: { deviceId:g.diagnosticPreview.deviceId, expiresAtMs:g.diagnosticPreview.expiresAtMs, ...(g.diagnosticPreview.mode==='screen-proof'?{mode:'screen-proof'}:{}) } } : {}),
  ...(liveScreenIntent(g,t,ownerBinding) ? { screenViewIntent:screenIntentSummary(g.screenViewIntent,labels) } : {}) });

/** @param {{transaction:(fn:(tx:any)=>Promise<any>)=>Promise<any>}} storage */
export function createGrantStore(storage, { now = () => Math.floor(Date.now() / 1000) } = {}) {
  let ownerLabels=ephemeralOwnerLabels.get(storage);
  if(!ownerLabels){ownerLabels=new Map();ephemeralOwnerLabels.set(storage,ownerLabels);}
  const labelsFor=revision=>{
    const now=Date.now();
    for(const [key,value] of ownerLabels)if(value.expiresAtMs<=now)ownerLabels.delete(key);
    return ownerLabels.get(revision);
  };
  const read = (tx, id) => ID.test(String(id || '')) ? tx.get(PREFIX + id) : null;
  const withTokens = (g, { access, refresh }, t) => ({
    ...g,
    access: [...(g.access || []).filter(a => a.until > t), { hash: access, until: Math.min(t + ACCESS_SECONDS, g.expiresAt) }].slice(-MAX_ACCESS),
    refresh: [...g.refresh, refresh].slice(-MAX_REFRESH), idleUntil: t + IDLE_SECONDS, lastUsedAt: t,
  });
  const granted = g => ({ scopes: g.scopes, expiresAt: g.access.at(-1).until });
  return {
    async issue({ id, codeHash, challenge, clientId, clientName, redirectUri, scopes, member, exempt, codeSeconds = 120 }) {
      if (!ID.test(String(id || '')) || !HASH.test(String(codeHash || '')) || !HASH.test(String(challenge || '')) ||
          !Array.isArray(scopes) || !scopes.length) return false;
      const t = now();
      return storage.transaction(async tx => {
        // A consent is used once: the grant id comes from the sealed consent form.
        if (await tx.get(PREFIX + id)) return false;
        const grants = [...(await tx.list({ prefix: PREFIX })).entries()];
        const kept = [];
        for (const [key, g] of grants) {
          if (live(g, t)) kept.push([key, g]); else await tx.delete(key);
        }
        // At the cap the least recently used assistant loses access rather than blocking a new sign-in.
        kept.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
        while (kept.length >= MAX_GRANTS) await tx.delete(kept.shift()[0]);
        await tx.put(PREFIX + id, { id, codeHash, codeUntil: t + codeSeconds, codeUsed: false, challenge, clientId, clientName, redirectUri,
          scopes, member: member || null, exempt: exempt === true, createdAt: t, lastUsedAt: t, idleUntil: t + IDLE_SECONDS, expiresAt: t + TOTAL_SECONDS,
          access: [], refresh: [], used: [], previous: null });
        return true;
      });
    },
    /** A personal access token: a grant with no sign-in flow. Only its hash is stored; it ends at the owner's removal or at expiry. */
    async issueToken({ id, hash, clientName, scopes, member, exempt, seconds = TOTAL_SECONDS }) {
      if (!ID.test(String(id || '')) || !HASH.test(String(hash || '')) || !Array.isArray(scopes) || !scopes.length) return false;
      const t = now();
      return storage.transaction(async tx => {
        const kept = [];
        for (const [key, g] of (await tx.list({ prefix: PREFIX })).entries()) { if (live(g, t)) kept.push([key, g]); else await tx.delete(key); }
        kept.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
        if (kept.length >= MAX_GRANTS) return false; // a token never pushes an assistant out; the owner removes one first
        await tx.put(PREFIX + id, { id, codeHash: '', codeUntil: t + seconds, codeUsed: true, challenge: '', clientId: 'personal-token', clientName: String(clientName).slice(0, 60),
          redirectUri: '', scopes, member: member || null, exempt: exempt === true, createdAt: t, lastUsedAt: t, idleUntil: t + seconds, expiresAt: t + seconds,
          access: [{ hash, until: t + seconds }], refresh: [], used: [], previous: null });
        return true;
      });
    },
    async redeem({ id, codeHash, challenge, clientId, redirectUri, access, refresh, member }) {
      const t = now();
      return storage.transaction(async tx => {
        const g = await read(tx, id);
        if (!g || g.codeHash !== codeHash) return null;
        // The right code a second time means it leaked or was replayed: end the grant (RFC 6749 4.1.2).
        if (g.codeUsed) { await tx.delete(PREFIX + id); return null; }
        if (g.codeUntil <= t || g.challenge !== challenge || g.clientId !== clientId || g.redirectUri !== redirectUri ||
            !admitted(g, member)) return null;
        const next = { ...withTokens(g, { access, refresh }, t), codeUsed: true };
        await tx.put(PREFIX + id, next);
        return granted(next);
      });
    },
    async refresh({ id, refreshHash, clientId, access, refresh, member }) {
      const t = now();
      return storage.transaction(async tx => {
        const g = await read(tx, id);
        if (!g || !live(g, t) || g.clientId !== clientId || !admitted(g, member)) return null;
        const current = g.refresh.includes(refreshHash);
        // A rotated token is accepted briefly, for a client that never received the answer or refreshed twice at once.
        const grace = !current && g.previous?.hash === refreshHash && g.previous.until > t;
        if (!current && !grace) {
          // A rotated token used later is a replay: end the grant (RFC 9700 4.14.2).
          if (g.used.includes(refreshHash)) await tx.delete(PREFIX + id);
          return null;
        }
        const next = withTokens(current ? { ...g, refresh: g.refresh.filter(h => h !== refreshHash), used: [...g.used, refreshHash].slice(-40),
          previous: { hash: refreshHash, until: t + ROTATION_GRACE } } : g, { access, refresh }, t);
        await tx.put(PREFIX + id, next);
        return granted(next);
      });
    },
    async verify({ id, accessHash, member }) {
      const t = now();
      return storage.transaction(async tx => {
        const g = await read(tx, id);
        const token = g && live(g, t) && (g.access || []).find(a => a.hash === accessHash && a.until > t);
        if (!token || !admitted(g, member)) return null;
        if (t - g.lastUsedAt > 3600) await tx.put(PREFIX + id, { ...g, lastUsedAt: t, idleUntil: g.clientId === 'personal-token' ? g.expiresAt : t + IDLE_SECONDS });
        return { scopes: g.scopes, expiresAt: token.until, exempt: g.exempt === true };
      });
    },
    // Only the authenticated owner-facing adapter may request this. Keep the
    // short-lived diagnostic lease inside the existing assistant grant: revoking
    // the assistant also revokes its preview. No bearer or subject is returned.
    async startDiagnosticPreview({id,deviceId,ownerBinding,mode}) {
      if(mode!==undefined && mode!=='screen-proof')return null;
      if (!DIAGNOSTIC_DEVICE.test(String(deviceId||'')) || !HASH.test(String(ownerBinding||''))) return null;
      const t=now();
      return storage.transaction(async tx=>{
        const g=await read(tx,id);
        if (!live(g,t) || !g.codeUsed || g.exempt!==true || !g.scopes.includes('jaco.read') || (mode==='screen-proof' && !g.scopes.includes('jaco.tools'))) return null;
        const issuedAtMs=t*1000;
        const diagnosticPreview={deviceId,ownerBinding,issuedAtMs,expiresAtMs:issuedAtMs+DIAGNOSTIC_TTL_MS,revision:crypto.randomUUID(),...(mode==='screen-proof'?{mode}:{})};
        await tx.put(PREFIX+id,{...g,diagnosticPreview});
        return {deviceId,expiresAtMs:diagnosticPreview.expiresAtMs,...(mode==='screen-proof'?{mode}:{})};
      });
    },
    async readDiagnosticPreview({id,ownerBinding}) {
      const t=now();
      return storage.transaction(async tx=>{
        const g=await read(tx,id), p=g?.diagnosticPreview;
        if(!live(g,t)||!g.codeUsed||g.exempt!==true||!g.scopes.includes('jaco.read')||!p||
          (p.mode!==undefined&&p.mode!=='screen-proof')||(p.mode==='screen-proof'&&!g.scopes.includes('jaco.tools'))||p.ownerBinding!==ownerBinding||!DIAGNOSTIC_DEVICE.test(p.deviceId)||!Number.isSafeInteger(p.issuedAtMs)||
          !Number.isSafeInteger(p.expiresAtMs)||p.issuedAtMs>t*1000||p.expiresAtMs<=t*1000||
          p.expiresAtMs-p.issuedAtMs!==DIAGNOSTIC_TTL_MS||typeof p.revision!=='string') return null;
        return {deviceId:p.deviceId,issuedAtMs:p.issuedAtMs,expiresAtMs:p.expiresAtMs,revision:p.revision,...(p.mode==='screen-proof'?{mode:p.mode}:{})};
      });
    },
    async revokeDiagnosticPreview({id}) {
      return storage.transaction(async tx=>{
        const g=await read(tx,id);
        if(!g||!g.diagnosticPreview)return false;
        const {diagnosticPreview,...rest}=g;
        await tx.put(PREFIX+id,rest);
        return true;
      });
    },
    /** Authenticated owner adapter only. Records a request, never a screen grant. */
    async requestScreenView({id,deviceId,ownerBinding,holder,scope,task,sessionTask=false}) {
      if(typeof sessionTask!=='boolean'||(sessionTask&&!ownerTaskScope(scope)))return null;
      const duration=sessionTask?OWNER_TASK_SESSION_MS:DIAGNOSTIC_TTL_MS;
      const taskScope=ownerTaskScope(scope), configured=taskScope?validateOwnerScreenTask(task):null;
      if(taskScope?!configured:task!==undefined)return null;
      if(typeof deviceId!=='string' || !DIAGNOSTIC_DEVICE.test(deviceId) || typeof ownerBinding!=='string' || !HASH.test(ownerBinding) ||
        typeof holder!=='string' || !SCREEN_HOLDER.test(holder) || !SCREEN_INTENT_SCOPES.has(scope)) return null;
      const t=now();
      return storage.transaction(async tx=>{
        const g=await read(tx,id);
        if(!screenIntentEligible(g,t,ownerBinding)||taskScope&&!g.scopes.includes('jaco.write')) return null;
        if(liveScreenIntent(g,t,ownerBinding)){
          const p=g.screenViewIntent;
          // An acknowledged/replayed identical request never renews its TTL.
          return p.deviceId===deviceId && p.holder===holder && p.scope===scope&&p.expiresAtMs-p.issuedAtMs===duration&&JSON.stringify(p.task||null)===JSON.stringify(configured) ? screenIntentSummary(p) : null;
        }
        const screenViewIntent={deviceId,ownerBinding,holder,scope,...(configured?{task:configured}:{}),issuedAtMs:t*1000,expiresAtMs:t*1000+duration,revision:crypto.randomUUID()};
        await tx.put(PREFIX+id,{...g,screenViewIntent});
        return screenIntentSummary(screenViewIntent);
      });
    },
    // Internal future trusted host transport only: never returned by MCP or owner HTTP.
    async readScreenViewIntent({id,ownerBinding}) {
      const t=now();
      return storage.transaction(async tx=>{
        const g=await read(tx,id);
        if(!liveScreenIntent(g,t,ownerBinding))return null;
        const p=g.screenViewIntent;
        return {...screenIntentSummary(p,labelsFor(p.revision)),holder:p.holder,issuedAtMs:p.issuedAtMs,revision:p.revision};
      });
    },
    /** Exact selected scope identity for internal read admission; never included in owner UI or model output. */
    async readSelectedScreenView({id,ownerBinding}) {
      const t=now();
      return storage.transaction(async tx=>{
        const g=await read(tx,id);
        if(!liveScreenIntent(g,t,ownerBinding))return null;
        const p=g.screenViewIntent;
        if(p.delivery?.state!=='HOST_SCOPE_SELECTED'||!SCREEN_HOST_SESSION.test(p.delivery.hostSessionId))return null;
        return {revision:p.revision,deviceId:p.deviceId,holder:p.holder,scope:p.scope,...(p.task?{task:p.task}:{}),
          issuedAtMs:p.issuedAtMs,expiresAtMs:p.expiresAtMs,hostSessionId:p.delivery.hostSessionId};
      });
    },
    /** Room-internal only: persist the delivery attempt before the socket send; no automatic replay. */
    async reserveScreenViewIntentDelivery({id,ownerBinding,deviceId,revision,hostSessionId}) {
      if(typeof hostSessionId!=='string'||!SCREEN_HOST_SESSION.test(hostSessionId))return null;
      const t=now();
      return storage.transaction(async tx=>{
        const g=await read(tx,id);
        if(!liveScreenIntent(g,t,ownerBinding))return null;
        const p=g.screenViewIntent;
        if(p.deviceId!==deviceId||p.revision!==revision)return null;
        if(p.delivery)return {intent:screenIntentSummary(p),duplicate:true};
        const screenViewIntent={...p,delivery:{state:'DELIVERY_ATTEMPTED',hostSessionId,atMs:t*1000}};
        await tx.put(PREFIX+id,{...g,screenViewIntent});
        return {intent:screenIntentSummary(screenViewIntent),message:{type:'owner_screen_intent',revision:p.revision,deviceId:p.deviceId,
          holder:p.holder,scope:p.scope,issuedAtMs:p.issuedAtMs,expiresAtMs:p.expiresAtMs,...(p.task?{task:p.task}:{})}};
      });
    },
    /** Ack belongs to the exact authenticated host connection, not a caller's device claim. */
    async acknowledgeScreenViewIntent({ownerBinding,deviceId,revision,hostSessionId}) {
      if(typeof hostSessionId!=='string'||!SCREEN_HOST_SESSION.test(hostSessionId))return false;
      const t=now();
      return storage.transaction(async tx=>{
        for(const [key,g] of (await tx.list({prefix:PREFIX})).entries()){
          if(!liveScreenIntent(g,t,ownerBinding))continue;
          const p=g.screenViewIntent;
          if(p.revision!==revision||p.deviceId!==deviceId||p.delivery?.hostSessionId!==hostSessionId||p.delivery.state!=='DELIVERY_ATTEMPTED')continue;
          await tx.put(key,{...g,screenViewIntent:{...p,delivery:{...p.delivery,state:'HOST_RECEIVED_PENDING_UI',receivedAtMs:t*1000}}});
          return true;
        }
        return false;
      });
    },
    /** Candidate contents are minimal metadata, owner-only, and never retained after selection/disconnect. */
    async recordScreenViewCandidates({ownerBinding,deviceId,hostSessionId,message}) {
      const t=now(),v=validateOwnerScreenCandidates(message,Date.now());
      if(!v||v.deviceId!==deviceId||!SCREEN_HOST_SESSION.test(hostSessionId))return false;
      return storage.transaction(async tx=>{
        for(const [key,g] of (await tx.list({prefix:PREFIX})).entries()){
          if(!liveScreenIntent(g,t,ownerBinding))continue;
          const p=g.screenViewIntent;
          if(p.revision!==v.revision||p.deviceId!==deviceId||p.delivery?.hostSessionId!==hostSessionId||!['DELIVERY_ATTEMPTED','HOST_RECEIVED_PENDING_UI'].includes(p.delivery.state)||(p.selection&&p.selection.expiresAtMs>t*1000)||v.expiresAtMs>p.expiresAtMs)continue;
          // The host sends its ack and then the window list, but both are handled asynchronously here and the list can
          // get past the ack. The list comes from the same delivered session, so it proves receipt too. Dropping it
          // would leave the owner without windows to choose until the host sends the list again a minute later.
          const delivery=p.delivery.state==='DELIVERY_ATTEMPTED'?{...p.delivery,state:'HOST_RECEIVED_PENDING_UI',receivedAtMs:t*1000}:p.delivery;
          await tx.put(key,{...g,screenViewIntent:{...p,delivery,selection:{expiresAtMs:v.expiresAtMs,tokens:v.candidates.map(c=>c.token)}}});
          labelsFor(p.revision);ownerLabels.set(p.revision,{expiresAtMs:v.expiresAtMs,candidates:v.candidates});return true;
        }
        return false;
      });
    },
    async reserveScreenViewSelection({id,ownerBinding,deviceId,revision,hostSessionId,token,expiresAtMs}) {
      const t=now();
      return storage.transaction(async tx=>{
        const g=await read(tx,id);
        if(!liveScreenIntent(g,t,ownerBinding))return null;
        const p=g.screenViewIntent;
        if(p.deviceId!==deviceId||p.revision!==revision||p.delivery?.hostSessionId!==hostSessionId||p.delivery.state!=='HOST_RECEIVED_PENDING_UI'||
          p.selection?.expiresAtMs!==expiresAtMs||expiresAtMs<=t*1000||!p.selection.tokens?.includes(token))return null;
        const {selection,...rest}=p, screenViewIntent={...rest,delivery:{...p.delivery,state:'SELECTION_ATTEMPTED'}};
        await tx.put(PREFIX+id,{...g,screenViewIntent});ownerLabels.delete(p.revision);
        return {intent:screenIntentSummary(screenViewIntent),message:{type:'owner_screen_select',revision,deviceId,token,expiresAtMs}};
      });
    },
    async acknowledgeScreenViewSelection({ownerBinding,deviceId,revision,hostSessionId,state}) {
      const t=now();if(!['HOST_SCOPE_SELECTED','HOST_SELECTION_REFUSED'].includes(state))return false;
      return storage.transaction(async tx=>{
        for(const [key,g] of (await tx.list({prefix:PREFIX})).entries()){
          if(!liveScreenIntent(g,t,ownerBinding))continue;
          const p=g.screenViewIntent;
          if(p.deviceId!==deviceId||p.revision!==revision||p.delivery?.hostSessionId!==hostSessionId||p.delivery.state!=='SELECTION_ATTEMPTED')continue;
          await tx.put(key,{...g,screenViewIntent:{...p,delivery:{...p.delivery,state}}});return true;
        }
        return false;
      });
    },
    /** Lost host session cannot retain an apparently current pending receipt or silently replay. */
    async disconnectScreenViewIntentDeliveries({deviceId,hostSessionId}) {
      if(typeof hostSessionId!=='string'||!SCREEN_HOST_SESSION.test(hostSessionId))return false;
      return storage.transaction(async tx=>{
        let changed=false;
        for(const [key,g] of (await tx.list({prefix:PREFIX})).entries()){
          const p=g?.screenViewIntent;
          if(p?.deviceId!==deviceId||p.delivery?.hostSessionId!==hostSessionId||p.delivery.state==='HOST_DISCONNECTED')continue;
          const {selection,...rest}=p;await tx.put(key,{...g,screenViewIntent:{...rest,delivery:{...p.delivery,state:'HOST_DISCONNECTED'}}});ownerLabels.delete(p.revision);
          changed=true;
        }
        return changed;
      });
    },
    /** Return the withdrawn revision only to the internal room for local cancellation. */
    async withdrawScreenViewIntent({id,ownerBinding,expectedRevision}) {
      return storage.transaction(async tx=>{
        const g=await read(tx,id),p=g?.screenViewIntent;
        if(!p||p.ownerBinding!==ownerBinding||(expectedRevision!==undefined&&p.revision!==expectedRevision))return null;
        const {screenViewIntent,...rest}=g;
        await tx.put(PREFIX+id,rest);
        ownerLabels.delete(p.revision);return {deviceId:p.deviceId,revision:p.revision,expiresAtMs:p.expiresAtMs,hostSessionId:p.delivery?.hostSessionId||null};
      });
    },
    async revokeScreenViewIntent({id,ownerBinding}) {
      return storage.transaction(async tx=>{
        const g=await read(tx,id);
        if(!g?.screenViewIntent || g.screenViewIntent.ownerBinding!==ownerBinding)return false;
        const {screenViewIntent,...rest}=g;
        await tx.put(PREFIX+id,rest);
        return true;
      });
    },
    async revokeToken({ id, hash, clientId }) {
      return storage.transaction(async tx => {
        const g = await read(tx, id);
        if (!g || g.clientId !== clientId || !(g.refresh.includes(hash) || (g.access || []).some(a => a.hash === hash))) return false;
        await tx.delete(PREFIX + id);
        return true;
      });
    },
    async revoke({ id }) {
      return storage.transaction(async tx => Boolean(await read(tx, id)) && (await tx.delete(PREFIX + id), true));
    },
    async list({ownerBinding} = {}) {
      const t = now();
      return storage.transaction(async tx => [...(await tx.list({ prefix: PREFIX })).values()]
        .filter(g => live(g, t) && g.codeUsed).map(g=>summary(g,t,ownerBinding,labelsFor(g.screenViewIntent?.revision))).sort((a, b) => b.lastUsedAt - a.lastUsedAt));
    },
  };
}
