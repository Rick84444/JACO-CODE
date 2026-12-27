import {buildOperatorConfirmation,assertDecisionReceipt} from '../../runtime/src/lib/operatorApproval.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {makeDesktopTaskButton,desktopTaskButtonState} from '../../site/jacocode.com/public/link/desktop-taskbar.mjs';
import {DESKTOP_APPS,focusedWorkspaceUrl,desktopAppCatalog,parseDesktopCommand,parseDesktopDirectives,validateDesktopWindow} from '../../runtime/src/lib/workspaceActions.mjs';
const stage=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
const code=stage.slice(stage.indexOf('function createGalleryDesktop(){'),stage.indexOf("\nif (detached) {",stage.indexOf("function createGalleryDesktop(){")));
class Element {
  constructor(tag='div'){this.tag=tag;this.children=[];this.style={};this.dataset={};this.hidden=false;this.events={};this.attributes={};this.classList={add(){},remove(){}};}
  append(...nodes){for(const node of nodes){if(node.parent)node.parent.children=node.parent.children.filter(x=>x!==node);node.parent=this;this.children.push(node);}}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);this.parent=null;}
  addEventListener(name,fn){this.events[name]=fn;}
  setAttribute(n,v){this.attributes[n]=v;}
  getAttribute(n){return this.attributes[n];}
  getBoundingClientRect(){return {width:1200,height:750};}
}
function fixture(overrides={}){
 const ids=new Map(),$=id=>{if(!ids.has(id))ids.set(id,new Element());return ids.get(id);};
 let compact=false;
 const context={$,activeDesktop:()=>({layout:{planId:"goal:fixture"}}),focusedWorkspaceUrl,makeDesktopTaskButton,desktopTaskButtonState,gameboardMark:size=>{const el=new Element('span');el.className='gameboard-mark';el.dataset.size=String(size);return el;},DESKTOP_APPS,validateDesktopWindow,desktopAppCatalog,PANELS:{mission:{title:'Gameboard'},tools:{title:'Live activity'},browser:{title:'Browser'},'term:node':{title:'Node'}},holo:id=>({el:$(id)}),aura:{setCompact:v=>compact=v},document:{body:new Element(),createElement:tag=>new Element(tag),addEventListener(){}},setInterval(){return 1;},addEventListener(){},refreshBoard(){},refreshTabs(){},refreshBrowserView(){},saveWorkspaceLayout(){},gallery:null,boardWindow:'open'};
 Object.assign(context,overrides);
 const g=vm.runInNewContext(code+'\ncreateGalleryDesktop()',context);
 context.gallery=g;
 return {g,$,get compact(){return compact;}};
}
test('gallery opens as its own window, keeps only one Aura and supports hide and restore',()=>{
 const f=fixture();
 assert.equal(f.g.isOpen('apps'),true);assert.equal(f.g.isOpen('aura'),true);assert.equal(f.g.isOpen('chat'),false);
 const before=f.$('galleryDesktop').children.length;
 f.g.open('aura');assert.equal(f.$('galleryDesktop').children.length,before);
 f.g.visibility('aura','minimized');assert.equal(f.compact,true);
 f.g.open('aura');assert.equal(f.compact,false);
 f.g.visibility('apps','closed');assert.equal(f.g.isOpen('apps'),false);
 f.g.open('apps');assert.equal(f.g.isOpen('apps'),true);
});
test('independent tool windows preserve their DOM and maximize / restore',()=>{
 const f=fixture();f.g.open('mission');f.g.open('term:node');
 assert.equal(f.g.isOpen('mission'),true);assert.equal(f.g.isOpen('term:node'),true);
 const w=f.$('galleryDesktop').children.find(e=>e.dataset.app==='term:node');
 const before=w.style.width;w.children[0].children[2].events.click();
 assert.equal(w.style.width,'100%');w.children[0].children[2].events.click();assert.equal(w.style.width,before);
 f.g.visibility('mission','closed');assert.equal(f.g.isOpen('term:node'),true);
 f.g.open('mission');assert.equal(f.g.isOpen('mission'),true);
 assert.equal(f.g.open('__proto__'),false);
});
test('startup and file access use existing runtime routes; webcam and resize are enabled',()=>{
 const css=fs.readFileSync(new URL('../../runtime/operator-stage/stage.css',import.meta.url),'utf8');
 const rig=fs.readFileSync(new URL('../../runtime/src/lib/auraRigLightform.mjs',import.meta.url),'utf8');
 assert.match(stage,/gallery=createGalleryDesktop\(\)/);
 assert.match(stage,/\/api\/aura\/workbench\/tree\?path=/);
 assert.match(stage,/Tool protocol returned as text; execution not verified/);
 assert.match(css,/\.gallery-window\s*\{[^}]*resize:both/);
 assert.match(rig,/if\(webcam\)/);
});

test('taskbar focuses a background window, minimizes only foreground, and removes closed apps',()=>{
 const f=fixture();f.g.open('mission');f.g.open('term:node');
 const task=()=>f.$('galleryRunning').children.find(e=>e.textContent==='Intelligence Connect');
 assert.ok(task());task().events.click();assert.equal(f.g.isOpen('mission'),true);
 task().events.click();assert.equal(f.g.isOpen('mission'),false);assert.ok(task());
 task().events.click();assert.equal(f.g.isOpen('mission'),true);
 f.g.visibility('mission','closed');assert.equal(task(),undefined);
 f.g.open('workspaces');assert.equal(f.g.isOpen('workspaces'),true);
 f.g.visibility('workspaces','closed');assert.equal(f.g.isOpen('workspaces'),false);
});

test('one application launcher; dynamic terminals do not duplicate catalogue entries',()=>{
 const f=fixture(),desktop=f.$('galleryDesktop');
 const apps=desktop.children.find(e=>e.dataset.app==='apps');
 const groups=apps.children[1].children.filter(e=>e.className==='gallery-group');
 const ids=groups.flatMap(g=>g.children[1].children.map(b=>b.dataset.launchApp));
 assert.equal(new Set(ids).size,ids.length);
 assert.ok(ids.includes('tools'));assert.ok(ids.includes('settings'));assert.ok(ids.includes('workspaces'));
 assert.ok(!ids.includes('term:node'));
 assert.equal(f.$('desktopStart').hidden,true);
 assert.equal(f.$('taskAura').hidden,true);
 assert.deepEqual(f.$('galleryRunning').children.map(e=>e.textContent),['Decisions and blockers','Aura']);
 // Aura is initially foreground: first click focuses the launcher, second minimizes it.
 f.$('taskGallery').events.click({preventDefault(){},stopImmediatePropagation(){}});
 assert.equal(f.g.isOpen('apps'),true);
 f.$('taskGallery').events.click({preventDefault(){},stopImmediatePropagation(){}});
 assert.equal(f.g.isOpen('apps'),false);
 f.$('taskGallery').events.click({preventDefault(){},stopImmediatePropagation(){}});
 assert.equal(f.g.isOpen('apps'),true);
});
test('settings uses existing single model and setup controls, not duplicate configuration',()=>{
 const f=fixture();f.g.open('settings');
 const settings=f.$('galleryDesktop').children.find(e=>e.dataset.app==='settings');
 const controls=settings.children[1].children.find(e=>e.className==='settings-group');
 assert.ok(controls.children.includes(f.$('desktopModelBox')));
 assert.ok(controls.children.includes(f.$('setupBtn')));
 f.g.visibility('settings','closed');assert.equal(f.g.isOpen('settings'),false);
 assert.equal(f.$('galleryRunning').children.some(b=>b.textContent==='Settings'),false);
});

test('all canonical applications use a single validated command contract',()=>{
 const f=fixture();
 for(const app of Object.keys(DESKTOP_APPS)){
   // Data-driven applications have asynchronous fetch paths; test registry
   // and all no-network window commands independently of real backend probes.
   assert.deepEqual(parseDesktopCommand('/desktop open '+app),{app,action:'open'});
 }
 for(const app of ['apps','aura','chat','mission','tools','ide','settings','remote','workspaces']){
   assert.equal(f.g.dispatch({app,action:'open'}).verified,true,app);
   assert.equal(f.g.dispatch({app,action:'maximize'}).verified,true,app);
   assert.equal(f.g.dispatch({app,action:'restore'}).verified,true,app);
   assert.equal(f.g.dispatch({app,action:'minimize'}).verified,true,app);
   assert.equal(f.g.dispatch({app,action:'focus'}).verified,true,app);
   assert.equal(f.g.dispatch({app,action:'close'}).verified,true,app);
 }
 assert.equal(f.g.dispatch({app:'aura',action:'close'}).verified,false);
 assert.equal(f.g.dispatch({app:'__proto__',action:'open'}).verified,false);
});
test('strict commands and directives cannot invoke arbitrary tools or run examples',()=>{
 assert.equal(parseDesktopCommand('/desktop open shell; whoami'),null);
 assert.equal(parseDesktopCommand('/desktop open __proto__'),null);
 assert.equal(validateDesktopWindow({app:'files',action:'open',command:'whoami'}),null);
 assert.deepEqual(parseDesktopDirectives('[[jaco:desktop open files]]\nHere are the files.'),[{app:'files',action:'open'}]);
 assert.deepEqual(parseDesktopDirectives('\x60\x60\x60\n[[jaco:desktop close aura]]\n\x60\x60\x60'),[]);
 assert.deepEqual(parseDesktopDirectives('Example: [[jaco:desktop close aura]]'),[]);
});
test('catalog metadata never claims to have executed a bound tool',()=>{
 const apps=desktopAppCatalog([{id:'shell',status:'READY',tools:[{name:'shell_read',readOnly:true,agentAllowed:true}]}]);
 assert.equal(apps.length,Object.keys(DESKTOP_APPS).length);
 const terminal=apps.find(a=>a.id==='tools');
 assert.equal(terminal.calls[1].catalogState,'ADVERTISED_READ_ONLY');
 assert.equal(terminal.calls[1].executed,false);
 assert.equal(apps.find(a=>a.id==='remote').source,'operator');
 assert.equal(apps.find(a=>a.id==='workspaces').source,'local');
 assert.ok(apps.every(a=>a.verification==='NOT_EXECUTED_BY_CATALOG'));
});

test('webcam renderer follows body travel and has context restoration and a visible canvas',()=>{
 const rig=fs.readFileSync(new URL('../../runtime/src/lib/auraRigLightform.mjs',import.meta.url),'utf8');
 const css=fs.readFileSync(new URL('../../runtime/operator-stage/stage.css',import.meta.url),'utf8');
 assert.match(rig,/camera\.position\.set\(x\+camX\*\.12,1\.63,z\+distance\+\.08\)/);
 assert.match(rig,/webglcontextrestored/);
 assert.match(rig,/if\(width<2\|\|height<2\)return/);
 assert.match(css,/#orb\{z-index:0!important/);
});

test('manual Desktop review preserves the workspace and sends only the selected approval',async()=>{
 const id='tool:request%2F1',calls=[];
 const f=fixture({reduceMotion:true,AbortSignal,buildOperatorConfirmation,assertDecisionReceipt,
   window:{confirm:()=>true},
   fetch:async()=>({ok:true,json:async()=>({schema:'jaco.operator-approval-center/v1',items:[
     {id,status:'PENDING',title:'Fixture tool',risk:'LOW',actions:['approve','reject']}
   ]})}),
   api:async(path,body)=>{calls.push({path,body});return {success:true,approvalId:id,decision:'approve',outcome:'recorded'};}
 });
 await new Promise(resolve=>setImmediate(resolve));
 f.g.open('ide');
 f.g.open('approvals');
 assert.ok(f.g.isOpen('ide'));
 const panel=f.$('galleryDesktop').children.find(e=>e.dataset.app==='approvals');
 function find(node,title){
   if(node.textContent===title && node.events.click)return node;
   for(const child of node.children){const found=find(child,title);if(found)return found;}
 }
 find(panel,'Fixture tool').events.click();
 assert.equal(calls.length,0);
 find(panel,'Approve').events.click();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls.length,1);
 assert.equal(calls[0].path,'/api/aura/workbench/approvals/tool%3Arequest%252F1/decision');
 assert.deepEqual(calls[0].body.confirmation,buildOperatorConfirmation(id,'approve',true,'I reviewed the scope and risk for: Fixture tool'));
 assert.ok(f.g.isOpen('ide'));
});

test('open chat remains above manually focused and background work windows',()=>{
 const f=fixture({reduceMotion:true,AbortSignal,buildOperatorConfirmation,assertDecisionReceipt,fetch:async()=>({ok:true,json:async()=>({schema:'jaco.operator-approval-center/v1',items:[]})})}),desktop=f.$('galleryDesktop'),win=id=>desktop.children.find(e=>e.dataset.app===id);
 f.g.open('chat');f.g.open('tools',{background:true});
 assert.equal(win('chat').dataset.active,'true','background work must not take the chat focus');
 assert.ok(Number(win('chat').style.zIndex)>Number(win('tools').style.zIndex));
 f.g.open('term:node');
 assert.equal(win('term:node').dataset.active,'true','operator can deliberately select terminal');
 assert.ok(Number(win('chat').style.zIndex)>Number(win('term:node').style.zIndex));
 f.g.visibility('chat','minimized');f.g.open('tools',{background:true});
 assert.equal(win('chat').hidden,true,'work must not reopen minimized chat');
 f.g.open('chat');f.g.open('approvals');
 assert.ok(Number(win('approvals').style.zIndex)>Number(win('chat').style.zIndex),'explicit decisions must remain accessible');
 f.g.open('tools',{background:true});
 assert.equal(win('approvals').dataset.active,'true');
 assert.ok(Number(win('approvals').style.zIndex)>Number(win('chat').style.zIndex),'background work must not obscure an active approval');
});

test('Desktop mission and Cognitive Lab mount canonical focused UI and retain workspace goal routing',()=>{
 let planId='goal:first';
 const f=fixture({activeDesktop:()=>({layout:{planId}})});
 f.g.open('mission');f.g.open('lab');
 const win=id=>f.$('galleryDesktop').children.find(e=>e.dataset.app===id);
 const frame=id=>win(id).children[1].children.find(e=>e.tag==='iframe');
 assert.equal(frame('mission').getAttribute('src'),'/ide?surface=intelligence-connect&goalId=goal%3Afirst');
 assert.equal(frame('lab').getAttribute('src'),'/ide?surface=cognitive-lab&goalId=goal%3Afirst');
 planId=null;f.g.refreshSharedWorkspaces();
 assert.equal(frame('mission').getAttribute('src'),'/ide?surface=intelligence-connect&unlinked=1');
 assert.equal(frame('lab').getAttribute('src'),'/ide?surface=cognitive-lab&unlinked=1');
 f.g.visibility('lab','minimized');assert.equal(frame('lab'),undefined);
 f.g.open('lab');assert.equal(frame('lab').getAttribute('src'),'/ide?surface=cognitive-lab&unlinked=1');
 assert.equal(f.g.isOpen('mission'),true);
});
