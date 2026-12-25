// Private reviewer-preview admission policy. No caller-supplied settings or fallback.
// This is an additional catalog gate, never a replacement for OAuth or local grants.
// Integration must evaluate again immediately before dispatch and must bind the target.
const MAX_DURATION_MS = 60 * 60 * 1000;
const SCOPES = Object.freeze({
  jaco_identity: 'jaco.read',
  jaco_processes: 'jaco.tools',
  jaco_activate: 'jaco.write',
  jaco_command: 'jaco.write',
  jaco_suggest_health_action: 'jaco.memory',
  jaco_connections: 'jaco.tools',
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
export const REVIEWER_ASSIGNMENT_TOOLS = Object.freeze(['jaco_develop_start','jaco_develop_next','jaco_develop_submit']);
export const REVIEWER_PREVIEW_TOOLS = Object.freeze(Object.keys(SCOPES));
const KEYS = ['subject', 'deviceId', 'issuedAtMs', 'expiresAtMs', 'tools'];
const subjectPattern = /^[A-Za-z0-9_-]{1,160}$/;
const devicePattern = /^[A-Za-z0-9_-]{18,28}$/;

/** Parse trusted server configuration. Any malformed/unknown setting closes the entire preview. */
export function parseReviewerPreview(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  let v;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      Object.keys(v).length !== KEYS.length || !KEYS.every(k => Object.hasOwn(v, k))) return null;
  if (typeof v.subject !== 'string' || !subjectPattern.test(v.subject) ||
      typeof v.deviceId !== 'string' || !devicePattern.test(v.deviceId) ||
      !Number.isSafeInteger(v.issuedAtMs) || !Number.isSafeInteger(v.expiresAtMs) ||
      v.issuedAtMs <= 0 || v.expiresAtMs <= v.issuedAtMs ||
      v.expiresAtMs - v.issuedAtMs > MAX_DURATION_MS ||
      !Array.isArray(v.tools) || !v.tools.length ||
      v.tools.length > REVIEWER_PREVIEW_TOOLS.length ||
      !v.tools.every(n => typeof n === 'string' && Object.hasOwn(SCOPES, n)) ||
      new Set(v.tools).size !== v.tools.length) return null;
  return Object.freeze({ ...v, tools: Object.freeze([...v.tools]) });
}

/** Cheap preflight before even looking up an account's devices. Token must be verified by OAuth issuer. */
export function reviewerCandidate(config, token, nowMs = Date.now()) {
  return Boolean(config && token && token.exempt === true && token.sub === config.subject &&
    Number.isSafeInteger(nowMs) && Number.isSafeInteger(token.expiresAt) && nowMs < token.expiresAt &&
    nowMs >= config.issuedAtMs && nowMs < config.expiresAtMs);
}
function available(config, token, hosts, workshop, nowMs) {
  if (!reviewerCandidate(config, token, nowMs) || !Array.isArray(hosts) || !Array.isArray(token.scopes)) return [];
  // The explicit paired device must be present and online, not inferred from online count.
  if (!hosts.some(h => h?.deviceId === config.deviceId && h.online === true)) return [];
  return config.tools.filter(name => token.scopes.includes(SCOPES[name]) &&
    // Test only when fresh runtime identity proves remote review-only mode;
    // status is intentionally available when the workshop is off.
    (name !== 'jaco_develop_test' || (workshop?.remoteEnabled === true && workshop.modelEnabled === false)) &&
    (!REVIEWER_ASSIGNMENT_TOOLS.includes(name) || (workshop?.remoteEnabled === true && workshop.modelEnabled === false &&
      workshop.assignmentLeaseFenced === true && typeof token.grant === 'string' && token.grant.length > 0 && token.grant.length <= 160)));
}

/** Return only experimental names; callers keep verified core tools separate. */
export function reviewerPreviewCatalog(config, token, hosts, workshop, nowMs = Date.now()) {
  return available(config, token, hosts, workshop, nowMs);
}

/** Hidden calls must explicitly address the configured device and pass the same catalog predicate. */
export function reviewerPreviewAllows(config, token, hosts, workshop, name, computer, nowMs = Date.now()) {
  return Boolean(config && typeof computer === 'string' && computer === config.deviceId &&
    available(config, token, hosts, workshop, nowMs).includes(name));
}
