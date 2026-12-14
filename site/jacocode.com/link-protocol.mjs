// JACO-LINK/1: shared transport contract. This is a *remote operator* interface,
// not a second agent, shell, file editor or new mission owner.
import { NATIVE_NODE_PATH, NATIVE_GIT_PATH, isNativeReadPath } from './local-native-read.mjs';
export const LINK_PROTOCOL = 'JACO-LINK/1';
export const MAX_REQUEST_BYTES = 48 * 1024;
export const MAX_MESSAGE_BYTES = 320 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;
const ID = /^[A-Za-z0-9_-]{8,100}$/;
const DEVICE = /^[A-Za-z0-9_-]{8,100}$/;

// Explicit API delegation; do not forward arbitrary /api, shell, Git or model credentials.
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
  NATIVE_GIT_PATH,
  NATIVE_NODE_PATH, // typed read carried in a POST; assistant scope and device enforced separately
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
  '/api/aura/workbench/health/suggest', // queues a suggestion; only a click on the computer runs it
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
  if (isNativeReadPath(value.path) &&
      (typeof value.target !== 'string' || Object.keys(value.body).length !== 0))
    return {ok:false,error:'REMOTE_CALL_NOT_PERMITTED'};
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
