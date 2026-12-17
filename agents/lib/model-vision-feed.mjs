import { createHash } from 'node:crypto';
import { decodePng } from './laser-vision-perception.mjs';

const freshMs = 5000;
const maxBytes = 512 * 1024;
const endpoints = {
  openai: 'https://api.openai.com/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
};
const natural = value => Number.isSafeInteger(value) && value > 0;
const rectOk = r => r && [r.x, r.y].every(Number.isSafeInteger) && natural(r.width) && natural(r.height);
const sameRect = (a,b) => rectOk(a) && rectOk(b) && ['x','y','width','height'].every(k => a[k] === b[k]);

// Local operator opt-in, bound to one mission/window and the mission's pinned
// model. Nothing in a prompt, screen image or remote tool can set these values.
export function modelVisionFeedEnabled(env = process.env, mission = null) {
  return env.JACO_LASER_VISION_MODEL_FEED === '1' && !!mission?.id && mission.id === env.JACO_LASER_VISION_FEED_MISSION;
}

export function modelVisionTarget(mission, provider, allowedTasks, env = process.env, now = Date.now()) {
  if (!modelVisionFeedEnabled(env,mission) || env.NOVA_ALLOW_CLOUD_IMAGES !== '1' || mission.status !== 'ACTIVE' ||
      !allowedTasks?.includes('screenshot') || !provider?.chosen ||
      provider.name !== mission.metadata?.modelPin?.provider || provider.model !== mission.metadata?.modelPin?.model ||
      !endpoints[provider.name]) return null;
  if (provider.url !== endpoints[provider.name]) return null;
  const expiry = Date.parse(env.JACO_LASER_VISION_FEED_EXPIRES_AT || '');
  if (!(expiry > now && expiry - now <= 10 * 60_000)) return null;
  const hwnd = Number(env.JACO_LASER_VISION_FEED_HWND), pid = Number(env.JACO_LASER_VISION_FEED_PID);
  if (!natural(hwnd) || !natural(pid)) return null;
  const last = mission.receipts?.at(-1);
  if (last && (last.outcomeUnknown || last.ok !== true)) return null;
  const processName = String(env.JACO_LASER_VISION_FEED_PROCESS || '').toLowerCase().replace(/\.exe$/, '');
  if (!/^[a-z0-9_-]{2,64}$/.test(processName)) return null;
  return { hwnd, pid, processName };
}

const approvedObservation = (observation, binding) => {
  const w = observation?.window;
  return observation?.root && !observation.blocked && w?.hwnd === binding.hwnd &&
    w.processId === binding.pid && String(w.processName || '').toLowerCase().replace(/\.exe$/, '') === binding.processName && rectOk(w.rect) ? w.rect : null;
};

// The capture implementation may return only the named window's own surface.
// No fallback to a framebuffer, Desktop preview, other HWND, or an old image.
export async function collectModelVisionFrame({ mission, provider, allowedTasks, env = process.env,
  observe, capture, permitted = async () => false, stopped = () => true, now = Date.now }) {
  const binding = modelVisionTarget(mission,provider,allowedTasks,env,now());
  if (!binding || stopped()) return null;
  try {
    if (!await permitted(binding)) return null;
    const rect = approvedObservation(await observe(binding.hwnd),binding);
    if (!rect || stopped()) return null;
    const started = now();
    const result = await capture({ ...binding, ...rect });
    if (!result?.ok || result.scope !== 'window-only' || result.hwnd !== binding.hwnd ||
        result.pid !== binding.pid || !sameRect(rect,result.rect) || !natural(result.sessionId) ||
        !Buffer.isBuffer(result.bytes) || !result.bytes.length || result.bytes.length > maxBytes || stopped()) return null;
    if (result.bytes.length < 33 || result.bytes.readUInt32BE(16) > 800 || result.bytes.readUInt32BE(20) > 600) return null;
    const image = decodePng(result.bytes);
    if (!(image?.width > 0 && image?.height > 0 && image.width <= 800 && image.height <= 600)) return null;
    // Some composited apps expose a black surface through PrintWindow.
    // Uniform output is not evidence that the actual window is empty.
    let visible=false;
    for(let i=0;i<image.data.length && !visible;i+=image.channels){
      const samples=image.channels<3 ? 1 : 3;
      for(let j=0;j<samples;j++)if(image.data[i+j]!==image.data[j]){visible=true;break;}
    }
    if(!visible)return null;
    if (!sameRect(rect,approvedObservation(await observe(binding.hwnd),binding)) ||
        !await permitted(binding) || stopped() || now()<started || now()-started > freshMs ||
        !modelVisionTarget(mission,provider,allowedTasks,env,now())) return null;
    return {
      url:'data:image/png;base64,' + result.bytes.toString('base64'),
      sha256:createHash('sha256').update(result.bytes).digest('hex'),
      at:new Date(started).toISOString(), hwnd:binding.hwnd, width:image.width, height:image.height,
      sessionId:result.sessionId, capture:null, modelFeed:true,
    };
  } catch { return null; }
}
