// Small, presentation-only semantic vocabulary. Never interprets executable instructions.
export const COUNT_ACTIONS=Object.freeze(['show-one','show-two','show-three','show-four','show-five']);
export const SOCIAL_MOTIONS=Object.freeze(['wave','nod','shake-head','point','shrug']);
export const SPEAKABLE_MOTIONS=Object.freeze(['advance','return','explain','smile',...COUNT_ACTIONS,...SOCIAL_MOTIONS]);
export function fingerCount(action){const i=COUNT_ACTIONS.indexOf(action);return i<0?null:i+1;}
export function parseMotionIntent(value,{internal=false}={}){
 if(typeof value!=='string'||value.length>48)return null;
 const parts=value.split('+');
 if(parts.length===1)return SPEAKABLE_MOTIONS.includes(value)||internal&&['present-left','present-right'].includes(value)?parts:null;
 // One small sequence: walk, then gesture, optionally smile during the gesture.
 const smile=parts.at(-1)==='smile',actions=smile?parts.slice(0,-1):parts;
 const gesture=['explain',...COUNT_ACTIONS,...SOCIAL_MOTIONS].includes(actions.at(-1));
 if(gesture&&(actions.length===1&&smile||actions.length===2&&['advance','return'].includes(actions[0])))return parts;
 return null;
}
export function digitExtended(digit,count){
 const i=['Index','Middle','Ring','Pinky','Thumb'].indexOf(digit);
 return Number.isInteger(count)&&count>=1&&count<=5&&i>=0&&i<count;
}

export const STYLE_FEEDBACK=Object.freeze(['calmer','livelier','keep','reset']);
const finite=(v,min,max,def)=>typeof v==='number'&&Number.isFinite(v)?Math.max(min,Math.min(max,v)):def;
export function normalizeMotionStyle(raw={}){
 return {pace:finite(raw?.pace,.8,1.2,1),expressiveness:finite(raw?.expressiveness,.7,1.15,1),
 feedbackCount:Math.floor(finite(raw?.feedbackCount,0,100000,0))};
}
export function adaptMotionStyle(raw,feedback){
 if(!STYLE_FEEDBACK.includes(feedback))return null;
 const s=normalizeMotionStyle(raw);
 if(feedback==='reset')return normalizeMotionStyle();
 const step=.08/(1+.08*Math.min(20,s.feedbackCount));
 const dir=feedback==='calmer'?-1:feedback==='livelier'?1:0;
 return normalizeMotionStyle({pace:s.pace+dir*step,expressiveness:s.expressiveness+dir*step,feedbackCount:s.feedbackCount+1});
}
