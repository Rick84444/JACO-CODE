// jacocode.com: static assets from ./public with security headers, Google sign-in (auth.mjs), byte ranges for the
// replay video, and robots.txt pointing at the sitemap. Reconstructed from the deployed jaco-site bundle; the only
// behavioural change is the Sitemap line in robots.txt.
import { handleAuth, verifySiteSession } from './auth.mjs';
import { handleLink, handleLinkHostSocket, JacoLinkRoom, JacoLinkPairing } from './link.mjs';
import { privateOwner, privateLinkReady, linkEnabled } from './link-mode.mjs';
import { handleGateway } from './oauth-worker-adapter.mjs';
import { LINK_REMOTE, ROBOTS } from './site-routes.mjs';
// workerd refuses to start when the entry module exports anything but handlers and classes.
export { JacoLinkRoom, JacoLinkPairing };

// The three Lite archives are far larger than Cloudflare's 25 MiB single-asset limit, so they live on a GitHub
// release (tag lite-v<version>) and the site redirects to them. Checksums in latest.json stay authoritative.
const RELEASE_ZIPS = new Map([
  ['/download/jaco-lite.zip', 'jaco-lite'],
  ['/download/jaco-lite-windows.zip', 'jaco-lite-windows'],
  ['/download/jaco-lite-android.zip', 'jaco-lite-android'],
]);
// The Windows Setup is built by the "JACO Windows installer" workflow and published on a GitHub release. The release
// is pinned to a verified published installer; an empty newer release must not break downloads.
const SETUP_EXE = '/download/JACO-Setup.exe';
const SETUP_URL = 'https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.31/JACO-Setup-0.25.31-win-x64.exe';
const LINK_ENTRY = new Set(['/login', '/login/', '/link', '/link/']);
const RELEASES = 'https://github.com/Rick84444/JACO-CODE/releases/download';

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self'",
  "font-src 'self'",
  "connect-src 'self' wss://jacocode.com",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function withHeaders(response, pathname, { noStore = false } = {}) {
  const res = new Response(response.body, response);
  res.headers.set('content-security-policy', CSP);
  res.headers.set('x-content-type-options', 'nosniff');
  res.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  // Only the signed-in remote page may ask for the microphone (voice calls with Aura); speech is turned into text on the phone.
  res.headers.set('permissions-policy', `camera=(), microphone=(${(pathname === LINK_REMOTE || pathname === '/link/remote') ? 'self' : ''}), geolocation=()`);
  if (noStore) {
    res.headers.set('cache-control', 'no-store');
    return res;
  }
  const html = pathname === '/' || pathname === '/agents' || pathname.endsWith('.html');
  if (pathname.startsWith('/download/')) {
    const name = pathname.split('/').pop();
    res.headers.set('content-disposition', `attachment; filename="${name}"`);
    if (name.endsWith('.zip')) res.headers.set('content-type', 'application/zip');
    else if (name.endsWith('.sha256')) res.headers.set('content-type', 'text/plain; charset=utf-8');
    res.headers.set('cache-control', 'public, max-age=300');
    return res;
  }
  if (pathname === '/link/sw.js') { res.headers.set('cache-control', 'no-cache'); return res; }
  res.headers.set('cache-control', html || pathname.endsWith('.json') || pathname.endsWith('.xml') ? 'public, max-age=300' : 'public, max-age=86400');
  return res;
}

export async function withRange(request, response) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (response.status !== 200 || !/^(video|audio)\//.test(response.headers.get('content-type') || '')) return response;
  const body = await response.arrayBuffer();
  const headers = new Headers(response.headers);
  headers.set('accept-ranges', 'bytes');
  if (!range || (!range[1] && !range[2])) {
    headers.set('content-length', String(body.byteLength));
    return new Response(body, { status: 200, headers });
  }
  const size = body.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    headers.set('content-range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set('content-range', `bytes ${start}-${end}/${size}`);
  headers.set('content-length', String(end - start + 1));
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'www.jacocode.com') return Response.redirect('https://jacocode.com' + url.pathname + url.search, 301);
    // Sign-in, grants and MCP for assistants (ChatGPT, Claude, ...). These answers carry their own security headers.
    const gateway = await handleGateway(request, env, url);
    if (gateway) return gateway;
    // JACO Link is a shared multi-tenant service. The Windows PC does not expose
    // a tunnel and never needs the site's session cookie in its outgoing socket.
    if (url.pathname === '/link/ws' && url.searchParams.get('role') === 'host') {
      const response = await handleLinkHostSocket(request, env, url);
      if (response) return response.status === 101 ? response : withHeaders(response, url.pathname, {noStore:true});
    }
    if (url.pathname.startsWith('/link/v1/') || url.pathname === '/link/ws') {
      const response = await handleLink(request, env, url);
      if (response) return response.status === 101 ? response : withHeaders(response, url.pathname, {noStore:true});
    }
    if (url.pathname.startsWith('/auth/')) {
      const res = await handleAuth(request, env, url);
      if (res) return withHeaders(res, url.pathname, { noStore: true });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    // Private mode uses authenticated APIs; redirect the entry page through Google.
    // Both extensionless and .html asset routes must follow the same login flow.
    if (env.LINK_ENABLED==='private' && /^\/link\/(?:remote|connect)(?:\.html)?$/.test(url.pathname)) {
      if(!privateLinkReady(env))return withHeaders(new Response('Link not configured',{status:503}),url.pathname,{noStore:true});
      const session=await verifySiteSession(request,env.SESSION_SECRET);
      const next='/link/'+(url.pathname.includes('connect')?'connect.html':'remote.html')+url.search;
      if(!session)return withHeaders(Response.redirect(new URL('/auth/google?next='+encodeURIComponent(next),url.origin),302),url.pathname,{noStore:true});
      if(String(session.email).trim().toLowerCase()!==privateOwner(env))return withHeaders(new Response('JACO Cloud is in private preview and this Google account does not have access yet.\n\nSign in with another account: '+url.origin+'/auth/google?next='+encodeURIComponent(next)+'\n',{status:403,headers:{'content-type':'text/plain; charset=utf-8'}}),url.pathname,{noStore:true});
    }
    // /cloud is the older customer entry point. Cloudflare only, fail closed: when Link is off or
    // incompletely configured it answers 503 with no Location. There is no Render relay fallback.
    if (url.pathname === '/cloud' || url.pathname === '/cloud/') {
      if (!linkEnabled(env) || !privateLinkReady(env)) return withHeaders(new Response('Link not configured', { status: 503 }), url.pathname, { noStore: true });
      return Response.redirect(url.origin + LINK_REMOTE, 302);
    }
    // One memorable JACO Link sign-in address. remote.html owns the sign-in, pairing and workspace states;
    // it is the same origin the Windows host pairs with by default (JACO_LINK_ORIGIN).
    if (url.pathname === '/connect' || url.pathname === '/connect/') return Response.redirect(url.origin + '/link/assistants.html', 302);
    if (LINK_ENTRY.has(url.pathname)) return Response.redirect(url.origin + LINK_REMOTE, 302);
    if (url.pathname === '/health') return Response.json({ ok: true, service: 'jaco-site' });
    // OpenAI domain verification for the plugin listing: the challenge value lives only in the
    // OPENAI_APPS_CHALLENGE worker variable (keep_vars), never in the repository. Unset means 404.
    if (url.pathname === '/.well-known/openai-apps-challenge') {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET' } });
      const challenge = env.OPENAI_APPS_CHALLENGE;
      if (typeof challenge !== 'string' || challenge === '') return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
      return new Response(challenge, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    }
    if (url.pathname === '/robots.txt') return new Response(ROBOTS, { headers: { 'content-type': 'text/plain' } });
    if (url.pathname.toLowerCase() === SETUP_EXE.toLowerCase()) return Response.redirect(SETUP_URL, 302);
    // Resolve the release version from the deployed manifest; the installers still verify the SHA-256.
    if (RELEASE_ZIPS.has(url.pathname)) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.ok) return withHeaders(await withRange(request, asset), url.pathname);
      const latest = await env.ASSETS.fetch(new URL('/download/latest.json', request.url));
      const version = latest.ok ? String((await latest.json())?.version || '') : '';
      if (!/^\d+\.\d+\.\d+$/.test(version)) return new Response('Download not available', { status: 503 });
      return Response.redirect(`${RELEASES}/lite-v${version}/${RELEASE_ZIPS.get(url.pathname)}-${version}.zip`, 302);
    }
    const response = withHeaders(await withRange(request, await env.ASSETS.fetch(request)), url.pathname);
    if (url.pathname.startsWith('/link/')) {
      response.headers.set('cache-control', 'no-store');
      response.headers.set('referrer-policy', 'no-referrer');
    }
    return response;
  },
};
