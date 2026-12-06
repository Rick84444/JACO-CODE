// Bounded, process-local observations; these are routing decisions, not proof of completed inference.
const decisions=[];
export function recordComputeDecision(decision,request){
  decisions.unshift({at:new Date().toISOString(),model:String(request.model||'').slice(0,120),workload:request.workload||null,mode:decision.mode,reason:decision.reason,samples:decision.samples||0});
  if(decisions.length>20) decisions.length=20;
}
export function computeDecisionSnapshot(){return decisions.map(item=>({...item}));}
