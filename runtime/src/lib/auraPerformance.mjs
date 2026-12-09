import {speechParts} from './speechParts.mjs';
import {extractWorkspaceActions,workspaceReplyText,STAGE_PANELS,isStageMotion} from './workspaceActions.mjs';
export const PRESENTATION_TONES=Object.freeze(['neutral','warm','focused','concerned']);
export const PERFORMANCE_INSTRUCTION='Body language: optionally put [[jaco:expression warm]] (smile), focused, concerned or neutral on its own line before a sentence. Motion uses [[jaco:motion show-four]] (one to five fingers), advance, return, explain, smile, wave, nod, shake-head, point, shrug, or advance+show-four+smile (walk, then show four fingers while smiling). The smile suffix follows the gesture even after speech ends. One motion cue, at most three total; no joint coordinates, extra tools or extra calls. Never use directives inside examples or code. These are presentation only, not facts, permissions or completion.';
// A speech plan is transient. A directive is a cue for the next spoken segment,
// never a shell action, free-form animation or permission to operate the device.
export function createPerformancePlan(raw,{allowStage=true,enabled=true}={}){
  const source=String(raw||'');
  const text=workspaceReplyText(source);
  const parts=[];
  let buffer=[],pending=[],fence=false,focusCount=0,toneCount=0,motionCount=0,total=0;
  function flush(){
    const spoken=speechParts(extractWorkspaceActions(buffer.join('\n')).text);
    buffer=[];
    if(!spoken.length)return;
    for(let i=0;i<spoken.length;i++)parts.push({text:spoken[i],cues:i===0?pending:[]});
    pending=[];
  }
  const lines=source.split(/\r?\n/);
  for(let n=0;n<lines.length;n++){
    const line=lines[n];
    if(/^\s*```/.test(line)){fence=!fence;buffer.push(line);continue;}
    // Models often open a spoken line with the cue. It is read as the cue followed by that text; a cue that is
    // quoted, indented as code or placed inside a sentence stays text.
    const lead=!fence&&/^ {0,3}(\[\[jaco:(?:focus|motion|expression)\s+[a-z+-]+\]\])[ \t]*(?=\S)/i.exec(line);
    if(lead){lines.splice(n,1,lead[1],line.slice(lead[0].length));n--;continue;}
    const match=!fence&&/^\s*\[\[jaco:(focus|motion|expression|open)\s+([a-z+-]+)\]\]\s*$/i.exec(line);
    if(!match){buffer.push(line);continue;}
    flush();
    if(!enabled||total>=3)continue;
    const kind=match[1].toLowerCase(),value=match[2].toLowerCase();
    let cue=null;
    if(kind==='open'&&allowStage&&value==='code')cue={type:'open',value};
    if(kind==='focus'&&allowStage&&STAGE_PANELS.includes(value)&&focusCount<2){focusCount++;cue={type:'focus',value};}
    if(kind==='motion'&&isStageMotion(value)&&motionCount<1){motionCount++;cue={type:'motion',value};}
    if(kind==='expression'&&PRESENTATION_TONES.includes(value)&&toneCount<2){toneCount++;cue={type:'expression',value};}
    if(cue){pending.push(cue);total++;}
  }
  flush();
  // A dangling cue has no corresponding spoken text. Never execute it.
  return {text,parts:parts.length?parts:speechParts(text).map(text=>({text,cues:[]}))};
}
const cache=new Map();
export function rememberPerformancePlan(id,raw,enabled=true){
  if(typeof id!=='string'||!id)return;
  cache.delete(id);cache.set(id,{plan:createPerformancePlan(raw,{allowStage:false,enabled}),at:Date.now()});
  while(cache.size>16)cache.delete(cache.keys().next().value);
}
export function takePerformancePlan(id,text){
  const entry=cache.get(id);cache.delete(id);
  if(entry&&Date.now()-entry.at<120000&&entry.plan.text===text)return entry.plan;
  return createPerformancePlan(text,{allowStage:false,enabled:false});
}
export function createCueGate(dispatch){
  let generation=0,seen=new Set();
  return {begin(){seen=new Set();return ++generation;},cancel(){generation++;seen.clear();},
    play(token,index,cues){
      if(token!==generation||seen.has(index)||!Number.isInteger(index)||index<0)return false;
      seen.add(index);for(const cue of cues||[])dispatch(cue);return true;
    }};
}
