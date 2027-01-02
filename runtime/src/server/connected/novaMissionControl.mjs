import { sanitizePreflightEndpointDiagnostics } from '../../../../agents/lib/coding-preflight-endpoints.mjs';
import { COMMERCIAL_SOURCE, commercialTaskAllowed } from '../autonomy/commercialClock.mjs';
import {actionLeaseMs} from '../../../../agents/lib/web-fetch-policy.mjs';
import { validateToolProposal } from '../../../../agents/lib/tool-proposals.mjs';
import { checkLocalWriteTask } from '../../../../agents/lib/local-write.mjs';
import crypto from 'node:crypto';
import path from 'node:path';
import { CODE_TASKS, assertCodingBudget, contractVerificationStatus, codingExecutionSummary, normalizeCodingContract, validateCodingTask } from '../../../../agents/lib/coding-contract.mjs';
import { BATCHABLE, hashTaskInput } from '../../../../agents/lib/mission-client.mjs';
import { novaTiming } from '../../../../agents/lib/nova-timing.mjs';
import { checkCitations } from '../../../../agents/lib/evidence.mjs';
import { stripEmoji } from '../../../../agents/lib/writing-policy.mjs';
import { outgoingSpendCheck } from './spendGuard.mjs';
import { planMissionTriage, findSimilarMissions } from './missionTriage.mjs';
import { operatorApprovalCheck, categoryOf } from '../../../../agents/lib/operator-action-guard.mjs';
import { standingToolAuthority, STANDING_MANDATE_ID } from '../../../../agents/lib/standing-tool-authority.mjs';
import { findDuplicate } from './missionDedupe.mjs';
import { TASK_FIELDS } from '../../../../agents/lib/task-fields.mjs';
import { validateGithubRepoTask } from '../../../../agents/lib/github-repo.mjs';
import { validateRepoScanTask } from '../../../../agents/lib/repo-scan.mjs';
import { validateMcpCall } from '../../../../agents/lib/mcp-tools.mjs';
import { mayAutoReplayTask } from '../../../../agents/lib/replay-semantics.mjs';
import { isRecoverableToolHealthError } from '../../../../agents/lib/mission-health-policy.mjs';
import { explicitModelPin, assertMissionModelPin } from '../../../../agents/lib/plan-model-authority.mjs';
import { PLANNING_DEFERRAL_CODES, planningRetryDelay } from '../../../../agents/lib/planning-deferral.mjs';
import { CLAIM_RESUME_NOTE } from '../../../../agents/lib/approval-policy.mjs';

// Marks a result whose state changes must commit even though the call itself fails.
class CommittedFailure { constructor(error) { this.error = error; } }
// Operator resume note that also approves one outgoing-spend action for the mission.
export const SPEND_APPROVAL_TAG = /\[approve-spend\]/i;

const iso = () => new Date().toISOString();
const decode = value => JSON.parse(value || 'null');
const TERMINAL = new Set(['DONE', 'CANCELLED']);
// Mission executors: the hub's 'nova' and 'desktop-agentos', or the same kinds on a joined device
// ('nova@laptop', 'desktop-agentos@pc2'). Each executor only claims missions routed to it.
const EXECUTOR = /^(nova|desktop-agentos)(@[a-z0-9][a-z0-9-]{1,39})?$/;
const executorKind = executor => String(executor).split('@')[0];
// Paid orders (sources 'skyfire-order', 'stripe-order', ...) go before other work, oldest first within each
// group (2026-10-04: a Skyfire order waited six hours behind research missions).
// Orders first, then what the operator asked for most recently on the Gameboard, then oldest first.
const QUEUE_ORDER = "CASE WHEN m.source LIKE '%-order' THEN 0 ELSE 1 END, COALESCE(json_extract(m.metadata_json,'$.parent.requestedAt'),0) DESC, m.created_at ASC, m.rowid ASC";
// A pause between two leases of at most this long is the model thinking and counts as work. A longer one is a
// computer that slept, a restart or a parked mission, and does not use the duration budget.
const WORK_GAP_MS = 10 * 60_000;
// Missions that belong to a graph of steps can ask its planner for a new approach.
const isGraphMission = mission => ['seer-mission-graph', 'gameboard'].includes(mission?.source) && Boolean(mission.metadata?.parent?.graphId);
// The arguments of an action, kept on its receipt so the planner sees what it already ran. Long
// strings (file contents, typed text) are replaced by their length.
export function compactTaskInput(data) {
  if (!data || typeof data !== 'object') return undefined;
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    out[key] = typeof value === 'string' && value.length > 300 ? `[${value.length} chars]` : value;
  }
  const json = JSON.stringify(out);
  return json.length > 800 ? { summary: json.slice(0, 800) } : out;
}
const DESKTOP_ACTION_TYPES = new Set(['focus', 'invoke', 'set_value', 'toggle', 'select', 'expand', 'collapse', 'scroll']);
const DESKTOP_SCROLL_AMOUNTS = new Set(['SmallIncrement', 'SmallDecrement', 'LargeIncrement', 'LargeDecrement']);
const DESKTOP_SELECTOR_FIELDS = new Set(['name', 'automationId', 'controlType', 'className', 'index']);
const WINDOWS_WMI_QUERIES = new Set(['system','computer','cpu','memory','disks','network','processes','services']);
const ANDROID_PACKAGE = /^[A-Za-z0-9_.]{3,200}$/;
const ANDROID_SELECTOR_FIELDS = new Set(['view_id','text','content_description','class_name','editable']);
const ANDROID_TARGET_SOURCES = new Set(['accessibility','dom','vision','fusion']);
const ANDROID_DIRECTIONS = new Set(['UP','DOWN','LEFT','RIGHT']);
const ANDROID_SECRET_TEXT = /(?:password|passcode|otp|one[- ]?time|verification code|2fa|mfa|cvv|cvc|pin\b|secret|api[_ -]?key|token)/i;

export { TASK_FIELDS };
const CODING_CONTEXT_TASKS = new Set(['detect-surfaces', 'health-check', 'web-fetch', 'mcp-call', 'skill-load']);
const DEFAULT_TASKS = [
  'detect-surfaces', 'health-check', 'check-revenue',
  'browser-survey-site', 'browser-click', 'browser-type', 'web-fetch',
  'desktop-windows', 'desktop-observe', 'desktop-action', 'desktop-invoke',
  'android-status', 'android-observe', 'android-begin', 'android-target',
  'android-open-app', 'android-tap', 'android-type', 'android-scroll', 'android-back', 'android-home',
  'windows-wmi-read', 'screenshot', 'get-cursor',
  'invoke-worker', 'shell', 'github-create-repo', 'repo-scan', 'mcp-call', 'mcp-write', 'skill-load', 'propose-tool',
  // One file anywhere on this computer: always a one-shot decision for exactly that path and content.
  'local-write',
  // Operating the computer as a user: the operator-action guard asks before anything hard to undo or visible to others.
  'mouse-move', 'mouse-click', 'mouse-scroll', 'key-press', 'type-text',
  'vault-generate-secret', 'vault-get-secret', 'vault-list-secrets', 'secret-store', 'email-inbox',
  ...CODE_TASKS,
];

function validateDesktopSelector(selector) {
  if (!selector || typeof selector !== 'object' || Array.isArray(selector)) throw new Error('INVALID_DESKTOP_SELECTOR');
  const keys = Object.keys(selector);
  if (!keys.length || keys.some(key => !DESKTOP_SELECTOR_FIELDS.has(key))) throw new Error('INVALID_DESKTOP_SELECTOR');
  let identityFields = 0;
  for (const key of ['name', 'automationId', 'controlType', 'className']) {
    if (selector[key] !== undefined) {
      if (typeof selector[key] !== 'string' || !selector[key].trim() || selector[key].length > 512) throw new Error(`INVALID_DESKTOP_SELECTOR:${key}`);
      identityFields++;
    }
  }
  if (selector.index !== undefined && (!Number.isInteger(selector.index) || selector.index < 0 || selector.index > 10000)) {
    throw new Error('INVALID_DESKTOP_SELECTOR:index');
  }
  if (!identityFields && selector.index === undefined) throw new Error('INVALID_DESKTOP_SELECTOR');
}

function validateDesktopAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) throw new Error('INVALID_DESKTOP_ACTION');
  if (!DESKTOP_ACTION_TYPES.has(action.type)) throw new Error('INVALID_DESKTOP_ACTION_TYPE');
  if (action.hwnd !== undefined && (!Number.isSafeInteger(action.hwnd) || action.hwnd <= 0)) throw new Error('INVALID_DESKTOP_HWND');
  validateDesktopSelector(action.selector);
  if (action.type === 'set_value') {
    if (typeof action.text !== 'string' || !action.text.length || action.text.length > 2000) throw new Error('INVALID_DESKTOP_TEXT');
  } else if (action.text !== undefined) {
    throw new Error('DESKTOP_TEXT_NOT_ALLOWED');
  }
  if (action.type === 'scroll') {
    if (action.amount !== undefined && !DESKTOP_SCROLL_AMOUNTS.has(action.amount)) throw new Error('INVALID_DESKTOP_SCROLL_AMOUNT');
  } else if (action.amount !== undefined) {
    throw new Error('DESKTOP_SCROLL_AMOUNT_NOT_ALLOWED');
  }
  if (action.wait_after_ms !== undefined && (!Number.isFinite(action.wait_after_ms) || action.wait_after_ms < 0 || action.wait_after_ms > 5000)) {
    throw new Error('INVALID_DESKTOP_WAIT');
  }
  for (const key of Object.keys(action)) {
    if (!['type', 'hwnd', 'selector', 'text', 'amount', 'wait_after_ms'].includes(key)) throw new Error(`INVALID_DESKTOP_ACTION_FIELD:${key}`);
  }
  return {
    type: action.type,
    ...(action.hwnd !== undefined ? { hwnd: action.hwnd } : {}),
    selector: { ...action.selector },
    ...(action.text !== undefined ? { text: action.text } : {}),
    ...(action.amount !== undefined ? { amount: action.amount } : {}),
    ...(action.wait_after_ms !== undefined ? { wait_after_ms: action.wait_after_ms } : {}),
  };
}

function validateAndroidPackage(value, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new Error('INVALID_ANDROID_PACKAGE');
    return undefined;
  }
  if (typeof value !== 'string' || !ANDROID_PACKAGE.test(value.trim())) throw new Error('INVALID_ANDROID_PACKAGE');
  return value.trim();
}

function validateAndroidSelector(selector, { required = false } = {}) {
  if (selector === undefined || selector === null) {
    if (required) throw new Error('INVALID_ANDROID_SELECTOR');
    return undefined;
  }
  if (!selector || typeof selector !== 'object' || Array.isArray(selector)) throw new Error('INVALID_ANDROID_SELECTOR');
  const keys = Object.keys(selector);
  if (!keys.length || keys.some(key => !ANDROID_SELECTOR_FIELDS.has(key))) throw new Error('INVALID_ANDROID_SELECTOR');
  const out = {};
  for (const key of ['view_id','text','content_description','class_name']) {
    if (selector[key] !== undefined) {
      if (typeof selector[key] !== 'string' || !selector[key].trim() || selector[key].length > 500) throw new Error(`INVALID_ANDROID_SELECTOR:${key}`);
      out[key] = selector[key].trim();
    }
  }
  if (selector.editable !== undefined) out.editable = Boolean(selector.editable);
  if (!Object.keys(out).length) throw new Error('INVALID_ANDROID_SELECTOR');
  return out;
}

function sanitizeAndroidTask(task, data) {
  const common = {};
  const packageName = validateAndroidPackage(data.packageName, { required: task.type === 'android-open-app' });
  if (packageName) common.packageName = packageName;
  if (data.waitAfterMs !== undefined) {
    if (!Number.isFinite(data.waitAfterMs) || data.waitAfterMs < 250 || data.waitAfterMs > 5000) throw new Error('INVALID_ANDROID_WAIT');
    common.waitAfterMs = Math.round(data.waitAfterMs);
  }

  if (task.type === 'android-status') {
    if (Object.keys(data).length) throw new Error('INVALID_ANDROID_STATUS_FIELD');
    return {};
  }
  if (task.type === 'android-observe') {
    for (const key of Object.keys(data)) if (!['packageName'].includes(key)) throw new Error(`INVALID_ANDROID_OBSERVE_FIELD:${key}`);
    return common;
  }
  if (task.type === 'android-begin') {
    for (const key of Object.keys(data)) if (!['intent','expectedNextState'].includes(key)) throw new Error(`INVALID_ANDROID_BEGIN_FIELD:${key}`);
    if (typeof data.intent !== 'string' || !data.intent.trim() || data.intent.length > 1000) throw new Error('INVALID_ANDROID_INTENT');
    const out = { intent: data.intent.trim() };
    if (data.expectedNextState !== undefined) {
      if (typeof data.expectedNextState !== 'string' || !data.expectedNextState.trim() || data.expectedNextState.length > 500) throw new Error('INVALID_ANDROID_EXPECTED_STATE');
      out.expectedNextState = data.expectedNextState.trim();
    }
    return out;
  }
  if (task.type === 'android-target') {
    for (const key of Object.keys(data)) if (!['semanticPurpose','role','text','bbox','confidence','source'].includes(key)) throw new Error(`INVALID_ANDROID_TARGET_FIELD:${key}`);
    if (typeof data.semanticPurpose !== 'string' || !data.semanticPurpose.trim() || data.semanticPurpose.length > 500) throw new Error('INVALID_ANDROID_TARGET_PURPOSE');
    const out = { semanticPurpose: data.semanticPurpose.trim() };
    for (const key of ['role','text']) {
      if (data[key] !== undefined) {
        if (typeof data[key] !== 'string' || !data[key].trim() || data[key].length > 500) throw new Error(`INVALID_ANDROID_TARGET_${key.toUpperCase()}`);
        out[key] = data[key].trim();
      }
    }
    if (data.bbox !== undefined) {
      if (!Array.isArray(data.bbox) || data.bbox.length !== 4 || data.bbox.some(v => !Number.isFinite(v) || Math.abs(v) > 100000)) throw new Error('INVALID_ANDROID_TARGET_BBOX');
      out.bbox = [...data.bbox];
    }
    if (data.confidence !== undefined) {
      if (!Number.isFinite(data.confidence) || data.confidence < 0 || data.confidence > 1) throw new Error('INVALID_ANDROID_TARGET_CONFIDENCE');
      out.confidence = data.confidence;
    }
    if (data.source !== undefined) {
      if (!ANDROID_TARGET_SOURCES.has(data.source)) throw new Error('INVALID_ANDROID_TARGET_SOURCE');
      out.source = data.source;
    }
    return out;
  }

  const selector = validateAndroidSelector(data.selector);
  if (selector) common.selector = selector;
  if (task.type === 'android-open-app') {
    for (const key of Object.keys(data)) if (!['packageName','waitAfterMs'].includes(key)) throw new Error(`INVALID_ANDROID_OPEN_APP_FIELD:${key}`);
    return common;
  }
  if (task.type === 'android-tap') {
    for (const key of Object.keys(data)) if (!['packageName','selector','x','y','waitAfterMs'].includes(key)) throw new Error(`INVALID_ANDROID_TAP_FIELD:${key}`);
    const hasX = data.x !== undefined, hasY = data.y !== undefined;
    if ((hasX || hasY) && !(hasX && hasY && Number.isFinite(data.x) && Number.isFinite(data.y))) throw new Error('INVALID_ANDROID_TAP_COORDINATES');
    if (!selector && !(hasX && hasY)) throw new Error('ANDROID_TAP_TARGET_REQUIRED');
    if (hasX) { common.x = data.x; common.y = data.y; }
    return common;
  }
  if (task.type === 'android-type') {
    for (const key of Object.keys(data)) if (!['packageName','selector','text','waitAfterMs'].includes(key)) throw new Error(`INVALID_ANDROID_TYPE_FIELD:${key}`);
    if (typeof data.text !== 'string' || !data.text.length || data.text.length > 2000) throw new Error('INVALID_ANDROID_TEXT');
    if (ANDROID_SECRET_TEXT.test(data.text) || ANDROID_SECRET_TEXT.test(selector?.text || '') || ANDROID_SECRET_TEXT.test(selector?.content_description || '')) throw new Error('ANDROID_SENSITIVE_TEXT_REQUIRES_HUMAN_ENTRY');
    return { ...common, text: data.text };
  }
  if (task.type === 'android-scroll') {
    for (const key of Object.keys(data)) if (!['packageName','selector','direction','waitAfterMs'].includes(key)) throw new Error(`INVALID_ANDROID_SCROLL_FIELD:${key}`);
    const direction = String(data.direction || '').toUpperCase();
    if (!ANDROID_DIRECTIONS.has(direction)) throw new Error('INVALID_ANDROID_DIRECTION');
    return { ...common, direction };
  }
  if (task.type === 'android-back' || task.type === 'android-home') {
    for (const key of Object.keys(data)) if (!['packageName','waitAfterMs'].includes(key)) throw new Error(`INVALID_ANDROID_NAV_FIELD:${key}`);
    return common;
  }
  throw new Error('INVALID_ANDROID_TASK');
}

export function validateTask(task, allowed) {
  if (!task || !Object.hasOwn(TASK_FIELDS, task.type) || !allowed.includes(task.type)) {
    throw new Error(`TASK_NOT_ALLOWED:${String(task?.type).slice(0, 60)}`);
  }
  const data = task.data || {};
  for (const field of TASK_FIELDS[task.type]) {
    if (data[field] === undefined || data[field] === null || data[field] === '') throw new Error(`TASK_FIELD_REQUIRED:${field}`);
  }
  for (const key of ['x', 'y', 'delta']) {
    if (data[key] !== undefined && (!Number.isFinite(data[key]) || Math.abs(data[key]) > 100000)) throw new Error(`INVALID_COORDINATE:${key}`);
  }
  for (const key of ['name', 'text', 'keys', 'command', 'worker', 'prompt', 'url', 'ref']) {
    if (data[key] !== undefined && (typeof data[key] !== 'string' || data[key].length > 12000)) throw new Error(`INVALID_TASK_FIELD:${key}`);
  }
  if (['browser-survey-site', 'web-fetch'].includes(task.type) && !['http:', 'https:'].includes(new URL(data.url).protocol)) throw new Error('INVALID_URL');
  if (task.type === 'skill-load' && !/^[a-z][a-z0-9-]{1,60}$/.test(String(data.id))) throw new Error('INVALID_SKILL_ID');
  if (task.type === 'local-write') { const w = checkLocalWriteTask(data); return { type: task.type, data: { path: w.path, content: w.content }, ...(task.expectedOutcome ? { expectedOutcome: task.expectedOutcome } : {}) }; }
  if (task.type === 'propose-tool') return { type: task.type, data: validateToolProposal(data), ...(task.expectedOutcome ? { expectedOutcome: task.expectedOutcome } : {}) };
  if (['vault-generate-secret', 'vault-get-secret', 'secret-store'].includes(task.type) && !/^NOVA_[A-Z0-9_]{2,77}$/.test(String(data.key))) throw new Error('INVALID_VAULT_KEY');
  if (task.type === 'secret-store' && !/^\[?secret:[0-9a-f]{12}\]?$/.test(String(data.handle))) throw new Error('INVALID_SECRET_HANDLE');
  if (['mouse-move','mouse-click','mouse-scroll','key-press','type-text'].includes(task.type)) {
    if(!Number.isSafeInteger(data.expectedHwnd)||data.expectedHwnd<=0)throw Error('INVALID_EXPECTED_HWND');
    if(task.type.startsWith('mouse-')&&(!Number.isSafeInteger(data.x)||!Number.isSafeInteger(data.y)))throw Error('INVALID_INPUT_COORDINATES');
    if(data.measureEntropy!==undefined&&(task.type!=='mouse-click'||typeof data.measureEntropy!=='boolean'))throw Error('INVALID_ENTROPY_OPTION');
    if(data.double!==undefined&&typeof data.double!=='boolean')throw Error('INVALID_DOUBLE_CLICK');
  }
  if (data.button && !['left', 'right', 'middle'].includes(data.button)) throw new Error('INVALID_BUTTON');
  if (task.type === 'screenshot') {
    if (data.outFile) throw new Error('SCREENSHOT_PATH_IS_RUNTIME_OWNED');
    for (const key of Object.keys(data)) {
      if (!['hwnd', 'mode', 'maxWidth', 'maxHeight'].includes(key)) throw new Error(`INVALID_SCREENSHOT_FIELD:${key}`);
    }
    if (data.hwnd !== undefined && (!Number.isSafeInteger(data.hwnd) || data.hwnd <= 0)) throw new Error('INVALID_DESKTOP_HWND');
    if (data.mode !== undefined && !['adaptive', 'full'].includes(data.mode)) throw new Error('INVALID_SCREENSHOT_MODE');
    for (const [key, min, max] of [['maxWidth', 320, 1600], ['maxHeight', 180, 1200]]) {
      if (data[key] !== undefined && (!Number.isInteger(data[key]) || data[key] < min || data[key] > max)) {
        throw new Error(`INVALID_SCREENSHOT_${key.toUpperCase()}`);
      }
    }
    return {
      type: task.type,
      data: {
        ...(data.hwnd !== undefined ? { hwnd: data.hwnd } : {}),
        ...(data.mode !== undefined ? { mode: data.mode } : {}),
        ...(data.maxWidth !== undefined ? { maxWidth: data.maxWidth } : {}),
        ...(data.maxHeight !== undefined ? { maxHeight: data.maxHeight } : {}),
      },
      expectedOutcome: String(task.expectedOutcome || '').slice(0, 2000),
    };
  }
  if (task.type === 'desktop-observe' && data.hwnd !== undefined && (!Number.isSafeInteger(data.hwnd) || data.hwnd <= 0)) throw new Error('INVALID_DESKTOP_HWND');
  if (task.type === 'desktop-action') data.action = validateDesktopAction(data.action);
  if (task.type === 'desktop-invoke') {
    if (!Number.isSafeInteger(data.hwnd) || data.hwnd <= 0) throw new Error('INVALID_DESKTOP_HWND');
    validateDesktopSelector(data.selector);
  }
  if (task.type === 'windows-wmi-read') {
    if (typeof data.query !== 'string' || !WINDOWS_WMI_QUERIES.has(data.query)) throw new Error('INVALID_WINDOWS_WMI_QUERY');
    if (data.limit !== undefined && (!Number.isInteger(data.limit) || data.limit < 1 || data.limit > 200)) throw new Error('INVALID_WINDOWS_WMI_LIMIT');
    for (const key of Object.keys(data)) if (!['query','limit'].includes(key)) throw new Error(`INVALID_WINDOWS_WMI_FIELD:${key}`);
  }
  if (task.type.startsWith('android-')) {
    return {
      type: task.type,
      data: sanitizeAndroidTask(task, data),
      expectedOutcome: String(task.expectedOutcome || '').slice(0, 2000),
    };
  }
  // web-fetch is read-only research. Executors run the task returned here, so dropping any
  // method/body/headers a model (or an older executor) supplies keeps it a plain GET.
  if (task.type === 'web-fetch') {
    const expect = data.expect;
    if (expect !== undefined && (!expect || typeof expect !== 'object' || Array.isArray(expect) || Object.keys(expect).some(k => !['status', 'contains'].includes(k)) ||
      (expect.status !== undefined && (!Number.isInteger(expect.status) || expect.status < 100 || expect.status > 599)) ||
      (expect.contains !== undefined && (typeof expect.contains !== 'string' || expect.contains.length > 1000)))) throw new Error('INVALID_WEB_EXPECTATION');
    return { type: task.type, data: { url: data.url, ...(expect ? { expect: { ...expect } } : {}) }, expectedOutcome: String(task.expectedOutcome || '').slice(0, 2000) };
  }
  return { type: task.type, data, expectedOutcome: String(task.expectedOutcome || '').slice(0, 2000) };
}

// Aura owns operator missions in the existing mission-bus database. Its legacy Nova executor leases one turn
// at a time. An interrupted execution is never automatically repeated.
export class NovaMissionControl {
  // capabilities: the operator's switches (capabilityPolicy.mjs). Without it missions keep the narrow legacy scope.
  constructor(bus, { allowedTasks = DEFAULT_TASKS, now = () => Date.now(), knownExecutor = () => true, capabilities = null, modelChoice = () => null } = {}) {
    this.bus = bus;
    this.commercialAuthorization = (_mission, _task = null) => false;
    this.capabilities = capabilities;
    this.knownExecutor = knownExecutor;
    this.modelChoice = modelChoice;
    this.db = bus.db;
    this.now = now;
    // Volatile observation only: after Core restart the actual local executor must report again.
    this.localExecutorObservedAt = null;
    this.allowedTasks = [...new Set(allowedTasks)].filter(t => Object.hasOwn(TASK_FIELDS, t));
    this.db.exec(`CREATE TABLE IF NOT EXISTS nova_sessions (
      mission_id TEXT PRIMARY KEY REFERENCES missions(id), owner TEXT, token TEXT,
      lease_until INTEGER, phase TEXT NOT NULL, active_task_json TEXT,
      observation_json TEXT, receipts_json TEXT NOT NULL DEFAULT '[]',
      turn INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0
    )`);
    // One-time operator approvals for an outgoing-spend action (see spendGuard.mjs).
    this.db.exec(`CREATE TABLE IF NOT EXISTS nova_action_gate (
      mission_id TEXT PRIMARY KEY, task_hash TEXT NOT NULL, reason TEXT NOT NULL,
      requested_at TEXT NOT NULL, approved_at TEXT, note TEXT
    )`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS nova_spend_approvals (
      mission_id TEXT PRIMARY KEY REFERENCES missions(id), approved_at TEXT NOT NULL, note TEXT NOT NULL
    )`);
    // Coding-budget window: a manual operator resume starts a fresh step/duration window, so resuming
    // a budget-exhausted mission does not re-block it on the next planning turn.
    const sessionColumns = new Set(this.db.prepare('PRAGMA table_info(nova_sessions)').all().map(c => c.name));
    if (!sessionColumns.has('budget_turn_base')) this.db.exec('ALTER TABLE nova_sessions ADD COLUMN budget_turn_base INTEGER NOT NULL DEFAULT 0');
    if (!sessionColumns.has('budget_started_at')) this.db.exec('ALTER TABLE nova_sessions ADD COLUMN budget_started_at INTEGER');
    // Working time so far, and when it was last measured. NULL only until the conversion below.
    if (!sessionColumns.has('budget_active_ms')) this.db.exec('ALTER TABLE nova_sessions ADD COLUMN budget_active_ms INTEGER');
    if (!sessionColumns.has('budget_touched_at')) this.db.exec('ALTER TABLE nova_sessions ADD COLUMN budget_touched_at INTEGER');
    // A window that began under the wall-clock rule counted every minute a mission stood parked as work, so a step that
    // waited out a provider outage found its duration budget spent and could never resume (2026-12-29: three bindings
    // parked since 26 Dec). Convert such windows once: work ends at the mission's last planning/action event.
    for (const row of this.db.prepare('SELECT mission_id,budget_started_at FROM nova_sessions WHERE budget_started_at IS NOT NULL AND budget_active_ms IS NULL').all()) {
      const last = this.db.prepare("SELECT MAX(ts) AS ts FROM events WHERE mission_id=? AND type IN ('NOVA_PLANNING_RESULT','NOVA_PLANNING_DEFERRED','NOVA_PREFLIGHT','NOVA_PREFLIGHT_BLOCKED','NOVA_ACTION_STARTED','NOVA_ACTION_RESULT')").get(row.mission_id)?.ts;
      const lastMs = last ? Date.parse(last) : NaN;
      if (!Number.isFinite(lastMs)) continue;
      this.db.prepare('UPDATE nova_sessions SET budget_active_ms=?,budget_touched_at=? WHERE mission_id=? AND budget_active_ms IS NULL')
        .run(Math.max(0, Math.min(lastMs, now()) - row.budget_started_at), lastMs, row.mission_id);
    }
    this.transactionDepth = 0;
    for (const name of ['create','claim','preflight','begin','finish','release','resolve','requestCancel','steer','recoverBlockedHealth','recoverModelSelection','parkBoardModelMismatch','yieldToOperatorGoal','resumePlanningDeferral']) {
      const operation=this[name].bind(this);
      this[name]=(...args)=> {
        if (this.transactionDepth) return operation(...args);
        this.db.exec('BEGIN IMMEDIATE');
        this.transactionDepth++;
        let result;
        try { result=operation(...args);this.db.exec('COMMIT'); }
        catch(error){this.db.exec('ROLLBACK');throw error;}
        finally { this.transactionDepth--; }
        // An operation may persist a state change (e.g. BLOCKED) and still fail the call.
        if (result instanceof CommittedFailure) throw result.error;
        return result;
      };
    }
  }

  observeLocalExecutor(executor) {
    if (executor !== 'nova') throw new Error('LOCAL_EXECUTOR_REQUIRED');
    this.localExecutorObservedAt = this.now();
    return this.localExecutorHealth();
  }

  /** Working time used of the duration budget. */
  workedMs(row, now = this.now()) {
    if (row.budget_started_at == null) return 0;
    if (row.budget_active_ms == null) return Math.max(0, now - row.budget_started_at);
    // Time spent standing back for a newer operator goal is not work.
    if (!row.token && this.planningDeferral(row.mission_id)?.code === 'OPERATOR_GOAL_FIRST') return row.budget_active_ms;
    const until = row.token && row.lease_until ? Math.min(now, row.lease_until) : now;
    const since = Math.max(0, until - (row.budget_touched_at ?? until));
    return row.budget_active_ms + (row.token || since <= WORK_GAP_MS ? since : 0);
  }

  touchBudget(id) {
    const row = this.db.prepare('SELECT * FROM nova_sessions WHERE mission_id=?').get(id);
    if (row?.budget_active_ms != null) this.db.prepare('UPDATE nova_sessions SET budget_active_ms=?,budget_touched_at=? WHERE mission_id=?').run(this.workedMs(row), this.now(), id);
  }

  budgetUsage(row) {
    const used = row.turn - (row.budget_turn_base || 0), now = this.now();
    return { toolCallsUsed: used, stepsUsed: used, failures: row.failures, startedAt: now - this.workedMs(row, now), now };
  }

  localExecutorHealth() {
    const at = this.localExecutorObservedAt;
    const age = at === null ? Infinity : this.now() - at;
    return { schema: 'jaco.nova-executor-health/v1',
      state: age >= 0 && age <= 45_000 ? 'RUNNING' : 'UNVERIFIED',
      observedAt: at === null ? null : new Date(at).toISOString() };
  }

  // Read-only lookup for recovery when the board's first executor_ref was not saved.
  findBoardAssignment(assignmentId, graphId, key) {
    const row = this.db.prepare("SELECT id FROM missions WHERE json_extract(metadata_json,'$.idempotencyKey')=? AND json_extract(metadata_json,'$.parent.graphId')=? AND json_extract(metadata_json,'$.parent.nodeKey')=? LIMIT 1")
      .get('nova:gameboard:'+String(assignmentId), String(graphId), String(key));
    return row?.id || null;
  }

  create({ goal, idempotencyKey, source = 'operator', mandateId = null, contract = null, allowedTasks = null, executor = 'nova',parent=null, projectRoot = null }) {
    if (typeof goal !== 'string' || !goal.trim() || goal.length > 12000) throw new Error('GOAL_REQUIRED');
    // Project mode: the operator's own repository. Nova runs such a mission in a per-mission worktree.
    if (projectRoot != null && (typeof projectRoot !== 'string' || projectRoot.includes('\0') || projectRoot.length > 500 || !path.isAbsolute(projectRoot))) throw new Error('PROJECT_ROOT_INVALID');
    if (projectRoot != null && contract == null) throw new Error('PROJECT_MISSION_REQUIRES_CONTRACT');
    if (typeof idempotencyKey !== 'string' || !idempotencyKey || idempotencyKey.length > 200) throw new Error('IDEMPOTENCY_KEY_REQUIRED');
    if (mandateId !== null && (typeof mandateId !== 'string' || !mandateId.trim() || mandateId.length > 200)) throw new Error('INVALID_MANDATE_ID');
    const normalizedExecutor = String(executor || 'nova');
    if (!EXECUTOR.test(normalizedExecutor)) throw new Error('INVALID_MISSION_EXECUTOR');
    if (!this.knownExecutor(normalizedExecutor)) throw new Error(`UNKNOWN_DEVICE_EXECUTOR:${normalizedExecutor}`);
    if(parent && (!parent.graphId || !parent.nodeKey || typeof parent.mainGoal!=='string' || parent.mainGoal.length>12000))throw new Error('MISSION_PARENT_INVALID');
    if (parent?.strategicBoard && (parent.strategicBoard.schema !== 'jaco.aura-strategic-board/v1'
      || parent.strategicBoard.missionId !== parent.graphId || JSON.stringify(parent.strategicBoard).length > 64000)) throw new Error('MISSION_STRATEGIC_BOARD_INVALID');
    const desktopKind = executorKind(normalizedExecutor) === 'desktop-agentos';
    const codingContract = contract == null ? null : normalizeCodingContract(contract, goal);
    if (codingContract?.workspace_mode === 'directory' && !projectRoot) throw new Error('DIRECTORY_PROJECT_ROOT_REQUIRED');
    // With the operator's switches every task they have not turned off is active from the start, in coding
    // missions too. Only what costs money (repo-scan) and what needs the desktop executor stay explicit.
    const requested = allowedTasks == null && this.capabilities
      ? this.capabilities.enabledTasks(this.allowedTasks).filter(task =>
          (desktopKind || task !== 'windows-wmi-read') && task !== 'repo-scan')
      : allowedTasks == null
      ? this.allowedTasks.filter(task =>
          (desktopKind || task !== 'windows-wmi-read') &&
          // Raw shell is enabled as an available capability but never injected
          // into every mission implicitly. A mission must request it explicitly.
          task !== 'shell' &&
          // A paid repo scan runs only in an order mission that requests it explicitly.
          task !== 'repo-scan' &&
          // A coding mission gets code tools plus read-only context by default. Browser, desktop
          // and Android actuation stayed on the list before, and the planner acted on whatever
          // page happened to be open (observed: a file-write mission clicked GitHub's "Add file").
          (!codingContract || CODE_TASKS.has(task) || CODING_CONTEXT_TASKS.has(task)))
      : [...new Set(Array.isArray(allowedTasks) ? allowedTasks.map(String) : [])];
    if (allowedTasks != null && !codingContract && requested.some(task => CODE_TASKS.has(task))) throw new Error('CODING_CONTRACT_REQUIRED');
    const requestedTasks = codingContract?.workspace_mode === 'directory' ? requested.filter(task => !task.startsWith('git-') && task !== 'repo-service') : codingContract ? requested : requested.filter(task => !CODE_TASKS.has(task));
    if (!requestedTasks.length || requestedTasks.some(task => !this.allowedTasks.includes(task))) throw new Error('INVALID_MISSION_ALLOWED_TASKS');
    if (requestedTasks.includes('windows-wmi-read') && !desktopKind) throw new Error('WINDOWS_WMI_REQUIRES_DESKTOP_AGENTOS');
    // A still-pending operator approval is the same mission, not a new retry.
    // Regular BLOCKED failures can still be resubmitted; only a pending decision
    // is preserved. Project missions require an exact goal, root and contract,
    // never fuzzy dedup across different worktrees or grants.
    const listed = this.bus.listMissions(500);
    const boardAssigned = source === 'gameboard' && Boolean(parent);
    const pendingApproval = boardAssigned ? null : listed.find(item =>
      String(item.status || '').toUpperCase() === 'BLOCKED'
      && (item.metadata?.executor || 'nova') === normalizedExecutor
      && item.goal === goal.trim()
      && (item.metadata?.projectRoot || null) === (projectRoot ? path.resolve(projectRoot) : null)
      && JSON.stringify(item.metadata?.codingContract || null) === JSON.stringify(codingContract)
      && this.pendingOperatorAction(item.id) !== null);
    if (pendingApproval) {
      return { ...this.get(pendingApproval.id), deduplicated: true, awaitingOperator: true };
    }
    const open = listed
      .filter(item => ['ACTIVE', 'AWAITING_VERIFICATION'].includes(String(item.status || '').toUpperCase()))
      .map(item => ({ id: item.id, goal: item.goal, executor: item.metadata?.executor || 'nova' }));
    const duplicate = codingContract || boardAssigned ? null : findDuplicate(goal, normalizedExecutor, open);
    if (duplicate) {
      this.bus.event('MISSION_DEDUPED', { missionId: duplicate.id, payload: { source, similarity: Number(duplicate.score.toFixed(3)), goal: goal.slice(0, 300) } });
      return { ...this.get(duplicate.id), deduplicated: true };
    }
    const modelPin=explicitModelPin(this.modelChoice());
    const mission = this.bus.createMission({
      goal,
      source,
      idempotencyKey: `nova:${idempotencyKey}`,
      metadata: { executor: normalizedExecutor, authority: 'AURA', primaryAgent: 'aura', allowedTasks: requestedTasks, mandateId: mandateId?.trim() || null, codingContract,
        ...(modelPin ? {modelPin} : {}),
        ...(projectRoot ? { projectRoot: path.resolve(projectRoot) } : {}),
        ...(parent ? {parent:{graphId:String(parent.graphId).slice(0,200),nodeKey:String(parent.nodeKey).slice(0,120),mainGoal:parent.mainGoal,dependencies:Array.isArray(parent.dependencies)?parent.dependencies.map(String).slice(0,100):[],
          ...(typeof parent.intuitionId === 'string' ? {intuitionId:parent.intuitionId.slice(0,160)} : {}),
          ...(typeof parent.intuitionStatement === 'string' ? {intuitionStatement:parent.intuitionStatement.slice(0,1500)} : {}),
          ...(Number.isSafeInteger(parent.requestedAt) ? {requestedAt:parent.requestedAt} : {}),
          ...(Array.isArray(parent.dependencyResults) && parent.dependencyResults.length ? {dependencyResults:parent.dependencyResults.slice(0,8).map(d=>({key:String(d?.key||'').slice(0,120),title:String(d?.title||'').slice(0,200),result:String(d?.result||'').slice(0,1500)}))} : {}),
          ...(parent.agent ? {agent:{id:'task:'+JSON.stringify([String(parent.graphId).slice(0,200),String(parent.nodeKey).slice(0,120)]),name:String(parent.agent.name || goal).slice(0,300),parentKey:typeof parent.agent.parentKey === 'string' ? parent.agent.parentKey.slice(0,120) : null,kind:'task-agent'}} : {}),
          ...(parent.strategicBoard ? { strategicBoard: parent.strategicBoard, selectedMove: parent.selectedMove || null } : {}) }} : {}) },
    });
    if (boardAssigned && (mission.metadata?.parent?.graphId !== String(parent.graphId).slice(0,200)
      || mission.metadata?.parent?.nodeKey !== String(parent.nodeKey).slice(0,120))) throw new Error('NOVA_ASSIGNMENT_IDENTITY_MISMATCH');
    this.db.prepare("INSERT OR IGNORE INTO nova_sessions(mission_id,phase) VALUES(?,'READY')").run(mission.id);
    return this.get(mission.id);
  }

  // The 40-entry session window is model/UI context, never the evidence authority.
  // Reuse the existing immutable mission events and merge legacy session-only receipts.
  evidenceReceipts(id, recent = null) {
    const rows = this.db.prepare("SELECT payload_json FROM events WHERE mission_id=? AND type='NOVA_ACTION_RESULT' ORDER BY seq ASC").all(id);
    const receipts = new Map();
    for (const row of rows) {
      const receipt = decode(row.payload_json);
      if (receipt?.actionId) receipts.set(receipt.actionId, receipt);
    }
    const window = recent ?? decode(this.db.prepare('SELECT receipts_json FROM nova_sessions WHERE mission_id=?').get(id)?.receipts_json || '[]');
    for (const receipt of window || []) if (receipt?.actionId && !receipts.has(receipt.actionId)) receipts.set(receipt.actionId, receipt);
    return [...receipts.values()].sort((a,b) => (Number(String(a.actionId).split(':').at(-1)) || 0) - (Number(String(b.actionId).split(':').at(-1)) || 0));
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM nova_sessions WHERE mission_id=?').get(id);
    if (!row) throw new Error('NOVA_MISSION_NOT_FOUND');
    const base = this.bus.getMission(id);
    const receipts = decode(row.receipts_json);
    const contract = base.metadata?.codingContract || null;
    const proof = this.evidenceReceipts(id, receipts);
    const replan = this.bus.lastMissionEvent(id,'NOVA_REPLAN_REQUEST');
    const lastResolution = this.bus.lastMissionEvent(id,'NOVA_OPERATOR_RESOLUTION');
    const lastResult = this.bus.lastMissionEvent(id,'NOVA_ACTION_RESULT');
    const spend = this.bus.lastMissionEvent(id,'NOVA_SPEND_BLOCKED');
    // A planning failure can block before the first tool receipt. Report only
    // the still-current, bounded error code, not an earlier error after recovery.
    let planningBlocker = null;
    if (base.status === 'BLOCKED' && row.phase === 'BLOCKED') {
      const plan = this.bus.lastMissionEvent(id,'NOVA_PLANNING_RESULT');
      const requeued = this.bus.lastMissionEvent(id,'NOVA_MODEL_SELECTION_REQUEUED');
      const latestOther = Math.max(lastResult?.seq || 0, lastResolution?.seq || 0, replan?.seq || 0, spend?.seq || 0, requeued?.seq || 0);
      const code = /^(?:PLANNER_BLOCKED:)?((?:AURA_(?:MISSION_MODEL|MODEL|SELECTED_MODEL)_[A-Z0-9_]+|SIWC_[A-Z0-9_]+|PROVIDER_[A-Z0-9_]+|MODEL_[A-Z0-9_]+))$/.exec(String(plan?.payload?.error || ''))?.[1];
      if (code && plan.seq > latestOther) planningBlocker = { code, at: plan.ts };
    }
    // Why a stopped mission stopped, while nothing newer has happened to it.
    let stopped = null, completion = null;
    if (base.status === 'BLOCKED') {
      const newest = ['NOVA_PREFLIGHT_BLOCKED','NOVA_PLANNING_RESULT','NOVA_ACTION_RESULT'].map(type => this.bus.lastMissionEvent(id, type))
        .filter(e => e?.payload?.error).sort((a, b) => b.seq - a.seq)[0];
      if (newest && newest.seq > (lastResolution?.seq || 0)) stopped = { error: String(newest.payload.error).slice(0, 1000), at: newest.ts };
    }
    if (base.status === 'AWAITING_VERIFICATION') {
      const plan = this.bus.lastMissionEvent(id, 'NOVA_PLANNING_RESULT'), check = this.bus.lastMissionEvent(id, 'NOVA_CLAIM_CHECK');
      completion = { at: plan?.ts || null, answered: Boolean(plan?.payload?.reason),
        check: check && check.payload?.planSeq === plan?.seq ? check.payload : null,
        corrections: this.db.prepare("SELECT COUNT(*) AS n FROM events WHERE mission_id=? AND type='NOVA_OPERATOR_RESOLUTION' AND json_extract(payload_json,'$.note') LIKE ?").get(id, CLAIM_RESUME_NOTE + '%').n };
    }
    const used = row.turn - (row.budget_turn_base || 0);
    const remainingBudget = contract ? {
      max_steps: Math.max(0, contract.budget.max_steps - used),
      max_tool_calls: Math.max(0, contract.budget.max_tool_calls - used),
      max_duration_ms: Math.max(0, contract.budget.max_duration_ms - this.workedMs(row)),
    } : null;
    // The operator's switches are read once for the whole mission: the Gameboard reads thirty missions at a time,
    // and one file read per task blocked the event loop for seconds.
    const permitted = (Array.isArray(base.metadata?.allowedTasks) ? base.metadata.allowedTasks : []).filter(t => this.allowedTasks.includes(t));
    return { ...base, phase: row.phase, turn: row.turn,
      remainingBudget, stopped, completion, planningBlocker, planningDeferral: this.planningDeferral(id, base),
      pendingOperatorAction: this.pendingOperatorAction(id),
      spendApprovalPending: base.status === 'BLOCKED' && Boolean(spend && spend.seq > (lastResolution?.seq || 0) && spend.seq > (lastResult?.seq || 0)),
      hasUncertainOutcome: row.phase === 'INTERRUPTED' || proof.some(r => r.outcomeUnknown === true || (r.ok === true && r.verified !== true)),
      verifiedEvidenceRefs: proof.filter(r => r.ok && r.verified).slice(-40).map(r => `nova:${id}:receipt:${r.actionId}`),
      allowedTasks: this.capabilities ? this.capabilities.enabledTasks(permitted) : permitted,
      observation: decode(row.observation_json), receipts,
      activeTask: decode(row.active_task_json), failures: row.failures,
      // Read-only public lease presence. Never expose the bearer lease token
      // or owner identity. Operator takeover must wait for planning as well as
      // execution to quiesce; READY alone must not be treated as permission.
      executionLeaseActive: Boolean(row.token || row.owner || (row.lease_until && row.lease_until > this.now())),
      contract, contractStatus: contract ? contractVerificationStatus(contract, proof) : null,
      execution: contract ? codingExecutionSummary(contract, proof, row.phase) : null,
      preflight: this.bus.lastMissionEvent(id,'NOVA_PREFLIGHT')?.payload || null,
      replanRequest: replan && replan.seq > (lastResolution?.seq || 0) && replan.seq > (lastResult?.seq || 0) ? replan.payload : null,
      cancelRequested: !TERMINAL.has(base.status) && Boolean(this.bus.lastMissionEvent(id,'NOVA_CANCEL_REQUEST')),
      paused: TERMINAL.has(base.status) ? null : this.pauseState(id),
      // Immutable operator instructions share this mission's durable event ledger.
      // Revision is the event sequence: a stale model proposal cannot start a tool after a steer.
      steering: this.latestSteering(id),
      ...this.answerReview(id, base.status) };
  }

  latestSteering(id) {
    const event = this.bus.lastMissionEvent(id, 'NOVA_OPERATOR_STEER');
    return event ? {
      revision: event.seq, instruction: event.payload.instruction,
      requestedAt: event.ts, requestId: event.payload.requestId,
      authority: 'context_only',
    } : null;
  }

  // After a claim check rejected the last answer and the mission was resumed, the planner gets the
  // rejected claims and why, so it corrects them instead of repeating the answer.
  answerReview(id, status) {
    if (status !== 'ACTIVE') return {};
    const check = this.bus.lastMissionEvent?.(id, 'NOVA_CLAIM_CHECK')?.payload;
    if (!check || check.ok !== false) return {};
    return { answerReview: {
      rejected: [
        ...(check.contradicted || []).map(c => ({ claim: String(c.text || '').slice(0, 300), problem: `contradicted: ${String(c.why || '').slice(0, 200)}` })),
        ...(check.unsupportedFacts || []).map(u => ({ claim: String(u.text || '').slice(0, 300), problem: `not in any cited receipt: ${String(u.fact || '').slice(0, 120)}` })),
        ...(check.uncited ? [{ claim: 'the whole answer', problem: 'it does not cite any verified step. Do the work that is missing and cite the step that shows each result as [#n]' }] : []),
        ...(['not_met', 'unclear'].includes(check.objective?.verdict) ? [{ claim: 'the objective is met', problem: `not shown by the evidence: ${String(check.objective.why || '').slice(0, 300)}. Continue the work, or gather the evidence that shows it` }] : []),
      ].slice(0, 10),
      partialSteps: check.partial || [],
    } };
  }

  // Resume a known-failed, replay-safe read after a bounded cooldown, without
  // requiring the operator to unblock a transient service outage. Unlike resolve(),
  // this never changes authority, approvals, tool grants or any coding budget.
  // An unknown/side-effecting outcome or an operator/policy decision stays BLOCKED.
  recoverBlockedHealth() {
    const rows = this.db.prepare("SELECT s.* FROM nova_sessions s JOIN missions m ON m.id=s.mission_id WHERE m.status='BLOCKED' AND s.phase='BLOCKED' AND s.token IS NULL AND s.active_task_json IS NULL").all();
    for (const row of rows) {
      const id = row.mission_id;
      const mission = this.get(id);
      if (mission.cancelRequested || mission.paused || this.pendingOperatorAction(id)) continue;
      if (mission.receipts.some(r => r?.outcomeUnknown === true || (r?.ok === true && r?.verified === false))) continue;
      const last = mission.receipts.at(-1);
      if (!last || last.ok !== false || !mayAutoReplayTask(last.type) || !isRecoverableToolHealthError(last.error)) continue;

      // The failure must be the very action that blocked the mission, not a
      // historical read preceding a later approval or budget denial.
      const actionEvent = this.bus.lastMissionEvent(id, 'NOVA_ACTION_RESULT');
      if (!actionEvent || actionEvent.payload?.actionId !== last.actionId) continue;
      const blockers = [
        'NOVA_OPERATOR_APPROVAL_REQUIRED', 'NOVA_SPEND_BLOCKED',
        'NOVA_PREFLIGHT_BLOCKED', 'NOVA_PLANNING_RESULT',
        'NOVA_LEASE_EXPIRED', 'NOVA_CANCEL_REQUEST',
      ];
      if (blockers.some(type => (this.bus.lastMissionEvent(id, type)?.seq || 0) > actionEvent.seq)) continue;
      if (mission.source === 'seer-mission-graph' && (this.bus.lastMissionEvent(id, 'NOVA_REPLAN_REQUEST')?.seq || 0) > actionEvent.seq) continue;
      const prior = this.bus.lastMissionEvent(id, 'NOVA_HEALTH_REQUEUED');
      if (prior?.seq >= actionEvent.seq) continue;
      const count = this.db.prepare("SELECT COUNT(*) AS n FROM events WHERE mission_id=? AND type='NOVA_HEALTH_REQUEUED'").get(id).n;
      if (count >= 2) continue;
      const ageMs = this.now() - Date.parse(last.at || '');
      if (!Number.isFinite(ageMs) || ageMs < 120_000) continue;
      if (mission.contract) {
        try {
          assertCodingBudget(mission.contract, this.budgetUsage(row));
        } catch { continue; }
      }
      const changed = this.db.prepare("UPDATE nova_sessions SET phase='READY' WHERE mission_id=? AND token IS NULL AND phase='BLOCKED' AND active_task_json IS NULL").run(id);
      if (changed.changes !== 1) continue;
      this.setStatus(id, 'ACTIVE');
      this.bus.event('NOVA_HEALTH_REQUEUED', { missionId: id, payload: {
        evidenceRef: `nova:${id}:receipt:${last.actionId}`,
        error: String(last.error || '').slice(0, 160), retry: count + 1,
        next: 'Choose an alternative authorized tool. Never replay an unknown mutation.',
        preservedBudget: true,
      } });
    }
  }

  // Called only after an explicit operator planner selection has passed its
  // provider probe and has been persisted. No approval, budget or task replay.
  recoverModelSelection(choice) {
    if (!choice?.provider || !choice?.model || choice.by !== 'operator') return [];
    const recovered = [];
    const rows = this.db.prepare("SELECT s.* FROM nova_sessions s JOIN missions m ON m.id=s.mission_id WHERE m.status='BLOCKED' AND s.phase='BLOCKED' AND s.token IS NULL AND s.active_task_json IS NULL").all();
    for (const row of rows) {
      const id = row.mission_id, mission = this.get(id);
      if (mission.paused || mission.cancelRequested || mission.pendingOperatorAction || mission.spendApprovalPending || mission.hasUncertainOutcome || mission.replanRequest) continue;
      // Do not reassign remote, commercial, or other explicitly routed workers.
      if ((mission.metadata?.executor || 'nova') !== 'nova' || mission.source === COMMERCIAL_SOURCE || mission.source === 'seer-mission-graph') continue;
      const failure = this.bus.lastMissionEvent(id, 'NOVA_PLANNING_RESULT');
      if (!failure || !/^(?:PLANNER_BLOCKED:)?(?:AURA_MODEL_SELECTION_REQUIRED|AURA_MISSION_MODEL_CHANGED|SIWC_PLAN_LIMIT|SIWC_RESPONSE_FAILED)$/.test(String(failure.payload?.error || ''))) continue;
      const pin = mission.metadata?.modelPin;
      if (pin && (pin.provider !== choice.provider || pin.model !== choice.model)) continue;
      const blockers = ['NOVA_OPERATOR_APPROVAL_REQUIRED','NOVA_SPEND_BLOCKED','NOVA_PREFLIGHT_BLOCKED','NOVA_ACTION_RESULT','NOVA_LEASE_EXPIRED','NOVA_CANCEL_REQUEST','NOVA_OPERATOR_RESOLUTION','NOVA_MODEL_SELECTION_REQUEUED','NOVA_REPLAN_REQUEST'];
      if (blockers.some(type => (this.bus.lastMissionEvent(id,type)?.seq || 0) > failure.seq)) continue;
      if (mission.contract) {
        try { assertCodingBudget(mission.contract, this.budgetUsage(row)); } catch { continue; }
      }
      const changed = this.db.prepare("UPDATE nova_sessions SET phase='READY' WHERE mission_id=? AND token IS NULL AND phase='BLOCKED' AND active_task_json IS NULL").run(id);
      if (changed.changes !== 1) continue;
      this.setStatus(id,'ACTIVE');
      this.bus.event('NOVA_MODEL_SELECTION_REQUEUED',{missionId:id,payload:{
        provider:choice.provider, model:choice.model, blockerSeq:failure.seq,
        preservedBudget:true, next:'Acquire a fresh planning lease; do not replay an unknown action.',
      }});
      recovered.push(id);
    }
    return recovered;
  }

  // executor (optional): only missions routed to that executor ('nova' or 'desktop-agentos'), so one
  // executor's mission at the queue head never starves the other executor's work.
  commercialAllowed(mission, task = null) { return mission.source !== COMMERCIAL_SOURCE || this.commercialAuthorization(mission, task); }

  // A stale model pin is a durable planning blocker, not a failed tool action.
  // Park only the original board binding, after its planning lease was released.
  // Restoring the model must still wait for the board to resume that assignment.
  parkBoardModelMismatch(id, { assignmentId, graphId, moveKey } = {}) {
    const m=this.get(id);
    if (m.source!=='gameboard' || m.status!=='BLOCKED' || m.phase!=='BLOCKED' ||
        m.planningBlocker?.code!=='AURA_MISSION_MODEL_CHANGED' || !m.metadata?.modelPin ||
        m.metadata?.parent?.graphId!==graphId || m.metadata?.parent?.nodeKey!==moveKey ||
        this.findBoardAssignment(assignmentId,graphId,moveKey)!==id ||
        m.executionLeaseActive || m.activeTask || m.hasUncertainOutcome || m.paused ||
        m.cancelRequested || m.pendingOperatorAction || m.spendApprovalPending || m.replanRequest) return null;
    const previous=this.bus.lastMissionEvent(id,'NOVA_PLANNING_DEFERRED');
    const failure=this.bus.lastMissionEvent(id,'NOVA_PLANNING_RESULT');
    if (previous?.seq>failure?.seq && previous?.payload?.code==='AURA_MISSION_MODEL_CHANGED' &&
        Number.isSafeInteger(previous.payload.retryAt) && previous.payload.retryAt>this.now()) return previous.payload.retryAt;
    const retryAt=this.now()+120000;
    this.bus.event('NOVA_PLANNING_DEFERRED',{missionId:id,payload:{code:'AURA_MISSION_MODEL_CHANGED',attempt:1,retryAt}});
    return retryAt;
  }

  /** When the operator's explicit model choice replaced this mission's pin: ms since it first stopped on that, else null. */
  modelReplacedForMs(id) {
    const pin = this.get(id).metadata?.modelPin, choice = explicitModelPin(this.modelChoice());
    if (!pin || !choice || (pin.provider === choice.provider && pin.model === choice.model)) return null;
    const first = this.db.prepare("SELECT MIN(ts) AS ts FROM events WHERE mission_id=? AND type='NOVA_PLANNING_RESULT' AND json_extract(payload_json,'$.error') LIKE '%AURA_MISSION_MODEL_CHANGED%'").get(id)?.ts;
    return first ? this.now() - Date.parse(first) : null;
  }

  // The operator asked for something newer. A lease that is already held finishes and keeps its receipt; this
  // mission gets no new lease until the board resumes this exact assignment.
  yieldToOperatorGoal(id, { assignmentId, graphId, moveKey } = {}) {
    const m = this.get(id);
    if (m.source !== 'gameboard' || m.status !== 'ACTIVE' || m.paused || m.cancelRequested || m.hasUncertainOutcome || m.pendingOperatorAction || m.spendApprovalPending ||
        m.metadata?.parent?.graphId !== graphId || m.metadata?.parent?.nodeKey !== moveKey || this.findBoardAssignment(assignmentId, graphId, moveKey) !== id) return null;
    const retryAt = this.now() + 120_000;
    this.touchBudget(id);
    this.bus.event('NOVA_PLANNING_DEFERRED', { missionId: id, payload: { code: 'OPERATOR_GOAL_FIRST', attempt: 1, retryAt } });
    return retryAt;
  }

  // The event and lease release commit together. Board-owned work stays parked
  // until its original board assignment is resumed, even after the timer expires.
  planningDeferral(id, base = this.bus.getMission(id)) {
    const event=this.bus.lastMissionEvent(id,'NOVA_PLANNING_DEFERRED');
    const boardOwned=base?.source==='gameboard' && Boolean(base.metadata?.parent?.graphId && base.metadata?.parent?.nodeKey);
    const pinWait=boardOwned && event?.payload?.code==='AURA_MISSION_MODEL_CHANGED';
    const yielded=boardOwned && event?.payload?.code==='OPERATOR_GOAL_FIRST';
    if (!event || (!PLANNING_DEFERRAL_CODES.has(event.payload?.code) && !pinWait && !yielded) || !Number.isSafeInteger(event.payload?.retryAt)) return null;
    // A step that was running when the mission yielded may still report; that does not end the yield.
    const invalidators=['NOVA_PLANNING_DEFERRAL_RESUMED','NOVA_OPERATOR_RESOLUTION',...(yielded ? [] : ['NOVA_ACTION_STARTED','NOVA_ACTION_RESULT'])];
    if (!pinWait) invalidators.push('NOVA_MODEL_SELECTION_REQUEUED');
    const later=Math.max(...invalidators.map(t=>this.bus.lastMissionEvent(id,t)?.seq||0));
    if (event.seq<=later || base?.status!=='ACTIVE') return null;
    return { code:event.payload.code, retryAt:event.payload.retryAt, sequence:event.seq,
      attempt:event.payload.attempt, waiting:boardOwned||event.payload.retryAt>this.now(), boardOwned };
  }

  resumePlanningDeferral(id, { sequence, assignmentId, graphId, moveKey } = {}) {
    const m=this.get(id), d=m.planningDeferral;
    if (!d || d.sequence!==sequence || !d.boardOwned || d.retryAt>this.now() ||
        m.metadata?.parent?.graphId!==graphId || m.metadata?.parent?.nodeKey!==moveKey || this.findBoardAssignment(assignmentId,graphId,moveKey)!==id ||
        m.status!=='ACTIVE'||m.phase!=='READY'||m.executionLeaseActive||m.hasUncertainOutcome||m.activeTask||m.paused||m.cancelRequested) return false;
    if (d.code==='AURA_MISSION_MODEL_CHANGED') {
      try { assertMissionModelPin(m,this.modelChoice()); } catch { return false; }
    }
    if (d.code==='OPERATOR_GOAL_FIRST') this.touchBudget(id);
    this.bus.event('NOVA_PLANNING_DEFERRAL_RESUMED',{missionId:id,payload:{sequence}});
    return true;
  }

  current(executor = null) {
    this.recoverExpired();
    this.recoverBlockedHealth();
    for (const row of this.db.prepare("SELECT s.mission_id FROM nova_sessions s JOIN missions m ON m.id=s.mission_id WHERE m.status='ACTIVE' AND s.token IS NULL").all()) this.finishRequestedCancel(row.mission_id);
    if (executor) {
      const ids = this.db.prepare("SELECT s.mission_id FROM nova_sessions s JOIN missions m ON m.id=s.mission_id WHERE m.status='ACTIVE' ORDER BY " + QUEUE_ORDER).all();
      for (const { mission_id } of ids) {
        const mission = this.get(mission_id);
        if (!mission.paused && !mission.planningDeferral?.waiting && this.commercialAllowed(mission) && (mission.metadata?.executor || 'nova') === executor) return mission;
      }
      return null;
    }
    // Only executable ACTIVE missions belong at the queue head. BLOCKED and
    // AWAITING_VERIFICATION missions remain durable and visible by id, but must
    // not silently starve unrelated later work.
    for (const row of this.db.prepare("SELECT s.mission_id FROM nova_sessions s JOIN missions m ON m.id=s.mission_id WHERE m.status='ACTIVE' ORDER BY " + QUEUE_ORDER).all()) {
      const mission = this.get(row.mission_id);
      if (!mission.paused && !mission.planningDeferral?.waiting && this.commercialAllowed(mission)) return mission;
    }
    return null;
  }

  // A planning lease belongs to one running agent. The agent keeps its registered id across restarts, so after a restart the
  // old lease carries the same owner as the new process and nothing can release it; waiting for it to expire left a mission
  // idle for 20 minutes (2026-11-06). Called once at process start, before this process has claimed anything. Only PLANNING
  // leases are freed: an EXECUTING step stays with recoverExpired, which is careful about repeating it.
  releaseOrphanedPlanning(owner) {
    const who = String(owner || '');
    if (!who) return { released: [] };
    const rows = this.db.prepare("SELECT mission_id, owner FROM nova_sessions WHERE token IS NOT NULL AND phase='PLANNING' AND owner=?").all(who);
    for (const row of rows) {
      this.db.prepare("UPDATE nova_sessions SET phase='READY',owner=NULL,token=NULL,lease_until=NULL WHERE mission_id=? AND token IS NOT NULL AND phase='PLANNING'").run(row.mission_id);
      this.bus.event('NOVA_LEASE_RELEASED_ORPHAN', { missionId: row.mission_id, payload: { previousOwner: row.owner, reason: 'The agent that held the planning lease was restarted.' } });
    }
    return { released: rows.map(r => r.mission_id) };
  }

  // A lease that expires while a step runs leaves its outcome unknown, which needs the operator - unless
  // the step changes nothing and can simply run again (reads, observations, tests). Those return to READY
  // and the step is planned again (2026-10-08: a restart during a repo-test held a whole graph for hours).

  recoverExpired() {
    const rows = this.db.prepare('SELECT * FROM nova_sessions WHERE token IS NOT NULL AND lease_until<=?').all(this.now());
    for (const row of rows) {
      const executing = row.phase === 'EXECUTING';
      const active = decode(row.active_task_json);
      const steps = Array.isArray(active?.tasks) ? active.tasks : active ? [active] : [];
      const repeatable = executing && steps.length > 0 && steps.every(step => mayAutoReplayTask(String(step?.type || '')));
      const uncertain = executing && !repeatable;
      this.touchBudget(row.mission_id);
      this.db.prepare('UPDATE nova_sessions SET phase=?,owner=NULL,token=NULL,lease_until=NULL' + (repeatable ? ',active_task_json=NULL' : '') + ' WHERE mission_id=?')
        .run(uncertain ? 'INTERRUPTED' : 'READY', row.mission_id);
      if (uncertain) this.setStatus(row.mission_id, 'BLOCKED');
      this.bus.event('NOVA_LEASE_EXPIRED', { missionId: row.mission_id, payload: { uncertain, ...(repeatable ? { retried: steps.map(step => step.type) } : {}) } });
    }
  }

  // executor (optional): the claimant's queue, e.g. 'nova@laptop' for a Nova on another device. Without
  // it the owner prefix decides ('desktop-agentos-...' or the hub's own 'nova'), as before.
  claim(id, owner, executor = null) {
    this.recoverExpired();
    if (typeof owner !== 'string' || !owner || owner.length > 200) throw new Error('MISSION_NOT_CURRENT');
    if (executor != null && !EXECUTOR.test(String(executor))) throw new Error('INVALID_MISSION_EXECUTOR');
    const mission = this.get(id);
    if (mission.paused) throw new Error('MISSION_PAUSED');
    if (!this.commercialAllowed(mission)) throw Error('COMMERCIAL_CLOCK_INACTIVE');
    const claimant = executor ? String(executor) : owner.startsWith('desktop-agentos-') ? 'desktop-agentos' : 'nova';
    const desktopOwner = executorKind(claimant) === 'desktop-agentos';
    const missionExecutor = mission.metadata?.executor || 'nova';
    // A device's mission is only run on that device; the hub's executors never take it, and a device
    // never takes the hub's work (2026-10-04: a second PC and the phone competed with the hub Nova).
    if (missionExecutor !== claimant && !(desktopOwner && claimant === 'desktop-agentos' && missionExecutor === 'nova')) throw new Error('MISSION_EXECUTOR_MISMATCH');
    // Head of the claimant's own queue; the hub's Desktop AgentOS may also take the global head (sole-executor mode).
    const ownHead = this.current(claimant)?.id;
    if (id !== ownHead && !(claimant === 'desktop-agentos' && id === this.current()?.id)) throw new Error('MISSION_NOT_CURRENT');
    if (mission.status !== 'ACTIVE') throw new Error(`MISSION_${mission.status}`);
    if (mission.contract) {
      const row = this.db.prepare('SELECT * FROM nova_sessions WHERE mission_id=?').get(id);
      if (row.token) throw new Error('NOVA_LEASE_BUSY');
      try {
        assertCodingBudget(mission.contract, this.budgetUsage(row));
      } catch (error) {
        this.db.prepare("UPDATE nova_sessions SET phase='BLOCKED',owner=NULL,token=NULL,lease_until=NULL WHERE mission_id=?").run(id);
        this.setStatus(id, 'BLOCKED');
        this.bus.event('NOVA_PREFLIGHT_BLOCKED', { missionId: id, payload: { error: error.message, beforePlanning: true } });
        return new CommittedFailure(error);
      }
    }
    this.touchBudget(id);
    const token = crypto.randomUUID();
    const changed = this.db.prepare("UPDATE nova_sessions SET owner=?,token=?,lease_until=?,phase='PLANNING' WHERE mission_id=? AND token IS NULL AND phase='READY'")
      .run(owner, token, this.now() + novaTiming().planningLeaseMs, id);
    if (changed.changes !== 1) throw new Error('NOVA_LEASE_BUSY');
    // The duration budget counts from the first claim: time spent queued behind other missions is not work.
    this.db.prepare('UPDATE nova_sessions SET budget_started_at=?,budget_active_ms=0,budget_touched_at=? WHERE mission_id=? AND budget_started_at IS NULL').run(this.now(), this.now(), id);
    return { mission: { ...this.get(id), planningDeadlineAt: this.now() + novaTiming().planningLeaseMs }, token };
  }

  assertLease(id, owner, token) {
    const row = this.db.prepare('SELECT * FROM nova_sessions WHERE mission_id=?').get(id);
    if (!row || row.owner !== owner || row.token !== token || row.lease_until <= this.now()) throw new Error('NOVA_LEASE_INVALID');
    return row;
  }

  preflight(id, {owner,token,report}) {
    const row=this.assertLease(id,owner,token);
    if(row.phase!=='PLANNING')throw new Error('NOVA_PREFLIGHT_PHASE_INVALID');
    if(!report || report.schema!=='jaco.nova-preflight/v1' || !['READY','BLOCKED'].includes(report.status))throw new Error('NOVA_PREFLIGHT_INVALID');
    // Selected fields only: never persist arbitrary environment or credential objects.
    const payload={schema:report.schema,status:report.status,at:iso(),repository:report.repository ? {revision:String(report.repository.revision||'').slice(0,160),entries:Number(report.repository.entries)||0} : null,
      runtime:report.runtime ? {product:String(report.runtime.product||'').slice(0,100),version:String(report.runtime.version||'').slice(0,100)} : null,
      tools:Array.isArray(report.tools)?report.tools.filter(t=>this.allowedTasks.includes(t)).slice(0,100):[],
      blockers:Array.isArray(report.blockers)?report.blockers.map(v=>String(v).slice(0,200)).slice(0,10):[],
      knowledgeRecords:Number(report.knowledgeRecords)||0,endpointDiagnostics:sanitizePreflightEndpointDiagnostics(report.endpointDiagnostics)};
    this.bus.event('NOVA_PREFLIGHT',{missionId:id,workerId:owner,payload});return {report:payload};
  }

  begin(id, { owner, token, task, steerVersion }) {
    const row = this.assertLease(id, owner, token);
    const mission = this.get(id);
    const currentVersion = mission.steering?.revision || 0;
    if ((currentVersion || steerVersion !== undefined) && steerVersion !== currentVersion) throw new Error('NOVA_STEER_STALE');
    if (row.phase !== 'PLANNING' || mission.status !== 'ACTIVE') throw new Error('NOVA_NOT_PLANNING');
    if (mission.cancelRequested) throw new Error('MISSION_CANCEL_REQUESTED');
    if (mission.paused) throw new Error('MISSION_PAUSED');
    assertMissionModelPin(mission,this.modelChoice());
    if (!this.commercialAllowed(mission, task)) throw Error('COMMERCIAL_CLOCK_INACTIVE');
    if (mission.source === COMMERCIAL_SOURCE && !commercialTaskAllowed(task)) throw Error('COMMERCIAL_TASK_OUT_OF_SCOPE');
    if (mission.contract) {
      assertCodingBudget(mission.contract, this.budgetUsage(row));
    }
    if (this.capabilities && !this.capabilities.isTaskEnabled(String(task?.type))) throw new Error(`TASK_TURNED_OFF_BY_OPERATOR:${String(task?.type).slice(0, 60)}`);
    let checked = validateTask(task, mission.allowedTasks);
    if (CODE_TASKS.has(checked.type)) checked = validateCodingTask(checked, mission.contract, this.evidenceReceipts(id));
    if (checked.type === 'github-create-repo') checked = validateGithubRepoTask(checked, mission.goal);
    if (checked.type === 'repo-scan') checked = validateRepoScanTask(checked, mission.goal);
    if (checked.type === 'mcp-call' || checked.type === 'mcp-write') checked = validateMcpCall(checked);
    const spend = outgoingSpendCheck(checked, { observation: mission.observation });
    if (spend) {
      const approval = this.db.prepare('SELECT * FROM nova_spend_approvals WHERE mission_id=?').get(id);
      if (!approval) {
        this.db.prepare("UPDATE nova_sessions SET phase='BLOCKED',owner=NULL,token=NULL,lease_until=NULL WHERE mission_id=?").run(id);
        this.setStatus(id, 'BLOCKED');
        this.bus.event('NOVA_SPEND_BLOCKED', { missionId: id, payload: { error: 'OUTGOING_SPEND_REQUIRES_OPERATOR', reason: spend.reason, task: { type: checked.type, data: checked.data } } });
        return new CommittedFailure(new Error(`OUTGOING_SPEND_REQUIRES_OPERATOR: ${spend.reason}`));
      }
      // Approval is single-use: it covers this one action only.
      this.db.prepare('DELETE FROM nova_spend_approvals WHERE mission_id=?').run(id);
      this.bus.event('NOVA_SPEND_APPROVED_ACTION', { missionId: id, payload: { reason: spend.reason, note: approval.note } });
    }
    // The standing operator mandate applies to missions as well as chat.
    // A contract narrows scope; it does not require fresh authorization for
    // categories that the operator already checked on in the GUI.
    const target = checked.type;
    // Read-only tasks must remain usable even when the operator turns off
    // workspace mutation. Do not accidentally use LOCAL_MUTATION for every task.
    const readTasks = new Set([
      'detect-surfaces', 'health-check', 'check-revenue', 'web-fetch',
      'browser-survey-site', 'desktop-windows', 'desktop-observe',
      'android-status', 'android-observe', 'windows-wmi-read',
      'screenshot', 'get-cursor', 'repo-list', 'repo-read', 'repo-scan',
      'git-status', 'git-diff', 'mcp-call', 'skill-load', 'email-inbox',
      'vault-list-secrets',
    ]);
    const sandbox = Boolean(mission.contract);
    const category = categoryOf(operatorApprovalCheck(checked, { sandbox })?.reason);
    // Decide effects from both the task and the actual guard classification.
    // A published browser click is PUBLISH, not a generic external mutation;
    // an authenticated sign-in is AUTH, not an arbitrary publish grant.
    const outward = readTasks.has(target) ? 'READ'
      : ['publish-or-deploy', 'merge-or-release', 'push-protected-branch'].includes(category)
          || ['git-push', 'git-merge', 'github-create-repo', 'promote-hf'].includes(target) ? 'PUBLISH'
      : category === 'sign-in' ? 'AUTH'
      : ['external-write', 'send-in-operator-name'].includes(category)
          || target === 'mcp-write' && !['shell', 'filesystem', 'git', 'repo', 'editor'].includes(checked.data?.server)
          || ['browser-click', 'browser-type', 'android-tap', 'android-type'].includes(target) ? 'EXTERNAL_MUTATION'
      : 'LOCAL_MUTATION';
    const root = this.bus.workspaceRoot;
    const standing = standingToolAuthority(root, outward);
    if (standing.status === 'DENY' || standing.status === 'REVIEW') {
      throw new Error('STANDING_MANDATE_' + standing.status + ':' + outward);
    }
    const standingApproved = [];
    if (standingToolAuthority(root, 'PUBLISH').allowed) standingApproved.push('publish-or-deploy','merge-or-release','push-protected-branch');
    if (standingToolAuthority(root, 'EXTERNAL_MUTATION').allowed) standingApproved.push('external-write','send-in-operator-name');
    if (standingToolAuthority(root, 'AUTH').allowed) standingApproved.push('sign-in');
    const harmful = operatorApprovalCheck(checked, {
      sandbox, preApproved: mission.contract?.preApproved || [], standingApproved
    });
    // A plain file write is the one guard category the signed standing mandate
    // itself decides. The guard flags every local-write for the operator, but
    // the mandate's LOCAL_MUTATION decision (already read above as `standing`;
    // a REVIEW or DENY there has already stopped this call) is the operator's
    // standing answer for writes, and the working contract asks for no
    // per-action yes inside the mandate. When it allows local mutation, Aura
    // decides under the mandate: any pending gate for this mission is cleared,
    // the decision is recorded as a durable event (the receipt for it), and
    // the write proceeds to its own verified receipt. The write's protected
    // paths are validated separately and are not opened by this. Without an
    // allowing mandate the write waits for the operator exactly as before.
    const mandateDecided = Boolean(harmful) && checked.type === 'local-write' && standing.allowed;
    if (mandateDecided) {
      this.db.prepare('DELETE FROM nova_action_gate WHERE mission_id=?').run(id);
      this.bus.event('NOVA_MANDATE_DECISION', { missionId: id, payload: { decision: 'allow', reason: harmful.reason, task: { type: checked.type, data: compactTaskInput(checked.data) }, taskHash: `${checked.type}:${hashTaskInput(checked.data)}`, mandate: STANDING_MANDATE_ID, revision: standing.revision ?? null } });
    } else if (harmful) {
      const taskHash = `${checked.type}:${hashTaskInput(checked.data)}`;
      const gate = this.db.prepare('SELECT * FROM nova_action_gate WHERE mission_id=?').get(id);
      if (!gate?.approved_at || gate.task_hash !== taskHash) {
        // Identical pending request: preserve the original approval identity
        // and timestamp; do not enqueue another operator notification.
        const samePending = gate && !gate.approved_at && gate.task_hash === taskHash;
        if (!samePending) {
          this.db.prepare('INSERT OR REPLACE INTO nova_action_gate(mission_id,task_hash,reason,requested_at,approved_at,note) VALUES(?,?,?,?,NULL,NULL)').run(id, taskHash, harmful.reason, iso());
        }
        this.db.prepare("UPDATE nova_sessions SET phase='BLOCKED',owner=NULL,token=NULL,lease_until=NULL WHERE mission_id=?").run(id);
        this.setStatus(id, 'BLOCKED');
        if (!samePending) this.bus.event('NOVA_OPERATOR_APPROVAL_REQUIRED', { missionId: id, payload: { error: `OPERATOR_APPROVAL_REQUIRED: ${harmful.reason}`, reason: harmful.reason, task: { type: checked.type, data: compactTaskInput(checked.data) } } });
        return new CommittedFailure(new Error(`OPERATOR_APPROVAL_REQUIRED: ${harmful.reason}`));
      }
      // Approval covers exactly the action the operator was shown, once.
      this.db.prepare('DELETE FROM nova_action_gate WHERE mission_id=?').run(id);
      this.bus.event('NOVA_OPERATOR_APPROVED_ACTION', { missionId: id, payload: { reason: harmful.reason, note: gate.note } });
    }
    const action = { ...checked, id: `${id}:turn:${row.turn + 1}`, missionId: id };
    this.db.prepare("UPDATE nova_sessions SET phase='EXECUTING',active_task_json=?,turn=turn+1,lease_until=? WHERE mission_id=?")
      .run(JSON.stringify(action), this.now() + actionLeaseMs(checked.type), id);
    const say = typeof task?.say === 'string' ? task.say.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
    const learned = typeof task?.learned === 'string' ? task.learned.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    this.bus.event('NOVA_ACTION_STARTED', { missionId: id, payload: { action, ...(say ? { say } : {}), ...(learned ? { learned } : {}) } });
    return action;
  }

  finish(id, { owner, token, actionId, receipt }) {
    const existing = this.evidenceReceipts(id).find(r => r.actionId === actionId);
    if (existing) return this.get(id);
    const row = this.assertLease(id, owner, token);
    const action = decode(row.active_task_json);
    if (row.phase !== 'EXECUTING' || action?.id !== actionId) throw new Error('ACTION_MISMATCH');
    if (!receipt || typeof receipt.ok !== 'boolean' || typeof receipt.verified !== 'boolean') throw new Error('RECEIPT_REQUIRED');
    if (JSON.stringify(receipt).length > 50000) throw new Error('RECEIPT_TOO_LARGE');
    const record = { ...receipt, actionId, type: action.type, input: compactTaskInput(action.data), inputHash: hashTaskInput(action.data), expectedOutcome: action.expectedOutcome, at: iso(), verified: receipt.ok && receipt.verified };
    const receipts = [...decode(row.receipts_json), record].slice(-40);
    const failures = record.ok ? 0 : row.failures + 1;
    const uncertain = record.outcomeUnknown === true || (record.ok && !record.verified);
    // A failed read changes nothing and its error tells the planner what to fix (e.g. a wrong tool
    // argument), so reading steps get five consecutive failures before the mission stops; actions three.
    // Interleaved successful searches must not reset repeated failures of the same action.
    // Count only since its last verified success, and never reinterpret an unknown outcome.
    // Compared by the canonical input hash: the planner reorders keys ({command,args} vs {args,command}), and
    // JSON.stringify counted those as different actions, so a rejected shell read was retried 8 times (2026-10-31).
    const sameAction = r => r.type === record.type && (r.inputHash && record.inputHash
      ? r.inputHash === record.inputHash : JSON.stringify(r.input) === JSON.stringify(record.input));
    const previousSuccess = receipts.findLastIndex(r => sameAction(r) && r.ok && r.verified);
    const repeatedFailures = receipts.slice(previousSuccess + 1).filter(r => sameAction(r) && r.ok === false && !r.outcomeUnknown).length;
    const stalled = !uncertain && !record.ok && repeatedFailures >= (BATCHABLE.has(action.type) ? 5 : 3);
    // Distinct known failures use the operator's contracted failure allowance.
    // The independent repeated-action stop is unchanged and prevents replay loops.
    const failureLimit = this.get(id).contract?.budget?.max_failures ?? (BATCHABLE.has(action.type) ? 5 : 3);
    const blocked = uncertain || stalled || failures >= failureLimit;
    this.touchBudget(id);
    this.db.prepare('UPDATE nova_sessions SET phase=?,owner=NULL,token=NULL,lease_until=NULL,active_task_json=NULL,observation_json=?,receipts_json=?,failures=? WHERE mission_id=?')
      .run(blocked ? 'BLOCKED' : 'READY', JSON.stringify(record.after || record.observation || decode(row.observation_json)), JSON.stringify(receipts), failures, id);
    this.setStatus(id, blocked ? 'BLOCKED' : 'ACTIVE');
    this.bus.event('NOVA_ACTION_RESULT', { missionId: id, payload: record });
    if (this.finishRequestedCancel(id)) return this.get(id);
    if (stalled && isGraphMission(this.get(id))) this.bus.event('NOVA_REPLAN_REQUEST', { missionId: id, payload: {
      reason: `Repeated action failed ${repeatedFailures} times without a verified success: ${record.type}: ${record.error || 'known failure'}`,
      evidence_refs: receipts.filter(r => sameAction(r) && !r.ok).slice(-3).map(r => `nova:${id}:receipt:${r.actionId}`),
    } });
    return this.get(id);
  }

  release(id, { owner, token, error = null, completionProposed = false, completionReason = null, replanRequest = null, deferredCode = null, steerVersion }) {
    const row = this.assertLease(id, owner, token);
    if (row.phase !== 'PLANNING') throw new Error('EXECUTION_REQUIRES_RECEIPT');
    // A stale model may always give back its lease, but may not complete, replan or
    // block a mission based on instructions that have already been superseded.
    if (completionProposed || replanRequest || deferredCode || /^PLANNER_BLOCKED/.test(String(error || ''))) {
      const currentVersion = this.latestSteering(id)?.revision || 0;
      if ((currentVersion || steerVersion !== undefined) && steerVersion !== currentVersion) throw new Error('NOVA_STEER_STALE');
    }
    if (this.bus.lastMissionEvent(id,'NOVA_CANCEL_REQUEST')) {
      this.db.prepare("UPDATE nova_sessions SET owner=NULL,token=NULL,lease_until=NULL WHERE mission_id=?").run(id);
      this.finishRequestedCancel(id);
      return this.get(id);
    }
    this.touchBudget(id);
    if (deferredCode !== null) {
      if (!PLANNING_DEFERRAL_CODES.has(deferredCode) || completionProposed || replanRequest || error) throw new Error('PLANNING_DEFERRAL_INVALID');
      // A PLANNING lease proves that no tool dispatch is outstanding. Do not
      // mark this as a failed action, clear receipts, or reset the budget.
      const previous=this.bus.lastMissionEvent(id,'NOVA_PLANNING_DEFERRED');
      const latestAction=Math.max(this.bus.lastMissionEvent(id,'NOVA_ACTION_STARTED')?.seq||0,this.bus.lastMissionEvent(id,'NOVA_OPERATOR_RESOLUTION')?.seq||0);
      const attempt=previous?.seq>latestAction && previous.payload?.code===deferredCode ? Math.min(4,Number(previous.payload.attempt||1)+1) : 1;
      const retryAt=this.now()+planningRetryDelay(attempt);
      this.db.prepare("UPDATE nova_sessions SET phase='READY',owner=NULL,token=NULL,lease_until=NULL WHERE mission_id=?").run(id);
      this.bus.event('NOVA_PLANNING_DEFERRED',{missionId:id,payload:{code:deferredCode,attempt,retryAt}});
      return this.get(id);
    }
    if (completionProposed || replanRequest) assertMissionModelPin(this.get(id),this.modelChoice());
    if (replanRequest) {
      const mission = this.get(id);
      if (!isGraphMission(mission)) throw new Error('REPLAN_REQUIRES_GRAPH_MISSION');
      if (completionProposed || error) throw new Error('REPLAN_RESULT_CONFLICT');
      if (Object.keys(replanRequest).some(key => !['reason','subgoals'].includes(key))) throw new Error('REPLAN_REQUEST_INVALID');
      if (typeof replanRequest.reason !== 'string' || !replanRequest.reason.trim() || replanRequest.reason.length > 1000 || !Array.isArray(replanRequest.subgoals) || (replanRequest.subgoals.length === 1 || replanRequest.subgoals.length > 8)) throw new Error('REPLAN_REQUEST_INVALID');
      for (const subgoal of replanRequest.subgoals) {
        if (!subgoal || Object.keys(subgoal).some(key => !['title','objective'].includes(key)) || typeof subgoal.title !== 'string' || !subgoal.title.trim() || subgoal.title.length > 300 || typeof subgoal.objective !== 'string' || !subgoal.objective.trim() || subgoal.objective.length > 2000) throw new Error('REPLAN_SUBGOAL_INVALID');
      }
      const remainingBudget = mission.contract ? {
        max_steps: Math.max(0, mission.contract.budget.max_steps - (row.turn - (row.budget_turn_base || 0))),
        max_tool_calls: Math.max(0, mission.contract.budget.max_tool_calls - (row.turn - (row.budget_turn_base || 0))),
        max_duration_ms: Math.max(0, mission.contract.budget.max_duration_ms - this.workedMs(row)),
      } : null;
      this.bus.event('NOVA_REPLAN_REQUEST', { missionId: id, payload: { ...replanRequest, ...(remainingBudget ? { remaining_budget: remainingBudget } : {}) } });
    }
    if (completionProposed) {
      const mission = this.get(id);
      if (mission.contract) {
        const status = mission.contractStatus;
        if (!status.machineVerified) throw new Error(`CONTRACT_VERIFICATION_INCOMPLETE:${status.missing.join(',')}`);
      }
    }
    const failures=error ? row.failures+1 : row.failures;
    // Budget exhaustion and missing-capability errors do not recover by retrying.
    const terminalError=/CODING_CONTRACT_\w*(BUDGET|DURATION)_EXCEEDED|UNKNOWN_TASK_TYPE|WORKER_KEY_MISSING|PLANNER_BLOCKED/.test(String(error || ''));
    const failureLimit = this.get(id).contract?.budget?.max_failures ?? 3;
    const blocked=Boolean(replanRequest) || failures>=failureLimit || terminalError;
    this.db.prepare("UPDATE nova_sessions SET phase=?,owner=NULL,token=NULL,lease_until=NULL,failures=? WHERE mission_id=?")
      .run(completionProposed ? 'AWAITING_VERIFICATION' : blocked ? 'BLOCKED' : 'READY', failures, id);
    if(blocked)this.setStatus(id,'BLOCKED');
    if (completionProposed) this.setStatus(id, 'AWAITING_VERIFICATION');
    // The completion reason is kept: for a read-only mission it is the answer the operator asked for.
    const reason = completionProposed && typeof completionReason === 'string' && completionReason.trim() ? stripEmoji(completionReason).trim().slice(0, 4000) : undefined;
    // Each [#n] the answer cites is checked against the receipts (agents/lib/evidence.mjs).
    const evidence = reason ? checkCitations(reason, this.evidenceReceipts(id)) : undefined;
    this.bus.event('NOVA_PLANNING_RESULT', { missionId: id, payload: { error, completionProposed, ...(reason ? { reason, evidence } : {}) } });
    return this.get(id);
  }

  // The planner's last completion reason: for a read-only mission, the answer the operator asked for.
  answer(id) {
    const payload = this.bus.lastMissionEvent(id, 'NOVA_PLANNING_RESULT')?.payload;
    return typeof payload?.reason === 'string' ? payload.reason : null;
  }

  steer(id, { instruction, requestId } = {}) {
    if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 2000) throw new Error('OPERATOR_STEER_INSTRUCTION_INVALID');
    if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f-]{27,50}$/i.test(requestId)) throw new Error('OPERATOR_STEER_REQUEST_ID_INVALID');
    const mission = this.get(id);
    const existing = this.db.prepare("SELECT seq,ts,payload_json FROM events WHERE mission_id=? AND type='NOVA_OPERATOR_STEER' AND json_extract(payload_json,'$.requestId')=? ORDER BY seq DESC LIMIT 1").get(id, requestId);
    if (existing) return { steering: {
      revision: existing.seq, instruction: JSON.parse(existing.payload_json).instruction,
      requestedAt: existing.ts, requestId, authority: 'context_only',
    }, replayed: true };
    if (mission.status !== 'ACTIVE' || mission.cancelRequested) throw new Error('OPERATOR_STEER_MISSION_NOT_ACTIVE');
    // No plan, goal, tool, budget, permission, contract or running action is mutated.
    // Each instruction is a later-model-turn input, not an authority grant.
    this.bus.event('NOVA_OPERATOR_STEER', { missionId: id, payload: { requestId, instruction: instruction.trim() } });
    return { steering: this.latestSteering(id), replayed: false };
  }

  // Operator pause (docs/aura/OPERATING_CONTRACT.md, section 7). Durable and event-sourced like a cancel request.
  // The mission keeps its status, queue place, budget and receipts: no new planning lease is given and no new tool
  // starts until the operator resumes. A tool that is already executing finishes and records its receipt; nothing
  // running is aborted, so no outcome becomes unknown because of a pause.
  pauseState(id) {
    const pause = this.bus.lastMissionEvent(id, 'NOVA_OPERATOR_PAUSE');
    if (!pause) return null;
    const lifted = this.bus.lastMissionEvent(id, 'NOVA_OPERATOR_PAUSE_END');
    if (lifted && lifted.seq > pause.seq) return null;
    return { at: pause.ts, note: String(pause.payload?.note || ''), revision: pause.seq };
  }

  // Which missions keep running, wait or end (missionTriage.mjs). Dry run unless apply: pausing is reversible, and only a
  // retry of the same task that has no verified progress is cancelled. Every action is recorded on the mission with its reason.
  triage({ apply = false, now = Date.now() } = {}) {
    const ids = this.db.prepare("SELECT s.mission_id AS id FROM nova_sessions s JOIN missions m ON m.id=s.mission_id WHERE m.status='ACTIVE'").all();
    const decisions = planMissionTriage(ids.map(row => this.get(row.id)), { now });
    if (apply) for (const decision of decisions) {
      try {
        if (decision.action === 'cancel') this.requestCancel(decision.id, `Aura triage: ${decision.reason}`);
        else this.pause(decision.id, `Aura triage: ${decision.reason}`);
        decision.applied = true;
      } catch (error) { decision.applied = false; decision.error = String(error?.message || error); }
    }
    return decisions;
  }

  // A task of the same family finished in the last day: asked before a new goal is started.
  findSimilar(goal, now = Date.now()) {
    // Only Nova missions (those with a session) can be read with get(); the bus also holds other missions.
    const ids = this.db.prepare("SELECT m.id AS id FROM missions m JOIN nova_sessions s ON s.mission_id=m.id WHERE m.status IN ('ACTIVE','DONE') ORDER BY m.created_at DESC LIMIT 200").all();
    const missions = [];
    for (const row of ids) { try { missions.push(this.get(row.id)); } catch { /* a mission that cannot be read is not a duplicate */ } }
    return findSimilarMissions(goal, missions, { now });
  }

  pause(id, note = 'The operator pauses the mission from the Gameboard.') {
    const mission = this.get(id);
    if (TERMINAL.has(mission.status)) throw new Error('MISSION_TERMINAL');
    if (mission.cancelRequested) throw new Error('MISSION_CANCEL_REQUESTED');
    if (mission.paused) return mission;
    this.bus.event('NOVA_OPERATOR_PAUSE', { missionId: id, payload: { note: String(note).slice(0, 1000) } });
    return this.get(id);
  }

  resumePaused(id, note = 'The operator resumes the mission from the Gameboard.') {
    const mission = this.get(id);
    if (!mission.paused) return mission;
    this.bus.event('NOVA_OPERATOR_PAUSE_END', { missionId: id, payload: { note: String(note).slice(0, 1000) } });
    return this.get(id);
  }

  requestCancel(id, note = 'The operator ends the mission from Aura.') {
    const mission = this.get(id);
    if (TERMINAL.has(mission.status)) return mission;
    this.bus.event('NOVA_CANCEL_REQUEST', {missionId:id,payload:{note:String(note).slice(0,1000)}});
    this.finishRequestedCancel(id);
    return this.get(id);
  }

  finishRequestedCancel(id) {
    const row=this.db.prepare('SELECT token FROM nova_sessions WHERE mission_id=?').get(id);
    const request=this.bus.lastMissionEvent(id,'NOVA_CANCEL_REQUEST');
    if (!request || row?.token || TERMINAL.has(this.bus.getMission(id).status)) return false;
    this.resolve(id,{decision:'cancel',note:request.payload.note,authority:'operator'});
    return true;
  }

  // Only Core's internal resolver may act as Aura. The public compatibility
  // route cannot impersonate it by supplying authority in a request body.
  resolveAutomatic(id, verdict) { return this.resolve(id, { ...verdict, authority: 'aura' }, true); }

  // A durable mission can outlive its Nova session row (restart, upgrade,
  // partial restore). The approval list is built from the durable mission,
  // so offering Resume and then dying with NOVA_MISSION_NOT_FOUND stops the
  // operator for a bookkeeping gap. Recreate the session idempotently from
  // the saved mission payload and let the same operator decision apply;
  // never ask the operator to approve the same thing again. Only Nova
  // missions are recreated here; another executor's mission is an exact
  // error, not a silent takeover. Money/spend gates below are untouched.
  ensureSessionForDecision(id) {
    try { return this.get(id); }
    catch (error) {
      if (error?.message !== 'NOVA_MISSION_NOT_FOUND') throw error;
      const base = this.bus.getMission(id);
      if (!base || !String(base.goal || '').trim()) throw error;
      const executor = String(base.metadata?.executor || 'nova');
      if (executorKind(executor) !== 'nova') throw new Error('MISSION_EXECUTOR_NOT_NOVA');
      this.db.prepare("INSERT OR IGNORE INTO nova_sessions(mission_id,phase) VALUES(?,'READY')").run(id);
      this.bus.event('NOVA_SESSION_RECREATED', { missionId: id, payload: { reason: 'operator-decision', executor } });
      return this.get(id);
    }
  }

  resolve(id, { decision, note, authority = 'operator' }, internal = false) {
    const mission = this.ensureSessionForDecision(id);
    if (TERMINAL.has(mission.status)) throw new Error('MISSION_TERMINAL');

    const normalizedAuthority = String(authority || 'operator').toLowerCase();
    if (normalizedAuthority === 'seer') throw new Error('SEER_RESOLUTION_DELEGATED_TO_AURA');
    if (normalizedAuthority !== 'operator' && !(internal && normalizedAuthority === 'aura')) throw new Error('INVALID_RESOLUTION_AUTHORITY');
    if (!['resume', 'cancel', 'confirm'].includes(decision) || typeof note !== 'string' || !note.trim()) throw new Error('OPERATOR_DECISION_REQUIRED');

    if (normalizedAuthority === 'aura') {
      if (!['confirm','resume'].includes(decision) || !/^auto-/i.test(note)) throw new Error('AURA_RESOLUTION_INVALID');
      if (mission.paused || mission.cancelRequested || mission.pendingOperatorAction || mission.spendApprovalPending || mission.hasUncertainOutcome) throw new Error('AURA_RESOLUTION_OPERATOR_BOUNDARY');
      if (decision === 'confirm' && mission.status !== 'AWAITING_VERIFICATION') throw new Error('AURA_RESOLUTION_AWAITING_VERIFICATION_REQUIRED');
    }

    if (decision === 'confirm' && mission.contract) {
      const status = mission.contractStatus;
      if (!status.machineVerified) throw new Error(`CONTRACT_VERIFICATION_INCOMPLETE:${status.missing.join(',')}`);
    }
    if (decision === 'confirm' && !mission.verifiedEvidenceRefs.length) throw new Error('VERIFIED_RECEIPT_REQUIRED');

    this.recoverExpired();
    // Duplicate delivery cannot renew a grant or reset an active mission's budget.
    if (decision === 'resume' && this.get(id).status === 'ACTIVE') return this.get(id);
    const row = this.db.prepare('SELECT token FROM nova_sessions WHERE mission_id=?').get(id);
    if (row.token) throw new Error('MISSION_BUSY');
    // Only an explicit operator note can approve one outgoing-spend action; automated
    // resolutions (SEER, the auto-approval policy) never carry the tag.
    if (decision === 'resume' && normalizedAuthority === 'operator' && SPEND_APPROVAL_TAG.test(note) && !/^auto-/i.test(note.trim())) {
      this.db.prepare('INSERT OR REPLACE INTO nova_spend_approvals(mission_id,approved_at,note) VALUES(?,?,?)').run(id, iso(), note.slice(0, 500));
    }
    // Automated resolutions (auto- notes, SEER) never reach this approval.
    if (decision === 'resume' && normalizedAuthority === 'operator' && !/^auto-/i.test(note.trim())) {
      this.db.prepare('UPDATE nova_action_gate SET approved_at=?,note=? WHERE mission_id=?').run(iso(), note.slice(0, 500), id);
    }
    if (decision !== 'resume') this.db.prepare('DELETE FROM nova_action_gate WHERE mission_id=?').run(id);
    this.setStatus(id, decision === 'confirm' ? 'DONE' : decision === 'cancel' ? 'CANCELLED' : 'ACTIVE');
    if (decision === 'resume' && normalizedAuthority === 'operator' && !/^auto-/i.test(note.trim()) && this.pauseState(id)) {
      this.bus.event('NOVA_OPERATOR_PAUSE_END', { missionId: id, payload: { note: 'Lifted by the operator decision to continue.' } });
    }
    this.db.prepare('UPDATE nova_sessions SET phase=?,failures=0 WHERE mission_id=?').run(decision === 'resume' ? 'READY' : 'CLOSED', id);
    // Automated resumes (auto-approval policy) never extend the budget; only the operator's own decision does.
    if (decision === 'resume' && normalizedAuthority === 'operator' && !/^auto-/i.test(note.trim())) {
      this.db.prepare('UPDATE nova_sessions SET budget_turn_base=turn,budget_started_at=?,budget_active_ms=0,budget_touched_at=? WHERE mission_id=?').run(this.now(), this.now(), id);
    }
    // Keep the existing event stream for recovery accounting; actor is now truthful.
    this.bus.event('NOVA_OPERATOR_RESOLUTION', {
      missionId: id,
      payload: { decision, note, authority: normalizedAuthority },
    });
    return this.get(id);
  }

  // The action a blocked mission is waiting for the operator to approve, if any.
  pendingOperatorAction(id) {
    const gate = this.db.prepare('SELECT task_hash,reason,requested_at FROM nova_action_gate WHERE mission_id=? AND approved_at IS NULL').get(id);
    return gate ? { id: `${id}:${gate.task_hash}:${gate.requested_at}`, reason: gate.reason, requestedAt: gate.requested_at } : null;
  }

  setStatus(id, status) { this.db.prepare('UPDATE missions SET status=?,updated_at=? WHERE id=?').run(status, iso(), id); }
}

export function mountNovaMissionRoutes(app, requireAuth, control, onUpdate = () => {}) {
  const route = fn => (req, res) => {
    try { const data = fn(req); onUpdate(); res.json({ success: true, ...data }); }
    catch (e) { res.status(409).json({ success: false, error: e.message }); }
  };
  const root = '/api/connected/nova';
  // No mission mutation or update callbacks: health is an observation, not an execution event.
  app.get(`${root}/executor-health`, requireAuth, (_req, res) =>
    res.json({ success: true, ...control.localExecutorHealth() }));
  app.post(`${root}/executor-health`, requireAuth, (req, res) => {
    try { res.json({ success: true, ...control.observeLocalExecutor(req.body?.executor) }); }
    catch (error) { res.status(409).json({ success: false, error: error.message }); }
  });
  app.get(`${root}/current`, requireAuth, route(req => ({ mission: control.current(req.query?.executor ? String(req.query.executor) : null) })));
  app.post(`${root}/missions`, requireAuth, route(req => ({ mission: control.create(req.body || {}) })));
  app.get(`${root}/missions/:id`, requireAuth, route(req => ({ mission: control.get(req.params.id) })));
  app.post(`${root}/release-orphaned-planning`, requireAuth, route(req => control.releaseOrphanedPlanning(req.body?.owner)));
  app.post(`${root}/missions/:id/cancel`, requireAuth, route(req => ({ mission: control.requestCancel(req.params.id, req.body?.note || 'Parent mission cancellation propagated by SEER.') })));
  app.post(`${root}/missions/:id/claim`, requireAuth, route(req => control.claim(req.params.id, req.body?.owner, req.body?.executor ?? null)));
  app.post(`${root}/missions/:id/preflight`, requireAuth, route(req => control.preflight(req.params.id, req.body || {})));
  app.post(`${root}/missions/:id/begin`, requireAuth, route(req => ({ task: control.begin(req.params.id, req.body || {}) })));
  app.post(`${root}/missions/:id/finish`, requireAuth, route(req => ({ mission: control.finish(req.params.id, req.body || {}) })));
  app.post(`${root}/missions/:id/release`, requireAuth, route(req => ({ mission: control.release(req.params.id, req.body || {}) })));
  app.post(`${root}/missions/:id/resolve`, requireAuth, route(req => ({ mission: control.resolve(req.params.id, req.body || {}) })));
}

