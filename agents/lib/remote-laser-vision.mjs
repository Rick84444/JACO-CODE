// Read the canonical, already-authorized mission frame; never capture a new desktop or bypass its UI gate.
import { createHash } from 'node:crypto';
const MAX_BYTES = 2 * 1024 * 1024;
const MISSION = /^[A-Za-z0-9_.:-]{1,160}$/;
export const laserVisionTool = {
  name: 'remote_laser_vision',
  description: 'Read an opted-in, fresh Laser Vision PNG from the specified active desktop mission. No new capture or action.',
  inputSchema: { type:'object', properties:{missionId:{type:'string',pattern:MISSION.source}},required:['missionId'],additionalProperties:false },
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}
};
const failure = error => ({isError:true,content:[{type:'text',text:JSON.stringify({error})}]});
export async function readRemoteLaserFrame({enabled=false,args,runtimeUrl,token,fetchImpl=fetch,now=Date.now}={}) {
  if (!enabled) return failure('REMOTE_SCREEN_VIEW_DISABLED');
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length!==1 ||
      typeof args.missionId !== 'string' || !MISSION.test(args.missionId)) return failure('INVALID_MISSION_ID');
  try {
    const response=await fetchImpl(runtimeUrl+'/api/aura/desktop/live-frame',{method:'GET',headers:{'x-gateway-token':token,accept:'image/png'},redirect:'error',signal:AbortSignal.timeout(5000)});
    if (!response.ok) return failure('CANONICAL_FRAME_NOT_AUTHORIZED_OR_UNAVAILABLE');
    const h=response.headers;
    const missionId=h.get('x-jaco-mission-id'), sha256=h.get('x-jaco-frame-sha256'), at=h.get('x-jaco-frame-observed-at');
    const sessionId=Number(h.get('x-jaco-windows-session-id'));
    const fresh=()=>{const age=now()-Date.parse(at);return Number.isFinite(age)&&age>=0&&age<=12000;};
    if (h.get('content-type')?.split(';')[0].trim()!=='image/png' || missionId!==args.missionId ||
        !/^[a-f0-9]{64}$/.test(sha256||'') || !Number.isSafeInteger(sessionId)||sessionId<=0||!fresh()) {
      await response.body?.cancel(); return failure('FRAME_EVIDENCE_INVALID');
    }
    if (!response.body || Number(h.get('content-length'))>MAX_BYTES) {
      await response.body?.cancel(); return failure('FRAME_SIZE_INVALID');
    }
    const reader=response.body.getReader(), chunks=[]; let total=0;
    try {
      while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;
        if(total>MAX_BYTES){await reader.cancel();return failure('FRAME_SIZE_INVALID');}chunks.push(Buffer.from(value));}
    } finally {reader.releaseLock();}
    const png=Buffer.concat(chunks,total);
    if(png.length<24||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||
       createHash('sha256').update(png).digest('hex')!==sha256||!fresh()) return failure('FRAME_EVIDENCE_INVALID');
    return {content:[{type:'image',mimeType:'image/png',data:png.toString('base64')},
      {type:'text',text:JSON.stringify({missionId,sha256,at,sessionId,source:'canonical-mission-frame',actionDispatched:false})}]};
  } catch {return failure('CANONICAL_FRAME_UNAVAILABLE');}
}
