// JACO Link payment: 10 000 free calls, then 179 kr including VAT (Stripe Checkout) gives unlimited calls for 30 days on up to
// 3 computers. Only a webhook whose Stripe signature verifies can add paid time; a replay adds nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleLink, JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { verifyStripeSignature, paidPlanFromEvent, createCheckout, planState, PRICE_ORE, PAID_MS } from '../../site/jacocode.com/billing.mjs';

const SECRET = 'whsec_test_only';
const sign = (body, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const paidEvent = (over = {}) => ({
  id: 'evt_1', livemode: false, type: 'checkout.session.completed',
  data: { object: { object: 'checkout.session', id: 'cs_test_1', mode: 'payment', payment_status: 'paid',
    amount_total: PRICE_ORE, currency: 'sek', metadata: { jaco_account: 'google-sub-1', jaco_product: 'link-30-day-pass' }, ...over } },
});

class Store {
  constructor() { this.data = new Map(); this.tail=Promise.resolve(); }
  transaction(fn) {const r=this.tail.then(()=>fn(this));this.tail=r.catch(()=>{});return r;}
  get(key) { return Promise.resolve(this.data.get(key)); }
  put(key, value) { if (typeof key === 'object') for (const [k, v] of Object.entries(key)) this.data.set(k, v); else this.data.set(key, value); return Promise.resolve(); }
  delete(key) { this.data.delete(key); return Promise.resolve(); }
  list({ prefix } = {}) { return Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix || '')))); }
}
class Socket {
  constructor(role, deviceId = null) { this.attachment = { role, deviceId, sessionId: role + '-s', pending: [] }; this.sent = []; }
  deserializeAttachment() { return this.attachment; }
  serializeAttachment(v) { this.attachment = structuredClone(v); }
  send(v) { this.sent.push(JSON.parse(v)); }
  close() {}
}
function account(env = {}) {
  const storage = new Store(), sockets = [new Socket('host', 'abcdefghijklmnopqr'), new Socket('phone')];
  const ctx = { storage, getWebSockets: () => sockets };
  return { room: new JacoLinkRoom(ctx, env), storage, host: sockets[0], phone: sockets[1] };
}
function linkEnv(rooms) {
  return {
    LINK_ENABLED: '1', LINK_SIGNING_KEY: 'k', SESSION_SECRET: 's', LINK_BILLING_ENABLED: '1', LINK_BILLING_MODE:'test', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET,
    LINK_PAIRINGS: { idFromName: n => n, get: () => ({ fetch: async () => new Response('{}') }) },
    LINK_ROOMS: { idFromName: n => n, get: id => ({ fetch: (u, init) => rooms(id).fetch(u instanceof Request ? u : new Request(u, init)) }) },
  };
}
const webhook = (env, body, signature) => handleLink(new Request('https://jacocode.com/link/v1/billing/webhook',
  { method: 'POST', body, headers: { 'stripe-signature': signature } }), env, new URL('https://jacocode.com/link/v1/billing/webhook'));

test('Stripe signature: valid passes; wrong secret, changed body and an old timestamp fail', async () => {
  const body = JSON.stringify(paidEvent());
  assert.equal(await verifyStripeSignature(body, sign(body), SECRET), true);
  assert.equal(await verifyStripeSignature(body, sign(body, undefined, 'whsec_other'), SECRET), false);
  assert.equal(await verifyStripeSignature(body.replace('google-sub-1', 'google-sub-2'), sign(body), SECRET), false);
  assert.equal(await verifyStripeSignature(body, sign(body, Math.floor(Date.now() / 1000) - 3600), SECRET), false);
  assert.equal(await verifyStripeSignature(body, '', SECRET), false);
});

test('only a paid 179 kr checkout counts; other amounts, currencies and unpaid sessions are ignored', () => {
  assert.deepEqual(paidPlanFromEvent(paidEvent()), { sessionId: 'cs_test_1', account: 'google-sub-1' });
  assert.equal(paidPlanFromEvent(paidEvent({ amount_total: 100 })), null);
  assert.equal(paidPlanFromEvent(paidEvent({ currency: 'usd' })), null);
  assert.equal(paidPlanFromEvent(paidEvent({ payment_status: 'unpaid' })), null);
  assert.equal(paidPlanFromEvent(paidEvent({ metadata: {} })), null);
  assert.equal(paidPlanFromEvent({ ...paidEvent(), type: 'charge.refunded' }), null);
});

test('a verified webhook gives 30 days of unlimited calls once; a replay and a forged one add nothing', async () => {
  const acct = account({ LINK_FREE_CALLS: '1' });
  const env = linkEnv(id => { assert.equal(id, 'account:google-sub-1'); return acct.room; });
  const body = JSON.stringify(paidEvent());

  const forged = await webhook(env, body, sign(body, undefined, 'whsec_attacker'));
  assert.equal(forged.status, 400);
  assert.equal((await acct.room.fetch(new Request('https://internal/usage')).then(r => r.json())).plan, 'free');

  const before = Date.now();
  const first = await (await webhook(env, body, sign(body))).json();
  assert.equal(first.plan, 'paid');
  assert.equal(first.daysLeft, 30);
  const paidUntil = Date.parse(first.paidUntil);
  assert.ok(paidUntil >= before + PAID_MS && paidUntil <= Date.now() + PAID_MS);

  const replay = await (await webhook(env, body, sign(body))).json();
  assert.equal(replay.duplicate, true);
  assert.equal(replay.paidUntil, first.paidUntil, 'Stripe retrying the same session adds no time');
  assert.equal((await acct.storage.get('usage')).paidUntil, paidUntil, 'stored, so it survives a restart');
});

test('while paid, calls past the free limit reach the computer; when the period ends the refusal says so', async () => {
  const { room, storage, host, phone } = account({ LINK_FREE_CALLS: '1' });
  await storage.put('usage', { used: 5, credits: 0, paidUntil: Date.now() + 86400_000 });
  const restarted = new JacoLinkRoom({ storage, getWebSockets: () => [host, phone] }, { LINK_FREE_CALLS: '1' });
  await restarted.ready;
  restarted.webSocketMessage(phone, JSON.stringify({ type: 'rpc', id: '123e4567-e89b-42d3-a456-000000000001', method: 'GET', path: '/api/aura/plan' }));
  await new Promise(r => setImmediate(r));
  assert.equal(host.sent.filter(m => m.type === 'rpc').length, 1);
  assert.equal((await storage.get('usage')).used, 5, 'paid use does not consume free calls');
  void room;

  const ended = planState({ used: 6, credits: 0, paidUntil: Date.now() - 1000 }, 1);
  assert.equal(ended.allowed, false);
  assert.match(ended.message, /30 days have ended/);
  assert.match(ended.message, /stays connected/);
});

const b64u = b => Buffer.from(b).toString('base64url');
const sessionCookie = (sub, secret, email='user@example.com') => {
  const body = b64u(JSON.stringify({ sub, email, exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `jaco_session=${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
};
const claim = (env, cookie) => handleLink(new Request('https://jacocode.com/link/v1/claim', {
  method: 'POST', body: JSON.stringify({ code: 'zzzzzzzzzzzzzzzzzz' }),
  headers: { cookie, origin: 'https://jacocode.com', 'content-type': 'application/json' },
}), env, new URL('https://jacocode.com/link/v1/claim'));

test('a fourth computer cannot be paired, and the three already paired stay', async () => {
  const acct = account();
  const { TERMS_VERSION } = await import('../../site/jacocode.com/terms.mjs');
  await acct.storage.put('terms', { version: TERMS_VERSION, fullAccess: true });
  const env = linkEnv(() => acct.room);
  const cookie = sessionCookie('google-sub-1', env.SESSION_SECRET);
  for (const id of ['aaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbb']) await acct.storage.put('device:' + id, { createdAt: 'x' });
  const third = await claim(env, cookie);
  assert.notEqual((await third.clone().json()).error, 'DEVICE_LIMIT', 'two computers: a third may pair');
  await acct.storage.put('device:cccccccccccccccccc', { createdAt: 'x' });
  const fourth = await claim(env, cookie);
  assert.equal(fourth.status, 409);
  const body = await fourth.json();
  assert.equal(body.error, 'DEVICE_LIMIT');
  assert.match(body.message, /already has 3 computers/);
  assert.equal((await acct.storage.list({ prefix: 'device:' })).size, 3, 'no paired computer was removed');
});

test('checkout asks Stripe for exactly 179 kr including VAT with the account in metadata and returns only a Stripe URL', async () => {
  let sent;
  const url = await createCheckout({ STRIPE_SECRET_KEY: 'sk_test_x' }, 'google-sub-1', 'https://jacocode.com', async (u, init) => {
    sent = { u, init, form: new URLSearchParams(init.body) };
    return Response.json({ url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
  });
  assert.equal(url, 'https://checkout.stripe.com/c/pay/cs_test_1');
  assert.equal(sent.u, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(sent.init.headers.authorization, 'Bearer sk_test_x');
  assert.equal(sent.form.get('line_items[0][price_data][unit_amount]'), '17900');
  assert.equal(sent.form.get('line_items[0][price_data][tax_behavior]'), 'inclusive');
  assert.equal(sent.form.get('line_items[0][price_data][currency]'), 'sek');
  assert.equal(sent.form.get('metadata[jaco_account]'), 'google-sub-1');
  assert.equal(sent.form.get('success_url'), 'https://jacocode.com/link/remote.html?paid=1');
  const bad = await createCheckout({ STRIPE_SECRET_KEY: 'x' }, 'a', 'https://jacocode.com', async () => Response.json({ url: 'https://evil.example/' }));
  assert.equal(bad, null);
});

test('without Stripe secrets the webhook refuses instead of pretending', async () => {
  const env = { ...linkEnv(() => account().room), STRIPE_WEBHOOK_SECRET: '' };
  const r = await webhook(env, '{}', 't=1,v1=x');
  assert.equal(r.status, 503);
});

test('with Stripe secrets but without LINK_BILLING_ENABLED=1, payment stays off and a valid webhook grants nothing', async () => {
  const acct = account({ LINK_FREE_CALLS: '1' });
  const env = { ...linkEnv(() => acct.room), LINK_BILLING_ENABLED: '' };
  const body = JSON.stringify(paidEvent());
  const r = await webhook(env, body, sign(body));
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, 'BILLING_NOT_CONFIGURED');
  assert.equal((await acct.room.fetch(new Request('https://internal/usage')).then(x => x.json())).plan, 'free');
});

test('owner sees full access and never reaches Stripe Checkout', async () => {
  const acct=account({LINK_ENABLED:'1',LINK_OWNER_EMAIL:'owner@example.com',LINK_FREE_CALLS:'1'});
  const env={...linkEnv(()=>acct.room),LINK_OWNER_EMAIL:'owner@example.com'};
  const headers={cookie:sessionCookie('owner-sub',env.SESSION_SECRET,'owner@example.com'),origin:'https://jacocode.com'};
  const send=(path,method)=>{const u=new URL('https://jacocode.com/link/v1/'+path);return handleLink(new Request(u,{method,headers}),env,u);};
  const u=await (await send('usage','GET')).json();
  assert.equal(u.plan,'owner');assert.equal(u.checkoutAvailable,false);assert.equal(u.price,null);
  assert.equal((await (await send('billing/checkout','POST')).json()).error,'OWNER_PLAN_INCLUDED');
  assert.equal((await acct.storage.get('usage'))?.used??0,0);
});
test('simultaneous deliveries grant only one period',async()=>{
  const acct=account();
  const env=linkEnv(()=>acct.room), body=JSON.stringify(paidEvent()), sig=sign(body);
  const responses=await Promise.all([webhook(env,body,sig),webhook(env,body,sig)]);
  const result=await Promise.all(responses.map(r=>r.json()));
  assert.equal(result.filter(r=>r.duplicate).length,1);
  assert.equal(result[0].paidUntil,result[1].paidUntil);
});

test('checkout cannot turn on with a live key in test mode', async () => {
  const acct=account(), env={...linkEnv(()=>acct.room),STRIPE_SECRET_KEY:'sk_live_fixture'};
  const body=JSON.stringify(paidEvent());
  assert.equal((await webhook(env,body,sign(body))).status,503);
  assert.equal((await acct.storage.get('usage'))?.paidUntil??0,0);
});
