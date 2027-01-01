// Read-only preflight probes. One failed request must not hide another endpoint's
// identity/access blocker. Only fixed diagnostic labels and HTTP status persist.
const ROLES = new Set(['RUNTIME_IDENTITY','MISSION_CONTEXT']);
const KINDS = new Set(['OK','TIMEOUT','TRANSPORT','HTTP_ERROR','INVALID_JSON','INVALID_RESPONSE']);
const transientStatus = status => [408,429,500,502,503,504,507].includes(status);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function sanitizePreflightEndpointDiagnostics(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(item=>ROLES.has(item?.role)&&KINDS.has(item?.kind)).slice(0,2).map(item=>({
    role:item.role,kind:item.kind,
    ...(Number.isInteger(item.status)&&item.status>=100&&item.status<=599?{status:item.status}:{}),
  }));
}

async function probe(role, request, validate) {
  const hard = role==='RUNTIME_IDENTITY'?'RUNTIME_IDENTITY_UNVERIFIED':'MISSION_CONTEXT_UNAVAILABLE';
  const failure=(kind,blocker,status)=>({value:null,blocker,diagnostic:{role,kind,...(Number.isInteger(status)&&status>=100&&status<=599?{status}:{})}});
  let response;
  try { response=await request(); }
  catch(error) {
    return failure(['TimeoutError','AbortError'].includes(error?.name)?'TIMEOUT':'TRANSPORT','RUNTIME_PREFLIGHT_UNAVAILABLE');
  }
  if (!response || !Number.isInteger(response.status)||typeof response.ok!=='boolean') return failure('INVALID_RESPONSE',hard);
  if (!response.ok || response.status<200 || response.status>=300)
    return failure('HTTP_ERROR',transientStatus(response.status)?'RUNTIME_PREFLIGHT_UNAVAILABLE':hard,response.status);
  let value;
  try { value=await response.json(); } catch { return failure('INVALID_JSON','RUNTIME_PREFLIGHT_UNAVAILABLE',response.status); }
  if (!validate(value)) return failure('INVALID_RESPONSE',hard,response.status);
  return {value,blocker:null,diagnostic:{role,kind:'OK',status:response.status}};
}

export async function inspectCodingPreflightEndpoints({identityRequest,contextRequest=null}) {
  const [identity,knowledge]=await Promise.all([
    probe('RUNTIME_IDENTITY',identityRequest,v=>object(v)&&v.success===true&&typeof v.product==='string'&&v.product.length>0&&typeof v.version==='string'&&v.version.length>0),
    contextRequest===null?Promise.resolve(null):probe('MISSION_CONTEXT',contextRequest,v=>object(v)&&v.success===true&&object(v.context)),
  ]);
  const results=[identity,knowledge].filter(Boolean);
  return {identity:identity.value,knowledge:knowledge?.value||null,
    blockers:[...new Set(results.map(r=>r.blocker).filter(Boolean))],
    endpointDiagnostics:results.map(r=>r.diagnostic)};
}
