// One selected ChatGPT plan authority; no credentials or provider proxy are exposed here.
// The Core session owns consent and refresh; workers only request bounded inference on loopback.
import { plannerChoiceFile, readPlannerChoice, validPlannerModelId } from './planner-choice.mjs';

export const CHATGPT_PLAN = 'chatgpt-plan';
export function selectedPlanModel(env=process.env, read=readPlannerChoice) {
  const choice=read(plannerChoiceFile(env));
  if (choice?.by !== 'operator' || choice.provider !== CHATGPT_PLAN) return null;
  if (!validPlannerModelId(choice.model)) throw Error('AURA_PLAN_MODEL_INVALID');
  return choice.model;
}

export function assertPlanAuthority({ status, choice, model, background=true }) {
  if (choice?.provider !== CHATGPT_PLAN || choice.by !== 'operator' || choice.model !== model)
    throw Error('AURA_PLAN_SELECTION_CHANGED');
  if (status?.use?.enabled !== true || status.use.model !== model)
    throw Error('AURA_PLAN_SELECTION_CHANGED');
  if (status.connected !== true || status.state !== 'connected') throw Error('SIWC_RECONNECT_REQUIRED');
  if (background && status.use.backgroundAllowed !== true) throw Error('SIWC_BACKGROUND_CONSENT_REQUIRED');
  return model;
}

export function isInternalPlanRequest(req) {
  const h=req?.headers||{};
  return /^(127(?:\.\d+){3}|::1|::ffff:127(?:\.\d+){3})$/.test(String(req?.socket?.remoteAddress||'')) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(String(h.host||'')) &&
    !h.origin && !h['cf-connecting-ip'] && !h['x-forwarded-for'] && !h['x-forwarded-host'] && !h.forwarded &&
    typeof h['x-gateway-token']==='string' && h['x-gateway-token'].length>0;
}

// The reservation is a local worker claim, not model input or new authority.
export function normalizeSelectedPlanReservation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key=>!['missionId','owner','token','steerVersion'].includes(key)) ||
      typeof value.missionId !== 'string' || !/^[A-Za-z0-9:_-]{1,240}$/.test(value.missionId) ||
      typeof value.owner !== 'string' || !value.owner || value.owner.length>200 ||
      typeof value.token !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.token) ||
      value.steerVersion!==0) throw Error('AURA_PLAN_RESERVATION_INVALID');
  return {missionId:value.missionId,owner:value.owner,token:value.token,steerVersion:0};
}

export function selectedPlanReservationForMission(mission,lease) {
  if (!lease || mission?.source!=='lite-goal' || mission.metadata?.parent ||
      mission.metadata?.executor!=='nova' || (mission.steering?.revision || 0)!==0) return null;
  return normalizeSelectedPlanReservation({missionId:mission.id,owner:lease.owner,token:lease.token,steerVersion:0});
}

export async function completeSelectedPlan({ model, system, user, image }, {
  runtimeUrl='http://127.0.0.1:3000',token='',fetchImpl=fetch,reservation=null,
}={}) {
  if (!validPlannerModelId(model)||typeof system!=='string'||typeof user!=='string') throw Error('AURA_PLAN_INPUT_INVALID');
  if (image) throw Error('AURA_PLAN_VISION_UNSUPPORTED');
  if (Buffer.byteLength(system+user,'utf8')>200000) throw Error('AURA_CHAT_PROMPT_TOO_LARGE');
  const url=new URL(runtimeUrl);
  if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||!token)
    throw Error('AURA_PLAN_LOCAL_CORE_REQUIRED');
  const response=await fetchImpl(url.origin+'/api/connected/nova/selected-plan-inference',{
    method:'POST',headers:{'content-type':'application/json','x-gateway-token':token},
    body:JSON.stringify({model,system,user,...(reservation!==null?{reservation:normalizeSelectedPlanReservation(reservation)}:{})}),redirect:'error',signal:AbortSignal.timeout(130000),
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok||result.ok!==true)throw Error(/^(?:AURA_|SIWC_)[A-Z0-9_]+$/.test(result.error||'')?result.error:'AURA_PLAN_INFERENCE_FAILED');
  if(result.provider!==CHATGPT_PLAN||result.model!==model||typeof result.text!=='string'||!result.text.trim())throw Error('AURA_PLAN_MODEL_RESULT_MISMATCH');
  return result;
}

/** Model identity is durable mission metadata, never a permission grant. */
export function explicitModelPin(choice) {
  return choice?.by==='operator' && typeof choice.provider==='string' && validPlannerModelId(choice.model)
    ? {provider:choice.provider,model:choice.model} : null;
}
export function assertMissionModelPin(mission, choice) {
  const pin=mission?.metadata?.modelPin;
  if (!pin) return;
  const current=explicitModelPin(choice);
  if (!current || current.provider!==pin.provider || current.model!==pin.model)
    throw Error('AURA_MISSION_MODEL_CHANGED');
}

/** Resolve the same operator selection as /api/aura/model, regardless of provider health.
 * A missing credential is a blocker for the selected route, not consent to another one.
 * @param {{ canonical?: any, requested?: { providerId: string, model: string } | null, planStatus?: any, background?: boolean }} [options]
 */
export function resolveAuraChatChoice({ canonical, requested = null, planStatus, background = false } = {}) {
  const pin = explicitModelPin(canonical);
  if (canonical?.by === 'operator' && !pin) throw Error('AURA_MODEL_SELECTION_REQUIRED');
  if (pin && requested && (requested.providerId !== pin.provider || requested.model !== pin.model))
    throw Error(pin.provider === CHATGPT_PLAN ? 'AURA_PLAN_SELECTION_CHANGED' : 'AURA_MODEL_SELECTION_CHANGED');
  const choice = pin ? { providerId: pin.provider, model: pin.model } : requested;
  if (pin?.provider === CHATGPT_PLAN || requested?.providerId === CHATGPT_PLAN) {
    if (!choice || choice.providerId !== CHATGPT_PLAN) throw Error('AURA_PLAN_SELECTION_CHANGED');
    assertPlanAuthority({ status: planStatus, choice: canonical, model: choice.model, background });
  }
  return choice;
}
