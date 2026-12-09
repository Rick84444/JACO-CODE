import { operationKnowledgeFor } from './cognitive-operation-knowledge.mjs';
// Deterministic, bounded chat preparation. No tool dispatch, provider call,
// permission inference, persistence, or private-memory fetch occurs here.
const clip=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
const stop=new Set('vad hur var varför vilken vilket vilka kan ska skulle vi jag du det den att med som och för en ett är om har till på av the what how why where which can could should we you is are of to a an for and do did was from'.split(' '));
const words=v=>[...new Set(clip(v,8000).normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu)||[])].filter(w=>!stop.has(w));
const asObject=v=>{if(v&&typeof v==='object'&&!Array.isArray(v))return v;if(typeof v==='string'&&v.length<=120000){try{const x=JSON.parse(v);return x&&typeof x==='object'&&!Array.isArray(x)?x:null}catch{}}return null};
const active=s=>['ACTIVE','RUNNING','READY','BLOCKED','PAUSED'].includes(String(s||'').toUpperCase());
const labels={
  recall:/\b(minns|minnet|minne|tidigare|historik|remember|recall|history|previous)\b/iu,
  orientation:/\b(gameboard|intuition(?:en|er)?|delmål|nästa steg|var är vi|var står vi|goal|subgoal|next step|progress)\b/iu,
  analysis:/\b(varför|hur|jämför|utveckla|analysera|förslag|hypotes|why|how|compare|analy[sz]e|hypothesis)\b/iu,
  code:/\b(kod|code|runtime|bugg|debug|implementera|implementation|architecture|arkitektur)\b/iu,
  reflection:/\b(reflektion|reflektera|känsla|känner|feeling|reflection)\b/iu,
};
export function prepareCognitiveChat({message,strategicContext,ragContext}={}){
  const query=clip(message,8000);
  const routes=Object.entries(labels).filter(([,re])=>re.test(query)).map(([key])=>key);
  // A greeting or unrelated question does not receive unsolicited project context.
  const operations=operationKnowledgeFor(query);
  if(!routes.length&&!operations.length)return null;
  if(operations.length)routes.push('operations');
  const terms=words(query).slice(0,20);
  const state=asObject(strategicContext);
  const graphs=Array.isArray(state?.graphs)?state.graphs.slice(0,100):[];
  // A live observed board is already available through the existing authorized
  // chat context. Never invent a root from the latest message.
  const matches=graphs.map(g=>{
    if(!g||typeof g!=='object')return null;
    const goal=clip(g.intuition||g.objective||g.title,180);
    const id=clip(g.intuitionId||g.id,100);
    if(!id||!goal)return null;
    const nodes=Array.isArray(g.nodes)?g.nodes.slice(0,100):[];
    const current=nodes.filter(n=>['ACTIVE','RUNNING','IN_PROGRESS'].includes(String(n?.status||'').toUpperCase()));
    const next=nodes.filter(n=>String(n?.status||'').toUpperCase()==='READY');
    const hay=new Set(words([goal,g.objective,g.title,...nodes.map(n=>[n?.title,n?.objective].join(' '))].join(' ')));
    const score=terms.filter(t=>hay.has(t)).length;
    return {id,goal,status:clip(g.status,40)||'UNKNOWN',score,current:current.slice(0,2).map(n=>clip(n.title||n.objective,90)),next:next.slice(0,2).map(n=>clip(n.title||n.objective,90))};
  }).filter(Boolean);
  let selected=matches.filter(g=>g.score>0).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,2);
  if(!selected.length&&routes.includes('orientation')){
    const candidates=matches.filter(g=>active(g.status));
    if(candidates.length===1)selected=candidates;
  }
  // Existing provider-visible context may be ranked, but private stores are not
  // accessed or expanded by this preflight. Do not copy document text again.
  const hints=Array.isArray(ragContext)?ragContext.slice(0,20).map((r,index)=>{
    const source=clip(r?.source||r?.type,70);
    const hay=new Set(words(typeof r?.content==='string'?r.content:''));
    return {index,source,score:terms.filter(t=>hay.has(t)).length};
  }).filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,2):[];
  const steps=[];
  if(routes.includes('recall'))steps.push('Use relevant available memory; distinguish missing history from fact.');
  if(routes.includes('orientation'))steps.push('Anchor to the observed root and current node; distinguish proposals from verified progress.');
  if(routes.includes('analysis'))steps.push('Compare plausible explanations or options, then state a concrete conclusion.');
  if(routes.includes('reflection'))steps.push('Separate expressed feelings, interpretation and factual claims.');
  if(routes.includes('code'))steps.push('Distinguish source evidence, proposed code and verified execution.');
  return {schema:'jaco.chat-preflight/v1',routes,boardStatus:clip(state?.status,40)||'UNAVAILABLE',candidates:selected,matchingContext:hints,steps,operations};
}
export function formatCognitiveChat(prepared,maxChars=1000){
  if(!prepared)return '';
  const out=structuredClone(prepared);
  let value=JSON.stringify(out);
  while(value.length>maxChars&&out.matchingContext.length){out.matchingContext.pop();value=JSON.stringify(out)}
  while(value.length>maxChars&&out.candidates.length){out.candidates.pop();value=JSON.stringify(out)}
  while(value.length>maxChars&&out.steps.length){out.steps.pop();value=JSON.stringify(out)}
  while(value.length>maxChars&&out.operations?.length>1){out.operations.pop();value=JSON.stringify(out)}
  return value.length<=maxChars?value:'';
}
