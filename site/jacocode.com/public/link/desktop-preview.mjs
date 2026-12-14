import { makeDesktopTaskButton, desktopTaskButtonState } from './desktop-taskbar.mjs';
import { runtimeIdentityLabel } from './runtime-identity.js';

export const DESKTOP_PREVIEW_READS = Object.freeze({
  runtime:'/api/runtime/identity', plan:'/api/aura/plan', memory:'/api/aura/workbench/local-memory',
});
const labels = {runtime:'Runtime',plan:'Gameboard & receipts',memory:'Memory'};
const short = (value, limit=180) => typeof value==='string'?value.slice(0,limit):'';
const items = (value, limit) => Array.isArray(value)?value.slice(0,limit):[];
const refs = item => items(item?.evidenceRefs,12).map(value=>short(value,100)).filter(Boolean);

export function desktopPreviewRows(kind, data) {
  if (!data || data.success===false) return null;
  if (kind==='runtime') return [{title:'Connected runtime',details:runtimeIdentityLabel(data),refs:[]}];
  if (kind==='plan') return items(data.plans,10).flatMap(plan =>
    items(plan?.nodes,12).filter(n=>n&&typeof n==='object').map(n=>{
      const evidence = refs(n);
      const reported=short(n.statusText||n.status,64)||'Unknown';
      return {title:short(n.title||n.objective)||'Step',
        details:[short(plan.title||plan.mainGoal||plan.goal),reported,short(n.missionId,100)].filter(Boolean).join(' · ')
          + (evidence.length?'':' · No receipt reference'),refs:evidence};
    })).slice(0,30);
  if (kind==='memory') return items(data.entries,20).filter(m=>m&&typeof m==='object').map(m=>({
    title:short(m.title||m.kind)||'Memory',details:[short(m.status,64)||'UNVERIFIED',short(m.source,96),short(m.id,100)].filter(Boolean).join(' · '),refs:refs(m),
  }));
  return null;
}

export function mountDesktopPreview({document, root, read, getHost, renderSystemInsight}) {
  const bar=root.querySelector('[data-desktop-preview-taskbar]');
  const content=root.querySelector('[data-desktop-preview-content]');
  const status=root.querySelector('[data-desktop-preview-status]');
  let current='runtime', request=null;
  const appLabels=renderSystemInsight?{...labels,systemInsight:'JACO system insight'}:labels;
  const buttons = new Map(Object.entries(appLabels).map(([kind,label])=>{
    const button=makeDesktopTaskButton(document,label,()=>void open(kind));
    bar.append(button);return [kind,button];
  }));
  const make=(tag,label)=>{const node=document.createElement(tag);node.textContent=label;return node;};
  function render(rows) {
    content.replaceChildren(make('h3',labels[current]));
    if(!rows?.length){content.append(make('p',rows?'No records returned from this computer.':'Unavailable from this computer.'));return;}
    for(const row of rows){
      const card=make('article','');card.className='card';
      card.append(make('h4',row.title),make('p',row.details));
      if(row.refs.length)card.append(make('small','Receipt references: '+row.refs.join(', ')));
      content.append(card);
    }
  }
  async function open(kind=current) {
    if(!buttons.has(kind))return;
    current=kind;
    for(const [key,button] of buttons)desktopTaskButtonState(button,key===kind);
    const host=getHost(), attempt={};request=attempt;
    content.replaceChildren();
    if(kind==='systemInsight'){
      // Existing /health is not a suitable remote contract; do not query or expose it here.
      status.textContent='Read-only preview · UNVERIFIED';
      renderSystemInsight(document,content,null);return;
    }
    if(!host){status.textContent='Computer not connected';return;}
    status.textContent='Reading from connected computer…';
    try {
      const data=await read(DESKTOP_PREVIEW_READS[kind]);
      if(request!==attempt||getHost()!==host)return;
      const rows=desktopPreviewRows(kind,data);
      status.textContent=rows?'Read-only preview · connected runtime':'Read-only preview · unavailable';
      render(rows);
    } catch {
      if(request!==attempt||getHost()!==host)return;
      status.textContent='Read-only preview · unavailable';render(null);
    }
  }
  return {refresh:open, clear(){request=null;content.replaceChildren();status.textContent='Computer not connected';}};
}
