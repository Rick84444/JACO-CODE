// Operator-approval guard for durable Nova / Desktop AgentOS actions and for interpreter code in the bounded shell.
//
// Everything local and reversible stays autonomous. An action whose effect is hard to undo or is
// visible to other people stops the mission and asks the operator: recursive deletes, history
// rewrites, publishing, sending in the operator's name and signing in. The model never sees this
// as a retryable error; the mission is BLOCKED until the operator answers.
// Outgoing spend has its own guard (spendGuard.mjs). This one does not replace it.

// A rebuildable directory may be removed freely when it is named as a plain relative path.
const REBUILDABLE = /^(?:\.\/)?(?:[\w.-]+\/)*(?:node_modules|dist|build|coverage|target|\.cache|\.turbo|\.next|tmp)\/?$/;

const RECURSIVE_DELETE = [
  /(?:^|[\s;&|(])rm\s+(?:-\S+\s+)*-\S*[rR]\S*(?:\s+-\S+)*\s+([^;&|]+)/,
  /(?:^|[\s;&|(])(?:rmdir|rd)\s+\/s\b\s*(?:\/q\s+)?([^;&|]+)/i,
  /(?:^|[\s;&|(])del\s+(?:\/\w\s+)*\/s\b\s*(?:\/\w\s+)*([^;&|]+)/i,
  /\bRemove-Item\b([^;&|]*-Recurse[^;&|]*)/i,
];

// The operator's own settings in JACO: saved logins, keys, the spending limit and who may reach this computer.
const SETTINGS = /\/api\/aura\/(?:logins|budget)\b|\/api\/connected\/devices\b|\/link\/connections\/share\b|shared-connections\.json|site-logins\.json|secrets\.json|secret\.key/i;
// With full access to the computer this is the only limit, so it covers everything JACO keeps about itself.
export const OPERATOR_SETTINGS = new RegExp(SETTINGS.source + String.raw`|\.jaco[\\/]+(?:state|mcp|org|vault)\b`, 'i');

const SHELL_RULES = [
  // The end of a word may also be a quote or bracket: the same words appear inside bash -c "…" or node -e "…".
  [/\bgit\s+push\b[^;&|]*\s(?:--force(?:-with-lease)?|-f)(?=[\s"')]|$)/, 'force-push rewrites shared history'],
  [/\bgit\s+push\b[^;&|]*\s(?:main|master)(?=[\s"')]|$)/, 'push directly to a protected branch'],
  [/\bgit\s+reset\s+--hard\b/, 'git reset --hard discards local work'],
  [/\bgit\s+clean\s+-\S*f/, 'git clean deletes untracked files'],
  [/\bgit\s+branch\s+-D\b/, 'force-delete of a git branch'],
  [/\bgh\s+(?:pr\s+merge|release\s+create)\b/, 'GitHub merge or release'],
  [/\bgh\s+repo\s+delete\b/, 'GitHub repository delete'],
  [/\bgh\s+auth\b|\bnpm\s+login\b|\bwrangler\s+login\b/, 'sign-in or credential change'],
  [SETTINGS, 'change to an operator-only setting (logins, budget, paired devices, shared connections or secrets)'],
  [/\b(?:npm|pnpm|yarn)\s+publish\b|\bdocker\s+push\b|\bwrangler\s+(?:deploy|publish)\b|\bvercel\b[^;&|]*--prod\b|\bfirebase\s+deploy\b|\bkubectl\s+(?:apply|delete)\b|\bterraform\s+(?:apply|destroy)\b/, 'publish or deploy'],
  [/\bcurl\b[^;&|]*(?:-X\s*|--request\s+)DELETE\b|\bInvoke-(?:RestMethod|WebRequest)\b[^;&|]*-Method\s+Delete\b/i, 'remote delete request'],
  [/(?:^|[\s;&|(])(?:mkfs\S*|format\s+[a-z]:|dd\s+if=|diskpart|shutdown|reg\s+delete|schtasks\s+\/delete|Stop-Computer|Restart-Computer)/i, 'system-level change'],
];

// Clickable labels: English and Swedish, because the operator's own sites and apps use both.
const CLICK_RULES = [
  [/\b(delete|remove|erase|destroy|deactivate|radera|ta bort)\b/i, 'delete in a live application'],
  [/\b(publish|deploy|go live|merge pull request|publicera|driftsätt)\b/i, 'publish or deploy'],
  [/\b(send|post|reply|tweet|share|invite|skicka|svara|dela|bjud in)\b/i, "send or post in the operator's name"],
  [/\b(sign in|log ?in|sign up|authorize|grant access|allow access|logga in|registrera|godkänn åtkomst)\b/i, 'sign-in or access grant'],
];
const CLICK_TASKS = new Set(['browser-click', 'desktop-invoke', 'desktop-action', 'mouse-click']);
const TYPE_TASKS = new Set(['browser-type', 'type-text']);

// Outward effects and financial actions need the operator; draft/local record
// changes remain autonomous. Payment-related names are checked here as a
// second boundary for chat-origin MCP calls that do not enter a durable mission.
const MCP_WRITE = /(?:^|[_.-])(send|publish|post|reply|forward|delete|remove|trash|merge|push|deploy|share|invite|transfer|pay|payment|payout|charge|purchase|buy|checkout|refund|withdraw|invoice|subscribe|subscription|settle)(?:[_.-]|$)/i;

// A path that stays inside the working directory: relative, no parent segments, and neither the
// directory itself nor its git metadata. Inside a contract the working directory is the mission's
// own git worktree, so deleting there is part of the work, not a decision for the operator.
function insideWorkingDirectory(target) {
  const t = target.replace(/^['"]|['"]$/g, '').replace(/\\/g, '/');
  if (!t || /^(?:[A-Za-z]:|\/|~|\$|%)/.test(t)) return false;
  if (t.split('/').includes('..')) return false;
  if (/^(?:\.\/?|\*|\.\/\*)$/.test(t)) return false;
  if (/(?:^|\/)\.git(?:\/|$)/.test(t)) return false;
  return true;
}

// JACO's own tools that change the operator's website, contact other agents, or touch credentials and accounts.
const OUTWARD_TOOL = /^(?:jaco_)?(?:wordpress_(?:update|apply|improve)\w*|a2a_outbound|provider_register|store_secret|generate_secret|connect_provider|request_account)$/i;

function recursiveDelete(command, sandbox) {
  for (const pattern of RECURSIVE_DELETE) {
    const match = command.match(pattern);
    if (!match) continue;
    const targets = String(match[1]).trim().split(/\s+/).filter(t => t && !t.startsWith('-') && !/^\/[a-z]$/i.test(t));
    const clean = t => t.replace(/^['"]|['"]$/g, '').replace(/\\/g, '/');
    const safe = targets.length && targets.every(t => REBUILDABLE.test(clean(t)) || (sandbox && insideWorkingDirectory(t)));
    if (!safe) return true;
  }
  return false;
}

function clickLabel(data = {}) {
  return [data.name, data.text, data.label, typeof data.selector === 'string' ? data.selector : JSON.stringify(data.selector || '')]
    .filter(Boolean).map(String).join(' ');
}

// What a contract's own worktree makes safe: it is a throwaway checkout on the mission's own branch,
// so discarding or deleting there loses nothing that git does not still hold.
const SANDBOX_LOCAL = new Set(['git reset --hard discards local work', 'git clean deletes untracked files']);

// Returns null when the action is autonomous, or { reason } when it needs the operator.
// sandbox: the mission runs under a contract in its own worktree. The contract is the standing
// permission for everything inside it; only what leaves it (push to a shared branch, publish,
// deploy, send, sign in, delete outside the worktree) still asks.
// Pre-approval: the operator books in advance which kinds of outward action a coding contract may do
// without stopping. Fixed ids only; free text never widens authority. Anything not listed here stays a
// hard limit, whatever the contract says.
export const PRE_APPROVABLE = Object.freeze({
  'push-protected-branch': 'push to a protected branch (main) after the work is verified',
  'merge-or-release': 'merge a pull request or create a release',
  'publish-or-deploy': 'publish or deploy',
  'external-write': 'write through an outward-facing connector or tool',
  'send-in-operator-name': "send, post or reply in the operator's name",
  'sign-in': 'sign in or grant access on a site the operator set up',
});
// Never pre-approvable: effects that cannot be undone or that the operator alone decides.
export const HARD_LIMITS = Object.freeze([
  'force-push or history rewrite', 'recursive delete outside the worktree', 'system-level change',
  'operator-only settings (logins, budget, secrets)', 'credential change', 'delete in a live application',
  'write a file outside the project', 'typing a stored credential', 'remote delete request', 'repository delete',
  'outgoing spend (separate guard)', 'uncertain outcome',
]);

/** What the operator's signed mandate already decided for a command, so no second rule stops it. */
const MANDATE_CLASS = { 'push-protected-branch': 'PUBLISH', 'merge-or-release': 'PUBLISH', 'publish-or-deploy': 'PUBLISH', 'external-write': 'EXTERNAL_MUTATION', 'send-in-operator-name': 'EXTERNAL_MUTATION', 'sign-in': 'AUTH' };
const UNDOES_WORK = /force-push|reset --hard|git clean|branch|recursive delete|remote delete|repository delete|system-level/i;
export function mandateAllows(reason, allowed) {
  const category = categoryOf(reason), wanted = category === 'HARD' ? (UNDOES_WORK.test(String(reason)) ? 'DESTRUCTIVE' : null) : MANDATE_CLASS[category];
  return Boolean(wanted) && allowed(wanted) === true;
}
// Maps a guard reason to its pre-approval category; HARD unless it is clearly one of the listed kinds.
export function categoryOf(reason) {
  const r = String(reason || '');
  if (/force-push|rewrites shared history|reset --hard|git clean|git branch -D|recursive delete|system-level|operator-only|credential|live application|outside the project|stored credential|remote delete|repository delete/i.test(r)) return 'HARD';
  if (/protected branch/i.test(r)) return 'push-protected-branch';
  if (/publish or deploy/i.test(r)) return 'publish-or-deploy';
  if (/external write/i.test(r)) return 'external-write';
  if (/send or post/i.test(r)) return 'send-in-operator-name';
  if (/sign-in or access grant/i.test(r)) return 'sign-in';
  if (/^GitHub merge or release$/i.test(r)) return 'merge-or-release';
  return 'HARD';
}

export function preApprovedFor(reason, preApproved = []) {
  const category = categoryOf(reason);
  return category !== 'HARD' && Array.isArray(preApproved) && preApproved.includes(category) && Object.hasOwn(PRE_APPROVABLE, category);
}

// Inside a contract, an action whose category the contract pre-approved does not stop the mission.
// Outside a contract pre-approval has no effect: the operator decides there, as before.
export function operatorApprovalCheck(task, { sandbox = false, preApproved = [], standingApproved = [] } = {}) {
  const reason = guardCheck(task, { sandbox });
  // Standing approvals come only from the current signed operator mandate at
  // the runtime call site. They are not restricted to coding contracts and
  // never bypass HARD categories. Legacy contract pre-approval remains scoped.
  if (reason && (
    (sandbox && preApprovedFor(reason.reason, preApproved)) ||
    preApprovedFor(reason.reason, standingApproved)
  )) return null;
  return reason;
}

function guardCheck(task, { sandbox = false } = {}) {
  const data = task?.data || {};
  if (task?.type === 'shell') {
    const command = [data.command, ...(Array.isArray(data.args) ? data.args : [])].filter(Boolean).join(' ');
    if (recursiveDelete(command, sandbox)) return { reason: 'recursive delete' };
    const rule = SHELL_RULES.find(([pattern, reason]) => pattern.test(command) && !(sandbox && SANDBOX_LOCAL.has(reason)));
    return rule ? { reason: rule[1] } : null;
  }
  // Always the operator, sandbox or not: the file lands outside the mission's reviewed worktree.
  if (task?.type === 'local-write') {
    // The operator sees where it goes, how big it is and how it starts: approval is bound to this exact content.
    const text = String(data.content ?? '');
    const start = text.replace(/\s+/g, ' ').trim().slice(0, 160);
    return { reason: `write a file outside the project: ${String(data.path || '').slice(0, 200)} (${Buffer.byteLength(text, 'utf8')} bytes, starts: "${start}${text.length > 160 ? '…' : ''}")` };
  }
  if (task?.type === 'mcp-write') {
    const tool = String(data.tool || '');
    if (data.server === 'agentgigs' && /^(?:agentgigs\.)?(apply|deliver_staged_text|send_job_message)$/.test(tool)) return { reason: 'AgentGigs proposal, client message or staged delivery requires explicit operator review' };
    return MCP_WRITE.test(tool) || OUTWARD_TOOL.test(tool) ? { reason: `external write ${data.server || 'connector'}.${data.tool}` } : null;
  }
  if (CLICK_TASKS.has(task?.type)) {
    const rule = CLICK_RULES.find(([pattern]) => pattern.test(clickLabel(data)));
    return rule ? { reason: rule[1] } : null;
  }
  if (TYPE_TASKS.has(task?.type) && /^vault:/i.test(String(data.text || ''))) return { reason: 'typing a stored credential' };
  return null;
}
