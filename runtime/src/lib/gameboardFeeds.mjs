// A received goal can precede its mission graph: both goal labels may be null.
export function boardPlanChoiceLabel(plan, fallback) {
  return [plan?.intuition, plan?.objective, plan?.title]
    .find(value => typeof value === 'string' && value.trim().length > 0) ?? fallback;
}

// Current observations are independent: a slow plan is not a slow receipt or approval.
export function updateBoardFeed(previous, result) {
  if (result.ok) return { status: 'fresh', data: result.data, error: '' };
  const data = result.dropCache ? null : previous.data;
  return { status: data === null ? 'unavailable' : 'stale', data, error: result.error };
}

// Each feed has at most one scheduled read and one trailing refresh. Unlike
// ignoring an in-flight request, a revision arriving during it is read again.
export function createBoardFeedReader({ read, publish, timeoutMs = 7000 }) {
  let stopped = false;
  let task = null;
  let queued = false;
  function run() {
    const controller = new AbortController();
    const current = { controller, timer: null };
    task = current;
    const deadline = new Promise((_, reject) => {
      current.timer = setTimeout(() => {
        reject(new Error('GAMEBOARD_FEED_TIMEOUT'));
        controller.abort();
      }, timeoutMs);
    });
    const data = Promise.resolve().then(() => !stopped && read(controller.signal));
    void Promise.race([data, deadline]).then(
      value => { if (!stopped) publish({ ok: true, data: value }); },
      error => {
        if (!stopped) publish({
          ok: false,
          error: String(error?.message || error || 'GAMEBOARD_FEED_UNAVAILABLE'),
          dropCache: error?.status === 401 || error?.status === 403,
        });
      },
    ).finally(() => {
      clearTimeout(current.timer);
      if (task !== current) return;
      task = null;
      if (queued && !stopped) { queued = false; run(); }
    });
  }
  return {
    refresh() {
      if (stopped) return;
      if (task) { queued = true; return; }
      run();
    },
    stop() {
      stopped = true;
      queued = false;
      if (task) {
        clearTimeout(task.timer);
        task.controller.abort();
        task = null;
      }
    },
  };
}

// The board reads lists with .length / .map / .includes. A plan or decision from the API (or an older runtime) can
// carry null for any of them, so every list is made an array once, here at the data boundary.
const list = value => Array.isArray(value) ? value : [];
const objects = value => list(value).filter(item => item && typeof item === 'object');

export function normalizeBoardPlans(plans) {
  return objects(plans).map(plan => ({
    ...plan,
    nodes: objects(plan.nodes).map(node => ({
      ...node,
      dependencies: list(node.dependencies).filter(key => typeof key === 'string'),
      needs: objects(node.needs),
      comments: objects(node.comments),
      evidenceRefs: list(node.evidenceRefs).filter(ref => typeof ref === 'string'),
    })),
    needsApproval: objects(plan.needsApproval),
    changes: objects(plan.changes),
    comments: objects(plan.comments),
    ...(plan.abilities && typeof plan.abilities === 'object'
      ? { abilities: { ...plan.abilities, missing: list(plan.abilities.missing) } } : {}),
  }));
}

export function normalizeBoardDecisions(decisions) {
  return objects(decisions).map(decision => ({ ...decision, actions: list(decision.actions).filter(a => typeof a === 'string') }));
}
