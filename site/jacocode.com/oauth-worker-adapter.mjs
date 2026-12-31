import {selectedCard} from './chat-owner-card.mjs';
// Release gate and composition of the account MCP gateway. The Worker sends its routes here; JacoLinkRoom sends its
// internal state operations to handleGatewayRoomRequest.
import { linkEnabled, privateOwner, privateLinkReady, isOwnerSession } from './link-mode.mjs';
import { verifySiteSession } from './auth.mjs';
import { createGrantStore } from './oauth-grant-store.mjs';
import { createGoalAdmission, CHANGES } from './goal-admission.mjs';
import { createIssuer, sha } from './oauth-issuer.mjs';
import { accountRoom, createAccountLink, roomOperations } from './oauth-link-transport.mjs';
import { createMcpGateway, screenHolderFor } from './mcp-gateway.mjs';
import {assistantReference} from './assistant-apps.mjs';
import {ownerTaskScope,ownerImageScope,validateOwnerScreenTask} from './link-protocol.mjs';

const ORIGIN = 'https://jacocode.com';
const RESOURCE_METADATA = new Set(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']);
const ROUTES = new Set([...RESOURCE_METADATA, '/.well-known/oauth-authorization-server', '/oauth/authorize', '/oauth/token', '/oauth/revoke', '/oauth/register',
  '/mcp', '/link/v1/assistants', '/link/v1/assistants/revoke', '/link/v1/assistants/token', '/link/v1/assistants/diagnostics', '/link/v1/assistants/diagnostics/revoke', '/link/v1/assistants/active-view', '/link/v1/assistants/active-view/revoke','/link/v1/assistants/active-view/select']);
const GRANT_OPS = ['issue', 'issueToken', 'redeem', 'refresh', 'verify', 'revokeToken', 'revoke', 'list', 'startDiagnosticPreview', 'readDiagnosticPreview', 'revokeDiagnosticPreview', 'requestScreenView', 'readScreenViewIntent', 'readSelectedScreenView', 'revokeScreenViewIntent'];
const GOAL_OPS = ['reserve', 'settle'];
const GOAL_INTAKE_OPS = [...GOAL_OPS, 'intake'];
const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

export const gatewayEnabled = env => env?.MCP_ENABLED === '1' && linkEnabled(env) && privateLinkReady(env) &&
  Boolean(env.LINK_ROOMS && env.LINK_PAIRINGS && env.SESSION_SECRET) && typeof env.LINK_SIGNING_KEY === 'string' && env.LINK_SIGNING_KEY.length >= 32;

const MAX_CALLS_PER_MINUTE = 120;
const usage = new WeakMap(); // storage object -> {minute, calls per grant}; a room restart may reset it
function overLimit(storage, grant) {
  const minute = Math.floor(Date.now() / 60_000);
  let seen = usage.get(storage);
  if (seen?.minute !== minute) usage.set(storage, seen = { minute, calls: new Map() });
  seen.calls.set(grant, (seen.calls.get(grant) || 0) + 1);
  return seen.calls.get(grant) > MAX_CALLS_PER_MINUTE;
}
/** Called only from JacoLinkRoom.fetch. The room is already the account: no operation names one. */
export async function handleGatewayRoomRequest(storage, request, url, exempt = false) {
  const [store, ops] = url.pathname === '/oauth/grants' ? [createGrantStore(storage), GRANT_OPS]
    : url.pathname === '/goals' ? [createGoalAdmission(storage), GOAL_INTAKE_OPS]
      : url.pathname === '/changes' ? [createGoalAdmission(storage, { limits: CHANGES }), GOAL_OPS] : [];
  if (!store) return null;
  const { op, args } = await request.json();
  if (!ops.includes(op)) return json({ error: 'OPERATION_UNKNOWN' }, 400);
  if (op === 'verify' && !exempt && overLimit(storage, String(args?.id))) return json({ error: 'RATE_LIMITED' }, 429);
  // Exempt is set only server-side: by the room (owner mark / private mode) or by the gateway
  // wrapper below from a verified owner token. An MCP client never supplies reserve args.
  const callArgs = op === 'reserve' ? { ...(args || {}), exempt: exempt || args?.exempt === true } : (args || {});
  return json({ value: (await store[op](callArgs)) ?? null });
}

/** Admission operations for one token; an owner token reserves without the hourly limit. */
function admissionOps(env, token, ops, path) {
  const operations = roomOperations(env.LINK_ROOMS, token.sub, ops, path);
  return { ...operations, reserve: args => operations.reserve({ ...args, exempt: token.exempt === true }) };
}

export async function handleGateway(request, env, url) {
  if (!ROUTES.has(url.pathname)) return null;
  if (!gatewayEnabled(env)) return json({ error: 'MCP_NOT_ENABLED' }, 503);
  const origin = env.PUBLIC_ORIGIN || ORIGIN;
  const owner = env.LINK_ENABLED === 'private' ? privateOwner(env) : '';
  const admits = session => !owner || String(session.email).trim().toLowerCase() === owner;
  const grants = sub => roomOperations(env.LINK_ROOMS, sub, GRANT_OPS, '/oauth/grants');
  // Never silently fall back from explicitly set (even malformed) reviewer configuration.
  const ownerDiagnostics = env.MCP_REVIEWER_PREVIEW === undefined && Boolean(privateOwner(env));
  const ownerBinding = () => sha('owner:'+privateOwner(env));
  const ownerScreenRoom = async (sub,path,body) => {
    try {
      const r=await accountRoom(env.LINK_ROOMS,sub).fetch('https://internal'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      return r.ok?await r.json():null;
    } catch { return null; }
  };

  // null means the state could not be read. Only an explicit true admits; only an explicit false may be reported as not accepted.
  const termsState = async sub => {
    try {
      const response = await env.LINK_ROOMS.get(env.LINK_ROOMS.idFromName('account:' + sub)).fetch('https://internal/terms');
      const accepted = response.ok ? (await response.json())?.accepted : null;
      return typeof accepted === 'boolean' ? accepted : null;
    } catch { return null; }
  };
  const termsAccepted = async sub => await termsState(sub) === true;
  const issuerFor = () => createIssuer({
    origin, secret: env.LINK_SIGNING_KEY, sessionSecret: env.SESSION_SECRET, admits, grants, termsAccepted, isOwner: session => isOwnerSession(env, session),
    member: async () => owner ? sha('owner:' + owner) : null,
    allow: async (identity, limit) => (await env.LINK_PAIRINGS.get(env.LINK_PAIRINGS.idFromName('quota:' + identity))
      .fetch('https://internal/quota', { method: 'POST', body: JSON.stringify({ limit }) })).ok,
  });
  if (url.pathname.startsWith('/link/v1/assistants')) {
    const session = await verifySiteSession(request, env.SESSION_SECRET);
    if (!session) return json({ error: 'ACCOUNT_LOGIN_REQUIRED' }, 401);
    if (!admits(session)) return json({ error: 'LINK_ACCOUNT_NOT_ALLOWED' }, 403);
    const list = url.pathname === '/link/v1/assistants';
    if (url.pathname === '/link/v1/assistants/diagnostics' || url.pathname === '/link/v1/assistants/diagnostics/revoke') {
      if(request.method!=='POST')return json({error:'METHOD_NOT_ALLOWED'},405);
      if(request.headers.get('origin')!==origin)return json({error:'ORIGIN_DENIED'},403);
      if(!isOwnerSession(env,session))return json({error:'OWNER_REQUIRED'},403);
      const body=await request.json().catch(()=>null);
      const revoke=url.pathname.endsWith('/revoke');
      const proof=!revoke&&body?.mode==='screen-proof';
      const keys=revoke?['id']:proof?['id','deviceId','mode']:['id','deviceId'];
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==keys.length||
        !keys.every(key=>Object.hasOwn(body,key))||typeof body.id!=='string'||!/^[A-Za-z0-9_-]{22,43}$/.test(body.id))
        return json({error:'DIAGNOSTIC_PREVIEW_INVALID'},400);
      if(revoke)return json({revoked:await grants(session.sub).revokeDiagnosticPreview({id:body.id})});
      if(!ownerDiagnostics)return json({error:'DIAGNOSTIC_PREVIEW_DISABLED'},403);
      if(!await termsAccepted(session.sub))return json({error:'TERMS_REQUIRED'},403);
      if(typeof body.deviceId!=='string'||!/^[A-Za-z0-9_-]{18,28}$/.test(body.deviceId))return json({error:'DIAGNOSTIC_PREVIEW_INVALID'},400);
      let hosts;
      try { hosts=await createAccountLink({namespace:env.LINK_ROOMS,sub:session.sub,expiresAt:Date.now()+15000,exempt:true}).hosts(); }
      catch { return json({error:'COMPUTER_STATUS_UNAVAILABLE'},503); }
      if(!Array.isArray(hosts)||!hosts.some(h=>h?.deviceId===body.deviceId&&h.online===true))return json({error:'COMPUTER_NOT_ONLINE'},409);
      const preview=await grants(session.sub).startDiagnosticPreview({id:body.id,deviceId:body.deviceId,ownerBinding:await ownerBinding(),...(proof?{mode:'screen-proof'}:{})});
      return preview?json({preview}):json({error:'ASSISTANT_GRANT_NOT_AVAILABLE'},409);
    }
    // Explicit owner selection intent only. No desktop dispatch, authority, preview, or pixels.
    if (['/link/v1/assistants/active-view','/link/v1/assistants/active-view/revoke','/link/v1/assistants/active-view/select'].includes(url.pathname)) {
      if(request.method!=='POST')return json({error:'METHOD_NOT_ALLOWED'},405);
      if(request.headers.get('origin')!==origin)return json({error:'ORIGIN_DENIED'},403);
      if(!isOwnerSession(env,session))return json({error:'OWNER_REQUIRED'},403);
      const body=await request.json().catch(()=>null), revoke=url.pathname.endsWith('/revoke'),select=url.pathname.endsWith('/select');
      const taskIntent=!revoke&&!select&&ownerTaskScope(body?.scope);
      const keys=revoke?['id']:select?['id','token','expiresAtMs','confirm']:['id','deviceId','scope','confirm',...(taskIntent?['task']:[])];
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==keys.length||
        !keys.every(key=>Object.hasOwn(body,key))||typeof body.id!=='string'||!/^[A-Za-z0-9_-]{22,43}$/.test(body.id))
        return json({error:'SCREEN_VIEW_INTENT_INVALID'},400);
      const binding=await ownerBinding();
      if(revoke){
        const result=await ownerScreenRoom(session.sub,'/owner/active-view/revoke',{id:body.id,ownerBinding:binding});
        return result?json(result):json({error:'SCREEN_VIEW_WITHDRAWAL_UNKNOWN'},503);
      }
      if(!ownerDiagnostics)return json({error:'SCREEN_VIEW_INTENT_DISABLED'},403);
      if(!await termsAccepted(session.sub))return json({error:'TERMS_REQUIRED'},403);
      if(select){
        const pending=await grants(session.sub).readScreenViewIntent({id:body.id,ownerBinding:binding});
        const task=ownerTaskScope(pending?.scope);
        if(task&&env.MCP_OWNER_SELECTED_TASKS!=='1')return json({error:'SCREEN_TASK_PREVIEW_DISABLED'},403);
        if(typeof body.token!=='string'||!/^[a-f0-9]{32}$/.test(body.token)||!Number.isSafeInteger(body.expiresAtMs)||
          body.expiresAtMs<=Date.now()||body.expiresAtMs>Date.now()+60000||body.confirm!==(task?'approve-selected-task':'approve-selected-view'))return json({error:'SCREEN_VIEW_SELECTION_INVALID'},400);
        const selected=await ownerScreenRoom(session.sub,'/owner/active-view/select',{id:body.id,ownerBinding:binding,token:body.token,expiresAtMs:body.expiresAtMs});
        return selected?json(selected):json({error:'SCREEN_VIEW_SELECTION_UNAVAILABLE'},409);
      }
      if(taskIntent&&env.MCP_OWNER_SELECTED_TASKS!=='1')return json({error:'SCREEN_TASK_PREVIEW_DISABLED'},403);
      const task=taskIntent?validateOwnerScreenTask(body.task):null;
      const sessionTask=taskIntent&&body.confirm==='request-local-session-task';
      if(typeof body.deviceId!=='string'||!/^[A-Za-z0-9_-]{18,28}$/.test(body.deviceId)||
        !['read','read-image','task','task-image'].includes(body.scope)||(taskIntent&&!task)||(!sessionTask&&body.confirm!==(taskIntent?'request-local-task-selection':'request-local-selection')))return json({error:'SCREEN_VIEW_INTENT_INVALID'},400);
      let hosts;
      try{hosts=await createAccountLink({namespace:env.LINK_ROOMS,sub:session.sub,expiresAt:Date.now()+15000,exempt:true}).hosts();}
      catch{return json({error:'COMPUTER_STATUS_UNAVAILABLE'},503);}
      if(!Array.isArray(hosts)||!hosts.some(h=>h?.deviceId===body.deviceId&&h.online===true))return json({error:'COMPUTER_NOT_ONLINE'},409);
      const intent=await grants(session.sub).requestScreenView({id:body.id,deviceId:body.deviceId,ownerBinding:binding,
        holder:await screenHolderFor(session.sub,body.id),scope:body.scope,...(task?{task,sessionTask}:{})});
      if(!intent)return json({error:'SCREEN_VIEW_INTENT_NOT_AVAILABLE'},409);
      const delivered=await ownerScreenRoom(session.sub,'/owner/active-view/deliver',{id:body.id,ownerBinding:binding});
      // Intent remains pending even if the host is old, disconnects, or delivery is unknown.
      return json({intent:delivered?.intent||intent});
    }
    if (url.pathname === '/link/v1/assistants/token') {
      if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
      if (request.headers.get('origin') !== origin) return json({ error: 'ORIGIN_DENIED' }, 403);
      if (!await termsAccepted(session.sub)) return json({ error: 'TERMS_REQUIRED' }, 403);
      const body = await request.json().catch(() => null);
      const made = await issuerFor().personalToken(session.sub, { name: body?.name, scopes: body?.scopes }, session);
      return made ? json(made) : json({ error: 'TOKEN_NOT_CREATED', message: 'Name 1-60 characters, at least one allowed scope, and room for another assistant (remove one first).' }, 400);
    }
    if (request.method !== (list ? 'GET' : 'POST')) return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
    if (list) {
      const assistants=await grants(session.sub).list(ownerDiagnostics&&isOwnerSession(env,session)?{ownerBinding:await ownerBinding()}:{});
      return json({assistants:await Promise.all(assistants.map(async a=>({...a,connectionRef:await assistantReference(a.id)}))),
        ...(ownerDiagnostics&&isOwnerSession(env,session)?{ownerDiagnosticPreview:true,...(env.MCP_OWNER_SELECTED_TASKS==='1'?{ownerSelectedTaskPreview:true}:{})}:{})});
    }
    if (request.headers.get('origin') !== origin) return json({ error: 'ORIGIN_DENIED' }, 403);
    const body = await request.json().catch(() => null);
    const id=String(body?.id||'').slice(0,64);
    if(isOwnerSession(env,session))await ownerScreenRoom(session.sub,'/owner/active-view/revoke',{id,ownerBinding:await ownerBinding()});
    // Grant revocation must still succeed if its best-effort pending metadata cancellation is unavailable.
    return json({ revoked: await grants(session.sub).revoke({ id }) });
  }
  const issuer = issuerFor();
  let ownerCard=null, verify=issuer.verify, reviewerPreviewConfig=env.MCP_REVIEWER_PREVIEW, reviewerPreviewActive=null, ownerSelectedView=null, ownerScreenStep=null, windowChoiceUnread=false;
  // Resolve only the bearer that this request actually verified. The dynamic
  // lease belongs to one existing assistant grant, not every chat on the account.
  if(url.pathname==='/mcp'&&ownerDiagnostics){
    const bearer=/^Bearer ([A-Za-z0-9._-]{40,1000})$/i.exec(request.headers.get('authorization')||'')?.[1];
    if(bearer){
      const verified=issuer.verify(bearer);
      verify=async candidate=>candidate===bearer?await verified:null;
      try {
        const token=await verified;
        const terms=token?.exempt===true?await termsState(token.sub):null;
        if(token?.exempt===true&&terms!==true)ownerScreenStep=async()=>terms===false?'TERMS_REQUIRED':'STATE_UNAVAILABLE';
        else if(token?.exempt===true&&token.scopes.includes('jaco.read')){
          ownerScreenStep=async()=>'STATE_UNAVAILABLE'; // stands only if one of the reads below fails
          const binding=await ownerBinding();
          const selected=()=>grants(token.sub).readSelectedScreenView({id:token.grant,ownerBinding:binding});
          const candidate=token.scopes.includes('jaco.tools')?await selected():null;
          const chosen=ownerTaskScope(candidate?.scope)?(env.MCP_OWNER_SELECTED_TASKS==='1'&&token.scopes.includes('jaco.write')?candidate:null):candidate;
          // A choice that this connection cannot honour, or that could not be read, never opens other windows.
          windowChoiceUnread=Boolean(candidate)&&!chosen;
          const read=()=>grants(token.sub).readDiagnosticPreview({id:token.grant,ownerBinding:binding});
          const active=chosen?null:await read();
          // Read only when jaco_account reports that no preview is open.
          ownerScreenStep=chosen||active?null:async()=>{
            const pending=await grants(token.sub).readScreenViewIntent({id:token.grant,ownerBinding:binding});
            return !pending?'NO_REQUEST':pending.candidates?.length?'WINDOW_CHOICE_WAITING':pending.delivery||'REQUEST_NOT_DELIVERED';
          };
          if(chosen){
            ownerCard=selectedCard({subject:token.sub,grant:token.grant,chosen,
              withdraw:async expectedRevision=>(await ownerScreenRoom(token.sub,'/owner/active-view/revoke',
                {id:token.grant,ownerBinding:binding,expectedRevision}))?.revoked===true});
            ownerSelectedView={grant:token.grant,revision:chosen.revision,image:ownerImageScope(chosen.scope),...(chosen.task?{task:chosen.task}:{})};
            reviewerPreviewConfig=JSON.stringify({subject:token.sub,deviceId:chosen.deviceId,issuedAtMs:chosen.issuedAtMs,expiresAtMs:chosen.expiresAtMs,tools:chosen.task?['jaco_see','jaco_act']:['jaco_see']});
            reviewerPreviewActive=async current=>{
              if(current?.grant!==token.grant||current?.sub!==token.sub||current?.exempt!==true||!await termsAccepted(token.sub))return false;
              const latest=await selected();
              return latest?.revision===chosen.revision&&latest.deviceId===chosen.deviceId&&latest.hostSessionId===chosen.hostSessionId&&latest.scope===chosen.scope&&(!chosen.task||env.MCP_OWNER_SELECTED_TASKS==='1'&&JSON.stringify(latest.task)===JSON.stringify(chosen.task));
            };
          }else if(active){
            reviewerPreviewConfig=JSON.stringify({subject:token.sub,deviceId:active.deviceId,issuedAtMs:active.issuedAtMs,expiresAtMs:active.expiresAtMs,
              tools:active.mode==='screen-proof'?['jaco_see']:['jaco_identity','jaco_develop_status']});
            reviewerPreviewActive=async current=>{
              if(current?.grant!==token.grant||current?.sub!==token.sub||current?.exempt!==true||!await termsAccepted(token.sub))return false;
              const latest=await read();
              return latest?.revision===active.revision && latest.deviceId===active.deviceId && latest.mode===active.mode;
            };
          }
        }
      } catch { windowChoiceUnread=true; /* No private preview if the verified grant or room is unavailable. The gateway still handles auth errors. */ }
    }
  }
  const gateway = createMcpGateway({
    origin, verify, ownerCard:windowChoiceUnread?null:ownerCard, reviewerPreviewConfig, reviewerPreviewActive, ownerSelectedView, ownerScreenStep, runtimeCompat: env.MCP_RUNTIME_COMPAT_ENABLED === '1', goalIntake: env.MCP_GOAL_INTAKE_ENABLED !== '0',
    link: token => createAccountLink({ namespace: env.LINK_ROOMS, sub: token.sub, expiresAt: token.expiresAt, exempt: token.exempt === true }),
    assistants: token => grants(token.sub).list({}),
    screenTerms: async token => windowChoiceUnread ? null : termsState(token.sub),
    goals: token => admissionOps(env, token, GOAL_INTAKE_OPS, '/goals'),
    changes: token => admissionOps(env, token, GOAL_OPS, '/changes'),
  });
  if (RESOURCE_METADATA.has(url.pathname)) return gateway.metadata(request);
  return url.pathname === '/mcp' ? gateway.handle(request) : issuer.handle(request, url);
}
