import React,{useEffect,useState} from 'react';
import {useUiLanguage} from '../i18n/UiLanguage';
type Sample={observedAt:string;cpu:number|null;ramUsedMiB:number;ramTotalMiB:number;runtimeRssMiB:number;gpu:number|null;mode:string;decisions:{at:string;model:string;mode:string;reason:string;samples:number}[]};
export function HardwareTerminal(){
 const {tr}=useUiLanguage();
 const [sample,setSample]=useState<Sample|null>(null);
 const [error,setError]=useState(false);
 useEffect(()=>{
  let disposed=false,busy=false;let controller:AbortController|null=null;
  const poll=async()=>{
   if(disposed||busy||document.visibilityState!=='visible')return;
   busy=true;controller=new AbortController();
   const timeout=window.setTimeout(()=>controller?.abort(),4000);
   try{
    const r=await fetch('/api/aura/workbench/hardware',{credentials:'same-origin',cache:'no-store',signal:controller.signal});
    const d=await r.json();if(!r.ok||d.success!==true)throw Error('UNAVAILABLE');
    if(!disposed){setSample(d.sample);setError(false);}
   }catch{if(!disposed)setError(true);}
   finally{window.clearTimeout(timeout);busy=false;controller=null;}
  };
  void poll();const timer=window.setInterval(()=>void poll(),5000);
  document.addEventListener('visibilitychange',poll);
  return()=>{disposed=true;controller?.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',poll);};
 },[]);
 const ram=sample&&sample.ramTotalMiB>0?100*sample.ramUsedMiB/sample.ramTotalMiB:null;
 const meter=(name:string,value:number|null,detail:string)=><div className="mb-3"><div className="flex justify-between gap-2"><strong>{name}</strong><span>{value===null?tr('Ej mätbar','Unavailable'):value.toFixed(1)+'%'}</span></div>{value!==null&&<progress className="w-full accent-sky-400" max={100} value={Math.max(0,Math.min(100,value))}/>}<div className="text-neutral-400">{detail}</div></div>;
 return <div data-testid="hardware-terminal" className="p-3 overflow-auto min-h-0 flex-1 text-xs font-mono text-neutral-200">
 <p role="status" className={error?'text-amber-400':'text-sky-300'}>{error?tr('Anslutning bruten – senaste mätning','Disconnected – last observation'):sample?tr('LIVE · observerad systemdata','LIVE · observed system data'):tr('Inväntar mätning','Waiting for measurement')}</p>
 {sample&&<><p className="mb-3 text-neutral-400">{new Date(sample.observedAt).toLocaleTimeString()}</p>
 {meter('CPU',sample.cpu,tr('Systemets logiska kärnor','System logical cores'))}
 {meter('RAM',ram,sample.ramUsedMiB+' / '+sample.ramTotalMiB+' MiB')}
 {meter('GPU',sample.gpu,tr('Ingen verifierad GPU-räknare','No verified GPU counter'))}
 <p>JACO RSS: {sample.runtimeRssMiB} MiB</p>
 <p className="mt-4 text-sky-300">Adaptive Compute: {sample.mode}</p>
 <p className="text-neutral-400">{tr('Observerade routingbeslut, inte bekräftade inferensresultat.','Observed routing decisions, not confirmed inference results.')}</p>
 {!sample.decisions.length&&<p>{tr('Inga routingbeslut observerade i denna process.','No routing decisions observed in this process.')}</p>}
 <ol>{sample.decisions.map((d,i)=><li className="border-b border-neutral-800 py-2" key={d.at+i}>{new Date(d.at).toLocaleTimeString()} · {d.model} · {d.mode}<br/>{d.reason} ({d.samples})</li>)}</ol></>}
 </div>;
}
