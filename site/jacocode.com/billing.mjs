// JACO Link plan: 10 000 free calls per Google account, then 179 kr including VAT gives unlimited calls for 30 days on
// up to 3 computers, with no automatic renewal. Stripe Checkout takes the payment; only a Stripe webhook whose signature verifies against the
// worker secret STRIPE_WEBHOOK_SECRET can extend the paid period. Nothing the browser sends can.
const enc = new TextEncoder();

export const PRICE_ORE = 17900; // 179 kr including VAT, in öre as Stripe expects
export const CURRENCY = 'sek';
export const PAID_DAYS = 30;
export const PAID_MS = PAID_DAYS * 86400_000;
export const MAX_DEVICES = 3;
export const SIGNATURE_TOLERANCE_S = 300;
export const PLAN_TEXT = `179 kr (VAT included) gives unlimited calls for ${PAID_DAYS} days on up to ${MAX_DEVICES} computers.`;
export const FREE_USED_MESSAGE = `You have used your free calls. ${PLAN_TEXT} Your computer stays connected.`;
export const PAID_ENDED_MESSAGE = `Your ${PAID_DAYS} days have ended. ${PLAN_TEXT} Your computer stays connected.`;
export const DEVICE_LIMIT_MESSAGE = `Your account already has ${MAX_DEVICES} computers. Remove one under Your computers before you add another.`;

// Payment is off until the owner turns it on with LINK_BILLING_ENABLED=1, even when the Stripe secrets exist.
export const billingConfigured = env => env?.LINK_BILLING_ENABLED === '1' && Boolean(env?.STRIPE_WEBHOOK_SECRET) &&
  (env.LINK_BILLING_MODE === 'test' ? /^sk_test_/.test(env.STRIPE_SECRET_KEY||'') :
    env.LINK_BILLING_MODE === 'live' && /^sk_live_/.test(env.STRIPE_SECRET_KEY||''));

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Stripe-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">[,v1=...]. Rejects an old timestamp so a
// captured delivery cannot be replayed later.
export async function verifyStripeSignature(rawBody, header, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof rawBody !== 'string' || typeof header !== 'string' || !secret || header.length > 2048) return false;
  const parts = header.split(',').map(p => p.trim().split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const signatures = parts.filter(([k, v]) => k === 'v1' && v).map(([, v]) => v);
  if (!Number.isSafeInteger(t) || !signatures.length || Math.abs(nowSeconds - t) > SIGNATURE_TOLERANCE_S) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${t}.${rawBody}`)));
  return signatures.some(s => sameText(s, expected));
}

// A completed, paid Checkout Session for exactly this plan. Anything else (other amount, currency, unpaid,
// missing account) is ignored, so a changed price on Stripe's side never grants a different period silently.
export function paidPlanFromEvent(event) {
  if (!event || !['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) return null;
  const s = event.data?.object;
  if (!s || s.object !== 'checkout.session' || s.mode !== 'payment' || s.payment_status !== 'paid') return null;
  if (s.amount_total !== PRICE_ORE || String(s.currency).toLowerCase() !== CURRENCY) return null;
  if(s.metadata?.jaco_product!=='link-30-day-pass')return null;
  const account = s.metadata?.jaco_account;
  if (typeof s.id !== 'string' || !s.id || typeof account !== 'string' || !account || account.length > 255) return null;
  return { sessionId: s.id, account };
}

export async function createCheckout(env, account, origin, fetchImpl = fetch) {
  const form = new URLSearchParams({
    mode: 'payment',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': CURRENCY,
    'line_items[0][price_data][unit_amount]': String(PRICE_ORE),
    'line_items[0][price_data][tax_behavior]': 'inclusive',
    'line_items[0][price_data][product_data][name]': `JACO Link – ${PAID_DAYS} days`,
    'line_items[0][price_data][product_data][description]': PLAN_TEXT,
    'metadata[jaco_account]': account,
    'metadata[jaco_product]': 'link-30-day-pass',
    'payment_intent_data[metadata][jaco_account]': account,
    success_url: origin + '/link/remote.html?paid=1',
    cancel_url: origin + '/link/remote.html?paid=0',
  });
  const r = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || typeof body.url !== 'string' || !body.url.startsWith('https://checkout.stripe.com/')) return null;
  return body.url;
}

// Plan state for one account at time `now`. Paid time is added on top of any time left, never lost.
export function planState({ used = 0, credits = 0, paidUntil = 0 }, freeCalls, now = Date.now()) {
  const paid = paidUntil > now;
  const limit = freeCalls + credits;
  const allowed = paid || used < limit;
  return {
    used, limit, freeCalls, plan: paid ? 'paid' : 'free', allowed,
    paidUntil: paidUntil ? new Date(paidUntil).toISOString() : null,
    daysLeft: paid ? Math.ceil((paidUntil - now) / 86400_000) : 0,
    maxDevices: MAX_DEVICES, price: { amount: PRICE_ORE, currency: CURRENCY, days: PAID_DAYS },
    ...(allowed ? {} : { message: paidUntil ? PAID_ENDED_MESSAGE : FREE_USED_MESSAGE }),
  };
}
export const extendPaid = (paidUntil, now = Date.now()) => Math.max(now, paidUntil || 0) + PAID_MS;
