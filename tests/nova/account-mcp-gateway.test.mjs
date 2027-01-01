// The real Worker, issuer, gateway and Link room in one process. Only Durable Object plumbing, the Google session
// cookie and the computer at the other end are fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import worker, { JacoLinkRoom, JacoLinkPairing } from '../../site/jacocode.com/worker.mjs';
import { TERMS_VERSION } from '../../site/jacocode.com/terms.mjs';
import { knownClient, sha } from '../../site/jacocode.com/oauth-issuer.mjs';
import { TOOLS, VERIFIED_TOOLS, versionAtLeast, createMcpOperationDispatcher, screenHolderFor } from '../../site/jacocode.com/mcp-gateway.mjs';
// Every signed-in account gets every tool; tools held inside an open reviewer lease or window choice say so.
const ACCOUNT_TOOLS = TOOLS.filter(t => t.scope !== null).map(t => t.name).sort();
const previewOnly = tools => tools.filter(t => /^Private /.test(t.description));
import { createAccountLink, roomOperations } from '../../site/jacocode.com/oauth-link-transport.mjs';
import { createSharedMemory } from '../../runtime/src/server/connected/sharedMemory.mjs';
import { createGoalAdmission } from '../../site/jacocode.com/goal-admission.mjs';

const ORIGIN = 'https://jacocode.com', RESOURCE = ORIGIN + '/mcp';
const CHATGPT = 'https://chatgpt.com/oauth/client.json', CHATGPT_BACK = 'https://chatgpt.com/connector_platform_oauth_redirect';
const PC = 'abcdefghijklmnopqrst', PC2 = 'bbcdefghijklmnopqrst';

class Storage {
  data = new Map(); queue = Promise.resolve();
  async get(k) { return structuredClone(this.data.get(k)); }
  async put(k, v) { this.data.set(k, structuredClone(v)); }
  async delete(k) { return this.data.delete(k); }
  async list({ prefix = '' } = {}) { return new Map([...this.data].filter(([k]) => k.startsWith(prefix)).sort().map(([k, v]) => [k, structuredClone(v)])); }
  async setAlarm() {}
  transaction(fn) { const run = this.queue.then(() => fn(this)); this.queue = run.catch(() => {}); return run; }
}
function namespace(Class, getEnv=()=>undefined) {
  const objects = new Map();
  return {
    objects, idFromName: name => name,
    get(name) {
      if (!objects.has(name)) {
        const sockets = [], storage = new Storage();
        const socket = (attachment, receive) => {
          const ws = {
            deserializeAttachment: () => structuredClone(attachment), serializeAttachment: v => { attachment = structuredClone(v); },
            send: text => receive(text), close: () => { sockets.splice(sockets.indexOf(ws), 1); object.webSocketClose(ws); },
          };
          sockets.push(ws); return ws;
        };
        const ctx = { storage, getWebSockets: () => [...sockets], upgrade(attachment) {
          const listeners = { message: [], close: [], error: [] };
          const server = socket(attachment, text => queueMicrotask(() => listeners.message.forEach(f => f({ data: text }))));
          return { status: 101, webSocket: {
            accept() {}, addEventListener: (kind, f) => listeners[kind].push(f), send: text => void object.webSocketMessage(server, text),
            close: () => { if (sockets.includes(server)) sockets.splice(sockets.indexOf(server), 1); },
          } };
        } };
        const object = new Class(ctx,getEnv());
        objects.set(name, { object, storage, socket });
      }
      const { object } = objects.get(name);
      return { fetch: (input, init) => object.fetch(input instanceof Request ? input : new Request(input, init)) };
    },
  };
}
function world(overrides = {}, {roomEnvironment=false} = {}) {
  const env = { LINK_ENABLED: '1', MCP_ENABLED: '1', SESSION_SECRET: 'fixture-session', LINK_SIGNING_KEY: 'fixture-signing-key-that-is-long-enough', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x',
    LINK_ROOMS: namespace(JacoLinkRoom,()=>roomEnvironment?env:undefined), LINK_PAIRINGS: namespace(JacoLinkPairing), ASSETS: { fetch: async () => new Response('asset') }, ...overrides };
  const fixtureGrants = new Map();
  const cookieFor = (sub, email = sub + '@example.invalid') => {
    const body = Buffer.from(JSON.stringify({ sub, email, name: sub, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    return 'jaco_session=' + body + '.' + createHmac('sha256', env.SESSION_SECRET).update(body).digest('base64url');
  };
  const fetch = (path, { method = 'GET', headers = {}, body } = {}) => worker.fetch(new Request(ORIGIN + path, { method, headers, body, redirect: 'manual' }), env);
  const post = (path, fields, headers = {}) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString() });
  /** A computer that is online for an account. respond(rpc) returns {status, body}, or null to never answer. */
  async function pc(sub, respond, deviceId = PC) {
    env.LINK_ROOMS.get('account:' + sub);
    const room = env.LINK_ROOMS.objects.get('account:' + sub), seen = [], probes = [], screenIntents = [];
    await room.storage.put('device:' + deviceId, { label: 'Windows PC', createdAt: '2026-12-12T00:00:00.000Z' });
    const host = room.socket({ role: 'host', deviceId, sessionId: 'host-' + deviceId, expiresAt: Date.now() + 1e7, pending: [] }, async text => {
      const rpc = JSON.parse(text);
      if(['owner_screen_intent','owner_screen_intent_revoke','owner_screen_select'].includes(rpc.type)){screenIntents.push(rpc);return;}
      if (!(rpc.method === 'GET' && rpc.path === '/api/runtime/identity' && !rpc.explicit)) seen.push(rpc); else probes.push(rpc);
      const answer = await respond(rpc);
      if (answer) await room.object.webSocketMessage(host, JSON.stringify({ type: 'rpc_result', id: rpc.id, ...answer }));
    });
    return { seen, probes, host, screenIntents };
  }
  const acceptTerms = (sub, email) => fetch('/link/v1/terms', { method: 'POST', headers: { origin: ORIGIN, cookie: cookieFor(sub, email), 'content-type': 'application/json' }, body: JSON.stringify({ version: TERMS_VERSION, read: true, fullAccess: true }) });
  async function consent(sub, { accept = true, client = CHATGPT, redirect = CHATGPT_BACK, scope = 'jaco.read jaco.tools jaco.write jaco.goal jaco.memory', email, query = {} } = {}) {
    const verifier = randomBytes(32).toString('base64url');
    const params = { client_id: client, redirect_uri: redirect, response_type: 'code', scope, resource: RESOURCE, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), state: 'fixture-state', ...query };
    for (const k of Object.keys(params)) if (params[k] === undefined) delete params[k];
    if (accept) await acceptTerms(sub, email);
    const cookie = cookieFor(sub, email);
    const page = await fetch('/oauth/authorize?' + new URLSearchParams(params), { headers: { cookie } });
    const html = await page.text();
    return { page, html, verifier, cookie, client, redirect, token: /name="consent" value="([^"]+)"/.exec(html)?.[1] };
  }
  async function connect(sub, options = {}) {
    const c = await consent(sub, options);
    const fields = new URLSearchParams({ consent: c.token, decision: 'allow' });
    for (const s of options.ticked || ['jaco.read', 'jaco.tools', 'jaco.write', 'jaco.goal', 'jaco.memory']) fields.append('scope', s);
    const allowed = await post('/oauth/authorize', fields, { cookie: c.cookie, origin: ORIGIN });
    const back = new URL(allowed.headers.get('location'));
    const exchange = (extra = {}) => post('/oauth/token', { grant_type: 'authorization_code', client_id: c.client, redirect_uri: c.redirect, resource: RESOURCE, code: back.searchParams.get('code'), code_verifier: c.verifier, ...extra });
    const tokens = options.noExchange ? null : await (await exchange()).json();
    if (tokens?.access_token) fixtureGrants.set(tokens.access_token, {
      sub, scopes: tokens.scope.split(' '), expiresAt: Date.now() + 3600000,
      grant: randomBytes(16).toString('hex'),
      exempt: String(env.LINK_OWNER_EMAIL || '').toLowerCase() === String(options.email || sub + '@example.invalid').toLowerCase(),
    });
    return { ...c, allowed, back, exchange, tokens };
  }
  const refresh = (token, client = CHATGPT) => post('/oauth/token', { grant_type: 'refresh_token', client_id: client, refresh_token: token, resource: RESOURCE });
  const rpc = async (token, method, params, id = 1) => fetch('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  const call = async (token, name, args = {}) => (await (await rpc(token, 'tools/call', { name, arguments: args })).json()).result;
  // Internal operation-contract fixture: no HTTP endpoint, environment switch,
  // or bypass in createMcpGateway. This directly exercises the real server-side
  // dispatcher, bounded Link transport and durable room admission after an
  // explicit synthetic OAuth setup. Public refusal is asserted independently.
  const runtimeCall = async (bearer, name, args = {}) => {
    const token = fixtureGrants.get(bearer);
    assert.ok(token && token.expiresAt > Date.now(), 'internal fixture requires its own live synthetic OAuth grant');
    const link = t => createAccountLink({ namespace: env.LINK_ROOMS, sub: t.sub, expiresAt: t.expiresAt, exempt: t.exempt });
    const admission = (t, ops, endpoint) => {
      const room = roomOperations(env.LINK_ROOMS, t.sub, ops, endpoint);
      return { ...room, reserve: args => room.reserve({ ...args, exempt: t.exempt === true }) };
    };
    const dispatcher = createMcpOperationDispatcher({ origin: ORIGIN, link,
      goals: t => admission(t, ['reserve','settle','intake'], '/goals'),
      changes: t => admission(t, ['reserve','settle'], '/changes'),
      runtimeCompat: env.MCP_RUNTIME_COMPAT_ENABLED === '1', goalIntake: env.MCP_GOAL_INTAKE_ENABLED !== '0' });
    const prepared = dispatcher.prepare({ name, arguments: args }, token);
    if (prepared.result) return prepared.result;
    if (prepared.error) throw new Error(prepared.error.message);
    try { return (await dispatcher.dispatch(prepared, token, link(token))).result; }
    catch (error) { return dispatcher.failure(error).result; }
  };
  return { env, fetch, post, cookieFor, pc, consent, connect, refresh, rpc, call, runtimeCall, acceptTerms };
}
// Explicit synthetic reviewer account/device, never a global test switch.
const reviewerWorld = (sub, tools, overrides = {}) => world({
  LINK_OWNER_EMAIL: sub + '@example.invalid',
  MCP_REVIEWER_PREVIEW: JSON.stringify({ subject: sub, deviceId: PC, issuedAtMs: Date.now() - 1,
    expiresAtMs: Date.now() + 60_000, tools }),
  ...overrides,
});
const identityFixture = (workshop = { remoteEnabled: true, modelEnabled: false }) =>
  ({ status: 200, body: { success: true, version: '0.25.25', capabilities: { toolWorkshop: workshop } } });
const atLater = async (ms, run) => { const real = Date.now; try { Date.now = () => real() + ms; return await run(); } finally { Date.now = real; } };

test('the gateway is off by default and never changes Link', async () => {
  for (const change of [{ MCP_ENABLED: undefined }, { MCP_ENABLED: '0' }, { LINK_ENABLED: '0' }, { LINK_SIGNING_KEY: 'short' }, { LINK_ENABLED: 'private' }]) {
    const w = world(change);
    for (const path of ['/mcp', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/oauth/authorize']) assert.equal((await w.fetch(path)).status, 503, path);
  }
  const w = world({ MCP_ENABLED: undefined });
  assert.equal((await w.fetch('/link/v1/hosts', { headers: { cookie: w.cookieFor('a') } })).status, 200);
});

test('discovery is complete: challenge, resource, issuer', async () => {
  const w = world();
  const denied = await w.fetch('/mcp');
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('www-authenticate'), 'Bearer resource_metadata="https://jacocode.com/.well-known/oauth-protected-resource/mcp", scope="jaco.read jaco.tools jaco.write jaco.goal jaco.memory"');
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) assert.equal((await (await w.fetch(path)).json()).resource, RESOURCE);
  const issuer = await (await w.fetch('/.well-known/oauth-authorization-server')).json();
  assert.equal(issuer.issuer, ORIGIN);
  assert.equal(issuer.client_id_metadata_document_supported, true);
  assert.equal(issuer.authorization_response_iss_parameter_supported, true);
  assert.deepEqual(issuer.grant_types_supported, ['authorization_code', 'refresh_token']);
});

test('OAuth-first MCP: public discovery and website, every tool requires owner sign-in', async () => {
  const w = world(), pc = await w.pc('owner', async () => ({ status: 200, body: {} }));
  assert.equal((await w.fetch('/.well-known/oauth-protected-resource/mcp')).status, 200);
  assert.equal((await w.fetch('/.well-known/oauth-authorization-server')).status, 200);
  for (const [method, params] of [['initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'review', version: '1' } }], ['tools/list', {}], ...TOOLS.map(t => ['tools/call', {name:t.name,arguments:{}}])]) {
    const refused=await w.rpc(null,method,params);
    assert.equal(refused.status,401,method+' '+(params.name||''));
    assert.match(refused.headers.get('www-authenticate'),/Bearer resource_metadata=/);
  }
  assert.equal((await w.fetch('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})})).status,401);
  assert.equal((await w.rpc('invalid-token','tools/list')).status,401);
  const {tokens}=await w.connect('owner',{ticked:[]});
  assert.equal(tokens.scope,'jaco.read');
  const list=await (await w.rpc(tokens.access_token,'tools/list')).json();
  assert.ok(list.result.tools.every(t=>t.securitySchemes.length===1&&t.securitySchemes[0].type==='oauth2'&&t.securitySchemes[0].scopes.length===1));
  assert.deepEqual(list.result.tools.find(t=>t.name==='jaco_start').securitySchemes,[{type:'oauth2',scopes:['jaco.read']}]);
  const start=await w.call(tokens.access_token,'jaco_start');
  assert.equal(start.structuredContent.installUrl,ORIGIN+'/link/install.html');
  assert.equal(start.structuredContent.connectUrl,ORIGIN+'/connect');
  const invalid=await w.rpc(tokens.access_token,'tools/call',{name:'jaco_start',arguments:{path:'/private'}});
  assert.equal((await invalid.json()).error.code,-32602);
  assert.equal(pc.seen.length,0); assert.equal(pc.probes.length,0);
  assert.equal((await w.post('/oauth/revoke',{client_id:CHATGPT,token:tokens.refresh_token})).status,200);
  assert.equal((await w.rpc(tokens.access_token,'tools/call',{name:'jaco_start',arguments:{}})).status,401);
});

test('only the pinned clients and their own return addresses are accepted', () => {
  assert.ok(knownClient(CHATGPT).redirect(CHATGPT_BACK));
  const app = knownClient('https://chatgpt.com/oauth/app_1/client.json');
  assert.ok(app.redirect('https://chatgpt.com/connector/oauth/app_1'));
  assert.ok(!app.redirect('https://chatgpt.com/connector/oauth/app_2'));
  assert.ok(!knownClient(CHATGPT).redirect('https://chatgpt.com/connector/oauth/undefined'));
  const code = knownClient('https://claude.ai/oauth/claude-code-client-metadata');
  for (const uri of ['http://localhost:49152/callback', 'http://127.0.0.1:1/callback']) assert.ok(code.redirect(uri), uri);
  for (const uri of ['http://localhost.evil.example/callback', 'http://127.0.0.1:1/other', 'https://localhost/callback', 'http://user@localhost/callback', 'http://localhost/callback?x=1', 'javascript:alert(1)', undefined]) assert.ok(!code.redirect(uri), String(uri));
  for (const id of ['https://evil.example/client.json', 'https://chatgpt.com.evil.example/oauth/client.json', 'https://chatgpt.com/oauth/a/b/client.json', '', null]) assert.equal(knownClient(id), null);
});

test('dynamic registration (RFC 7591) is advertised, only accepts pinned return addresses, and the registered client completes the flow', async () => {
  const w = world();
  const issuer = await (await w.fetch('/.well-known/oauth-authorization-server')).json();
  assert.equal(issuer.registration_endpoint, ORIGIN + '/oauth/register');
  const register = (body, headers = { 'content-type': 'application/json' }) => w.fetch('/oauth/register', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const ok = await register({ client_name: 'My spoof', redirect_uris: [CHATGPT_BACK], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  assert.equal(ok.status, 201);
  const client = await ok.json();
  assert.match(client.client_id, /^dcr_/);
  assert.equal(client.client_name, 'ChatGPT'); // the name is derived from the address, never taken from the caller
  assert.deepEqual(client.redirect_uris, [CHATGPT_BACK]);
  for (const bad of [
    { redirect_uris: ['https://evil.example/cb'] }, { redirect_uris: [CHATGPT_BACK, 'https://evil.example/cb'] }, { redirect_uris: ['http://localhost/callback'] },
    { redirect_uris: [] }, {}, { redirect_uris: [CHATGPT_BACK + '?x=1'] }, { redirect_uris: [CHATGPT_BACK], token_endpoint_auth_method: 'private_key_jwt' },
  ]) assert.equal((await register(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await register('not json')).status, 400);
  assert.equal((await register({ redirect_uris: [CHATGPT_BACK] }, { 'content-type': 'text/plain' })).status, 400);
  assert.equal((await w.fetch('/oauth/register')).status, 405);
  const done = await w.connect('owner', { client: client.client_id });
  assert.equal(done.allowed.status, 302);
  assert.ok(done.tokens.access_token);
  // A registered client cannot use an address it did not register, and a forged client id is refused.
  const other = await w.consent('owner', { client: client.client_id, redirect: 'https://chatgpt.com/connector/oauth/abc' });
  assert.equal(other.page.status, 400);
  const forged = await w.consent('owner', { client: client.client_id.slice(0, -2) + 'AA' });
  assert.equal(forged.page.status, 400);
});

test('a request that cannot be trusted is answered here, never redirected', async () => {
  const w = world();
  for (const query of [{ client_id: 'https://evil.example/client.json' }, { redirect_uri: 'https://evil.example/' }]) {
    const { page, html } = await w.consent('owner', { query });
    assert.equal(page.status, 400); assert.equal(page.headers.get('location'), null); assert.ok(!html.includes('evil.example'));
  }
  const wrong = await w.consent('owner', { query: { resource: 'https://other.example/mcp' } });
  assert.equal(new URL(wrong.page.headers.get('location')).searchParams.get('error'), 'invalid_target');
  // A client that another server's metadata sent here names no resource, or only that server's.
  const params = { client_id: CHATGPT, redirect_uri: CHATGPT_BACK, response_type: 'code', code_challenge_method: 'S256', code_challenge: 'a'.repeat(43), state: 's' };
  const unnamed = await w.fetch('/oauth/authorize?' + new URLSearchParams(params), { headers: { cookie: w.cookieFor('owner') } });
  assert.equal(new URL(unnamed.headers.get('location')).searchParams.get('error'), 'invalid_target');
  const plain = await w.consent('owner', { query: { code_challenge_method: 'plain' } });
  assert.equal(new URL(plain.page.headers.get('location')).searchParams.get('error'), 'invalid_request');
});

test('sign-in keeps the request and the consent page lets the browser finish', async () => {
  const w = world();
  const query = new URLSearchParams({ client_id: CHATGPT, redirect_uri: CHATGPT_BACK, response_type: 'code', resource: RESOURCE, code_challenge_method: 'S256', code_challenge: 'a'.repeat(43), state: 's' });
  const start = await w.fetch('/oauth/authorize?' + query);
  assert.equal(start.headers.get('location'), '/auth/google?next=%2Foauth%2Fauthorize%3Fresume%3D1');
  const held = start.headers.get('set-cookie').split(';')[0];
  assert.match(start.headers.get('set-cookie'), /^__Host-jaco_mcp_request=.*; Path=\/; .*HttpOnly; Secure; SameSite=Lax$/);
  const google = await w.fetch('/auth/google?next=%2Foauth%2Fauthorize%3Fresume%3D1');
  const pending = JSON.parse(Buffer.from(google.headers.get('set-cookie').split('=')[1].split('.')[0], 'base64url'));
  assert.equal(pending.returnTo, '/oauth/authorize?resume=1');
  // An account that has not accepted the terms is sent to them first, and the consent page follows the acceptance.
  const gated = await w.fetch('/oauth/authorize?resume=1', { headers: { cookie: held + '; ' + w.cookieFor('owner') } });
  assert.equal(gated.status, 303);
  assert.equal(gated.headers.get('location'), '/link/terms.html?next=%2Foauth%2Fauthorize%3Fresume%3D1');
  const accepted = await w.fetch('/link/v1/terms', { method: 'POST', headers: { origin: ORIGIN, cookie: w.cookieFor('owner'), 'content-type': 'application/json' }, body: JSON.stringify({ version: TERMS_VERSION, read: true, fullAccess: true }) });
  assert.equal(accepted.status, 200);
  const page = await w.fetch('/oauth/authorize?resume=1', { headers: { cookie: held + '; ' + w.cookieFor('owner') } });
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /owner@example\.invalid/);
  // no-referrer makes the form send "Origin: null"; form-action blocks Chromium's redirect back to the client.
  assert.equal(page.headers.get('referrer-policy'), 'same-origin');
  assert.doesNotMatch(page.headers.get('content-security-policy'), /form-action/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal((await w.fetch('/oauth/authorize?resume=1', { headers: { cookie: w.cookieFor('owner') } })).status, 400);
});

test('consent belongs to the account on the page, to this origin, and is used once', async () => {
  const w = world(), c = await w.consent('owner');
  const send = headers => w.post('/oauth/authorize', { consent: c.token, decision: 'allow' }, headers);
  assert.equal((await send({ cookie: c.cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await send({ cookie: c.cookie })).status, 403);
  assert.equal((await send({ cookie: w.cookieFor('other'), origin: ORIGIN })).status, 400);
  assert.equal((await send({ origin: ORIGIN })).status, 400);
  const ok = await send({ cookie: c.cookie, origin: ORIGIN });
  const back = new URL(ok.headers.get('location'));
  assert.equal(back.origin + back.pathname, CHATGPT_BACK);
  assert.equal(back.searchParams.get('state'), 'fixture-state'); assert.equal(back.searchParams.get('iss'), ORIGIN);
  assert.equal((await send({ cookie: c.cookie, origin: ORIGIN })).status, 400);
  const d = await w.consent('owner');
  const denied = new URL((await w.post('/oauth/authorize', { consent: d.token, decision: 'deny' }, { cookie: d.cookie, origin: ORIGIN })).headers.get('location'));
  assert.equal(denied.searchParams.get('error'), 'access_denied'); assert.equal(denied.searchParams.get('code'), null);
});

test('the code needs its verifier, client and address, works once, and a replay ends the grant', async () => {
  const w = world(), c = await w.connect('owner', { noExchange: true });
  for (const extra of [{ code_verifier: 'b'.repeat(43) }, { client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata' }, { redirect_uri: 'https://chatgpt.com/other' }]) assert.equal((await (await c.exchange(extra)).json()).error, 'invalid_grant');
  const answers = await Promise.all([c.exchange(), c.exchange()]);
  assert.deepEqual(answers.map(r => r.status).sort(), [200, 400]);
  const { access_token } = await answers.find(r => r.status === 200).json();
  assert.equal((await w.rpc(access_token, 'ping')).status, 401);
});

test('refresh rotates, survives a lost answer, and a later replay ends the grant', async () => {
  const w = world(), { tokens } = await w.connect('owner');
  assert.equal(tokens.token_type, 'Bearer'); assert.ok(tokens.expires_in > 3500 && tokens.expires_in <= 3600);
  const second = await (await w.refresh(tokens.refresh_token)).json();
  assert.ok(second.access_token && second.refresh_token !== tokens.refresh_token);
  const lost = await (await w.refresh(tokens.refresh_token)).json();
  assert.ok(lost.access_token);
  for (const t of [second, lost]) assert.equal((await w.refresh(t.refresh_token)).status, 200, 'both answers of a double refresh stay valid');
  assert.equal((await w.refresh(second.access_token)).status, 400, 'an access token is not a refresh token');
  assert.equal((await w.rpc(lost.access_token, 'ping')).status, 200);
  assert.equal((await atLater(120_000, () => w.refresh(tokens.refresh_token))).status, 400);
  assert.equal((await w.rpc(lost.access_token, 'ping')).status, 401);
});

test('parallel refreshes all stay valid', async () => {
  const w = world(), { tokens } = await w.connect('owner');
  const all = await Promise.all(Array.from({ length: 6 }, async () => (await w.refresh(tokens.refresh_token)).json()));
  for (const t of all) { assert.equal((await w.rpc(t.access_token, 'ping')).status, 200); assert.equal((await w.refresh(t.refresh_token)).status, 200); }
});

test('tokens stop after an hour and forged tokens never reach a room', async () => {
  const w = world(), { tokens } = await w.connect('owner');
  assert.equal((await w.rpc(tokens.access_token, 'ping')).status, 200);
  const [route, secret] = tokens.access_token.split('.');
  const rooms = w.env.LINK_ROOMS.objects.size;
  for (const bad of [`${route}.${'a'.repeat(43)}`, `${route.slice(0, -8)}AAAAAAAA.${secret}`, `${'a'.repeat(80)}.${secret}`, tokens.refresh_token]) assert.equal((await w.rpc(bad, 'ping')).status, 401);
  assert.equal(w.env.LINK_ROOMS.objects.size, rooms);
  assert.equal((await atLater(3601_000, () => w.rpc(tokens.access_token, 'ping'))).status, 401);
});

test('each account reaches only its own computer', async () => {
  const w = world(), a = await w.pc('anna', async () => ({ status: 200, body: { type:'file',content:'anna',owner:'anna' } })), b = await w.pc('bo', async () => ({ status: 200, body: { type:'file',content:'bo',owner:'bo' } }), PC2);
  const anna = (await w.connect('anna')).tokens.access_token, bo = (await w.connect('bo')).tokens.access_token;
  assert.equal((await w.call(anna, 'jaco_read_file',{path:'fixture.txt'})).structuredContent.content, 'anna');
  assert.equal((await w.call(bo, 'jaco_read_file',{path:'fixture.txt'})).structuredContent.content, 'bo');
  const cross = await w.call(anna, 'jaco_read_file', { computer: PC2,path:'fixture.txt' });
  assert.equal(cross.isError, true); assert.equal(cross.structuredContent.error, 'COMPUTER_UNKNOWN');
  assert.equal(a.seen.length, 1); assert.equal(b.seen.length, 1);
  assert.equal((await w.runtimeCall(anna,'jaco_identity')).structuredContent.identity.owner,'anna');
  assert.equal((await w.runtimeCall(bo,'jaco_identity')).structuredContent.identity.owner,'bo');
  assert.equal((await w.runtimeCall(anna,'jaco_identity',{computer:PC2})).structuredContent.error,'COMPUTER_UNKNOWN');
  assert.equal(a.probes.length,1); assert.equal(b.probes.length,1);
  assert.deepEqual((await w.call(anna, 'jaco_account')).structuredContent.computers.map(c => c.computer), [PC]);
});

test('private mode admits only the owner, and changing the owner ends the grant', async () => {
  const w = world({ LINK_ENABLED: 'private', LINK_OWNER_EMAIL: 'Owner@example.invalid' });
  const stranger = await w.consent('stranger');
  assert.equal(stranger.page.status, 403); assert.equal(stranger.token, undefined); assert.match(stranger.html, /private preview/);
  const { tokens } = await w.connect('owner');
  assert.equal((await w.rpc(tokens.access_token, 'ping')).status, 200);
  w.env.LINK_OWNER_EMAIL = 'new@example.invalid';
  assert.equal((await w.rpc(tokens.access_token, 'ping')).status, 401);
  assert.equal((await w.refresh(tokens.refresh_token)).status, 400);
});

test('the account sees its assistants and removes one at once', async () => {
  const w = world(), { tokens, cookie } = await w.connect('owner');
  const { assistants } = await (await w.fetch('/link/v1/assistants', { headers: { cookie } })).json();
  assert.equal(assistants.length, 1); assert.equal(assistants[0].clientName, 'ChatGPT');
  // The id is random and can spell any of these words, so it is left out here and compared with the real tokens below.
  assert.doesNotMatch(JSON.stringify(assistants.map(a => ({ ...a, id: '' }))), /hash|challenge|access|refresh/i);
  for (const secret of [tokens.access_token, tokens.refresh_token]) { assert.ok(secret); assert.ok(!JSON.stringify(assistants).includes(secret)); }
  const remove = headers => w.fetch('/link/v1/assistants/revoke', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ id: assistants[0].id }) });
  assert.equal((await remove({ cookie, origin: 'https://evil.example' })).status, 403);
  assert.deepEqual(await (await remove({ cookie: w.cookieFor('other'), origin: ORIGIN })).json(), { revoked: false });
  assert.deepEqual(await (await remove({ cookie, origin: ORIGIN })).json(), { revoked: true });
  assert.equal((await w.rpc(tokens.access_token, 'ping')).status, 401);
  const again = await w.connect('owner');
  assert.equal((await w.post('/oauth/revoke', { client_id: CHATGPT, token: again.tokens.refresh_token })).status, 200);
  assert.equal((await w.rpc(again.tokens.access_token, 'ping')).status, 401);
});

test('MCP handshake, tool list and protocol errors', async () => {
  const w = world(), token = (await w.connect('owner')).tokens.access_token;
  const init = await (await w.rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  const { tools } = (await (await w.rpc(token, 'tools/list')).json()).result;
  assert.deepEqual([...tools.map(t => t.name)].sort(), ACCOUNT_TOOLS);
  for (const t of tools) { assert.equal(t.inputSchema.additionalProperties, false); assert.equal(t.securitySchemes[0].type, 'oauth2'); assert.equal(t.scope, undefined); }
  assert.equal(tools.some(t => t.name === 'jaco_run'), false, 'retired command tool is not advertised');
  assert.deepEqual(tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name), TOOLS.filter(t => t.scope !== null && !t.annotations.readOnlyHint).map(t => t.name));
  for(const t of tools){assert.ok(t.annotations.title);assert.equal(typeof t.annotations.readOnlyHint,'boolean');assert.equal(typeof t.annotations.destructiveHint,'boolean');assert.equal(typeof t.annotations.openWorldHint,'boolean');if(!t.annotations.readOnlyHint&&VERIFIED_TOOLS.includes(t.name))assert.equal(t.annotations.destructiveHint,true,t.name);}
  assert.doesNotMatch(init.result.instructions,/do not use other tools|before any other tool/i);
  assert.doesNotMatch(tools.find(t=>t.name==='jaco_account').description,/ALWAYS call this first|before any other tool/i);
  const raw = (body, headers = {}) => w.fetch('/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers }, body });
  assert.equal((await raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status, 202);
  assert.equal((await raw('{')).status, 400);
  assert.equal((await raw('[]')).status, 400);
  assert.equal((await raw('{}', { 'mcp-protocol-version': '1999-01-01' })).status, 400);
  assert.equal((await raw(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'x', params: { p: 'x'.repeat(60_000) } }))).status, 413);
  assert.equal((await w.fetch('/mcp', { headers: { authorization: 'Bearer ' + token } })).status, 405);
  assert.equal((await (await w.rpc(token, 'tools/call', { name: 'jaco_identity', arguments: { path: '/etc' } })).json()).error.code, -32602);
  assert.equal((await (await w.rpc(token, 'tools/call', { name: 'shell' })).json()).error.code, -32602);
  assert.equal((await (await w.rpc(token, 'resources/list')).json()).error.code, -32601);
});

test('preview consent starts with base access and scope view is not a local grant', async () => {
  const w = world();
  const { html, tokens } = await w.connect('owner', { ticked: [] });
  assert.match(html, /value="jaco\.read" checked disabled/);
  for (const scope of ['jaco.tools', 'jaco.write', 'jaco.goal', 'jaco.memory']) {
    assert.ok(html.includes(`value="${scope}">`), scope);
    assert.ok(!html.includes(`value="${scope}" checked`), scope);
  }
  assert.equal(tokens.scope, 'jaco.read');
  const account = (await w.call(tokens.access_token, 'jaco_account')).structuredContent;
  assert.equal(account.toolAccess.catalogTotal, ACCOUNT_TOOLS.length); assert.equal(account.toolAccess.verifiedTools.length, 10); assert.deepEqual(account.toolAccess.hiddenTools, []);
  assert.ok(account.toolAccess.notYetLiveVerified.includes('jaco_see'), 'what has no live receipt is said, not hidden');
  assert.deepEqual(account.toolAccess.grantedScopes, ['jaco.read']);
  for (const tool of ['jaco_submit_goal', 'jaco_write_file', 'jaco_memory_write', 'jaco_read_file']) {
    assert.ok(!account.toolAccess.scopeCandidates.includes(tool), tool);
  }
  assert.match(account.toolAccess.note, /not a local grant/);
  assert.equal(account.toolAccess.gameboard.read, 'jaco_plan');
  assert.equal(account.toolAccess.gameboard.comment, 'jaco_plan_comment');
});

test('a permission the user unticked is not used', async () => {
  const w = world(), pc = await w.pc('owner', async () => ({ status: 200, body: {} }));
  const { tokens } = await w.connect('owner', { ticked: ['jaco.tools'] });
  assert.equal(tokens.scope, 'jaco.read jaco.tools');
  const refused = await w.call(tokens.access_token, 'jaco_submit_goal', { goal: 'Build a page', requestId: 'request-0001' });
  assert.equal(refused.isError, true); assert.equal(refused.structuredContent.error, 'PERMISSION_MISSING');
  assert.match(refused._meta['mcp/www_authenticate'][0], /error="insufficient_scope"/);
  assert.equal(pc.seen.length, 0);
});

test('no computer, offline, several computers and an old JACO each say what to do', async () => {
  const w = world(), token = (await w.connect('owner')).tokens.access_token;
  const none = await w.call(token, 'jaco_account');
  assert.deepEqual(none.structuredContent.computers, []); assert.equal(none.structuredContent.steps.length, 3);
  assert.match(none.structuredContent.installUrl, /^https:\/\/[^/]+\/link\/install\.html$/, 'a chat that finds no computer hands the user the install page');
  assert.equal(none.structuredContent.firstRun, true);
  assert.match(none.structuredContent.doThisFirst, /JACO Link[\s\S]*JACO-Setup\.exe[\s\S]*optional[\s\S]*same Google account/, 'the chat is told every step of the first run');
  const refused = (await w.call(token, 'jaco_plan')).structuredContent;
  assert.equal(refused.error, 'NO_COMPUTER'); assert.equal(refused.installUrl, none.structuredContent.installUrl);
  const pc = await w.pc('owner', async () => ({ status: 403, body: { error: 'REMOTE_CALL_NOT_PERMITTED' } }));
  const old = await w.call(token, 'jaco_read_file',{path:'fixture.txt'});
  assert.equal(old.isError, true, 'a refusal without version evidence must remain a refusal');
  assert.equal(old.structuredContent.error, 'REMOTE_CALL_NOT_PERMITTED');
  assert.equal(old.structuredContent.updateAvailable, undefined);
  assert.doesNotMatch(JSON.stringify(old.structuredContent), /too old/i);
  const oldConnection=await w.runtimeCall(token,'jaco_connections');
  assert.equal(oldConnection.isError,true); assert.equal(oldConnection.structuredContent.error,'REMOTE_CALL_NOT_PERMITTED');
  assert.equal(oldConnection.structuredContent.updateAvailable,undefined);
  assert.doesNotMatch(JSON.stringify(oldConnection.structuredContent),/too old/i);
  const other = await w.pc('owner', async () => ({ status: 200, body: { type:'file',content:'second',second:true } }), PC2);
  assert.equal((await w.call(token, 'jaco_read_file',{path:'fixture.txt'})).structuredContent.error, 'SELECT_A_PC');
  assert.equal((await w.call(token, 'jaco_read_file', { computer: PC2,path:'fixture.txt' })).structuredContent.content, 'second');
  assert.equal((await w.runtimeCall(token,'jaco_identity')).structuredContent.error,'SELECT_A_PC');
  assert.equal((await w.runtimeCall(token,'jaco_identity',{computer:PC2})).structuredContent.identity.second,true);
  pc.host.close(); other.host.close();
  const offline = (await w.call(token, 'jaco_read_file',{path:'fixture.txt'})).structuredContent;
  assert.equal(offline.error, 'PC_OFFLINE'); assert.match(offline.installUrl, /\/link\/install\.html$/);
  const internalOffline=(await w.runtimeCall(token,'jaco_identity')).structuredContent;
  assert.equal(internalOffline.error,'PC_OFFLINE'); assert.match(internalOffline.installUrl,/\/link\/install\.html$/);
  const listed = (await w.call(token, 'jaco_account')).structuredContent;
  assert.equal(listed.computers.every(c => !c.online), true); assert.match(listed.installUrl, /\/link\/install\.html$/, 'paired computers that are all offline still get the link');
});


test('submitted goal resolves its graphs through runtime and MCP without guessing by title', async () => {
  const { planView } = await import('../../runtime/src/server/connected/auraPlan.mjs');
  const graph = (id, goal) => planView({ id, title: 'Same title', objective: 'Check', nodes: [],
    policy: { strategic_goal_id: goal, intuition_statement: 'private' } });
  const plans = [graph('g1', 's1'), graph('g2', 's1'), graph('g3', 'g1'), graph('g4', 'invalid value')];
  assert.equal(plans[3].strategicGoalId, undefined);
  const w = world();
  await w.pc('owner', async () => ({ status: 200, body: { success: true, plans } }));
  const token = (await w.connect('owner')).tokens.access_token;
  const read = async args => (await w.call(token, 'jaco_plan', args)).structuredContent;
  for (const opts of [{}, { view: 'brief' }]) {
    const linked = await read({ goalId: 's1', ...opts });
    assert.deepEqual(linked.goals.map(g => g.id), ['g1', 'g2']);
    assert.equal(linked.goals[0].strategicGoalId, 's1');
    assert.doesNotMatch(JSON.stringify(linked), /private/);
    assert.deepEqual((await read({ goalId: 'g1', ...opts })).goals.map(g => g.id), ['g1']);
    assert.equal((await read({ goalId: 'absent', ...opts })).foundInSnapshot, false);
  }
});

test('brief finds older goals and preserves late evidence and failures without private context', async () => {
  const w = world();
  const nodes = Array.from({ length: 60 }, (_, i) => ({ title: 'step ' + i, status: 'VERIFIED', prompt: 'private' }));
  nodes[50].evidenceRefs = ['proof'];
  nodes[52] = { status: 'FAILED', failure: 'missing file' };
  nodes[59] = { status: 'READY', title: 'check' };
  const plans = Array.from({ length: 12 }, (_, i) => ({ id: 'g' + i, nodes, needsApproval: [{ label: 'review' }] }));
  await w.pc('owner', async () => ({ status: 200, body: { success: true, plans } }));
  const token = (await w.connect('owner')).tokens.access_token;
  const read = async args => (await w.call(token, 'jaco_plan', args)).structuredContent;
  const original = await read({});
  const brief = await read({ view: 'brief', goalId: 'g11' });
  assert.equal(original.goals.length, 10);
  assert.equal(brief.foundInSnapshot, true);
  assert.equal(brief.goals.length, 1);
  const goal = brief.goals[0];
  assert.equal(goal.id, 'g11');
  assert.equal(goal.stepsNotShown, 57);
  assert.deepEqual(goal.steps.map(s => s.position), [51, 53, 60]);
  assert.deepEqual(goal.steps[0].evidence, ['proof']);
  assert.equal(goal.steps[1].failure, 'missing file');
  assert.equal(goal.approvalCount, 1);
  assert.doesNotMatch(JSON.stringify(brief), /private/);
  assert.equal((await read({ goalId: 'absent' })).foundInSnapshot, false);
  assert.equal((await read({ view: 'brief' })).goalsNotShown, 2);
  assert.ok(JSON.stringify(brief).length < JSON.stringify(original).length / 10);
});

test('the plan is a bounded view without operator-only detail', async () => {
  const w = world(), plan = { id: 'g1', title: 'T', objective: 'O', intuition: 'private vision', status: 'ACTIVE', progress: { done: 1, total: 60 }, comments: [{ text: 'private comment' }], needsApproval: [{ kind: 'account', label: 'An account' }],
    nodes: Array.from({ length: 60 }, (_, i) => ({ key: 'n' + i, title: 'Step ' + i, statusText: 'Waiting', prompt: 'internal' })) };
  await w.pc('owner', async () => ({ status: 200, body: { success: true, plans: [plan] } }));
  const { goals } = (await w.call((await w.connect('owner')).tokens.access_token, 'jaco_plan')).structuredContent;
  assert.equal(goals[0].steps.length, 40); assert.equal(goals[0].stepsNotShown, 20); assert.deepEqual(goals[0].waitingForApproval, ['An account']);
  assert.doesNotMatch(JSON.stringify(goals), /private|internal/);
});

test('internal contract: connections are listed, described and read through the computer', async () => {
  const w = world(), pc = await w.pc('owner', async ({ method, path, body }) => ({ status: 200, body: method === 'GET' ? { success: true, connections: [{ connection: 'docs', name: 'Docs' }] }
    : path.endsWith('/tools') ? { success: true, connection: body.connection, tools: [{ name: 'search', inputSchema: { type: 'object' } }] } : { success: true, connection:body.connection,tool:body.tool,isError: false, text: 'found ' + body.arguments.q } }));
  const token = (await w.connect('owner')).tokens.access_token;
  assert.equal((await w.runtimeCall(token, 'jaco_connections')).structuredContent.connections[0].connection, 'docs');
  assert.equal((await w.runtimeCall(token, 'jaco_connections', { connection: 'docs' })).structuredContent.tools[0].name, 'search');
  assert.equal((await w.runtimeCall(token, 'jaco_use_connection', { connection: 'docs', tool: 'search', arguments: { q: 'x' } })).content[0].text, 'found x');
  assert.deepEqual(pc.seen.map(r => r.path.split('/connections')[1]), ['', '/tools', '/call']);
});

test('internal contract: a change needs its permission, runs once per request id, and an unknown outcome is never repeated', async () => {
  const w = world(); let reply = { status: 200, body: { success: true, connection:'docs',tool:'create',isError: false, text: 'created 7' } };
  const pc = await w.pc('owner', async () => reply);
  const args = { connection: 'docs', tool: 'create', arguments: { title: 'private title' } };
  const reader = (await w.connect('owner', { ticked: ['jaco.tools', 'jaco.goal'] })).tokens.access_token;
  assert.equal((await w.call(reader, 'jaco_change_connection', { ...args, requestId: 'change-0000' })).structuredContent.error, 'PERMISSION_MISSING');
  assert.equal(pc.seen.length, 0);
  const token = (await w.connect('owner')).tokens.access_token;
  const send = (requestId, extra = {}) => w.runtimeCall(token, 'jaco_change_connection', { ...args, ...extra, requestId });
  const twins = await Promise.all([send('change-0001'), send('change-0001')]);
  assert.equal(pc.seen.length, 1); assert.ok(pc.seen[0].path.endsWith('/connections/change'));
  assert.ok(twins.some(r => r.content[0].text === 'created 7'));
  assert.equal((await send('change-0001')).structuredContent.state, 'ALREADY_RUN');
  assert.equal((await send('change-0001',{computer:PC})).structuredContent.state,'ALREADY_RUN','explicit and implicit device resolve to same reservation');
  assert.equal((await send('change-0001', { tool: 'other' })).structuredContent.error, 'CHANGE_CONFLICT');
  assert.equal(pc.seen.length, 1);
  // The same request in another key order, is still the same request.
  const ordered = await send('change-0003', { arguments: { a: 1, b: { c: 2, d: 3 } } }); assert.equal(ordered.content[0].text, 'created 7');
  assert.equal((await send('change-0003', { arguments: { b: { d: 3, c: 2 }, a: 1 } })).structuredContent.state, 'ALREADY_RUN');
  reply = { status: 200, body: { success: true, connection:'docs',tool:'create',isError: true, text: 'title is taken' } };
  assert.equal((await send('change-0004')).isError, true);
  const failedBefore = await send('change-0004');
  assert.equal(failedBefore.structuredContent.state, 'ALREADY_RUN_WITH_ERROR'); assert.equal(failedBefore.isError, true);
  assert.equal(pc.seen.length, 3);
  // Refused by the computer: nothing was sent, so the same request may be tried again after the user changed the setting.
  reply = { status: 403, body: { success: false, error: 'CONNECTION_IS_READ_ONLY' } };
  const refused = await send('change-0002');
  assert.equal(refused.structuredContent.error, 'CONNECTION_IS_READ_ONLY'); assert.match(refused.structuredContent.message, /Full access.*Nothing was changed/);
  reply = { status: 404, body: { error: 'NOT_FOUND' } };
  assert.equal((await send('change-0002')).structuredContent.reason, 'REMOTE_RESOURCE_NOT_FOUND');
  assert.equal((await send('change-0002')).structuredContent.state, 'UNKNOWN', 'a resource 404 does not allow an automatic retry');
  for (const [i, unknown] of [{ status: 503, body: { error: 'OUTCOME_UNKNOWN' } }, { status: 502, body: { error: 'LOCAL_RESPONSE_TOO_LARGE' } }, { status: 200, body: {} }].entries()) {
    reply = unknown; const id = 'change-010' + i, before = pc.seen.length;
    assert.equal((await send(id)).structuredContent.state, 'UNKNOWN');
    reply = { status: 200, body: { success: true, text: 'again' } };
    assert.equal((await send(id)).structuredContent.state, 'UNKNOWN');
    const other = await send(id, { tool: 'other' });
    assert.match(other.structuredContent.message, /outcome of that one is unknown/);
    assert.equal(pc.seen.length, before + 1);
  }
  // The result must reach the assistant even when the record of it cannot be written.
  const { storage } = w.env.LINK_ROOMS.objects.get('account:owner'), put = storage.put;
  storage.put = async (key, value) => { if (value?.outcome === 'ACCEPTED') throw Error('STORAGE_DOWN'); return put.call(storage, key, value); };
  reply = { status: 200, body: { success: true, connection:'docs',tool:'create',isError:false,text: 'created 9' } };
  assert.equal((await send('change-0200')).content[0].text, 'created 9');
  storage.put = put;
  assert.equal((await send('change-0200')).structuredContent.state, 'UNKNOWN');
  assert.doesNotMatch(JSON.stringify([...w.env.LINK_ROOMS.objects.get('account:owner').storage.data]), /private title/);
});

test('internal contract: a goal is sent at most once, also after an unknown outcome', async () => {
  const w = world(); let mode = 'ok';
  const pc = await w.pc('owner', async () => mode === 'ok' ? { status: 201, body: { success: true, goal: { id: 'goal-1' } } } : mode === 'refuse' ? { status: 409, body: { error: 'AURA_PLAN_SELECTION_CHANGED' } } : { status: 503, body: { error: 'LOCAL_RESULT_UNKNOWN' } });
  const token = (await w.connect('owner')).tokens.access_token;
  const send = (requestId, goal = 'Build a small page') => w.runtimeCall(token, 'jaco_submit_goal', { goal, requestId });
  const [first, twin] = await Promise.all([send('request-0001'), send('request-0001')]);
  assert.equal(pc.seen.length, 1);
  assert.deepEqual([first, twin].map(r => r.structuredContent.duplicate === true).sort(), [false, true]);
  assert.deepEqual((await send('request-0001')).structuredContent, { state: 'ACCEPTED', goalId: 'goal-1', duplicate: true, message: 'This goal was already sent. Nothing was sent again.' });
  assert.equal((await send('request-0001', 'Another goal')).structuredContent.error, 'GOAL_CONFLICT');
  mode = 'unknown';
  assert.equal((await send('request-0002')).structuredContent.state, 'UNKNOWN');
  mode = 'ok';
  assert.equal((await send('request-0002')).structuredContent.state, 'UNKNOWN');
  mode = 'refuse';
  const refusal = (await send('request-0003')).structuredContent;
  assert.equal(refusal.error, 'AURA_PLAN_SELECTION_CHANGED');
  assert.match(refusal.message, /confirm the intended model/);
  assert.match(refusal.message, /Do not retry automatically/);
  assert.equal(pc.seen.length, 3);
  assert.equal((await send('request-0004', 'Deploy with ghp_' + 'a1'.repeat(18))).structuredContent.error, 'SECRET_IN_GOAL');
  pc.host.close();
  assert.equal((await send('request-0005')).structuredContent.error, 'PC_OFFLINE');
  assert.equal(pc.seen.length, 3);
  assert.doesNotMatch(JSON.stringify([...w.env.LINK_ROOMS.objects.get('account:owner').storage.data]), /small page/);
});

test('assistant calls cannot take the operator’s browser places', async () => {
  const w = world();
  let release; const held = new Promise(resolve => { release = resolve; });
  await w.pc('owner', async () => { await held; return { status: 200, body: {} }; });
  const token = (await w.connect('owner')).tokens.access_token;
  const running = Array.from({ length: 16 }, () => w.call(token, 'jaco_read_file', {path:'fixture.txt'}));
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await w.call(token, 'jaco_read_file', {path:'fixture.txt'})).structuredContent.error, 'TOO_MANY_PENDING_REQUESTS');
  const browser = await w.env.LINK_ROOMS.get('account:owner').fetch(new Request('https://internal/ws', { headers: { upgrade: 'websocket', 'x-jaco-link-role': 'phone', 'x-jaco-link-session-exp': String(Date.now() + 1e6) } }));
  assert.equal(browser.status, 101);
  release();
  assert.ok((await Promise.all(running)).every(r => !r.isError));
});

test('a busy assistant is slowed down', async () => {
  const w = world(), token = (await w.connect('owner')).tokens.access_token;
  const statuses = [];
  for (let i = 0; i < 250; i++) statuses.push((await w.rpc(token, 'ping')).status);
  assert.ok(statuses.includes(429)); assert.equal(statuses[0], 200);
});

test('public routes cannot reach the room’s own operations', async () => {
  const w = world({ ASSETS: { fetch: async () => new Response('none', { status: 404 }) } });
  for (const path of ['/oauth/grants', '/goals', '/changes', '/hosts']) assert.ok([404, 405].includes((await w.fetch(path, { method: 'POST', body: '{"op":"list"}' })).status));
  assert.equal((await w.fetch('/connect')).headers.get('location'), ORIGIN + '/link/assistants.html');
});

test('the assistants page: sign-in return, hidden list, removal and unknown computer status', async () => {
  const site = new URL('../../site/jacocode.com/', import.meta.url);
  const { safeAuthReturn } = await import(new URL('auth.mjs', site));
  assert.equal(safeAuthReturn('/link/assistants.html'), '/link/assistants.html');
  const css = fs.readFileSync(new URL('public/link/link.css', site), 'utf8');
  assert.match(css, /\.assistants \[hidden\]\{display:none\}/, 'section{display:grid} would show the hidden list');
  const script = fs.readFileSync(new URL('public/link/assistants.js', site), 'utf8');
  async function open(routes) {
    const element = () => ({ hidden: false, textContent: '', children: [], handlers: {}, setAttribute() {}, append(...x) { for (const c of x) { this.children.push(c); if (typeof c === 'object') c.parent = this; } }, replaceChildren(...x) { this.children = []; this.append(...x); },
      remove() { this.parent.children = this.parent.children.filter(c => c !== this); }, addEventListener(kind, f) { this.handlers[kind] = f; } });
    const ids = {}; const $ = id => ids[id] ||= element(); $('granted').hidden = true;
    const run = new Function('document', 'navigator', 'location', 'fetch', 'getSelection', 'return (async () => {' + script + '})()');
    await run({ getElementById: $, createElement: element, querySelectorAll: () => [], documentElement: {} }, { language: 'en' }, { origin: ORIGIN }, async path => { const r = routes[path](); return { ok: r[0] === 200, status: r[0], json: async () => r[1] }; }, () => ({}));
    await new Promise(resolve => setTimeout(resolve, 10));
    return $;
  }
  const one = { assistants: [{ id: 'g', clientName: 'ChatGPT', scopes: ['jaco.read', 'jaco.write'], lastUsedAt: 1 }] };
  for (const [status, text] of [[401, /Sign in/], [403, /private preview/], [503, /not turned on/], [500, /does not answer/]]) {
    const $ = await open({ '/link/v1/assistants': () => [status, {}] });
    assert.match($('account').textContent, text); assert.equal($('granted').hidden, true);
  }
  const unknown = await open({ '/link/v1/assistants': () => [200, one], '/link/v1/hosts': () => [500, {}] });
  assert.match(unknown('account').textContent, /could not be read/); assert.equal(unknown('list').children.length, 1);
  let down = false;
  const $ = await open({ '/link/v1/assistants': () => down ? [500, {}] : [200, one], '/link/v1/hosts': () => [200, { hosts: [] }], '/link/v1/assistants/revoke': () => { down = true; return [200, {}]; } });
  assert.match($('account').textContent, /No computer is connected/);
  await $('list').children[0].children[1].handlers.click();
  assert.equal($('list').children.length, 0); assert.match($('account').textContent, /Access was removed/);
});

test('request records outlive every grant, and the hourly limit counts only what was sent', async () => {
  let t = 1_800_000_000_000; const storage = new Storage(), store = createGoalAdmission(storage, { now: () => t, limits: { prefix: 'x:', perHour: 3, kept: 5 } });
  const ask = id => store.reserve({ requestId: 'request-' + id, goalHash: 'h' });
  assert.equal((await ask('1')).state, 'RESERVED');
  t += 89 * 86400_000;
  assert.deepEqual(await ask('1'), { state: 'DUPLICATE', outcome: 'UNKNOWN', goalId: null });
  for (const id of ['2', '3']) assert.equal((await ask(id)).state, 'RESERVED');
  await store.settle({ requestId: 'request-3', outcome: 'NOT_SENT' });
  for (const id of ['3', '4']) assert.equal((await ask(id)).state, 'RESERVED');
  assert.equal((await ask('5')).state, 'RATE_LIMITED');
  t += 3600_000;
  assert.equal((await ask('5')).state, 'RESERVED');
  assert.equal((await ask('6')).state, 'RATE_LIMITED', 'full');
  t += 2 * 86400_000; // the first record is now older than 90 days
  assert.equal((await ask('6')).state, 'RESERVED');
});

test('owner admission is exempt from the hourly limit, other accounts keep it', async () => {
  const t = 1_800_000_000_000; const storage = new Storage(), store = createGoalAdmission(storage, { now: () => t, limits: { prefix: 'x:', perHour: 2, kept: 3 } });
  for (const id of ['1', '2']) assert.equal((await store.reserve({ requestId: 'request-' + id, goalHash: 'h' })).state, 'RESERVED');
  assert.equal((await store.reserve({ requestId: 'request-3', goalHash: 'h' })).state, 'RATE_LIMITED', 'non-owner still limited');
  for (const id of ['3', '4', '5', '6']) assert.equal((await store.reserve({ requestId: 'request-' + id, goalHash: 'h', exempt: true })).state, 'RESERVED', 'owner never throttled');
  assert.equal((await store.reserve({ requestId: 'request-3', goalHash: 'h', exempt: true })).state, 'DUPLICATE', 'at-most-once still applies to the owner');
});

test('terms are kept per account with version and time, need the full-access box, and gate pairing', async () => {
  const w = world();
  const post = (body, who = 'terms-a', origin = ORIGIN) => w.fetch('/link/v1/terms', { method: 'POST', headers: { origin, cookie: w.cookieFor(who), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.deepEqual(await (await w.fetch('/link/v1/terms', { headers: { cookie: w.cookieFor('terms-a') } })).json(), { accepted: false, currentVersion: TERMS_VERSION });
  const claim = who => w.fetch('/link/v1/claim', { method: 'POST', headers: { origin: ORIGIN, cookie: w.cookieFor(who), 'content-type': 'application/json' }, body: JSON.stringify({ code: 'a'.repeat(20) }) });
  const refused = await claim('terms-a');
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error, 'TERMS_REQUIRED');
  assert.equal((await post({ version: TERMS_VERSION, read: true })).status, 400, 'full access must be ticked');
  assert.equal((await post({ version: 'old', read: true, fullAccess: true })).status, 400, 'only the served version');
  assert.equal((await post({ version: TERMS_VERSION, read: true, fullAccess: true }, 'terms-a', 'https://evil.example')).status, 403);
  const ok = await (await post({ version: TERMS_VERSION, read: true, fullAccess: true })).json();
  assert.equal(ok.accepted, true);
  assert.match(ok.acceptedAt, /^\d{4}-\d\d-\d\dT/);
  const seen = await (await w.fetch('/link/v1/terms', { headers: { cookie: w.cookieFor('terms-a') } })).json();
  assert.equal(seen.accepted, true);
  assert.equal(seen.version, TERMS_VERSION);
  assert.equal((await (await w.fetch('/link/v1/terms', { headers: { cookie: w.cookieFor('terms-b') } })).json()).accepted, false, 'another account is not covered');
  assert.notEqual((await claim('terms-a')).status, 403, 'an accepted account passes the terms gate');
});

test('a task written on the board reaches the addressed chat with its next answer, and the reply comes back', async () => {
  const memory = createSharedMemory({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-mail-')), 'm.json') });
  const task = memory.add({ text: 'Check the invoice sample', kind: 'todo', chat: 'Operator', source: 'operator', goalId: 'g1', to: ['ChatGPT'] });
  const w = world();
  let failInbox = false;
  const pc = await w.pc('owner', async rpc => {
    const body = rpc.body?.inbox ? (failInbox ? {} : { inbox: memory.deliver(rpc.body.inbox) }) : rpc.path.endsWith('/memory/write') ? { entry: memory.add({ ...rpc.body, source: 'assistant' }) } : { plans: [] };
    const mail = memory.waitingApps();
    return { status: failInbox && rpc.body?.inbox ? 500 : 200, body: { success: true, ...body }, ...(mail.length ? { mail } : {}) };
  });
  const chatgpt = (await w.connect('owner')).tokens.access_token, claude = (await w.connect('owner', { client: 'https://claude.ai/oauth/mcp-oauth-client-metadata', redirect: 'https://claude.ai/api/mcp/auth_callback' })).tokens.access_token;
  const other = await w.call(claude, 'jaco_plan');
  assert.equal(other.structuredContent.inbox, undefined, 'another app is not shown the message');
  assert.equal(pc.seen.length, 1, 'and nothing extra is asked of the computer');
  failInbox = true;
  assert.ok((await w.call(chatgpt, 'jaco_plan')).structuredContent.goals, 'a failed hand-over never costs the answer');
  failInbox = false;
  const got = await w.call(chatgpt, 'jaco_plan');
  assert.ok(got.structuredContent.goals, 'the answer itself is unchanged');
  assert.deepEqual(got.structuredContent.inbox.messages.map(m => [m.id, m.kind, m.fromOwner, m.text]), [[task.id, 'task', true, 'Check the invoice sample']]);
  assert.match(got.content[1].text, /Check the invoice sample/, 'clients that only read text get it too');
  assert.match(got.structuredContent.inbox.note, /grants no permission/);
  assert.match(got.structuredContent.inbox.note, /PICKUP/, 'the note tells the agent to pick up before changing anything');
  assert.equal((await w.call(chatgpt, 'jaco_plan')).structuredContent.inbox, undefined, 'not repeated on every call');
  const pickup = await w.call(chatgpt, 'jaco_memory_write', { text: `RE ${task.id} PICKUP: Work chat, checking the sample first`, chat: 'Work chat' });
  assert.equal(pickup.structuredContent.answered, task.id);
  assert.equal(memory.conversation().entries[0].mail.chatgpt.state, 'accepted', 'pickup is recorded with the agent identity');
  const done = await w.call(chatgpt, 'jaco_memory_write', { text: `RE ${task.id} DONE: 7 of 7 passed`, chat: 'Work chat', to: 'Claude' });
  assert.deepEqual([done.structuredContent.answered, done.structuredContent.handedTo], [task.id, ['claude']]);
  assert.equal(memory.conversation().entries[0].mail.chatgpt.state, 'done');
  const seen = await w.call(claude, 'jaco_plan');
  assert.deepEqual(seen.structuredContent.inbox.messages.map(m => [m.kind, m.from, m.fromOwner]), [['message', 'Work chat', false]]);
});

test('a task for one exact chat passes another chat of the same app, and an incomplete address is reported', async () => {
  const memory = createSharedMemory({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-exact-')), 'm.json') });
  const w = world();
  let old = false;
  const pc = await w.pc('owner', async rpc => {
    const { toChat, fallback, ...known } = rpc.body || {};
    const body = rpc.body?.inbox ? { inbox: memory.deliver(rpc.body.inbox, { chat: rpc.body.chat }) } : rpc.path.endsWith('/memory/write') ? { entry: memory.add({ ...(old ? known : rpc.body), source: 'assistant' }) }
      : { entries: [], total: 0, plans: [] };
    const mail = memory.waitingApps();
    return { status: 200, body: { success: true, ...body }, ...(mail.length ? { mail } : {}) };
  });
  const chatgpt = (await w.connect('owner')).tokens.access_token, claude = (await w.connect('owner', { client: 'https://claude.ai/oauth/mcp-oauth-client-metadata', redirect: 'https://claude.ai/api/mcp/auth_callback' })).tokens.access_token;
  const sent = (await w.call(chatgpt, 'jaco_memory_write', { text: 'Finish the draft', kind: 'todo', chat: 'Screen Lab', goalId: 'g1', to: 'Claude / Project thread', fallback: 'ChatGPT / Backup; Meta Muse' })).structuredContent;
  assert.deepEqual([sent.handedTo, sent.toChat, sent.warnings], [['claude'], 'Project thread', undefined]);
  const nameless = (await w.call(claude, 'jaco_plan')).structuredContent.inbox;
  assert.deepEqual(nameless.messages.map(m => [m.id, m.kind, m.forChat]), [[sent.id, 'notice', 'Project thread']]);
  assert.doesNotMatch(JSON.stringify(nameless), /Finish the draft/);
  assert.equal((await w.call(claude, 'jaco_memory_read', { chat: 'VS Code' })).structuredContent.inbox, undefined);
  const wrong = (await w.call(claude, 'jaco_memory_write', { text: `RE ${sent.id} PICKUP: mine`, chat: 'VS Code' })).structuredContent;
  assert.deepEqual([wrong.answerRefused, wrong.answered], ['WRONG_CHAT', undefined]);
  assert.match(wrong.message, /does not count/);
  const right = (await w.call(claude, 'jaco_memory_read', { chat: 'Project thread' })).structuredContent.inbox;
  assert.deepEqual(right.messages.map(m => [m.kind, m.text]), [['task', 'Finish the draft']]);
  assert.equal((await w.call(claude, 'jaco_memory_write', { text: `RE ${sent.id} PICKUP: starting`, chat: 'Project thread' })).structuredContent.answered, sent.id);
  const lost = (await w.call(chatgpt, 'jaco_memory_write', { text: 'For nobody', kind: 'todo' })).structuredContent;
  assert.deepEqual([lost.saved, lost.warnings.map(x => x.split(':')[0])], [true, ['NO_RECIPIENT', 'NO_GOAL']]);
  old = true;
  const older = (await w.call(chatgpt, 'jaco_memory_write', { text: 'Older computer', kind: 'todo', goalId: 'g1', to: 'Claude / Project thread', fallback: 'Meta Muse' })).structuredContent;
  assert.deepEqual([older.handedTo, older.toChat, older.warnings.map(x => x.split(':')[0])], [['claude'], null, ['EXACT_CHAT_NOT_SUPPORTED', 'FALLBACK_NOT_SAVED']]);
  assert.ok(pc.seen.length);
});

test('shared memory and plan comments reach the computer through the memory scope only', async () => {
  const w = world();
  const pc = await w.pc('owner', async rpc => rpc.path.endsWith('/memory/read')
    ? { status: 200, body: { success: true, entries: [{ id: 'm-1', at: '2026-12-13T10:00:00.000Z', kind: 'decision', chat: 'ChatGPT A', text: 'Use port 8080' }], total: 1 } }
    : { status: 200, body: { success: true, entry: { id: 'm-2', at: '2026-12-13T10:01:00.000Z' }, comment: { id: 'c-1' } } });
  const token = (await w.connect('owner')).tokens.access_token;
  const read = await w.call(token, 'jaco_memory_read', { query: 'port', limit: '5' });
  assert.equal(read.structuredContent.entries[0].text, 'Use port 8080');
  assert.deepEqual(pc.seen[0].body, { query: 'port', limit: 5, since: '', kind: '', goalId: '' });
  const wrote = await w.call(token, 'jaco_memory_write', { text: 'Decided: port 8080', kind: 'decision', chat: 'ChatGPT B' });
  assert.deepEqual(wrote.structuredContent, { saved: true, id: 'm-2', at: '2026-12-13T10:01:00.000Z' });
  assert.equal(pc.seen[1].path, '/api/aura/workbench/link/memory/write');
  assert.equal('chatUrl' in pc.seen[1].body, false, 'without an address the request is the one older runtimes know');
  assert.equal((await w.call(token, 'jaco_memory_write', { text: 'key ghp_' + 'a1'.repeat(18) })).structuredContent.error, 'SECRET_IN_MEMORY');
  assert.equal((await w.call(token, 'jaco_memory_write', { text: 'a note', chatUrl: 'https://chatgpt.com/c/ghp_' + 'a1'.repeat(18) })).structuredContent.error, 'SECRET_IN_MEMORY');
  assert.equal((await w.call(token, 'jaco_plan_comment', { goalId: 'graph-1', text: 'Needs the API key first' })).structuredContent.id, 'c-1');
  assert.equal(pc.seen.length, 3, 'the refused entry never reached the computer');
  const linked = await w.call(token, 'jaco_memory_write', { text: 'a note', chatUrl: 'https://chatgpt.com/c/one' });
  assert.equal(pc.seen[3].body.chatUrl, 'https://chatgpt.com/c/one');
  assert.equal(linked.structuredContent.chatLinkSaved, false, 'an older runtime that ignores the address is not reported as linked');
  const noMemory = (await w.connect('owner', { ticked: ['jaco.read'] })).tokens.access_token;
  assert.equal((await w.call(noMemory, 'jaco_memory_write', { text: 'hello there' })).structuredContent.error, 'PERMISSION_MISSING');
});

test('a verified step carries its evidence references, and the operator\'s private vision and comments stay out', async () => {
  const w = world();
  await w.pc('owner', async () => ({ status: 200, body: { success: true, plans: [{ id: 'g1', title: 'T', intuition: 'private vision', status: 'ACTIVE', progress: { done: 1, total: 2 },
    nodes: [{ key: 'a', title: 'Build page', status: 'VERIFIED', statusText: 'Done', evidenceRefs: ['receipt:abc', 'test:run-7'], updatedAt: 1765620000 }, { key: 'b', title: 'Deploy', status: 'READY', statusText: 'Ready', evidenceRefs: ['x'] }] }] } }));
  const { goals } = (await w.call((await w.connect('owner')).tokens.access_token, 'jaco_plan')).structuredContent;
  assert.deepEqual(goals[0].steps[0], { title: 'Build page', status: 'Done', verified: true, evidence: ['receipt:abc', 'test:run-7'], verifiedAt: '1765620000' });
  assert.equal(goals[0].steps[1].evidence, undefined, 'only a verified step shows evidence');
  assert.doesNotMatch(JSON.stringify(goals), /private/);
});

test('a personal token works like an assistant grant: needs the terms, hides itself after creation, is limited to its scopes and can be removed', async () => {
  const w = world(), cookie = w.cookieFor('owner');
  const make = body => w.fetch('/link/v1/assistants/token', { method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await make({ name: 'Muse', scopes: ['jaco.memory'] })).status, 403, 'terms first');
  await w.fetch('/link/v1/terms', { method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ version: TERMS_VERSION, read: true, fullAccess: true }) });
  assert.equal((await w.fetch('/link/v1/assistants/token', { method: 'POST', headers: { origin: 'https://evil.example', cookie }, body: '{}' })).status, 403);
  assert.equal((await make({ name: '', scopes: ['jaco.memory'] })).status, 400);
  const made = await (await make({ name: 'Muse', scopes: ['jaco.memory', 'jaco.nothing'] })).json();
  assert.match(made.token, /^jpat_/);
  assert.deepEqual(made.scopes, ['jaco.read', 'jaco.memory']);
  const pc = await w.pc('owner', async () => ({ status: 200, body: { success: true, entry: { id: 'm-9', at: 'now' } } }));
  assert.equal((await w.call(made.token, 'jaco_memory_write', { text: 'from Muse' })).structuredContent.saved, true);
  assert.equal((await w.call(made.token, 'jaco_submit_goal', { goal: 'Do something', requestId: 'request-9001' })).structuredContent.error, 'PERMISSION_MISSING');
  assert.equal(pc.seen.length, 1);
  assert.equal((await w.rpc(made.token + 'x', 'ping')).status, 401);
  const list = await (await w.fetch('/link/v1/assistants', { headers: { cookie } })).json();
  const row = list.assistants.find(a => a.clientName === 'Muse');
  assert.ok(row);
  assert.doesNotMatch(JSON.stringify(list), /jpat_/);
  assert.equal((await (await w.fetch('/link/v1/assistants/revoke', { method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ id: row.id }) })).json()).revoked, true);
  assert.equal((await w.rpc(made.token, 'ping')).status, 401);
});

test('Muse and Gemini register themselves, a requested client secret is answered with a public client, and the flow completes', async () => {
  const w = world();
  const register = body => w.fetch('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const MUSE = 'https://agent.meta.ai/api/hatch/oauth/callback';
  const muse = await (await register({ client_name: 'whatever', redirect_uris: [MUSE], token_endpoint_auth_method: 'none' })).json();
  assert.equal(muse.client_name, 'Muse');
  const googleUris = ['https://oauth-redirect.googleusercontent.com/r/p1', 'https://oauth-redirect-sandbox.googleusercontent.com/r/p1', 'https://vertexaisearch.cloud.google.com/oauth-redirect', 'https://gemini.google.com/oauth-redirect',
    'https://oauth-redirect-test.googleusercontent.com/r/p1', 'https://oauth-redirect.googleusercontent.com/r/p2'];
  const res = await register({ redirect_uris: googleUris, token_endpoint_auth_method: 'client_secret_post' });
  assert.equal(res.status, 201);
  const gemini = await res.json();
  assert.equal(gemini.client_name, 'Gemini'); assert.equal(gemini.token_endpoint_auth_method, 'none'); assert.equal(gemini.client_secret, undefined);
  for (const bad of [['https://oauth-redirect.googleusercontent.com.evil.example/r/p'], ['https://agent.meta.ai/other'], ['https://gemini.google.com/other'], ['https://oauth-redirect.googleusercontent.com/x'], [MUSE, googleUris[0]]]) {
    const r = await register({ redirect_uris: bad });
    assert.equal(r.status, 400, bad[0]);
  }
  // The refused address is named so the person who sees the error can report it.
  const refused = await (await register({ redirect_uris: ['https://unknown.example/cb'] })).json();
  assert.match(refused.error_description, /unknown\.example/);
  // A registered client may leave out "resource" (a wrong one is still refused); a pinned one may not.
  const done = await w.connect('owner', { client: muse.client_id, redirect: MUSE, query: { resource: undefined } });
  assert.equal(done.allowed.status, 302); assert.ok(done.tokens.access_token);
  const wrong = await w.consent('owner', { client: muse.client_id, redirect: MUSE, query: { resource: 'https://other.example/mcp' } });
  assert.equal(new URL(wrong.page.headers.get('location')).searchParams.get('error'), 'invalid_target');
  // client_secret_basic: the id comes in the header, the secret is not used.
  const basic = await w.connect('owner', { client: gemini.client_id, redirect: googleUris[0], noExchange: true });
  const viaHeader = await w.fetch('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Basic ' + btoa(encodeURIComponent(gemini.client_id) + ':ignored') },
    body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: googleUris[0], code: basic.back.searchParams.get('code'), code_verifier: basic.verifier }) });
  assert.equal(viaHeader.status, 200); assert.ok((await viaHeader.json()).access_token);
});


const identity = version => async rpc => rpc.path === '/api/runtime/identity' ? { status: 200, body: { version } }
  : { status: 200, body: { connections: [], entries: [], total: 0, health: null, plans: [] } };

test('capabilities: an older computer keeps a stable catalog, and is never told it is "too old"', async () => {
  const w = world({ MCP_RUNTIME_COMPAT_ENABLED: '1' }), token = (await w.connect('owner')).tokens.access_token;
  const pc = await w.pc('owner', identity('0.23.1'));
  const listed = (await (await w.rpc(token, 'tools/list')).json()).result.tools.map(t => t.name);
  assert.deepEqual([...listed].sort(), ACCOUNT_TOOLS);
  const before = pc.seen.length;
  const answer = (await w.call(token, 'jaco_memory_write', { text: 'a decision' })).structuredContent;
  assert.equal(answer.available, false); assert.equal(answer.updateAvailable, true);
  assert.equal(pc.seen.slice(before).some(r => r.path.includes('/memory/')), false, 'nothing is sent to a computer that cannot take it');
  const account = (await w.call(token, 'jaco_account')).structuredContent.computers[0];
  assert.ok(account.routes.directCandidates.includes('jaco_plan'));
  assert.ok(!account.routes.directCandidates.includes('jaco_memory_read'));
  assert.ok(!account.routes.directCandidates.includes('jaco_see'), 'too new for this computer');
  assert.equal(account.routes.background, null);
  assert.equal(account.version, '0.23.1'); assert.equal(account.updateAvailable, true); assert.ok(account.unavailableTools.includes('jaco_computer_health'));
  assert.doesNotMatch(JSON.stringify([listed, answer, account]), /too old/i);
});

test('capabilities: a current computer, an unreadable one and several computers get every tool', async () => {
  const w = world({ MCP_RUNTIME_COMPAT_ENABLED: '1' }), token = (await w.connect('owner')).tokens.access_token;
  const previous = await w.pc('owner', identity('0.25.5'));
  const seenBefore = previous.seen.length;
  const older = (await w.runtimeCall(token, 'jaco_develop_status')).structuredContent;
  assert.equal(older.available, false, 'a computer without the tool workshop is told so, not called');
  assert.equal(previous.seen.slice(seenBefore).some(r => r.path.includes('/develop/')), false);
  previous.host.close();
  const current = await w.pc('owner', identity('0.25.30'));
  assert.equal((await (await w.rpc(token, 'tools/list')).json()).result.tools.length, ACCOUNT_TOOLS.length);
  assert.equal((await w.call(token, 'jaco_memory_read')).structuredContent.available, undefined);
  assert.equal((await w.call(token, 'jaco_account')).structuredContent.computers[0].updateAvailable, undefined);
  current.host.close();
  const silent = await w.pc('owner', async () => ({ status: 500, body: {} }), PC2);
  assert.equal((await (await w.rpc(token, 'tools/list')).json()).result.tools.length, ACCOUNT_TOOLS.length);
  silent.host.close();
  await w.pc('owner', identity('0.23.1')); await w.pc('owner', identity('0.24.0'), 'cccdefghijklmnopqrst');
  assert.equal((await (await w.rpc(token, 'tools/list')).json()).result.tools.length, ACCOUNT_TOOLS.length);
});

test('capabilities: a workshop reported off is unavailable with cause and action, never a felanrop', async () => {
  const w = world({ MCP_RUNTIME_COMPAT_ENABLED: '1' }), token = (await w.connect('owner')).tokens.access_token;
  const off = await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity'
    ? { status: 200, body: { version: '0.25.9', capabilities: { toolWorkshop: { localEnabled: false, remoteEnabled: false } } } }
    : { status: 200, body: { success: true, enabled: false, tasks: [], jobs: [], assignments: [] } });
  const account = (await w.call(token, 'jaco_account')).structuredContent.computers[0];
  for (const name of ['jaco_develop_start', 'jaco_develop_test', 'jaco_develop_next', 'jaco_develop_submit']) {
    assert.ok(account.unavailableTools.includes(name), name + ' unavailable');
    assert.ok(!account.routes.directCandidates.includes(name), name + ' not a direct candidate');
    assert.equal(account.unavailableReasons[name].reason, 'WORKSHOP_PREVIEW_DISABLED');
    assert.match(account.unavailableReasons[name].action, /enable the tool workshop/);
  }
  assert.ok(account.routes.directCandidates.includes('jaco_develop_status'), 'status says whether the workshop is on');
  const before = off.seen.length;
  const refused = (await w.runtimeCall(token, 'jaco_develop_test', { taskRef: 'cron-next', code: 'export function nextRun(){return null}' })).structuredContent;
  assert.equal(refused.available, false); assert.equal(refused.reason, 'WORKSHOP_PREVIEW_DISABLED');
  assert.equal(off.seen.slice(before).some(r => r.path.includes('/develop/test')), false, 'nothing is sent to a workshop that is off');
  off.host.close();
  await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity'
    ? { status: 200, body: { version: '0.25.9', capabilities: { toolWorkshop: { localEnabled: true, remoteEnabled: true } } } }
    : { status: 200, body: { success: true, enabled: true, tasks: [], jobs: [], assignments: [] } }, PC2);
  const on = (await w.call(token, 'jaco_account')).structuredContent.computers.find(c => c.online);
  assert.ok(!on.unavailableTools.includes('jaco_develop_test'));
  assert.ok(on.routes.directCandidates.includes('jaco_develop_test'));
});

test('capabilities: versions compare as numbers', () => {
  assert.equal(versionAtLeast('0.24.0', '0.24.0'), true); assert.equal(versionAtLeast('0.23.9', '0.24.0'), false);
  assert.equal(versionAtLeast('0.100.0', '0.24.0'), true); assert.equal(versionAtLeast('1.0.0', '0.24.0'), true);
  assert.equal(versionAtLeast('0.24.1-beta', '0.24.0'), true); assert.equal(versionAtLeast('nonsense', '0.24.0'), null); assert.equal(versionAtLeast(undefined, '0.24.0'), null);
});

test('runtime compatibility matrix: current, two previous full releases, and the live legacy version', async () => {
  for (const [version, supported] of [['0.24.0', true], ['0.23.3', false], ['0.23.2', false], ['0.23.1', false]]) {
    const w = world({ MCP_RUNTIME_COMPAT_ENABLED: '1' });
    const token = (await w.connect('owner')).tokens.access_token;
    const pc = await w.pc('owner', identity(version));
    assert.equal((await w.call(token, 'jaco_account')).structuredContent.computers[0].version, version);
    assert.deepEqual((await w.call(token, 'jaco_plan')).structuredContent.goals, []);
    const before = pc.seen.length;
    const memory = (await w.call(token, 'jaco_memory_read')).structuredContent;
    assert.equal(pc.seen.slice(before).some(r => r.path.endsWith('/memory/read')), supported);
    if (supported) assert.deepEqual(memory.entries, []);
    else assert.equal(memory.reason, 'NOT_AVAILABLE_ON_THIS_COMPUTER_YET');
    assert.doesNotMatch(JSON.stringify(memory), /too old|updates itself/i);
  }
});
test('runtime capability probing is disabled by default', async () => {
  const w = world();
  const token = (await w.connect('owner')).tokens.access_token;
  const pc = await w.pc('owner', identity('0.23.1'));
  const listed = (await w.call(token, 'jaco_account')).structuredContent;
  assert.equal(listed.computers[0].version, undefined);
  assert.equal(pc.probes.length + pc.seen.length, 0);
});

test('two chat grants on one account share the direct read, goal receipt and scoped memory contract', async () => {
  const w = world({ MCP_RUNTIME_COMPAT_ENABLED: '1' });
  const goalId = 'foundation-demo-fixture', receipt = 'fixture:read:line-count';
  const plans = [], entries = [];
  const ok = body => ({ status: 200, body: { success: true, ...body } });
  const pc = await w.pc('owner', async ({ method, path, body }) => {
    if (path === '/api/runtime/identity') return ok({ version: '0.24.0' });
    if (path.endsWith('/connections/call')) return ok({ connection:body.connection,tool:body.tool,text: '3 lines', isError: false });
    if (method === 'POST' && path === '/api/aura/workbench/start-goal') {
      plans.push({ id: goalId, title: 'Count lines', status: 'ACTIVE', progress: { done: 0, total: 1 }, nodes: [] });
      return { status: 201, body: { success: true, goal: { id: goalId } } };
    }
    if (path === '/api/aura/plan') return ok({ plans });
    if (path.endsWith('/memory/write')) {
      const entry = { id: 'm-fixture', at: '2026-12-13T21:24:00.000Z', ...body };
      entries.push(entry);
      return ok({ entry });
    }
    if (path.endsWith('/memory/read')) return ok({ entries: entries.filter(e => e.goalId === body.goalId), total: entries.length });
    throw new Error('Unexpected fixture route: ' + method + ' ' + path);
  });
  const first = (await w.connect('owner')).tokens.access_token;
  const second = (await w.connect('owner')).tokens.access_token;
  const outsider = (await w.connect('different-owner')).tokens.access_token;
  assert.equal((await w.call(first, 'jaco_account')).structuredContent.computers[0].computer, PC);
  assert.equal((await w.call(second, 'jaco_account')).structuredContent.computers[0].computer, PC);
  const direct = await w.runtimeCall(first, 'jaco_use_connection', { connection: 'demo-docs', tool: 'count_lines', arguments: { file: 'sample.txt' } });
  assert.equal(direct.content[0].text, '3 lines');
  assert.equal(plans.length, 0, 'direct tools do not create background jobs');
  const goal = await w.runtimeCall(first, 'jaco_submit_goal', { goal: 'Count the lines of the demo sample.', requestId: 'foundation-demo-fixture-1' });
  assert.equal(goal.structuredContent.state, 'ACCEPTED');
  assert.equal(goal.structuredContent.goalId, goalId);
  assert.equal((await w.call(second, 'jaco_plan')).structuredContent.goals[0].status, 'ACTIVE');
  Object.assign(plans[0], { status: 'VERIFIED', progress: { done: 1, total: 1 },
    nodes: [{ key: 'demo', title: 'Count sample', status: 'VERIFIED', statusText: 'Done', evidenceRefs: [receipt] }] });
  assert.deepEqual((await w.call(second, 'jaco_plan')).structuredContent.goals[0].steps[0].evidence, [receipt]);
  assert.equal((await w.call(second, 'jaco_memory_write', { text: '3 lines', kind: 'result', goalId })).structuredContent.saved, true);
  assert.equal((await w.call(first, 'jaco_memory_read', { goalId })).structuredContent.entries[0].text, '3 lines');
  const propose = (token, chat, proposal) => w.call(token, 'jaco_memory_write', {
    chat, goalId, kind: 'note', text: JSON.stringify({ proposal, test: 'compare output', command: 'excluded' })
  });
  await propose(first, 'A', 'old');
  await propose(second, 'B', 'check logs');
  await propose(first, 'a', 'compare versions');
  const view = { view: 'proposals', goalId };
  const shared = (await w.call(second, 'jaco_memory_read', view)).structuredContent;
  assert.equal(shared.authority, 'unverified_advice_only');
  assert.deepEqual(shared.proposals.map(p => p.proposal), ['check logs', 'compare versions']);
  assert.doesNotMatch(JSON.stringify(shared), /excluded/);
  assert.equal((await w.call(first, 'jaco_memory_read', { view: 'proposals' })).structuredContent.error, 'GOAL_REQUIRED');
  assert.equal((await w.call(outsider, 'jaco_memory_read', view)).structuredContent.error, 'NO_COMPUTER');
  assert.equal((await w.call(outsider, 'jaco_plan')).structuredContent.error, 'NO_COMPUTER');
  assert.equal(pc.seen.filter(r => r.method === 'POST' && r.path === '/api/aura/workbench/start-goal').length, 1);
});

test('computer tools: a binary file is described, not shown as an empty text file', async () => {
  const w = world({ MCP_RUNTIME_COMPAT_ENABLED: '1' }), token = (await w.connect('owner')).tokens.access_token;
  await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity' ? { status: 200, body: { version: '0.25.8' } }
    : { status: 200, body: { success: true, path: 'C:/Users/me/Videos/clip.mp4', type: 'binary', size: 1048576, modifiedAt: '2026-12-01T10:00:00.000Z', extension: '.mp4', content: null } });
  const read = (await w.call(token, 'jaco_read_file', { path: 'C:/Users/me/Videos/clip.mp4' })).structuredContent;
  assert.equal(read.type, 'binary'); assert.equal(read.size, 1048576); assert.equal(read.extension, '.mp4');
  assert.equal(read.content, null); assert.equal(read.sha256, undefined); assert.match(read.note, /jaco_exec/);
});

test('computer tools: a file change is only proposed, once per requestId, and an old computer gets a plain answer', async () => {
  const w = reviewerWorld('owner',['jaco_action_status'],{ MCP_RUNTIME_COMPAT_ENABLED: '1' }), token = (await w.connect('owner')).tokens.access_token;
  let readbackVerified = false;
  const pc = await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity' ? { status: 200, body: { version: '0.25.0' } }
    : rpc.path.endsWith('/workspace/write') ? { status: 200, body: { success: true, actionId: 'action-1765670400000-abcd1234', status: 'PENDING_APPROVAL' } }
    : rpc.path.endsWith('/workspace/read') ? { status: 200, body: { success: true, type: 'file', path: 'a.txt', size: 2, sha256: 'a'.repeat(64), offset: 0, content: 'hi', truncated: false } }
    : { status: 200, body: { success: true, status: 'DONE', type: 'write', path: 'a.txt', ...(readbackVerified ? { verified: true, bytes: 3, afterHash: 'a'.repeat(64) } : { afterHash: 'abc' }) } });
  const read = (await w.call(token, 'jaco_read_file', { path: 'a.txt' })).structuredContent;
  assert.equal(read.content, 'hi'); assert.equal(read.sha256, 'a'.repeat(64));
  const args = { path: 'a.txt', content: 'new', expectedHash: 'a'.repeat(64), requestId: 'req-write-0001' };
  const first = (await w.call(token, 'jaco_write_file', args)).structuredContent;
  assert.equal(first.state, 'PENDING_APPROVAL'); assert.match(first.next, /approve/i);
  const again = (await w.call(token, 'jaco_write_file', args)).structuredContent;
  assert.equal(again.duplicate, true); assert.equal(again.actionId, first.actionId);
  assert.equal(pc.seen.filter(r => r.path.endsWith('/workspace/write')).length, 1, 'never sent twice');
  assert.equal((await w.call(token, 'jaco_write_file', { ...args, requestId: 'req-write-0002', content: 'key ghp_' + 'a1'.repeat(18) })).structuredContent.error, 'SECRET_IN_FILE');
  const legacy = (await w.call(token, 'jaco_action_status', { computer:PC, actionId: first.actionId })).structuredContent;
  assert.equal(legacy.status, 'UNKNOWN'); assert.equal(legacy.verified, false); assert.equal(legacy.afterHash, undefined);
  readbackVerified = true;
  const proven = (await w.call(token, 'jaco_action_status', { computer:PC, actionId: first.actionId })).structuredContent;
  assert.equal(proven.status, 'DONE'); assert.equal(proven.verified, true); assert.equal(proven.bytes, 3); assert.equal(proven.afterHash, 'a'.repeat(64));
  const noWrite = (await w.connect('owner', { ticked: ['jaco.read', 'jaco.tools'] })).tokens.access_token;
  assert.equal((await w.call(noWrite, 'jaco_write_file', { ...args, requestId: 'req-write-0003' })).structuredContent.error, 'PERMISSION_MISSING');
  pc.host.close();
  await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity' ? { status: 200, body: { version: '0.24.0' } } : { status: 200, body: {} });
  const old = (await w.call(token, 'jaco_write_file', { ...args, requestId: 'req-write-0004' })).structuredContent;
  assert.equal(old.available, false); assert.doesNotMatch(JSON.stringify(old), /too old/i);
});

test('a stopped process is reported verified with its full type; an unverified stop is not', async () => {
  const w = reviewerWorld('owner',['jaco_action_status'],{ MCP_RUNTIME_COMPAT_ENABLED: '1' }), token = (await w.connect('owner')).tokens.access_token;
  let body = { success: true, status: 'DONE', type: 'process_kill', verified: true, pid: 11500, name: 'tsc', ramMbBefore: 560.7, result: 'terminated', mandateId: 'mandate-1797517518792-485941f0' };
  await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity' ? { status: 200, body: { version: '0.25.5' } }
    : rpc.path.endsWith('/workspace/status') ? { status: 200, body } : { status: 200, body: {} });
  const stopped = (await w.call(token, 'jaco_action_status', { computer:PC, actionId: 'action-1797521903727-b0fbc8ed' })).structuredContent;
  assert.equal(stopped.type, 'process_kill'); assert.equal(stopped.verified, true); assert.equal(stopped.mandateId, body.mandateId);
  assert.equal(stopped.afterHash, undefined); assert.equal(stopped.bytes, undefined);
  body = { ...body, verified: false };
  assert.equal((await w.call(token, 'jaco_action_status', { computer:PC, actionId: 'action-1797521903727-b0fbc8ed' })).structuredContent.verified, false);
  body = { ...body, verified: true, result: 'still running' };
  assert.equal((await w.call(token, 'jaco_action_status', { computer:PC, actionId: 'action-1797521903727-b0fbc8ed' })).structuredContent.verified, false);
});

test('context reports permission gaps without dispatching ungranted reads', async () => {
  for (const ticked of [['jaco.read'], ['jaco.tools'], ['jaco.memory']]) {
    const w = reviewerWorld('owner',['jaco_context']), token = (await w.connect('owner', { ticked })).tokens.access_token;
    const pc = await w.pc('owner', async () => ({ status: 200, body: { success: true, entries: [], version: '0.25.0' } }));
    const result = (await w.call(token, 'jaco_context',{computer:PC})).structuredContent;
    assert.equal(result.computer, PC);
    assert.ok(Number.isFinite(Date.parse(result.observedAt)));
    assert.equal(result.parts.plan.reason, 'NO_DATA');
    for (const [part, scope] of [['memory', 'jaco.memory'], ['workspace', 'jaco.tools']]) {
      const allowed = ticked.includes(scope);
      assert.equal(pc.seen.some(r => r.path.endsWith('/' + part + '/read')), allowed);
      assert.equal(result.parts[part].status, allowed ? 'received' : 'unavailable');
      if (!allowed) assert.equal(result.parts[part].reason, 'PERMISSION_MISSING');
    }
  }
});

test('context does not interpret a degraded plan as an empty plan', async () => {
  const w = reviewerWorld('owner',['jaco_context']);
  await w.pc('owner', async rpc => ({
    status: 200, body: rpc.path === '/api/aura/plan' ? { plans: [], degraded: true } : { version: '0.25.25' },
  }));
  const token = (await w.connect('owner', { ticked: [] })).tokens.access_token;
  const context = (await w.call(token, 'jaco_context',{computer:PC})).structuredContent;
  assert.equal(context.goals, null);
  assert.equal(context.parts.plan.reason, 'SEER_PLAN_UNAVAILABLE');
});

test('jaco_context gives one briefing and names what is missing instead of failing', async () => {
  const w = reviewerWorld('owner',['jaco_context']), token = (await w.connect('owner')).tokens.access_token;
  await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity' ? { status: 200, body: { version: '0.25.0' } }
    : rpc.path.endsWith('/workspace/read') ? { status: 403, body: { success: false, error: 'WORKSPACE_TOOLS_OFF' } }
    : rpc.path.endsWith('/memory/read') ? { status: 200, body: { success: true, entries: [{ id: 'm', at: 't', kind: 'note', chat: 'c', text: 'hi' }] } }
    : { status: 200, body: { success: true, plans: [] } });
  const c = (await w.call(token, 'jaco_context',{computer:PC})).structuredContent;
  assert.equal(c.identity.version, '0.25.0'); assert.equal(c.memory[0].text, 'hi'); assert.deepEqual(c.goals, []);
  const ws = c.missing.find(m => m.part === 'workspace');
  assert.equal(ws.reason, 'WORKSPACE_TOOLS_OFF'); assert.match(ws.hint, /Computer tools for assistants/);
});

test('jaco_context explains a default folder that could not be made, and an old runtime without one, as different things', async () => {
  for (const [error, pattern] of [['WORKSPACE_DEFAULT_FOLDER_UNAVAILABLE', /could not create its default folder/], ['WORKSPACE_PROJECT_NOT_SELECTED', /Update JACO/]]) {
    const w = reviewerWorld('owner',['jaco_context','jaco_search_files']), token = (await w.connect('owner')).tokens.access_token;
    await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity' ? { status: 200, body: { version: '0.25.3' } }
      : rpc.path.includes('/workspace/') ? { status: error === 'WORKSPACE_DEFAULT_FOLDER_UNAVAILABLE' ? 503 : 403, body: { success: false, error } }
      : rpc.path.endsWith('/memory/read') ? { status: 200, body: { success: true, entries: [] } }
      : { status: 200, body: { success: true, plans: [] } });
    const ws = (await w.call(token, 'jaco_context',{computer:PC})).structuredContent.missing.find(m => m.part === 'workspace');
    assert.equal(ws.reason, error); assert.match(ws.hint, pattern);
    const direct = await w.call(token, 'jaco_search_files', { computer:PC, query: 'jaco' });
    assert.equal(direct.isError, true); assert.equal(direct.structuredContent.error, error); assert.match(direct.structuredContent.message, pattern);
  }
});

test('direct MCP tools share one workspace and one receipt per request without a background goal', async t => {
  const { projectLinkReceipts } = await import('../../runtime/src/server/connected/linkReceipts.mjs');
  const { createLinkWorkspace } = await import('../../runtime/src/server/connected/linkWorkspace.mjs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'jaco-mcp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'workspace');
  fs.mkdirSync(root);
  const filename = path.join(root, 'sample.txt');
  fs.writeFileSync(filename, 'one\nneedle\n');
  const actions = [];
  const openWorkspace = () => createLinkWorkspace({
    file: path.join(dir, 'access.json'), root: () => root,
    resolve(rel) {
      const file = path.resolve(root, rel);
      if (!file.startsWith(root + path.sep)) throw new Error('outside fixture');
      return file;
    },
    queue: a => actions.push(a), find: id => actions.find(a => a.id === id),
  });
  let ws = openWorkspace();
  const w = reviewerWorld('owner',['jaco_search_files','jaco_action_status','jaco_edit_file'],{ MCP_RUNTIME_COMPAT_ENABLED: '1' });
  const token = (await w.connect('owner')).tokens.access_token;
  const pc = await w.pc('owner', async rpc => {
    const ok = data => ({ status: 200, body: { success: true, ...data } });
    if (rpc.path === '/api/runtime/identity') return ok({ version: '0.25.8' });
    const fn = { read: 'read', search: 'search', edit: 'proposeEdit', write: 'proposeWrite', status: 'status' }[rpc.path.split('/').pop()];
    assert.ok(fn && rpc.path.includes('/workspace/'));
    try { return ok(await ws[fn](fn === 'status' ? rpc.body.actionId : rpc.body)); }
    catch (e) { return { status: e.status || 500, body: { success: false, error: e.message } }; }
  });
  const call = async (name, args) => (await w.call(token,name,['jaco_search_files','jaco_action_status','jaco_edit_file'].includes(name)?{computer:PC,...args}:args)).structuredContent;
  ws.setAccess('read');
  const result = await call('jaco_search_files', { query: 'needle' });
  assert.equal(result.matches[0].line, 2);
  const file = await call('jaco_read_file', { path: result.matches[0].path });
  assert.equal(file.sha256, createHash('sha256').update(fs.readFileSync(filename)).digest('hex'));
  ws.setAccess('act');
  const edit = { path: 'sample.txt', oldText: 'needle', newText: 'changed', requestId: 'fixture-edit-0001' };
  const refusedEdit = await w.call(token, 'jaco_edit_file', { ...edit, computer:PC, requestId: 'fixture-edit-0000' });
  assert.equal(refusedEdit.isError, true);
  assert.equal(refusedEdit.structuredContent.error, 'MANDATE_REQUIRED');
  const mandate = ws.setMandate({ purpose: 'Gateway mandate fixture', scope: ['read', 'write', 'edit'] });
  const publicEdit = await w.call(token,'jaco_edit_file',{...edit,computer:PC2});
  assert.equal(publicEdit.structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal(actions.length,0);
  const proposal = await call('jaco_edit_file', edit);
  assert.equal(proposal.state, 'DONE'); assert.equal(proposal.verified, true); assert.equal(proposal.mandateId, mandate.mandateId);
  assert.equal((await call('jaco_edit_file', edit)).actionId, proposal.actionId);
  assert.equal(actions.length, 1);
  const stale = await w.call(token,'jaco_edit_file',{...edit,computer:PC,newText:'never',requestId:'fixture-edit-stale-0001'});
  assert.equal(stale.structuredContent.error,'EDIT_TEXT_NOT_FOUND');
  assert.equal(actions.length,1);
  assert.equal(fs.readFileSync(filename,'utf8'),'one\nchanged\n');
  const receipt = await call('jaco_action_status', { actionId: proposal.actionId });
  assert.equal(receipt.status, 'DONE'); assert.equal(receipt.verified, true); assert.equal(receipt.mandateId, mandate.mandateId);
  const written = await call('jaco_write_file', { path: 'sample.txt', expectedHash: proposal.sha256, content: 'next', requestId: 'fixture-write-0001' });
  assert.equal(written.state, 'DONE'); assert.equal(written.mandateId, mandate.mandateId);
  const callsBefore = pc.seen.length;
  const retired = await w.call(token, 'jaco_run', { command: 'git status', requestId: 'fixture-run-0001' });
  assert.equal(retired.isError, true);
  assert.equal(retired.structuredContent.error, 'REMOTE_COMMAND_RETIRED');
  assert.match(retired.structuredContent.message, /local JACO Terminal/);
  assert.equal(pc.seen.length, callsBefore, 'no host lookup or dispatch for a cached jaco_run call');
  assert.equal(actions.length, 2, 'only mandated file receipts reached the queue');
  assert.equal(fs.readFileSync(filename, 'utf8'), 'next', 'mandated writes landed directly');
  assert.equal(pc.seen.some(r => r.path.endsWith('/start-goal')), false);
  // Reopen the durable workspace with a fresh process-local queue. The original
  // result must still match a second independent chat and the IDE projection.
  actions.length=0;
  ws = openWorkspace();
  const second = (await w.connect('owner')).tokens.access_token;
  const recovered=(await w.call(second,'jaco_write_file',{path:'sample.txt',expectedHash:proposal.sha256,content:'next',requestId:'fixture-write-0001'})).structuredContent;
  assert.deepEqual([recovered.state,recovered.actionId,recovered.verified,recovered.sha256,recovered.duplicate],
    ['DONE',written.actionId,true,written.sha256,true]);
  assert.equal(actions.length,0,'durable receipt recovery does not write or queue again');
  const fromSecond=(await w.call(second,'jaco_action_status',{computer:PC,actionId:proposal.actionId})).structuredContent;
  const fromBoard=projectLinkReceipts(ws.receiptActions(), id=>ws.status(id)).find(r=>r.actionId===proposal.actionId);
  assert.equal(fromSecond.verified,true);
  assert.deepEqual([fromSecond.afterHash,fromSecond.mandateId],[proposal.sha256,mandate.mandateId]);
  assert.deepEqual([fromBoard.actionId,fromBoard.sha256,fromBoard.mandateId],[proposal.actionId,proposal.sha256,mandate.mandateId]);
  assert.equal(fromBoard.verified,true);
  const denied=await w.call(second,'jaco_write_file',{path:'../never-created.txt',content:'no',requestId:'fixture-outside-01'});
  assert.ok(denied.isError || denied.structuredContent?.success===false);
  assert.equal(fs.existsSync(path.join(dir,'never-created.txt')),false);
  assert.equal(fs.readFileSync(filename,'utf8'),'next');

});

test('authorization requires terms before consent and before issuing a code', async () => {
  const w = world();
  const first = await w.consent('owner', { accept: false });
  assert.equal(first.page.status, 303);
  assert.equal(first.token, undefined);
  const target = new URL(first.page.headers.get('location'), ORIGIN);
  const resume = target.searchParams.get('next');
  assert.equal(resume, '/oauth/authorize?resume=1');
  const held = first.page.headers.get('set-cookie').split(';')[0];
  assert.ok(held);
  assert.equal((await w.acceptTerms('other')).status, 200);
  assert.equal((await w.fetch(resume, { headers: { cookie: first.cookie + '; ' + held } })).status, 303);
  assert.equal((await w.acceptTerms('owner')).status, 200);
  const page = await w.fetch(resume, { headers: { cookie: first.cookie + '; ' + held } });
  assert.equal(page.status, 200);
  const approval = /name="consent" value="([^"]+)"/.exec(await page.text())[1];
  const submit = () => w.post('/oauth/authorize', { consent: approval, decision: 'allow' }, { origin: ORIGIN, cookie: first.cookie });
  const room = w.env.LINK_ROOMS.objects.get('account:owner');
  await room.storage.delete('terms');
  const denied = await submit();
  assert.equal(denied.status, 303);
  assert.equal((await room.storage.list({ prefix: 'oauth:v2:grant:' })).size, 0);
  assert.equal((await w.acceptTerms('owner')).status, 200);
  const issued = await submit();
  const back = new URL(issued.headers.get('location'));
  assert.equal(back.searchParams.get('state'), 'fixture-state');
  assert.ok(back.searchParams.get('code'));
  const exchange = await w.post('/oauth/token', { grant_type: 'authorization_code', client_id: first.client, redirect_uri: first.redirect, resource: RESOURCE, code: back.searchParams.get('code'), code_verifier: first.verifier });
  assert.equal(exchange.status, 200);
});

test('personal token remains usable after 30 days idle and stops at 90 days', async () => {
  const w = world(), cookie = w.cookieFor('owner');
  await w.acceptTerms('owner');
  const response = await w.fetch('/link/v1/assistants/token', { method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Test assistant', scopes: ['jaco.read'] }) });
  assert.equal(response.status, 200);
  const { token, expiresInDays } = await response.json();
  assert.equal(expiresInDays, 90);
  for (const days of [1, 32, 89]) assert.equal(await atLater(days * 86400_000, async () => (await w.rpc(token, 'ping')).status), 200);
  assert.equal(await atLater(90 * 86400_000, async () => (await w.rpc(token, 'ping')).status), 401);
});

test('update operation contract always answers with a receipt', async () => {
  const w = world(), token = (await w.connect('owner')).tokens.access_token;
  const listed = (await (await w.rpc(token, 'tools/list')).json()).result.tools.map(t => t.name);
  assert.ok(listed.includes('jaco_update_status')); assert.ok(listed.includes('jaco_update_install'));
  const receipt = { actionId: 'update-1-abcd1234', action: 'check', state: 'CHECKED', versionBefore: '0.25.3',
    versionAfter: '0.25.3', latestVersion: '0.25.4', status: 'available', backgroundDiscovery: 'on' };
  const pc = await w.pc('owner', async rpc => rpc.path === '/api/aura/workbench/link/update'
    ? { status: 200, body: { success: true, receipt: rpc.body.action === 'install'
        ? { ...receipt, action: 'install', state: 'FAILED', error: 'UPDATE_SIGNATURE_MISSING', message: 'nothing was downloaded or installed' }
        : receipt } }
    : { status: 200, body: {} });
  const checked = (await w.runtimeCall(token, 'jaco_update_status', {})).structuredContent.receipt;
  assert.equal(checked.state, 'CHECKED'); assert.equal(checked.latestVersion, '0.25.4'); assert.equal(checked.backgroundDiscovery, 'on');
  const refused = (await w.runtimeCall(token, 'jaco_update_install', { requestId: 'req-update-gw-0001', expectedVersion:'0.25.4' })).structuredContent.receipt;
  assert.equal(refused.state, 'FAILED'); assert.equal(refused.error, 'UPDATE_SIGNATURE_MISSING');
  assert.equal(refused.versionBefore, '0.25.3'); assert.equal(refused.versionAfter, '0.25.3');
  const repeat = (await w.runtimeCall(token, 'jaco_update_install', { requestId: 'req-update-gw-0001', expectedVersion:'0.25.4' })).structuredContent;
  assert.equal(repeat.state, 'ALREADY_SENT'); assert.equal(repeat.duplicate, true);
  assert.equal(pc.seen.filter(r => r.body?.action === 'install').length, 1, 'install is sent at most once per requestId');
});

test('durable intake is visible to both grants before a runtime graph, and never claims verification', async () => {
  const w = world({ MCP_GOAL_INTAKE_ENABLED: '1' });
  let graph = false, calls = 0;
  const goalId = 'strategic-intake-proof';
  const respond = rpc => rpc.path === '/api/aura/workbench/start-goal'
    ? (++calls, { status: 201, body: { success: true, goal: { id: goalId } } })
    : { status: 200, body: { plans: graph && rpc.target !== PC2 ? [{
      id: 'graph-first', strategicGoalId: goalId, status: 'VERIFIED',
      nodes: [{ title: 'Confirmed', status: 'VERIFIED', evidenceRefs: ['receipt:first'] }],
    }] : [] } };
  await w.pc('intake', respond);
  await w.pc('intake', () => ({ status: 200, body: { plans: [] } }), PC2);
  await w.pc('stranger', () => ({ status: 200, body: { plans: [] } }));
  const a = (await w.connect('intake')).tokens.access_token;
  const b = (await w.connect('intake')).tokens.access_token;
  const other = (await w.connect('stranger')).tokens.access_token;
  const request = { computer: PC, requestId: 'intake-proof-request', goal: 'An isolated test goal.' };
  const submit = args => w.runtimeCall(a, 'jaco_submit_goal', args);
  const plan = (token, computer, focused = true) => w.call(token, 'jaco_plan', { computer, view: 'brief', ...(focused ? { goalId } : {}) });
  const result = await submit(request);
  assert.equal(result.structuredContent.state, 'ACCEPTED');
  assert.equal(result.structuredContent.goalId, goalId);
  for (const token of [a, b]) {
    const row = (await plan(token, PC)).structuredContent.goals[0];
    assert.equal(row.id, goalId);
    assert.equal(row.status, 'RECEIVED_NOT_VERIFIED');
    assert.equal(row.evidenceCount, 0);
    assert.deepEqual(row.steps, []);
  }
  assert.equal((await plan(b, PC, false)).structuredContent.goals[0].id, goalId);
  assert.equal((await plan(b, PC2)).structuredContent.foundInSnapshot, false);
  assert.equal((await plan(other, PC)).structuredContent.foundInSnapshot, false);
  assert.equal((await submit({ ...request, computer: PC2 })).structuredContent.error, 'GOAL_CONFLICT');
  assert.equal((await submit(request)).structuredContent.duplicate, true);
  assert.equal(calls, 1);
  graph = true;
  for (const token of [a, b]) {
    const rows = (await plan(token, PC)).structuredContent.goals;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].strategicGoalId, goalId);
    assert.deepEqual(rows[0].steps[0].evidence, ['receipt:first']);
  }
});

test('missing goal ID or a failed intake write never yields ACCEPTED or dispatches the same request twice', async () => {
  for (const missing of [true, false]) {
    const w = world({ MCP_GOAL_INTAKE_ENABLED: '1' });
    let calls = 0;
    const token = (await w.connect('intake-failure')).tokens.access_token;
    w.env.LINK_ROOMS.get('account:intake-failure');
    const room = w.env.LINK_ROOMS.objects.get('account:intake-failure');
    const original = room.storage.put.bind(room.storage);
    room.storage.put = async (k, v) => {
      if (k.startsWith('accepted-intake:v1:')) throw new Error('test storage failure');
      return original(k, v);
    };
    await w.pc('intake-failure', rpc => {
      if (rpc.path === '/api/aura/workbench/start-goal') calls++;
      return { status: 201, body: { success: true, goal: missing ? {} : { id: 'strategic-pending' } } };
    });
    const args = { computer: PC, goal: 'Fixed harmless test', requestId: 'intake-fail-request' };
    const first = await w.runtimeCall(token, 'jaco_submit_goal', args);
    assert.equal(first.structuredContent.state, 'UNKNOWN');
    const duplicate = await w.runtimeCall(token, 'jaco_submit_goal', args);
    assert.equal(duplicate.structuredContent.state, 'UNKNOWN');
    assert.equal(duplicate.structuredContent.duplicate, true);
    assert.equal(calls, 1);
  }
});


test('Nova admission retains its mission ID and degraded plan visibility through the paired gateway', async () => {
  const w = world({ MCP_GOAL_INTAKE_ENABLED: '1' });
  const goalId = 'nova-fallback-test';
  let calls = 0;
  await w.pc('degraded-intake', rpc => {
    if (rpc.path === '/api/aura/workbench/start-goal') {
      calls++;
      assert.match(rpc.body.requestId, /^mcp-[A-Za-z0-9_-]{20,96}$/);
      return { status: 201, body: { success: true, goalId, engine: 'nova', degraded: true, execution: 'NOT_VERIFIED' } };
    }
    return { status: 200, body: { plans: [], degraded: true, graphError: 'raw runtime detail' } };
  });
  const a = (await w.connect('degraded-intake')).tokens.access_token;
  const b = (await w.connect('degraded-intake')).tokens.access_token;
  const args = { computer: PC, requestId: 'degraded-intake-request', goal: 'Count lines in the sample.' };
  const submission = (await w.runtimeCall(a, 'jaco_submit_goal', args)).structuredContent;
  assert.equal(submission.state, 'ACCEPTED');
  assert.equal(submission.goalId, goalId);
  assert.equal(submission.engine, 'nova');
  assert.equal(submission.degraded, true);
  const retry = (await w.runtimeCall(a, 'jaco_submit_goal', args)).structuredContent;
  assert.equal(retry.duplicate, true);
  assert.equal(retry.goalId, goalId);
  assert.equal(calls, 1);
  const plan = (await w.call(b, 'jaco_plan', { computer: PC, goalId, view: 'brief' })).structuredContent;
  assert.equal(plan.degraded, true);
  assert.equal(plan.graphError, 'SEER_PLAN_UNAVAILABLE');
  assert.equal(plan.goals[0].id, goalId);
  assert.equal(plan.goals[0].status, 'RECEIVED_NOT_VERIFIED');
  assert.equal(plan.goals[0].evidenceCount, 0);
});

test('tool workshop: private review runs hidden tests, jobs follow the computer and secrets are refused', async () => {
  const w = reviewerWorld('owner',['jaco_develop_status','jaco_develop_test']);
  const pc = await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity' ? identityFixture() : rpc.path.endsWith('/develop/start')
    ? { status: 200, body: { success: true, job: { id: 'job-' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12), state: 'RUNNING', duplicate: rpc.body.requestId === 'request-again1' } } }
    : rpc.path.endsWith('/develop/test') ? { status: 200, body: { success: true, review: { accepted: false, passed: 3, total: 4, failed: [{ name: 'edge', error: 'expected 2' }] } } }
      : { status: 200, body: { success: true, tasks: [{ id: 'csv-parse', spec: 'Parse CSV' }], jobs: [] } });
  const token = (await w.connect('owner')).tokens.access_token;
  assert.equal((await w.call(token, 'jaco_develop_status',{ computer:PC })).structuredContent.tasks[0].id, 'csv-parse');
  assert.deepEqual(pc.seen[0].body, {});
  const tested = (await w.call(token, 'jaco_develop_test', { computer:PC, taskRef: 'csv-parse', code: 'export function parse() {}' })).structuredContent;
  assert.equal(tested.review.accepted, false); assert.equal(tested.review.failed[0].name, 'edge');
  assert.equal(pc.seen[1].path, '/api/aura/workbench/link/develop/test');
  const before = pc.seen.length;
  assert.equal((await w.call(token, 'jaco_develop_test', { computer:PC, taskRef: 'csv-parse', code: 'const k = "ghp_' + 'a1'.repeat(18) + '"' })).structuredContent.error, 'SECRET_IN_CODE');
  assert.equal(pc.seen.length, before, 'refused requests never reach the computer');
  const started=(await w.call(token,'jaco_develop_start',{requestId:'request-first1',task:{ref:'csv-parse'},goalId:'graph-1'})).structuredContent;
  assert.equal(started.state,'RUNNING'); assert.equal(started.duplicate,false); assert.match(started.message,/not done yet/);
  assert.equal(pc.seen[before].body.goalId,'graph-1'); assert.equal(pc.seen[before].body.requestId,'request-first1');
  assert.equal((await w.runtimeCall(token,'jaco_develop_start',{requestId:'request-again1',task:{ref:'csv-parse'}})).structuredContent.duplicate,true);
  const afterInternal=pc.seen.length;
  assert.equal((await w.runtimeCall(token,'jaco_develop_start',{requestId:'request-third1',task:{id:'x'}})).structuredContent.error,'TASK_INCOMPLETE');
  assert.equal(pc.seen.length,afterInternal,'invalid internal jobs are not dispatched');
  const readOnly = (await w.connect('owner', { ticked: ['jaco.read'] })).tokens.access_token;
  assert.equal((await w.call(readOnly, 'jaco_develop_start', { requestId: 'request-four1', task: { ref: 'csv-parse' } })).structuredContent.error, 'PERMISSION_MISSING');
});

test('internal contract: Gameboard roles chats take the next task in turn and hand in tests, code or a verdict', async () => {
  const w = world();
  const claimId = 'clm-' + '1'.repeat(8) + '-1111-1111-1111-' + '1'.repeat(12);
  const pc = await w.pc('owner', async rpc => rpc.path.endsWith('/develop/next')
    ? { status: 200, body: { success: true, role: { claimId, stage: 'CODE', spec: 'Export clamp', taskId: 'clamp' } } }
    : rpc.path.endsWith('/develop/submit') ? { status: 200, body: { success: true, outcome: { accepted: false, stage: 'CODE', failed: [{ name: 'below', error: 'got 3' }] } } }
      : { status: 200, body: { success: true, assignment: { id: 'asg-' + '2'.repeat(8) + '-2222-2222-2222-' + '2'.repeat(12), stage: 'TESTS', auto: { tests: 'codex-cli', code: 'claude-cli' } } } });
  const token = (await w.connect('owner')).tokens.access_token;
  const created = (await w.runtimeCall(token, 'jaco_develop_start', { requestId: 'request-asg-0001', task: { id: 'clamp', spec: 'Export clamp(n, lo, hi).' }, roles: { tests: 'codex-cli', code: 'claude-cli' }, goalId: 'graph-1' })).structuredContent;
  assert.equal(created.stage, 'TESTS'); assert.match(created.assignmentId, /^asg-/); assert.match(created.message, /jaco_develop_next/);
  assert.deepEqual(pc.seen[0].body.roles, { tests: 'codex-cli', code: 'claude-cli' }); assert.equal(pc.seen[0].body.task.review, undefined);
  const role = (await w.runtimeCall(token, 'jaco_develop_next', { chat: 'ChatGPT-dev' })).structuredContent;
  assert.equal(role.role.stage, 'CODE'); assert.equal(pc.seen[1].body.chat, 'ChatGPT-dev');
  const out = (await w.runtimeCall(token, 'jaco_develop_submit', { claimId, chat: 'ChatGPT-dev', code: 'export function clamp() {}' })).structuredContent;
  assert.equal(out.outcome.failed[0].name, 'below');
  assert.deepEqual([pc.seen[2].path, pc.seen[2].body.claimId, pc.seen[2].body.release], ['/api/aura/workbench/link/develop/submit', claimId, false]);
  // The declared boolean must pass the actual internal schema validation; earlier
  // validation incorrectly treated every non-object property as a string.
  await w.runtimeCall(token,'jaco_develop_submit',{ claimId,chat:'ChatGPT-dev',release:true });
  assert.equal(pc.seen[3].body.release,true);
  const badRelease=(await(await w.rpc(token,'tools/call',{name:'jaco_develop_submit',arguments:{claimId,chat:'ChatGPT-dev',release:'true'}})).json()).error;
  assert.equal(badRelease.code,-32602); assert.match(badRelease.message,/boolean/);
  const before = pc.seen.length;
  assert.equal((await w.runtimeCall(token, 'jaco_develop_start', { requestId: 'request-asg-0002', task: { id: 'clamp', spec: 'x' }, roles: { tests: 'claude-cli', code: 'claude-cli' } })).structuredContent.error, 'ROLES_MUST_DIFFER');
  assert.equal((await w.runtimeCall(token, 'jaco_develop_submit', { claimId, chat: 'ChatGPT-dev' })).structuredContent.error, 'WORK_MISSING');
  assert.equal((await w.runtimeCall(token, 'jaco_develop_submit', { claimId, chat: 'x', code: 'const k = "ghp_' + 'a1'.repeat(18) + '"' })).structuredContent.error, 'SECRET_IN_WORK');
  assert.equal(pc.seen.length, before, 'refused requests never reach the computer');
  const readOnly = (await w.connect('owner', { ticked: ['jaco.read'] })).tokens.access_token;
  assert.equal((await w.call(readOnly, 'jaco_develop_next', { chat: 'x' })).structuredContent.error, 'PERMISSION_MISSING');
});

test('Gameboard roles are not sent to a 0.25.7 computer', async () => {
  const w = world({ MCP_RUNTIME_COMPAT_ENABLED: '1' });
  const pc = await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity'
    ? { status: 200, body: { success: true, version: '0.25.7' } } : { status: 200, body: { success: true } });
  const token = (await w.connect('owner')).tokens.access_token;
  const old = (await w.runtimeCall(token, 'jaco_develop_next', { computer: PC, chat: 'x' })).structuredContent;
  assert.equal(old.available, false);
  assert.equal(pc.seen.some(r => r.path.includes('/develop/')), false);
});

test('workshop is not sent to an installed 0.25.5 computer', async () => {
  const w = world({ MCP_RUNTIME_COMPAT_ENABLED: '1' });
  const pc = await w.pc('owner', async rpc => rpc.path === '/api/runtime/identity'
    ? { status: 200, body: { success: true, version: '0.25.5' } }
    : { status: 200, body: { success: true } });
  const token = (await w.connect('owner')).tokens.access_token;
  const args = { computer: PC, requestId: 'request-old-workshop', task: { ref: 'csv-parse' } };
  const old = (await w.runtimeCall(token, 'jaco_develop_start', args)).structuredContent;
  assert.equal(old.available, false);
  assert.equal(old.reason, 'NOT_AVAILABLE_ON_THIS_COMPUTER_YET');
  assert.equal(pc.seen.some(r => r.path.includes('/develop/')), false);
});

test('jaco_see and jaco_act: any client, picture as its own block, the turn follows the sign-in, nothing is sent twice', async () => {
  const {encodePng}=await import('../../runtime/src/server/connected/liveImage.mjs');
  const w = reviewerWorld('alice', ['jaco_see','jaco_act']), png = encodePng({width:10,height:5,data:Buffer.alloc(10*5*3,40)}).toString('base64');
  const view = { viewId: 'view-0123456789ab', window: { hwnd: 7, title: 'Notes', process: 'notepad' }, elements: [{ n: 1, type: 'Button', label: 'Save', can: ['click'] }], turn: { state: 'FREE' }, image: { data: png, mimeType: 'image/png', width: 10, height: 5, scale: 1, at: 'now' } };
  let reply = () => ({ success: true, ...view });
  const { seen } = await w.pc('alice', rpc => rpc.path === '/api/runtime/identity' ? identityFixture() : ({ status: 200, body: reply(rpc) }));
  const first = (await w.connect('alice')).tokens.access_token, second = (await w.connect('alice')).tokens.access_token;
  const looked = await w.call(first, 'jaco_see', { computer: PC, window: '7' });
  assert.deepEqual(looked.content.map(c => c.type), ['text', 'image']); assert.equal(looked.content[1].data, png);
  assert.ok(!looked.content[0].text.includes(png), 'the picture is not repeated as text'); assert.equal(looked.structuredContent.elements[0].label, 'Save');
  assert.equal(seen.at(-1).body.window, 7);
  reply = () => { const { image, ...plain } = view; return { success: true, ...plain, imageUnavailable: 'SCREEN_IMAGES_NOT_ALLOWED' }; };
  const plain = await w.call(second, 'jaco_see', { computer: PC, image: 'no' });
  assert.equal(plain.content.length, 1); assert.equal(seen.at(-1).body.image, false);
  const holders = seen.map(r => r.body.holder); assert.match(holders[0], /^[a-f0-9]{32}$/); assert.notEqual(holders[0], holders[1], 'two sign-ins take turns');
  const args = { computer: PC, viewId: view.viewId, element: '1', action: 'click', requestId: 'screen-click-0001', chat: 'Any model' };
  reply = () => ({ success: true, status: 'WAITING_FOR_TURN', turn: { heldBy: 'Claude', position: 1, retryAfterMs: 5000 } });
  const wait = await w.call(first, 'jaco_act', args); assert.equal(wait.structuredContent.state, 'WAITING_FOR_TURN'); assert.equal(wait.structuredContent.heldBy, 'Claude');
  reply = () => ({ success: true, actionId: 'action-1797890814531-71fec6b5', status: 'DONE', verified: true, screen: { outcome: 'CHANGED', view: { ...view, viewId: 'view-ba9876543210' } } });
  const acted = await w.call(first, 'jaco_act', { ...args, last: 'yes' });
  assert.equal(acted.structuredContent.outcome, 'CHANGED'); assert.equal(acted.structuredContent.viewId, 'view-ba9876543210'); assert.equal(acted.content[1].type, 'image'); assert.equal(seen.at(-1).body.done, true);
  reply = () => ({ success: true, status: 'NEEDS_APPROVAL', request: { state: 'WAITING_FOR_USER', id: 'x' } });
  const ask = (await w.call(first, 'jaco_act', { ...args, requestId: 'screen-click-0002' })).structuredContent; assert.equal(ask.state, 'NEEDS_APPROVAL'); assert.equal(ask.approveUrl, ORIGIN + '/link/remote.html#decisions');
  reply = () => ({ success: true, status: 'NEEDS_APPROVAL', request: { state: 'DECLINED', retryAfterMs: 600000 } });
  const no = (await w.call(first, 'jaco_act', { ...args, requestId: 'screen-click-0002' })).structuredContent; assert.equal(no.declined, true); assert.equal(no.approveUrl, undefined);
  const sent = seen.length; assert.equal((await w.call(first, 'jaco_act', { ...args, last: 'yes' })).structuredContent.state, 'ALREADY_SENT'); assert.equal(seen.length, sent);
  const refused = await (await w.rpc(first, 'tools/call', { name: 'jaco_act', arguments: { ...args, holder: 'x' } })).json(); assert.match(refused.error.message, /unknown argument/);
  const reader = (await w.connect('alice', { ticked: ['jaco.read', 'jaco.tools'] })).tokens.access_token;
  assert.equal((await w.call(reader, 'jaco_act', args)).structuredContent.error, 'PERMISSION_MISSING');
});

test('gateway image blocks contain real fresh PNG bytes and never honor a conflicting image opt-out',async()=>{
  const {encodePng}=await import('../../runtime/src/server/connected/liveImage.mjs');
  const {decodePng}=await import('../../agents/lib/witness-perception.mjs');
  const w=reviewerWorld('owner',['jaco_see']),token=(await w.connect('owner')).tokens.access_token;
  let frame=1, mode='valid';
  await w.pc('owner',async rpc=>{
    if(rpc.path==='/api/runtime/identity')return identityFixture();
    const pixels=Buffer.alloc(24*20*3,frame===1?40:190);
    const png=encodePng({width:24,height:20,data:pixels}).toString('base64');
    return {status:200,body:{success:true,viewId:'view-fixture-'+frame,window:{hwnd:7,title:'Synthetic'},elements:[],
      image:{mimeType:'image/png',data:mode==='bad'?'aGVsbG8=':png,width:mode==='wrongDimensions'?25:24,height:20,scale:1,at:new Date().toISOString(),frame}}};
  });
  const a=await w.call(token,'jaco_see',{computer:PC,window:'7'}); frame++;
  const b=await w.call(token,'jaco_see',{computer:PC,window:'7'});
  assert.equal(decodePng(Buffer.from(a.content[1].data,'base64')).data[0],40);
  assert.equal(decodePng(Buffer.from(b.content[1].data,'base64')).data[0],190);
  assert.equal(a.structuredContent.image.frame,1);
  assert.equal(b.structuredContent.image.frame,2);
  assert.equal((await w.call(token,'jaco_see',{computer:PC,window:'7',image:'no'})).content.length,1);
  mode='bad'; assert.equal((await w.call(token,'jaco_see',{computer:PC,window:'7'})).content.length,1);
  mode='wrongDimensions'; assert.equal((await w.call(token,'jaco_see',{computer:PC,window:'7'})).content.length,1);
});

test('a repeated write recovers its own durable receipt without exposing another tool or repeating the write', async () => {
  const w=world(), token=(await w.connect('owner')).tokens.access_token;
  const hash=createHash('sha256').update('hello').digest('hex'), actionId='action-fixture-9001';
  let receipt={success:true,status:'DONE',type:'write',verified:true,afterHash:hash,bytes:5,mandateId:'mandate-fixture'};
  const pc=await w.pc('owner',async rpc=>{
    if(rpc.path==='/api/runtime/identity')return {status:200,body:{version:'0.25.24'}};
    if(rpc.path.endsWith('/workspace/write'))return {status:200,body:{success:true,status:'DONE',actionId,verified:true,sha256:hash,bytes:5,mandateId:'mandate-fixture'}};
    if(rpc.path.endsWith('/workspace/status')){assert.equal(rpc.body.actionId,actionId);return receipt?{status:200,body:receipt}:{status:404,body:{error:'NOT_FOUND'}};}
    throw Error('unexpected route '+rpc.path);
  });
  const args={path:'sample.txt',content:'hello',requestId:'receipt-retry-001'};
  const first=(await w.call(token,'jaco_write_file',args)).structuredContent;
  assert.equal(first.state,'DONE');
  const second=(await w.call(token,'jaco_write_file',args)).structuredContent;
  assert.deepEqual([second.state,second.actionId,second.verified,second.sha256,second.duplicate],['DONE',actionId,true,hash,true]);
  assert.equal(second.mandateId,'mandate-fixture');
  assert.equal(pc.seen.filter(x=>x.path.endsWith('/workspace/write')).length,1);
  assert.equal(pc.seen.filter(x=>x.path.endsWith('/workspace/status')).length,1);
  // A receipt mismatch or disappearance is unknown; never fall back to another write.
  receipt={...receipt,afterHash:'not-a-sha'};
  assert.equal((await w.call(token,'jaco_write_file',args)).structuredContent.state,'UNKNOWN');
  receipt={...receipt,afterHash:'a'.repeat(64)};
  assert.equal((await w.call(token,'jaco_write_file',args)).structuredContent.state,'UNKNOWN','valid but wrong digest cannot verify original content');
  receipt={...receipt,afterHash:hash,bytes:4};
  assert.equal((await w.call(token,'jaco_write_file',args)).structuredContent.state,'UNKNOWN','wrong byte count cannot verify original content');
  receipt=null;
  assert.equal((await w.call(token,'jaco_write_file',args)).structuredContent.state,'UNKNOWN');
  assert.equal(pc.seen.filter(x=>x.path.endsWith('/workspace/write')).length,1);
});
test('file admission binds the resolved device without adding file receipts to goal intake',async()=>{
  const storage=new Storage(), changed=createGoalAdmission(storage,{limits:{prefix:'change:v1:',perHour:60,kept:100}});
  assert.equal((await changed.reserve({requestId:'receipt-device-01',goalHash:'hash',target:PC})).state,'RESERVED');
  assert.equal(await changed.settle({requestId:'receipt-device-01',outcome:'ACCEPTED',goalId:'action-fixture-9001'}),true);
  assert.deepEqual(await changed.intake({target:PC}),[]);
  assert.equal((await changed.reserve({requestId:'receipt-device-01',goalHash:'hash',target:PC2})).state,'CONFLICT');
  assert.equal((await changed.reserve({requestId:'receipt-device-01',goalHash:'hash',target:PC})).goalId,'action-fixture-9001');
  await changed.reserve({requestId:'legacy-receipt-01',goalHash:'hash'});
  await changed.settle({requestId:'legacy-receipt-01',outcome:'ACCEPTED',goalId:'action-old'});
  assert.deepEqual(await changed.reserve({requestId:'legacy-receipt-01',goalHash:'hash',target:PC}),{state:'DUPLICATE',outcome:'UNKNOWN',goalId:null});
});

test('implicit target changing to another paired computer cannot recover or resend the original write',async()=>{
  const w=world(),token=(await w.connect('owner')).tokens.access_token;
  const first=await w.pc('owner',async rpc=>rpc.path==='/api/runtime/identity'?{status:200,body:{version:'0.25.24'}}:
    {status:200,body:{success:true,status:'DONE',actionId:'action-original-0001',sha256:createHash('sha256').update('one').digest('hex'),bytes:3,verified:true}});
  const args={path:'safe.txt',content:'one',requestId:'receipt-device-switch'};
  assert.equal((await w.call(token,'jaco_write_file',args)).structuredContent.state,'DONE');
  first.host.close();
  const second=await w.pc('owner',async()=>({status:200,body:{success:true,version:'0.25.24'}}),PC2);
  const conflict=await w.call(token,'jaco_write_file',args);
  assert.equal(conflict.isError,true);
  assert.equal(conflict.structuredContent.error,'REQUEST_CONFLICT');
  assert.equal(second.seen.filter(x=>x.path.includes('/workspace/')).length,0);
  assert.equal(first.seen.filter(x=>x.path.endsWith('/workspace/write')).length,1);
});

test('first write result cannot claim verified DONE with a mismatched receipt; exact retry may recover it',async()=>{
  const w=world(),token=(await w.connect('owner')).tokens.access_token;
  const content='hej ÅÄÖ', bytes=Buffer.byteLength(content,'utf8'), hash=createHash('sha256').update(content).digest('hex');
  const actionId='action-fixture-first-bad';
  const pc=await w.pc('owner',async rpc=>{
    if(rpc.path==='/api/runtime/identity')return {status:200,body:{version:'0.25.24'}};
    if(rpc.path.endsWith('/workspace/write'))return {status:200,body:{success:true,status:'DONE',actionId,verified:true,sha256:'f'.repeat(64),bytes}};
    if(rpc.path.endsWith('/workspace/status'))return {status:200,body:{success:true,status:'DONE',type:'write',verified:true,afterHash:hash,bytes,mandateId:'mandate-fixture'}};
    throw Error('unexpected route '+rpc.path);
  });
  const args={path:'safe.txt',content,requestId:'receipt-first-bad-01'};
  const first=(await w.call(token,'jaco_write_file',args)).structuredContent;
  assert.equal(first.state,'UNKNOWN'); assert.equal(first.actionId,actionId); assert.equal(first.verified,false);
  const retry=(await w.call(token,'jaco_write_file',args)).structuredContent;
  assert.deepEqual([retry.state,retry.sha256,retry.bytes,retry.verified],['DONE',hash,bytes,true]);
  assert.equal(pc.seen.filter(x=>x.path.endsWith('/workspace/write')).length,1);
});

test('the same write can recover from another chat with a different label and explicit same computer',async()=>{
  const w=world(),a=(await w.connect('owner')).tokens.access_token,b=(await w.connect('owner')).tokens.access_token;
  const content='shared',bytes=Buffer.byteLength(content),hash=createHash('sha256').update(content).digest('hex'),actionId='action-fixture-cross-chat';
  const pc=await w.pc('owner',async rpc=>{
    if(rpc.path==='/api/runtime/identity')return {status:200,body:{version:'0.25.24'}};
    if(rpc.path.endsWith('/workspace/write'))return {status:200,body:{success:true,status:'DONE',actionId,verified:true,sha256:hash,bytes}};
    if(rpc.path.endsWith('/workspace/status'))return {status:200,body:{success:true,status:'DONE',type:'write',verified:true,afterHash:hash,bytes}};
    throw Error('unexpected route '+rpc.path);
  });
  const args={path:'safe.txt',content,requestId:'receipt-cross-chat-01'};
  assert.equal((await w.call(a,'jaco_write_file',{...args,chat:'Claude'})).structuredContent.state,'DONE');
  const second=await w.call(b,'jaco_write_file',{...args,chat:'Aura',computer:PC});
  assert.equal(second.structuredContent.state,'DONE'); assert.equal(second.structuredContent.actionId,actionId);
  assert.equal(pc.seen.filter(x=>x.path.endsWith('/workspace/write')).length,1);
  assert.equal((await w.call(b,'jaco_write_file',{...args,chat:'Aura',computer:PC,content:'changed'})).structuredContent.error,'REQUEST_CONFLICT');
});

test('every tool stays inside its own account: another account cannot reach the computer, whatever it calls', async () => {
  const w = world();
  const pc=await w.pc('owner',async()=>identityFixture());
  const own=await w.pc('other',async()=>identityFixture(),PC2);
  const token=(await w.connect('other')).tokens.access_token;
  const list=(await(await w.rpc(token,'tools/list',{})).json()).result.tools;
  assert.deepEqual(list.map(t=>t.name).sort(),ACCOUNT_TOOLS);
  const cases = [
    ['jaco_identity',{computer:PC}],
    ['jaco_processes',{computer:PC}],
    ['jaco_kill_process',{computer:PC,pid:'123',expectedName:'fixture',expectedBirth:'638000000000000000',requestId:'preview-stop001'}],
    ['jaco_activate',{computer:PC,requestId:'preview-activate001'}],
    ['jaco_command',{computer:PC,name:'git_status',requestId:'preview-command001'}],
    ['jaco_see',{computer:PC}],
    ['jaco_act',{computer:PC,viewId:'view-0123456789ab',element:'1',action:'click',requestId:'preview-click001'}],
    ['jaco_suggest_health_action',{computer:PC,action:TOOLS.find(t=>t.name==='jaco_suggest_health_action').inputSchema.properties.action.enum[0],reason:'Synthetic fixture'}],
    ['jaco_connections',{computer:PC}],
    ['jaco_use_connection',{computer:PC,connection:'docs',tool:'search',arguments:{query:'fixture'}}],
    ['jaco_change_connection',{computer:PC,connection:'docs',tool:'create',arguments:{title:'fixture'},requestId:'preview-connection001'}],
    ['jaco_context',{computer:PC}],
    ['jaco_search_files',{computer:PC,query:'fixture'}],
    ['jaco_edit_file',{computer:PC,path:'fixture.txt',oldText:'old',newText:'new',requestId:'preview-edit001'}],
    ['jaco_action_status',{computer:PC,actionId:'action-1797521903727-b0fbc8ed'}],
    ['jaco_update_status',{computer:PC}],
    ['jaco_update_install',{computer:PC,expectedVersion:'0.25.4',requestId:'preview-install001'}],
    ['jaco_develop_status',{computer:PC}],
    ['jaco_develop_test',{computer:PC,taskRef:'csv-parse',code:'export function parse() {}'}],
    ['jaco_develop_start',{computer:PC,requestId:'preview-start001',task:{ref:'csv-parse'}}],
    ['jaco_develop_next',{computer:PC,chat:'fixture'}],
    ['jaco_develop_submit',{computer:PC,claimId:'clm-11111111-1111-1111-1111-111111111111',chat:'fixture',release:true}],
    ['jaco_submit_goal',{computer:PC,goal:'Synthetic fixture',requestId:'preview-goal001'}],
  ];
  assert.deepEqual(cases.map(([name])=>name).sort(),TOOLS.filter(t=>t.scope!==null&&t.name!=='jaco_start'&&!VERIFIED_TOOLS.includes(t.name)).map(t=>t.name).sort(),'every device tool without a live receipt is covered');
  const onboarding=await w.call(token,'jaco_start');
  assert.equal(onboarding.structuredContent.installUrl,ORIGIN+'/link/install.html');
  assert.equal(pc.seen.length,0); assert.equal(own.seen.length,0);
  for(const [name,args] of cases) {
    const message=await(await w.rpc(token,'tools/call',{name,arguments:args})).json();
    assert.ok(message.result,name+': '+JSON.stringify(message.error));
    const result=message.result;
    assert.equal(result.isError,true,name);
    assert.equal(result.structuredContent.error,'COMPUTER_UNKNOWN',name);
  }
  assert.equal(pc.probes.length,0);
  assert.equal(pc.seen.length,0);
  assert.equal(own.seen.length,0,'a wrong computer id never falls back to another computer');
});

test('an ordinary account uses every kind of tool on its own computer without a new grant, also later', async () => {
  const w = world();
  const pc=await w.pc('member',async rpc=>rpc.path==='/api/runtime/identity'?identityFixture()
    :rpc.path.endsWith('/screen-see')?{status:200,body:{success:true,viewId:'view-0123456789ab',elements:[]}}
    :rpc.path.endsWith('/workspace/edit')?{status:403,body:{success:false,error:'MANDATE_REQUIRED'}}
    :{status:200,body:{success:true,processes:[],total:0}});
  const chats=[(await w.connect('member')).tokens.access_token,(await w.connect('member')).tokens.access_token];
  for(const chat of chats){
    assert.equal((await w.call(chat,'jaco_identity')).structuredContent.identity.version,'0.25.25');
    assert.equal((await w.call(chat,'jaco_see',{computer:PC})).structuredContent.state,'OBSERVED');
  }
  await atLater(16*60000,async()=>assert.equal((await w.call(chats[0],'jaco_see')).structuredContent.state,'OBSERVED','no fifteen-minute limit'));
  const edit=await w.call(chats[0],'jaco_edit_file',{path:'fixture.txt',oldText:'old',newText:'new',requestId:'member-edit-0001'});
  assert.equal(edit.structuredContent.error,'MANDATE_REQUIRED','the computer still decides what a chat may do');
  const reader=(await w.connect('member',{ticked:['jaco.read']})).tokens.access_token;
  assert.equal((await w.call(reader,'jaco_command',{name:'git_status',requestId:'member-command01'})).structuredContent.error,'PERMISSION_MISSING');
});

test('screen tools need the current terms, and an unreadable state is not reported as a refusal', async () => {
  const w = world(), token=(await w.connect('member')).tokens.access_token;
  const pc=await w.pc('member',async()=>({status:200,body:{success:true,viewId:'view-0123456789ab',elements:[]}}));
  const room=w.env.LINK_ROOMS.objects.get('account:member'), terms=await room.storage.get('terms');
  await room.storage.put('terms',{...terms,version:'2000-01-01-old'});
  const act={viewId:'view-0123456789ab',element:'1',action:'click',requestId:'member-click-0001'};
  assert.equal((await w.call(token,'jaco_see')).structuredContent.error,'TERMS_REQUIRED');
  assert.equal((await w.call(token,'jaco_act',act)).structuredContent.error,'TERMS_REQUIRED');
  await room.storage.put('terms',terms);
  const real=room.object.fetch.bind(room.object);
  room.object.fetch=async(input,init)=>new URL(input.url||input).pathname==='/terms'?new Response('{}',{status:503}):real(input,init);
  assert.equal((await w.call(token,'jaco_see')).structuredContent.error,'STATE_UNAVAILABLE');
  room.object.fetch=real;
  assert.equal(pc.seen.length,0);
  assert.equal((await w.call(token,'jaco_see')).structuredContent.state,'OBSERVED');
});

test('private reviewer catalog isolates exact owner/device, expires, and never claims live verification', async () => {
  const names=['jaco_see','jaco_act','jaco_identity'];
  const w=reviewerWorld('owner',names);
  const target=await w.pc('owner',async rpc=>rpc.path==='/api/runtime/identity'?identityFixture():({status:200,body:{success:true,viewId:'view-0123456789ab',elements:[]}}));
  const other=await w.pc('owner',async()=>identityFixture(),PC2);
  const strangerPc=await w.pc('other',async()=>identityFixture());
  const owner=(await w.connect('owner')).tokens.access_token, stranger=(await w.connect('other')).tokens.access_token;
  const catalog=async token=>previewOnly((await(await w.rpc(token,'tools/list',{})).json()).result.tools);
  assert.deepEqual(await catalog(stranger),[]);
  assert.equal(strangerPc.probes.length,0);
  assert.equal((await w.call(stranger,'jaco_see',{computer:PC2})).structuredContent.error,'COMPUTER_UNKNOWN');
  const found=await catalog(owner);
  assert.deepEqual(found.map(t=>t.name).sort(),[...names].sort());
  for(const name of names) {
    const t=found.find(t=>t.name===name);
    assert.ok(t.inputSchema.required.includes('computer'));
    assert.match(t.description,/not yet live verified/);
  }
  const account=(await w.call(owner,'jaco_account')).structuredContent;
  assert.deepEqual(account.toolAccess.verifiedTools,[...VERIFIED_TOOLS]);
  assert.deepEqual(account.toolAccess.previewTools,names);
  assert.equal(account.toolAccess.catalogTotal,ACCOUNT_TOOLS.length);
  assert.equal(account.toolAccess.reviewerPreview.state,'PRIVATE_NOT_LIVE_VERIFIED');
  assert.deepEqual(account.computers.find(c=>c.computer===PC).reviewerPreviewCandidates,names);
  assert.equal(account.computers.find(c=>c.computer===PC2).reviewerPreviewCandidates,undefined);
  assert.deepEqual(account.toolAccess.hiddenTools.filter(t=>names.includes(t.name)),[]);
  const before=target.probes.length;
  assert.equal((await w.call(owner,'jaco_see',{computer:PC2})).structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal((await w.call(owner,'jaco_see',{})).structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal(other.probes.length,0);
  assert.equal(other.seen.length,0);
  assert.equal(target.probes.length,before,'nonmatching preview does not touch the runtime');
  assert.equal((await w.call(owner,'jaco_see',{computer:PC})).structuredContent.state,'OBSERVED');
  assert.equal(target.seen.length,1);
  assert.match(target.seen[0].path,/screen-see$/);
  assert.equal(other.seen.length,0,'only the configured host received the request');
  await atLater(120_000,async()=>{
    assert.deepEqual(await catalog(owner),[],'the lease ends; the ordinary tools remain');
  });
  assert.equal(target.seen.length,1);
});

test('private reviewer catalog requires fresh runtime identity and scope; local model mode must be review-only', async () => {
  const w=reviewerWorld('owner',['jaco_see','jaco_act','jaco_develop_status','jaco_develop_test']);
  let mode='unknown', probeCount=0, flip=false;
  const pc=await w.pc('owner',async rpc=>{
    if(rpc.path==='/api/runtime/identity') {
      probeCount++;
      if(mode==='missing')return {status:200,body:{}};
      if(mode==='old')return {status:200,body:{version:'0.25.0'}};
      if(mode==='unknown')return identityFixture({remoteEnabled:true});
      const modelEnabled=mode==='paid'||(flip&&probeCount%2===0);
      return identityFixture({remoteEnabled:true,modelEnabled});
    }
    return {status:200,body:{success:true,review:{accepted:true,passed:4,total:4}}};
  });
  const token=(await w.connect('owner')).tokens.access_token;
  const reader=(await w.connect('owner',{ticked:['jaco.read','jaco.tools']})).tokens.access_token;
  const names=async t=>previewOnly((await(await w.rpc(t,'tools/list',{})).json()).result.tools).map(t=>t.name);
  const testArgs={computer:PC,taskRef:'csv-parse',code:'export function parse() {}'};
  assert.equal((await w.call(reader,'jaco_act',{computer:PC,viewId:'view-0123456789ab',element:'1',action:'click',requestId:'reader-click001'})).structuredContent.error,'PERMISSION_MISSING');
  assert.equal((await names(reader)).includes('jaco_act'),false);
  assert.equal((await names(token)).includes('jaco_develop_test'),false);
  assert.equal((await w.call(token,'jaco_develop_test',testArgs)).structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal(pc.seen.length,0);
  mode='paid';
  assert.equal((await names(token)).includes('jaco_develop_test'),false);
  assert.equal((await w.call(token,'jaco_develop_test',testArgs)).structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal(pc.seen.length,0);
  mode='missing';
  assert.equal((await names(token)).includes('jaco_see'),false);
  assert.equal((await w.call(token,'jaco_see',{computer:PC})).structuredContent.error,'TOOL_NOT_VERIFIED');
  mode='old';
  assert.equal((await names(token)).includes('jaco_see'),false);
  assert.equal((await w.call(token,'jaco_see',{computer:PC})).structuredContent.error,'TOOL_NOT_VERIFIED');
  mode='review';
  assert.equal((await names(token)).includes('jaco_develop_test'),true);
  const verified=await w.call(token,'jaco_develop_test',testArgs);
  assert.equal(verified.structuredContent.review.passed,4);
  assert.equal(pc.seen.length,1);
  assert.match(pc.seen[0].path,/develop\/test$/);
  probeCount=0; flip=true;
  const refused=await w.call(token,'jaco_develop_test',testArgs);
  assert.equal(refused.structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal(pc.seen.length,1,'fresh mode switch withheld the test before dispatch');
});


test('expiry while a private view is in flight withholds late data but preserves action receipt', async () => {
  const {createMcpGateway}=await import('../../site/jacocode.com/mcp-gateway.mjs');
  const {encodePng}=await import('../../runtime/src/server/connected/liveImage.mjs');
  const real=Date.now, start=real();
  const paint=encodePng({width:8,height:8,data:Buffer.alloc(8*8*3,40)}).toString('base64');
  const view={viewId:'view-0123456789ab',window:{hwnd:7,title:'Synthetic'},elements:[],
    image:{mimeType:'image/png',data:paint,width:8,height:8,scale:1,at:new Date().toISOString(),frame:1}};
  for(const name of ['jaco_see','jaco_act']) {
    let calls=0;
    const token={sub:'synthetic-owner',exempt:true,expiresAt:start+3600000,scopes:['jaco.read','jaco.tools','jaco.write'],grant:'fixture-grant'};
    const gateway=createMcpGateway({origin:ORIGIN,verify:async()=>token,
      reviewerPreviewConfig:JSON.stringify({subject:token.sub,deviceId:PC,issuedAtMs:start-1,expiresAtMs:start+1000,tools:[name]}),
      link:()=>({hosts:async()=>[{deviceId:PC,online:true}],call:async(method,path)=>{
        if(path==='/api/runtime/identity')return identityFixture();
        calls++;
        Date.now=()=>start+2000;
        return {status:200,body:name==='jaco_act'
          ?{success:true,status:'DONE',actionId:'action-1797890814531-71fec6b5',verified:true,screen:{outcome:'CHANGED',view}}
          :{success:true,...view}};
      }}),
      changes:()=>({reserve:async()=>({state:'RESERVED'}),settle:async()=>({})})});
    const args=name==='jaco_see'?{computer:PC,window:'7'}
      :{computer:PC,viewId:'view-0123456789ab',element:'1',action:'click',requestId:'late-preview-action001'};
    try {
      const result=(await(await gateway.handle(new Request(ORIGIN+'/mcp',{method:'POST',
        headers:{'content-type':'application/json',authorization:'Bearer '+'fixture'.repeat(10)},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}))).json()).result;
      assert.equal(calls,1);
      assert.equal(result.content.some(c=>c.type==='image'),false);
      assert.ok(!JSON.stringify(result).includes(paint));
      if(name==='jaco_see')assert.equal(result.structuredContent.error,'TOOL_NOT_VERIFIED');
      else {
        assert.equal(result.structuredContent.state,'DONE');
        assert.equal(result.structuredContent.actionId,'action-1797890814531-71fec6b5');
        assert.equal(result.structuredContent.verified,true);
        assert.equal(result.structuredContent.resultViewWithheld,true);
      }
    } finally { Date.now=real; }
  }
});

test('expanded private preview: seven fresh candidates use real gateway admission, exact scope and target', async () => {
  const names=['jaco_processes','jaco_activate','jaco_command','jaco_suggest_health_action','jaco_connections','jaco_edit_file','jaco_update_status'];
  const w=reviewerWorld('owner',names);
  const target=await w.pc('owner',async rpc=>{
    const ok=b=>({status:200,body:{success:true,...b}});
    if(rpc.path==='/api/runtime/identity')return identityFixture();
    if(rpc.path.endsWith('/workspace/processes'))return ok({processes:[{pid:123,name:'fixture',ramMb:1,protected:false}],total:1});
    if(rpc.path.endsWith('/workspace/activate'))return ok({status:'DONE',actionId:'action-1798217500000-12345678',verified:true,receipt:{state:'AKTIVERAD',version:'0.25.25'}});
    if(rpc.path.endsWith('/workspace/command'))return ok({status:'DONE',actionId:'action-1798217500001-12345678',verified:true,output:'v24.24.0',exitCode:0});
    if(rpc.path.endsWith('/health/suggest'))return ok({id:'synthetic-suggestion'});
    if(rpc.path.endsWith('/link/connections'))return ok({connections:[]});
    if(rpc.path.endsWith('/workspace/edit'))return {status:403,body:{success:false,error:'MANDATE_REQUIRED'}};
    if(rpc.path.endsWith('/link/update'))return ok({receipt:{state:'CHECKED',latestVersion:'0.25.26',versionBefore:'0.25.25',versionAfter:'0.25.25'}});
    throw Error('unexpected fixture route '+rpc.path);
  });
  const other=await w.pc('owner',async()=>identityFixture(),PC2);
  const token=(await w.connect('owner')).tokens.access_token;
  const catalog=previewOnly((await(await w.rpc(token,'tools/list',{})).json()).result.tools);
  assert.deepEqual(catalog.map(t=>t.name).sort(),[...names].sort());
  const cases=[
    ['jaco_processes',{}, r=>r.processes[0].pid===123],
    ['jaco_activate',{requestId:'private-act-001'},r=>r.verified && r.receipt.state==='AKTIVERAD'],
    ['jaco_command',{name:'node_version',requestId:'private-cmd-001'},r=>r.exitCode===0 && r.output==='v24.24.0'],
    ['jaco_suggest_health_action',{action:TOOLS.find(t=>t.name==='jaco_suggest_health_action').inputSchema.properties.action.enum[0],reason:'Synthetic health suggestion'},r=>r.queued===true],
    ['jaco_connections',{},r=>Array.isArray(r.connections)&&r.connections.length===0],
    ['jaco_edit_file',{path:'fixture.txt',oldText:'old',newText:'new',requestId:'private-edit-001'},r=>r.error==='MANDATE_REQUIRED'],
    ['jaco_update_status',{mode:'status'},r=>r.receipt.state==='CHECKED'&&r.receipt.versionBefore===r.receipt.versionAfter]
  ];
  for (const [name,args,check] of cases){
    const denied=await w.call(token,name,{computer:PC2,...args});
    assert.equal(denied.structuredContent.error,'TOOL_NOT_VERIFIED',name);
    const result=await w.call(token,name,{computer:PC,...args});
    assert.ok(check(result.structuredContent),name+': '+JSON.stringify(result.structuredContent));
  }
  assert.equal(other.seen.length,0);
  assert.equal(target.seen.length,7);
  const repeat=await w.call(token,'jaco_command',{computer:PC,name:'node_version',requestId:'private-cmd-001'});
  assert.equal(repeat.structuredContent.duplicate,true);
  assert.equal(target.seen.length,7);
  const stranger=(await w.connect('other')).tokens.access_token;
  assert.equal((await w.call(stranger,'jaco_processes',{computer:PC})).structuredContent.error,'NO_COMPUTER');
  const read=(await w.connect('owner',{ticked:['jaco.read']})).tokens.access_token;
  assert.equal((await w.call(read,'jaco_command',{computer:PC,name:'node_version',requestId:'private-cmd-reader-001'})).structuredContent.error,'PERMISSION_MISSING');
  assert.equal(target.seen.length,7);
});

test('expanded preview expiry preserves narrow mutation receipts without leaking output', async () => {
  const {createMcpGateway}=await import('../../site/jacocode.com/mcp-gateway.mjs');
  const real=Date.now, start=real();
  const actionId='action-1798217500000-12345678';
  const cases=[
    ['jaco_edit_file',{path:'fixture.txt',oldText:'old',newText:'new',requestId:'expiry-edit-001'}],
    ['jaco_activate',{requestId:'expiry-activate-001'}],
    ['jaco_command',{name:'node_version',requestId:'expiry-command-001'}],
    ['jaco_suggest_health_action',{action:TOOLS.find(t=>t.name==='jaco_suggest_health_action').inputSchema.properties.action.enum[0],reason:'Synthetic suggestion'}],
  ];
  for (const [name,args] of cases){
    let calls=0;
    const token={sub:'synthetic-owner',exempt:true,expiresAt:start+3600000,scopes:['jaco.read','jaco.tools','jaco.write','jaco.memory'],grant:'fixture-grant'};
    const gateway=createMcpGateway({origin:ORIGIN,verify:async()=>token,
      reviewerPreviewConfig:JSON.stringify({subject:token.sub,deviceId:PC,issuedAtMs:start-1,expiresAtMs:start+1000,tools:[name]}),
      link:()=>({hosts:async()=>[{deviceId:PC,online:true}],call:async(method,path)=>{
        if(path==='/api/runtime/identity')return identityFixture();
        calls++;Date.now=()=>start+2000;
        return {status:200,body:name==='jaco_suggest_health_action'
          ?{success:true,id:'synthetic-suggestion'}
          :{success:true,status:'DONE',actionId,verified:true,output:'do-not-return-private-fixture-output',exitCode:0}};
      }}),changes:()=>({reserve:async()=>({state:'RESERVED'}),settle:async()=>({})})});
    try{
      const answer=(await(await gateway.handle(new Request(ORIGIN+'/mcp',{method:'POST',
        headers:{'content-type':'application/json',authorization:'Bearer '+'fixture'.repeat(10)},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{computer:PC,...args}}})}))).json()).result;
      assert.equal(calls,1,name);
      assert.equal(answer.structuredContent.resultWithheld,true,name);
      assert.ok(!JSON.stringify(answer).includes('do-not-return-private-fixture-output'));
      if(name==='jaco_suggest_health_action'){
        assert.equal(answer.structuredContent.state,'QUEUED');
        assert.equal(answer.structuredContent.id,'synthetic-suggestion');
      }else{
        assert.equal(answer.structuredContent.state,'DONE');
        assert.equal(answer.structuredContent.actionId,actionId);
        assert.equal(answer.structuredContent.verified,true);
      }
    }finally{Date.now=real;}
  }
});

test('private review-only assignment passes actual Lab with separate OAuth grants and refuses paid or legacy work',async t=>{
  const {createToolWorkshop}=await import('../../runtime/src/server/connected/toolWorkshop.mjs');
  const {agentName}=await import('../../runtime/src/server/connected/toolWorkshopAssignments.mjs');
  const {tmpdir}=await import('node:os');const path=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const root=fs.mkdtempSync(path.join(tmpdir(),'jaco-gateway-private-assignment-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const agentsRoot=fileURLToPath(new URL('../../agents',import.meta.url));let starts=0;
  const lab=createToolWorkshop({stateDir:root,agentsRoot,allowModels:()=>false,spawnImpl:()=>{starts++;throw Error('MODEL_START_NOT_ALLOWED');}});
  const old=lab.assignments.create({requestId:'old-manual-001',taskId:'legacy',spec:'A previous assignment must not be touched.'});
  const names=['jaco_develop_start','jaco_develop_next','jaco_develop_submit'];
  const w=reviewerWorld('owner',names);let mode={remoteEnabled:true,modelEnabled:false,assignmentLeaseFenced:true};
  let probes=0,flip=false;
  const pc=await w.pc('owner',async rpc=>{
    if(rpc.path==='/api/runtime/identity'){probes++;return identityFixture(flip&&probes%2===0?{...mode,modelEnabled:true}:mode);}
    const b=rpc.body, agent=agentName(b.chat), ok=v=>({status:200,body:{success:true,...v}});
    assert.equal(b.reviewOnly,true);assert.match(agent,/^chat:mcp-[A-Za-z0-9_-]{32}$/);
    try{
      if(rpc.path.endsWith('/develop/start'))return ok({assignment:lab.assignments.create({requestId:b.requestId,taskId:b.task.id,spec:b.task.spec,goalId:b.goalId,origin:agent,reviewOnly:true})});
      if(rpc.path.endsWith('/develop/next'))return ok({role:lab.assignments.next({agent,reviewOnly:true})});
      if(rpc.path.endsWith('/develop/submit'))return ok(b.release?{assignment:lab.assignments.release({claimId:b.claimId,agent,reviewOnly:true})}:{outcome:await lab.assignments.submit({...b,agent,reviewOnly:true})});
      throw Error('unexpected path');
    }catch(e){return {status:e.status||500,body:{success:false,error:e.message}};}
  });
  const a=(await w.connect('owner')).tokens.access_token,b=(await w.connect('owner')).tokens.access_token;
  const call=(token,name,args={})=>w.call(token,name,{computer:PC,...args});
  const task={id:'clamp',spec:'Export clamp(n,lo,hi) within its range.'};
  const input={requestId:'review-only-create-001',task,chat:'Same name'};
  const listed=(await(await w.rpc(a,'tools/list',{})).json()).result.tools.find(x=>x.name==='jaco_develop_start');
  assert.deepEqual(Object.keys(listed.inputSchema.properties).sort(),['chat','computer','goalId','requestId','task']);
  assert.deepEqual(listed.inputSchema.properties.task.required,['id','spec']);
  for(const bad of [{task:{ref:'csv-parse'}},{task:{...task,review:'export const entry="x";'}},{provider:'claude-cli'},{roles:{tests:'codex-cli'}},{budgetUsd:1},{maxIterations:1}]){
    const denied=await(await w.rpc(a,'tools/call',{name:'jaco_develop_start',arguments:{computer:PC,...input,...bad}})).json();
    assert.equal(denied.result?.structuredContent?.error ?? denied.error?.code, 'REVIEW_ONLY_ASSIGNMENT_REQUIRED',JSON.stringify({bad,denied}));
  }
  assert.equal(pc.seen.length,0);assert.equal((await call(a,'jaco_develop_next',{chat:'Same name'})).structuredContent.role,null);
  const created=(await call(a,'jaco_develop_start',input)).structuredContent;
  assert.equal(created.stage,'TESTS',JSON.stringify({created,seen:pc.seen}));assert.match(created.assignmentId,/^asg-/);
  assert.equal((await call(a,'jaco_develop_start',{...input,chat:'Renamed'})).structuredContent.assignmentId,created.assignmentId);
  assert.equal((await call(a,'jaco_develop_start',{...input,task:{...task,spec:'Changed specification must conflict.'}})).structuredContent.error,'REQUEST_CONFLICT');
  const tRole=(await call(a,'jaco_develop_next',{chat:'writer'})).structuredContent.role;
  assert.equal(tRole.assignmentId,created.assignmentId);
  // Another grant cannot submit the first grant's claim, even with its label.
  const forbidden=await call(b,'jaco_develop_submit',{claimId:tRole.claimId,chat:'writer',release:true});
  assert.equal(forbidden.structuredContent.error,'CLAIM_NOT_HELD');
  const review=`export const entry='clamp'; export const cases=[{name:'inside',run:m=>m.clamp(5,0,10)===5},{name:'below',run:m=>m.clamp(-2,0,10)===0},{name:'above',run:m=>m.clamp(42,0,10)===10},{name:'bad',run:m=>{try{m.clamp(1,5,0);return false;}catch(e){return e instanceof RangeError;}}}];`;
  const tested=(await call(a,'jaco_develop_submit',{claimId:tRole.claimId,chat:'new writer label',review})).structuredContent;
  assert.equal(tested.outcome.stage,'CODE');assert.equal(tested.outcome.cases,4);
  assert.equal((await call(a,'jaco_develop_next',{chat:'pretend different developer'})).structuredContent.role,null);
  const c=(await call(b,'jaco_develop_next',{chat:'writer'})).structuredContent.role;assert.equal(c.stage,'CODE');assert.equal(c.review,undefined);
  probes=0;flip=true;const denied=await call(b,'jaco_develop_submit',{claimId:c.claimId,chat:'writer',code:'export function clamp(){}'});assert.equal(denied.structuredContent.error,'TOOL_NOT_VERIFIED');flip=false;
  const code='export function clamp(n,lo,hi){if(lo>hi)throw new RangeError();return Math.max(lo,Math.min(hi,n));}';
  const done=(await call(b,'jaco_develop_submit',{claimId:c.claimId,chat:'writer',code})).structuredContent.outcome;
  assert.deepEqual([done.stage,done.passed,done.total],['DONE',4,4]);
  const final=lab.assignments.get(created.assignmentId);assert.equal(final.tool,code);assert.notEqual(final.testsBy,final.codeBy);
  assert.equal(lab.assignments.get(old.id).stage,'TESTS');assert.equal(lab.assignments.get(old.id).lease,null);assert.equal(starts,0);
});

test('expiry during private assignment returns only narrow status, never a new task, code or claim',async()=>{
  const {createMcpGateway}=await import('../../site/jacocode.com/mcp-gateway.mjs');
  const real=Date.now,start=real();const id='asg-11111111-1111-1111-1111-111111111111';
  const claimId='clm-22222222-2222-2222-2222-222222222222';
  const cases=[
    ['jaco_develop_start',{requestId:'expiry-assignment-01',task:{id:'fixture',spec:'Synthetic fixture work'}},{assignment:{id,stage:'TESTS',task:{spec:'private fixture detail'}}},'TESTS'],
    ['jaco_develop_next',{chat:'fixture'},{role:{assignmentId:id,claimId,stage:'CODE',spec:'private fixture detail'}},'CODE'],
    ['jaco_develop_submit',{claimId,chat:'fixture',code:'export function fixture(){}'},{outcome:{stage:'DONE',accepted:true,tool:'private fixture detail'}},'DONE'],
  ];
  for(const [name,args,body,stage] of cases){
    let calls=0;
    const token={sub:'synthetic-owner',exempt:true,expiresAt:start+3600000,scopes:['jaco.read','jaco.tools','jaco.write','jaco.goal'],grant:'fixture-grant'};
    const gateway=createMcpGateway({origin:ORIGIN,verify:async()=>token,
      reviewerPreviewConfig:JSON.stringify({subject:token.sub,deviceId:PC,issuedAtMs:start-1,expiresAtMs:start+1000,tools:[name]}),
      link:()=>({hosts:async()=>[{deviceId:PC,online:true}],call:async(method,path)=>{
        if(path==='/api/runtime/identity')return identityFixture({remoteEnabled:true,modelEnabled:false,assignmentLeaseFenced:true});
        calls++;Date.now=()=>start+2000;return {status:200,body:{success:true,...body}};
      }})});
    try{
      const result=(await(await gateway.handle(new Request(ORIGIN+'/mcp',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+'fixture'.repeat(10)},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{computer:PC,...args}}})}))).json()).result;
      assert.equal(calls,1);assert.equal(result.structuredContent.state,stage);assert.equal(result.structuredContent.resultWithheld,true);
      if(name!=='jaco_develop_submit')assert.equal(result.structuredContent.assignmentId,id);
      assert.ok(!JSON.stringify(result).includes('private fixture detail'));assert.ok(!JSON.stringify(result).includes(claimId));
    }finally{Date.now=real;}
  }
});

test('private connection scope reaches a real disposable stdio service through authenticated gateway; no external call',async t=>{
  const {createLinkConnections}=await import('../../runtime/src/server/connected/linkConnections.mjs');
  const {StdioMcpHost}=await import('../../runtime/src/server/mcp/stdioMcpHost.mjs');
  const {tmpdir}=await import('node:os');const path=await import('node:path');
  const root=fs.mkdtempSync(path.join(tmpdir(),'jaco-gateway-connection-review-'));
  const server=path.join(root,'fixture.cjs'),log=path.join(root,'fixture.log'),cfg=path.join(root,'servers.json');
  fs.writeFileSync(log,'');
  fs.writeFileSync(server,`
const readline=require('node:readline'),fs=require('node:fs');
const log=process.argv[2];let value=0;
const tools=[{name:'read_fixture',annotations:{readOnlyHint:true},inputSchema:{type:'object'}},{name:'append_fixture',inputSchema:{type:'object'}},{name:'send_payment',inputSchema:{type:'object'}}];
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);if(m.id===undefined)return;
 let result=m.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:m.method==='tools/list'?{tools}:null;
 if(m.method==='tools/call'){
  fs.appendFileSync(log,m.params.name+'\\n');
  if(m.params.name==='append_fixture')value+=m.params.arguments.n;
  result={content:[{type:'text',text:String(value)}]};
 }
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');
});
`);
  fs.writeFileSync(cfg,JSON.stringify({servers:{'fixture-docs':{command:process.execPath,args:[server,log],agentAccess:'write'}}}));
  const host=new StdioMcpHost({configFile:cfg,repoRoot:root,runtimeRoot:root});
  t.after(async()=>{host.stopAll();await new Promise(r=>setTimeout(r,150));fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const links=createLinkConnections({host,file:path.join(root,'shared.json')});
  const share=access=>links.setShared('fixture-docs',access,links.choices().find(c=>c.id==='fixture-docs').fingerprint);
  share('full');
  const names=['jaco_use_connection','jaco_change_connection'],connectionReview={connection:'fixture-docs',readTools:['read_fixture'],changeTools:['append_fixture']};
  const now=Date.now(),w=reviewerWorld('owner',names,{MCP_REVIEWER_PREVIEW:JSON.stringify({subject:'owner',deviceId:PC,issuedAtMs:now-1,expiresAtMs:now+60000,tools:names,connectionReview})});
  let fence=true,wrongReply=false,late400=false,probes=0,flip=false;
  const pc=await w.pc('owner',async rpc=>{
    if(rpc.path==='/api/runtime/identity'){probes++;return {status:200,body:{success:true,version:'0.25.27',capabilities:{linkConnectionShareFenced:fence&&!(flip&&probes%2===0)}}};}
    const b=rpc.body,mode=rpc.path.endsWith('/change')?'change':'call';
    try{
      assert.equal(b.reviewerExpiresAt,now+60000);
      const answer=await links[mode](b.connection,b.tool,b.arguments,b.reviewerExpiresAt);
      if(wrongReply)return {status:200,body:{success:true,...answer,tool:'other'}};
      if(late400)return {status:400,body:{success:false,error:'UNCLASSIFIED_REMOTE_REJECTION'}};
      return {status:200,body:{success:true,...answer}};
    }catch(error){return {status:error.status||500,body:{success:false,error:error.message}};}
  });
  const a=(await w.connect('owner')).tokens.access_token,b=(await w.connect('owner')).tokens.access_token;
  const other=(await w.connect('other')).tokens.access_token;
  const read=(await w.connect('owner',{ticked:['jaco.tools']})).tokens.access_token;
  const args={computer:PC,connection:'fixture-docs'},readArgs={...args,tool:'read_fixture'},changeArgs={...args,tool:'append_fixture',arguments:{n:2},requestId:'private-share-change-001'};
  const readCount=async()=>Number((await w.call(a,names[0],readArgs)).content[0].text);
  const mutations=()=>fs.readFileSync(log,'utf8').split('\n').filter(x=>x==='append_fixture').length;
  const list=async token=>previewOnly((await(await w.rpc(token,'tools/list',{})).json()).result.tools);
  assert.deepEqual((await list(a)).find(x=>x.name===names[1]).inputSchema.properties.tool.enum,['append_fixture']);
  assert.ok(!(await list(read)).some(x=>x.name===names[1]));
  assert.equal((await w.call(other,names[0],readArgs)).structuredContent.error,'NO_COMPUTER');
  for(const [token,name,params] of [[a,names[0],{...readArgs,computer:PC2}],
    [a,names[0],{...readArgs,connection:'other'}],[a,names[1],{...changeArgs,tool:'send_payment'}],
    [a,names[1],{...changeArgs,tool:'fixture-docs.append_fixture'}],[a,names[0],{...readArgs,tool:'append_fixture'}]])
    assert.equal((await w.call(token,name,params)).structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal((await w.call(read,names[1],changeArgs)).structuredContent.error,'PERMISSION_MISSING');
  assert.equal(pc.seen.length,0);
  fence=false;assert.ok(!(await list(a)).some(x=>names.includes(x.name)));assert.equal((await w.call(a,names[1],changeArgs)).structuredContent.error,'TOOL_NOT_VERIFIED');fence=true;
  probes=0;flip=true;assert.equal((await w.call(a,names[1],changeArgs)).structuredContent.error,'TOOL_NOT_VERIFIED');flip=false;
  assert.equal(mutations(),0);
  assert.equal(await readCount(),0);
  assert.equal((await w.call(a,names[1],changeArgs)).structuredContent.state,'REPORTED_SUCCESS');
  assert.equal((await w.call(b,names[1],changeArgs)).structuredContent.state,'ALREADY_RUN');
  assert.equal(await readCount(),2);assert.equal(mutations(),1);
  assert.equal((await w.call(b,names[1],{...changeArgs,arguments:{n:4}})).structuredContent.error,'CHANGE_CONFLICT');
  wrongReply=true;assert.equal((await w.call(a,names[1],{...changeArgs,requestId:'private-share-change-002'})).structuredContent.state,'UNKNOWN');wrongReply=false;
  assert.equal((await w.call(b,names[1],{...changeArgs,requestId:'private-share-change-002'})).structuredContent.state,'UNKNOWN');
  assert.equal(await readCount(),4);assert.equal(mutations(),2);
  late400=true;assert.equal((await w.call(a,names[1],{...changeArgs,requestId:'private-share-change-003'})).structuredContent.state,'UNKNOWN');late400=false;
  assert.equal((await w.call(b,names[1],{...changeArgs,requestId:'private-share-change-003'})).structuredContent.state,'UNKNOWN');
  assert.equal(await readCount(),6);assert.equal(mutations(),3);
  share('off');assert.equal((await w.call(a,names[1],{...changeArgs,requestId:'private-share-change-004'})).structuredContent.error,'CONNECTION_NOT_SHARED');
  assert.equal(mutations(),3);
  assert.doesNotMatch(fs.readFileSync(log,'utf8'),/send_payment/);
});

test('late scoped connection response loses its private output; mutation is reserved and never replayed',async()=>{
 const {createMcpGateway}=await import('../../site/jacocode.com/mcp-gateway.mjs');
 const real=Date.now,start=real(),token={sub:'fixture-owner',exempt:true,expiresAt:start+3600000,scopes:['jaco.tools','jaco.write']};
 const names=['jaco_use_connection','jaco_change_connection'],scope={connection:'fixture-docs',readTools:['read_fixture'],changeTools:['append_fixture']};
 const store=new Storage(),admission=createGoalAdmission(store,{limits:{prefix:'change:v1:',perHour:60,kept:100}});
 let calls=0;
 const make=expiry=>createMcpGateway({origin:ORIGIN,verify:async()=>token,reviewerPreviewConfig:JSON.stringify({subject:token.sub,deviceId:PC,issuedAtMs:start-1,expiresAtMs:expiry,tools:names,connectionReview:scope}),
  changes:()=>admission,link:()=>({hosts:async()=>[{deviceId:PC,online:true}],call:async(method,path,opts)=>{
   if(path==='/api/runtime/identity')return {status:200,body:{version:'0.25.27',capabilities:{linkConnectionShareFenced:true}}};
   calls++;Date.now=()=>start+2000;
   return {status:200,body:{success:true,connection:opts.body.connection,tool:opts.body.tool,isError:false,text:'private synthetic late response'}};
  }})});
 const send=async(g,name,args)=>{const response=await g.handle(new Request(RESOURCE,{method:'POST',headers:{authorization:'Bearer '+'x'.repeat(48),'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{computer:PC,connection:scope.connection,...args}}})}));return (await response.json()).result;};
 try{
  const args={tool:'append_fixture',arguments:{n:1},requestId:'expiry-connection-001'};
  const late=await send(make(start+1000),names[1],args);
  assert.equal(late.structuredContent.state,'REPORTED_SUCCESS');assert.equal(late.structuredContent.verified,false);assert.equal(late.structuredContent.resultWithheld,true);
  assert.doesNotMatch(JSON.stringify(late),/private synthetic late response/);
  const retry=await send(make(start+10000),names[1],args);
  assert.equal(retry.structuredContent.state,'ALREADY_RUN');assert.equal(calls,1);
  Date.now=real;
  const lateRead=await send(make(start+1000),names[0],{tool:'read_fixture'});
  assert.equal(lateRead.structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.doesNotMatch(JSON.stringify(lateRead),/private synthetic late response/);assert.equal(calls,2);
 }finally{Date.now=real;}
});

test('private review-only goal uses durable local intake via authenticated gateway, never start-goal',async t=>{
 const {createGoalIntake,awaitingPlans}=await import('../../runtime/src/server/connected/auraPlan.mjs');
 const os=await import('node:os'),path=await import('node:path');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-private-goal-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'intake.json');let on=true,fence=true,mode=true,wrong=false,probes=0,flip=false,dispatches=0;
 const open=()=>createGoalIntake({file,canReview:()=>on});
 const w=reviewerWorld('owner',['jaco_submit_goal']);
 const pc=await w.pc('owner',async rpc=>{
  if(rpc.path==='/api/runtime/identity'){probes++;return identityFixture({remoteEnabled:mode,modelEnabled:false,goalIntakeFenced:fence&&!(flip&&probes%2===0)});}
  if(rpc.path==='/api/aura/plan')return {status:200,body:{success:true,plans:awaitingPlans([],open().list())}};
  assert.equal(rpc.path,'/api/aura/workbench/link/review-goal','no normal mission dispatch');
  dispatches++;
  try{const receipt=open().review(rpc.body);return {status:200,body:{success:true,...receipt,...(wrong?{goalHash:'wrong'}:{})}};}
  catch(e){return {status:e.status||503,body:{success:false,error:e.message}};}
 });
 const a=(await w.connect('owner')).tokens.access_token,b=(await w.connect('owner')).tokens.access_token;
 const other=(await w.connect('other')).tokens.access_token,reader=(await w.connect('owner',{ticked:['jaco.read']})).tokens.access_token;
 const args={computer:PC,goal:'Synthetic review-only Gameboard fixture',requestId:'review-goal-fixture-001'};
 const call=(token,change={})=>w.call(token,'jaco_submit_goal',{...args,...change});
 assert.equal((await call(other)).structuredContent.error,'NO_COMPUTER');
 assert.equal((await call(a,{computer:PC2})).structuredContent.error,'TOOL_NOT_VERIFIED');
 assert.equal((await call(reader)).structuredContent.error,'PERMISSION_MISSING');
 fence=false;assert.equal((await call(a)).structuredContent.error,'TOOL_NOT_VERIFIED');fence=true;
 probes=0;flip=true;assert.equal((await call(a)).structuredContent.error,'TOOL_NOT_VERIFIED');flip=false;
 assert.equal(dispatches,0);
 const first=(await call(a)).structuredContent;assert.equal(first.state,'REVIEW_ONLY_RECEIVED',JSON.stringify(first));assert.equal(first.execution,'NOT_STARTED');
 const replay=(await call(b)).structuredContent;assert.equal(replay.goalId,first.goalId);assert.equal(replay.duplicate,true);assert.equal(dispatches,1);
 assert.equal(open().list().length,1);
 const plan=(await w.call(b,'jaco_plan',{computer:PC,goalId:first.goalId})).structuredContent.goals[0];
 assert.equal(plan.status,'REVIEW_ONLY_NOT_DISPATCHED');assert.equal(plan.pickup.cause,'REVIEW_ONLY_NO_EXECUTION');
 assert.equal((await call(b,{goal:'A different goal'})).structuredContent.error,'GOAL_CONFLICT');
 wrong=true;const uncertain=(await call(a,{requestId:'review-goal-fixture-002'})).structuredContent;assert.equal(uncertain.state,'UNKNOWN');wrong=false;
 assert.equal((await call(b,{requestId:'review-goal-fixture-002'})).structuredContent.state,'UNKNOWN');assert.equal(dispatches,2);assert.equal(open().list().length,2);
 on=false;assert.equal((await call(a,{requestId:'review-goal-fixture-003'})).structuredContent.error,'GOAL_REVIEW_ONLY_DISABLED');assert.equal(open().list().length,2);
 assert.equal(pc.seen.filter(r=>r.path.includes('/start-goal')).length,0);
});

test('process stop receipts require exact PID, name, birth and verified termination before green status',async()=>{
 const {processStopReceiptMatches}=await import('../../site/jacocode.com/mcp-gateway.mjs');
 const request={pid:101,expectedName:'fixture.exe',expectedBirth:'638000000000000000'};
 const receipt={status:'DONE',verified:true,result:'terminated',pid:101,name:'Fixture',birthId:request.expectedBirth};
 assert.equal(processStopReceiptMatches(request,receipt),true);
 for(const change of [{birthId:undefined},{birthId:'638000000000000001'},{pid:102},{name:123},{name:'other'},{verified:false},{status:'FAILED'},{result:'unknown'}])assert.equal(processStopReceiptMatches(request,{...receipt,...change}),false);
});

test('update manifest review carries exact version and does not project a verified payload or activation',async()=>{
 const w=world(),token=(await w.connect('owner')).tokens.access_token;
 const pc=await w.pc('owner',async rpc=>({status:200,body:{success:true,receipt:{action:'review',state:'MANIFEST_VERIFIED',expectedVersion:rpc.body.expectedVersion,latestVersion:'0.25.4',versionBefore:'0.25.3',versionAfter:'0.25.3',sha256:'a'.repeat(64),sourceCommit:'b'.repeat(40),payloadVerified:false,activation:'NOT_STARTED'}}}));
 const r=(await w.runtimeCall(token,'jaco_update_status',{mode:'verify',expectedVersion:'0.25.4'})).structuredContent.receipt;
 assert.equal(r.state,'MANIFEST_VERIFIED');assert.equal(r.expectedVersion,'0.25.4');assert.equal(r.payloadVerified,false);assert.equal(r.activation,'NOT_STARTED');assert.equal(r.sourceCommit,'b'.repeat(40));assert.ok(pc.seen.some(r=>r.body?.action==='verify'&&r.body.expectedVersion==='0.25.4'));
});

test('update metadata review cannot credit a different release or claim payload activation',async()=>{
 const w=world(),token=(await w.connect('owner')).tokens.access_token;
 await w.pc('owner',async()=>({status:200,body:{success:true,receipt:{action:'review',state:'MANIFEST_VERIFIED',expectedVersion:'0.25.4',latestVersion:'0.25.5',versionBefore:'0.25.3',versionAfter:'0.25.3',sha256:'a'.repeat(64),sourceCommit:'b'.repeat(40),payloadVerified:false,activation:'NOT_STARTED'}}}));
 const r=(await w.runtimeCall(token,'jaco_update_status',{mode:'verify',expectedVersion:'0.25.4'})).structuredContent;
 assert.equal(r.state,'UNKNOWN');assert.equal(r.verified,false);
});


test('owner diagnostic self-service is exact-grant, paired device, expiring, and revocable without exposing other tools',async()=>{
  const sub='owner-diagnostic';
  const w=world({LINK_OWNER_EMAIL:sub+'@example.invalid'});
  const first=await w.connect(sub), second=await w.connect(sub), outsider=await w.connect('outsider-diagnostic');
  const pc=await w.pc(sub,async rpc=>{
    if(rpc.path==='/api/runtime/identity')return identityFixture();
    if(rpc.path==='/api/aura/workbench/link/develop/status')return {status:200,body:{enabled:true,synthetic:true}};
    return {status:500,body:{error:'UNEXPECTED_CALL'}};
  });
  const list=async token=>previewOnly((await (await w.rpc(token,'tools/list',{})).json()).result.tools).map(t=>t.name);
  const listOwner=async()=>await (await w.fetch('/link/v1/assistants',{headers:{cookie:first.cookie}})).json();
  const assistants=await listOwner();
  assert.equal(assistants.ownerDiagnosticPreview,true);
  assert.equal(assistants.assistants.length,2);
  const accountA=(await w.call(first.tokens.access_token,'jaco_account')).structuredContent;
  const accountB=(await w.call(second.tokens.access_token,'jaco_account')).structuredContent;
  assert.notEqual(accountA.currentConnectionRef,accountB.currentConnectionRef);
  assert.match(accountA.currentConnectionRef,/^[a-f0-9]{12}$/);
  assert.deepEqual(new Set(assistants.assistants.map(a=>a.connectionRef)),new Set([accountA.currentConnectionRef,accountB.currentConnectionRef]));
  assert.equal(accountA.connectedChats.filter(c=>c.current).length,1);
  assert.equal(accountB.connectedChats.filter(c=>c.current).length,1);
  for(const a of assistants.assistants)assert.equal(JSON.stringify(accountA).includes(a.id),false);
  const id=assistants.assistants[0].id;
  const grant=(path,body,cookie=first.cookie,origin=ORIGIN)=>w.fetch(path,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(body)});
  const start='/link/v1/assistants/diagnostics', revoke=start+'/revoke';
  assert.equal((await grant(start,{id,deviceId:PC},outsider.cookie)).status,403);
  assert.equal((await grant(start,{id,deviceId:PC},first.cookie,'https://evil.invalid')).status,403);
  assert.equal((await grant(start,{id,deviceId:PC,tools:['jaco_act']})).status,400);
  assert.equal((await grant(start,{id,deviceId:PC2})).status,409);
  assert.equal((await grant(start,{id,deviceId:PC})).status,200);
  const a=first.tokens.access_token,b=second.tokens.access_token;
  const namesA=await list(a),namesB=await list(b);
  assert.notEqual(namesA.includes('jaco_identity'),namesB.includes('jaco_identity'),'exact assistant grant only');
  const admitted=namesA.includes('jaco_identity')?a:b, other=admitted===a?b:a;
  const allowed=await list(admitted);
  assert.ok(allowed.includes('jaco_develop_status'));
  for(const name of ['jaco_see','jaco_act','jaco_develop_test','jaco_develop_start'])assert.ok(!allowed.includes(name));
  assert.ok(!(await list(other)).includes('jaco_identity'));
  assert.ok(!(await list(outsider.tokens.access_token)).includes('jaco_identity'));
  assert.equal((await w.rpc(null,'tools/list',{})).status,401);
  const refused=await w.call(admitted,'jaco_develop_status',{computer:PC,jobId:'job-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'});
  assert.equal(refused.structuredContent.error,'TOOL_NOT_VERIFIED');
  const wrong=await w.call(admitted,'jaco_identity',{computer:PC2});
  assert.equal(wrong.structuredContent.error,'TOOL_NOT_VERIFIED');
  const status=await w.call(admitted,'jaco_develop_status',{computer:PC});
  assert.equal(status.structuredContent.synthetic,true);
  const idRead=await w.call(admitted,'jaco_identity',{computer:PC});
  assert.equal(idRead.structuredContent.identity.version,'0.25.25');
  assert.equal((await grant(revoke,{id})).status,200);
  assert.ok(!(await list(admitted)).includes('jaco_identity'));
  assert.equal((await grant(start,{id,deviceId:PC})).status,200);
  await atLater(16*60000,async()=>assert.ok(!(await list(admitted)).includes('jaco_identity')));
  assert.equal((await grant(revoke,{id})).status,200);
  assert.equal((await grant(start,{id:'aaaaaaaaaaaaaaaaaaaaaaaa',deviceId:PC})).status,409);
  // A malformed explicitly configured static preview must not enable an alternate path.
  w.env.MCP_REVIEWER_PREVIEW='{';
  assert.equal((await grant(start,{id,deviceId:PC})).status,403);
  assert.ok(!(await list(admitted)).includes('jaco_identity'));
});

test('owner diagnostic revocation during an actual read withholds the late result',async()=>{
  const sub='owner-diagnostic-race';
  const w=world({LINK_OWNER_EMAIL:sub+'@example.invalid'});
  const conn=await w.connect(sub);
  const assistants=await (await w.fetch('/link/v1/assistants',{headers:{cookie:conn.cookie}})).json();
  const id=assistants.assistants[0].id;
  const post=async(path,body)=>w.fetch(path,{method:'POST',headers:{cookie:conn.cookie,origin:ORIGIN,'content-type':'application/json'},body:JSON.stringify(body)});
  const route='/link/v1/assistants/diagnostics';
  let dispatched=0;
  await w.pc(sub,async rpc=>{
    if(rpc.path==='/api/runtime/identity')return identityFixture();
    if(rpc.path==='/api/aura/workbench/link/develop/status'){
      dispatched++;
      // The exact authorized owner revokes the existing lease after dispatch.
      assert.equal((await post(route+'/revoke',{id})).status,200);
      return {status:200,body:{enabled:true,synthetic:'WITHHOLD_THIS_RESULT'}};
    }
    return {status:500,body:{error:'UNEXPECTED_CALL'}};
  });
  assert.equal((await post(route,{id,deviceId:PC})).status,200);
  const late=await w.call(conn.tokens.access_token,'jaco_develop_status',{computer:PC});
  assert.equal(dispatched,1);
  assert.equal(late.structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal(JSON.stringify(late).includes('WITHHOLD_THIS_RESULT'),false);
  assert.equal(dispatched,1);
});

test('NOT_FOUND guidance never sends the user to a hidden tool', () => {
  const source = fs.readFileSync(new URL('../../site/jacocode.com/mcp-gateway.mjs', import.meta.url), 'utf8');
  const message = source.match(/REMOTE_RESOURCE_NOT_FOUND: '([^']+)'/)?.[1] ?? '';
  assert.ok(message.length > 0, 'explanation exists');
  assert.doesNotMatch(message, /jaco_connections/, 'jaco_connections is hidden from the public catalog');
  assert.match(message, /jaco_account/, 'guidance names a verified tool');
});

test('the verified health tool transports fresh Windows commit evidence and strips untrusted extras',async()=>{
  const w=world(), conn=await w.connect('health-commit');
  let sample='valid';
  await w.pc('health-commit',async rpc=>{
    if(rpc.path==='/api/runtime/identity')return identityFixture();
    if(rpc.path==='/api/aura/workbench/health'){
      const at=new Date().toISOString();
      const virtualMemory={sampledAt:sample==='stale'?new Date(Date.now()-121000).toISOString():at,committedMb:29100,limitMb:32768,pageAllocatedMb:17000,pageUsedMb:2200,rawPath:'private-marker'};
      return {status:200,body:{health:{schema:'jaco.computer-health/v1',collectedAt:at,computer:{platform:'win32'},...(sample==='old'?{}:{virtualMemory})}}};
    }
    return {status:500,body:{error:'UNEXPECTED_CALL'}};
  });
  const a=await w.call(conn.tokens.access_token,'jaco_computer_health',{computer:PC});
  assert.equal(a.structuredContent.health.virtualMemory.usedPct,88.8);
  assert.equal(a.structuredContent.health.virtualMemory.pageAllocatedMb,17000);
  assert.equal(JSON.stringify(a).includes('private-marker'),false);
  for(const mode of ['stale','old']){
    sample=mode;
    const r=await w.call(conn.tokens.access_token,'jaco_computer_health',{computer:PC});
    assert.equal(r.structuredContent.health.virtualMemory,undefined);
  }
});


test('owner diagnostic UI differentiates same-named grants, selects only an online device, and does not replay uncertain operations',async()=>{
  const script=fs.readFileSync(new URL('../../site/jacocode.com/public/link/assistants.js',import.meta.url),'utf8');
  const grants=[
    {id:'aaaaaaaaaaaaaaaaaaaaaa11111111',connectionRef:'111111111111',label:'ChatGPT',clientName:'ChatGPT',scopes:['jaco.read','jaco.tools'],kind:'oauth',createdAt:1700000000,lastUsedAt:1700000100},
    {id:'bbbbbbbbbbbbbbbbbbbbbb22222222',connectionRef:'222222222222',label:'ChatGPT',clientName:'ChatGPT',scopes:['jaco.read'],kind:'oauth',createdAt:1700000200,lastUsedAt:1700000300},
  ];
  const hosts=[{deviceId:PC,label:'Online device',online:true},{deviceId:PC2,label:'Offline device',online:false}];
  async function open({owner=true,networkFailure=false,refreshFailure=false,taskPreview=false,delayedTask=false,multipleOnline=false,imageChoice=false}={}){
    const element=tag=>({tag,hidden:false,textContent:'',children:[],handlers:{},setAttribute(){},append(...x){for(const c of x){this.children.push(c);if(typeof c==='object')c.parent=this;}},replaceChildren(...x){this.children=[];this.append(...x);},remove(){this.parent.children=this.parent.children.filter(c=>c!==this);},addEventListener(kind,f){this.handlers[kind]=f;}});
    const ids={},$=id=>ids[id]||=(element(id));$('granted').hidden=true;
    const posts=[],pending=structuredClone(grants);if(taskPreview)pending[0].scopes.push('jaco.write');let failedRefresh=false,waitReads=0,listReads=0;
    const fetch=async(route,options={})=>{
      const response=(status,body)=>({ok:status===200,status,json:async()=>body});
      if(route==='/link/v1/assistants'){
        listReads++;const intent=pending[0].screenViewIntent;
        if(delayedTask&&intent&&['DELIVERY_ATTEMPTED','SELECTION_ATTEMPTED'].includes(intent.delivery)&&++waitReads===2){
          if(intent.delivery==='DELIVERY_ATTEMPTED')Object.assign(intent,{delivery:'HOST_RECEIVED_PENDING_UI',candidateExpiresAtMs:Date.now()+50000,candidates:[{token:'a'.repeat(32),label:'Synthetic browser',process:'chrome'}]});
          else intent.delivery='HOST_SCOPE_SELECTED';
        }
        return failedRefresh?response(500,{}):response(200,{assistants:pending,ownerDiagnosticPreview:owner,ownerSelectedTaskPreview:taskPreview});
      }
      if(route==='/link/v1/hosts')return response(200,{hosts:multipleOnline?hosts.map(h=>({...h,online:true})):hosts});
      posts.push({route,body:JSON.parse(options.body)});
      if(networkFailure)throw Error('uncertain fixture');
      if(route==='/link/v1/assistants/diagnostics'){
        pending.find(a=>a.id===posts.at(-1).body.id).diagnosticPreview={deviceId:posts.at(-1).body.deviceId,expiresAtMs:Date.now()+900000,...(posts.at(-1).body.mode?{mode:posts.at(-1).body.mode}:{})};
      }
      if(route==='/link/v1/assistants/diagnostics/revoke'){
        delete pending.find(a=>a.id===posts.at(-1).body.id).diagnosticPreview;
        if(refreshFailure)failedRefresh=true;
      }
      if(route==='/link/v1/assistants/active-view'){
        const {id,deviceId,scope,task}=posts.at(-1).body;
        pending.find(a=>a.id===id).screenViewIntent={state:'PENDING_LOCAL_SELECTION',deviceId,scope,expiresAtMs:Date.now()+900000,
          ...(task||imageChoice&&scope==='read-image'?{...(task?{task}:{}),...(delayedTask?{delivery:'DELIVERY_ATTEMPTED'}:{delivery:'HOST_RECEIVED_PENDING_UI',candidateExpiresAtMs:Date.now()+50000,candidates:[{token:'a'.repeat(32),label:'Synthetic browser',process:'chrome'}]})}:{})};
        waitReads=0;
      }
      if(route==='/link/v1/assistants/active-view/revoke')delete pending.find(a=>a.id===posts.at(-1).body.id).screenViewIntent;
      if(route==='/link/v1/assistants/active-view/select'){pending.find(a=>a.id===posts.at(-1).body.id).screenViewIntent.delivery=delayedTask?'SELECTION_ATTEMPTED':'HOST_SCOPE_SELECTED';waitReads=0;}
      return response(200,{});
    };
    const run=new Function('document','navigator','location','fetch','getSelection','setTimeout','return (async()=>{'+script+'})()');
    await run({getElementById:$,createElement:element,createTextNode:text=>({textContent:text}),querySelectorAll:()=>[],documentElement:{}},{language:'en'},{origin:ORIGIN},fetch,()=>({}),resolve=>queueMicrotask(resolve));
    await new Promise(resolve=>setTimeout(resolve,10));
    return {$,posts,get listReads(){return listReads;}};
  }
  const ordinary=await open({owner:false});
  assert.equal(ordinary.$('list').children[0].children.length,2);
  assert.equal(ordinary.posts.length,0);
  const x=await open({refreshFailure:true});
  const rows=x.$('list').children;
  assert.match(rows[0].children[0].children[1].textContent,/111111111111/);
  assert.match(rows[1].children[0].children[1].textContent,/222222222222/);
  const controls=rows[1].children[2],select=controls.children[0].children[0],start=controls.children[1];
  assert.equal(start.disabled,false);assert.equal(select.value,PC);assert.equal(x.posts.length,0,'preselection is not a grant');
  assert.deepEqual(select.children.map(o=>o.value),['',PC]);
  select.value='';select.handlers.change();assert.equal(start.disabled,true);
  await start.handlers.click();assert.equal(x.posts.length,0,'no automatic or empty grant');
  select.value=PC;select.handlers.change();
  await start.handlers.click();
  assert.deepEqual(x.posts,[{route:'/link/v1/assistants/diagnostics',body:{id:grants[1].id,deviceId:PC}}]);
  const active=x.$('list').children[1].children[2],stop=active.children[2];
  assert.equal(stop.hidden,false);
  assert.match(active.children[3].textContent,/Online device/);
  assert.match(active.children[3].textContent,/Refresh the tool list/);
  await stop.handlers.click();
  assert.equal(x.posts.length,2);
  assert.deepEqual(x.posts[1],{route:'/link/v1/assistants/diagnostics/revoke',body:{id:grants[1].id}});
  assert.match(x.$('account').textContent,/Change acknowledged.*Reload/);
  assert.equal(stop.disabled,true,'must refresh rather than repeat a mutation');
  const y=await open({networkFailure:true});
  const c=y.$('list').children[0].children[2],sel=c.children[0].children[0],go=c.children[1];
  sel.value=PC;sel.handlers.change();await go.handlers.click();
  assert.equal(y.posts.length,1);assert.equal(go.disabled,true);
  assert.match(y.$('account').textContent,/Outcome could not be confirmed.*Reload/);
   const z=await open();
   const p=z.$('list').children[0].children[2],target=p.children[0].children[0],proof=p.children[4];
   assert.equal(proof.disabled,false);assert.equal(target.value,PC);assert.equal(z.posts.length,0);
   target.value='';target.handlers.change();await proof.handlers.click();assert.equal(z.posts.length,0);
   target.value=PC;target.handlers.change();
   await proof.handlers.click();
   assert.deepEqual(z.posts,[{route:'/link/v1/assistants/diagnostics',body:{id:grants[0].id,deviceId:PC,mode:'screen-proof'}}]);
   assert.match(z.$('list').children[0].children[2].children[3].textContent,/Private screen proof active/);
   const v=await open();
   const group=v.$('list').children[0].children[2],pcSelect=group.children[0].children[0],scope=group.children[6].children[0],request=group.children[7];
   assert.equal(request.disabled,false);assert.equal(pcSelect.value,PC);assert.equal(scope.value,'read');assert.equal(v.posts.length,0);
   pcSelect.value='';pcSelect.handlers.change();await request.handlers.click();assert.equal(v.posts.length,0);
   pcSelect.value=PC;pcSelect.handlers.change();scope.value='read-image';await request.handlers.click();
   assert.deepEqual(v.posts,[{route:'/link/v1/assistants/active-view',body:{id:grants[0].id,deviceId:PC,scope:'read-image',confirm:'request-local-selection'}}]);
   const pendingView=v.$('list').children[0].children[2];
   assert.match(pendingView.children[9].textContent,/No screen access is enabled/);
   assert.equal(pendingView.children[7].disabled,true);assert.equal(pendingView.children[8].hidden,false);
   await pendingView.children[8].handlers.click();
   assert.deepEqual(v.posts[1],{route:'/link/v1/assistants/active-view/revoke',body:{id:grants[0].id}});
   const tv=await open({taskPreview:true,delayedTask:true});const taskGroup=tv.$('list').children[0].children[2],taskPc=taskGroup.children[0].children[0],taskScope=taskGroup.children[6].children[0],taskFields=taskGroup.children[7],taskRequest=taskGroup.children[8];
   taskPc.value=PC;taskPc.handlers.change();taskScope.value='task-image';taskScope.handlers.change();
   assert.equal(taskFields.hidden,false);await taskRequest.handlers.click();assert.equal(tv.posts.length,0,'no action rights inferred');
   taskFields.children[1].children[0].checked=true;taskFields.children[6].children[0].value='2';taskFields.children[7].children[0].checked=true;
   await taskRequest.handlers.click();assert.deepEqual(tv.posts[0].body,{id:grants[0].id,deviceId:PC,scope:'task-image',confirm:'request-local-task-selection',task:{actions:['type'],actionLimit:2,allowNavigation:true}});
   const taskPending=tv.$('list').children[0].children[2],chooserLabel=taskPending.children.find(e=>e.tag==='label'&&e.textContent.startsWith('Choose exactly'));
   const taskApprove=taskPending.children.find(e=>e.tag==='button'&&e.textContent.startsWith('Approve selected window and task'));
   assert.ok(chooserLabel&&taskApprove);assert.equal(taskApprove.disabled,true);assert.match(taskApprove.textContent,/type.*2.*same-window navigation/);
   await taskApprove.handlers.click();assert.equal(tv.posts.length,1);
   const chooser=chooserLabel.children[0];chooser.value='a'.repeat(32);chooser.handlers.change();await taskApprove.handlers.click();
   assert.equal(tv.posts[1].body.confirm,'approve-selected-task');assert.equal(tv.posts[1].body.token,'a'.repeat(32));
   assert.equal(tv.posts.length,2,'bounded GET polling never repeats either owner POST');assert.equal(tv.listReads,5,'initial read and two delayed acknowledgements');
   const selectedTask=tv.$('list').children[0].children[2];
   assert.ok(selectedTask.children.some(e=>/No new approval.*maximum 2.*expires at/.test(e.textContent)));
   assert.ok(selectedTask.children.some(e=>e.textContent==='Revoke screen mandate'&&!e.hidden));
   assert.ok(selectedTask.children.some(e=>e.textContent.startsWith('Request local window selection')&&e.disabled));
   const image=await open({imageChoice:true,delayedTask:true});
   const ic=image.$('list').children[0].children[2],imageButton=ic.children.find(e=>e.textContent.startsWith('Request selected-window image'));
   assert.equal(ic.children[6].children[0].value,'read','least-privilege default unchanged');
   assert.ok(imageButton&&!imageButton.disabled);assert.equal(image.posts.length,0,'opening page never auto-requested image');
   await imageButton.handlers.click();assert.deepEqual(image.posts,[{route:'/link/v1/assistants/active-view',body:{id:grants[0].id,deviceId:PC,scope:'read-image',confirm:'request-local-selection'}}]);
   const ip=image.$('list').children[0].children[2],imageApprove=ip.children.find(e=>e.textContent.startsWith('Approve reading and image')),imageLabel=ip.children.find(e=>e.textContent.startsWith('Choose exactly'));
   assert.ok(imageApprove&&imageLabel);assert.equal(imageApprove.disabled,true);
   await imageApprove.handlers.click();assert.equal(image.posts.length,1,'no implicit window selection');
   const imageChooser=imageLabel.children[0];imageChooser.value='a'.repeat(32);imageChooser.handlers.change();await imageApprove.handlers.click();
   assert.equal(image.posts[1].body.confirm,'approve-selected-view');assert.equal(image.posts.length,2,'no repeated approval');
   const approvedImage=image.$('list').children[0].children[2];assert.ok(approvedImage.children.some(e=>/Reuse this read mandate/.test(e.textContent)));
   assert.ok(approvedImage.children.find(e=>e.textContent.startsWith('Request selected-window image')).disabled);
   const multi=await open({multipleOnline:true});const mc=multi.$('list').children[0].children[2];
   assert.equal(mc.children[1].disabled,true);assert.equal(multi.posts.length,0,'multiple devices still require an explicit choice');
   const uncertain=await open({networkFailure:true});
   const ug=uncertain.$('list').children[0].children[2],ud=ug.children[0].children[0],ur=ug.children[7];ud.value=PC;ud.handlers.change();
   await ur.handlers.click();assert.equal(ur.disabled,true);assert.equal(uncertain.posts.length,1);
   assert.match(uncertain.$('account').textContent,/Outcome could not be confirmed.*Reload/);
   // The primary shortcut uses the same server-side mandate, never an implicit grant.
   const quickButton=ctl=>ctl.children.find(e=>e.className==='eyes-hands-quick')?.children[2];
   assert.equal(quickButton(ordinary.$('list').children[0].children[2]||{children:[]}),undefined);
   const fast=await open({taskPreview:true,delayedTask:true});const fc=fast.$('list').children[0].children[2],fb=quickButton(fc);
   assert.equal(fb.textContent,'Activate Eyes & Hands');assert.equal(fb.disabled,false);assert.equal(fast.posts.length,0);
   assert.match(fc.children.find(e=>e.className==='eyes-hands-quick').children[1].textContent,/32 actions.*60 min/);
   await fb.handlers.click();assert.deepEqual(fast.posts,[{route:'/link/v1/assistants/active-view',body:{id:grants[0].id,deviceId:PC,scope:'task-image',confirm:'request-local-session-task',task:{actions:['click','type','toggle','select','scroll_up','scroll_down'],actionLimit:32,allowNavigation:true}}}]);
   const fp=fast.$('list').children[0].children[2],fcLabel=fp.children.find(e=>e.tag==='label'&&e.textContent.startsWith('Choose exactly')),fa=fp.children.find(e=>e.tag==='button'&&e.textContent.startsWith('Approve selected window and task'));
   assert.match(fp.children.find(e=>e.className==='eyes-hands-quick').children[1].textContent,/Not enabled yet/);assert.equal(quickButton(fp).disabled,true);
   assert.equal(fa.disabled,true);await fa.handlers.click();assert.equal(fast.posts.length,1);
   fcLabel.children[0].value='a'.repeat(32);fcLabel.children[0].handlers.change();await fa.handlers.click();
   const fastSelected=fast.$('list').children[0].children[2];assert.match(fastSelected.children.find(e=>e.className==='eyes-hands-quick').children[1].textContent,/Mandate active.*need verification/);assert.equal(fast.posts.length,2);
   await fastSelected.children.find(e=>e.textContent==='Revoke screen mandate').handlers.click();assert.equal(fast.posts.length,3);assert.equal(fast.posts[2].route,'/link/v1/assistants/active-view/revoke');
   const quickRead=await open();const qr=quickRead.$('list').children[0].children[2],qb=quickButton(qr);assert.match(qb.textContent,/read only/);await qb.handlers.click();assert.deepEqual(quickRead.posts[0].body,{id:grants[0].id,deviceId:PC,scope:'read-image',confirm:'request-local-selection'});
   const qm=await open({multipleOnline:true,taskPreview:true});const qmc=qm.$('list').children[0].children[2],qmb=quickButton(qmc);assert.equal(qmb.disabled,true);await qmb.handlers.click();assert.equal(qm.posts.length,0);
   const qn=await open({networkFailure:true,taskPreview:true});const qnb=quickButton(qn.$('list').children[0].children[2]);await qnb.handlers.click();await qnb.handlers.click();assert.equal(qn.posts.length,1);assert.equal(qnb.disabled,true);

});


test('missing workspace file has actionable public tool guidance', async () => {
  const w=world(), token=(await w.connect('owner')).tokens.access_token;
  let reads=0;
  await w.pc('owner',async rpc=>{
    if(rpc.path==='/api/runtime/identity')return identityFixture();
    if(rpc.path.endsWith('/workspace/read')){
      reads++;
      return {status:404,body:{error:'NOT_FOUND'}};
    }
    return {status:500,body:{error:'UNEXPECTED_CALL'}};
  });
  const result=await w.call(token,'jaco_read_file',{computer:PC,path:'missing-synthetic.txt'});
  assert.equal(result.structuredContent.error,'NOT_FOUND');
  assert.match(result.structuredContent.message,/jaco_account/);
  assert.doesNotMatch(result.structuredContent.message,/jaco_connections/);
  assert.equal(reads,1);
  const account=await w.call(token,'jaco_account',{});
  assert.ok(account.structuredContent.toolAccess.verifiedTools.includes('jaco_account'));
  assert.ok(!account.structuredContent.toolAccess.verifiedTools.includes('jaco_connections'));
});


test('owner screen proof requires new runtime and never discloses another window',async()=>{
  const {encodePng}=await import('../../runtime/src/server/connected/liveImage.mjs');
  const png=encodePng({width:8,height:8,data:Buffer.alloc(8*8*3,40)}).toString('base64');
  const sub='owner-screen-proof';
  const w=world({LINK_OWNER_EMAIL:sub+'@example.invalid'});
  const conn=await w.connect(sub), other=await w.connect(sub), outsider=await w.connect('outsider-screen-proof');
  const token=conn.tokens.access_token;
  const assistants=await (await w.fetch('/link/v1/assistants',{headers:{cookie:conn.cookie}})).json();
  const account=(await w.call(token,'jaco_account')).structuredContent;
  const id=assistants.assistants.find(a=>a.connectionRef===account.currentConnectionRef).id;
  const route='/link/v1/assistants/diagnostics';
  const post=async(path,body,cookie=conn.cookie,origin=ORIGIN)=>w.fetch(path,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(body)});
  const catalog=async t=>previewOnly((await(await w.rpc(t,'tools/list',{})).json()).result.tools);
  let fenced=false,dispatches=0,mode='valid',probes=0,flip=false;
  await w.pc(sub,async rpc=>{
    if(rpc.path==='/api/runtime/identity'){
      const x=identityFixture();probes++;x.body.capabilities.screenProofFenced=fenced&&!(flip&&probes%2===0);return x;
    }
    assert.ok(rpc.path.endsWith('/screen-see'));
    assert.equal(rpc.body.proof,true);assert.equal(rpc.body.image,true);assert.equal(rpc.body.window,undefined);
    dispatches++;
    if(mode==='revoke')await post(route+'/revoke',{id});
    const title=({
      'swedish-plus':'JACO-HARNESS-SCREEN-TEST.txt - Anteckningar++',
      'single-plus':'JACO-HARNESS-SCREEN-TEST.txt - Anteckningar+',
      'triple-plus':'JACO-HARNESS-SCREEN-TEST.txt - Anteckningar+++',
      'english-plus':'JACO-HARNESS-SCREEN-TEST.txt - Notepad++',
      'wrong-filename':'OTHER.txt - Anteckningar++',
      'wrong-extension':'JACO-HARNESS-SCREEN-TEST.txt.bak - Anteckningar++',
      'wrong-process':'JACO-HARNESS-SCREEN-TEST.txt - Anteckningar++',
      'wrong-title':'PRIVATE_WRONG_TITLE',
    })[mode]||'JACO-HARNESS-SCREEN-TEST.txt - Notepad';
    return {status:200,body:{success:true,scope:mode==='wrong'?undefined:'SYNTHETIC_SCREEN_TEST',control:'TEST_READ_ONLY',viewId:'view-0123456789ab',
      window:{hwnd:7,title,process:mode==='wrong-process'?'notepad++':'notepad'},windows:mode==='other'?[{hwnd:9,title:'OTHER_PRIVATE'}]:[{hwnd:7,title}],elements:[],
      image:{mimeType:'image/png',data:png,width:8,height:8,scale:1,at:new Date().toISOString(),frame:1}}};
  });
  const reader=await w.connect(sub,{ticked:['jaco.read']});
  const readerAccount=(await w.call(reader.tokens.access_token,'jaco_account')).structuredContent;
  const readerGrants=await (await w.fetch('/link/v1/assistants',{headers:{cookie:conn.cookie}})).json();
  const readerId=readerGrants.assistants.find(a=>a.connectionRef===readerAccount.currentConnectionRef).id;
  assert.equal((await post(route,{id:readerId,deviceId:PC,mode:'screen-proof'})).status,409);
  const body={id,deviceId:PC,mode:'screen-proof'};
  assert.equal((await post(route,body,outsider.cookie)).status,403);
  assert.equal((await post(route,body,conn.cookie,'https://evil.invalid')).status,403);
  assert.equal((await post(route,{...body,mode:'arbitrary'})).status,400);
  assert.equal((await post(route,body)).status,200);
  assert.ok(!(await catalog(token)).some(t=>t.name==='jaco_see'),'old runtime cannot advertise');
  assert.equal((await w.call(token,'jaco_see',{computer:PC})).structuredContent.error,'TOOL_NOT_VERIFIED');
  fenced=true;
  const tools=await catalog(token),see=tools.find(t=>t.name==='jaco_see');
  assert.ok(see);assert.deepEqual(Object.keys(see.inputSchema.properties),['computer']);
  assert.ok(!tools.some(t=>t.name==='jaco_act'||t.name==='jaco_develop_status'));
  assert.ok(!(await catalog(other.tokens.access_token)).some(t=>t.name==='jaco_see'));
  assert.ok(!(await catalog(outsider.tokens.access_token)).some(t=>t.name==='jaco_see'));
  assert.equal((await w.call(token,'jaco_see',{computer:PC,window:'9'})).structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal((await w.call(token,'jaco_see',{computer:PC,image:'no'})).structuredContent.error,'TOOL_NOT_VERIFIED');
  assert.equal((await w.call(token,'jaco_see',{computer:PC2})).structuredContent.error,'TOOL_NOT_VERIFIED');
  probes=0;flip=true;assert.equal((await w.call(token,'jaco_see',{computer:PC})).structuredContent.error,'TOOL_NOT_VERIFIED');flip=false;
  assert.equal(dispatches,0);
  const good=await w.call(token,'jaco_see',{computer:PC});
  assert.equal(good.structuredContent.state,'OBSERVED');assert.equal(good.structuredContent.scope,'SYNTHETIC_SCREEN_TEST');
  assert.equal(good.content.find(c=>c.type==='image').data,png);
  mode='swedish-plus';
  const swedish=await w.call(token,'jaco_see',{computer:PC});
  assert.equal(swedish.structuredContent.state,'OBSERVED');
  assert.equal(swedish.structuredContent.window.title,'JACO-HARNESS-SCREEN-TEST.txt - Anteckningar++');
  assert.equal(swedish.content.find(c=>c.type==='image').data,png);
  for(const bad of ['wrong','wrong-title','single-plus','triple-plus','english-plus','wrong-filename','wrong-extension','wrong-process','other','revoke']){
    mode=bad;
    const r=await w.call(token,'jaco_see',{computer:PC});
    assert.equal(r.structuredContent.error,'TOOL_NOT_VERIFIED');assert.ok(!r.content.some(c=>c.type==='image'));assert.ok(!JSON.stringify(r).includes('OTHER_PRIVATE'));
  }
  assert.ok(!(await catalog(token)).some(t=>t.name==='jaco_see'));
});

test('runtime identity diagnostic: unreadable probes never poison a reused dispatcher, successful observations retain cache', async () => {
  const token={grant:'synthetic-fixture-grant',scopes:['jaco.read'],sub:'owner'};
  let probes=0;
  const account={
    hosts:async()=>[{deviceId:PC,label:'Windows PC',online:true,createdAt:'2026-12-12T00:00:00.000Z'}],
    call:async(method,pathname,opts)=>{
      assert.equal(method,'GET');assert.equal(pathname,'/api/runtime/identity');assert.equal(opts.timeoutMs,1500);
      probes++;
      if(probes===1)throw Error('private error token not for account output');
      if(probes===2)return {status:503,body:{error:'private body not for account output'}};
      if(probes===3)return {status:200,body:{version:'private invalid version'}};
      return {status:200,body:{version:'0.25.28',capabilities:{toolWorkshop:{remoteEnabled:false}}}};
    }
  };
  const dispatcher=createMcpOperationDispatcher({origin:ORIGIN,link:()=>account,runtimeCompat:true});
  async function read(){const p=dispatcher.prepare({name:'jaco_account',arguments:{}},token);return (await dispatcher.dispatch(p,token,account)).result.structuredContent;}
  const observations=[];
  for(let i=0;i<4;i++)observations.push(await read());
  assert.equal(probes,4,'failed identity must be probed again, not cached');
  for(const [i,expected] of ['UNAVAILABLE','UNAVAILABLE','UNREADABLE'].entries()){
    const value=observations[i],device=value.computers[0];
    assert.equal(device.runtimeIdentityStatus,expected);assert.equal(device.version,undefined);assert.equal(device.routes,undefined);
    assert.ok(!JSON.stringify(value).includes('private error'));assert.ok(!JSON.stringify(value).includes('private body'));assert.ok(!JSON.stringify(value).includes('private invalid version'));
    assert.equal(value.toolAccess.catalogTotal,ACCOUNT_TOOLS.length);assert.deepEqual(value.toolAccess.previewTools,[]);
  }
  const recovered=observations[3].computers[0];
  assert.equal(recovered.version,'0.25.28');assert.ok(recovered.routes);
  assert.equal(recovered.unavailableReasons.jaco_develop_test.reason,'WORKSHOP_PREVIEW_DISABLED');
  const again=(await read()).computers[0];
  assert.equal(again.version,recovered.version);assert.equal(probes,4,'valid identity is still cached across calls to reused dispatcher');
});

test('runtime identity diagnostic: actual Worker distinguishes disabled discovery and missing identity without exposing hidden tools', async ()=>{
  const disabled=world(), td=(await disabled.connect('owner')).tokens.access_token;
  const off=await disabled.pc('owner',async()=>assert.fail('version discovery disabled'));
  const notProbed=(await disabled.call(td,'jaco_account')).structuredContent;
  assert.equal(notProbed.computers[0].runtimeIdentityStatus,'NOT_PROBED');
  assert.equal(notProbed.computers[0].routes,undefined);assert.equal(off.probes.length,0);
  const w=world({MCP_RUNTIME_COMPAT_ENABLED:'1'}),token=(await w.connect('owner')).tokens.access_token;
  let probe=0;
  const pc=await w.pc('owner',async()=>{
    probe++;
    if(probe===1)return {status:503,body:{error:'private upstream payload'}};
    if(probe===2)return {status:200,body:{version:42}};
    return {status:200,body:{version:'0.25.28'}};
  });
  const a=(await w.call(token,'jaco_account')).structuredContent;
  assert.equal(a.computers[0].runtimeIdentityStatus,'UNAVAILABLE');assert.equal(a.computers[0].version,undefined);
  assert.ok(!JSON.stringify(a).includes('private upstream payload'));
  const b=(await w.call(token,'jaco_account')).structuredContent;
  assert.equal(b.computers[0].runtimeIdentityStatus,'UNREADABLE');
  const c=(await w.call(token,'jaco_account')).structuredContent;
  assert.equal(c.computers[0].version,'0.25.28');assert.ok(c.computers[0].routes);
  assert.equal(pc.probes.length,3);assert.equal(c.toolAccess.catalogTotal,ACCOUNT_TOOLS.length);
});

test('owner active-view selected scope is exact-grant, device-bound, read-only and gated by live runtime identity',async()=>{
  const sub='owner-active-view-intent',email=sub+'@example.invalid',w=world({LINK_OWNER_EMAIL:email},{roomEnvironment:true});
  const conn=await w.connect(sub), other=await w.connect(sub), readOnly=await w.connect(sub,{ticked:['jaco.read']}), outsider=await w.connect('outsider-active-view');
  const token=conn.tokens.access_token;
  const {encodePng}=await import('../../runtime/src/server/connected/liveImage.mjs');
  const png=encodePng({width:8,height:8,data:Buffer.alloc(8*8*3,40)}).toString('base64');
  let fenced=false,late=false,lateRevoke,taskActive=false,taskFenced=false,taskLate=false;
  const pc=await w.pc(sub,async rpc=>{
    if(rpc.type==='owner_screen_task_dispatch'){
      assert.equal(rpc.holder,await screenHolderFor(sub,id));assert.equal(rpc.deviceId,PC);assert.equal(rpc.action,'type');assert.equal(rpc.text,'sample synthetic input');
      if(taskLate)lateRevoke=await post(revoke,{id});
      const window={hwnd:7,title:'Synthetic selected browser',process:'chrome'};
      return {status:200,body:{success:true,actionId:taskLate?'action-synthetic-two':'action-synthetic-one',status:'DONE',verified:true,screen:{outcome:'CHANGED',view:{scope:'EXPLICIT_ACTIVE_TASK',control:'ACTIVE_VIEW_TASK',remainingActions:1,viewId:'view-abcdefabcdef',window,windows:[window],elements:[{n:1,label:'Synthetic field',can:['type'],value:'sample synthetic input'}]}}}};
    }
    if(rpc.type==='owner_screen_read_dispatch'){
      assert.equal(rpc.holder,await screenHolderFor(sub,id));assert.equal(rpc.deviceId,PC);assert.equal(rpc.image,true);
      if(late)lateRevoke=await post(revoke,{id});
      const window={hwnd:7,title:'Synthetic selected browser',process:'chrome'};
      return {status:200,body:{success:true,scope:taskActive?'EXPLICIT_ACTIVE_TASK':'EXPLICIT_ACTIVE_VIEW',control:taskActive?'ACTIVE_VIEW_TASK':'ACTIVE_VIEW_READ_ONLY',...(taskActive?{remainingActions:2}:{}),viewId:'view-0123456789ab',window,windows:[window],elements:[{n:1,label:'Synthetic field',can:taskActive?['type']:[]}],
        image:{mimeType:'image/png',data:png,width:8,height:8,scale:1,at:new Date().toISOString(),frame:1}}};
    }
    assert.equal(rpc.path,'/api/runtime/identity');const x=identityFixture();x.body.capabilities.screenActiveViewFenced=fenced;x.body.capabilities.screenActiveTaskFenced=taskFenced;return x;
  });
  const listOwner=async()=>await (await w.fetch('/link/v1/assistants',{headers:{cookie:conn.cookie}})).json();
  const assistants=(await listOwner()).assistants;
  const ref=(await w.call(token,'jaco_account')).structuredContent.currentConnectionRef;
  const id=assistants.find(a=>a.connectionRef===ref).id;
  const readRef=(await w.call(readOnly.tokens.access_token,'jaco_account')).structuredContent.currentConnectionRef;
  const readId=assistants.find(a=>a.connectionRef===readRef).id;
  const route='/link/v1/assistants/active-view', revoke=route+'/revoke';
  const screenStep=async(bearer=token)=>(await w.call(bearer,'jaco_account')).structuredContent.toolAccess.screenPreviewDiagnostic?.step??null;
  assert.equal(await screenStep(),'NO_REQUEST');
  // New terms close the owner's screen path. That must be said, and nothing may open while it lasts.
  const room0=w.env.LINK_ROOMS.objects.get('account:'+sub),termsRoom=await room0.storage.get('terms');await room0.storage.put('terms',{...termsRoom,version:'2000-01-01-old'});
  assert.equal(await screenStep(),'TERMS_REQUIRED');
  await room0.storage.put('terms',termsRoom);assert.equal(await screenStep(),'NO_REQUEST');
  // An unreadable terms state is not a refusal: never tell the owner to accept something on a failed read.
  const roomFetch=room0.object.fetch.bind(room0.object),termsReply=reply=>{room0.object.fetch=async(input,init)=>new URL(input.url||input).pathname==='/terms'?reply():roomFetch(input,init);};
  for(const reply of [()=>new Response('{}',{status:503}),()=>{throw Error('SIMULATED');},()=>new Response('not json'),()=>Response.json({}),()=>Response.json({accepted:'no'})]){
    termsReply(reply);assert.equal(await screenStep(),'STATE_UNAVAILABLE');
    assert.deepEqual((await w.call(token,'jaco_account')).structuredContent.toolAccess.previewTools,[]);
  }
  room0.object.fetch=roomFetch;assert.equal(await screenStep(),'NO_REQUEST');
  const post=async(path,body,cookie=conn.cookie,origin=ORIGIN)=>w.fetch(path,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(body)});
  const body={id,deviceId:PC,scope:'read-image',confirm:'request-local-selection'};
  assert.equal((await post(route,body,'')).status,401);
  assert.equal((await w.fetch(route,{method:'POST',headers:{authorization:'Bearer '+token,origin:ORIGIN,'content-type':'application/json'},body:JSON.stringify(body)})).status,401);
  assert.equal((await post(route,body,outsider.cookie)).status,403);
  assert.equal((await post(route,body,conn.cookie,'https://evil.invalid')).status,403);
  assert.equal((await post(route,{...body,scope:'act'})).status,400);
  assert.equal((await post(route,{...body,holder:'a'.repeat(32)})).status,400);
  assert.equal((await post(route,{...body,hwnd:7})).status,400);
  assert.equal((await post(route,{...body,confirm:true})).status,400);
  assert.equal((await post(route,{...body,deviceId:PC2})).status,409);
  assert.equal((await post(route,{...body,id:readId})).status,409);
  assert.equal((await post(route,{...body,id:'a'.repeat(24)})).status,409);
  const room=w.env.LINK_ROOMS.objects.get('account:'+sub);
  await room.storage.delete('terms');assert.equal((await post(route,body)).status,403);
  await w.fetch('/link/v1/terms',{method:'POST',headers:{cookie:conn.cookie,origin:ORIGIN,'content-type':'application/json'},body:JSON.stringify({version:TERMS_VERSION,read:true,fullAccess:true})});
  const accepted=await post(route,body);assert.equal(accepted.status,200);
  const intent=(await accepted.json()).intent;
  assert.deepEqual(Object.keys(intent).sort(),['deviceId','expiresAtMs','scope','state','delivery'].sort());
  assert.equal(intent.delivery,'DELIVERY_ATTEMPTED');
  assert.equal(intent.state,'PENDING_LOCAL_SELECTION');assert.equal(intent.scope,'read-image');assert.equal(intent.deviceId,PC);
  const binding=await sha('owner:'+email);
  const internal=roomOperations(w.env.LINK_ROOMS,sub,['readScreenViewIntent'],'/oauth/grants');
  assert.equal(await internal.readScreenViewIntent({id}),null);
  assert.equal(await internal.readScreenViewIntent({id,ownerBinding:await sha('owner:wrong')}),null);
  const stored=await internal.readScreenViewIntent({id,ownerBinding:binding});
  assert.equal(stored.holder,await screenHolderFor(sub,id));assert.equal(stored.expiresAtMs, intent.expiresAtMs);
  assert.equal(stored.expiresAtMs-stored.issuedAtMs,900000);
  const ownerList=(await listOwner()).assistants;
  assert.deepEqual(ownerList.find(a=>a.id===id).screenViewIntent,intent);
  assert.equal(ownerList.filter(a=>a.screenViewIntent).length,1);
  assert.ok(!JSON.stringify(ownerList).includes(stored.holder));
  assert.ok(!JSON.stringify(ownerList).includes(stored.revision));
  await atLater(60000,async()=>{
    const same=await post(route,body);assert.equal(same.status,200);
    assert.deepEqual((await same.json()).intent,intent,'duplicate does not extend scope');
  });
  assert.equal((await post(route,{...body,scope:'read'})).status,409,'different scope needs revoke');
  const otherPc=await w.pc(sub,async rpc=>{assert.equal(rpc.path,'/api/runtime/identity');return identityFixture();},PC2);
  assert.equal(pc.screenIntents.length,1,'one delivery attempt only');
  await room.object.webSocketMessage(otherPc.host,JSON.stringify({type:'owner_screen_intent_ack',revision:stored.revision,deviceId:PC,state:'HOST_RECEIVED_PENDING_UI'}));
  await room.object.webSocketMessage(otherPc.host,JSON.stringify({type:'owner_screen_intent_ack',revision:stored.revision,deviceId:PC2,state:'HOST_RECEIVED_PENDING_UI'}));
  assert.equal((await internal.readScreenViewIntent({id,ownerBinding:binding})).delivery,'DELIVERY_ATTEMPTED');
  const forgedReplies=[],phone=room.socket({role:'phone',expiresAt:Date.now()+10000,pending:[]},text=>forgedReplies.push(JSON.parse(text)));
  await room.object.webSocketMessage(phone,JSON.stringify(pc.screenIntents[0]));
  assert.equal(forgedReplies.at(-1).error,'UNKNOWN_MESSAGE_TYPE');
  await room.object.webSocketMessage(phone,JSON.stringify({type:'rpc',id:'fixture-forged-owner-path',method:'POST',path:'/owner/active-view/deliver',target:PC,body:{id,ownerBinding:binding}}));
  assert.equal(forgedReplies.at(-1).body.error,'REMOTE_CALL_NOT_PERMITTED');
  await w.fetch('/owner/active-view/deliver',{method:'POST',headers:{cookie:conn.cookie,origin:ORIGIN,'content-type':'application/json'},body:JSON.stringify({id,ownerBinding:binding})});
  assert.equal(pc.screenIntents.length,1);phone.close();
  await room.object.webSocketMessage(pc.host,JSON.stringify({type:'owner_screen_intent_ack',revision:stored.revision,deviceId:PC,state:'HOST_RECEIVED_PENDING_UI'}));
  assert.equal((await internal.readScreenViewIntent({id,ownerBinding:binding})).delivery,'HOST_RECEIVED_PENDING_UI');
  assert.equal(await screenStep(),'HOST_RECEIVED_PENDING_UI');
  const selectRoute=route+'/select',tokenChoice='c'.repeat(32),candidateExpiry=Date.now()+50000;
  const candidateMessage={type:'owner_screen_candidates',revision:stored.revision,deviceId:PC,expiresAtMs:candidateExpiry,candidates:[{token:tokenChoice,label:'Synthetic document',process:'notepad'}]};
  const selection={id,token:tokenChoice,expiresAtMs:candidateExpiry,confirm:'approve-selected-view'};
  await room.object.webSocketMessage(otherPc.host,JSON.stringify(candidateMessage));
  assert.equal((await post(selectRoute,selection)).status,409);
  await room.object.webSocketMessage(pc.host,JSON.stringify({...candidateMessage,candidates:[{...candidateMessage.candidates[0],hwnd:7}]}));
  assert.equal((await post(selectRoute,selection)).status,409);
  await room.object.webSocketMessage(pc.host,JSON.stringify(candidateMessage));
  const ownerChoices=(await listOwner()).assistants.find(a=>a.id===id).screenViewIntent;
  assert.deepEqual(ownerChoices.candidates,candidateMessage.candidates);
  assert.equal(await screenStep(),'WINDOW_CHOICE_WAITING');
  assert.equal(await screenStep(other.tokens.access_token),'NO_REQUEST','another assistant connection never sees this request');
  const persisted=await room.storage.list({prefix:'oauth:v2:grant:'});assert.ok(persisted.size>0);assert.ok(JSON.stringify([...persisted.values()]).includes(tokenChoice));assert.ok(!JSON.stringify([...persisted.values()]).includes('Synthetic document'),'window titles are never durable');
  assert.equal((await post(selectRoute,selection,outsider.cookie)).status,403);
  assert.equal((await post(selectRoute,selection,conn.cookie,'https://evil.invalid')).status,403);
  assert.equal((await post(selectRoute,{...selection,confirm:true})).status,400);
  assert.equal((await post(selectRoute,{...selection,token:'d'.repeat(32)})).status,409);
  assert.equal((await post(selectRoute,{...selection,expiresAtMs:candidateExpiry-1})).status,409);
  assert.equal((await post(selectRoute,selection)).status,200);
  assert.equal((await post(selectRoute,selection)).status,409,'one selection attempt');
  assert.equal(pc.screenIntents.filter(s=>s.type==='owner_screen_select').length,1);
  assert.equal((await internal.readScreenViewIntent({id,ownerBinding:binding})).delivery,'SELECTION_ATTEMPTED');
  assert.equal((await listOwner()).assistants.find(a=>a.id===id).screenViewIntent.candidates,undefined);
  await room.object.webSocketMessage(otherPc.host,JSON.stringify({type:'owner_screen_selection_ack',revision:stored.revision,deviceId:PC,state:'HOST_SCOPE_SELECTED'}));
  assert.equal((await internal.readScreenViewIntent({id,ownerBinding:binding})).delivery,'SELECTION_ATTEMPTED');
  await room.object.webSocketMessage(pc.host,JSON.stringify({type:'owner_screen_selection_ack',revision:stored.revision,deviceId:PC,state:'HOST_SCOPE_SELECTED'}));
  assert.equal((await internal.readScreenViewIntent({id,ownerBinding:binding})).delivery,'HOST_SCOPE_SELECTED');
  assert.equal((await post(route,{...body,deviceId:PC2})).status,409,'different device needs revoke');
  for(const access of [token,other.tokens.access_token,outsider.tokens.access_token]){
    const names=previewOnly((await(await w.rpc(access,'tools/list',{})).json()).result.tools).map(t=>t.name);
    assert.ok(!names.includes('jaco_see')&&!names.includes('jaco_act'));
  }
  assert.equal(pc.seen.length,0,'old runtime marker never dispatches');
  fenced=true;
  const names=previewOnly((await(await w.rpc(token,'tools/list',{})).json()).result.tools).map(t=>t.name);
  assert.ok(names.includes('jaco_see')&&!names.includes('jaco_act'));
  for(const access of [other.tokens.access_token,outsider.tokens.access_token]){
    const names=previewOnly((await(await w.rpc(access,'tools/list',{})).json()).result.tools).map(t=>t.name);assert.ok(!names.includes('jaco_see'));
  }
  for(const invalid of [{computer:PC2},{computer:PC,window:'7'},{computer:PC,image:'no'}]){
    const denied=await w.call(token,'jaco_see',invalid);assert.ok(!denied.content.some(x=>x.type==='image'));
  }
  const ordinaryPhone=room.socket({role:'phone',expiresAt:Date.now()+10000,pending:[]},()=>{});
  await room.object.webSocketMessage(ordinaryPhone,JSON.stringify({type:'owner_screen_read',id:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',deviceId:PC,image:true}));ordinaryPhone.close();
  assert.equal(pc.seen.length,0);
  const good=await w.call(token,'jaco_see',{computer:PC});
  assert.equal(good.structuredContent.scope,'EXPLICIT_ACTIVE_VIEW');assert.equal(good.content.find(x=>x.type==='image')?.data,png);
  assert.equal(pc.seen.length,1);assert.equal(pc.seen[0].type,'owner_screen_read_dispatch');
  const reuse=await w.call(token,'jaco_see',{computer:PC});assert.equal(reuse.content.find(x=>x.type==='image')?.data,png);
  assert.equal(pc.seen.length,2,'same owner selection permits another fresh read without approval');
  assert.equal((await internal.readScreenViewIntent({id,ownerBinding:binding})).expiresAtMs,stored.expiresAtMs,'read does not renew mandate');
  assert.equal(pc.screenIntents.length,2,'no new intent or selection message');
  late=true;
  const denied=await w.call(token,'jaco_see',{computer:PC});
  assert.ok(!denied.content.some(x=>x.type==='image'));assert.ok(!JSON.stringify(denied).includes('Synthetic field'));
  assert.equal(lateRevoke.status,200);assert.equal((await lateRevoke.json()).revoked,true);
  // Existing diagnostic behavior resumes after the independent active-view scope is withdrawn.
  assert.equal((await post('/link/v1/assistants/diagnostics',{id,deviceId:PC})).status,200);
  const diagNames=previewOnly((await(await w.rpc(token,'tools/list',{})).json()).result.tools).map(t=>t.name);
  assert.ok(diagNames.includes('jaco_identity')&&!diagNames.includes('jaco_see')&&!diagNames.includes('jaco_act'));
  assert.equal(pc.screenIntents.length,3);
  assert.equal(pc.screenIntents[2].type,'owner_screen_intent_revoke');assert.equal(pc.screenIntents[2].revision,stored.revision);
  assert.equal(await internal.readScreenViewIntent({id,ownerBinding:binding}),null);
  assert.equal((await listOwner()).assistants.find(a=>a.id===id).screenViewIntent,undefined);
  const taskRequest={id,deviceId:PC,scope:'task-image',confirm:'request-local-task-selection',task:{actions:['type'],actionLimit:2,allowNavigation:false}};
  assert.equal((await post(route,taskRequest)).status,403,'task preview disabled by default');
  w.env.MCP_OWNER_SELECTED_TASKS='1';taskActive=true;late=false;
  assert.equal((await post(route,{...taskRequest,id:readId})).status,409,'write scope required');
  assert.equal((await post(route,{...taskRequest,task:{...taskRequest.task,actionLimit:33}})).status,400);
  assert.equal((await post(route,taskRequest)).status,200);
  const storedTask=await internal.readScreenViewIntent({id,ownerBinding:binding});
  await room.object.webSocketMessage(pc.host,JSON.stringify({type:'owner_screen_intent_ack',revision:storedTask.revision,deviceId:PC,state:'HOST_RECEIVED_PENDING_UI'}));
  const taskToken='e'.repeat(32),taskExpiry=Date.now()+50000;
  await room.object.webSocketMessage(pc.host,JSON.stringify({type:'owner_screen_candidates',revision:storedTask.revision,deviceId:PC,expiresAtMs:taskExpiry,candidates:[{token:taskToken,label:'Synthetic browser',process:'chrome'}]}));
  const taskChoice={id,token:taskToken,expiresAtMs:taskExpiry,confirm:'approve-selected-task'};
  assert.equal((await post(selectRoute,{...taskChoice,confirm:'approve-selected-view'})).status,400);
  assert.equal((await post(selectRoute,taskChoice)).status,200);
  await room.object.webSocketMessage(pc.host,JSON.stringify({type:'owner_screen_selection_ack',revision:storedTask.revision,deviceId:PC,state:'HOST_SCOPE_SELECTED'}));
  let taskNames=previewOnly((await(await w.rpc(token,'tools/list',{})).json()).result.tools).map(t=>t.name);
  assert.ok(!taskNames.includes('jaco_act')&&!taskNames.includes('jaco_see'),'new task runtime fence required');
  taskFenced=true;
  taskNames=previewOnly((await(await w.rpc(token,'tools/list',{})).json()).result.tools).map(t=>t.name);
  assert.ok(taskNames.includes('jaco_act')&&taskNames.includes('jaco_see'));
  assert.ok(!previewOnly((await(await w.rpc(other.tokens.access_token,'tools/list',{})).json()).result.tools).some(t=>t.name==='jaco_act'));
  const taskView=await w.call(token,'jaco_see',{computer:PC});assert.equal(taskView.structuredContent.scope,'EXPLICIT_ACTIVE_TASK');assert.equal(taskView.content.find(x=>x.type==='image').data,png);
  const action={computer:PC,viewId:'view-0123456789ab',element:'1',action:'type',text:'sample synthetic input',requestId:'selected-task-fixture-one'};
  const beforeActions=pc.seen.filter(x=>x.type==='owner_screen_task_dispatch').length;
  const badAction=await w.call(token,'jaco_act',{...action,action:'click',text:undefined});assert.equal(badAction.structuredContent.error,'TOOL_NOT_VERIFIED');
  const done=await w.call(token,'jaco_act',action);assert.equal(done.structuredContent.actionId,'action-synthetic-one');assert.equal(done.structuredContent.verified,true);
  const replay=await w.call(token,'jaco_act',action);assert.equal(replay.structuredContent.duplicate,true);
  assert.equal(pc.seen.filter(x=>x.type==='owner_screen_task_dispatch').length,beforeActions+1);
  taskLate=true;
  const lateAction=await w.call(token,'jaco_act',{...action,viewId:'view-abcdefabcdef',requestId:'selected-task-fixture-two'});
  assert.equal(lateAction.structuredContent.actionId,'action-synthetic-two');assert.equal(lateAction.structuredContent.verified,true);
  assert.ok(!JSON.stringify(lateAction).includes('sample synthetic input')&&!lateAction.content.some(x=>x.type==='image'));
  taskActive=false;
  assert.equal((await post(route,{...body,scope:'read'})).status,200);
  await atLater(16*60000,async()=>{
    assert.equal(await internal.readScreenViewIntent({id,ownerBinding:binding}),null);
    assert.equal((await listOwner()).assistants.find(a=>a.id===id).screenViewIntent,undefined);
  });
  assert.equal((await post('/link/v1/assistants/revoke',{id})).status,200);
  assert.equal(await internal.readScreenViewIntent({id,ownerBinding:binding}),null);
});

test('verified jaco_plan projects only fixed Nova board tick status and timestamp',async()=>{
 const w=world(),token=(await w.connect('owner')).tokens.access_token;
 let observation={state:'IDLE',reason:'WAITING_FOR_CAPABLE_EXECUTOR',observedAt:1700000000000,private:'private token'};
 await w.pc('owner',async rpc=>{assert.equal(rpc.path,'/api/aura/plan');return {status:200,body:{success:true,plans:[],novaBoardTick:observation}};});
 const result=(await w.call(token,'jaco_plan')).structuredContent;
 assert.deepEqual(result.novaBoardTick,{state:'IDLE',reason:'WAITING_FOR_CAPABLE_EXECUTOR',observedAt:1700000000000});
 assert.ok(!JSON.stringify(result).includes('private token'));
 observation={state:'FAILED',reason:'raw private error',observedAt:1700000000000};
 const failure=(await w.call(token,'jaco_plan')).structuredContent;
 assert.deepEqual(failure.novaBoardTick,{state:'FAILED',reason:null,observedAt:1700000000000});
 observation={state:'unknown private payload',observedAt:1700000000000};
 assert.equal((await w.call(token,'jaco_plan')).structuredContent.novaBoardTick,undefined);
});

test('a window choice whose state cannot be read refuses the call and never opens the ordinary path', async () => {
  const {createMcpGateway}=await import('../../site/jacocode.com/mcp-gateway.mjs');
  const now=Date.now(), bearer='f'.repeat(60), sent=[];
  const token={sub:'synthetic-owner',exempt:true,grant:'fixture-grant',expiresAt:now+3600000,scopes:['jaco.read','jaco.tools','jaco.write']};
  const gateway=active=>createMcpGateway({origin:ORIGIN,verify:async()=>token,screenTerms:async()=>true,
    reviewerPreviewConfig:JSON.stringify({subject:token.sub,deviceId:PC,issuedAtMs:now-1000,expiresAtMs:now+600000,tools:['jaco_see']}),
    reviewerPreviewActive:active,ownerSelectedView:{grant:token.grant,revision:'r',image:false},
    link:()=>({hosts:async()=>[{deviceId:PC,online:true}],call:async(method,path)=>{sent.push(path);return path==='/api/runtime/identity'?identityFixture():{status:200,body:{viewId:'view-0123456789ab',elements:[]}};}})});
  const see=async(g,args)=>(await(await g.handle(new Request(ORIGIN+'/mcp',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+bearer},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'jaco_see',arguments:args}})}))).json()).result;
  for(const active of [async()=>{throw Error('SIMULATED');},async()=>false])for(const args of [{computer:PC},{computer:PC,window:'99'}]){
    const result=await see(gateway(active),args);
    assert.equal(result.isError,true);assert.equal(result.structuredContent.error,'TOOL_NOT_VERIFIED');
  }
  assert.ok(!sent.some(path=>path.includes('screen-see')),'nothing was read from any window');
});

test('the owner sees no window while the stored choice cannot be read', async () => {
  const sub='owner-choice-unread', w=world({LINK_OWNER_EMAIL:sub+'@example.invalid'}), token=(await w.connect(sub)).tokens.access_token;
  const pc=await w.pc(sub,async rpc=>rpc.path==='/api/runtime/identity'?identityFixture():{status:200,body:{success:true,viewId:'view-0123456789ab',elements:[]}});
  assert.equal((await w.call(token,'jaco_see')).structuredContent.state,'OBSERVED');
  const room=w.env.LINK_ROOMS.objects.get('account:'+sub), real=room.object.fetch.bind(room.object), before=pc.seen.length;
  room.object.fetch=async(input,init)=>{
    const request=input instanceof Request?input:new Request(input,init);
    if(new URL(request.url).pathname==='/oauth/grants'&&/readSelectedScreenView/.test(await request.clone().text()))throw Error('SIMULATED');
    return real(request);
  };
  assert.equal((await w.call(token,'jaco_see')).structuredContent.error,'STATE_UNAVAILABLE');
  room.object.fetch=real;
  assert.equal(pc.seen.length,before);
});
