import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { desktopLinkPreviewEnabled } from '../../site/jacocode.com/link-mode.mjs';
import { desktopPreviewRows, mountDesktopPreview, DESKTOP_PREVIEW_READS } from '../../site/jacocode.com/public/link/desktop-preview.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

test('Desktop preview is hidden/off by default and server-exposed only to the signed-in flagged owner',()=>{
  const env={LINK_ENABLED:'1',LINK_OWNER_EMAIL:'owner@example.invalid'};
  const owner={sub:'verified-account',email:' Owner@Example.Invalid '};
  assert.equal(desktopLinkPreviewEnabled(env,owner),false);
  assert.equal(desktopLinkPreviewEnabled({...env,LINK_DESKTOP_PREVIEW:'1'},owner),true);
  assert.equal(desktopLinkPreviewEnabled({...env,LINK_DESKTOP_PREVIEW:'1'},null),false);
  assert.equal(desktopLinkPreviewEnabled({...env,LINK_DESKTOP_PREVIEW:'1'},{...owner,email:'other@example.invalid'}),false);
  assert.equal(desktopLinkPreviewEnabled({...env,LINK_ENABLED:'0',LINK_DESKTOP_PREVIEW:'1'},owner),false);
  const html=fs.readFileSync(new URL('../../site/jacocode.com/public/link/remote.html',import.meta.url),'utf8');
  assert.match(html,/<button type="button" data-view="desktop" hidden>/);
  assert.match(html,/<section id="desktop"[^>]+ hidden>/);
});

test('Preview uses only existing allowed GET projections and preserves actual receipt references',()=>{
  for(const p of Object.values(DESKTOP_PREVIEW_READS)){
    assert.equal(permittedRemoteCall('GET',p),true);
    assert.equal(permittedRemoteCall('POST',p),false);
  }
  assert.match(desktopPreviewRows('runtime',{success:true,version:'0.24.0',executionProfile:'full'})[0].details,/source commit: unverified/);
  const rows=desktopPreviewRows('plan',{plans:[{title:'Real plan',nodes:[
    {title:'Read',status:'DONE',missionId:'mission-1',evidenceRefs:['ledger:23'],debug:'not shown'},
    {title:'Wait',status:'DONE',missionId:'mission-2'},
  ]}]});
  assert.deepEqual(rows[0].refs,['ledger:23']);
  assert.match(rows[1].details,/No receipt reference/);
  assert.doesNotMatch(JSON.stringify(rows),/not shown/);
  assert.deepEqual(desktopPreviewRows('memory',{entries:[{title:'Decide',id:'note-1',source:'goal',evidenceRefs:['ledger:41'],privateNote:'not shown'}]}),[
    {title:'Decide',details:'UNVERIFIED · goal · note-1',refs:['ledger:41']},
  ]);
});

test('Flag-on Desktop uses real taskbar semantics and does not render late data from a previous computer',async()=>{
  function fake(tag){
    return {tag,dataset:{},attrs:{},children:[],textContent:'',append(...v){this.children.push(...v);},replaceChildren(...v){this.children=v;},setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,fn){this[k]=fn;}};
  }
  const doc={createElement:fake},bar=fake('nav'),content=fake('div'),status=fake('span');
  const root={querySelector:s=>s.includes('taskbar')?bar:s.includes('content')?content:status};
  let host='a';const pending=[];
  const ui=mountDesktopPreview({document:doc,root,getHost:()=>host,read:path=>new Promise(resolve=>pending.push({path,resolve}))});
  assert.equal(bar.children.map(n=>n.textContent).join('|'),'Runtime|Gameboard & receipts|Memory');
  const a=ui.refresh('runtime');
  host='b';const b=ui.refresh('plan');
  pending[0].resolve({success:true,version:'9.9.9'});await a;
  assert.equal(content.children.length,0);
  assert.equal(bar.children[1].attrs['aria-pressed'],'true');
  pending[1].resolve({plans:[{nodes:[{title:'Actual fixture',evidenceRefs:['ledger:2']}]}]});await b;
  assert.match(JSON.stringify(content),/ledger:2/);
  assert.doesNotMatch(JSON.stringify(content),/9\.9\.9/);
  void bar.children[2].click();
  assert.equal(pending[2].path,DESKTOP_PREVIEW_READS.memory);
  ui.clear();pending[2].resolve({entries:[{title:'Should not show'}]});await Promise.resolve();
  assert.equal(content.children.length,0);
});
