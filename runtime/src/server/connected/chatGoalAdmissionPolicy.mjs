// Chat goal admission is not a provider grant. A direct operator command may be
// recorded when background inference is unavailable; all actual inference still
// has to pass the unchanged provider gate. Keep this control lane local.
export function isDirectLocalTaskRequest(req) {
  const h = req?.headers || {};
  if (req?.ideSession || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req?.socket?.remoteAddress)
      || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(h.host || '')
      || h['x-forwarded-for'] || h['x-forwarded-host'] || h.forwarded || h['cf-connecting-ip']
      || h['sec-fetch-site'] === 'cross-site' || typeof h.origin !== 'string') return false;
  try {
    const origin = new URL(h.origin);
    return ['http:','https:'].includes(origin.protocol) && origin.origin === h.origin && origin.host === h.host;
  } catch { return false; }
}

export function chatGoalAdmissionBlocker({checkBackgroundAuthority, directLocalCommand = false}) {
  try {
    checkBackgroundAuthority();
    return null;
  } catch (error) {
    // No model selection, disconnected provider, revoked use, or other error
    // becomes a permission grant. Even this one error only permits recording.
    if (directLocalCommand === true && error?.message === 'SIWC_BACKGROUND_CONSENT_REQUIRED') return error.message;
    throw Object.assign(error, {preDispatch: true});
  }
}

export async function admitChatGoal({input, blocker, admitOnly, submit}) {
  if (blocker === 'SIWC_BACKGROUND_CONSENT_REQUIRED') {
    return admitOnly(input);
  }
  if (blocker !== null) throw Error('AURA_CHAT_GOAL_BLOCKER_INVALID');
  return submit(input);
}
