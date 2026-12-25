import {makeDesktopTaskButton,desktopTaskButtonState} from './desktop-taskbar.mjs';
import {translator} from './words.mjs';
const t=translator(globalThis.navigator?.language);

export function bounds(width,height,x,y,w,h){
  w=Math.min(width,Math.max(300,w));h=Math.min(height,Math.max(220,h));
  return {left:Math.max(0,Math.min(x,width-w)),top:Math.max(0,Math.min(y,height-h)),width:w,height:h};
}

export function desktop({activate,closeCall,createConsole}){
  const area=document.getElementById('surface'),bar=document.getElementById('running');
  const windows=new Map();
  let z=0,current=null,count=0;
  const mobile=matchMedia('(max-width: 760px)');
  function focus(id){
    current=id;
    for(const [key,w] of windows){
      const on=key===id;
      if(on){w.min=false;w.box.style.zIndex=String(++z);}
      w.box.hidden=w.min||(!on&&mobile.matches);
      w.box.classList.toggle('front',on);
      desktopTaskButtonState(w.task,on,w.min?'minimized':'open');
    }
    activate(id?.startsWith('console-')?'terminal':id||'core');
  }
  function place(w,x,y,width,height){
    const r=bounds(area.clientWidth,area.clientHeight,x,y,width,height);
    for(const [key,n] of Object.entries(r))w.box.style[key]=n+'px';
  }
  function dismiss(id,remove){
    const w=windows.get(id);
    if(!w)return;
    w.min=true;w.box.hidden=true;
    if(remove){
      if(id==='call')closeCall();
      w.cleanup?.();
      if(!id.startsWith('console-')){w.view.hidden=true;area.before(w.view);}
      w.box.remove();w.task.remove();windows.delete(id);
    }
    const next=[...windows].filter(([,v])=>!v.min).sort((a,b)=>+b[1].box.style.zIndex- +a[1].box.style.zIndex)[0];
    focus(next?.[0]||null);
  }
  function open(id,initial){
    if(id==='core'){for(const w of windows.values())w.min=true;focus(null);return;}
    if(windows.has(id)){focus(id);return;}
    const terminal=id==='terminal';
    if(terminal){
      if([...windows.keys()].filter(k=>k.startsWith('console-')).length>=6){
        focus([...windows.keys()].find(k=>k.startsWith('console-')));return;
      }
      id='console-'+(++count);
    }
    const view=terminal?document.createElement('section'):document.getElementById(id);
    const label=terminal?'Terminal '+count:document.querySelector('[data-view="'+id+'"]').textContent;
    const box=document.createElement('section'),head=document.createElement('header'),title=document.createElement('strong');
    box.className='pane';box.setAttribute('aria-label',label);
    title.textContent=label;head.append(title);
    const task=makeDesktopTaskButton(document,label,()=>current===id?dismiss(id,false):focus(id));
    const w={box,view,task,min:false};windows.set(id,w);bar.append(task);
    const control=(name,icon,fn)=>{
      const b=makeDesktopTaskButton(document,icon,fn);b.title=t(name);b.setAttribute('aria-label',t(name)+' '+label);head.append(b);
    };
    control('Minimize','−',()=>dismiss(id,false));
    control('Maximize / restore','□',()=>box.classList.toggle('max'));
    control('Close','×',()=>dismiss(id,true));
    view.hidden=false;view.classList.add('view');
    box.append(head,view);area.append(box);
    if(terminal)w.cleanup=createConsole(view,initial);
    const offset=22*((windows.size-1)%6);
    place(w,20+offset,18+offset,id==='call'?454:610,Math.min(690,area.clientHeight-50));
    // Work, approvals and the other pages fill the middle column. Calls and terminals float, so several can be seen at once.
    if(!terminal&&id!=='call')box.classList.add('max');
    box.addEventListener('pointerdown',()=>{if(current!==id)focus(id);});
    title.addEventListener('dblclick',()=>box.classList.toggle('max'));
    title.addEventListener('pointerdown',e=>{
      if(mobile.matches||box.classList.contains('max')||e.button!==0)return;
      const x=e.clientX-box.offsetLeft,y=e.clientY-box.offsetTop;
      title.setPointerCapture(e.pointerId);
      title.onpointermove=ev=>place(w,ev.clientX-x,ev.clientY-y,box.offsetWidth,box.offsetHeight);
      title.onlostpointercapture=()=>{title.onpointermove=null;};
    });
    focus(id);
  }
  function tile(){
    const visible=[...windows.values()].filter(w=>!w.min);
    if(!visible.length)return;
    const cols=Math.min(visible.length,Math.max(1,Math.floor(area.clientWidth/380)));
    const width=area.clientWidth/cols,height=area.clientHeight/Math.ceil(visible.length/cols);
    visible.forEach((w,i)=>{w.box.classList.remove('max');place(w,(i%cols)*width,Math.floor(i/cols)*height,width-5,height-5);});
  }
  document.getElementById('tile').onclick=tile;
  document.getElementById('newTerminal').onclick=()=>open('terminal');
  addEventListener('resize',()=>{
    for(const w of windows.values()){
      const b=w.box;
      if(!b.hidden&&!mobile.matches&&!b.classList.contains('max'))place(w,b.offsetLeft,b.offsetTop,b.offsetWidth,b.offsetHeight);
      b.hidden=w.min||(mobile.matches&&!b.classList.contains('front'));
    }
  });
  return {open,reset(){for(const id of [...windows.keys()])dismiss(id,true);count=0;}};
}
