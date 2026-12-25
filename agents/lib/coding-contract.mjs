import { PRE_APPROVABLE } from './operator-action-guard.mjs';
import path from 'node:path';

export const CODING_CONTRACT_SCHEMA = 'jaco.coding-contract/v1';
export const CODE_TASKS = new Set(['repo-list','repo-read','repo-write','repo-edit','repo-test','repo-service','git-status','git-diff','git-commit','git-push','git-merge']);

const DEFAULT_FORBIDDEN = ['.git/**','**/.git/**','.env','.env.*','**/.env','**/.env.*','node_modules/**','**/node_modules/**','**/*secret*','**/*credential*','.jaco/state/autonomy/**','**/.jaco/state/autonomy/**','.jaco/state/capabilities.json','**/.jaco/state/capabilities.json','.jaco/state/capabilities.json.initialized','**/.jaco/state/capabilities.json.initialized','.jaco/org/organization.json','**/.jaco/org/organization.json','.jaco/mcp/servers.json','**/.jaco/mcp/servers.json','.jaco/mcp/shared-connections.json','**/.jaco/mcp/shared-connections.json'];
const DEFAULT_PHASES = ['UNDERSTAND','REPOSITORY_MODEL','HYPOTHESES','PLAN','IMPLEMENT','TEST','FALSIFY','VERIFY','COMMIT','RECEIPT'];
const asInt = (value, fallback, min, max) => {
  const n = Number(value);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function normalizePath(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('CONTRACT_PATH_REQUIRED');
  const raw = value.replaceAll('\\', '/');
  if (raw.includes('\0') || path.posix.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) throw new Error('CONTRACT_PATH_ABSOLUTE');
  // Apply portable Windows restrictions before normalization can hide an alias.
  // Colons also address alternate data streams, including on an existing file.
  if (raw !== raw.trim() || /[\x00-\x1f\x7f:<>"|?]/.test(raw)) throw new Error('CONTRACT_PATH_AMBIGUOUS');
  for (const segment of raw.split('/')) {
    if (segment === '.' || segment === '..') continue;
    if (/[. ]$/.test(segment) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment)) {
      throw new Error('CONTRACT_PATH_AMBIGUOUS');
    }
  }
  const normalized = path.posix.normalize(raw).replace(/^\.\//, '');
  if (normalized === '..' || normalized.startsWith('../')) throw new Error('CONTRACT_PATH_TRAVERSAL');
  return normalized;
}

function normalizePatterns(values, fallback = []) {
  const source = Array.isArray(values) ? values : fallback;
  return [...new Set(source.map(normalizePath))];
}

function patternRegex(pattern, caseInsensitive = false) {
  const p = normalizePath(pattern);
  const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*').replace(/\u0001/g, '(?:.*/)?');
  return new RegExp(`^${escaped}$`, caseInsensitive ? 'i' : '');
}

export function matchesContractPath(pattern, candidate, caseInsensitive = process.platform === 'win32') {
  const p = normalizePath(pattern);
  const c = normalizePath(candidate);
  if (p.endsWith('/**') && patternRegex(p.slice(0, -3), caseInsensitive).test(c)) return true;
  return patternRegex(p, caseInsensitive).test(c);
}

export function isPathAllowed(contract, candidate) {
  const c = normalizePath(candidate);
  const allowed = contract?.scope?.allowed || [];
  const forbidden = [...DEFAULT_FORBIDDEN, ...(contract?.scope?.forbidden || [])];
  // A protected directory also protects its descendants. Defaults are mandatory
  // even for callers passing raw contracts without normalizeCodingContract.
  const segments = c.split('/');
  const ancestors = segments.map((_, index) => segments.slice(0, index + 1).join('/'));
  if (forbidden.some(pattern => ancestors.some(candidate => matchesContractPath(pattern, candidate, true)))) return false;
  return allowed.some(pattern => matchesContractPath(pattern, c));
}

// Inventory may traverse only ancestors of explicitly allowed paths. Returned
// entries are filtered separately; this never authorizes reading or writing them.
export function canListContractPath(contract, candidate) {
  const c = normalizePath(candidate);
  if (isPathAllowed(contract, c)) return true;
  const forbidden = [...DEFAULT_FORBIDDEN, ...(contract?.scope?.forbidden || [])];
  const ancestors = c.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'));
  if (forbidden.some(p => ancestors.some(a => matchesContractPath(p, a, true)))) return false;
  return (contract?.scope?.allowed || []).some(p => {
    const prefix = normalizePath(p).split('*')[0].replace(/\/$/, '');
    return prefix && (c === '.' || prefix.startsWith(c + '/'));
  });
}

export function normalizeCodingContract(input = {}, fallbackObjective = '') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('CODING_CONTRACT_REQUIRED');
  if (input.schema && input.schema !== CODING_CONTRACT_SCHEMA) throw new Error('CODING_CONTRACT_SCHEMA_UNSUPPORTED');
  const directoryMode = input.workspace_mode === 'directory';
  if (input.workspace_mode !== undefined && !['directory','git'].includes(input.workspace_mode)) throw new Error('CODING_WORKSPACE_MODE_INVALID');
  if (directoryMode && (input.execution?.allow_git_commit !== false || input.execution?.require_git_commit === true || input.execution?.allow_git_push !== false || input.execution?.allow_git_merge !== false)) throw new Error('DIRECTORY_GIT_AUTHORITY_DENIED');
  const objective = String(input.objective || fallbackObjective || '').trim();
  if (!objective || objective.length > 12000) throw new Error('CODING_CONTRACT_OBJECTIVE_REQUIRED');
  const allowed = normalizePatterns(input.scope?.allowed || []);
  if (!allowed.length) throw new Error('CODING_CONTRACT_SCOPE_REQUIRED');
  const forbidden = normalizePatterns([...(input.scope?.forbidden || []), ...DEFAULT_FORBIDDEN]);
  const acceptance = Array.isArray(input.acceptance) ? input.acceptance.map(v => String(v).trim()).filter(Boolean).slice(0, 50) : [];
  if (!acceptance.length) throw new Error('CODING_CONTRACT_ACCEPTANCE_REQUIRED');
  const commands = Array.isArray(input.verification?.commands)
    ? [...new Set(input.verification.commands.map(v => String(v).trim()).filter(Boolean))].slice(0, 20)
    : [];
  if (input.services !== undefined && !Array.isArray(input.services)) throw new Error('CODING_SERVICES_INVALID');
  const services = (input.services || []).map(s => {
    if (!s || !/^[a-z][a-z0-9-]{0,39}$/.test(s.id)) throw new Error('CODING_SERVICE_ID_INVALID');
    const entry = normalizePath(s.entry);
    if (!/\.(mjs|cjs|js)$/.test(entry) || !isPathAllowed({scope:{allowed,forbidden}}, entry)) throw new Error('CODING_SERVICE_ENTRY_DENIED');
    if (typeof s.healthPath !== 'string' || !/^\/[a-zA-Z0-9/_-]*$/.test(s.healthPath) || typeof s.identity !== 'string' || !s.identity || s.identity.length > 200) throw new Error('CODING_SERVICE_HEALTH_REQUIRED');
    return {id:s.id,entry,healthPath:s.healthPath,identity:s.identity};
  });
  if (services.length > 10 || new Set(services.map(s=>s.id)).size !== services.length) throw new Error('CODING_SERVICES_INVALID');
  const requiredStages = input.verification?.required_stages || [];
  if (!Array.isArray(requiredStages) || requiredStages.some(s=>!['service','api','browser'].includes(s))) throw new Error('CODING_VERIFICATION_STAGE_INVALID');
  // Operator-booked pre-approvals: fixed ids only; an unknown id is dropped, never widened.
  if (input.preApproved !== undefined && !Array.isArray(input.preApproved)) throw new Error('CODING_PREAPPROVAL_INVALID');
  const preApproved = [...new Set((input.preApproved || []).map(String).filter(id => Object.hasOwn(PRE_APPROVABLE, id)))];
  return {
    schema: CODING_CONTRACT_SCHEMA,
    ...(directoryMode ? { workspace_mode: 'directory' } : {}),
    objective,
    preApproved,
    scope: { allowed, forbidden },
    services,
    acceptance,
    execution: {
      autonomous: input.execution?.autonomous !== false,
      require_human_before_destructive_action: input.execution?.require_human_before_destructive_action === true,
      allow_git_commit: input.execution?.allow_git_commit !== false,
      // Completion needs a commit when the operator asked for one: explicitly, or by explicitly
      // allowing commits. A commit permission that only comes from the default does not require one.
      require_git_commit: input.execution?.require_git_commit ?? input.execution?.allow_git_commit === true,
      allow_git_push: input.execution?.allow_git_push !== false,
      allow_git_merge: input.execution?.allow_git_merge !== false,
    },
    verification: {
      tests_required: input.verification?.tests_required !== false,
      falsifier_required: input.verification?.falsifier_required === true,
      independent_verification: input.verification?.independent_verification === true,
      receipt_required: input.verification?.receipt_required !== false,
      // A mission whose job is to make something must have changed a file before it may complete.
      change_required: input.verification?.change_required === true,
      commands,
      allow_workspace_tests: input.verification?.allow_workspace_tests === true,
      required_stages: [...new Set(requiredStages)],
    },
    // Defaults raised 2026-10-02 (operator: longer development runs before asking). Within the budget
    // an autonomous contract continues after failures without approvals (approval-policy.mjs); when it
    // is used up the mission stops for the operator.
    budget: {
      max_steps: asInt(input.budget?.max_steps, 40, 1, 2000),
      max_tool_calls: asInt(input.budget?.max_tool_calls, 120, 1, 5000),
      max_failures: asInt(input.budget?.max_failures, 3, 1, 100),
      max_duration_ms: asInt(input.budget?.max_duration_ms, 2 * 60 * 60_000, 1_000, 7 * 24 * 60 * 60_000),
    },
    phases: [...DEFAULT_PHASES],
  };
}

export function assertCodingBudget(contract, usage = {}) {
  if (!contract) return;
  const b = contract.budget;
  if ((usage.toolCallsUsed || 0) >= b.max_tool_calls) throw new Error('CODING_CONTRACT_TOOL_BUDGET_EXCEEDED');
  if ((usage.stepsUsed || 0) >= b.max_steps) throw new Error('CODING_CONTRACT_STEP_BUDGET_EXCEEDED');
  if ((usage.failures || 0) >= b.max_failures) throw new Error('CODING_CONTRACT_FAILURE_BUDGET_EXCEEDED');
  if (Number.isFinite(usage.startedAt) && Number.isFinite(usage.now) && usage.now - usage.startedAt >= b.max_duration_ms) {
    throw new Error('CODING_CONTRACT_DURATION_EXCEEDED');
  }
}

const receiptTurn = receipt => {
  const match = String(receipt?.actionId || '').match(/:turn:(\d+)$/);
  return match ? Number(match[1]) : -1;
};

export function contractVerificationStatus(contract, receipts = []) {
  if (!contract) return { machineVerified: true, missing: [], acceptanceRequiresOperator: false };
  const verified = receipts.filter(r => r?.ok === true && r?.verified === true);
  // A write that left the file exactly as it was changed nothing: it cannot require a new test run or a new commit.
  // (A model that rewrote identical content made "commit after the last write" impossible: the commit had nothing
  // to commit, and a test mission ran 88 steps without ever being able to complete, 2026-11-05.)
  const changedFile = r => !(r.result?.beforeSha256 && r.result.beforeSha256 === r.result.afterSha256);
  const lastWriteTurn = verified.filter(r => (r.type === 'repo-write' || r.type === 'repo-edit') && changedFile(r)).reduce((max, r) => Math.max(max, receiptTurn(r)), -1);
  // A fresh, verified read that contradicts a prior write is negative evidence,
  // even when a syntax test passes. Never silently replace the intended file.
  const pathProof = new Map();
  let reconciliationTurn = -1;
  for (const r of verified.filter(r => receiptTurn(r) >= 0).sort((a,b) => receiptTurn(a)-receiptTurn(b))) {
    const digest = r.type === 'repo-read' ? r.result?.sha256
      : r.type === 'repo-write' || r.type === 'repo-edit' ? r.result?.afterSha256 : null;
    if (!/^[a-f0-9]{64}$/i.test(digest || '')) continue;
    let key;
    try { key = normalizePath(r.result?.path); } catch { continue; }
    if (process.platform === 'win32') key = key.toLowerCase();
    const previous = pathProof.get(key), turn = receiptTurn(r);
    if (r.type !== 'repo-read') {
      if (previous?.diverged) reconciliationTurn = Math.max(reconciliationTurn, turn);
      pathProof.set(key, { digest: digest.toLowerCase(), diverged: false });
    } else if (previous) {
      const differs = previous.digest !== digest.toLowerCase();
      if (differs || previous.diverged) reconciliationTurn = Math.max(reconciliationTurn, turn);
      pathProof.set(key, { ...previous, diverged: differs });
    }
  }
  const differentFile = [...pathProof.values()].some(p => p.diverged);
  const proofFloor = Math.max(lastWriteTurn, reconciliationTurn);
  const afterLastWrite = r => (receiptTurn(r) < 0 && reconciliationTurn < 0) || receiptTurn(r) > proofFloor;
  const passedTest = r => r.type === 'repo-test' && r.result?.kind !== 'falsifier' && afterLastWrite(r);
  // Minted workspace tests supplement the original suite; they never replace it.
  // For this new contract mode every pre-contracted command still needs its own
  // successful receipt after the latest code change.
  const requiredCommands = contract.verification.allow_workspace_tests
    ? (contract.verification.commands || []) : [];
  const hasTest = requiredCommands.length
    ? requiredCommands.every(command => verified.some(r => passedTest(r) &&
        (r.result?.command || r.input?.command || r.task?.data?.command) === command))
    : verified.some(passedTest);
  const hasFalsifier = verified.some(r => r.type === 'repo-test' && r.result?.kind === 'falsifier' && afterLastWrite(r));
  const hasIndependent = verified.some(r => r.result?.independentVerification === true && r.result?.verificationActor && r.result?.implementationActor && r.result.verificationActor !== r.result.implementationActor && afterLastWrite(r));
  const missing = [];
  // Tests, a falsifier and an independent check are proof that a CHANGE works. A mission that changed no file (a web
  // task, a question about the code) has no change to prove: a click-and-report mission could not complete and
  // wandered into running the repository's tests (2026-11-06).
  const changedSomething = lastWriteTurn >= 0 || receipts.some(r => r?.type === 'repo-test');
  if (changedSomething && contract.verification.tests_required && !hasTest) missing.push('tests');
  if (changedSomething && contract.verification.falsifier_required && !hasFalsifier) missing.push('falsifier');
  if (changedSomething && contract.verification.independent_verification && !hasIndependent) missing.push('independent_verification');
  if (differentFile) missing.push('file_changed_since_write');
  if (contract.verification.receipt_required && !verified.length) missing.push('verified_receipt');
  // Without this a build mission completed after five directory listings, claiming files it never wrote (2026-11-06).
  if (contract.verification.change_required && lastWriteTurn < 0) missing.push('change');
  for (const stage of contract.verification.required_stages || []) {
    const found = verified.some(r => afterLastWrite(r) && (
      stage === 'service' ? r.type === 'repo-service' && ['start','status'].includes(r.input?.action) && r.result?.state === 'READY' :
      stage === 'api' ? r.type === 'web-fetch' && r.input?.expect?.status !== undefined && r.result?.status === r.input.expect.status :
      r.type === 'browser-click' && r.input?.expect && (r.result?.verified === true || r.result?.receipt?.verified === true)
    ));
    if (!found) missing.push(stage);
  }
  // A contract that allows commits expects the verified change to be committed: on 2026-09-30 Nova
  // proposed completion with the change left uncommitted. Required only once something was written.
  const hasCommitAfterWrite = verified.some(r => r.type === 'git-commit' && afterLastWrite(r));
  if (contract.execution?.require_git_commit && contract.execution?.allow_git_commit && lastWriteTurn >= 0 && !hasCommitAfterWrite) missing.push('commit');
  return { machineVerified: missing.length === 0, missing, acceptanceRequiresOperator: false };
}

// Shared work method for native-tool and structured planners. Guidance only:
// the durable contract, task admission and verified receipts remain authoritative.
export const CODING_CYCLE = 'CODING CYCLE: 1 INSPECT the exact target and current evidence. 2 PLAN one small change with an observable result. 3 IMPLEMENT using the authorized tools. 4 TEST the affected behavior after the latest change. 5 REVIEW the actual result against the goal; on failure localize the cause and choose a different permitted fix. 6 VERIFY the acceptance criteria and remaining contract gates. Repeat 2–6 until evidence supports completion or a real hard limit is reached. Resume from existing receipts; do not redo verified work or replay unknown side effects.';

export function codingCycleContext(mission) {
  if (!mission?.contract) return '';
  const summary = mission.execution;
  // A bounded planner receipt window cannot establish global verification.
  // Prefer the runtime's full-ledger projection and mark unknown if absent.
  const remaining = mission.contractStatus?.missing ?? summary?.remaining;
  const last = mission.receipts?.at(-1);
  const next = last?.outcomeUnknown ? 'RECONCILE: observe the postcondition; no replay'
    : last?.ok === false ? 'REPAIR: inspect the failed receipt and choose a different permitted approach'
    : !Array.isArray(remaining) ? 'INSPECT: establish current acceptance state'
    : remaining.includes('change') ? 'IMPLEMENT: inspect target and make the required change'
    : remaining.some(x=>['tests','falsifier','independent_verification','service','api','browser'].includes(x)) ? 'VERIFY: satisfy the missing checks after the latest change'
    : remaining.includes('commit') ? 'FINALIZE: satisfy the contracted commit gate'
    : remaining.length ? 'VERIFY: satisfy remaining evidence gates'
    : 'REVIEW: compare observed deliverables with the operator goal before proposing completion';
  return 'CURRENT CODING STEP: '+next+'; remaining contract gates: '+(Array.isArray(remaining)?remaining.join(', ')||'none reported':'unknown')+'.';
}

// Projection of the existing durable action graph, never a second execution store.
export function codingExecutionSummary(contract, receipts = [], phase = 'READY') {
  const status=contractVerificationStatus(contract,receipts),last=receipts.at(-1);
  const recovery=last?.outcomeUnknown ? {code:'OUTCOME_UNKNOWN',next:'Inspect the postcondition and reconcile before retrying any mutation'} :
    last?.ok===false ? {code:String(last.error||'TOOL_FAILED').slice(0,160),next:/ENOENT|CODING_PATH/.test(last.error||'')?'List the nearest allowed directory and correct the concrete path':/SERVICE_/.test(last.error||'')?'Inspect the contracted service status and ownership before another start':'Inspect the failing receipt and change the plan before retrying'} : null;
  return {goal:contract?.objective||null,phase,verifiedActions:receipts.filter(r=>r.ok&&r.verified).length,failedActions:receipts.filter(r=>r.ok===false).length,lastVerifiedAction:receipts.findLast(r=>r.ok&&r.verified)?.actionId||null,remaining:status.missing,recovery};
}

// The operator's writable workspace contract can grant bounded, newly authored
// Node test files without pre-registering each filename. This is a command
// grammar, not a shell escape or a second policy engine.
export function workspaceNodeTestPath(command) {
  if (typeof command !== 'string' || command.length > 240) return null;
  const match = /^node --test ((?:tests|src)\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.test\.(?:mjs|cjs|js))$/.exec(command);
  if (!match || match[1].split('/').some(part => part === '.' || part === '..' || part.startsWith('.'))) return null;
  return match[1];
}

export function validateCodingTask(task, contract, receipts = []) {
  if (!CODE_TASKS.has(task?.type)) return task;
  if (!contract) throw new Error('CODING_CONTRACT_REQUIRED');
  if (contract?.workspace_mode === 'directory' && (task.type.startsWith('git-') || task.type === 'repo-service')) throw new Error('DIRECTORY_GIT_OR_SERVICE_TASK_DENIED');
  const data = { ...(task.data || {}) };
  if (task.type === 'repo-service') {
    if (!['start','status','stop'].includes(data.action) || !contract.services?.some(s=>s.id===data.id)) throw new Error('CODING_SERVICE_NOT_CONTRACTED');
    return {...task,data:{id:data.id,action:data.action}};
  }
  if (['repo-list','repo-read','repo-write','repo-edit'].includes(task.type)) {
    data.path = normalizePath(data.path);
    if (data.path.includes('*')) throw new Error(`CODING_PATH_GLOB_NOT_SUPPORTED:use a concrete path instead of ${data.path}`);
    if (!(task.type === 'repo-list' ? canListContractPath(contract, data.path) : isPathAllowed(contract, data.path))) throw new Error(`CODING_SCOPE_DENIED:${data.path}`);
  }
  if (task.type === 'repo-write' || task.type === 'repo-edit') {
    // Bind mutation admission to the newest verified file evidence already in the mission.
    // The executor rechecks it against the actual bytes; no extra approval is needed.
    const keyOf = value => {
      try { const file=normalizePath(value); return process.platform === 'win32' ? file.toLowerCase() : file; }
      catch { return null; }
    };
    const seen = receipts.filter(r => r?.ok === true && r.verified === true && receiptTurn(r) >= 0
      && ['repo-read','repo-write','repo-edit'].includes(r.type) && keyOf(r.result?.path) === keyOf(data.path))
      .sort((a,b) => receiptTurn(b)-receiptTurn(a))
      .map(r => r.type === 'repo-read' ? r.result.sha256 : r.result.afterSha256)
      .find(digest => /^[a-f0-9]{64}$/i.test(digest || ''));
    if (data.expectedSha256 !== undefined) {
      if (typeof data.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(data.expectedSha256)) throw new Error('CODING_FILE_PRECONDITION_INVALID');
      data.expectedSha256 = data.expectedSha256.toLowerCase();
      if (seen && seen.toLowerCase() !== data.expectedSha256) throw new Error('CODING_FILE_PRECONDITION_STALE');
    } else if (seen) data.expectedSha256 = seen.toLowerCase();
  }
  if (task.type === 'repo-write') {
    if (typeof data.content !== 'string' || data.content.length > 250_000) throw new Error('CODING_WRITE_CONTENT_INVALID');
  }
  if (task.type === 'repo-edit') {
    if (typeof data.old !== 'string' || !data.old || data.old.length > 50_000) throw new Error('CODING_EDIT_OLD_INVALID');
    if (typeof data.new !== 'string' || data.new.length > 250_000) throw new Error('CODING_EDIT_NEW_INVALID');
    if (data.old === data.new) throw new Error('CODING_EDIT_NO_CHANGE');
    data.replaceAll = data.replaceAll === true;
  }
  if (task.type === 'repo-test') {
    const dynamicTest = contract.verification.allow_workspace_tests && workspaceNodeTestPath(data.command);
    if (typeof data.command !== 'string' ||
        (!contract.verification.commands.includes(data.command) &&
         !(dynamicTest && isPathAllowed(contract, dynamicTest)))) throw new Error('CODING_TEST_COMMAND_NOT_CONTRACTED');
    if (!['test','falsifier','verify'].includes(data.kind || 'test')) throw new Error('CODING_TEST_KIND_INVALID');
    data.kind ||= 'test';
  }
  if (task.type === 'git-commit') {
    if (!contract.execution.allow_git_commit) throw new Error('CODING_GIT_COMMIT_NOT_AUTHORIZED');
    const status = contractVerificationStatus(contract, receipts);
    const preCommitMissing = status.missing.filter(name => name !== 'independent_verification' && name !== 'commit');
    if (preCommitMissing.length) throw new Error(`CODING_GIT_COMMIT_BLOCKED:${preCommitMissing.join(',')}`);
    if (typeof data.message !== 'string' || !data.message.trim() || data.message.length > 200) throw new Error('CODING_GIT_MESSAGE_INVALID');
    data.message = data.message.trim();
  }
  if (task.type === 'git-push') {
    if (!contract.execution.allow_git_push) throw new Error('CODING_GIT_PUSH_NOT_AUTHORIZED');
    const status = contractVerificationStatus(contract, receipts);
    if (!status.machineVerified) throw new Error(`CODING_GIT_PUSH_BLOCKED:${status.missing.join(',')}`);
  }
  if (task.type === 'git-merge') {
    if (!contract.execution.allow_git_merge) throw new Error('CODING_GIT_MERGE_NOT_AUTHORIZED');
    const ref = String(data.ref || '').trim();
    if (!ref || ref.length > 200 || !/^[A-Za-z0-9._\/-]+$/.test(ref) || ref.startsWith('-') || ref.includes('..')) throw new Error('CODING_GIT_MERGE_REF_INVALID');
    data.ref = ref;
    const status = contractVerificationStatus(contract, receipts);
    if (!status.machineVerified) throw new Error(`CODING_GIT_MERGE_BLOCKED:${status.missing.join(',')}`);
  }
  return { ...task, data };
}
