// LINK_ENABLED decides who may use Link: "1" every Google account, "private" only LINK_OWNER_EMAIL, anything else nobody.
export function privateOwner(env) { return typeof env?.LINK_OWNER_EMAIL === 'string' ? env.LINK_OWNER_EMAIL.trim().toLowerCase() : ''; }
export function linkEnabled(env) { return env?.LINK_ENABLED === '1' || env?.LINK_ENABLED === 'private'; }
export function privateLinkReady(env) { return env?.LINK_ENABLED !== 'private' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(privateOwner(env)); }

// The product owner never pays the free-call quota on their own account, in private or public mode.
// Only a verified site session email can prove it; clients can never set this themselves.
export function isOwnerSession(env,session) {
  const owner=privateOwner(env);
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(owner) && typeof session?.email==='string'
    && session.email.trim().toLowerCase()===owner;
}
export function desktopLinkPreviewEnabled(env,session) {
  const owner=privateOwner(env);
  return env?.LINK_DESKTOP_PREVIEW==='1' && linkEnabled(env)
    && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(owner) && Boolean(session?.sub)
    && typeof session.email==='string' && session.email.trim().toLowerCase()===owner;
}
