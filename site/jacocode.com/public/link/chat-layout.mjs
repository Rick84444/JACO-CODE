const KEY = 'jaco.link.chat-height.v1';
export function chatHeightLimits(viewportHeight) {
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 640;
  const max = Math.min(780, Math.max(100, Math.round(vh * .68)));
  return { min: Math.min(140, max), max, preferred: Math.round(vh * .43), vh };
}
const clamp = (n,limits) => Math.round(Math.max(limits.min,Math.min(limits.max,n)));

export function mountChatResize({panel,handle,log,win=window}){
  let ratio=null, drag=null;
  try {
    const saved=Number(win.localStorage.getItem(KEY));
    if(Number.isFinite(saved)&&saved>=.12&&saved<=.75)ratio=saved;
  } catch { /* Optional preference only. */ }
  const limits=()=>chatHeightLimits(win.visualViewport?.height||win.innerHeight);
  const position=(px,bounds=limits())=>{
    const value=clamp(px,bounds);
    panel.style.setProperty('--link-chat-height',value+'px');
    handle.setAttribute('aria-valuemin',String(bounds.min));
    handle.setAttribute('aria-valuemax',String(bounds.max));
    handle.setAttribute('aria-valuenow',String(value));
    handle.setAttribute('aria-valuetext',value+' pixlar');
    return value;
  };
  const display=()=>{const b=limits();if(!drag)position(ratio===null?b.preferred:ratio*b.vh,b);};
  const remember=(px)=>{
    const b=limits();ratio=clamp(px,b)/b.vh;
    try{win.localStorage.setItem(KEY,String(ratio));}catch{}
  };
  handle.addEventListener('pointerdown',e=>{
    if(drag||e.button!==0||!e.isPrimary)return;
    const px=position(log.getBoundingClientRect().height||limits().preferred);
    drag={id:e.pointerId,y:e.clientY,origin:px,last:px};
    handle.setPointerCapture?.(e.pointerId);
    panel.dataset.chatResizing='true';
    e.preventDefault();
  });
  handle.addEventListener('pointermove',e=>{
    if(drag?.id!==e.pointerId)return;
    drag.last=position(drag.origin+e.clientY-drag.y);
  });
  const end=(e,save)=>{
    if(drag?.id!==e.pointerId)return;
    const old=drag;
    drag=null;
    delete panel.dataset.chatResizing;
    if(save)remember(old.last);
    display();
  };
  handle.addEventListener('pointerup',e=>end(e,true));
  handle.addEventListener('pointercancel',e=>end(e,false));
  handle.addEventListener('lostpointercapture',e=>end(e,false));
  handle.addEventListener('keydown',e=>{
    const b=limits();
    const now=Number(handle.getAttribute('aria-valuenow'))||b.preferred;
    const keys={ArrowDown:now+24,ArrowUp:now-24,Home:b.min,End:b.max};
    if(!Object.hasOwn(keys,e.key))return;
    const next=keys[e.key];
    e.preventDefault();
    remember(position(next,b));
  });
  handle.addEventListener('dblclick',()=>{
    ratio=null;
    try{win.localStorage.removeItem(KEY);}catch{}
    display();
  });
  win.addEventListener('resize',display);
  win.visualViewport?.addEventListener('resize',display);
  display();
}
