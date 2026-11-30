// Narrow first-party OAuth 2.1 issuer for the private ChatGPT MCP validation.
// Existing verified Google session is the identity authority. No password or Google token is accepted by MCP.
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {verifySiteSession} from '../../site/jacocode.com/auth.mjs';
const CLIENT='https://chatgpt.com/oauth/client.json';
const REDIRECT='https://chatgpt.com/connector_platform_oauth_redirect';
const READ='jaco.read';
const COOKIE='jaco_mcp_consent';
const random=()=>randomBytes(32).toString('base64url');
const digest=x=>createHash('sha256').update(x).digest('hex');
const pkce=x=>createHash('sha256').update(x).digest('base64url');
const opaque=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const safeState=x=>typeof x==='string'&&/^[\x21-\x7e]{1,512}$/.test(x);
const headers={'cache-control':'no-store','referrer-policy':'no-referrer'};
const json=(v,status=200)=>Response.json(v,{status,headers});
const error=(v,status=400)=>json({error:v},status);
const cookie=(value,age)=>COOKIE+'='+value+'; Path=/oauth; Max-Age='+age+'; Secure; HttpOnly; SameSite=Lax';
const redirect=(location,extra={})=>new Response(null,{status:303,headers:{...headers,location,...extra}});
const unique=p=>[...p.keys()].every(k=>p.getAll(k).length===1);
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export function nativeOAuthConfig(env,origin){
  if(env.MCP_OAUTH_NATIVE!=='1')return null;
  if(env.MCP_OAUTH_ENABLED==='1'||env.LINK_ENABLED!=='1'||!env.MCP_OAUTH_GOOGLE_SUB||String(env.SESSION_SECRET||'').length<32)
    throw Error('MCP_NATIVE_OAUTH_CONFIGURATION_REQUIRED');
  if(!/^[A-Za-z0-9_-]{1,160}$/.test(env.MCP_OAUTH_GOOGLE_SUB))throw Error('MCP_NATIVE_OWNER_REQUIRED');
  return {issuer:origin,origin,resource:origin+'/mcp',clientId:CLIENT,subject:env.MCP_OAUTH_GOOGLE_SUB,googleSub:env.MCP_OAUTH_GOOGLE_SUB,goals:false,secret:env.SESSION_SECRET};
}
export function pgNativeGrantStore(pool){
  return {
    async issue({id,codeHash,challenge,tenant,consentExpiresAt,codeExpiresAt,sessionExpiresAt}){
      // A consumed consent cannot issue another code, even across a restart.
      const r=await pool.query('INSERT INTO jaco_mcp_native_grant(id,code_hash,challenge,tenant,consent_expires_at,code_expires_at,session_expires_at) VALUES($1,$2,$3,$4,to_timestamp($5),to_timestamp($6),to_timestamp($7)) ON CONFLICT DO NOTHING RETURNING id',[id,codeHash,challenge,tenant,consentExpiresAt,codeExpiresAt,sessionExpiresAt]);
      return r.rowCount===1;
    },
    async redeem({codeHash,challenge,tokenHash,tenant,now,expiresAt}){
      // One atomic update; a wrong verifier or replay cannot mint a token.
      const r=await pool.query('UPDATE jaco_mcp_native_grant SET token_hash=$1,token_expires_at=LEAST(to_timestamp($2),session_expires_at),redeemed_at=to_timestamp($3) WHERE code_hash=$4 AND challenge=$5 AND tenant=$6 AND redeemed_at IS NULL AND revoked_at IS NULL AND code_expires_at>to_timestamp($3) AND session_expires_at>to_timestamp($3) RETURNING EXTRACT(EPOCH FROM token_expires_at)::int AS exp',[tokenHash,expiresAt,now,codeHash,challenge,tenant]);
      return r.rows[0]?.exp??null;
    },
    async verify({tokenHash,tenant,now}){
      const r=await pool.query('SELECT EXTRACT(EPOCH FROM token_expires_at)::int AS exp FROM jaco_mcp_native_grant WHERE token_hash=$1 AND tenant=$2 AND revoked_at IS NULL AND token_expires_at>to_timestamp($3)',[tokenHash,tenant,now]);
      return r.rows[0]?.exp??null;
    },
    async revoke({tokenHash,tenant,now}){
      await pool.query('UPDATE jaco_mcp_native_grant SET revoked_at=to_timestamp($1) WHERE token_hash=$2 AND tenant=$3 AND revoked_at IS NULL',[now,tokenHash,tenant]);
    }
  };
}
export function createNativeOAuth({config,store,verifySession=verifySiteSession,fetchImpl=fetch,now=()=>Date.now()}){
  if(!config)return {handle:async()=>null,verify:async()=>null};
  const sec=()=>Math.floor(now()/1000);
  const mac=body=>createHmac('sha256',config.secret).update('jaco-mcp-native-consent/v1.'+body).digest('base64url');
  function seal(p){const body=Buffer.from(JSON.stringify(p)).toString('base64url');return body+'.'+mac(body);}
  function open(r){
    const value=(r.headers.get('cookie')||'').split(/;\s*/).find(x=>x.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
    if(!value||value.length>4096)return null;
    const [body,sig,extra]=value.split('.');
    if(extra||!body||!sig||!same(sig,mac(body)))return null;
    try{const p=JSON.parse(Buffer.from(body,'base64url'));return opaque(p.id)&&opaque(p.csrf)&&opaque(p.challenge)&&safeState(p.state)&&Number.isSafeInteger(p.exp)&&p.exp>sec()?p:null;}catch{return null;}
  }
  async function session(r){
    const s=await verifySession(r,config.secret,true);
    return s?.sub===config.googleSub&&Number.isFinite(s.expiresAt)&&s.expiresAt>now()?s:null;
  }
  async function clientValid(){
    // Only the canonical client metadata URL is ever fetched (no arbitrary SSRF).
    const r=await fetchImpl(CLIENT,{redirect:'error',signal:AbortSignal.timeout(5000),headers:{accept:'application/json'}});
    if(!r.ok||!r.body)return false;
    const reader=r.body.getReader();let size=0;const chunks=[];
    try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>32768){await reader.cancel();return false;}chunks.push(Buffer.from(value));}}
    finally{reader.releaseLock();}
    const m=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return m.client_id===CLIENT&&Array.isArray(m.redirect_uris)&&m.redirect_uris.includes(REDIRECT)&&
      (m.token_endpoint_auth_method==='none'||m.token_endpoint_auth_methods_supported?.includes('none'));
  }
  const callback=(p,values)=>{const u=new URL(REDIRECT);for(const [k,v] of Object.entries({...values,state:p.state,iss:config.issuer}))u.searchParams.set(k,v);return redirect(u.href,{'set-cookie':cookie('',0)});};
  async function handle(r){
    const u=new URL(r.url),path=u.pathname;
    if(!['/.well-known/oauth-authorization-server','/oauth/authorize','/oauth/token','/oauth/revoke'].includes(path))return null;
    if(u.origin!==config.origin)return error('invalid_request',403);
    if(path==='/.well-known/oauth-authorization-server'){
      if(r.method!=='GET'||u.search)return error('invalid_request');
      return json({issuer:config.issuer,authorization_endpoint:config.origin+'/oauth/authorize',token_endpoint:config.origin+'/oauth/token',revocation_endpoint:config.origin+'/oauth/revoke',response_types_supported:['code'],grant_types_supported:['authorization_code'],token_endpoint_auth_methods_supported:['none'],revocation_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256'],scopes_supported:[READ],client_id_metadata_document_supported:true,authorization_response_iss_parameter_supported:true});
    }
    if(path==='/oauth/authorize'&&r.method==='GET'){
      const q=u.searchParams;
      if(!unique(q))return error('invalid_request');
      if(q.size===1&&q.get('resume')==='1'){
        const p=open(r);if(!p)return error('authorization_expired');
        const s=await session(r);
        if(!s)return redirect(config.origin+'/auth/google?next='+encodeURIComponent('/oauth/authorize?resume=1'));
        const html='<!doctype html><html lang="en"><meta charset="utf-8"><title>JACO authorization</title><h1>Connect ChatGPT to JACO</h1><p>Allow read-only connection and runtime identity for your paired Aura. No commands or files are authorized.</p><form method="post" action="/oauth/authorize"><input type="hidden" name="csrf" value="'+p.csrf+'"><button name="decision" value="allow">Allow</button> <button name="decision" value="deny">Cancel</button></form></html>';
        return new Response(html,{headers:{...headers,'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"}});
      }
      if(q.get('client_id')!==CLIENT||q.get('redirect_uri')!==REDIRECT||q.get('response_type')!=='code'||q.get('resource')!==config.resource||q.get('scope')!==READ||q.get('code_challenge_method')!=='S256'||!opaque(q.get('code_challenge'))||!safeState(q.get('state')))return error('invalid_request');
      try{if(!await clientValid())return error('invalid_client');}catch{return error('client_metadata_unavailable',503);}
      const p={id:random(),csrf:random(),challenge:q.get('code_challenge'),state:q.get('state'),exp:sec()+600};
      return redirect(config.origin+'/oauth/authorize?resume=1',{'set-cookie':cookie(seal(p),600)});
    }
    if(r.method!=='POST'||u.search||!/^application\/x-www-form-urlencoded(?:;|$)/i.test(r.headers.get('content-type')||''))return error('invalid_request');
    const body=await r.text();if(body.length>4096)return error('invalid_request',413);
    const p=new URLSearchParams(body);if(!unique(p))return error('invalid_request');
    if(path==='/oauth/authorize'){
      if(r.headers.get('origin')!==config.origin)return error('invalid_request',403);
      const pending=open(r),s=await session(r);
      if(!pending||!s||!same(p.get('csrf'),pending.csrf)||!['allow','deny'].includes(p.get('decision')))return error('access_denied',403);
      if(p.get('decision')==='deny')return callback(pending,{error:'access_denied'});
      const code=random();
      const sessionExpiresAt=Math.floor(s.expiresAt/1000);
      if(!await store.issue({id:pending.id,codeHash:digest(code),challenge:pending.challenge,tenant:s.sub,consentExpiresAt:pending.exp,codeExpiresAt:Math.min(sec()+120,pending.exp,sessionExpiresAt),sessionExpiresAt}))return error('invalid_grant');
      return callback(pending,{code});
    }
    if(p.get('client_id')!==CLIENT||r.headers.has('authorization'))return error('invalid_client',401);
    if(path==='/oauth/revoke'){
      if(opaque(p.get('token')))await store.revoke({tokenHash:digest(p.get('token')),tenant:config.googleSub,now:sec()});
      return new Response(null,{status:200,headers});
    }
    const verifier=p.get('code_verifier'),code=p.get('code');
    if(p.get('grant_type')!=='authorization_code'||p.get('redirect_uri')!==REDIRECT||p.get('resource')!==config.resource||!opaque(code)||typeof verifier!=='string'||!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))return error('invalid_grant');
    const token=random(),t=sec(),exp=await store.redeem({codeHash:digest(code),challenge:pkce(verifier),tokenHash:digest(token),tenant:config.googleSub,now:t,expiresAt:t+900});
    if(!Number.isSafeInteger(exp)||exp<=t)return error('invalid_grant');
    return json({access_token:token,token_type:'Bearer',expires_in:exp-t,scope:READ});
  }
  async function verify(token){
    if(!opaque(token))return null;
    const exp=await store.verify({tokenHash:digest(token),tenant:config.googleSub,now:sec()});
    return Number.isSafeInteger(exp)&&exp>sec()?{tenant:config.googleSub,expiresAt:exp*1000,scopes:new Set([READ])}:null;
  }
  return {handle,verify};
}
