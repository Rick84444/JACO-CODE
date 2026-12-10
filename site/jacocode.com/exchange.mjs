// JACO Agent Exchange public routes (design §5.1). Tenant isolation lives here: the ledger object carries no customer
// identity of its own, so every customer call goes to `ledger:<sub>` where `sub` comes only from a verified Link host
// token. Provider sockets get their identity only from a verified provider token. Durable Objects: exchange-objects.mjs.
import { verifySiteSession } from './auth.mjs';
import { verifyHostTicket } from './link.mjs';
import { MAX_REQUEST_BYTES } from '../../packages/jaco-agent-bridge/src/protocol.mjs';
import { exchangeConfig, signProviderToken, verifyProviderToken } from './exchange-ledger.mjs';

const enc = new TextEncoder();
const ORIGIN = 'https://jacocode.com';
const CODE_RE = /^[A-Za-z0-9_-]{18,28}$/;
const OFFER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const PAIR_AGE_MS = 10 * 60 * 1000;
const MAX_OFFER_BYTES = MAX_REQUEST_BYTES + 32 * 1024; // the ledger's own limit for POST /offer
const INTERNAL_HEADER = /^x-jaco-exchange-/i;
const REQUIRED = ['EXCHANGE_LEDGERS', 'EXCHANGE_PROVIDERS', 'EXCHANGE_DIRECTORY', 'LINK_PAIRINGS', 'EXCHANGE_SIGNING_KEY',
  'EXCHANGE_INVITES', 'JACO_SKYFIRE_API_KEY', 'JACO_SKYFIRE_SERVICE_ID', 'LINK_SIGNING_KEY', 'SESSION_SECRET'];

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (text) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(text)));
const json = (payload, status = 200) => Response.json(payload, { status, headers: { 'cache-control': 'no-store' } });
const stub = (ns, name) => ns.get(ns.idFromName(name));
const origin = (env) => env.PUBLIC_ORIGIN || ORIGIN;
const invited = (env, sub) => exchangeConfig(env).invites.has(sub);
const bearer = (request) => {
  const auth = request.headers.get('authorization') || '';
  return auth.startsWith('Bearer ') && auth.length <= 2048 ? auth.slice(7) : '';
};
// DO answers (status and error code) pass through unchanged; only the body is re-read so the worker adds its headers.
const relay = async (res) => new Response(await res.text(), { status: res.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function readBody(request, max) {
  if (Number(request.headers.get('content-length') || 0) > max) return { error: 'REQUEST_TOO_LARGE' };
  const raw = await request.text();
  if (enc.encode(raw).length > max) return { error: 'REQUEST_TOO_LARGE' };
  try { const value = JSON.parse(raw); return value && typeof value === 'object' && !Array.isArray(value) ? { value } : { error: 'INVALID_JSON' }; }
  catch { return { error: 'INVALID_JSON' }; }
}

// Remove any client-supplied internal identity headers before anything else looks at the request.
export function stripInternalHeaders(request) {
  const names = [...request.headers.keys()].filter((name) => INTERNAL_HEADER.test(name));
  if (!names.length) return request;
  const headers = new Headers(request.headers);
  for (const name of names) headers.delete(name);
  return new Request(request, { headers });
}

// Provider pairing reuses the Link pairing Durable Object class and its hourly quota, under distinct names.
const pairing = (env, code) => stub(env.LINK_PAIRINGS, 'xpair:' + code);
const quota = (env, identity, limit) =>
  stub(env.LINK_PAIRINGS, 'xquota:' + identity).fetch('https://internal/quota', { method: 'POST', body: JSON.stringify({ limit }) });

export async function handleExchange(rawRequest, env, url) {
  if (!url.pathname.startsWith('/exchange/')) return null;
  // Explicit release switch, as for Link: publishing the site must never activate the exchange by itself.
  if (env?.EXCHANGE_ENABLED !== '1') return json({ error: 'EXCHANGE_NOT_ENABLED' }, 503);
  if (REQUIRED.some((name) => !env[name])) return json({ error: 'EXCHANGE_NOT_CONFIGURED' }, 503);
  const request = stripInternalHeaders(rawRequest);
  const route = url.pathname, method = request.method;

  if (route === '/exchange/ws') return providerSocket(request, env, url);
  if (route === '/exchange/v1/provider/start' && method === 'POST') return providerStart(request, env);
  if (route === '/exchange/v1/provider/poll' && method === 'GET') return providerPoll(request, env, url);
  if (route === '/exchange/v1/provider/claim' && method === 'POST') return providerClaim(request, env);
  if (route === '/exchange/v1/me' && method === 'GET') {
    const session = await verifySiteSession(request, env.SESSION_SECRET);
    if (!session?.sub) return json({ error: 'ACCOUNT_LOGIN_REQUIRED' }, 401);
    return json({ signedIn: true, email: session.email, name: session.name, invited: invited(env, session.sub) });
  }

  // Customer routes: identity = `sub` of a valid Link host token, never anything in the request body or path.
  const customer = route === '/exchange/v1/cards' || route === '/exchange/v1/offers' || route.startsWith('/exchange/v1/offers/');
  if (!customer) return json({ error: 'EXCHANGE_ROUTE_NOT_FOUND' }, 404);
  // Bearer-authenticated server-to-server calls; a browser page on another origin is refused outright.
  const from = request.headers.get('origin');
  if (from && from !== origin(env)) return json({ error: 'ORIGIN_DENIED' }, 403);
  const claims = await verifyHostTicket(bearer(request), env.LINK_SIGNING_KEY);
  if (!claims?.sub) return json({ error: 'HOST_TOKEN_INVALID' }, 401);
  if (!invited(env, claims.sub)) return json({ error: 'EXCHANGE_NOT_INVITED' }, 403);
  const ledger = () => stub(env.EXCHANGE_LEDGERS, 'ledger:' + claims.sub);

  if (route === '/exchange/v1/cards' && method === 'GET') return relay(await stub(env.EXCHANGE_DIRECTORY, 'directory').fetch('https://internal/cards'));
  if (route === '/exchange/v1/offers' && method === 'POST') {
    const body = await readBody(request, MAX_OFFER_BYTES);
    if (body.error) return json({ error: body.error }, body.error === 'REQUEST_TOO_LARGE' ? 413 : 400);
    const offer = { ...body.value, customerSub: claims.sub }; // the token's sub always wins
    return relay(await ledger().fetch('https://internal/offer', { method: 'POST', body: JSON.stringify(offer) }));
  }
  const view = route.match(/^\/exchange\/v1\/offers\/([^/]+)$/);
  if (view && method === 'GET' && OFFER_ID_RE.test(view[1])) return relay(await ledger().fetch('https://internal/offer/' + view[1]));
  const done = route.match(/^\/exchange\/v1\/offers\/([^/]+)\/delivered$/);
  if (done && method === 'POST' && OFFER_ID_RE.test(done[1])) return relay(await ledger().fetch('https://internal/delivered/' + done[1], { method: 'POST' }));
  return json({ error: 'EXCHANGE_ROUTE_NOT_FOUND' }, 404);
}

async function providerStart(request, env) {
  // The developer's computer has no account token yet; a per-IP quota bounds unclaimed allocations.
  const ip = request.headers.get('cf-connecting-ip') || 'unidentified';
  if (!(await quota(env, 'ip:' + await sha(ip), 30)).ok) return json({ error: 'PAIRING_RATE_LIMITED' }, 429);
  const code = random(18), pollToken = random(32);
  const res = await pairing(env, code).fetch('https://internal/start', {
    method: 'POST', body: JSON.stringify({ hash: await sha(pollToken), until: Date.now() + PAIR_AGE_MS }),
  });
  if (!res.ok) return json({ error: 'PAIRING_NOT_STARTED' }, 503);
  return json({ code, pollToken, approvalUrl: origin(env) + '/link/provider.html?code=' + encodeURIComponent(code), expiresIn: 600 });
}

async function providerPoll(request, env, url) {
  const code = url.searchParams.get('code'), pollToken = bearer(request);
  if (!CODE_RE.test(code || '') || !pollToken || pollToken.length > 160) return json({ error: 'PAIRING_CREDENTIALS_REQUIRED' }, 401);
  const res = await pairing(env, code).fetch('https://internal/poll?hash=' + encodeURIComponent(await sha(pollToken)));
  if (!res.ok) return relay(res);
  const data = await res.json();
  if (data.state !== 'APPROVED') return json({ status: 'PENDING' });
  // The pairing slot is now marked delivered; this is the only time the provider token leaves the cloud.
  const claims = await verifyProviderToken(data.hostToken, env.EXCHANGE_SIGNING_KEY);
  if (!claims) return json({ error: 'PROVIDER_TOKEN_INVALID' }, 500);
  return json({ status: 'APPROVED', providerToken: data.hostToken, agentId: claims.agentId });
}

async function providerClaim(request, env) {
  const session = await verifySiteSession(request, env.SESSION_SECRET);
  if (!session?.sub) return json({ error: 'ACCOUNT_LOGIN_REQUIRED' }, 401);
  if (request.headers.get('origin') !== origin(env)) return json({ error: 'ORIGIN_DENIED' }, 403);
  if (!invited(env, session.sub)) return json({ error: 'EXCHANGE_NOT_INVITED' }, 403);
  const body = await readBody(request, 4096);
  if (body.error) return json({ error: body.error }, body.error === 'REQUEST_TOO_LARGE' ? 413 : 400);
  if (!CODE_RE.test(String(body.value.code))) return json({ error: 'PAIR_CODE_INVALID' }, 400);
  if (!(await quota(env, 'account:' + await sha(session.sub), 40)).ok) return json({ error: 'PAIRING_RATE_LIMITED' }, 429);
  // A fresh, unguessable agent id owned by the approving account; the provider object binds owner on first connect.
  const agentId = random(18);
  const providerToken = await signProviderToken(session.sub, agentId, env.EXCHANGE_SIGNING_KEY);
  const res = await pairing(env, body.value.code).fetch('https://internal/claim', { method: 'POST', body: JSON.stringify({ token: providerToken }) });
  if (!res.ok) return json({ error: 'PAIR_CODE_EXPIRED_OR_USED' }, 409);
  return json({ agentId });
}

async function providerSocket(request, env, url) {
  if (url.searchParams.get('role') !== 'provider') return json({ error: 'EXCHANGE_ROUTE_NOT_FOUND' }, 404);
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'UPGRADE_REQUIRED' }, 426);
  const claims = await verifyProviderToken(bearer(request), env.EXCHANGE_SIGNING_KEY);
  if (!claims) return json({ error: 'PROVIDER_TOKEN_INVALID' }, 401);
  if (!invited(env, claims.sub)) return json({ error: 'EXCHANGE_NOT_INVITED' }, 403);
  // A fresh internal request: only these headers reach the provider object, never the client's own.
  return stub(env.EXCHANGE_PROVIDERS, 'agent:' + claims.agentId).fetch(new Request('https://internal/ws', {
    headers: { upgrade: 'websocket', 'x-jaco-exchange-agent': claims.agentId, 'x-jaco-exchange-sub': claims.sub, 'x-jaco-exchange-token-exp': String(claims.exp) },
  }));
}
