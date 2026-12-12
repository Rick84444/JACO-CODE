// The real Worker in workerd (wrangler dev), the real host client and a JACO runtime on this computer, as one path:
// pairing, sign-in, consent, token, MCP tools, revoke. Local only: the Google sign-in is replaced by a session signed
// with a throwaway secret, and nothing is deployed.
//
//   npx wrangler@4 must be available. Run: node tests/cloudflare/account-mcp-gateway.e2e.mjs [http://127.0.0.1:<runtime port>]
// Without a runtime address a small local HTTP fixture answers instead, and the receipt says so.
// KEEP_OPEN=1 leaves the Worker running and prints an authorize address for a manual browser check.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from '../../runtime/node_modules/ws/wrapper.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';

const site = fileURLToPath(new URL('../../site/jacocode.com/', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-mcp-e2e-'));
const port = 20000 + Math.floor(Math.random() * 20000), origin = `http://localhost:${port}`;
const secrets = { SESSION_SECRET: randomBytes(32).toString('hex'), LINK_SIGNING_KEY: randomBytes(32).toString('hex'), GOOGLE_CLIENT_ID: 'local', GOOGLE_CLIENT_SECRET: 'local',
  LINK_ENABLED: 'private', LINK_OWNER_EMAIL: 'owner@example.invalid', MCP_ENABLED: '1', PUBLIC_ORIGIN: origin };
const envFile = path.join(dir, 'worker.env');
fs.writeFileSync(envFile, Object.entries(secrets).map(([k, v]) => `${k}=${v}`).join('\n'));

// The real configuration without the jacocode.com routes: with them wrangler rewrites Host and Origin.
const config = JSON.parse(fs.readFileSync(path.join(site, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
delete config.routes;
config.main = path.join(site, config.main); config.assets.directory = path.join(site, config.assets.directory);
fs.writeFileSync(path.join(dir, 'wrangler.json'), JSON.stringify(config));
const worker = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--config', path.join(dir, 'wrangler.json'), '--port', String(port), '--local', '--persist-to', path.join(dir, 'state'), '--env-file', envFile, '--show-interactive-dev-session=false'],
  { cwd: dir, shell: process.platform === 'win32', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; worker.stdout.on('data', d => { log += d; }); worker.stderr.on('data', d => { log += d; });
const stopWorker = () => new Promise(resolve => {
  if (worker.exitCode !== null) return resolve();
  worker.on('exit', resolve);
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(worker.pid), '/T', '/F'], { stdio: 'ignore' }); else worker.kill('SIGTERM');
  setTimeout(resolve, 8000).unref();
});
const until = async (what, check, ms = 60_000) => { const end = Date.now() + ms; for (;;) { const v = await Promise.resolve().then(check).catch(() => null); if (v) return v; if (Date.now() > end) throw Error('TIMEOUT: ' + what + '\n' + log.slice(-2000)); await new Promise(r => setTimeout(r, 250)); } };
const cookieFor = (sub, email) => { const body = Buffer.from(JSON.stringify({ sub, email, name: 'Local', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'); return 'jaco_session=' + body + '.' + createHmac('sha256', secrets.SESSION_SECRET).update(body).digest('base64url'); };

let local = process.argv[2], fixture, host, browserUsed = false;
try {
  if (!local) {
    fixture = http.createServer((req, res) => {
      const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
        const answers = { '/api/runtime/identity': { success: true, product: 'fixture' }, '/api/aura/plan': { success: true, plans: [] }, '/api/aura/workbench/link/connections': { success: true, connections: [{ connection: 'docs', name: 'Docs', access: 'full' }] },
          '/api/aura/workbench/link/connections/tools': { success: true, connection: body?.connection, tools: [] }, '/api/aura/workbench/link/connections/call': { success: true, text: 'x'.repeat(120_000) }, '/api/aura/workbench/link/connections/change': { success: true, text: 'changed' } };
        res.statusCode = answers[req.url] ? 200 : 404; res.end(JSON.stringify(answers[req.url] || { error: 'NOT_FOUND' }));
      });
    });
    await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
    local = 'http://127.0.0.1:' + fixture.address().port;
  }
  await until('worker', async () => (await fetch(origin + '/health')).ok);
  const owner = cookieFor('100000000000000000001', 'owner@example.invalid'), stranger = cookieFor('100000000000000000002', 'stranger@example.invalid');
  // The host client trusts only jacocode.com, so its requests are sent to the local Worker here.
  const here = url => String(url).replace('https://jacocode.com', origin).replace('wss://jacocode.com', origin.replace('http', 'ws'));
  host = createJacoLinkHost({ file: path.join(dir, 'host.json'), localBaseUrl: local, fetchImpl: (url, init) => fetch(here(url), init), websocketFactory: (url, options) => new WebSocket(here(url), options) });
  const { pairing } = await host.startPairing();
  const claim = await fetch(origin + '/link/v1/claim', { method: 'POST', headers: { cookie: owner, origin, 'content-type': 'application/json' }, body: JSON.stringify({ code: pairing.code }) });
  assert.equal(claim.status, 200, await claim.text());
  await until('host connected', () => host.status().state === 'CONNECTED', 30_000);

  const client = 'https://chatgpt.com/oauth/client.json', redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
  const verifier = randomBytes(32).toString('base64url');
  const challenged = await fetch(origin + '/mcp', { method: 'POST' });
  assert.equal(challenged.status, 401);
  const resource = await (await fetch(/resource_metadata="([^"]+)"/.exec(challenged.headers.get('www-authenticate'))[1])).json();
  const issuer = await (await fetch(resource.authorization_servers[0] + '/.well-known/oauth-authorization-server')).json();
  const authorize = issuer.authorization_endpoint + '?' + new URLSearchParams({ client_id: client, redirect_uri: redirect, response_type: 'code', scope: resource.scopes_supported.join(' '), resource: resource.resource, state: 'local', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
  assert.equal((await fetch(authorize, { redirect: 'manual' })).status, 302);
  assert.equal((await fetch(authorize, { headers: { cookie: stranger } })).status, 403);
  if (process.env.KEEP_OPEN === '1') {
    console.log(JSON.stringify({ origin, authorize, cookie: owner }));
    await new Promise(resolve => process.once('SIGINT', resolve).once('SIGTERM', resolve));
  }
  const html = await (await fetch(authorize, { headers: { cookie: owner } })).text();
  const allowed = await fetch(origin + '/oauth/authorize', { method: 'POST', redirect: 'manual', headers: { cookie: owner, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams([['consent', /name="consent" value="([^"]+)"/.exec(html)[1]], ['decision', 'allow'], ['scope', 'jaco.tools'], ['scope', 'jaco.write']]) });
  const code = new URL(allowed.headers.get('location')).searchParams.get('code');
  const form = fields => fetch(issuer.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: client, resource: resource.resource, ...fields }) });
  const first = await (await form({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier })).json();
  const tokens = await (await form({ grant_type: 'refresh_token', refresh_token: first.refresh_token })).json();
  assert.equal(tokens.scope, 'jaco.read jaco.tools jaco.write');
  const rpc = (method, params) => fetch(resource.resource, { method: 'POST', headers: { authorization: 'Bearer ' + tokens.access_token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const call = async (name, args = {}) => (await (await rpc('tools/call', { name, arguments: args })).json()).result;
  assert.equal((await (await rpc('tools/list')).json()).result.tools.length, 27);
  const account = await call('jaco_account'); assert.equal(account.structuredContent.computers[0].online, true);
  const identity = await call('jaco_identity'); assert.ok(identity.structuredContent.identity.product, JSON.stringify(identity));
  const plan = await call('jaco_plan'), connections = await call('jaco_connections');
  if (fixture) assert.equal((await call('jaco_use_connection', { connection: 'docs', tool: 'search' })).content[0].text.length, 120_000);
  // On a real runtime this runs only when it shares a test connection "docs" with full access and a tool "create".
  const changed = connections.structuredContent.connections?.some(c => c.connection === 'docs' && c.access === 'full');
  if (changed) {
    const change = { connection: 'docs', tool: 'create', requestId: 'change-e2e-1' }, ran = await call('jaco_change_connection', change);
    assert.equal(ran.isError, false); assert.match(ran.content[0].text, /changed|create ran/);
    assert.equal((await call('jaco_change_connection', change)).structuredContent.state, 'ALREADY_RUN');
  }
  // On a real runtime this runs only when it shares the computer itself with full access.
  const computer = connections.structuredContent.connections?.some(c => c.connection === 'shell' && c.access === 'full');
  if (computer) {
    const run = code => call('run_command', { command: `node -e "${code}"`, timeoutSeconds: 90 });
    const quick = await run('console.log(6*7)'); assert.match(quick.content[0].text, /42/);
    const written = await call('write_file', { path: 'from-assistant.txt', content: 'x'.repeat(100_000) }); assert.equal(written.isError, false, JSON.stringify(written).slice(0, 400));
    let long = await run("setTimeout(()=>console.log('finished'),50000)"); assert.equal(long.structuredContent?.state, 'RUNNING', JSON.stringify(long));
    const { job } = long.structuredContent;
    while (long.structuredContent?.state === 'RUNNING') long = await call('jaco_result', { job });
    assert.match(long.content[0].text, /finished/);
    const seesBrowser = !(await call('read_page')).isError;
    if (seesBrowser) {
      const answer = async (name, args) => { const r = await call(name, args); assert.equal(r.isError, false, name + ' ' + JSON.stringify(r).slice(0, 600)); return r.content[0]; };
      await answer('open_page', { url: 'https://example.com/' });
      const { url, nodes } = JSON.parse((await answer('read_page', { view: 'controls' })).text), link = nodes.find(n => n.role === 'link');
      await answer('click', { url, role: link.role, name: link.name });
      assert.notEqual(JSON.parse((await answer('read_page')).text).url, url);
      assert.equal((await answer('screenshot')).type, 'image');
      browserUsed = true;
    }
    const started = JSON.parse((await call('start_process', { command: 'node -i', waitSeconds: 10 })).content[0].text);
    let said = ''; for (let i = 0; i < 5 && !/1764/.test(said); i++) said += JSON.parse((await call('write_process_input', { id: started.id, input: i ? '' : '42*42', waitSeconds: 5 })).content[0].text).output;
    assert.match(said, /1764/);
    assert.equal(JSON.parse((await call('stop_process', { id: started.id })).content[0].text).running, false);
  }
  assert.equal((await call('jaco_submit_goal', { goal: 'Never sent', requestId: 'request-e2e-1' })).structuredContent.error, 'PERMISSION_MISSING');
  const { assistants } = await (await fetch(origin + '/link/v1/assistants', { headers: { cookie: owner } })).json();
  assert.equal((await fetch(origin + '/link/v1/assistants/revoke', { method: 'POST', headers: { cookie: owner, origin, 'content-type': 'application/json' }, body: JSON.stringify({ id: assistants[0].id }) })).status, 200);
  assert.equal((await rpc('ping')).status, 401);
  console.log('E2E_RECEIPT ' + JSON.stringify({ worker: 'workerd, local', runtime: fixture ? 'fixture' : 'real local JACO', googleSignIn: 'not exercised', product: identity.structuredContent.identity.product, version: identity.structuredContent.identity.version || null,
    plan: plan.isError ? plan.structuredContent.error : plan.structuredContent.goals.length + ' goals', connections: connections.isError ? connections.structuredContent.error : connections.structuredContent.connections.map(c => c.connection), changeRunOnce: changed === true, computerControlled: computer === true, browserUsed, strangerDenied: true, refresh: true, revoke: true }));
} finally {
  host?.stop(); fixture?.close();
  await stopWorker();
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) { console.error('Left behind:', dir, error.code); } // a file still held must not hide the result
}
process.exit(0);
