// Fixed vocabulary only. Never copy a history fragment into system instructions.
const named=/(?:^|[^\p{L}\p{N}])(?:eyes?|eyas|eys|e yes|ögon(?:en)?|jaco_eyes)[\s_-]*(?:(?:och|and|&|\+|o)[\s_-]*)?(?:hands?|händer(?:na)?)(?![\p{L}\p{N}])|\b(?:hands-?off|la[sz]er[\s-]?vis(?:i)?on|jaco witness)\b/iu;
const follow=/^(?:aura[,:]?\s+)?(?:(?:kan du |can you )?(?:använd|koppla(?: in| upp| ihop)?|aktivera|starta|visa|use|connect|enable|start|show)(?: dem| dom| båda| them| both| it)(?: här| nu| igen| på datorn| here| now| again)?|(?:är|fungerar|funkar) (?:de|dom|båda)(?: anslutna| igång| nu| inkopplade)?|are they (?:connected|working|ready)|vad ser du(?: nu)?|what do you see(?: now)?|starta(?: nu)?|försök igen|try again|gör det|do it|fortsätt|continue|kör)[.!?]*$/iu;
function clean(s){return typeof s==='string'?s.slice(0,8000).normalize('NFKC').trim().replace(/\s+/g,' '):'';}
export function eyesTopic(message,history){
  const current=clean(message);
  if(named.test(current))return 'explicit';
  if(!follow.test(current)||!Array.isArray(history))return null;
  let end=history.length;
  const content=m=>clean(m?.content??(Array.isArray(m?.parts)?m.parts.slice(0,8).map(p=>p?.text).join(''):''));
  if(history.at(-1)?.role==='user'&&content(history.at(-1))===current)end--;
  let turns=0;
  for(const item of history.slice(Math.max(0,end-10),end).reverse()){
    if(item?.role!=='user')continue;
    if(++turns>3)return null;
    const prior=content(item);
    if(named.test(prior))return 'reference';
    if(!follow.test(prior))break;
  }
  return null;
}

// Project the existing frame validator onto a status enum. No new capture, no pixels in chat.
export function desktopFacts(desktop,readFrame=()=>null,now=Date.now()){
  let frame='UNKNOWN';
  try {
    const state=readFrame()?.state;
    if(['OK','STALE','MISSING','CORRUPT'].includes(state))frame=state;
  }catch{ /* Status reads must not block chat. */ }
  try {
    const grant=desktop.getGrant();
    return {frame,supported:desktop.isSupported()===true,grantActive:grant?.enabled===true&&Date.parse(grant.expires_at)>now};
  }catch{return null;}
}
