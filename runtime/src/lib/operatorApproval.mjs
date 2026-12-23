const POSITIVE_DECISIONS = new Set(['approve', 'confirm', 'resume']);

// Mission goals can carry leaked tool markup (a trailing
// </goal><parameter name="providerId">gemini). Approval surfaces must never
// show that raw to the operator.
export function sanitizeApprovalText(value) {
  return String(value ?? '')
    .replace(/<parameter\b[^>]*>[\s\S]*?(?:<\/parameter>|$)/gi, ' ')
    .replace(/<\/?(?:goal|parameter|function_calls|invoke|antml:[a-z_]+)\b[^>]*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function requiresOperatorConfirmation(decision) {
  return POSITIVE_DECISIONS.has(String(decision || '').toLowerCase());
}

export function buildOperatorConfirmation(approvalId, decision, acknowledged, statement = '') {
  if (!requiresOperatorConfirmation(decision)) return null;
  return {
    schema: 'jaco.operator-confirmation/v1',
    approvalId: String(approvalId || ''),
    decision: String(decision || '').toLowerCase(),
    acknowledged: acknowledged === true,
    statement: String(statement || '').trim().slice(0, 500),
  };
}

export function validateOperatorConfirmation(value, approvalId, decision) {
  if (!requiresOperatorConfirmation(decision)) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
  if (value.schema !== 'jaco.operator-confirmation/v1' || value.approvalId !== approvalId || value.decision !== decision || value.acknowledged !== true) {
    throw new Error('OPERATOR_CONFIRMATION_INVALID');
  }
  const statement = String(value.statement || '').trim();
  if (statement.length < 10) throw new Error('OPERATOR_CONFIRMATION_STATEMENT_REQUIRED');
  return { schema: value.schema, approvalId, decision, acknowledged: true, statement: statement.slice(0, 500) };
}

// Classify only server-observed state. Recovery keeps its existing guarded
// decisions, but must not interrupt the operator as a new permission request.
export function operatorApprovalSnapshot(items, activeMandates = []) {
  const unique = new Map();
  for (const item of items) {
    const prior = unique.get(item.id);
    if (!prior) {
      unique.set(item.id, item);
    } else if (item.kind === 'MANDATE' && prior.kind === 'MANDATE') {
      unique.set(item.id, { ...prior, details: { ...prior.details,
        missionIds: [...new Set([...(prior.details.missionIds || [prior.details.missionId]), item.details.missionId].filter(Boolean))],
      } });
    }
  }
  const all = [...unique.values()];
  const decisions = all.filter(item => item.status !== 'BLOCKER' && item.actions.length > 0);
  const blockers = all.filter(item => item.status === 'BLOCKER' || item.actions.length === 0);
  return { schema: 'jaco.operator-approval-center/v1', count: decisions.length,
    actionRequired: decisions.length > 0, items: all, decisions, blockers, activeMandates };
}

export function missionNeedsOperatorDecision({ pendingAction, uncertain, confirmable }) {
  return Boolean(pendingAction || uncertain || confirmable);
}

// Older runtimes have no split; preserve their existing view.
export function approvalDecisions(snapshot) {
  return Array.isArray(snapshot?.decisions) ? snapshot.decisions : Array.isArray(snapshot?.items) ? snapshot.items : [];
}

// A successful HTTP exchange alone cannot establish what was decided.
export function assertDecisionReceipt(receipt, approvalId, decision) {
  if (receipt?.success !== true || receipt.approvalId !== approvalId ||
      receipt.decision !== decision || receipt.outcome === 'failed') {
    throw new Error('DECISION_NOT_CONFIRMED');
  }
  return receipt;
}
