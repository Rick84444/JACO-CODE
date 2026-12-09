// Operator-only presentation of what Aura's Laser Vision sees. This route never captures the
// screen or dispatches input. It serves, in order of preference:
//   1. the newest frame of the executor's continuous perception loop (verified against its own
//      hash and at most a few seconds old), so the operator watches Aura work as she works;
//   2. otherwise the canonical mission's latest attested PNG screenshot receipt.
// An authorized desktop operator must explicitly enable remote screen viewing either way.
import { freshMissionFrame } from './mission-screen-frame.mjs';
import { readPublishedFrame } from './laser-vision-perception.mjs';

export function readAuraDesktopLiveFrame({mission, file, streamDir = null, env = process.env, now = Date.now(), read, stat} = {}) {
  if (env.JACO_AURA_DESKTOP_SCREEN_VIEW !== '1') {
    return { ok:false, reason:'DESKTOP_SCREEN_VIEW_NOT_ENABLED' };
  }
  // Aura's continuous view is shown whether or not a mission is running: the operator watches her desktop.
  if (streamDir) {
    const live = readPublishedFrame(streamDir, { now, maxAgeMs:3000, ...(read ? {read} : {}) });
    if (live) {
      return { ok:true, source:'continuous', png:live.png, at:live.at, sha256:live.sha256, seq:live.seq,
        missionId:mission?.id ?? null, sessionId:live.sessionId, changed:live.changed };
    }
  }
  if (!mission || mission.status !== 'ACTIVE' || (mission.metadata?.executor ?? mission.executor) !== 'desktop-agentos') {
    return { ok:false, reason:'NO_ACTIVE_DESKTOP_MISSION' };
  }
  const options = { now, maxAgeMs:12000, ...(read ? {read} : {}), ...(stat ? {stat} : {}) };
  const frame = freshMissionFrame(mission, file, options);
  if (!frame) return { ok:false, reason:'NO_FRESH_VERIFIED_LASER_VISION_FRAME' };
  if (!Number.isSafeInteger(frame.sessionId) || frame.sessionId <= 0) return {ok:false,reason:'DESKTOP_FRAME_SESSION_UNVERIFIED'};
  if (!frame.url.startsWith('data:image/png;base64,')) return { ok:false, reason:'DESKTOP_FRAME_INVALID' };
  return {
    ok:true, source:'mission-screenshot', png:Buffer.from(frame.url.slice('data:image/png;base64,'.length), 'base64'),
    at:frame.at, sha256:frame.sha256, missionId:mission.id, sessionId:frame.sessionId,
  };
}
