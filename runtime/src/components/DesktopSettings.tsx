import React, { useEffect, useState } from 'react';
import { useUiLanguage } from '../i18n/UiLanguage';

export function DesktopSettings() {
  const {tr}=useUiLanguage();
  const [available,setAvailable]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    // Remote IDE sessions serve the IDE at / and do not have a Desktop.
    fetch('/stage.js',{method:'HEAD',cache:'no-store',signal:controller.signal})
      .then(r=>{if(!controller.signal.aborted)setAvailable(r.ok && /javascript/i.test(r.headers.get('content-type')||''));})
      .catch(()=>{});
    return ()=>controller.abort();
  },[]);
  return <div className="space-y-2 rounded-lg border border-sky-900 bg-slate-950/60 p-3 text-sm text-neutral-200">
    <p>{tr('Modeller ansluts i JACO Desktop på värddatorn. IDE följer runtime.', 'Connect models in JACO Desktop on the host computer. The IDE follows the runtime.')}</p>
    {available && <a className="text-sky-300 underline" href="/#models" target="_blank" rel="noopener" onClick={event=>{
      if (window.parent === window) return;
      try {
        const parentDoc=window.parent.document;
        if(parentDoc.getElementById('ideFrame')!==window.frameElement)return;
        if(!parentDoc.dispatchEvent(new CustomEvent('jaco:desktop-settings',{cancelable:true})))event.preventDefault();
      } catch { /* Cross-origin frames cannot control Desktop. */ }
    }}>{tr('Öppna Desktop på värddatorn','Open Desktop on this computer')}</a>}
  </div>;
}
