function check(ok){if(!ok)throw Error('PORTAL_NOT_VERIFIED')}
async function sample(api){
  const w=await api.windows.getCurrent();
  check(w.focused && Number.isSafeInteger(w.id) && w.id>0 && !w.incognito);
  const tabs=await api.tabs.query({active:true,windowId:w.id});
  check(tabs.length===1);
  const t=tabs[0];
  check(t.active && !t.incognito && t.windowId===w.id && t.status==='complete' &&
    !t.pendingUrl && Number.isSafeInteger(t.id) && t.id>0);
  const url=new URL(t.url);
  check(url.origin==='https://platform.openai.com' && !url.username && !url.password &&
    url.href===url.origin+url.pathname && /^\/(?:apps|plugins)(?:\/|$)/.test(url.pathname));
  const frame=await api.webNavigation.getFrame({tabId:t.id,frameId:0});
  check(frame?.url===t.url && frame.frameType==='outermost_frame' &&
    frame.documentLifecycle==='active' && typeof frame.documentId==='string' && frame.documentId.length);
  return {windowId:w.id,tabId:String(t.id),documentId:frame.documentId,url:t.url};
}
export async function observe(api){
  const a=await sample(api),b=await sample(api);
  check(Object.keys(a).every(k=>a[k]===b[k]));
  return {tabId:b.tabId,documentId:b.documentId,url:b.url};
}
