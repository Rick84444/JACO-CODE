// Private reviewer-preview admission policy. No caller-supplied settings or fallback.
// This is an additional catalog gate, never a replacement for OAuth or local grants.
// Integration must evaluate again immediately before dispatch and must bind the target.
const MAX_DURATION_MS = 60 * 60 * 1000;
const SCOPES = Object.freeze({
  jaco_identity: 'jaco.read',
  jaco_submit_goal: 'jaco.goal',
  jaco_processes: 'jaco.tools',
  jaco_activate: 'jaco.write',
  jaco_command: 'jaco.write',
  jaco_suggest_health_action: 'jaco.memory',
  jaco_connections: 'jaco.tools',
  jaco_use_connection: 'jaco.tools',
  jaco_change_connection: 'jaco.write',
  jaco_edit_file: 'jaco.write',
  jaco_update_status: 'jaco.read',
  jaco_context: 'jaco.read',
  jaco_search_files: 'jaco.tools',
  jaco_action_status: 'jaco.tools',
  jaco_see: 'jaco.tools',
  jaco_act: 'jaco.write',
  jaco_develop_status: 'jaco.read',
  jaco_develop_test: 'jaco.write',
  jaco_develop_start: 'jaco.goal',
  jaco_develop_next: 'jaco.write',
  jaco_develop_submit: 'jaco.write',
});
export const REVIEWER_CONNECTION_TOOLS = Object.freeze(['jaco_use_connection','jaco_change_connection']);
export const REVIEWER_ASSIGNMENT_TOOLS = Object.freeze(['jaco_develop_start','jaco_develop_next','jaco_develop_submit']);
export const REVIEWER_PREVIEW_TOOLS = Object.freeze(Object.keys(SCOPES));
const KEYS = ['subject', 'deviceId', 'issuedAtMs', 'expiresAtMs', 'tools'];
const subjectPattern = /^[A-Za-z0-9_-]{1,160}$/;
const devicePattern = /^[A-Za-z0-9_-]{18,28}$/;
const connectionPattern = /^[a-z][a-z0-9-]{1,40}$/;
const toolPattern = /^[A-Za-z0-9_.-]{1,128}$/;
const toolList = value => Array.isArray(value) && value.length <= 16 && value.every(n => typeof n === 'string' && toolPattern.test(n)) && new Set(value).size === value.length;
function connectionScope(value, tools) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3 ||
      !Object.hasOwn(value,'connection') || !Object.hasOwn(value,'readTools') || !Object.hasOwn(value,'changeTools') ||
      typeof value.connection !== 'string' || !connectionPattern.test(value.connection) ||
      !toolList(value.readTools) || !toolList(value.changeTools) ||
      value.readTools.some(name => value.changeTools.includes(name)) ||
      tools.includes('jaco_use_connection') !== (value.readTools.length > 0) ||
      tools.includes('jaco_change_connection') !== (value.changeTools.length > 0)) return null;
  return Object.freeze({connection:value.connection,readTools:Object.freeze([...value.readTools]),changeTools:Object.freeze([...value.changeTools])});
}
export function reviewerConnectionAllows(config,name,args) {
  if (!REVIEWER_CONNECTION_TOOLS.includes(name)) return true;
  const scope=config?.connectionReview;
  return Boolean(scope && args?.connection === scope.connection &&
    (name==='jaco_use_connection'?scope.readTools:scope.changeTools).includes(args?.tool));
}

/** Parse trusted server configuration. Any malformed/unknown setting closes the entire preview. */
export function parseReviewerPreview(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  let v;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      Object.keys(v).some(k => !KEYS.includes(k) && k !== 'connectionReview') || !KEYS.every(k => Object.hasOwn(v, k))) return null;
  if (typeof v.subject !== 'string' || !subjectPattern.test(v.subject) ||
      typeof v.deviceId !== 'string' || !devicePattern.test(v.deviceId) ||
      !Number.isSafeInteger(v.issuedAtMs) || !Number.isSafeInteger(v.expiresAtMs) ||
      v.issuedAtMs <= 0 || v.expiresAtMs <= v.issuedAtMs ||
      v.expiresAtMs - v.issuedAtMs > MAX_DURATION_MS ||
      !Array.isArray(v.tools) || !v.tools.length ||
      v.tools.length > REVIEWER_PREVIEW_TOOLS.length ||
      !v.tools.every(n => typeof n === 'string' && Object.hasOwn(SCOPES, n)) ||
      new Set(v.tools).size !== v.tools.length) return null;
  const needsConnection=v.tools.some(n=>REVIEWER_CONNECTION_TOOLS.includes(n));
  const scope=needsConnection?connectionScope(v.connectionReview,v.tools):null;
  if (needsConnection ? !scope : Object.hasOwn(v,'connectionReview')) return null;
  return Object.freeze({ ...v, tools: Object.freeze([...v.tools]), ...(scope?{connectionReview:scope}:{}) });
}

/** Cheap preflight before even looking up an account's devices. Token must be verified by OAuth issuer. */
export function reviewerCandidate(config, token, nowMs = Date.now()) {
  return Boolean(config && token && token.exempt === true && token.sub === config.subject &&
    Number.isSafeInteger(nowMs) && Number.isSafeInteger(token.expiresAt) && nowMs < token.expiresAt &&
    nowMs >= config.issuedAtMs && nowMs < config.expiresAtMs);
}
function available(config, token, hosts, workshop, nowMs, connectionFence) {
  if (!reviewerCandidate(config, token, nowMs) || !Array.isArray(hosts) || !Array.isArray(token.scopes)) return [];
  // The explicit paired device must be present and online, not inferred from online count.
  if (!hosts.some(h => h?.deviceId === config.deviceId && h.online === true)) return [];
  return config.tools.filter(name => token.scopes.includes(SCOPES[name]) &&
    (name !== 'jaco_submit_goal' || (workshop?.remoteEnabled===true&&workshop?.modelEnabled===false&&workshop?.goalIntakeFenced===true&&typeof token.grant==='string'&&token.grant.length>0&&token.grant.length<=160)) &&
    (!REVIEWER_CONNECTION_TOOLS.includes(name) || (connectionFence === true && config.connectionReview)) &&
    // Test only when fresh runtime identity proves remote review-only mode;
    // status is intentionally available when the workshop is off.
    (name !== 'jaco_develop_test' || (workshop?.remoteEnabled === true && workshop.modelEnabled === false)) &&
    (!REVIEWER_ASSIGNMENT_TOOLS.includes(name) || (workshop?.remoteEnabled === true && workshop.modelEnabled === false &&
      workshop.assignmentLeaseFenced === true && typeof token.grant === 'string' && token.grant.length > 0 && token.grant.length <= 160)));
}

/** Return only experimental names; callers keep verified core tools separate. */
export function reviewerPreviewCatalog(config, token, hosts, workshop, nowMs = Date.now(), connectionFence = false) {
  return available(config, token, hosts, workshop, nowMs, connectionFence);
}

/** Hidden calls must explicitly address the configured device and pass the same catalog predicate. */
export function reviewerPreviewAllows(config, token, hosts, workshop, name, computer, nowMs = Date.now(), connectionFence = false) {
  return Boolean(config && typeof computer === 'string' && computer === config.deviceId &&
    available(config, token, hosts, workshop, nowMs, connectionFence).includes(name));
}
