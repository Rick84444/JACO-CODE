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
export const REMOTE_COMMAND_RETIRED_MESSAGE = 'Commands cannot be submitted from chat. Nothing was queued or run. Use the local JACO Terminal manually.';
export const MAX_REQUEST_BYTES = 48 * 1024;
export const MAX_MESSAGE_BYTES = 320 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;
const ID = /^[A-Za-z0-9_-]{8,100}$/;
const DEVICE = /^[A-Za-z0-9_-]{8,100}$/;

// Explicit API delegation; do not forward arbitrary /api, Git or model credentials. No route here is a free shell.
const READS = new Set([
  '/api/runtime/identity', // bounded read-only self-report; never an authorization grant
  '/api/aura/plan',
  '/api/aura/workbench/local-memory',
  '/api/aura/chat/session',
  '/api/aura/workbench/approvals',
  '/api/aura/workbench/link/connections', // MCP connections the operator shares on this computer
  '/api/aura/workbench/health', // read-only Computer Health report
]);
const WRITES = new Set([
  '/api/aura/chat',
  '/api/aura/call/offer', // phone starts an Aura call; the answer carries only a WebRTC description
  '/api/aura/call/end',
  '/api/aura/workbench/start-goal',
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
  '/api/aura/workbench/health/suggest', // queues a suggestion; only a click on the computer runs it
  '/api/aura/workbench/link/workspace/activate', // activate local JACO inside mandate; receipt AKTIVERAD or exact error
  '/api/aura/workbench/link/workspace/command', // one named command inside mandate; no shell, no free text
  '/api/aura/workbench/link/workspace/eyes-hands', // LaserVision/HandsOff/Nova unified status
  '/api/aura/workbench/link/update', // update check/status/install; install is signed-only and always receipts
]);
const MISSION = /^\/api\/aura\/workbench\/missions\/([A-Za-z0-9_.:-]{1,120})\/(cancel|steer)$/;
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
  if (!value || value.type !== 'rpc' || !ID.test(String(value.id || '')) ||
      !['GET','POST'].includes(value.method) || !permittedRemoteCall(value.method, value.path) ||
      (value.target !== undefined && !DEVICE.test(String(value.target))) ||
      (value.method === 'GET' && value.body !== undefined)) {
    return { ok: false, error: 'REMOTE_CALL_NOT_PERMITTED' };
  }
  try {
    if (JSON.stringify(value).length > MAX_REQUEST_BYTES) return {ok:false,error:'REMOTE_CALL_TOO_LARGE'};
  } catch {return {ok:false,error:'REMOTE_CALL_INVALID'};}
  if (value.method === 'POST' && (!value.body || typeof value.body !== 'object' ||
      Array.isArray(value.body))) return {ok:false,error:'REMOTE_BODY_REQUIRED'};
  return {ok:true,method:value.method,path:value.path,id:value.id,body:value.body||null,target:value.target||null};
}
export function validateHostResponse(value) {
  return Boolean(value && value.type === 'rpc_result' &&
    ID.test(String(value.id || '')) &&
    Number.isInteger(value.status) && value.status >= 100 && value.status <= 599 &&
    JSON.stringify(value).length <= MAX_MESSAGE_BYTES);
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
    value.type!=='aura_call_requested' || !ID.test(String(value.eventId||'')) ||
    typeof value.missionId!=='string' ||
    !/^[A-Za-z0-9_.:-]{1,120}$/.test(value.missionId) ||
    !CALL_REASONS.has(value.reason)) return {ok:false,error:'AURA_CALL_INVALID'};
  return {ok:true,eventId:value.eventId,missionId:value.missionId,reason:value.reason};
}
