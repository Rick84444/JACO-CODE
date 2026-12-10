// Pre-set acceptance rules (design §9): auto-accept at the card's own price, within a daily job limit and one job
// at a time; manual mode asks the developer per offer. Everything outside the rules is declined.

export function defaultRules() {
  return { mode: 'auto', dailyLimit: 20, concurrency: 1 };
}

const ACTIVE = new Set(['ACCEPTED', 'RUNNING']);
const utcDay = (ms) => Math.floor(ms / 86_400_000);

// Accepted offers today (UTC day) and offers currently accepted or running.
export function ruleState(jobs, now = Date.now()) {
  let acceptedToday = 0, active = 0;
  for (const j of Object.values(jobs || {})) {
    if (typeof j.acceptedAt === 'number' && utcDay(j.acceptedAt) === utcDay(now)) acceptedToday++;
    if (ACTIVE.has(j.state)) active++;
  }
  return { acceptedToday, active };
}

export async function decideOffer(offer, card, rules, state, { prompt } = {}) {
  const price = card?.jaco?.pricing?.amountUsd;
  // Exact price only: the offer must carry the card's own fixed price.
  if (!Number.isFinite(offer?.priceUsd) || !Number.isFinite(price) || Math.abs(offer.priceUsd - price) > 1e-9) return { accept: false, reason: 'PRICE_MISMATCH' };
  if (state.acceptedToday >= rules.dailyLimit) return { accept: false, reason: 'DAILY_LIMIT' };
  if (state.active >= rules.concurrency) return { accept: false, reason: 'BUSY' };
  if (rules.mode === 'manual') {
    if (typeof prompt !== 'function') return { accept: false, reason: 'MANUAL_DECLINED' };
    let yes = false;
    try { yes = (await prompt(offer)) === true; } catch { yes = false; }
    if (!yes) return { accept: false, reason: 'MANUAL_DECLINED' };
  }
  return { accept: true, reason: 'ACCEPTED' };
}
