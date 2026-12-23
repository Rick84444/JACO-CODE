// Google sign-in for jacocode.com: OAuth code flow with PKCE, state and nonce in a short-lived sealed cookie,
// and the session as one HMAC-signed HttpOnly cookie. Nothing is stored server side.
const enc = new TextEncoder();
const dec = new TextDecoder();
const DEFAULT_ORIGIN = 'https://jacocode.com';
const SESSION_DAYS = 30;

const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const random = n => b64u(crypto.getRandomValues(new Uint8Array(n)));
const hmacKey = secret => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

async function seal(obj, secret) {
  const body = b64u(enc.encode(JSON.stringify(obj)));
  return `${body}.${b64u(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body)))}`;
}

async function unseal(token, secret) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  try {
    if (!await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64u(sig), enc.encode(body))) return null;
    const obj = JSON.parse(dec.decode(fromB64u(body)));
    return obj.exp && obj.exp < Date.now() / 1e3 ? null : obj;
  } catch {
    return null;
  }
}

// Browser session is the tenant identity for JACO Link; no new account table.
export async function verifySiteSession(request, secret, includeExpiry=false) {
  if (!secret) return null;
  const session = await unseal(cookieValue(request, 'jaco_session'), secret);
  if (!session?.sub || typeof session.sub !== 'string' || !Number.isFinite(session.exp) ||
      session.exp <= Math.floor(Date.now()/1000)) return null;
  return { sub: session.sub, email: session.email || '', name: session.name || '', ...(includeExpiry?{expiresAt:session.exp*1000}:{}) };
}

// Return only to known JACO Link pages. Never reflect an arbitrary target from OAuth state.
export function safeAuthReturn(value, nativeOAuth=false) {
  if(nativeOAuth&&value==='/oauth/authorize?resume=1')return value;
  if (typeof value !== 'string' || value.length > 450 || !value.startsWith('/') || value.startsWith('//')) return '/';
  try {
    const url = new URL(value, 'https://jacocode.com');
    if (url.origin !== 'https://jacocode.com' ||
        !['/link/live.html','/link/install.html','/link/connect.html','/link/remote.html','/link/assistants.html','/link/terms.html','/link/health.html'].includes(url.pathname)) return '/';
    return url.pathname + url.search;
  } catch {return '/';}
}
const cookieValue = (request, name) => (request.headers.get('cookie') || '').split(/;\s*/).map(c => c.split(/=(.*)/s)).find(([k]) => k === name)?.[1] || '';
const cookie = (name, value, { path = '/', maxAge }) => `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const message = (status, text, setCookie) => {
  const res = new Response(`${text}\n\nBack to https://jacocode.com/\n`, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  if (setCookie) res.headers.append('set-cookie', setCookie);
  return res;
};

function idTokenClaims(idToken) {
  try { return JSON.parse(dec.decode(fromB64u(String(idToken).split('.')[1]))); } catch { return null; }
}

// Render customer sign-in additionally verifies the ID-token signature against
// Google's fixed HTTPS JWK endpoint. Never accept a token-supplied key URL.
export async function verifyGoogleIdToken(idToken,fetchImpl=fetch){
  try{
    if(typeof idToken!=='string'||idToken.length>16384)return null;
    const parts=idToken.split('.');
    if(parts.length!==3||parts.some(x=>!x||!/^[A-Za-z0-9_-]+$/.test(x)))return null;
    const header=JSON.parse(dec.decode(fromB64u(parts[0])));
    if(header.alg!=='RS256'||typeof header.kid!=='string'||header.kid.length>128||header.jku||header.jwk||header.x5u)return null;
    const response=await fetchImpl('https://www.googleapis.com/oauth2/v3/certs',{redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!response.ok)return null;
    const keys=(await response.json()).keys;
    if(!Array.isArray(keys)||keys.length>20)return null;
    const jwk=keys.find(k=>k.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));
    if(!jwk)return null;
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,fromB64u(parts[2]),enc.encode(parts[0]+'.'+parts[1])))return null;
    return idTokenClaims(idToken);
  }catch{return null;}
}

export async function handleAuth(request, env, url, fetchImpl = fetch) {
  const origin=env.PUBLIC_ORIGIN||DEFAULT_ORIGIN;
  const redirect=origin+'/auth/google/callback';
  const path = url.pathname;
  if (!path.startsWith('/auth/')) return null;
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SESSION_SECRET) return json({ error: 'login_not_configured' }, 503);
  if (path === '/auth/me') {
    const session = await unseal(cookieValue(request, 'jaco_session'), env.SESSION_SECRET);
    return session ? json({ signedIn: true, email: session.email, name: session.name }) : json({ signedIn: false });
  }
  if (path === '/auth/logout') {
    if (request.method !== 'POST' || request.headers.get('origin') !== origin) return json({ error: 'forbidden' }, 403);
    return new Response(null, { status: 204, headers: { 'set-cookie': cookie('jaco_session', '', { maxAge: 0 }) } });
  }
  if (path === '/auth/google') {
    const state = random(24), nonce = random(24), verifier = random(32);
    const challenge = b64u(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
    const target = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    for (const [k, v] of Object.entries({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code', scope: 'openid email profile', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' })) target.searchParams.set(k, v);
    const sealed = await seal({ state, nonce, verifier, returnTo: safeAuthReturn(url.searchParams.get('next'),env.MCP_OAUTH_NATIVE==='1'||env.MCP_ENABLED==='1'), exp: Math.floor(Date.now() / 1e3) + 600 }, env.SESSION_SECRET);
    return new Response(null, { status: 302, headers: { location: target.toString(), 'set-cookie': cookie('jaco_oauth', sealed, { path: '/auth', maxAge: 600 }) } });
  }
  if (path === '/auth/google/callback') {
    const clear = cookie('jaco_oauth', '', { path: '/auth', maxAge: 0 });
    const pending = await unseal(cookieValue(request, 'jaco_oauth'), env.SESSION_SECRET);
    const q = url.searchParams;
    if (q.get('error')) return message(400, 'Sign-in was cancelled.', clear);
    if (!pending || !q.get('code') || q.get('state') !== pending.state) return message(400, 'The sign-in expired or did not match. Please start again.', clear);
    const token = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: q.get('code'), client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: pending.verifier }),
    });
    if (!token.ok) return message(502, 'Google did not accept the sign-in. Please try again.', clear);
    const idToken=(await token.json()).id_token;
    const claims=env.VERIFY_GOOGLE_ID_TOKEN==='1'?await verifyGoogleIdToken(idToken,fetchImpl):idTokenClaims(idToken);
    const now = Math.floor(Date.now() / 1e3);
    const valid = claims && claims.aud === env.GOOGLE_CLIENT_ID && ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) && claims.exp > now && claims.nonce === pending.nonce && claims.email_verified === true && claims.sub && claims.email;
    if (!valid) return message(400, 'The sign-in could not be verified.', clear);
    const session = await seal({ sub: claims.sub, email: claims.email, name: claims.name || claims.email, exp: now + SESSION_DAYS * 86400 }, env.SESSION_SECRET);
    const requestedReturn = safeAuthReturn(pending.returnTo,env.MCP_OAUTH_NATIVE==='1'||env.MCP_ENABLED==='1');
    // A plain sign-in lands in the JACO deck (Aura, chats, plan), not on the marketing page: in private mode only for the
    // configured, verified owner, otherwise for every account once Link is open to all.
    const owner = typeof env.LINK_OWNER_EMAIL==='string' ? env.LINK_OWNER_EMAIL.trim().toLowerCase() : '';
    const deckOpen = env.LINK_ENABLED==='1' || (env.LINK_ENABLED==='private' && owner && String(claims.email).trim().toLowerCase()===owner);
    const returnTo = requestedReturn==='/' && deckOpen ? '/link/remote.html' : requestedReturn;
    const res = new Response(null, { status: 302, headers: { location: returnTo } });
    res.headers.append('set-cookie', clear);
    res.headers.append('set-cookie', cookie('jaco_session', session, { maxAge: SESSION_DAYS * 86400 }));
    return res;
  }
  return json({ error: 'not_found' }, 404);
}
