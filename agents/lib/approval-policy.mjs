// Earned-trust auto-resolution for durable Nova missions.
// Operator decisions: 2026-09-25 "fewer approvals now that the agents follow the rules";
// later the same day "level 5: SEER sets sub-goals and approves everything except outgoing spend,
// focused on the set goal; agents may update the rules when I grant it".
//
// Level (JACO_AUTO_APPROVE_LEVEL, or the policy file's "level" when rule edits are granted)
//   Unset means the highest level (5); the operator lowers it with JACO_AUTO_APPROVE_LEVEL. An invalid value means 0.
//   0  off: everything waits for the operator
//   1  confirm verified read-only completions; resume a BLOCKED mission once after a transient failure
//   2  + confirm verified code work when the coding contract is machine-verified (merge still needs green CI);
//        an autonomous coding contract keeps resuming after failures until its budget is used up
//   3  + confirm any verified completion; resume once after any non-policy failure
//   4  + approve typed jobs waiting in the approval gate
//   5  + approve staged MCP sources (full autonomy)
//
// Hard limits at every level, not editable by agents:
//   - anything that looks like outgoing spend (payments, purchases, payouts, subscriptions, top-ups)
//   - uncertain outcomes (interrupted execution, outcomeUnknown): resuming could repeat a mutation
//   - failures raised by a safety policy (payment/secret shell policy, origin denial, payment required)
//   - actions that are hard to undo or visible to others (agents/lib/operator-action-guard.mjs)
import fs from 'node:fs';
import path from 'node:path';

export const READ_ONLY_TASKS = new Set([
  'detect-surfaces', 'health-check', 'check-revenue', 'browser-survey-site', 'web-fetch',
  'desktop-windows', 'desktop-observe', 'windows-wmi-read', 'screenshot', 'get-cursor',
  'repo-list', 'repo-read', 'git-status', 'git-diff', 'mcp-call', 'skill-load', 'propose-tool',
]);
// A contracted repo-service start/status/stop is bounded to the registered local worktree service.
export const VERIFIED_CODE_TASKS = new Set(['repo-write', 'repo-edit', 'repo-test', 'repo-service', 'git-commit']);
// Unambiguous spend vocabulary: always blocks, no matter the surrounding text.
export const OUTGOING_SPEND = /\b(pay|payment|payout|purchase|buy|subscri(be|ption)|top[- ]?up|send (money|funds)|refund|x402|skyfire|invoice (a|the) vendor|checkout\.sessions?\.create)\b|betal|köp|prenumerer|utbetal/i;
// Ambiguous vocabulary that also has common non-financial engineering meanings (data transfer,
// crypto wallet *research*, battery charge, file/API withdraw-style naming). These only block when
// they co-occur with an actual financial-context cue nearby, so "data transfer" or "wallet address
// analysis" (a read-only research task) doesn't force operator confirmation forever.
const AMBIGUOUS_SPEND_TERM = /\b(transfer|wallet|withdraw|charge)\b|överför/i;
const FINANCIAL_CONTEXT = /[$€£]|\bUSD\b|\bSEK\b|\bEUR\b|\bGBP\b|\bmoney\b|\bfunds?\b|\bbank\b|\baccount\b|\bcredit card\b|\bcard number\b|\binvoice\b|\bpengar\b|\bkonto\b|\bkort\b/i;
const TRANSIENT = /fetch failed|NOVA_LEASE_BUSY|timeout|timed out|ECONNRESET|ECONNREFUSED|UNBALANCED_JSON|EMPTY_CONTENT|all_providers_failed|\b429\b|\b503\b/i;
export const POLICY_BLOCK = /PAYMENT|SECRET_POLICY|ORIGIN_DENIED|Payment Required|SPEND|MANDATE|OPERATOR_APPROVAL_REQUIRED/i;
// An exhausted coding budget only re-blocks on the next turn: an automated resume never extends it
// (novaMissionControl.resolve), so resuming it would only spend a planner call.
export const BUDGET_EXHAUSTED = /CODING_CONTRACT_\w*(BUDGET|DURATION)_EXCEEDED/;
const CAPABILITY_GAP = /PLANNER_BLOCKED|UNKNOWN_TASK_TYPE|WORKER_KEY_MISSING/;

// An unchanged failure cannot be fixed by replaying the same command.
// Only verified, potentially corrective actions reset this streak. Read-only
// receipts and aggregate counters are not evidence of a repair.
const POSSIBLE_REPAIRS = new Set(['repo-write', 'repo-edit', 'git-commit', 'shell', 'local-write']);
const errorSignature = value => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 240);

export function repeatedUnrepairedFailure(receipts = [], lastError = '') {
  const target = errorSignature(lastError);
  if (!target || TRANSIENT.test(target)) return false;
  let count = 0;
  for (const receipt of [...receipts].reverse()) {
    if (receipt?.ok === true && receipt.verified === true && POSSIBLE_REPAIRS.has(receipt.type)) return false;
    if (receipt?.ok !== false || receipt.outcomeUnknown === true) continue;
    if (errorSignature(receipt.error) !== target) return false;
    if (++count >= 2) return true;
  }
  return false;
}
export const MAX_AUTO_RESUMES = 1;
export const MAX_LEVEL = 5;

const clampLevel = value => {
  const level = Number(value);
  return Number.isInteger(level) && level >= 0 && level <= MAX_LEVEL ? level : null;
};

export function policyFilePath(root = process.env.JACO_WORKSPACE_ROOT || process.cwd()) {
  return path.join(root, '.jaco', 'policy', 'approval-policy.json');
}

// Effective policy: .env level, overridden by the policy file only when the operator granted rule edits.
export function loadApprovalPolicy({ env = process.env, file = policyFilePath() } = {}) {
  const envLevel = clampLevel(env.JACO_AUTO_APPROVE_LEVEL ?? MAX_LEVEL) ?? 0;
  const editsGranted = env.JACO_POLICY_EDIT_GRANT === '1';
  let fromFile = null;
  if (editsGranted) { try { fromFile = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {} }
  const fileLevel = clampLevel(fromFile?.level);
  return {
    level: fileLevel ?? envLevel,
    editsGranted,
    extraBlocked: Array.isArray(fromFile?.extraBlocked) ? fromFile.extraBlocked.map(String).slice(0, 50) : [],
    source: fileLevel != null ? 'policy-file' : 'env',
  };
}

export function autoApprovalLevel(env = process.env) {
  return clampLevel(env.JACO_AUTO_APPROVE_LEVEL ?? MAX_LEVEL) ?? 0;
}

// Agents (SEER, Aura) may change the rules only with the operator's grant; the hard limits above stay.
export function updateApprovalPolicy({ level, extraBlocked, reason, actor }, { env = process.env, file = policyFilePath() } = {}) {
  if (env.JACO_POLICY_EDIT_GRANT !== '1') throw new Error('POLICY_EDIT_NOT_GRANTED');
  if (!String(reason || '').trim()) throw new Error('POLICY_REASON_REQUIRED');
  const current = loadApprovalPolicy({ env, file });
  const next = {
    level: level === undefined ? current.level : clampLevel(level),
    extraBlocked: Array.isArray(extraBlocked) ? extraBlocked.map(String).slice(0, 50) : current.extraBlocked,
  };
  if (next.level == null) throw new Error('POLICY_LEVEL_INVALID');
  let history = [];
  try { history = JSON.parse(fs.readFileSync(file, 'utf8')).history || []; } catch {}
  history.push({ at: new Date().toISOString(), actor: String(actor || 'agent'), reason: String(reason).slice(0, 500), from: current.level, to: next.level });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...next, history: history.slice(-100) }, null, 2));
  return { ...next, previousLevel: current.level };
}

// Operator 2026-10-09: "the spend stop does not count our LLM APIs". JACO's own model usage (DeepSeek,
// Groq, Ollama Cloud and the like) is bounded by the economic budget, not by the spend stop, so a clause
// about a model provider or API usage never makes a mission spend-related. Clauses are cut at punctuation and
// at and/then/och/sedan, so "use DeepSeek, then pay the invoice" still stops at the payment.
const LLM_API = /\b(deepseek|groq|openai|ollama|openrouter|anthropic|claude|gemini|qwen|mistral|hugging ?face|llm|språkmodell|language model|inference|tokens?|api[- ]?(keys?|nycklar|nyckel|kostnad(er)?|costs?|usage|credits?|saldo|balance))\b/i;
const withoutLlmApi = text => String(text || '').split(/[.!?;,\n]+|\b(?:and|then|och|sedan|därefter)\b/i).filter(clause => clause && !LLM_API.test(clause)).join('. ');

// What the operator asks for, not which words the goal contains: "help us get paying members" or "fix the buy button"
// orders no payment. A clause that starts with the order itself ("pay the invoice", "please buy", "köp en domän") does.
// The payment itself is stopped per action by spendGuard.mjs and operator-action-guard.mjs, whatever the goal says.
const ASKING = /^(?:[\s\-*•\d.)]+|(?:please|kindly|go|vänligen|snälla|aura|jaco|now|nu|also|också)\s+|(?:can|could|would) you\s+|(?:kan|kunde|skulle) du\s+|(?:i|we) (?:want|need|have) (?:you )?to\s+|(?:i|we)(?:'d| would) like (?:you )?to\s+|(?:jag|vi) vill att du\s+|(?:jag|vi) (?:vill|ska|behöver|måste)\s+|(?:du ska|you should|you must|help me(?: to)?|hjälp mig(?: att)?|let's)\s+)+/i;
const PAY_ORDER = /^(?:pay|purchase|buy|subscribe|top[- ]?up|send (?:money|funds)|refund|betala?|köpa?|inköp|prenumerera?|beställa?|utbetala?|återbetala?)(?![\p{L}\p{N}-])/iu;
// The same order said with a noun: "make a payment", "renew the subscription", "gör en betalning".
const NOUN_ORDER = /^(?:(?:make|send|complete|arrange|place|authori[sz]e|gör|skicka|genomför|lägg)\s+(?:\S+\s+){0,3}?(?:payment|purchase|order|payout|refund|betalning|beställning|köp|utbetalning)|(?:renew|upgrade|start|extend|förnya|uppgradera|teckna|förläng)\s+(?:\S+\s+){0,3}?(?:subscription|licen[sc]e|membership|domain|paid plan|prenumeration\p{L}*|abonnemang\p{L}*|licens\p{L}*|domän\p{L}*))(?=\s*$|\s+(?:of|for|to|from|with|on|before|until|now|till|åt|för|på|av|hos|från|innan|nu|\d|[$€£]))/iu;
const MOVE_ORDER = /^(?:transfer|withdraw|charge|överföra?)(?![\p{L}\p{N}-])/iu;
const ordersPayment = goal => String(goal || '').split(/[.!?;:,\n]+|\b(?:and|then|och|sedan|därefter)\b/i).some(part => {
  const clause = part.replace(ASKING, '').trim();
  return ((PAY_ORDER.test(clause) || NOUN_ORDER.test(clause)) && !LLM_API.test(clause)) || (MOVE_ORDER.test(clause) && FINANCIAL_CONTEXT.test(clause));
});
const spendWords = text => OUTGOING_SPEND.test(text) || (AMBIGUOUS_SPEND_TERM.test(text) && FINANCIAL_CONTEXT.test(text));
const matchesExtra = (text, extraBlocked) => extraBlocked.some(pattern => { try { return new RegExp(pattern, 'i').test(text); } catch { return text.includes(pattern); } });

function spendRelated(mission, extraBlocked = []) {
  // Reading or editing code about payments moves no money; only steps that act on something outside are looked at.
  const acts = (mission.receipts || []).filter(r => !READ_ONLY_TASKS.has(r?.type) && !VERIFIED_CODE_TASKS.has(r?.type))
    .map(r => `${r?.type || ''} ${r?.expectedOutcome || ''}.`).join(' ');
  return ordersPayment(mission.goal) || spendWords(withoutLlmApi(acts)) || matchesExtra(`${mission.goal || ''} ${acts}`, extraBlocked);
}

// Returns { decision, note } or null (leave it for the operator).
// lastError: the mission's latest planning/action error (from runtime events); autoResumes: prior auto-resumes.
// The note of the one automatic resume after a claim check found the answer contradicted by its own
// evidence: Nova gets the review (mission.answerReview) and corrects the answer once; a second failed
// check goes to the operator.
export const CLAIM_RESUME_NOTE = 'auto-resumed: answer contradicted by its own evidence';
// A step of a Gameboard goal is sent back this many times when its answer does not show the result; then the board
// replans the step (novaBoardAgent.mjs) instead of leaving it for the operator.
export const BOARD_CORRECTIONS = 2;

// The graph is a strategy projection, not a second approval authority.
export function graphAllowsAutomaticCompletion(mission, graph) {
  if (mission?.source !== 'seer-mission-graph') return true;
  const parent = mission.metadata?.parent;
  if (!parent?.graphId || !parent?.nodeKey || graph?.id !== parent.graphId) return false;
  if (!['ACTIVE','NEEDS_REPLAN'].includes(graph.status) || graph.policy?.outcome_unknown) return false;
  if (graph.policy?.autonomy !== 'closed-loop' || graph.policy?.operator_confirmation_required_for_release === true) return false;
  return Array.isArray(graph.nodes) && graph.nodes.some(node =>
    node.key === parent.nodeKey && node.nova_mission_id === mission.id && ['DISPATCHED','RUNNING'].includes(node.status));
}

export function autoResolution(mission = {}, { level = 0, autoResumes = 0, lastError = '', extraBlocked = [], evidence = null, claimCheck = null, claimResumes = 0, graph = null } = {}) {
  if (level <= 0 || !mission?.id || mission.paused || mission.cancelRequested || mission.pendingOperatorAction || mission.spendApprovalPending) return null;
  if (spendRelated(mission, extraBlocked)) return null;
  const status = String(mission.status || '').toUpperCase();
  const receipts = Array.isArray(mission.receipts) ? mission.receipts : [];
  const uncertain = mission.phase === 'INTERRUPTED' || receipts.some(r => r?.outcomeUnknown === true || (r?.ok === true && r?.verified !== true));
  if (uncertain) return null;

  if (status === 'AWAITING_VERIFICATION') {
    if (!graphAllowsAutomaticCompletion(mission, graph)) return null;
    if (mission.source === 'seer-mission-graph' && mission.contract?.execution?.autonomous === false) return null;
    const done = receipts.filter(r => r?.ok === true);
    // A Gameboard step is done when its answer cites verified steps and nothing speaks against the objective.
    if (mission.source === 'gameboard' && (!done.length || !evidence?.cited?.length || evidence.ok !== true || claimCheck?.ok !== true)) {
      return claimResumes < BOARD_CORRECTIONS ? { decision: 'resume', note: `${CLAIM_RESUME_NOTE}: the result of the step is not shown yet` } : null;
    }
    // Citing a verified receipt does not show that the objective was reached. Only a judge's explicit "met" confirms the
    // step; a missing, old or partial verdict leaves it to the operator.
    if (mission.source === 'gameboard' && claimCheck?.objective?.verdict !== 'met') return null;
    if (!done.length || done.some(r => r.verified !== true)) return null;
    // An answer that cites a step that does not exist or is unverified goes to the operator.
    if (evidence?.cited?.length && evidence.ok !== true) return null;
    // An answer whose claims its evidence does not support is sent back to Nova once, then to the operator.
    if (claimCheck && claimCheck.ok !== true) {
      const problems = (claimCheck.unsupportedFacts?.length || 0) + (claimCheck.contradicted?.length || 0);
      if (problems && claimResumes < 1) return { decision: 'resume', note: `${CLAIM_RESUME_NOTE}: ${problems} claim(s) to correct` };
      return null;
    }
    if (mission.contract && mission.contractStatus?.machineVerified !== true) return null;
    const types = done.map(r => String(r.type || ''));
    if (types.every(t => READ_ONLY_TASKS.has(t))) return { decision: 'confirm', note: `auto-approved (level ${level}): ${done.length} verified read-only receipt(s)` };
    if (level >= 2 && types.every(t => READ_ONLY_TASKS.has(t) || VERIFIED_CODE_TASKS.has(t)) &&
        (!types.includes('repo-service') || mission.contract?.execution?.autonomous === true)) {
      return { decision: 'confirm', note: `auto-approved (level ${level}): verified code work; merge still requires green CI` };
    }
    if (level >= 3) return { decision: 'confirm', note: `auto-approved (level ${level}): ${done.length} verified receipt(s), no outgoing spend` };
    return null;
  }

  if (status === 'BLOCKED') {
    // Graph repair owns the next approach after an explicit replan request.
    // The completion resolver must not simultaneously restart the old child.
    if (mission.replanRequest) return null;
    if (['seer-mission-graph', 'gameboard'].includes(mission.source) && Number(mission.failures || 0) >= Number(mission.contract?.budget?.max_failures || 3) && receipts.some(r=>r.ok===false && !r.outcomeUnknown)) return null;
    const error = String(lastError || [...receipts].reverse().find(r => r?.error)?.error || '');
    // A missing capability or a planner refusal is not transient. Replaying the unchanged
    // mission cannot grant a tool; level 5 must not turn it into an infinite resume loop.
    if (!error || POLICY_BLOCK.test(error) || BUDGET_EXHAUSTED.test(error) || CAPABILITY_GAP.test(error)) return null;
    // Preserve the blocked mission for a different diagnosis instead of
    // blindly repeating a deterministic command failure for a third time.
    if (repeatedUnrepairedFailure(receipts, error)) return null;
    // Operator 2026-10-02: an autonomous coding contract is the authority to keep working. Within it,
    // failures are retried without approvals; the contract budget (steps, tool calls, time) bounds the
    // retries, and when it is used up the mission stops for the operator (BUDGET_EXHAUSTED above).
    // A planner that says the goal is unreachable, or a missing capability, still gets one retry only.
    // Rejected plans do not consume steps, so retries are also capped from the contract itself: each
    // block takes max_failures failed turns, so max_steps / max_failures resumes cover the step budget.
    // autoResumes counts only since the operator's last own decision.
    const budget = mission.contract?.budget || {};
    const contractResumes = Math.ceil((Number(budget.max_steps) || 40) / Math.max(1, Number(budget.max_failures) || 3));
    if (level >= 2 && mission.contract && mission.contract.execution?.autonomous !== false && autoResumes < contractResumes) {
      return { decision: 'resume', note: `auto-resumed (level ${level}): within the autonomous coding contract after "${error.slice(0, 120)}"` };
    }
    if (autoResumes >= MAX_AUTO_RESUMES) return null;
    if (TRANSIENT.test(error) || level >= 3) {
      return { decision: 'resume', note: `auto-resumed (level ${level}): ${TRANSIENT.test(error) ? 'transient' : 'recoverable'} failure "${error.slice(0, 120)}"` };
    }
  }
  return null;
}

// Non-mission gates (typed jobs, staged MCP sources): approved from level 4 / 5, never when spend-related.
export function autoApproveGate(kind, description = '', { level = 0, extraBlocked = [] } = {}) {
  // A job or source describes the action itself, so every spend word in it counts.
  if (spendWords(withoutLlmApi(description)) || matchesExtra(description, extraBlocked)) return false;
  if (kind === 'JOB') return level >= 4;
  if (kind === 'MCP_SOURCE') return level >= 5;
  return false;
}
