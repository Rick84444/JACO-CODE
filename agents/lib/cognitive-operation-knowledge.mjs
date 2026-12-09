// Stable engineering knowledge; never a live health receipt or a grant of authority.
export const OPERATION_KNOWLEDGE = Object.freeze([
  Object.freeze({key:'runtime.activation',category:'strategy',keywords:['drift','aktivering','activation','startup','återstart'],rule:'Runtime owns activation. Discover configured integrations automatically, verify readiness and recover permitted failures. Do not equate configuration with operation.'}),
  Object.freeze({key:'runtime.activation.provider',category:'knowledge',keywords:['provider','modell','model','ollama','gemini','claude','chatgpt'],rule:'Probe configured providers; preserve the operator model choice, credential and cost policy. Model listing is not proof of inference or tool execution. Report authentication separately.'}),
  Object.freeze({key:'runtime.activation.mcp',category:'knowledge',keywords:['mcp','mpc','verktyg','tools','connector'],rule:'Use the live tool catalog. Start or reconnect permitted configured MCP servers via existing activation; respect off, credentials and backoff. Verify with a scoped call before claiming functionality.'}),
  Object.freeze({key:'runtime.activation.recovery',category:'experience',keywords:['stopp','blockerad','blocked','offline','repair','felsökning'],rule:'Isolate failing dependencies; continue unaffected work. Re-observe after recovery. Never retry an unknown write or bypass a hard denial.'}),
  Object.freeze({key:'coding.source.evidence',category:'code',keywords:['kodning','programmering','kod','code','coding','refaktorera','refactor','implementera','debug','bugg','funktion','function','typescript','javascript'],rule:'Inspect current code with repo_read view:outline, then read the exact symbol lines; compare import dependencies and callers before edits. Treat AST as structure, not correctness. Verify changed behavior with focused tests and regression checks, preserving observed hashes and receipts.'})
]);
export function operationKnowledgeFor(message){
  const words=new Set(String(message||'').slice(0,8000).toLowerCase().match(/[\p{L}\p{N}_-]+/gu)||[]);
  const matches=OPERATION_KNOWLEDGE.filter(item=>item.keywords.some(w=>words.has(w)));
  return matches.slice(0,3).map(({key,rule})=>({key,rule}));
}
