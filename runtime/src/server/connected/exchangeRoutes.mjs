// Local Agent Exchange routes, mounted at /api/aura/exchange by runtime/server.ts.
// Authority split:
//   - setting or raising the budget is spending authority: local page, same Origin AND the operator
//     credential (requireOperatorMutation = server.ts requireOrganizationMutationAuth, header
//     x-jaco-operator-token). A loopback process, the gateway MCP tools or Aura's own shell
//     cannot set it without that credential;
//   - revoking lowers authority and stays local-UI only;
//   - listing and hiring run inside the budget the operator already set.
import express from 'express';

const codeOf = (error) => { const code = String(error?.message || ''); return /^[A-Z][A-Z0-9_]{1,80}$/.test(code) ? code : 'EXCHANGE_FAILED'; };

export function createExchangeRouter({
  client, mandates, requireLocalUi, requireOperatorMutation, operatorAuthRequired = () => true,
  buyerKeyConfigured = () => false, buyerSecret, linkPaired = () => false, record = (/** @type {any} */ _event) => {},
}) {
  const router = express.Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  router.get('/budget', requireLocalUi, (_req, res) => {
    let pending = [];
    try { pending = client.pendingJobs(); } catch {}
    let skyfireBuyerConfigured = false;
    try { skyfireBuyerConfigured = Boolean(buyerKeyConfigured()); } catch {}
    res.json({ success: true, ...mandates.exchangeStatus(), pending, skyfireBuyerConfigured, skyfireBuyerSecret: buyerSecret,
      linkPaired: Boolean(linkPaired()), mutationAuthRequired: operatorAuthRequired() });
  });

  // Only `set` needs the operator credential; `revoke` and malformed bodies fall through.
  const operatorForSet = (req, res, next) => (req.body?.action === 'set' ? requireOperatorMutation(req, res, next) : next());
  router.post('/budget', requireLocalUi, operatorForSet, (req, res) => {
    const action = req.body?.action;
    try {
      if (action === 'revoke') {
        mandates.revokeExchangeBudget('operator-ui');
        record({ type: 'exchange.budget.revoked', message: 'Agent Exchange budget revoked' });
        return res.json({ success: true, ...mandates.exchangeStatus() });
      }
      if (action !== 'set') return res.status(400).json({ success: false, error: 'EXCHANGE_BUDGET_ACTION_INVALID' });
      const origin = req.get('origin');
      if (!origin || origin.replace(/^https?:\/\//, '') !== req.get('host')) return res.status(403).json({ success: false, error: 'EXCHANGE_BUDGET_ORIGIN_REQUIRED' });
      const num = (v) => (v === undefined ? undefined : Number(v));
      const budget = mandates.setExchangeBudget({
        perJobUsd: num(req.body.perJobUsd), perDayUsd: num(req.body.perDayUsd), perMonthUsd: num(req.body.perMonthUsd),
        // Only an explicit operator confirmation in the request acknowledges a quarantined ledger.
        ...(req.body.acknowledgeQuarantine === true ? { acknowledgeQuarantine: true } : {}),
      }, 'operator-ui');
      record({ type: 'exchange.budget.set', message: `Agent Exchange budget set: ${budget.perJobUsd} / ${budget.perDayUsd} / ${budget.perMonthUsd} USD per job / day / month` });
      return res.json({ success: true, ...mandates.exchangeStatus() });
    } catch (error) {
      const code = codeOf(error);
      return res.status(code === 'EXCHANGE_STATE_QUARANTINED' || code === 'EXCHANGE_STATE_INVALID' ? 409 : 400).json({ success: false, error: code });
    }
  });

  router.get('/agents', requireLocalUi, async (_req, res) => {
    try { return res.json({ success: true, ...await client.listAgents() }); }
    catch (error) { return res.status(503).json({ success: false, error: codeOf(error) }); }
  });

  router.post('/hire', requireLocalUi, async (req, res) => {
    const { cardHash, task, requestId, deadlineSeconds } = req.body || {};
    try {
      const result = await client.hire({ cardHash, task, requestId, ...(deadlineSeconds === undefined ? {} : { deadlineSeconds }) });
      // Amounts and states only; the task text and the output are not written to the workstream.
      record({ type: 'exchange.hire', verified: result.state === 'SETTLED',
        message: `Agent Exchange job ${result.requestId}: ${result.state}${result.reason ? ' (' + result.reason + ')' : ''}`,
        receipt: { requestId: result.requestId, offerId: result.offerId, state: result.state, priceUsd: result.priceUsd, feeUsd: result.feeUsd, feeChargeId: result.feeChargeId || null } });
      return res.json({ success: true, ...result });
    } catch (error) {
      const code = codeOf(error);
      return res.status(/_INVALID$/.test(code) ? 400 : code === 'EXCHANGE_REQUEST_IN_PROGRESS' ? 409 : 503).json({ success: false, error: code });
    }
  });
  return router;
}
