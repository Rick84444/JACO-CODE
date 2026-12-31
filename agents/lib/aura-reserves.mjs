import fs from 'node:fs';
import path from 'node:path';

// Machine owner configuration, outside the project. A connected key alone is not consent.
export function approvedProviders(env=process.env) {
  try {
    if (!env.LOCALAPPDATA || !path.isAbsolute(env.LOCALAPPDATA)) return [];
    const file=path.join(env.LOCALAPPDATA,'JACO','aura-reserves.json');
    const config=JSON.parse(fs.readFileSync(file,'utf8'));
    if (config.version!==1 || !Array.isArray(config.providers)) return [];
    const disabled=new Set((env.JACO_DISABLED_PROVIDERS||'').split(',').map(s=>s.trim()));
    return [...new Set(config.providers)].filter(id=>typeof id==='string' && /^[a-z0-9-]{1,48}$/.test(id) && !disabled.has(id)).slice(0,8);
  } catch { return []; }
}

export function retryableInference(error) {
  return /^(?:PROVIDER_HTTP_(?:401|402|403|404|408|429|5\d\d)|SIWC_(?:RESPONSE_FAILED|PLAN_LIMIT)|AURA_PROVIDER_CREDENTIAL_MISSING|AURA_EMPTY_REPLY|PROVIDER_(?:TIMEOUT|UNAVAILABLE|KEY_MISSING)|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT)(?:$|[: ])/i.test(String(error?.message||error)) ||
    error?.name==='TimeoutError';
}

// A fixed OpenRouter free variant is a zero-charge request, not permission to move it to a paid default.
export function exactFreeRoute(providerId, model) {
  return providerId === "openrouter" && /:free$/i.test(String(model));
}

export function fixedFreePin(choice) {
  return choice?.by === "operator" && exactFreeRoute(choice.provider, choice.model) ? {provider: choice.provider, model: choice.model} : null;
}
export function assertFixedFreePin(pin, choice, route=null) {
  if (!pin) return;
  if (choice?.by !== "operator" || choice.provider !== pin.provider || choice.model !== pin.model || (route && (route.name !== pin.provider || route.model !== pin.model))) throw Error("AURA_MISSION_MODEL_CHANGED");
}
export function fixedFreeBlock(reason) {
  const safe = ["OUTCOME_UNKNOWN","LIMIT_REACHED","UNAVAILABLE"].includes(reason) ? reason : "OUTCOME_UNKNOWN";
  return Error("AURA_SELECTED_MODEL_UNAVAILABLE:FIXED_FREE_ROUTE_"+safe);
}

export function assertFixedFreeReply(pin, message) {
  if (!pin) return;
  if (!(typeof message?.content === "string" && message.content.trim()) && !(Array.isArray(message?.tool_calls) && message.tool_calls.length)) throw fixedFreeBlock("OUTCOME_UNKNOWN");
}

const parked=new Map();
// Retry only inference. Never call the enclosing turn, submit a goal or run tools here.
export async function inferWithReserves(primary, {catalog,complete,approved=approvedProviders,current,now=Date.now,onSwitch=(_receipt)=>{}}) {
  if (exactFreeRoute(primary.providerId, primary.model)) {
    if (!current()) throw Error("AURA_MODEL_SELECTION_CHANGED");
    const result = await complete(primary);
    if (!current()) throw Error("AURA_MODEL_SELECTION_CHANGED");
    if (!result?.text?.trim()) throw Error("AURA_EMPTY_REPLY");
    return result;
  }
  const ids=approved();
  if (!ids.includes(primary.providerId)||ids.length<2) return complete(primary);
  const routes=[primary];
  for(const id of ids){
    if(id===primary.providerId)continue;
    const entry=catalog.find(p=>p.id===id&&p.credentialReady&&p.defaultModel);
    if(entry)routes.push({providerId:id,model:entry.defaultModel});
  }
  let failure;
  for(const route of routes){
    if(!current())throw Error('AURA_MODEL_SELECTION_CHANGED');
    if(route!==primary&&!approved().includes(route.providerId))continue;
    const key=JSON.stringify([route.providerId,route.model]);
    if((parked.get(key)||0)>now() && routes.length>1)continue;
    let result;
    try{
      result=await complete(route);
      if(!result?.text?.trim())throw Error(result?.costStatus==='OUTCOME_UNKNOWN' ? 'AURA_PROVIDER_OUTCOME_UNKNOWN' : 'AURA_EMPTY_REPLY');
    }catch(error){
      if(!retryableInference(error))throw error;
      if(parked.size>=128)parked.delete(parked.keys().next().value);
      parked.set(key,now()+60000);
      failure=error;
      continue;
    }
    if(!current())throw Error('AURA_MODEL_SELECTION_CHANGED');
    if(route!==primary)onSwitch({from:primary.providerId,to:route.providerId,model:route.model});
    return result;
  }
  throw failure||Error('PROVIDER_UNAVAILABLE');
}
