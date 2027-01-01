// JACO-LINK/1: shared transport contract. This is a *remote operator* interface,
// not a second agent or new mission owner. Link can propose bounded file edits but cannot dispatch terminal commands.
export const LINK_PROTOCOL = 'JACO-LINK/1';

// This optional advertisement describes compatibility, never permissions. The exact
// RPC allowlist below and host/account authorization remain the source of authority.
const CAPABILITY_MANIFEST_SCHEMA = 1;
const COMPATIBLE_READS = new Map([
  ['runtime.identity', 1],
  ['gameboard.plan', 1],
]);
const RUNTIME_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[\w.-]{1,20})?$/;
const MAX_ADVERTISED_CAPABILITIES = 16;

export function makeLinkCapabilityAdvertisement(runtimeVersion) {
  if(typeof runtimeVersion!=='string'||!RUNTIME_VERSION.test(runtimeVersion))return null;
  return {type:'host_capabilities',manifestSchema:CAPABILITY_MANIFEST_SCHEMA,protocol:LINK_PROTOCOL,
    runtimeVersion,capabilities:[...COMPATIBLE_READS].map(([name,schema])=>({name,schema}))};
}

export function negotiateLinkCapabilities(message) {
  if(message===undefined)
    // N-1 has no manifest. Only the identity read is a safe discovery fallback;
    // absence never implies every current tool is available.
    return {state:'legacy',protocol:LINK_PROTOCOL,runtimeVersion:null,capabilities:[{name:'runtime.identity',schema:1}]};
  const unsupported={state:'unsupported',protocol:null,runtimeVersion:null,capabilities:[]};
  if(message?.type!=='host_capabilities'||message.manifestSchema!==CAPABILITY_MANIFEST_SCHEMA||
    message.protocol!==LINK_PROTOCOL||typeof message.runtimeVersion!=='string'||!RUNTIME_VERSION.test(message.runtimeVersion)||
    !Array.isArray(message.capabilities)||message.capabilities.length>MAX_ADVERTISED_CAPABILITIES)return unsupported;
  const accepted=new Set();
  for(const entry of message.capabilities) {
    if(typeof entry?.name!=='string'||!Number.isSafeInteger(entry.schema))return unsupported;
    if(COMPATIBLE_READS.get(entry.name)===entry.schema)accepted.add(entry.name);
  }
  return {state:'advertised',protocol:LINK_PROTOCOL,runtimeVersion:message.runtimeVersion,
    capabilities:[...COMPATIBLE_READS].filter(([name])=>accepted.has(name)).map(([name,schema])=>({name,schema}))};
}
export const REMOTE_COMMAND_RETIRED = 'REMOTE_COMMAND_RETIRED';
export const REMOTE_COMMAND_RETIRED_MESSAGE = 'jaco_run is retired. Nothing was queued or run. Use jaco_exec for shell, Python or Node, or the local JACO Terminal manually.';
export const MAX_REQUEST_BYTES = 48 * 1024;
export const MAX_MESSAGE_BYTES = 320 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;

// A Gameboard plan grows without bound (comments, needs, objectives per step), but a Link answer may not.
// When the full plan does not fit, the host sends this summary instead of refusing the read: same shape and
// field names, goal ids and verified evidence kept first, long text truncated, and truncation stated plainly.
// Nothing is deleted on the computer; the full plan stays available locally.
const planBytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
const planText = (value, max) => typeof value === 'string' ? value.slice(0, max) : value ?? null;
const planNodeRank = node =>
  node?.status === 'VERIFIED' && Array.isArray(node.evidenceRefs) && node.evidenceRefs.length ? 0 :
  node?.status === 'FAILED' || node?.failure ? 1 :
  ['RUNNING', 'READY', 'PENDING', 'BLOCKED', 'DISPATCHED'].includes(node?.status) ? 2 :
  node?.status === 'VERIFIED' ? 3 : 4;
// Missing or invalid timing is unknown, not evidence that the executor just queued.
export function projectPickupTiming(pickup) {
  return { ageSeconds: Number.isSafeInteger(pickup?.ageSeconds) && pickup.ageSeconds >= 0 ? pickup.ageSeconds : null,
    stale: typeof pickup?.stale === 'boolean' ? pickup.stale : null };
}
export function boundPlanResponse(body, maxBytes = MAX_RESPONSE_BYTES) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.plans)) return null;
  const originalBytes = planBytes(body);
  if (originalBytes <= maxBytes) return body;
  // Truncation must never cut the active mission: unsettled plans first.
  const settled = new Set(['VERIFIED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED']);
  body = { ...body, plans: [...body.plans].sort((a, b) => Number(settled.has(a?.status)) - Number(settled.has(b?.status))) };
  const summarize = (plansShown, nodesShown, textScale) => ({
    success: body.success !== false,
    truncated: true,
    truncation: { reason: 'LOCAL_RESPONSE_TOO_LARGE', originalBytes, maxBytes,
      plansTotal: body.plans.length, plansShown: Math.min(plansShown, body.plans.length) },
    plans: body.plans.slice(0, plansShown).map(plan => {
      const nodes = Array.isArray(plan?.nodes) ? plan.nodes : [];
      const picked = nodes.map((node, index) => ({ node, index }))
        .sort((a, b) => planNodeRank(a.node) - planNodeRank(b.node) || a.index - b.index)
        .slice(0, nodesShown).sort((a, b) => a.index - b.index).map(({ node }) => node);
      return {
        ...(typeof plan?.strategicGoalId === 'string' ? { strategicGoalId: plan.strategicGoalId.slice(0, 160) } : {}),
        id: planText(plan?.id, 160), title: planText(plan?.title, 200 * textScale),
        objective: planText(plan?.objective, 800 * textScale), intuition: planText(plan?.intuition, 300 * textScale),
        intuitionId: planText(plan?.intuitionId, 160), status: planText(plan?.status, 40),
        progress: { done: Number(plan?.progress?.done) || 0, total: Number(plan?.progress?.total) || 0 },
        ...(plan?.admittedAt ? { admittedAt: planText(plan.admittedAt, 40) } : {}),
        ...(plan?.pickup ? { pickup: { state: planText(plan.pickup.state, 40), cause: planText(plan.pickup.cause, 60),
          ...projectPickupTiming(plan.pickup), next: planText(plan.pickup.next, 300 * textScale) } } : {}),
        needsApproval: (Array.isArray(plan?.needsApproval) ? plan.needsApproval : []).slice(0, 10)
          .map(n => ({ kind: planText(n?.kind, 40), label: planText(n?.label, 200 * textScale), text: planText(n?.text, 200 * textScale) })),
        nodes: picked.map(node => ({
          key: planText(node?.key, 120), title: planText(node?.title, 200 * textScale),
          objective: planText(node?.objective, 300 * textScale), status: planText(node?.status, 40),
          statusText: planText(node?.statusText, 60),
          dependencies: (Array.isArray(node?.dependencies) ? node.dependencies : []).slice(0, 20).map(d => planText(d, 120)),
          missionId: planText(node?.missionId, 160), failure: planText(node?.failure, 300 * textScale), blocker: planText(node?.blocker, 160),
          evidenceRefs: (Array.isArray(node?.evidenceRefs) ? node.evidenceRefs : []).slice(0, 5).map(r => planText(r, 160)),
          updatedAt: node?.updatedAt ?? null, needs: [], comments: [],
        })),
        nodesNotShown: nodes.length - picked.length,
        changes: [], comments: [], abilities: null, truncated: true,
      };
    }),
  });
  // Keep every goal id if at all possible: shrink steps and text before dropping a goal.
  for (const [plansShown, nodesShown, textScale] of [
    [10, 60, 1], [10, 40, 1], [10, 20, 1], [10, 40, 0.5], [10, 20, 0.5], [10, 10, 0.5], [10, 10, 0.25], [10, 5, 0.25], [10, 2, 0.25],
    [5, 5, 0.25], [3, 5, 0.25], [1, 5, 0.25], [1, 1, 0.1],
  ]) {
    const summary = summarize(plansShown, nodesShown, textScale);
    if (planBytes(summary) <= maxBytes) return summary;
  }
  return null;
}
const ID = /^[A-Za-z0-9_-]{8,100}$/;
const DEVICE = /^[A-Za-z0-9_-]{8,100}$/;
const utf8 = new TextEncoder();
const wireBytes = value => utf8.encode(JSON.stringify(value)).byteLength;

// Explicit API delegation; do not forward arbitrary /api, Git or model credentials. No route here is a free shell.
const READS = new Set([
  '/api/runtime/identity', // bounded read-only self-report; never an authorization grant
  '/api/aura/plan',
  '/api/aura/workbench/local-memory',
  '/api/aura/chat/session',
  '/api/aura/workbench/approvals',
  '/api/aura/workbench/link/connections', // MCP connections the operator shares on this computer
  '/api/aura/workbench/health', // read-only Computer Health report
  '/api/aura/work/screen', // the work window's latest rows; the computer then sends new ones for a short while
  '/api/aura/workbench/link/overview', // bounded: live missions, what the team does, money in the last 30 days
]);
const WRITES = new Set([
  '/api/aura/chat',
  '/api/aura/call/offer', // phone starts an Aura call; the answer carries only a WebRTC description
  '/api/aura/call/end',
  '/api/aura/workbench/start-goal',
  '/api/aura/workbench/link/review-goal',
  '/api/aura/plan/comments',
  '/api/aura/workbench/link/connections/tools', // list the tools of a shared connection
  '/api/aura/workbench/link/connections/call', // read-only tools of a shared connection
  '/api/aura/workbench/link/connections/change', // any tool of a connection with full access
  '/api/aura/workbench/link/memory/read', // shared notes of the account's chats, kept on the computer
  '/api/aura/workbench/link/memory/write',
  '/api/aura/workbench/link/plan-comment', // a chat's comment on a step of the plan
  '/api/aura/workbench/link/workspace/read', // a file or folder of the workspace; secrets and .git are refused
  '/api/aura/workbench/link/workspace/write', // queues a file change; only approval on the computer writes it
  '/api/aura/workbench/link/workspace/search', // plain-text search in workspace files
  '/api/aura/workbench/link/workspace/edit', // queues one exact replacement; approval writes it
  '/api/aura/workbench/link/workspace/status', // what became of a queued change or command
  '/api/aura/workbench/link/workspace/processes', // processes with RAM per process; protected ones are marked
  '/api/aura/workbench/link/workspace/kill-process', // stop one process inside the mandate; protected ones always refused
  '/api/aura/workbench/link/live', // read only: load, what was done, the assistants' talk, and the screen when switched on
  '/api/aura/workbench/health/suggest', // queues a suggestion; only a click on the computer runs it
  '/api/aura/workbench/link/workspace/activate', // activate local JACO inside mandate; receipt AKTIVERAD or exact error
  '/api/aura/workbench/link/workspace/command', // one named command inside mandate; no shell, no free text
  '/api/aura/workbench/link/workspace/exec', // free-text shell, Python or Node under standing access or a "shell" mandate
  '/api/aura/workbench/link/workspace/eyes-hands', // JACO Witness/HandsOff/Nova unified status
  '/api/aura/workbench/link/workspace/screen-see', // numbered elements of one window, plus an image when the operator allows it
  '/api/aura/workbench/link/workspace/screen-act', // one action on a numbered element, in turn, through the verified desktop executor
  '/api/aura/workbench/link/update', // update check/status/install; install is signed-only and always receipts
  '/api/aura/workbench/link/develop/start', // tool workshop job on this computer; needs "act" access, one job at a time
  '/api/aura/workbench/link/develop/test', // test a chat's module against a task's hidden review in the sandbox
  '/api/aura/workbench/link/develop/status', // a job's state and result, or the task catalog and recent jobs
  '/api/aura/workbench/link/develop/next', // take the Gameboard's next open workshop role (tests, code or debug) with a lease
  '/api/aura/workbench/link/develop/submit', // hand in the work for a held role, or give the role back
]);
const MISSION = /^\/api\/aura\/workbench\/missions\/([A-Za-z0-9_.:-]{1,120})\/(cancel|steer|pause|resume)$/;
const APPROVAL = /^\/api\/aura\/workbench\/approvals\/([A-Za-z0-9_.:-]{1,120})\/decision$/;

export function permittedRemoteCall(method, path) {
  if (typeof path !== 'string' || path.length > 220 ||
      path.includes('?') || path.includes('#') || path.includes('%') ||
      path.includes('//') || path.includes('\\')) return false;
  if (method === 'GET') return READS.has(path);
  if (method !== 'POST') return false;
  return WRITES.has(path) || MISSION.test(path) || APPROVAL.test(path);
}
export function validateRemoteCall(value) {
  if (!value || value.type !== 'rpc' || (typeof value.id !== 'string' || !ID.test(value.id)) ||
      !['GET','POST'].includes(value.method) || !permittedRemoteCall(value.method, value.path) ||
      (value.target !== undefined && (typeof value.target !== 'string' || !DEVICE.test(value.target))) ||
      (value.method === 'GET' && value.body !== undefined)) {
    return { ok: false, error: 'REMOTE_CALL_NOT_PERMITTED' };
  }
  try {
    if (wireBytes(value) > MAX_REQUEST_BYTES) return {ok:false,error:'REMOTE_CALL_TOO_LARGE'};
  } catch {return {ok:false,error:'REMOTE_CALL_INVALID'};}
  if (value.method === 'POST' && (!value.body || typeof value.body !== 'object' ||
      Array.isArray(value.body))) return {ok:false,error:'REMOTE_BODY_REQUIRED'};
  return {ok:true,method:value.method,path:value.path,id:value.id,body:value.body||null,target:value.target||null};
}
// While a chat turn runs, the computer may say which tools it has used. Names and outcomes only, never arguments or text.
const STEP_NAME = /^[A-Za-z0-9_.:-]{1,60}$/, STEP_STATES = new Set(['running', 'ok', 'failed', 'unknown']);
export function validateHostProgress(value) {
  if (!value || value.type !== 'rpc_progress' || !ID.test(String(value.id || '')) || !Array.isArray(value.steps) || value.steps.length > 40) return null;
  if (!value.steps.every(s => s && STEP_NAME.test(String(s.name || '')) && STEP_STATES.has(s.state))) return null;
  return { type: 'rpc_progress', id: value.id, steps: value.steps.map(({ name, state }) => ({ name, state })) };
}
// The steps of Aura's missions, for the account's own open pages. Every field is bounded; anything else is dropped.
const WORK_KINDS = { start: null, result: ['verified', 'unverified', 'failed', 'unknown'], answer: null, check: ['verified', 'unverified'], stopped: null };
const WORK_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
export function validateHostWork(value) {
  if (!value || value.type !== 'work' || !Array.isArray(value.items) || !value.items.length || value.items.length > 20) return null;
  const items = [];
  for (const i of value.items) {
    if (!i || !Object.hasOwn(WORK_KINDS, i.kind) || !WORK_ID.test(String(i.mission || ''))) return null;
    const states = WORK_KINDS[i.kind], tool = ['start', 'result'].includes(i.kind);
    if ((states && !states.includes(i.state)) || (tool && !STEP_NAME.test(String(i.tool || '')))) return null;
    items.push({ kind: i.kind, mission: i.mission, ...(WORK_ID.test(String(i.graph || '')) ? { graph: i.graph } : {}), ...(tool ? { tool: i.tool } : {}), ...(states ? { state: i.state } : {}),
      ...(typeof i.target === 'string' && i.target ? { target: i.target.slice(0, 160) } : {}), ...(typeof i.say === 'string' && i.say ? { say: i.say.slice(0, i.kind === 'answer' ? 3000 : 400) } : {}),
      ...(Number.isInteger(i.exitCode) ? { exitCode: i.exitCode } : {}) });
  }
  return { type: 'work', items };
}
// New rows of the work window, for the account's own open pages. Plain text only: control characters are refused.
const SCREEN_KINDS = new Set(['note', 'say', 'cmd', 'out', 'ok', 'warn', 'bad']);
export function validateHostScreen(value) {
  if (!value || value.type !== 'screen' || !Array.isArray(value.rows) || !value.rows.length || value.rows.length > 60) return null;
  const rows = [];
  for (const r of value.rows) {
    if (!r || !Number.isSafeInteger(r.n) || r.n < 0 || !SCREEN_KINDS.has(r.k) || typeof r.t !== 'string' || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(r.t + (r.p ?? ''))) return null;
    rows.push({ n: r.n, k: r.k, ...(typeof r.p === 'string' ? { p: r.p.slice(0, 40) } : {}), t: r.t.slice(0, 1300), ...(r.end === true ? { end: true } : {}) });
  }
  return { type: 'screen', rows };
}
export function validateHostResponse(value) {
  try {
    return Boolean(value && value.type === 'rpc_result' &&
      typeof value.id === 'string' && ID.test(value.id) &&
      Number.isInteger(value.status) && value.status >= 100 && value.status <= 599 &&
      wireBytes(value) <= MAX_MESSAGE_BYTES);
  } catch {return false;}
}

// Requests for the user's ChatGPT attention are bounded *events*, not model
// prompts, mission dispatches or an API key. A verified and subscribed MCP
// client is required before an event can actually activate ChatGPT Work.
export const AURA_CALL_REASONS = Object.freeze([
  'MISSION_BLOCKED', 'REVIEW_REQUIRED', 'VERIFICATION_REQUIRED', 'RUNTIME_UNHEALTHY',
]);
const CALL_REASONS = new Set(AURA_CALL_REASONS);
export function validateAuraCallRequest(value) {
  if(!value || typeof value!=='object' || Array.isArray(value) ||
    Object.keys(value).some(k=>!['type','eventId','missionId','reason'].includes(k)) ||
    value.type!=='aura_call_requested' || (typeof value.eventId!=='string' || !ID.test(value.eventId)) ||
    typeof value.missionId!=='string' ||
    !/^[A-Za-z0-9_.:-]{1,120}$/.test(value.missionId) ||
    !CALL_REASONS.has(value.reason)) return {ok:false,error:'AURA_CALL_INVALID'};
  return {ok:true,eventId:value.eventId,missionId:value.missionId,reason:value.reason};
}

// Distinct account-room -> authenticated host message; not part of the RPC allowlist.
// Receipt acknowledges pending metadata only, never a screen authorization or local action.
const OWNER_SCREEN_REVISION=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const OWNER_SCREEN_DEVICE=/^[A-Za-z0-9_-]{18,28}$/;
const OWNER_SCREEN_HOLDER=/^[a-f0-9]{32}$/;
const ownerScreenKeys=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const OWNER_TASK_ACTIONS=new Set(['click','type','toggle','select','scroll_up','scroll_down']);
export const ownerTaskScope=scope=>scope==='task'||scope==='task-image';
export const ownerImageScope=scope=>scope==='read-image'||scope==='task-image';
export function validateOwnerScreenTask(v){
  if(!ownerScreenKeys(v,['actions','actionLimit','allowNavigation'])||!Array.isArray(v.actions)||!v.actions.length||
    v.actions.length>OWNER_TASK_ACTIONS.size||new Set(v.actions).size!==v.actions.length||v.actions.some(a=>!OWNER_TASK_ACTIONS.has(a))||
    !Number.isSafeInteger(v.actionLimit)||v.actionLimit<1||v.actionLimit>32||typeof v.allowNavigation!=='boolean')return null;
  return {actions:[...v.actions],actionLimit:v.actionLimit,allowNavigation:v.allowNavigation};
}
// Explicit owner tasks may use the existing MCP session ceiling. Legacy requests keep their deadline.
export const OWNER_TASK_SESSION_MS=60*60*1000;
export const validOwnerDuration=(scope,ms)=>ms===900000||(ownerTaskScope(scope)&&ms===OWNER_TASK_SESSION_MS);
export function validateOwnerScreenIntent(v, now=Date.now()) {
  const task=ownerTaskScope(v?.scope)?validateOwnerScreenTask(v?.task):null;
  if(!ownerScreenKeys(v,['type','revision','deviceId','holder','scope','issuedAtMs','expiresAtMs',...(ownerTaskScope(v?.scope)?['task']:[])])||v.type!=='owner_screen_intent'||
    typeof v.revision!=='string'||!OWNER_SCREEN_REVISION.test(v.revision)||typeof v.deviceId!=='string'||!OWNER_SCREEN_DEVICE.test(v.deviceId)||
    typeof v.holder!=='string'||!OWNER_SCREEN_HOLDER.test(v.holder)||!['read','read-image','task','task-image'].includes(v.scope)||(ownerTaskScope(v.scope)&&!task)||
    !Number.isSafeInteger(v.issuedAtMs)||!Number.isSafeInteger(v.expiresAtMs)||v.issuedAtMs>now||
    v.expiresAtMs<=now||!validOwnerDuration(v.scope,v.expiresAtMs-v.issuedAtMs))return null;
  return {type:v.type,revision:v.revision,deviceId:v.deviceId,holder:v.holder,scope:v.scope,issuedAtMs:v.issuedAtMs,expiresAtMs:v.expiresAtMs,...(task?{task}:{})};
}
export function validateOwnerScreenIntentAck(v) {
  if(!ownerScreenKeys(v,['type','revision','deviceId','state'])||v.type!=='owner_screen_intent_ack'||
    typeof v.revision!=='string'||!OWNER_SCREEN_REVISION.test(v.revision)||typeof v.deviceId!=='string'||!OWNER_SCREEN_DEVICE.test(v.deviceId)||
    v.state!=='HOST_RECEIVED_PENDING_UI')return null;
  return {revision:v.revision,deviceId:v.deviceId};
}
export function validateOwnerScreenIntentRevoke(v, now=Date.now()) {
  if(!ownerScreenKeys(v,['type','revision','deviceId','expiresAtMs'])||v.type!=='owner_screen_intent_revoke'||
    typeof v.revision!=='string'||!OWNER_SCREEN_REVISION.test(v.revision)||typeof v.deviceId!=='string'||!OWNER_SCREEN_DEVICE.test(v.deviceId)||
    !Number.isSafeInteger(v.expiresAtMs)||v.expiresAtMs<=now||v.expiresAtMs>now+OWNER_TASK_SESSION_MS)return null;
  return {revision:v.revision,deviceId:v.deviceId,expiresAtMs:v.expiresAtMs};
}

// Candidate tokens are one-time, short lived and never expose OS handles or UIA trees.
const OWNER_SCREEN_TOKEN=/^[a-f0-9]{32}$/;
const ownerScreenLabel=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const ownerScreenRef=v=>typeof v.revision==='string'&&OWNER_SCREEN_REVISION.test(v.revision)&&typeof v.deviceId==='string'&&OWNER_SCREEN_DEVICE.test(v.deviceId);
export function validateOwnerScreenCandidates(v,now=Date.now()){
  if(!ownerScreenKeys(v,['type','revision','deviceId','expiresAtMs','candidates'])||v.type!=='owner_screen_candidates'||!ownerScreenRef(v)||
    !Number.isSafeInteger(v.expiresAtMs)||v.expiresAtMs<=now||v.expiresAtMs>now+60000||!Array.isArray(v.candidates)||v.candidates.length>8)return null;
  const tokens=new Set();
  for(const c of v.candidates){
    if(!ownerScreenKeys(c,['token','label','process'])||typeof c.token!=='string'||!OWNER_SCREEN_TOKEN.test(c.token)||tokens.has(c.token)||
      !ownerScreenLabel(c.label,300)||!ownerScreenLabel(c.process,120))return null;
    tokens.add(c.token);
  }
  return {revision:v.revision,deviceId:v.deviceId,expiresAtMs:v.expiresAtMs,candidates:v.candidates.map(c=>({token:c.token,label:c.label,process:c.process}))};
}
export function validateOwnerScreenSelection(v,now=Date.now()){
  if(!ownerScreenKeys(v,['type','revision','deviceId','token','expiresAtMs'])||v.type!=='owner_screen_select'||!ownerScreenRef(v)||
    typeof v.token!=='string'||!OWNER_SCREEN_TOKEN.test(v.token)||!Number.isSafeInteger(v.expiresAtMs)||v.expiresAtMs<=now||v.expiresAtMs>now+60000)return null;
  return {revision:v.revision,deviceId:v.deviceId,token:v.token,expiresAtMs:v.expiresAtMs};
}
export function validateOwnerScreenSelectionAck(v){
  if(!ownerScreenKeys(v,['type','revision','deviceId','state'])||v.type!=='owner_screen_selection_ack'||!ownerScreenRef(v)||!['HOST_SCOPE_SELECTED','HOST_SELECTION_REFUSED'].includes(v.state))return null;
  return {revision:v.revision,deviceId:v.deviceId,state:v.state};
}

// Distinct, private owner-selected view requests. Not a generic phone RPC route.
const ownerScreenCallId=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
export function validateOwnerScreenReadRequest(v){
  if(!ownerScreenKeys(v,['type','id','deviceId','image'])||v.type!=='owner_screen_read'||!ownerScreenCallId(v.id)||
    typeof v.deviceId!=='string'||!OWNER_SCREEN_DEVICE.test(v.deviceId)||typeof v.image!=='boolean')return null;
  return {id:v.id,deviceId:v.deviceId,image:v.image};
}
export function validateOwnerScreenReadDispatch(v){
  if(!ownerScreenKeys(v,['type','id','revision','deviceId','holder','image'])||v.type!=='owner_screen_read_dispatch'||!ownerScreenCallId(v.id)||!ownerScreenRef(v)||
    typeof v.holder!=='string'||!OWNER_SCREEN_HOLDER.test(v.holder)||typeof v.image!=='boolean')return null;
  return {id:v.id,revision:v.revision,deviceId:v.deviceId,holder:v.holder,image:v.image};
}

function ownerScreenActionFields(v){
  return typeof v.viewId==='string'&&/^view-[a-f0-9-]{12}$/.test(v.viewId)&&Number.isSafeInteger(v.element)&&v.element>=1&&v.element<=999&&
    OWNER_TASK_ACTIONS.has(v.action)&&typeof v.done==='boolean'&&(v.action==='type'?typeof v.text==='string'&&v.text.length>0&&v.text.length<=2000:!Object.hasOwn(v,'text'));
}
export function validateOwnerScreenActionRequest(v){
  if(!ownerScreenKeys(v,['type','id','deviceId','image','viewId','element','action','done',...(v?.action==='type'?['text']:[])])||
    v.type!=='owner_screen_task_action'||!ownerScreenCallId(v.id)||typeof v.deviceId!=='string'||!OWNER_SCREEN_DEVICE.test(v.deviceId)||
    typeof v.image!=='boolean'||!ownerScreenActionFields(v))return null;
  return {id:v.id,deviceId:v.deviceId,image:v.image,viewId:v.viewId,element:v.element,action:v.action,done:v.done,...(v.action==='type'?{text:v.text}:{})};
}
export function validateOwnerScreenActionDispatch(v){
  if(!ownerScreenKeys(v,['type','id','revision','deviceId','holder','image','viewId','element','action','done',...(v?.action==='type'?['text']:[])])||
    v.type!=='owner_screen_task_dispatch'||!ownerScreenCallId(v.id)||!ownerScreenRef(v)||typeof v.holder!=='string'||!OWNER_SCREEN_HOLDER.test(v.holder)||
    typeof v.image!=='boolean'||!ownerScreenActionFields(v))return null;
  return {id:v.id,revision:v.revision,deviceId:v.deviceId,holder:v.holder,image:v.image,viewId:v.viewId,element:v.element,action:v.action,done:v.done,...(v.action==='type'?{text:v.text}:{})};
}
