// One bounded RPC from an assistant to the account's own computer, over the existing Link room.
// No second host connection, no generic surface: link-protocol.mjs still decides which calls exist.
import { validateRemoteCall, validateHostResponse, MAX_MESSAGE_BYTES, validateOwnerScreenReadRequest,validateOwnerScreenActionRequest } from './link-protocol.mjs';

const SUB = /^[A-Za-z0-9_-]{1,160}$/;
export function accountRoom(namespace, sub) {
  if (!SUB.test(String(sub || ''))) throw Error('ACCOUNT_INVALID');
  return namespace.get(namespace.idFromName('account:' + sub));
}
async function roomJson(room, path, init) {
  const r = await room.fetch('https://internal' + path, init);
  const body = await r.json();
  if (!r.ok) throw Error(String(body?.error || 'LINK_ROOM_UNAVAILABLE').slice(0, 120));
  return body;
}
/** Grant and goal-admission operations that live in the account room. */
export function roomOperations(namespace, sub, ops, path) {
  const room = accountRoom(namespace, sub);
  return Object.fromEntries(ops.map(op => [op, async args =>
    (await roomJson(room, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, args }) })).value]));
}
export function createAccountLink({ namespace, sub, expiresAt, exempt = false, now = () => Date.now() }) {
  const room = accountRoom(namespace, sub);
  return {
    hosts: async () => (await roomJson(room, '/hosts')).hosts,
    /**
     * Resolves with {status, body}. Anything that fails before the request is handed to the room rejects with its
     * reason; once it is handed over, a missing answer rejects with OUTCOME_UNKNOWN.
     */
    async call(method, path, { body, target, timeoutMs = 20_000, selectedRead } = {}) {
      const taskAction=selectedRead?.action===true;
      const rpc = selectedRead ? {type:taskAction?'owner_screen_task_action':'owner_screen_read',id:crypto.randomUUID(),deviceId:target,image:selectedRead.image,
        ...(taskAction?{viewId:body?.viewId,element:body?.element,action:body?.action,done:body?.done,...(body?.action==='type'?{text:body.text}:{})}:{})}
        : { type: 'rpc', id: crypto.randomUUID(), method, path, ...(target ? { target } : {}), ...(method === 'POST' ? { body } : {}) };
      if(selectedRead){
        if(!exempt||method!=='POST'||path!==('/api/aura/workbench/link/workspace/'+(taskAction?'screen-act':'screen-see'))||
           typeof selectedRead.grant!=='string'||!/^[A-Za-z0-9_-]{22,43}$/.test(selectedRead.grant)||
           typeof selectedRead.revision!=='string'||!/^[a-f0-9-]{36}$/.test(selectedRead.revision)||!(taskAction?validateOwnerScreenActionRequest(rpc):validateOwnerScreenReadRequest(rpc)))throw Error('SCREEN_ACTIVE_VIEW_NOT_GRANTED');
      }else{
        const valid = validateRemoteCall(rpc);
        if (!valid.ok) throw Error(valid.error);
      }
      if (expiresAt <= now()) throw Error('TOKEN_EXPIRED');
      const response = await room.fetch(new Request('https://internal/ws', { headers: {
        upgrade: 'websocket', 'x-jaco-link-role': 'phone', 'x-jaco-link-client': 'assistant', 'x-jaco-link-session-exp': String(expiresAt), ...(exempt ? { 'x-jaco-link-owner-exempt': '1' } : {}),...(selectedRead?{'x-jaco-link-selected-grant':selectedRead.grant,'x-jaco-link-selected-revision':selectedRead.revision}:{}) } }));
      const ws = response.webSocket;
      if (response.status !== 101 || !ws) throw Error(response.status === 429 ? 'TOO_MANY_PENDING_REQUESTS' : 'LINK_ROOM_UNAVAILABLE');
      return new Promise((resolve, reject) => {
        let timer, settled = false;
        const finish = (error, value) => {
          if (settled) return;
          settled = true; clearTimeout(timer);
          try { ws.close(1000, 'done'); } catch { /* already closed */ }
          if (error) reject(Error(error)); else resolve(value);
        };
        ws.accept();
        ws.addEventListener('message', event => {
          let result;
          try { if (typeof event.data !== 'string' || event.data.length > MAX_MESSAGE_BYTES) throw Error(); result = JSON.parse(event.data); }
          catch { return finish('OUTCOME_UNKNOWN'); }
          if (result?.id !== rpc.id) return;
          if (!validateHostResponse(result)) return finish('OUTCOME_UNKNOWN');
          // The computer may name the apps that have a message waiting; an older one never does.
          const mail = Array.isArray(result.mail) ? result.mail.filter(app => typeof app === 'string' && app.length <= 40).slice(0, 8) : [];
          finish(null, { status: result.status, body: result.body, ...(mail.length ? { mail } : {}) });
        });
        ws.addEventListener('close', () => finish('OUTCOME_UNKNOWN'));
        ws.addEventListener('error', () => finish('OUTCOME_UNKNOWN'));
        timer = setTimeout(() => finish('OUTCOME_UNKNOWN'), timeoutMs);
        try { ws.send(JSON.stringify(rpc)); } catch { finish('OUTCOME_UNKNOWN'); }
      });
    },
  };
}
