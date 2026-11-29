import {normalizeMotionStyle,adaptMotionStyle} from '../lib/auraBodyLanguage.mjs';
export const STYLE_ID='aura_body_language_style_v1';
export function readMotionStyle(store){
 try{
  const k=store.get(STYLE_ID);
  if(k.kind!=='presentation-preference'||['STALE','INVALID','SUPERSEDED','CONTRADICTED'].includes(k.verificationStatus))return normalizeMotionStyle();
  return normalizeMotionStyle(k.implementation?.style);
 }catch(e){if(!String(e?.message||e).includes('not found'))throw e;return normalizeMotionStyle();}
}
export function learnMotionStyle(store,feedback){
 const style=adaptMotionStyle(readMotionStyle(store),feedback);if(!style)return null;
 store.put({id:STYLE_ID,kind:'presentation-preference',purpose:'Aura local body-language style; operator motion feedback, tempo, expressiveness, rörelsestil',
  confidence:0,reusable:false,verificationStatus:'UNVERIFIED',
  reasoningSummary:'Bounded personal presentation preference, not verified capability or naturalness score. Updated only by explicit local operator feedback.',
  implementation:{style},metrics:{feedbackCount:style.feedbackCount}},'local-operator-motion-feedback');
 return style;
}
