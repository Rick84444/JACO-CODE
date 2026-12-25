// Read the current mission's shared-memory slice through the existing authenticated
// runtime API. A missing or unreadable memory is not evidence that it is empty.
export async function readGoalMemory(mission,{runtimeUrl='',token='',fetchImpl=globalThis.fetch}={}) {
  const unavailable={sharedMemory:[],sharedMemoryStatus:'UNAVAILABLE'};
  if(!runtimeUrl||!token||!/^mission-[A-Za-z0-9_.:-]+$/.test(String(mission?.id||'')))return unavailable;
  try {
    const response=await fetchImpl(String(runtimeUrl).replace(/\/$/,'')+`/api/connected/nova/missions/${encodeURIComponent(mission.id)}/preflight-context?memoryOnly=1`,{headers:{'x-gateway-token':token},signal:AbortSignal.timeout(2500)});
    if(!response.ok)return unavailable;
    const body=await response.json();const data=body?.context;
    if(body?.success!==true||data?.sharedMemoryStatus!=='READ'||!Array.isArray(data.sharedMemory))return unavailable;
    return {sharedMemory:data.sharedMemory.slice(-20),sharedMemoryStatus:'READ'};
  }catch{return unavailable;}
}
