// Runtime-held admission for agent flows acting under the operator's signed standing mandate.
// This service is the only holder of the screen grants' mandate facet: no route, model or Link
// message can mint through it. Admission is re-evaluated against the mandate store at mint and,
// through the grant's admission callback, at every authorize/reserve — so a revoked, disabled or
// lapsed mandate ends the view at the next check, and an expired grant renews only while the
// mandate still admits the flow. What the mandate does not govern stays untouched: the grant
// keeps the exact window identity and the bounded action budget, the screen session still
// withholds secret fields and payment windows, and FINANCIAL stays REVIEW in the mandate store.
export const SCREEN_MANDATE_ID = 'operator-level5-default';
// A task grant's technical lifetime. Renewal under a standing mandate makes the exact
// value an implementation detail; it only bounds how stale an unused grant can get.
const TASK_TTL_MS = 60 * 60_000;
const denied = () => Object.assign(new Error('SCREEN_ACTIVE_VIEW_NOT_GRANTED'), { status: 403 });

/**
 * @param {{ mandates: { get(id: string): any, isActive(id: string): boolean, evaluate(id: string, consequence: string, semanticPostconditionPresent: boolean): { allowed: boolean } | null },
 *   grants: { mandate: { approveTask(args: any): string }, operator: { revoke(id: string): boolean } }, mandateId?: string }} deps
 *   mandates is the runtime's AutonomyMandateStore; grants is the createScreenViewGrants registry.
 */
export function createScreenMandateAdmission({ mandates, grants, mandateId = SCREEN_MANDATE_ID } = {}) {
  if (!mandates || typeof mandates.get !== 'function' || typeof mandates.isActive !== 'function' || typeof mandates.evaluate !== 'function')
    throw new TypeError('a mandate store with get/isActive/evaluate is required');
  if (!grants?.mandate || typeof grants.mandate.approveTask !== 'function' || !grants?.operator || typeof grants.operator.revoke !== 'function')
    throw new TypeError('screen view grants with mandate and operator facets are required');
  if (typeof mandateId !== 'string' || !mandateId) throw new TypeError('mandateId is required');
  // The standing mandate is the operator's own signed decision on file. A record recreated
  // after state loss is unsigned by construction and never admits; neither does a timed,
  // disabled, unsigned or revoked one. Viewing is READ, acting on the window is a local
  // mutation: both must be ALLOW under the mandate, so an operator who sets either to
  // REVIEW or DENY closes this path without touching the screen code.
  const admitted = () => {
    const mandate = mandates.get(mandateId);
    if (!mandate || mandate.id !== mandateId || mandate.validity !== 'STANDING' || mandate.replacedAfterStateLoss === true) throw denied();
    if (!mandates.isActive(mandateId)) throw denied();
    for (const consequence of ['READ', 'LOCAL_MUTATION']) {
      if (!mandates.evaluate(mandateId, consequence, false)?.allowed) throw denied();
    }
  };
  return Object.freeze({
    mandateId,
    /** Mint a task grant for one freshly observed window, admitted by the standing mandate. */
    approveTask({ holder, device, selectedWindow, image = false, actions, actionLimit, allowNavigation = false, ttlMs = TASK_TTL_MS } = {}) {
      admitted();
      return grants.mandate.approveTask({ holder, device, selectedWindow, image, actions, actionLimit, allowNavigation, ttlMs, admission: admitted });
    },
    revoke(id) { return grants.operator.revoke(id); },
  });
}
