// The Core worker route checks an optional direct-task reservation around the
// existing selected-plan inference. It is not a scoped provider grant: the
// caller supplies the unchanged standing-background authority check.
import { validPlannerModelId } from '../../../../agents/lib/planner-choice.mjs';
import { normalizeSelectedPlanReservation } from '../../../../agents/lib/plan-model-authority.mjs';

export function parseSelectedPlanInferenceInput(body) {
  const {model,system,user}=body || {};
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(k=>!['model','system','user','reservation'].includes(k))
    || !validPlannerModelId(model)||typeof system!=='string'||typeof user!=='string')
    throw Error('AURA_PLAN_INPUT_INVALID');
  if (Buffer.byteLength(system+user,'utf8')>200000) throw Error('AURA_CHAT_PROMPT_TOO_LARGE');
  const reservation=Object.hasOwn(body,'reservation') ? normalizeSelectedPlanReservation(body.reservation) : null;
  return {model,system,user,reservation};
}

export function verifyDirectNovaPlanReservation(control,model,claim) {
  try {
    // The workspace and identity come from the actual durable mission, not a
    // worker's asserted path, source, model pin or provider permission.
    const mission=control.get(claim.missionId);
    return control.assertDirectPlanInferenceReservation({
      goalId:mission.id,missionId:mission.id,workspace:mission.metadata?.projectRoot,model,
    },{owner:claim.owner,token:claim.token,steerVersion:claim.steerVersion});
  } catch {
    // Never echo raw bearer claims, arbitrary database errors or mission data.
    throw Error('AURA_PLAN_RESERVATION_INVALID');
  }
}

export async function runReservationBoundSelectedPlan({model,system,user,reservation}, {authorize,verifyReservation,complete}) {
  authorize();
  const before=reservation ? verifyReservation(model,reservation) : null;
  if (reservation && !before?.reservationId) throw Error('AURA_PLAN_RESERVATION_INVALID');
  // Explicit field selection: credentials are strictly Core-local and must
  // never travel to a model or appear in inference receipts.
  const result=await complete({model,system,user});
  authorize();
  if (reservation) {
    const after=verifyReservation(model,reservation);
    if (!after?.reservationId || after.reservationId!==before.reservationId)
      throw Error('AURA_PLAN_RESERVATION_INVALID');
  }
  return result;
}
