// Candidate adapter for the existing native OAuth grant-store interface.
// Instantiate only inside the authenticated account's Durable Object. No route or binding is added here.
const opaque=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const time=v=>Number.isSafeInteger(v)&&v>=0&&v<10000000000;
export function durableOAuthGrantStore(storage,tenant,{now=()=>Math.floor(Date.now()/1000)}={}){
 if(typeof tenant!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(tenant)||typeof storage?.transaction!=='function')throw Error('OAUTH_STORE_SCOPE_REQUIRED');
 const prefix='oauth:v1:'+tenant+':';
 const key=(kind,value)=>prefix+kind+':'+value;
 const expiration=g=>Math.max(g.sessionExpiresAt,g.consentExpiresAt);
 const expiryKey=g=>key('expiry',String(expiration(g)).padStart(10,'0')+':'+g.id);
 const scope=q=>q?.tenant===tenant;
 return {
  async issue(q){
   const t=now();
   if(!scope(q)||!opaque(q.id)||!hash(q.codeHash)||!opaque(q.challenge)||![t,q.consentExpiresAt,q.codeExpiresAt,q.sessionExpiresAt].every(time)||q.codeExpiresAt<=t||q.consentExpiresAt<=t||q.sessionExpiresAt<=t||q.codeExpiresAt>Math.min(q.consentExpiresAt,q.sessionExpiresAt))return false;
   return storage.transaction(async tx=>{
    if(await tx.get(key('grant',q.id))||await tx.get(key('code',q.codeHash)))return false;
    const g={id:q.id,codeHash:q.codeHash,challenge:q.challenge,tenant,consentExpiresAt:q.consentExpiresAt,codeExpiresAt:q.codeExpiresAt,sessionExpiresAt:q.sessionExpiresAt,tokenHash:null,tokenExpiresAt:null,revokedAt:null,redeemedAt:null};
    await tx.put(key('grant',g.id),g);await tx.put(key('code',g.codeHash),g.id);await tx.put(expiryKey(g),g.id);return true;
   });
  },
  async redeem(q){
   if(!scope(q)||!hash(q.codeHash)||!opaque(q.challenge)||!hash(q.tokenHash)||!time(q.now)||!time(q.expiresAt)||q.expiresAt<=q.now)return null;
   return storage.transaction(async tx=>{
    const id=await tx.get(key('code',q.codeHash));if(!id)return null;
    const g=await tx.get(key('grant',id));
    if(!g||g.tenant!==tenant||g.codeHash!==q.codeHash||g.challenge!==q.challenge||g.redeemedAt!==null||g.revokedAt!==null||Math.min(g.codeExpiresAt,g.consentExpiresAt,g.sessionExpiresAt)<=q.now||await tx.get(key('token',q.tokenHash)))return null;
    const exp=Math.min(q.expiresAt,g.sessionExpiresAt,q.now+900);
    await tx.put(key('grant',id),{...g,tokenHash:q.tokenHash,tokenExpiresAt:exp,redeemedAt:q.now});
    await tx.put(key('token',q.tokenHash),id);return exp;
   });
  },
  async verify(q){
   if(!scope(q)||!hash(q.tokenHash)||!time(q.now))return null;
   return storage.transaction(async tx=>{
    const id=await tx.get(key('token',q.tokenHash));if(!id)return null;
    const g=await tx.get(key('grant',id));
    return g&&g.tenant===tenant&&g.tokenHash===q.tokenHash&&g.revokedAt===null&&g.redeemedAt!==null&&time(g.tokenExpiresAt)&&Math.min(g.tokenExpiresAt,g.sessionExpiresAt)>q.now?g.tokenExpiresAt:null;
   });
  },
  async revoke(q){
   if(!scope(q)||!hash(q.tokenHash)||!time(q.now))return;
   await storage.transaction(async tx=>{
    const id=await tx.get(key('token',q.tokenHash));if(!id)return;
    const g=await tx.get(key('grant',id));
    if(g?.tenant===tenant&&g.tokenHash===q.tokenHash&&g.revokedAt===null){await tx.put(key('grant',id),{...g,revokedAt:q.now});await tx.delete(key('token',q.tokenHash));}
   });
  },
  async pruneExpired({at=now(),limit=32}={}){
   if(!time(at)||!Number.isInteger(limit)||limit<1||limit>64)throw Error('OAUTH_CLEANUP_BOUNDS');
   return storage.transaction(async tx=>{
    const entries=await tx.list({prefix:key('expiry',''),limit});
    let removed=0;
    for(const [k,id] of entries){
     const g=await tx.get(key('grant',id));
     if(!g||g.tenant!==tenant||expiryKey(g)!==k)throw Error('OAUTH_GRANT_INDEX_INVALID');
     if(expiration(g)>at)break;
     if(await tx.get(key('code',g.codeHash))===id)await tx.delete(key('code',g.codeHash));
     if(g.tokenHash&&await tx.get(key('token',g.tokenHash))===id)await tx.delete(key('token',g.tokenHash));
     await tx.delete(key('grant',id));await tx.delete(k);removed++;
    }return removed;
   });
  }
 };
}
