// What the signed-in operator sees live on the Link page: load, what was done, what the assistants say, and the
// screen when it is switched on. Everything comes from existing sources; nothing here starts or changes work.
import os from 'node:os';
import { screenImage } from './liveImage.mjs';

const processKey = value => String(value || '').trim().toLowerCase().replace(/\.exe$/, '');
const cpuTimes = () => os.cpus().reduce((sum, { times }) => ({ idle: sum.idle + times.idle, all: sum.all + Object.values(times).reduce((a, b) => a + b, 0) }), { idle: 0, all: 0 });

/**
 * @param {{access:()=>string, receipts:()=>any[], team:()=>any, frame:()=>any, listWindows:()=>Promise<any>, imagesAllowed:()=>boolean,
 *   blockedProcesses?:string[], render?:(png:Buffer)=>any, cpu?:()=>{idle:number,all:number}, now?:()=>number}} deps
 */
export function createLiveView({ access, receipts, team, frame, listWindows, imagesAllowed, blockedProcesses = [], render = screenImage, cpu = cpuTimes, now = Date.now }) {
  const blocked = new Set(blockedProcesses.map(processKey));
  let load = { at: now(), times: cpu(), pct: null };
  let picture = { sha256: null, image: null }, cleanAt = null;

  // One shared measurement, so two open pages never measure over each other's short interval.
  const cpuPct = () => {
    if (now() - load.at < 1000) return load.pct;
    const times = cpu(), all = times.all - load.times.all;
    load = { at: now(), times, pct: all > 0 ? Math.round((1 - (times.idle - load.times.idle) / all) * 1000) / 10 : load.pct };
    return load.pct;
  };

  async function screen(have) {
    if (access() === 'off') return { state: 'OFF', reason: 'WORKSPACE_TOOLS_OFF' };
    if (!imagesAllowed()) return { state: 'OFF', reason: 'SCREEN_IMAGES_NOT_ALLOWED' };
    const live = frame();
    if (live?.state !== 'OK') return { state: 'OFF', reason: live?.error || 'LASER_VISION_STREAM_MISSING' };
    // Read after the frame and without a cache.
    const windows = await listWindows().catch(() => null);
    const list = windows?.ok && Array.isArray(windows.data?.windows) ? windows.data.windows : null;
    if (!list) { cleanAt = null; return { state: 'HIDDEN', reason: 'WINDOWS_NOT_READABLE' }; }
    if (list.some(w => blocked.has(processKey(w?.processName)))) { cleanAt = null; return { state: 'HIDDEN', reason: 'CREDENTIAL_WINDOW_OPEN' }; }
    // The frame must lie between two checks without a password manager, so one that was just closed is not shown either.
    const before = cleanAt; cleanAt = now();
    if (before === null || !(Date.parse(live.at) >= before)) return { state: 'CHECKING' };
    if (live.sha256 === have) return { state: 'SAME', sha256: live.sha256, at: live.at };
    if (picture.sha256 !== live.sha256) {
      try { picture = { sha256: live.sha256, image: render(live.png) }; }
      catch { return { state: 'OFF', reason: 'LASER_VISION_FRAME_UNREADABLE' }; }
    }
    if (!picture.image) return { state: 'OFF', reason: 'SCREEN_IMAGE_TOO_LARGE' };
    return { state: 'LIVE', sha256: live.sha256, at: live.at, width: picture.image.width, height: picture.image.height, mimeType: 'image/png', data: picture.image.png.toString('base64') };
  }

  return {
    async read({ image = false, have = null } = {}) {
      const total = os.totalmem(), free = os.freemem();
      let people;
      try { people = team(); } catch { people = { connected: false, paused: false, tasks: [], talk: [], error: 'TEAM_BOARD_UNAVAILABLE' }; }
      return {
        at: new Date(now()).toISOString(),
        load: { cpuPct: cpuPct(), cores: os.cpus().length, memoryUsedPct: Math.round((1 - free / total) * 1000) / 10, memoryFreeMb: Math.round(free / 1048576), memoryTotalMb: Math.round(total / 1048576) },
        done: access() === 'off' ? [] : receipts().slice(0, 30).map(r => ({ id: r.actionId, at: r.createdAt, type: r.type, label: String(r.label || '').slice(0, 200), status: r.status, verified: r.verified === true })),
        team: people,
        screen: image === true ? await screen(typeof have === 'string' ? have : null) : null,
      };
    },
  };
}
