// JACO Link SaaS control/transport plane. One account = one isolated Durable Object room.
// PC makes an outbound WebSocket, Android uses the existing jacocode.com Google session.
// Nothing on this cloud worker executes Aura, reads local files, or owns missions.
import { sanitizeHealth } from './computer-health.mjs';
import { verifySiteSession } from './auth.mjs';
import { linkEnabled, privateOwner, privateLinkReady, desktopLinkPreviewEnabled, isOwnerSession } from './link-mode.mjs';
import { handleGatewayRoomRequest } from './oauth-worker-adapter.mjs';
import { createGrantStore } from './oauth-grant-store.mjs';
import { TERMS_VERSION } from './terms.mjs';
import { LINK_PROTOCOL, MAX_MESSAGE_BYTES, validateRemoteCall, validateHostResponse, validateHostProgress, validateHostWork, validateHostScreen, validateAuraCallRequest, negotiateLinkCapabilities, validateOwnerScreenIntentAck, validateOwnerScreenCandidates, validateOwnerScreenSelection, validateOwnerScreenSelectionAck, validateOwnerScreenReadRequest,validateOwnerScreenActionRequest,ownerTaskScope,ownerImageScope } from './link-protocol.mjs';
import { MAX_DEVICES, DEVICE_LIMIT_MESSAGE, billingConfigured, verifyStripeSignature, paidPlanFromEvent, createCheckout, planState, extendPaid } from './billing.mjs';
import { PUSH_KINDS, validateSubscription, sendPush, pushConfigured } from './push.mjs';
import { WAKE_COOLDOWN_MS, WAKE_VERIFY_WINDOW_MS, validateWakeProfile, validateWakeRequest, validateWakeSent, pickHelpers, wakeAdvice } from './wake.mjs';

const enc = new TextEncoder(), dec = new TextDecoder();
const CODE = /^[A-Za-z0-9_-]{18,28}$/;
const MAX_BROWSERS = 8;
const MAX_ASSISTANT_CALLS = 16;
const MAX_PAIR_AGE = 10 * 60 * 1000;
// A paired computer is not logged out by time: it works until the owner revokes it (/link/v1/revoke) or the account
// runs out of calls. The signed ticket still carries an expiry, so it is long rather than absent.
const TOKEN_AGE = 5 * 365 * 86400;
// Free calls per Google account. After them a paid period (billing.mjs), added only by a verified Stripe webhook and
// never by the client, gives unlimited calls.
const FREE_CALLS = 10000;
const ORIGIN = 'https://jacocode.com';
// Production can only run the enrollment pilot in the existing owner-only mode;
// a dashboard switch cannot open it to every Google account by accident.
const accountEnrollmentEnabled = env => env.LINK_ACCOUNT_PAIRING==='1' &&
  ((env.PUBLIC_ORIGIN||ORIGIN)!==ORIGIN || (env.LINK_ENABLED==='private' && Boolean(privateOwner(env))));
const random = n => b64u(crypto.getRandomValues(new Uint8Array(n)));
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
const key = secret => crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
const sha = async text => b64u(await crypto.subtle.digest('SHA-256',enc.encode(text)));
const json = (payload,status=200) => Response.json(payload,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
// Name shown for a computer: the owner's own name, else the computer's real name (hostname), else a generic one.
const cleanName = (x,max) => typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,max) : '';
const displayName = value => value?.customLabel || value?.name || 'Windows PC';
const MACHINE_ID = /^[a-f0-9]{32}$/;
const validCode = x => typeof x === 'string' && CODE.test(x);
const safeJson = async request => {
  if (Number(request.headers.get('content-length')||0)>4096) throw Error('REQUEST_TOO_LARGE');
  const raw = await request.text();
  if(raw.length>4096)throw Error('REQUEST_TOO_LARGE');
  try {return JSON.parse(raw);}catch{throw Error('INVALID_JSON');}
};
async function signTicket(data, secret) {
  const body = b64u(enc.encode(JSON.stringify(data)));
  return body + '.' + b64u(await crypto.subtle.sign('HMAC',await key(secret),enc.encode(body)));
}
async function checkTicket(token, secret) {
  const [body,sig,rest] = String(token||'').split('.');
  if (!body || !sig || rest || body.length>1000) return null;
  try {
    const valid = await crypto.subtle.verify('HMAC',await key(secret),unb64(sig),enc.encode(body));
    if(!valid)return null;
    const claims=JSON.parse(dec.decode(unb64(body)));
    const now=Math.floor(Date.now()/1000);
    return claims?.role==='host' && claims.sub && validCode(claims.did) &&
      claims.aud==='jaco-link' && claims.exp>now && claims.iat<=now ? claims : null;
  } catch {return null;}
}
function pending(env,code) {
  return env.LINK_PAIRINGS.get(env.LINK_PAIRINGS.idFromName('pair:'+code));
}
function room(env,sub) {
  return env.LINK_ROOMS.get(env.LINK_ROOMS.idFromName('account:'+sub));
}
function originOk(request,env) { return request.headers.get('origin')===(env.PUBLIC_ORIGIN||ORIGIN); }
function signedIn(request,env){return verifySiteSession(request,env.SESSION_SECRET,true);}
async function quota(env,identity,limit) {
  const obj = env.LINK_PAIRINGS.get(env.LINK_PAIRINGS.idFromName('quota:'+identity));
  return obj.fetch('https://internal/quota',{method:'POST',body:JSON.stringify({limit})});
}
function socketError(code) {return new Response(code,{status:403});}

export async function handleLink(request,env,url) {
  if (!url.pathname.startsWith('/link/v1/') && url.pathname!=='/link/ws') return null;
  // Explicit release switch: publishing ordinary JACO site assets must never
  // silently activate a customer control plane or incur unexpected DO usage.
  if (!linkEnabled(env)) return json({error:'LINK_NOT_ENABLED'},503);
  if (!privateLinkReady(env) || !env?.LINK_PAIRINGS || !env?.LINK_ROOMS || !env.LINK_SIGNING_KEY ||
      !env.SESSION_SECRET) return json({error:'LINK_NOT_CONFIGURED'},503);
  const route=url.pathname;
  if (route==='/link/v1/start' && request.method==='POST') {
    // A PC does not need an account token until the user approves a single-use code
    // in the logged-in browser. Distinct per-IP quota avoids unchecked allocations.
    const ip=request.headers.get('cf-connecting-ip')||'unidentified';
    const r=await quota(env,'ip:'+await sha(ip),30);
    if (!r.ok)return json({error:'PAIRING_RATE_LIMITED'},429);
    const code=random(18), pollToken=random(32);
    await pending(env,code).fetch('https://internal/start',{
      method:'POST',body:JSON.stringify({hash:await sha(pollToken),until:Date.now()+MAX_PAIR_AGE}),
    });
    return json({protocol:LINK_PROTOCOL,code,pollToken,
      approvalUrl:(env.PUBLIC_ORIGIN||ORIGIN)+'/link/connect.html?code='+encodeURIComponent(code),
      expiresIn:600});
  }
  if (route==='/link/v1/poll' && request.method==='GET') {
    const code=url.searchParams.get('code');
    const token=request.headers.get('authorization')||'';
    if (!validCode(code) || !token.startsWith('Bearer ') || token.length>160)
      return json({error:'PAIRING_CREDENTIALS_REQUIRED'},401);
    return pending(env,code).fetch('https://internal/poll?hash='+encodeURIComponent(await sha(token.slice(7))));
  }
  if (route==='/link/v1/enrollment/attest' && request.method==='POST') {
    if(!accountEnrollmentEnabled(env)||env.LINK_UPGRADE_ATTESTATION!=='1')
      return json({error:'LINK_ROUTE_NOT_FOUND'},404);
    const auth=request.headers.get('authorization')||'';
    const claims=auth.startsWith('Bearer ')&&auth.length<1600
      ? await checkTicket(auth.slice(7),env.LINK_SIGNING_KEY):null;
    if(!claims)return json({error:'DEVICE_TOKEN_INVALID'},401);
    const owner=env.LINK_ENABLED==='private'?privateOwner(env):'';
    if(owner&&claims.pilot!==await sha(owner))return json({error:'LINK_ACCOUNT_NOT_ALLOWED'},403);
    const data=await safeJson(request).catch(()=>null);
    const version=cleanName(data?.version,32), issuedAt=data?.issuedAt, createdAt=Date.now();
    if(!validCode(data?.nonce)||!/^[A-Za-z0-9_-]{43}$/.test(data?.pollHash||'')||
       !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)||
       !Number.isSafeInteger(issuedAt)||issuedAt<createdAt-60_000||issuedAt>createdAt+5_000)
      return json({error:'INVALID_UPGRADE_REQUEST'},400);
    if(!(await quota(env,'upgrade:'+await sha(claims.sub+':'+claims.did),12)).ok)
      return json({error:'PAIRING_RATE_LIMITED'},429);
    const requestId=random(18), until=createdAt+MAX_PAIR_AGE, account=room(env,claims.sub);
    const reservation=await account.fetch('https://internal/enrollment/upgrade-reserve',{
      method:'POST',body:JSON.stringify({deviceId:claims.did,nonce:data.nonce,issuedAt}),
    });
    if(!reservation.ok)return reservation;
    const {name}=await reservation.json();
    const started=await pending(env,requestId).fetch('https://internal/start',{
      method:'POST',body:JSON.stringify({hash:data.pollHash,until,account:claims.sub,previousDevice:claims.did}),
    });
    if(!started.ok)return json({error:'PAIR_START_FAILED'},503);
    const queued=await account.fetch('https://internal/enrollment/pending',{
      method:'POST',body:JSON.stringify({requestId,name,version,createdAt,until,upgrade:true,previousDevice:claims.did}),
    });
    if(!queued.ok)return json({error:'PAIR_QUEUE_UNAVAILABLE'},503);
    return json({requestId,expiresAt:new Date(until).toISOString()},201);
  }
  if (route==='/link/v1/enrollment/poll' && request.method==='POST') {
    if(!accountEnrollmentEnabled(env))return json({error:'LINK_ROUTE_NOT_FOUND'},404);
    const auth=request.headers.get('authorization')||'';
    const body=await safeJson(request).catch(()=>null);
    if(!validCode(body?.requestId)||!/^Bearer [A-Za-z0-9_-]{43}$/.test(auth))
      return json({error:'PAIRING_CREDENTIALS_REQUIRED'},401);
    return pending(env,body.requestId).fetch('https://internal/enrollment/poll',{
      method:'POST',body:JSON.stringify({hash:await sha(auth.slice(7)),allowUpgrade:env.LINK_UPGRADE_ATTESTATION==='1'}),
    });
  }
  if (route==='/link/v1/billing/webhook' && request.method==='POST') {
    // Stripe calls this, not a browser: no cookie, only the signature over the raw body proves the sender.
    if(!billingConfigured(env))return json({error:'BILLING_NOT_CONFIGURED'},503);
    if(Number(request.headers.get('content-length')||0)>65536)return json({error:'REQUEST_TOO_LARGE'},413);
    const raw=await request.text();
    if(raw.length>65536)return json({error:'REQUEST_TOO_LARGE'},413);
    if(!await verifyStripeSignature(raw,request.headers.get('stripe-signature')||'',env.STRIPE_WEBHOOK_SECRET))
      return json({error:'SIGNATURE_INVALID'},400);
    let event;try{event=JSON.parse(raw);}catch{return json({error:'INVALID_JSON'},400);}
    const plan=event.livemode===env.STRIPE_SECRET_KEY.startsWith('sk_live_')?paidPlanFromEvent(event):null;
    if(!plan)return json({received:true,ignored:true});
    return room(env,plan.account).fetch('https://internal/billing-grant',{method:'POST',body:JSON.stringify({sessionId:plan.sessionId})});
  }
  // All other account requests require the *existing Google* site session.
  const session=await signedIn(request,env);
  if (!session?.sub) return json({error:'ACCOUNT_LOGIN_REQUIRED'},401);
  const owner=env.LINK_ENABLED==='private'?privateOwner(env):'';
  if(owner && String(session.email).trim().toLowerCase()!==owner) return json({error:'LINK_ACCOUNT_NOT_ALLOWED'},403);
  if (route==='/link/v1/me' && request.method==='GET')
    return json({signedIn:true,name:session.name||'',email:session.email||'',...(desktopLinkPreviewEnabled(env,session)?{features:{desktopPreview:true}}:{})});
  if (route.startsWith('/link/v1/enrollment/')) {
    if(!accountEnrollmentEnabled(env))return json({error:'LINK_ROUTE_NOT_FOUND'},404);
    const account=room(env,session.sub);
    if(route==='/link/v1/enrollment/pending' && request.method==='GET'){
      const list=await (await account.fetch('https://internal/enrollment/pending')).json();
      return json({pending:(list.pending||[]).filter(row=>!row.upgrade||env.LINK_UPGRADE_ATTESTATION==='1').map(({previousDevice:_source,...visible})=>visible)});
    }
    if(request.method!=='POST')return json({error:'LINK_ROUTE_NOT_FOUND'},404);
    if(!originOk(request,env))return json({error:'ORIGIN_DENIED'},403);
    const data=await safeJson(request).catch(()=>null);
    if(!data)return json({error:'INVALID_JSON'},400);
    if(route==='/link/v1/enrollment/start'){
      const name=cleanName(data.name,80), version=cleanName(data.version,32);
      if(!name||!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(version))
        return json({error:'INVALID_DEVICE_METADATA'},400);
      if(!(await quota(env,'enrollment:'+await sha(session.sub),8)).ok)
        return json({error:'PAIRING_RATE_LIMITED'},429);
      const requestId=random(18), pollToken=random(32), createdAt=Date.now(), until=createdAt+MAX_PAIR_AGE;
      const started=await pending(env,requestId).fetch('https://internal/start',{
        method:'POST',body:JSON.stringify({hash:await sha(pollToken),until,account:session.sub}),
      });
      if(!started.ok)return json({error:'PAIR_START_FAILED'},503);
      const queued=await account.fetch('https://internal/enrollment/pending',{
        method:'POST',body:JSON.stringify({requestId,name,version,createdAt,until}),
      });
      if(!queued.ok)return json({error:'PAIR_QUEUE_UNAVAILABLE'},503);
      return json({requestId,pollToken,expiresAt:new Date(until).toISOString()},201);
    }
    if(route==='/link/v1/enrollment/approve'){
      if(!validCode(data.requestId))return json({error:'PAIR_REQUEST_INVALID'},400);
      if(!(await quota(env,'enrollment-approve:'+await sha(session.sub),30)).ok)
        return json({error:'PAIRING_RATE_LIMITED'},429);
      const terms=await (await account.fetch('https://internal/terms')).json();

      if(!terms.accepted)return json({error:'TERMS_REQUIRED',version:TERMS_VERSION},403);
      const now=Math.floor(Date.now()/1000);
      const listing=await (await account.fetch('https://internal/enrollment/pending')).json();
      const entry=listing.pending?.find(row=>row.requestId===data.requestId);
      const token=await signTicket({aud:'jaco-link',role:'host',sub:session.sub,did:data.requestId,iat:now,exp:now+TOKEN_AGE,
        ...(entry?.upgrade ? {upgradePending:true} : {}),...(owner?{pilot:await sha(owner)}:{})},env.LINK_SIGNING_KEY);
      if(entry?.upgrade){
        if(env.LINK_UPGRADE_ATTESTATION!=='1')return json({error:'LINK_ROUTE_NOT_FOUND'},404);
        const source=await account.fetch('https://internal/enrollment/upgrade-source',{
          method:'POST',body:JSON.stringify({deviceId:entry.previousDevice}),
        });
        if(!source.ok)return source;
      }
      const result=await pending(env,data.requestId).fetch('https://internal/enrollment/approve',{
        method:'POST',body:JSON.stringify({account:session.sub,token,previousDevice:entry?.previousDevice}),
      });
      if(!result.ok)return result;
      await account.fetch('https://internal/enrollment/pending',{
        method:'DELETE',body:JSON.stringify({requestId:data.requestId}),
      });
      return json({success:true});
    }
    return json({error:'LINK_ROUTE_NOT_FOUND'},404);
  }
  if (route==='/link/v1/claim' && request.method==='POST') {
    if (!originOk(request,env)) return json({error:'ORIGIN_DENIED'},403);
    const body=await safeJson(request);
    if(!validCode(body.code))return json({error:'PAIR_CODE_INVALID'},400);
    const r=await quota(env,'account:'+await sha(session.sub),40);
    if(!r.ok)return json({error:'PAIRING_RATE_LIMITED'},429);
    // A computer is only paired after this account has accepted the current terms, including the connection acknowledgement.
    const terms=await (await room(env,session.sub).fetch('https://internal/terms')).json();
    if(!terms.accepted)return json({error:'TERMS_REQUIRED',version:TERMS_VERSION},403);
    // At most MAX_DEVICES computers per account. Computers already paired are never removed by this.
    const {hosts=[]}=await (await room(env,session.sub).fetch('https://internal/hosts')).json();
    if(billingConfigured(env)&&hosts.length>=MAX_DEVICES)return json({error:'DEVICE_LIMIT',message:DEVICE_LIMIT_MESSAGE,maxDevices:MAX_DEVICES},409);
    const now=Math.floor(Date.now()/1000);
    const hostToken=await signTicket({
      aud:'jaco-link',role:'host',sub:session.sub,did:body.code,iat:now,exp:now+TOKEN_AGE,
      ...(owner?{pilot:await sha(owner)}:{}),
    },env.LINK_SIGNING_KEY);
    const result=await pending(env,body.code).fetch('https://internal/claim',{
      method:'POST',body:JSON.stringify({token:hostToken}),
    });
    if(!result.ok)return json({error:'PAIR_CODE_EXPIRED_OR_USED'},409);
    return json({success:true,deviceId:body.code});
  }
  if (route==='/link/v1/terms' && request.method==='GET')
    return room(env,session.sub).fetch('https://internal/terms');
  if (route==='/link/v1/terms' && request.method==='POST') {
    if(!originOk(request,env))return json({error:'ORIGIN_DENIED'},403);
    const body=await safeJson(request);
    return room(env,session.sub).fetch('https://internal/terms',{method:'POST',body:JSON.stringify({
      version:body.version,fullAccess:body.fullAccess===true,read:body.read===true,
    })});
  }
  if (route==='/link/v1/usage' && request.method==='GET')
    return room(env,session.sub).fetch(new Request('https://internal/usage',{
      headers:isOwnerSession(env,session)?{'x-jaco-link-owner-exempt':'1'}:{}}));
  if (route==='/link/v1/billing/checkout' && request.method==='POST') {
    if(!originOk(request,env))return json({error:'ORIGIN_DENIED'},403);
    if(isOwnerSession(env,session))return json({error:'OWNER_PLAN_INCLUDED'},409);
    if(!billingConfigured(env))return json({error:'BILLING_NOT_CONFIGURED'},503);
    const r=await quota(env,'checkout:'+await sha(session.sub),20);
    if(!r.ok)return json({error:'CHECKOUT_RATE_LIMITED'},429);
    const checkout=await createCheckout(env,session.sub,env.PUBLIC_ORIGIN||ORIGIN);
    return checkout?json({url:checkout}):json({error:'CHECKOUT_UNAVAILABLE'},502);
  }
  if (route==='/link/v1/hosts' && request.method==='GET')
    return room(env,session.sub).fetch('https://internal/hosts');
  if (route==='/link/v1/push/key' && request.method==='GET')
    return pushConfigured(env)?json({publicKey:env.LINK_VAPID_PUBLIC}):json({error:'PUSH_NOT_CONFIGURED'},503);
  if (route==='/link/v1/push/subscribe' && request.method==='POST') {
    if(!originOk(request,env))return json({error:'ORIGIN_DENIED'},403);
    if(!pushConfigured(env))return json({error:'PUSH_NOT_CONFIGURED'},503);
    const data=await safeJson(request);
    if(!validateSubscription(data.subscription).ok)return json({error:'PUSH_SUBSCRIPTION_INVALID'},400);
    return room(env,session.sub).fetch('https://internal/push-subscribe',{method:'POST',body:JSON.stringify({subscription:data.subscription})});
  }
  if (route==='/link/v1/push/unsubscribe' && request.method==='POST') {
    if(!originOk(request,env))return json({error:'ORIGIN_DENIED'},403);
    const data=await safeJson(request);
    return room(env,session.sub).fetch('https://internal/push-unsubscribe',{method:'POST',body:JSON.stringify({endpoint:String(data.endpoint||'').slice(0,600)})});
  }
  if (route==='/link/v1/wake' && request.method==='GET')
    return room(env,session.sub).fetch('https://internal/wake-status');
  if (route==='/link/v1/health' && request.method==='GET')
    return room(env,session.sub).fetch('https://internal/health');
  if (route==='/link/v1/calls' && request.method==='GET')
    return room(env,session.sub).fetch('https://internal/calls');
  if (route==='/link/v1/rename' && request.method==='POST') {
    if(!originOk(request,env))return json({error:'ORIGIN_DENIED'},403);
    const data=await safeJson(request);
    if(!validCode(data.deviceId))return json({error:'INVALID_DEVICE'},400);
    return room(env,session.sub).fetch('https://internal/rename',{
      method:'POST',body:JSON.stringify({deviceId:data.deviceId,name:data.name}),
    });
  }
  if (route==='/link/v1/revoke' && request.method==='POST') {
    if(!originOk(request,env))return json({error:'ORIGIN_DENIED'},403);
    const data=await safeJson(request);
    if(!validCode(data.deviceId))return json({error:'INVALID_DEVICE'},400);
    return room(env,session.sub).fetch('https://internal/revoke',{
      method:'POST',body:JSON.stringify({deviceId:data.deviceId}),
    });
  }
  if (route==='/link/ws' && request.headers.get('upgrade')?.toLowerCase()==='websocket') {
    const role=url.searchParams.get('role');
    if (role==='phone') {
      if(!originOk(request,env))return socketError('ORIGIN_DENIED');
      return room(env,session.sub).fetch(new Request('https://internal/ws',{
        headers:{upgrade:'websocket','x-jaco-link-role':'phone','x-jaco-link-session-exp':String(session.expiresAt),...(isOwnerSession(env,session)?{'x-jaco-link-owner-exempt':'1'}:{})},
      }));
    }
  }
  return json({error:'LINK_ROUTE_NOT_FOUND'},404);
}

// Host WebSocket handshake: no browser cookie, only signed device ticket.
// Separate because the PC has no Google session until pairing is completed.
export async function handleLinkHostSocket(request,env,url) {
  if(url.pathname!=='/link/ws' || url.searchParams.get('role')!=='host')return null;
  if(!linkEnabled(env))return json({error:'LINK_NOT_ENABLED'},503);
  if (!privateLinkReady(env) || !env?.LINK_SIGNING_KEY || !env?.LINK_ROOMS)return json({error:'LINK_NOT_CONFIGURED'},503);
  if(request.headers.get('upgrade')?.toLowerCase()!=='websocket')return json({error:'UPGRADE_REQUIRED'},426);
  const auth=request.headers.get('authorization')||'';
  const claims=auth.startsWith('Bearer ') ? await checkTicket(auth.slice(7),env.LINK_SIGNING_KEY):null;
  if(!claims)return json({error:'DEVICE_TOKEN_INVALID'},401);
  const owner=env.LINK_ENABLED==='private'?privateOwner(env):'';
  if(owner && claims.pilot!==await sha(owner))return json({error:'LINK_ACCOUNT_NOT_ALLOWED'},403);
  // Devices behind the same public address are on the same home network. Only a hash is passed on.
  const address=request.headers.get('cf-connecting-ip')||'';
  const net=address?await sha('net:'+address):'';
  return room(env,claims.sub).fetch(new Request('https://internal/ws',{
    headers:{upgrade:'websocket','x-jaco-link-role':'host','x-jaco-link-device':claims.did,'x-jaco-link-token-exp':String(claims.exp),'x-jaco-link-net':net,'x-jaco-link-upgrade-pending':claims.upgradePending===true?'1':'0'},
  }));
}

// Durable pending slot, one per unguessable code. Token is never stored in clear text.
export class JacoLinkPairing {
  constructor(ctx){this.ctx=ctx;}
  async alarm(){
    const state=await this.ctx.storage.get('pair');
    if(state && state.until<=Date.now())await this.ctx.storage.deleteAll();
  }
  async fetch(request) {
    const url=new URL(request.url);
    if(url.pathname==='/quota'){
      const {limit}=await request.json();
      const bucket=Math.floor(Date.now()/3600000);
      const state=await this.ctx.storage.get('quota');
      const used=state?.bucket===bucket?state.used:0;
      if(used>=Math.min(100,Math.max(1,Number(limit)||20)))return json({error:'RATE_LIMIT'},429);
      await this.ctx.storage.put('quota',{bucket,used:used+1});
      return json({ok:true});
    }
    if(url.pathname==='/start' && request.method==='POST') {
      const data=await request.json();
      if(!data.hash || !Number.isFinite(data.until)||data.until>Date.now()+MAX_PAIR_AGE+1000)
        return json({error:'BAD_PAIR'},400);
      if(await this.ctx.storage.get('pair'))return json({error:'DUPLICATE_PAIR'},409);
      await this.ctx.storage.put('pair',{hash:data.hash,until:data.until,token:null,delivered:false,...(data.account?{account:data.account}:{}),...(data.previousDevice?{previousDevice:data.previousDevice}:{})});
      // Pairing attempts are short-lived. Remove stale DO state so unclaimed
      // customer codes do not create permanent storage cost.
      await this.ctx.storage.setAlarm(data.until+60_000);
      return json({ok:true});
    }
    if(['/enrollment/approve','/enrollment/poll'].includes(url.pathname) && request.method==='POST'){
      const data=await request.json();
      return this.ctx.storage.transaction(async tx=>{
        const current=await tx.get('pair');
        if(!current?.account)return json({error:'PAIR_REQUEST_NOT_FOUND'},404);
        if(url.pathname==='/enrollment/approve' && current.account!==data.account)
          return json({error:'PAIR_REQUEST_NOT_FOUND'},404);
        if(url.pathname==='/enrollment/poll'){
          if(current.previousDevice && data.allowUpgrade!==true)return json({error:'LINK_ROUTE_NOT_FOUND'},404);
          const hash=typeof data.hash==='string'?data.hash:'';
          let diff=hash.length^current.hash.length;
          for(let i=0;i<current.hash.length;i++)diff|=(hash.charCodeAt(i)||0)^current.hash.charCodeAt(i);
          if(diff)return json({error:'POLL_UNAUTHORIZED'},401);
        }
        if(current.until<=Date.now())return json({error:'PAIR_EXPIRED'},410);
        if(current.delivered)return json({error:'PAIR_ALREADY_DELIVERED'},410);
        if(url.pathname==='/enrollment/approve'){
          if(current.previousDevice && current.previousDevice!==data.previousDevice)
            return json({error:'UPGRADE_SOURCE_NOT_VERIFIED'},403);
          if(current.token)return json({error:'PAIR_USED'},409);
          if(typeof data.token!=='string'||data.token.length>1500)return json({error:'TOKEN_INVALID'},400);
          await tx.put('pair',{...current,token:data.token});
          return json({ok:true});
        }
        if(!current.token)return json({state:'PENDING'});
        await tx.put('pair',{...current,token:null,delivered:true});
        return json({state:'APPROVED',hostToken:current.token});
      });
    }
    const value=await this.ctx.storage.get('pair');
    if(value?.account)return json({error:'PAIR_REQUEST_NOT_FOUND'},404);
    if(!value || value.until<Date.now())return json({error:'PAIR_EXPIRED'},410);
    if(url.pathname==='/claim' && request.method==='POST') {
      if(value.token || value.delivered)return json({error:'PAIR_USED'},409);
      const {token}=await request.json();
      if(typeof token!=='string'||token.length>1500)return json({error:'TOKEN_INVALID'},400);
      await this.ctx.storage.put('pair',{...value,token});
      return json({ok:true});
    }
    if(url.pathname==='/poll' && request.method==='GET') {
      const proposed=url.searchParams.get('hash')||'';
      let diff=proposed.length===value.hash.length?0:1;
      for(let i=0;i<Math.min(proposed.length,value.hash.length);i++)
        diff|=proposed.charCodeAt(i)^value.hash.charCodeAt(i);
      if(diff)return json({error:'POLL_UNAUTHORIZED'},401);
      if(value.delivered)return json({error:'PAIR_ALREADY_DELIVERED'},410);
      if(!value.token)return json({state:'PENDING'});
      await this.ctx.storage.put('pair',{...value,token:null,delivered:true});
      return json({state:'APPROVED',hostToken:value.token});
    }
    return json({error:'NOT_FOUND'},404);
  }
}

// Per-account single-writer relay. All WebSockets are scoped by the Worker to a
// verified account. The cloud never stores missions, messages or model prompts.
export class JacoLinkRoom {
  constructor(ctx, env) {
    this.ctx=ctx;
    this.env=env;
    this.lastPush=new Map();
    this.freeCalls=Number.isInteger(Number(env?.LINK_FREE_CALLS))&&Number(env?.LINK_FREE_CALLS)>0?Number(env.LINK_FREE_CALLS):FREE_CALLS;
    // The counter lives in memory so a call is admitted or refused synchronously, like before. In a real Durable Object
    // blockConcurrencyWhile loads it before any message is handled; every change is written straight back to storage.
    this.usageState={used:0,credits:0,paidUntil:0};
    const load=async()=>{
      const state=await ctx.storage.get('usage');
      const whole=x=>Number.isSafeInteger(x)&&x>0?x:0;
      // A call counted, or a payment granted, before the stored value arrived is never forgotten.
      this.usageState={used:Math.max(this.usageState.used,whole(state?.used)),credits:whole(state?.credits),
        paidUntil:Math.max(this.usageState.paidUntil,whole(state?.paidUntil))};
      this.ownerMark=await ctx.storage.get('owner-account');
    };
    this.ready=typeof ctx.blockConcurrencyWhile==='function'?ctx.blockConcurrencyWhile(load):load();
    // Pending RPC ownership is stored in each phone WebSocket attachment, which
    // Cloudflare serializes across Durable Object hibernation and re-instantiation.
    this.counters=new WeakMap();
  }
  sockets(role) {
    return this.ctx.getWebSockets().filter(ws=>ws.deserializeAttachment()?.role===role);
  }
  // Private mode admits only the owner, so its room is always exempt. In public mode the Worker sets the
  // internal exempt header only from a verified owner session or an owner grant; a client header is never forwarded.
  // A verified owner session also marks the account, so assistants approved before the mark existed are exempt too.
  // The mark holds a hash of the owner email and stops counting when LINK_OWNER_EMAIL changes.
  async ownerExempt(request) {
    if(this.env?.LINK_ENABLED==='private')return true;
    await this.ready;
    const owner=privateOwner(this.env), mark=owner?await sha('owner:'+owner):null;
    if(request?.headers?.get('x-jaco-link-owner-exempt')!=='1')return mark!==null&&this.ownerMark===mark;
    if(mark&&this.ownerMark!==mark&&request.headers.get('x-jaco-link-client')!=='assistant'){
      this.ownerMark=mark;
      await this.ctx.storage.put('owner-account',mark);
    }
    return true;
  }
  usage(exempt=false) {
    const plan=planState(this.usageState,this.freeCalls);
    return exempt?{...plan,plan:'owner',exempt:true,allowed:true,message:undefined,price:null,paidUntil:null,daysLeft:null}:plan;
  }
  saveUsage() {
    const {used,credits,paidUntil}=this.usageState;
    return this.ctx.storage.transaction(async tx=>{
      const saved=await tx.get('usage');
      await tx.put('usage',{used:Math.max(used,saved?.used||0),credits,
        paidUntil:Math.max(paidUntil,saved?.paidUntil||0)});
    });
  }
  async selectedScreenAuthority(grantId){
    const owner=privateOwner(this.env),binding=owner?await sha('owner:'+owner):null;
    if(!binding||typeof grantId!=='string'||!/^[A-Za-z0-9_-]{22,43}$/.test(grantId))return null;
    const terms=await this.ctx.storage.get('terms');
    if(terms?.version!==TERMS_VERSION||terms.fullAccess!==true)return null;
    const selected=await createGrantStore(this.ctx.storage).readSelectedScreenView({id:grantId,ownerBinding:binding});
    if(!selected||(ownerTaskScope(selected.scope)&&this.env?.MCP_OWNER_SELECTED_TASKS!=='1')||!await this.ctx.storage.get('device:'+selected.deviceId)||await this.ctx.storage.get('revoked:'+selected.deviceId))return null;
    const hosts=this.sockets('host').filter(ws=>{
      const h=ws.deserializeAttachment();return h.deviceId===selected.deviceId&&h.sessionId===selected.hostSessionId&&h.expiresAt>Date.now();
    });
    if(hosts.length!==1)return null;
    return {selected,host:hosts[0]};
  }
  async fetch(request) {
    const url=new URL(request.url);
    const gateway=await handleGatewayRoomRequest(this.ctx.storage,request,url,await this.ownerExempt(request));
    if(gateway)return gateway;
    // Internal Worker owner-session path only. No public Link RPC can address this room path.
    if(['/owner/active-view/deliver','/owner/active-view/revoke','/owner/active-view/select'].includes(url.pathname)){
      if(request.method!=='POST')return json({error:'METHOD_NOT_ALLOWED'},405);
      const body=await request.json().catch(()=>null),owner=privateOwner(this.env),binding=owner?await sha('owner:'+owner):null;
      const selecting=url.pathname.endsWith('/select');
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==(selecting?4:2)||typeof body.id!=='string'||
        !/^[A-Za-z0-9_-]{22,43}$/.test(body.id)||!binding||body.ownerBinding!==binding)return json({error:'OWNER_REQUIRED'},403);
      const store=createGrantStore(this.ctx.storage);
      if(url.pathname.endsWith('/revoke')){
        const withdrawn=await store.withdrawScreenViewIntent({id:body.id,ownerBinding:binding});
        if(withdrawn?.hostSessionId&&withdrawn.expiresAtMs>Date.now()){
          const target=this.sockets('host').find(x=>{
            const h=x.deserializeAttachment();
            return h.deviceId===withdrawn.deviceId&&h.sessionId===withdrawn.hostSessionId&&h.expiresAt>Date.now();
          });
          if(target)this.send(target,{type:'owner_screen_intent_revoke',revision:withdrawn.revision,deviceId:withdrawn.deviceId,expiresAtMs:withdrawn.expiresAtMs});
        }
        return json({revoked:Boolean(withdrawn)});
      }
      const terms=await this.ctx.storage.get('terms');
      if(terms?.version!==TERMS_VERSION||terms.fullAccess!==true)return json({error:'TERMS_REQUIRED'},403);
      const intent=await store.readScreenViewIntent({id:body.id,ownerBinding:binding});
      if(!intent)return json({error:'SCREEN_VIEW_INTENT_NOT_AVAILABLE'},409);
      if(ownerTaskScope(intent.scope)&&this.env?.MCP_OWNER_SELECTED_TASKS!=='1')return json({error:'SCREEN_TASK_PREVIEW_DISABLED'},403);
      if(!await this.ctx.storage.get('device:'+intent.deviceId)||await this.ctx.storage.get('revoked:'+intent.deviceId))
        return json({error:'COMPUTER_NOT_ONLINE'},409);
      const hosts=this.sockets('host').filter(x=>{
        const h=x.deserializeAttachment();return h.deviceId===intent.deviceId&&h.expiresAt>Date.now();
      });
      if(hosts.length!==1)return json({error:'COMPUTER_NOT_ONLINE'},409);
      const target=hosts[0],hostSessionId=target.deserializeAttachment().sessionId;
      if(selecting){
        const selection=validateOwnerScreenSelection({type:'owner_screen_select',revision:intent.revision,deviceId:intent.deviceId,token:body.token,expiresAtMs:body.expiresAtMs});
        if(!selection)return json({error:'SCREEN_VIEW_SELECTION_INVALID'},400);
        const reserved=await store.reserveScreenViewSelection({id:body.id,ownerBinding:binding,deviceId:intent.deviceId,revision:intent.revision,hostSessionId,token:body.token,expiresAtMs:body.expiresAtMs});
        if(!reserved)return json({error:'SCREEN_VIEW_SELECTION_UNAVAILABLE'},409);
        const latest=await store.readScreenViewIntent({id:body.id,ownerBinding:binding}), currentTerms=await this.ctx.storage.get('terms');
        if(latest?.revision!==intent.revision||latest.delivery!=='SELECTION_ATTEMPTED'||currentTerms?.version!==TERMS_VERSION||currentTerms.fullAccess!==true||
          !this.sockets('host').includes(target)||target.deserializeAttachment().sessionId!==hostSessionId)return json({error:'SCREEN_VIEW_SELECTION_UNAVAILABLE'},409);
        this.send(target,reserved.message);
        return json({intent:reserved.intent});
      }
      const reserved=await store.reserveScreenViewIntentDelivery({id:body.id,ownerBinding:binding,deviceId:intent.deviceId,revision:intent.revision,hostSessionId});
      if(!reserved)return json({error:'SCREEN_VIEW_INTENT_NOT_AVAILABLE'},409);
      if(reserved.message){
        // Recheck the still-live intent after the durable reservation, before the one socket send.
        // A concurrent withdrawal sends a tombstone; neither order can mint any scope.
        const currentTerms=await this.ctx.storage.get('terms'), latest=await store.readScreenViewIntent({id:body.id,ownerBinding:binding});
        if(currentTerms?.version!==TERMS_VERSION||currentTerms.fullAccess!==true||latest?.revision!==intent.revision||
          latest.delivery!=='DELIVERY_ATTEMPTED')return json({error:'SCREEN_VIEW_INTENT_NOT_AVAILABLE'},409);
        if(this.sockets('host').includes(target)&&target.deserializeAttachment().sessionId===hostSessionId)this.send(target,reserved.message);
        else {
          await store.disconnectScreenViewIntentDeliveries({deviceId:intent.deviceId,hostSessionId});
          return json({intent:{...reserved.intent,delivery:'HOST_DISCONNECTED'}});
        }
      }
      return json({intent:reserved.intent});
    }
    if(['/enrollment/upgrade-reserve','/enrollment/upgrade-source'].includes(url.pathname) && request.method==='POST'){
      const data=await request.json();
      return this.ctx.storage.transaction(async tx=>{
        const device=await tx.get('device:'+data.deviceId);
        if(!device||await tx.get('revoked:'+data.deviceId))return json({error:'UPGRADE_SOURCE_NOT_VERIFIED'},403);
        if(url.pathname==='/enrollment/upgrade-source')return json({name:displayName(device)});
        if(!Number.isSafeInteger(data.issuedAt)||data.issuedAt<Date.now()-60_000||data.issuedAt>Date.now()+5_000)
          return json({error:'INVALID_UPGRADE_REQUEST'},400);
        const key='upgrade-nonces:'+data.deviceId;
        const seen=(await tx.get(key)||[]).filter(row=>row.until>Date.now());
        if(seen.some(row=>row.nonce===data.nonce))return json({error:'UPGRADE_REQUEST_REPLAY'},409);
        if(seen.length>=12)return json({error:'PAIRING_RATE_LIMITED'},429);
        seen.push({nonce:data.nonce,until:Date.now()+MAX_PAIR_AGE});
        await tx.put(key,seen);
        return json({name:displayName(device)});
      });
    }
    if(url.pathname==='/enrollment/pending'){
      const data=request.method==='GET'?null:await request.json();
      return this.ctx.storage.transaction(async tx=>{
        let entries=(await tx.get('enrollments')||[]).filter(row=>row.until>Date.now());
        if(request.method==='POST'){
          if(entries.length>=8)return json({error:'TOO_MANY_PENDING'},429);
          entries.push(data);
        }else if(request.method==='DELETE'){
          entries=entries.filter(row=>row.requestId!==data.requestId);
        }else if(request.method!=='GET')return json({error:'METHOD_NOT_ALLOWED'},405);
        await tx.put('enrollments',entries);
        return json({pending:entries});
      });
    }
    if(url.pathname==='/usage'){const exempt=await this.ownerExempt(request);return json({...this.usage(exempt),checkoutAvailable:!exempt&&billingConfigured(this.env)});}
    if(url.pathname==='/billing-grant'&&request.method==='POST'){
      // Only reached from the verified Stripe webhook. Stripe retries deliveries, so each Checkout Session is
      // applied once: the grant record and the new period are written together.
      await this.ready;
      const {sessionId}=await request.json();
      if(typeof sessionId!=='string'||!sessionId||sessionId.length>255)return json({error:'SESSION_INVALID'},400);
      if(await this.ownerExempt())return json({received:true,ignored:true});
      const grant=await this.ctx.storage.transaction(async tx=>{
        if(await tx.get('grant:'+sessionId))return {duplicate:true};
        const saved=await tx.get('usage');
        const paidUntil=extendPaid(Math.max(this.usageState.paidUntil,saved?.paidUntil||0));
        await tx.put('grant:'+sessionId,{at:Date.now(),paidUntil});
        await tx.put('usage',{used:this.usageState.used,credits:this.usageState.credits,paidUntil});
        return {paidUntil};
      });
      if(grant.paidUntil)this.usageState.paidUntil=Math.max(this.usageState.paidUntil,grant.paidUntil);
      return json({received:true,...(grant.duplicate?{duplicate:true}:{}),...this.usage()});
    }
    if(url.pathname==='/terms'){
      // Acceptance is kept per account: which version, when, and that the connection was acknowledged. A new version of the
      // terms needs a new acceptance. The client can only say yes to the version this Worker serves.
      const saved=await this.ctx.storage.get('terms');
      // Legacy wire/storage field fullAccess is only an acknowledgement; it never creates workspace grants.
      if(request.method==='POST'){
        const body=await request.json();
        if(body.version!==TERMS_VERSION||body.fullAccess!==true||body.read!==true)return json({error:'TERMS_NOT_ACCEPTED',version:TERMS_VERSION},400);
        const record={version:TERMS_VERSION,fullAccess:true,acceptedAt:new Date().toISOString()};
        await this.ctx.storage.put('terms',record);
        return json({accepted:true,...record});
      }
      const ok=saved?.version===TERMS_VERSION&&saved.fullAccess===true;
      return json({accepted:ok,currentVersion:TERMS_VERSION,...(ok?{version:saved.version,acceptedAt:saved.acceptedAt}:{})});
    }
    if(url.pathname==='/hosts'){
      const online=new Map(this.sockets('host').map(ws=>{const attachment=ws.deserializeAttachment();return [attachment.deviceId,attachment];}));
      const devices=await this.ctx.storage.list({prefix:'device:'});
      const hosts=[...devices].map(([key,value])=>{
        const deviceId=key.slice(7), attachment=online.get(deviceId);
        return {deviceId,online:Boolean(attachment),label:displayName(value),name:value?.name||'',createdAt:value?.createdAt,
          ...(this.env?.LINK_CAPABILITIES==='1'&&attachment?{linkCapabilities:attachment.linkCapabilities??negotiateLinkCapabilities()}: {})};
      });
      return json({hosts,online:online.size>0});
    }
    if(url.pathname==='/health' && request.method==='GET'){
      // The latest report each computer sent over its host socket. A report older than 15 minutes is marked stale
      // so a computer that went away is never shown with healthy numbers.
      const online=new Set(this.sockets('host').map(ws=>ws.deserializeAttachment().deviceId));
      const devices=await this.ctx.storage.list({prefix:'device:'});
      const reports=await this.ctx.storage.list({prefix:'health:'});
      // An old pairing that never identified itself, while the same account has an identified computer online, is
      // most likely the same machine paired again. It is only marked: the owner decides whether to remove it.
      const identifiedOnline=[...devices].some(([key,value])=>value?.machineId&&online.has(key.slice(7)));
      return json({computers:[...devices].map(([key,value])=>{
        const id=key.slice(7),report=reports.get('health:'+id)||null;
        const at=report?Date.parse(report.collectedAt):NaN;
        return {deviceId:id,label:displayName(value),name:value?.name||'',renamed:Boolean(value?.customLabel),
          possibleDuplicate:!online.has(id)&&!value?.machineId&&identifiedOnline,online:online.has(id),
          receivedAt:report?.receivedAt||null,stale:!(Number.isFinite(at)&&Date.now()-at<15*60_000),health:report?.health||null};
      })});
    }
    if(url.pathname==='/push-subscribe'&&request.method==='POST'){
      const {subscription}=await request.json();
      const valid=validateSubscription(subscription);
      if(!valid.ok)return json({error:'PUSH_SUBSCRIPTION_INVALID'},400);
      const existing=await this.ctx.storage.list({prefix:'push:'});
      const id='push:'+await sha(valid.subscription.endpoint);
      if(!existing.has(id)&&existing.size>=5)return json({error:'TOO_MANY_PUSH_DEVICES'},429);
      await this.ctx.storage.put(id,{...valid.subscription,createdAt:Date.now()});
      return json({subscribed:true,devices:existing.has(id)?existing.size:existing.size+1});
    }
    if(url.pathname==='/push-unsubscribe'&&request.method==='POST'){
      const {endpoint}=await request.json();
      await this.ctx.storage.delete('push:'+await sha(String(endpoint||'')));
      return json({subscribed:false});
    }
    if(url.pathname==='/wake-status'){
      const devices=await this.ctx.storage.list({prefix:'device:'});
      const profiles=await this.ctx.storage.list({prefix:'wake:'});
      const onlineIds=new Set(this.sockets('host').map(ws=>ws.deserializeAttachment().deviceId));
      const entries=[...devices].map(([key,value])=>{
        const deviceId=key.slice(7);
        return {deviceId,online:onlineIds.has(deviceId),label:displayName(value),profile:profiles.get('wake:'+deviceId)||null};
      });
      return json({computers:entries.map(entry=>{
        const helpers=entry.profile?pickHelpers({deviceId:entry.deviceId,profile:entry.profile,netId:entry.profile.netId},
          entries.map(e=>({deviceId:e.deviceId,online:e.online,profile:e.profile,netId:e.profile?.netId}))):[];
        return {deviceId:entry.deviceId,label:entry.label,online:entry.online,
          wake:{known:Boolean(entry.profile),advice:wakeAdvice(entry.profile),link:entry.profile?.link||'unknown',
            verifiedAt:entry.profile?.verifiedAt||null,helpers:helpers.map(h=>h.deviceId.slice(0,8)),ready:Boolean(entry.profile)&&helpers.length>0}};
      })});
    }
    if(url.pathname==='/calls' && request.method==='GET'){
      // This route is only reached through a verified Google site session in
      // handleLink, or a later *authenticated* MCP adapter. No arbitrary tenant
      // parameter can select another account's Durable Object room.
      const all=await this.ctx.storage.list({prefix:'call:'});
      const calls=[...all.values()].filter(v=>v?.schema==='jaco.aura-call/v1' &&
        v.createdAt>Date.now()-7*86400_000).sort((a,b)=>a.createdAt-b.createdAt);
      return json({schema:'jaco.aura-call-inbox/v1',calls:calls.slice(-64).map(v=>({
        eventId:v.eventId,deviceId:v.deviceId,missionId:v.missionId,
        reason:v.reason,state:'PENDING_CHATGPT_SUBSCRIPTION',
        createdAt:new Date(v.createdAt).toISOString(),
      }))});
    }
    if(url.pathname==='/revoke'&&request.method==='POST'){
      const {deviceId}=await request.json();
      await this.removeDevice(deviceId);
      return json({revoked:true,deviceId});
    }
    if(url.pathname==='/rename'&&request.method==='POST'){
      const {deviceId,name}=await request.json();
      const record=await this.ctx.storage.get('device:'+deviceId);
      if(!record)return json({error:'DEVICE_NOT_FOUND'},404);
      // An empty name goes back to the computer's own name.
      const customLabel=cleanName(name,60);
      const {customLabel:_old,...rest}=record;
      await this.ctx.storage.put('device:'+deviceId,{...rest,...(customLabel?{customLabel}:{})});
      return json({renamed:true,deviceId,label:displayName({...rest,customLabel})});
    }
    if(url.pathname!=='/ws'||request.headers.get('upgrade')?.toLowerCase()!=='websocket')
      return json({error:'NOT_FOUND'},404);
    const role=request.headers.get('x-jaco-link-role');
    const deviceId=request.headers.get('x-jaco-link-device');
    const expiresAt=Number(request.headers.get('x-jaco-link-token-exp')||0)*1000;
    if(!['host','phone'].includes(role))return json({error:'ROLE_INVALID'},403);
    if(role==='host'){
      if(!validCode(deviceId))return json({error:'DEVICE_INVALID'},403);
      if(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now())return json({error:'HOST_TOKEN_EXPIRED'},403);
      const admitted=await this.ctx.storage.transaction(async tx=>{
        if(await tx.get('revoked:'+deviceId))return 'DEVICE_REVOKED';
        if(await tx.get('device:'+deviceId))return null;
        const upgrade=request.headers.get('x-jaco-link-upgrade-pending')==='1';
        if(billingConfigured(this.env)&&!upgrade&&(await tx.list({prefix:'device:'})).size>=MAX_DEVICES)return 'DEVICE_LIMIT';
        await tx.put('device:'+deviceId,{createdAt:new Date().toISOString(),...(upgrade?{upgradePending:true}:{})});
        return null;
      });
      if(admitted)return json({error:admitted,...(admitted==='DEVICE_LIMIT'?{message:DEVICE_LIMIT_MESSAGE,maxDevices:MAX_DEVICES}:{})},admitted==='DEVICE_LIMIT'?409:403);
      for(const ws of this.sockets('host')){
        if(ws.deserializeAttachment().deviceId===deviceId)ws.close(4001,'Host replaced');
      }
      await this.confirmWake(deviceId);
    }
    // Assistant calls have their own limit, so ChatGPT or Claude can never lock the operator's phone out.
    const assistant=role==='phone'&&request.headers.get('x-jaco-link-client')==='assistant';
    if(role==='phone'&&this.sockets('phone').filter(ws=>Boolean(ws.deserializeAttachment().assistant)===assistant).length>=(assistant?MAX_ASSISTANT_CALLS:MAX_BROWSERS))
      return json({error:'TOO_MANY_PHONES'},429);
    const sessionExpiry=Number(request.headers.get('x-jaco-link-session-exp')||0);
    const ownerExempt=role==='phone'&&await this.ownerExempt(request);
    const screenGrant=request.headers.get('x-jaco-link-selected-grant'),screenRevision=request.headers.get('x-jaco-link-selected-revision');
    let screenRead=null;
    if(screenGrant||screenRevision){
      if(!assistant||!ownerExempt||request.headers.get('x-jaco-link-owner-exempt')!=='1'||!Number.isSafeInteger(sessionExpiry)||sessionExpiry<=Date.now())
        return json({error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'},403);
      const authority=await this.selectedScreenAuthority(screenGrant);
      if(!authority||authority.selected.revision!==screenRevision)return json({error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'},403);
      screenRead={grant:screenGrant,revision:screenRevision};
    }
    const attachment={role,...(assistant?{assistant}:{}),...(ownerExempt?{ownerExempt:true}:{}),...(screenRead?{screenRead}:{}),deviceId:role==='host'?deviceId:null,sessionId:random(16),
      ...(role==='host'?{netId:(request.headers.get('x-jaco-link-net')||'').slice(0,64)}:{}),
      expiresAt:role==='host'?expiresAt:(sessionExpiry||null),pending:[]};
    // Render injects an HTTPS/WSS adapter; Cloudflare keeps its native upgrade.
    if(this.ctx.upgrade)return this.ctx.upgrade(attachment);
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(attachment);
    return new Response(null,{status:101,webSocket:client});
  }
  // Revocation is permanent for this device token. Never age out previous revocations just because newer devices
  // were registered.
  async removeDevice(deviceId){
    await this.ctx.storage.put('revoked:'+deviceId,true);
    for(const prefix of ['device:','health:','wake:','wakepending:'])await this.ctx.storage.delete(prefix+deviceId);
    for(const ws of this.sockets('host')){
      if(ws.deserializeAttachment().deviceId===deviceId)ws.close(4003,'Device revoked');
    }
  }
  // A computer tells who it is: its real name and a machine id that is a hash, never the raw operating system id.
  // When the same machine pairs again, the new pairing replaces the old one. Only pairings that are offline are
  // replaced, so two computers that are running at the same time are never merged by mistake.
  async saveIdentity(info,value){
    const record=await this.ctx.storage.get('device:'+info.deviceId);
    if(!record)return;
    const name=cleanName(value?.name,64),machineId=MACHINE_ID.test(value?.machineId)?value.machineId:'';
    const next={...record,...(name?{name}:{}),...(machineId?{machineId}:{})};
    if(machineId && !record.upgradePending){
      const online=new Set(this.sockets('host').map(ws=>ws.deserializeAttachment().deviceId));
      for(const [key,other] of await this.ctx.storage.list({prefix:'device:'})){
        const id=key.slice(7);
        if(other?.upgradePending)continue;
        if(id===info.deviceId||other?.machineId!==machineId||online.has(id))continue;
        if(other.customLabel&&!next.customLabel)next.customLabel=other.customLabel;
        await this.removeDevice(id);
      }
    }
    await this.ctx.storage.put('device:'+info.deviceId,next);
  }
  send(ws,value){try{ws.send(JSON.stringify(value));}catch{/* client disconnected */}}
  // One generic notification per kind and minute. Dead subscriptions (404/410) are forgotten.
  async pushPhones(kind){
    if(!PUSH_KINDS[kind]||!pushConfigured(this.env))return;
    const now=Date.now();
    if(now-(this.lastPush.get(kind)||0)<60_000)return;
    this.lastPush.set(kind,now);
    const subs=await this.ctx.storage.list({prefix:'push:'});
    for(const [key,subscription] of subs){
      try{
        const status=await sendPush(subscription,kind,this.env);
        if(status===404||status===410)await this.ctx.storage.delete(key);
      }catch{/* A push that fails never affects the connection. */}
    }
  }
  tellPhones(value){for(const phone of this.sockets('phone'))if(!phone.deserializeAttachment()?.assistant)this.send(phone,value);}
  // A computer that comes back right after a wake request proves the wake path works for this network.
  async confirmWake(deviceId){
    const pending=await this.ctx.storage.get('wakepending:'+deviceId);
    if(!pending)return;
    await this.ctx.storage.delete('wakepending:'+deviceId);
    if(Date.now()-pending.at>WAKE_VERIFY_WINDOW_MS)return;
    const profile=await this.ctx.storage.get('wake:'+deviceId);
    if(profile)await this.ctx.storage.put('wake:'+deviceId,{...profile,verifiedAt:Date.now()});
    this.tellPhones({type:'wake_result',target:deviceId,state:'WOKE'});
  }
  async saveWakeProfile(info,value){
    const valid=validateWakeProfile(value?.profile);
    if(!valid.ok||!info.deviceId)return;
    const prior=await this.ctx.storage.get('wake:'+info.deviceId);
    const same=prior&&prior.mac===valid.profile.mac&&prior.subnet===valid.profile.subnet&&prior.netId===info.netId;
    await this.ctx.storage.put('wake:'+info.deviceId,{...valid.profile,netId:info.netId||'',reportedAt:Date.now(),
      ...(same&&prior.verifiedAt?{verifiedAt:prior.verifiedAt}:{})});
  }
  // The phone asks; another device of the same account on the same home network sends the packet.
  async requestWake(ws,value){
    const reply=(state,extra={})=>this.send(ws,{type:'wake_result',id:String(value?.id||'').slice(0,100),state,...extra});
    const valid=validateWakeRequest(value);
    if(!valid.ok)return reply('REJECTED');
    const info=ws.deserializeAttachment();
    if(info?.assistant)return reply('NOT_PERMITTED');
    if(!(await this.ctx.storage.get('device:'+valid.target)))return reply('UNKNOWN_DEVICE');
    const hosts=this.sockets('host');
    if(hosts.some(h=>h.deserializeAttachment().deviceId===valid.target))return reply('ALREADY_ONLINE');
    const profile=await this.ctx.storage.get('wake:'+valid.target);
    if(!profile)return reply('NO_PROFILE');
    const candidates=[];
    for(const h of hosts){
      const a=h.deserializeAttachment();
      candidates.push({deviceId:a.deviceId,online:true,netId:a.netId,profile:await this.ctx.storage.get('wake:'+a.deviceId),socket:h});
    }
    const helpers=pickHelpers({deviceId:valid.target,profile,netId:profile.netId},candidates);
    if(!helpers.length)return reply('NO_HELPER',{advice:wakeAdvice(profile)});
    const prior=await this.ctx.storage.get('wakepending:'+valid.target);
    if(prior&&Date.now()-prior.at<WAKE_COOLDOWN_MS)return reply('COOLDOWN');
    const helper=helpers[0];
    await this.ctx.storage.put('wakepending:'+valid.target,{at:Date.now(),id:valid.id,helper:helper.deviceId});
    this.send(helper.socket,{type:'wake_request',id:valid.id,mac:profile.mac});
    reply('REQUESTED',{advice:wakeAdvice(profile)});
  }
  async wakeSent(info,value){
    const sent=validateWakeSent(value);
    if(!sent.ok)return;
    const pending=await this.ctx.storage.list({prefix:'wakepending:'});
    for(const [key,item] of pending){
      if(item.id!==sent.id||item.helper!==info.deviceId)continue;
      if(!sent.sent)await this.ctx.storage.delete(key);
      this.tellPhones({type:'wake_result',id:sent.id,target:key.slice(12),state:sent.sent?'SENT':'HELPER_FAILED',...(sent.error?{error:sent.error}:{})});
      return;
    }
  }
  // Only a paired, online host can publish a local Aura attention request.
  // State is account-scoped, durable across Worker hibernation, and carries
  // no arbitrary prompt text, access tokens, file contents or device commands.
  async receiveAuraCall(ws, info, value) {
    const call=validateAuraCallRequest(value);
    if(!call.ok)return this.send(ws,{type:'aura_call_ack',eventId:String(value?.eventId||'').slice(0,100),
      state:'REJECTED',error:call.error});
    try {
      const id='call:'+call.eventId;
      const result=await this.ctx.storage.transaction(async tx=>{
        const prior=await tx.get(id);
        if(prior) {
          if(prior.deviceId!==info.deviceId || prior.missionId!==call.missionId || prior.reason!==call.reason)
            return {state:'CONFLICT',error:'AURA_CALL_EVENT_ID_CONFLICT'};
          return {state:'PENDING_CHATGPT_SUBSCRIPTION',duplicate:true};
        }
        // At most 64 unexpired calls per user. No unbounded queue growth when
        // ChatGPT subscriptions are unavailable or the host retries.
        const rows=await tx.list({prefix:'call:'});
        const now=Date.now();
        const active=[];
        for(const [key,value] of rows) {
          if(value?.createdAt>now-7*86400_000)active.push(key);
          else await tx.delete(key); // bounded retention after previous calls expire
        }
        if(active.length>=64)return {state:'REJECTED',error:'AURA_CALL_INBOX_FULL'};
        await tx.put(id,{schema:'jaco.aura-call/v1',eventId:call.eventId,
          deviceId:info.deviceId,missionId:call.missionId,reason:call.reason,createdAt:now});
        return {state:'PENDING_CHATGPT_SUBSCRIPTION'};
      });
      this.send(ws,{type:'aura_call_ack',eventId:call.eventId,...result});
      if(!result.duplicate&&result.state==='PENDING_CHATGPT_SUBSCRIPTION')void this.pushPhones('NEEDS_YOU').catch(()=>{});
    }catch {
      this.send(ws,{type:'aura_call_ack',eventId:call.eventId,
        state:'UNKNOWN',error:'AURA_CALL_PERSISTENCE_UNVERIFIED'});
    }
  }
  async webSocketMessage(ws, raw) {
    if(typeof raw!=='string'||raw.length>MAX_MESSAGE_BYTES){ws.close(1009,'Message too large');return;}
    let value;
    try {value=JSON.parse(raw);}catch{this.send(ws,{type:'error',error:'INVALID_JSON'});return;}
    const info=ws.deserializeAttachment();
    if(info?.role==='phone'){
      if(info.expiresAt&&info.expiresAt<=Date.now()){ws.close(4003,'Session expired');return;}
      if(info.screenRead){
        const acting=value?.type==='owner_screen_task_action',valid=acting?validateOwnerScreenActionRequest(value):validateOwnerScreenReadRequest(value);
        if(!valid||!info.assistant||!info.ownerExempt||info.pending?.length||info.screenRead.used)
          return this.send(ws,{type:'rpc_result',id:String(value?.id||''),status:403,body:{error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'}});
        // Reserve the one read on this exact internal socket before awaiting any authority lookup.
        ws.serializeAttachment({...info,screenRead:{...info.screenRead,used:true}});
        const auth=await this.selectedScreenAuthority(info.screenRead.grant);
        if(!auth||auth.selected.revision!==info.screenRead.revision||auth.selected.deviceId!==valid.deviceId||
          valid.image!==ownerImageScope(auth.selected.scope)||acting&&(!ownerTaskScope(auth.selected.scope)||this.env?.MCP_OWNER_SELECTED_TASKS!=='1'||!auth.selected.task?.actions.includes(valid.action))||!this.sockets('phone').includes(ws)||!this.sockets('host').includes(auth.host))
          return this.send(ws,{type:'rpc_result',id:valid.id,status:403,body:{error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'}});
        const phones=this.sockets('phone');
        if(phones.reduce((n,phone)=>n+(phone.deserializeAttachment()?.pending?.length||0),0)>=40)
          return this.send(ws,{type:'rpc_result',id:valid.id,status:429,body:{error:'TOO_MANY_PENDING_REQUESTS'}});
        if(phones.some(phone=>phone.deserializeAttachment()?.pending?.some(p=>p.id===valid.id)))
          return this.send(ws,{type:'rpc_result',id:valid.id,status:409,body:{error:'DUPLICATE_REQUEST_ID'}});
        const current=ws.deserializeAttachment();
        ws.serializeAttachment({...current,pending:[{id:valid.id,hostSessionId:auth.selected.hostSessionId,at:Date.now(),screenRead:true,screenAction:acting}]});
        this.send(auth.host,{type:acting?'owner_screen_task_dispatch':'owner_screen_read_dispatch',id:valid.id,revision:auth.selected.revision,deviceId:valid.deviceId,holder:auth.selected.holder,image:valid.image,
          ...(acting?{viewId:valid.viewId,element:valid.element,action:valid.action,done:valid.done,...(valid.action==='type'?{text:valid.text}:{})}:{})});
        return;
      }
      if(value?.type==='wake'){
        const count=this.counters.get(ws)||{start:Date.now(),used:0};
        if(Date.now()-count.start>60_000){count.start=Date.now();count.used=0;}
        if(++count.used>20){this.send(ws,{type:'error',error:'RATE_LIMIT'});return;}
        this.counters.set(ws,count);
        return this.requestWake(ws,value);
      }
      if(value?.type!=='rpc')return this.send(ws,{type:'error',error:'UNKNOWN_MESSAGE_TYPE'});
      const count=this.counters.get(ws)||{start:Date.now(),used:0};
      if(Date.now()-count.start>60_000){count.start=Date.now();count.used=0;}
      if(++count.used>100){this.send(ws,{type:'error',error:'RATE_LIMIT'});return;}
      this.counters.set(ws,count);
      const valid=validateRemoteCall(value);
      if(!valid.ok)return this.send(ws,{type:'rpc_result',id:String(value?.id||''),status:403,body:{error:valid.error}});
      const now=Date.now();
      const phones=this.sockets('phone');
      // These attachments survive Durable Object hibernation, unlike a Map on
      // the instance. Old/unknown outcomes are never silently retried.
      for(const phone of phones){
        const a=phone.deserializeAttachment();
        const list=Array.isArray(a?.pending)?a.pending:[];
        const expired=list.filter(item=>now-item.at>300000);
        if(expired.length){
          phone.serializeAttachment({...a,pending:list.filter(item=>now-item.at<=300000)});
          for(const item of expired)this.send(phone,{type:'rpc_result',id:item.id,status:504,
            body:{error:'OUTCOME_UNKNOWN_TIMEOUT'}});
        }
      }
      const total=phones.reduce((sum,phone)=>sum+(phone.deserializeAttachment()?.pending?.length||0),0);
      if(total>=40)return this.send(ws,{type:'rpc_result',id:valid.id,status:429,
        body:{error:'TOO_MANY_PENDING_REQUESTS'}});
      if(phones.some(phone=>phone.deserializeAttachment()?.pending?.some(p=>p.id===valid.id)))
        return this.send(ws,{type:'rpc_result',id:valid.id,status:409,body:{error:'DUPLICATE_REQUEST_ID'}});
      const hosts=this.sockets('host').filter(s=>{
        const h=s.deserializeAttachment();
        if(h.expiresAt&&h.expiresAt<=Date.now()){s.close(4003,'Credential expired');return false;}
        return !valid.target||h.deviceId===valid.target;
      });
      if(hosts.length!==1)return this.send(ws,{type:'rpc_result',id:valid.id,status:503,
        body:{error:hosts.length?'SELECT_A_PC':'PC_OFFLINE'}});
      // Quota per Google account instead of a time limit. The call is refused with an explicit message before it is
      // reserved or sent, so nothing is half-executed, and the computer stays connected.
      const quota=this.usage(info.ownerExempt===true);
      if(!quota.allowed)return this.send(ws,{type:'rpc_result',id:valid.id,status:402,
        body:{error:'QUOTA_EXCEEDED',message:quota.message,used:quota.used,limit:quota.limit,plan:quota.plan,paidUntil:quota.paidUntil}});
      // Render persists mutation admission before network delivery. A restart or
      // timeout cannot turn a previous unknown write into a fresh dispatch.
      if(valid.method==='POST'&&this.ctx.reserveRpc){
        let admitted;
        try{admitted=await this.ctx.reserveRpc(hosts[0].deserializeAttachment().deviceId,valid.id);}
        catch{return this.send(ws,{type:'rpc_result',id:valid.id,status:503,body:{error:'ADMISSION_OUTCOME_UNKNOWN'}});}
        if(!admitted)return this.send(ws,{type:'rpc_result',id:valid.id,status:409,body:{error:'DUPLICATE_REQUEST_ID'}});
        if(!this.sockets('host').includes(hosts[0])||!this.sockets('phone').includes(ws))return this.send(ws,{type:'rpc_result',id:valid.id,status:503,body:{error:'PC_DISCONNECTED_OUTCOME_UNKNOWN'}});
      }
      if(!quota.exempt&&quota.plan!=='paid'){
        this.usageState.used+=1;
        void Promise.resolve(this.saveUsage()).catch(()=>{});
      }
      const current=ws.deserializeAttachment();
      ws.serializeAttachment({...current,pending:[...(current.pending||[]),
        {id:valid.id,hostSessionId:hosts[0].deserializeAttachment().sessionId,at:now}]});
      this.send(hosts[0],{type:'rpc',id:valid.id,method:valid.method,path:valid.path,...(valid.method==='POST'?{body:valid.body}:{})});
      return;
    }
    if(info?.role==='host'&&info.expiresAt&&info.expiresAt<=Date.now()){
      ws.close(4003,'Credential expired');this.webSocketClose(ws);return;
    }
    if(info?.role==='host'&&['owner_screen_candidates','owner_screen_selection_ack'].includes(value?.type)){
      const message=value.type==='owner_screen_candidates'?validateOwnerScreenCandidates(value):validateOwnerScreenSelectionAck(value);
      const owner=privateOwner(this.env),binding=owner?await sha('owner:'+owner):null;
      if(!message||!binding||!this.sockets('host').includes(ws)||message.deviceId!==info.deviceId||!info.expiresAt||info.expiresAt<=Date.now()||
        !await this.ctx.storage.get('device:'+info.deviceId)||await this.ctx.storage.get('revoked:'+info.deviceId))return;
      const terms=await this.ctx.storage.get('terms');
      if(terms?.version!==TERMS_VERSION||terms.fullAccess!==true||!this.sockets('host').includes(ws))return;
      const store=createGrantStore(this.ctx.storage);
      if(value.type==='owner_screen_candidates')await store.recordScreenViewCandidates({ownerBinding:binding,deviceId:info.deviceId,hostSessionId:info.sessionId,message:value});
      else await store.acknowledgeScreenViewSelection({ownerBinding:binding,deviceId:info.deviceId,revision:message.revision,hostSessionId:info.sessionId,state:message.state});
      return;
    }
    if(info?.role==='host'&&value?.type==='owner_screen_intent_ack'){
      const ack=validateOwnerScreenIntentAck(value),owner=privateOwner(this.env),binding=owner?await sha('owner:'+owner):null;
      if(!ack||!binding||!this.sockets('host').includes(ws)||ack.deviceId!==info.deviceId||!info.expiresAt||info.expiresAt<=Date.now()||
        !await this.ctx.storage.get('device:'+info.deviceId)||await this.ctx.storage.get('revoked:'+info.deviceId))return;
      const terms=await this.ctx.storage.get('terms');
      if(terms?.version!==TERMS_VERSION||terms.fullAccess!==true||!this.sockets('host').includes(ws))return;
      await createGrantStore(this.ctx.storage).acknowledgeScreenViewIntent({ownerBinding:binding,deviceId:info.deviceId,revision:ack.revision,hostSessionId:info.sessionId});
      return;
    }
    if(info?.role==='host' && value?.type==='host_identity'){await this.saveIdentity(info,value);return;}
    if(info?.role==='host' && value?.type==='host_capabilities'){
      if(this.env?.LINK_CAPABILITIES==='1'&&!info.linkCapabilities)
        ws.serializeAttachment({...info,linkCapabilities:negotiateLinkCapabilities(value)});
      return;
    }
    if(info?.role==='host' && value?.type==='wake_profile'){await this.saveWakeProfile(info,value);return;}
    if(info?.role==='host' && value?.type==='notify'){
      if(typeof value.kind==='string'&&['DECISION_NEEDED','MISSION_DONE'].includes(value.kind)){
        void this.pushPhones(value.kind).catch(()=>{});
        // An open page may read the decision itself. The event carries no text from the computer.
        if(value.kind==='DECISION_NEEDED')for(const phone of this.sockets('phone'))this.send(phone,{type:'decision_needed',deviceId:info.deviceId});
      }
      return;
    }
    if(info?.role==='host' && value?.type==='wake_sent'){await this.wakeSent(info,value);return;}
    if(info?.role==='host' && value?.type==='host_health'){
      const health=sanitizeHealth(value.health);
      if(!health)return;
      // Throttle: one report per 20 seconds per computer is plenty and bounds storage writes.
      const last=await this.ctx.storage.get('health:'+info.deviceId);
      if(last&&Date.now()-Date.parse(last.receivedAt)<20_000)return;
      const device=await this.ctx.storage.get('device:'+info.deviceId);
      if(device&&!device.name&&health.computer.name)await this.ctx.storage.put('device:'+info.deviceId,{...device,name:health.computer.name});
      await this.ctx.storage.put('health:'+info.deviceId,{collectedAt:health.collectedAt,receivedAt:new Date().toISOString(),health});
      return;
    }
    if(info?.role==='host' && value?.type==='aura_call_requested'){
      // No second relay or agent: the same authenticated host WebSocket
      // delivers an account-owned inbox event. Callback to ChatGPT itself
      // is exclusively a separately authorized MCP Events subscription.
      void this.receiveAuraCall(ws,info,value);
      return;
    }
    if(info?.role==='host'&&value?.type==='work'){
      // This room is one account: only the owner's own signed-in pages are here. Nothing is stored.
      const work=validateHostWork(value);
      if(work)for(const phone of this.sockets('phone'))this.send(phone,{...work,deviceId:info.deviceId});
      return;
    }
    if(info?.role==='host'&&value?.type==='screen'){
      const screen=validateHostScreen(value);
      if(screen)for(const phone of this.sockets('phone'))this.send(phone,{...screen,deviceId:info.deviceId});
      return;
    }
    if(info?.role==='host'&&value?.type==='rpc_progress'){
      const progress=validateHostProgress(value);
      // Only the browser that is waiting for this answer from this computer sees it. The request stays pending.
      if(progress)for(const phone of this.sockets('phone')){
        if((phone.deserializeAttachment()?.pending||[]).some(p=>p.id===progress.id&&p.hostSessionId===info.sessionId)){this.send(phone,progress);break;}
      }
      return;
    }
    if(info?.role==='host'&&validateHostResponse(value)){
      for(const phone of this.sockets('phone')){
        const a=phone.deserializeAttachment();
        const held=(a?.pending||[]).find(p=>p.id===value.id&&p.hostSessionId===info.sessionId);
        if(!held)continue;
        phone.serializeAttachment({...a,pending:a.pending.filter(p=>p!==held)});
        if(held.screenRead){
          const auth=a.screenRead&&await this.selectedScreenAuthority(a.screenRead.grant);
          if(!auth||auth.selected.revision!==a.screenRead.revision||auth.selected.hostSessionId!==info.sessionId||
            a.expiresAt<=Date.now()||!this.sockets('phone').includes(phone)){
            if(held.screenAction){
              // A dispatched action may have happened. Preserve only actual receipt facts, never text/pixels, or report unknown.
              const body=value.body;
              if(value.status===200&&body?.success===true&&typeof body.actionId==='string'&&['DONE','UNKNOWN'].includes(body.status)){
                this.send(phone,{type:'rpc_result',id:value.id,status:200,body:{success:true,actionId:body.actionId,status:body.status,verified:body.verified===true,mandateId:body.mandateId,
                  screen:{outcome:body.screen?.outcome,view:{unavailable:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'}}}});
              }else this.send(phone,{type:'rpc_result',id:value.id,status:503,body:{error:'OUTCOME_UNKNOWN'}});
            }else this.send(phone,{type:'rpc_result',id:value.id,status:403,body:{error:'SCREEN_ACTIVE_VIEW_NOT_GRANTED'}});
            return;
          }
        }
        if(this.ctx.recordRpcResponse)await this.ctx.recordRpcResponse(info.deviceId,value.id,value.status).catch(()=>{});
        this.send(phone,value);
        return;
      }
    }
  }
  webSocketClose(ws) {
    const info=ws.deserializeAttachment();
    if(info?.role!=='host')return;
    for(const phone of this.sockets('phone')){
      const a=phone.deserializeAttachment();
      const lost=(a?.pending||[]).filter(p=>p.hostSessionId===info.sessionId);
      if(!lost.length)continue;
      phone.serializeAttachment({...a,pending:a.pending.filter(p=>p.hostSessionId!==info.sessionId)});
      for(const item of lost)this.send(phone,{type:'rpc_result',id:item.id,status:503,
        body:{error:'PC_DISCONNECTED_OUTCOME_UNKNOWN'}});
    }
    // Metadata receipt is no longer current once its exact host session has ended.
    if(info.deviceId&&info.sessionId)return createGrantStore(this.ctx.storage).disconnectScreenViewIntentDeliveries({deviceId:info.deviceId,hostSessionId:info.sessionId}).catch(()=>{});
  }
  webSocketError(ws){return this.webSocketClose(ws);}
}
