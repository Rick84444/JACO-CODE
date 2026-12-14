export const SYSTEM_INSIGHT_PATH='/api/aura/workbench/system-insight';
const SERVICES=Object.freeze({
  substrate:'JACO Runtime', workplace:'Workplace', seer:'SEER', novaBridge:'Nova bridge',
  gateway:'JACO gateway', cdpBridge:'CDP bridge', chromeCdp:'Browser discovery', ollama:'Local model adapter',
});
const STATES=new Set(['READY','REACHABLE','DISCOVERABLE','UNVERIFIED','NOT_SUPERVISED','NOT_CONNECTED','DISABLED','DOWN','AUTH_REQUIRED','UNHEALTHY','UNAVAILABLE']);
const WARN=new Set(['DOWN','AUTH_REQUIRED','UNHEALTHY','UNAVAILABLE','NOT_CONNECTED','UNVERIFIED']);
const numeric=(value,min,max)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max?Math.round(value):null;
const version=value=>typeof value==='string'&&/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value)?value:null;

/** Fixed projection. Never copies probe response bodies, actor names or optional status details. */
export function projectSystemInsight({services,resources,releaseVersion,profile}={}) {
  const reported=Object.keys(SERVICES).some(key=>typeof services?.[key]==='string'&&STATES.has(services[key].slice(0,40).split(' ')[0]));
  const states=Object.keys(SERVICES).map(id=>{
    const token=typeof services?.[id]==='string'?services[id].slice(0,40).split(' ')[0]:'';
    return {id,status:STATES.has(token)?token:'UNVERIFIED'};
  });
  return {evidence:reported?'RUNTIME_SELF_REPORT':'UNVERIFIED',
    releaseVersion:version(releaseVersion),profile:['lite','full'].includes(profile)?profile:null,
    resources:{cpuCores:numeric(resources?.cpuCores,1,4096),cpuLoadPct:numeric(resources?.cpuLoadPct,0,100),
      memoryUsedPct:numeric(resources?.memoryUsedPct,0,100),diskUsedPct:numeric(resources?.diskUsedPct,0,100)},
    services:states};
}

export function systemInsightRows(report) {
  if(report?.evidence!=='RUNTIME_SELF_REPORT'||!Array.isArray(report.services))return null;
  const keyed=Object.fromEntries(report.services.slice(0,8).filter(x=>x&&Object.hasOwn(SERVICES,x.id)).map(x=>[x.id,x.status]));
  const safe=projectSystemInsight({...report,services:keyed});
  if(safe.evidence!=='RUNTIME_SELF_REPORT')return null;
  const {cpuCores,cpuLoadPct,memoryUsedPct,diskUsedPct}=safe.resources;
  const pct=n=>n===null?'UNVERIFIED':n+'%';
  return [
    ['Runtime version',safe.releaseVersion??'UNVERIFIED'],['Execution profile',safe.profile??'UNVERIFIED'],
    ['CPU', (cpuCores===null?'UNVERIFIED':cpuCores+' cores')+' · '+pct(cpuLoadPct)+' load'],
    ['Memory used',pct(memoryUsedPct)],['Runtime volume used',pct(diskUsedPct)],
    ...safe.services.map(({id,status})=>[SERVICES[id],status]),
    ['Probe summary',safe.services.filter(({status})=>WARN.has(status)).length+' service signal(s) need attention or verification'],
    ['Operation history','UNVERIFIED · no operation receipt source is connected'],
  ];
}

export function renderSystemInsight(document,root,report) {
  const make=(tag,label)=>{const el=document.createElement(tag);el.textContent=label;return el;};
  root.replaceChildren(make('h3','JACO system insight'));
  const rows=systemInsightRows(report);
  const status=make('p',rows?'Read-only · runtime self-report; service health is not proof of a completed task.'
    :'UNVERIFIED · no scoped system-insight report from this runtime.');
  status.setAttribute('role','status');
  root.append(status);
  if(!rows)return;
  const details=make('dl','');
  for(const [label,value] of rows)details.append(make('dt',label),make('dd',value));
  root.append(details);
}
