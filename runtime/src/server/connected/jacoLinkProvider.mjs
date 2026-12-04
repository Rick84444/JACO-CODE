const providerId = v => typeof v === 'string' && /^[a-z0-9][a-z0-9_.-]{0,40}$/i.test(v);
const modelId = v => typeof v === 'string' && /^[a-z0-9][a-z0-9_.:/@+\-]{0,149}$/i.test(v) && !v.includes('://');

export function publicLinkProviderState(state) {
  const locked = state?.choice?.by === 'environment';
  const allowed = (Array.isArray(state?.choices) ? state.choices : []).filter(c => providerId(c?.provider) && c.usable === true);
  const choices = allowed.map(c => ({
    provider: c.provider,
    paid: c.paid === true,
    models: [...new Set((Array.isArray(c.models) ? c.models : []).filter(modelId))].slice(0, 40),
  })).filter(c=>c.models.length>0).sort((a,b)=>Number(a.paid)-Number(b.paid)).slice(0,24);
  const choice = providerId(state?.choice?.provider) && modelId(state?.choice?.model)
    ? {provider:state.choice.provider,model:state.choice.model} : null;
  return {success:true,locked,choice,choices};
}

export function linkProviderSelection({ read, activate }) {
  let changing = false;
  return {
    async state(){return publicLinkProviderState(await read());},
    async change(input){
      if (!input || Object.keys(input).length !== 2 || !Object.hasOwn(input,'provider') || !Object.hasOwn(input,'model')
          || !providerId(input.provider) || !modelId(input.model))
        return {status:400,body:{success:false,error:'LINK_PROVIDER_SELECTION_INVALID'}};
      if (changing) return {status:409,body:{success:false,error:'LINK_PROVIDER_CHANGE_IN_FLIGHT'}};
      changing=true;
      try {
        const {provider,model}=input;
        const before=publicLinkProviderState(await read());
        if (before.locked) return {status:409,body:{success:false,error:'PLANNER_ENV_PRIMARY_AUTHORITATIVE'}};
        if (!before.choices.some(c=>c.provider===provider&&c.models.includes(model)))
          return {status:403,body:{success:false,error:'LINK_PROVIDER_NOT_AVAILABLE'}};
        if (before.choice?.provider===provider&&before.choice.model===model) return {status:200,body:{...before,unchanged:true}};
        await activate({provider,model});
        const after=publicLinkProviderState(await read());
        if (after.choice?.provider!==provider||after.choice.model!==model)
          return {status:409,body:{success:false,error:'LINK_PROVIDER_RESULT_NOT_CONFIRMED'}};
        return {status:200,body:after};
      }catch(e){
        const err=String(e?.message||'');
        return {status:err==='PLANNER_ENV_PRIMARY_AUTHORITATIVE'?409:422,body:{success:false,error:
          err==='PLANNER_ENV_PRIMARY_AUTHORITATIVE'?err:err.startsWith('PLANNER_MODEL_TEXT_PROBE_FAILED:')?'LINK_PROVIDER_PROBE_FAILED':'LINK_PROVIDER_CHANGE_FAILED'}};
      }finally{changing=false;}
    }
  };
}
