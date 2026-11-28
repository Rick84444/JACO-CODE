// Small, presentation-only semantic vocabulary. Never interprets executable instructions.
export const COUNT_ACTIONS=Object.freeze(['show-one','show-two','show-three','show-four','show-five']);
export const SPEAKABLE_MOTIONS=Object.freeze(['advance','return','explain',...COUNT_ACTIONS]);
export function fingerCount(action){const i=COUNT_ACTIONS.indexOf(action);return i<0?null:i+1;}
export function parseMotionIntent(value,{internal=false}={}){
 if(typeof value!=='string'||value.length>40)return null;
 const parts=value.split('+');
 if(parts.length===1)return SPEAKABLE_MOTIONS.includes(value)||internal&&['present-left','present-right'].includes(value)?parts:null;
 // One small sequence: walk, then gesture. No repeats, arbitrary coordinates or tool calls.
 if(parts.length===2&&['advance','return'].includes(parts[0])&&['explain',...COUNT_ACTIONS].includes(parts[1]))return parts;
 return null;
}
export function digitExtended(digit,count){
 const i=['Index','Middle','Ring','Pinky','Thumb'].indexOf(digit);
 return Number.isInteger(count)&&count>=1&&count<=5&&i>=0&&i<count;
}
