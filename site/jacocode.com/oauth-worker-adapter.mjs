// Release gate and composition of the account MCP gateway. The Worker sends its routes here; JacoLinkRoom sends its
// internal state operations to handleGatewayRoomRequest.
import { linkEnabled, privateOwner, privateLinkReady } from './link-mode.mjs';
import { verifySiteSession } from './auth.mjs';
import { createGrantStore } from './oauth-grant-store.mjs';
import { createGoalAdmission, CHANGES } from './goal-admission.mjs';
import { createIssuer, sha } from './oauth-issuer.mjs';
import { createAccountLink, roomOperations } from './oauth-link-transport.mjs';
import { NATIVE_READ_ADMISSION } from './local-native-read.mjs';
import { createMcpGateway } from './mcp-gateway.mjs';

const ORIGIN = 'https://jacocode.com';
const RESOURCE_METADATA = new Set(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']);
const ROUTES = new Set([...RESOURCE_METADATA, '/.well-known/oauth-authorization-server', '/oauth/authorize', '/oauth/token', '/oauth/revoke', '/oauth/register',
  '/mcp', '/link/v1/assistants', '/link/v1/assistants/revoke', '/link/v1/assistants/token']);
const GRANT_OPS = ['issue', 'issueToken', 'redeem', 'refresh', 'verify', 'revokeToken', 'revoke', 'list'];
const GOAL_OPS = ['reserve', 'settle'];
const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

export const gatewayEnabled = env => env?.MCP_ENABLED === '1' && linkEnabled(env) && privateLinkReady(env) &&
  Boolean(env.LINK_ROOMS && env.LINK_PAIRINGS && env.SESSION_SECRET) && typeof env.LINK_SIGNING_KEY === 'string' && env.LINK_SIGNING_KEY.length >= 32;

const MAX_CALLS_PER_MINUTE = 120;
const usage = new WeakMap(); // storage object -> {minute, calls per grant}; a room restart may reset it
function overLimit(storage, grant) {
  const minute = Math.floor(Date.now() / 60_000);
  let seen = usage.get(storage);
  if (seen?.minute !== minute) usage.set(storage, seen = { minute, calls: new Map() });
  seen.calls.set(grant, (seen.calls.get(grant) || 0) + 1);
  return seen.calls.get(grant) > MAX_CALLS_PER_MINUTE;
}
/** Called only from JacoLinkRoom.fetch. The room is already the account: no operation names one. */
export async function handleGatewayRoomRequest(storage, request, url) {
  const [store, ops] = url.pathname === '/oauth/grants' ? [createGrantStore(storage), GRANT_OPS]
    : url.pathname === '/goals' ? [createGoalAdmission(storage), GOAL_OPS]
      : url.pathname === '/changes' ? [createGoalAdmission(storage, { limits: CHANGES }), GOAL_OPS]
        : url.pathname === '/native-read' ? [createGoalAdmission(storage, { limits: NATIVE_READ_ADMISSION }), GOAL_OPS] : [];
  if (!store) return null;
  const { op, args } = await request.json();
  if (!ops.includes(op)) return json({ error: 'OPERATION_UNKNOWN' }, 400);
  if (op === 'verify' && overLimit(storage, String(args?.id))) return json({ error: 'RATE_LIMITED' }, 429);
  return json({ value: (await store[op](args || {})) ?? null });
}

export async function handleGateway(request, env, url) {
  if (!ROUTES.has(url.pathname)) return null;
  if (!gatewayEnabled(env)) return json({ error: 'MCP_NOT_ENABLED' }, 503);
  const origin = env.PUBLIC_ORIGIN || ORIGIN;
  const owner = env.LINK_ENABLED === 'private' ? privateOwner(env) : '';
  const admits = session => !owner || String(session.email).trim().toLowerCase() === owner;
  const grants = sub => roomOperations(env.LINK_ROOMS, sub, GRANT_OPS, '/oauth/grants');

  const issuerFor = () => createIssuer({
    origin, secret: env.LINK_SIGNING_KEY, sessionSecret: env.SESSION_SECRET, admits, grants,
    member: async () => owner ? sha('owner:' + owner) : null,
    allow: async (identity, limit) => (await env.LINK_PAIRINGS.get(env.LINK_PAIRINGS.idFromName('quota:' + identity))
      .fetch('https://internal/quota', { method: 'POST', body: JSON.stringify({ limit }) })).ok,
  });
  if (url.pathname.startsWith('/link/v1/assistants')) {
    const session = await verifySiteSession(request, env.SESSION_SECRET);
    if (!session) return json({ error: 'ACCOUNT_LOGIN_REQUIRED' }, 401);
    if (!admits(session)) return json({ error: 'LINK_ACCOUNT_NOT_ALLOWED' }, 403);
    const list = url.pathname === '/link/v1/assistants';
    if (url.pathname === '/link/v1/assistants/token') {
      if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
      if (request.headers.get('origin') !== origin) return json({ error: 'ORIGIN_DENIED' }, 403);
      const terms = await env.LINK_ROOMS.get(env.LINK_ROOMS.idFromName('account:' + session.sub)).fetch('https://internal/terms').then(r => r.json()).catch(() => null);
      if (!terms?.accepted) return json({ error: 'TERMS_REQUIRED' }, 403);
      const body = await request.json().catch(() => null);
      const made = await issuerFor().personalToken(session.sub, { name: body?.name, scopes: body?.scopes });
      return made ? json(made) : json({ error: 'TOKEN_NOT_CREATED', message: 'Name 1-60 characters, at least one allowed scope, and room for another assistant (remove one first).' }, 400);
    }
    if (request.method !== (list ? 'GET' : 'POST')) return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
    if (list) return json({ assistants: await grants(session.sub).list({}) });
    if (request.headers.get('origin') !== origin) return json({ error: 'ORIGIN_DENIED' }, 403);
    const body = await request.json().catch(() => null);
    return json({ revoked: await grants(session.sub).revoke({ id: String(body?.id || '').slice(0, 64) }) });
  }
  // The consent page for an assistant is shown only to an account that has accepted the current terms.
  if (url.pathname === '/oauth/authorize' && request.method === 'GET' && url.search === '?resume=1') {
    const session = await verifySiteSession(request, env.SESSION_SECRET);
    if (session && admits(session)) {
      const terms = await env.LINK_ROOMS.get(env.LINK_ROOMS.idFromName('account:' + session.sub)).fetch('https://internal/terms').then(r => r.json()).catch(() => null);
      if (!terms?.accepted) return new Response(null, { status: 302, headers: { location: '/link/terms.html?next=' + encodeURIComponent('/oauth/authorize?resume=1'), 'cache-control': 'no-store' } });
    }
  }
  const issuer = issuerFor();
  const gateway = createMcpGateway({
    origin, verify: issuer.verify, runtimeCompat: env.MCP_RUNTIME_COMPAT_ENABLED === '1',
    link: token => createAccountLink({ namespace: env.LINK_ROOMS, sub: token.sub, expiresAt: token.expiresAt }),
    assistants: token => grants(token.sub).list({}),
    goals: token => roomOperations(env.LINK_ROOMS, token.sub, GOAL_OPS, '/goals'),
    nativeGitFixture: env.MCP_NATIVE_GIT_FIXTURE_ENABLED === '1',
    nativeReads: env.MCP_NATIVE_READ_ENABLED === '1'
      ? token => roomOperations(env.LINK_ROOMS, token.sub, GOAL_OPS, '/native-read')
      : null,
    changes: token => roomOperations(env.LINK_ROOMS, token.sub, GOAL_OPS, '/changes'),
  });
  if (RESOURCE_METADATA.has(url.pathname)) return gateway.metadata(request);
  return url.pathname === '/mcp' ? gateway.handle(request) : issuer.handle(request, url);
}
