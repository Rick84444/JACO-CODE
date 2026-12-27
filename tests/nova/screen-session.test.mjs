import { createScreenViewGrants } from '../../runtime/src/server/screen/screenViewGrants.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createScreenTurn } from '../../runtime/src/server/screen/screenTurn.mjs';
import { windowImage, MAX_IMAGE_BYTES } from '../../runtime/src/server/screen/screenImage.mjs';
import { encodePng } from '../../runtime/src/server/connected/liveImage.mjs';
import { createScreenSession } from '../../runtime/src/server/screen/screenSession.mjs';
import { verifyDesktopTraction } from '../../runtime/src/server/desktop/desktopTraction.mjs';
import { createLinkWorkspace } from '../../runtime/src/server/connected/linkWorkspace.mjs';
import { decodePng } from '../../agents/lib/witness-perception.mjs';
import { MAX_RESPONSE_BYTES } from '../../site/jacocode.com/link-protocol.mjs';

const GRANT = { enabled: true, allowed_processes: ['notepad'], allow_invoke: true, allow_value_set: true, allow_toggle: true, allow_select: true, allow_scroll: true, expires_at: '2099-01-01T00:00:00Z' };
const prng = seed => n => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const button = (name, extra = {}) => ({ name, automationId: '', controlType: 'Button', className: 'Button', enabled: true, offscreen: false, patterns: ['Invoke'], rect: { x: 110, y: 120, width: 60, height: 20 }, ...extra });
const field = (name, extra = {}) => ({ ...button(name), controlType: 'Edit', className: 'Edit', patterns: ['Value'], value: '', ...extra });

// A desktop with the same contract as the Windows bridge. The executor below runs the real target lock.
function desktop({ grant = GRANT, images = true, activeViewGrants = null, frameWaitMs = 4000 } = {}) {
  const d = { clock: Date.now(), grant, images, log: [], typed: [], beforeExecute: null,
    windows: [{ hwnd: 7, processId: 70, processName: 'notepad', name: 'Notes', rect: { x: 100, y: 100, width: 640, height: 360 }, children: [button('Save'), field('Body')] }] };
  const find = hwnd => d.windows.find(w => hwnd === undefined ? true : w.hwnd === hwnd);
  d.observe = async hwnd => { const w = find(hwnd); if (!w) return null; const { children, blocked, ...window } = w; return structuredClone(blocked ? { window, blocked, root: null } : { window, root: { name: w.name, controlType: 'Window', children } }); };
  d.execute = async action => {
    d.beforeExecute?.();
    const first = await d.observe(action.hwnd), second = await d.observe(action.hwnd), now = Date.now();
    try { verifyDesktopTraction(first, second, action, { firstAt: now, secondAt: now, now }); } catch (error) { return { success: false, verified: false, refusal: error.message }; }
    const w = find(action.hwnd), hit = w.children.find(c => c.name === action.selector.name && c.controlType === action.selector.controlType);
    d.log.push({ window: w.title || w.name, process: w.processName, name: hit.name, type: action.type });
    if (action.type === 'set_value') { hit.value = action.text; d.typed.push(action.text); } else hit.pressed = (hit.pressed || 0) + 1;
    return { success: true, verified: action.type === 'set_value', after_hash: 'sha256:x', action_id: 'receipt-1' };
  };
  const noise = Buffer.alloc(1280 * 720 * 3); const random = prng(7); for (let i = 0; i < noise.length; i++) noise[i] = random(256);
  d.png = encodePng({ width: 1280, height: 720, data: noise });
  let seq = 0;
  d.frame = () => ({ state: 'OK', sessionId: 1, png: d.png, width: 1280, height: 720, capture: { x: 0, y: 0, width: 1920, height: 1080 }, at: new Date().toISOString(), seq: ++seq });
  d.session = createScreenSession({ activeViewGrants, frameWaitMs, taskEnabled: () => true, observe: d.observe, execute: d.execute, grant: () => d.grant, frame: () => d.frame(), imagesAllowed: () => d.images, blockedProcesses: ['keepass'], now: () => d.clock,
    listWindows: async () => ({ ok: true, data: { windows: d.windows.map(({ children, ...w }) => w), stack: d.windows.map(({ hwnd, processId, rect }) => ({ hwnd, processId, rect })) } }) });
  return d;
}
const numberOf = (view, label) => view.elements.find(e => e.label === label).n;

test('turns: one holder, a fair queue, idle timeout and release, whatever model asks', () => {
  let at = 0; const turn = createScreenTurn({ now: () => at });
  assert.deepEqual(turn.claim('claude', 'Claude'), { ok: true }); turn.finish('claude');
  assert.equal(turn.claim('gpt', 'ChatGPT').position, 1);
  assert.equal(turn.claim('muse', 'Muse').position, 2);
  assert.equal(turn.claim('gpt', 'ChatGPT').position, 1, 'asking again keeps the place');
  assert.equal(turn.release('claude'), true);
  assert.equal(turn.claim('muse', 'Muse').heldBy, 'ChatGPT', 'the first in line is offered the screen');
  assert.equal(turn.claim('gpt', 'ChatGPT').ok, true);
  at += 120_000; assert.equal(turn.claim('muse', 'Muse').ok, false, 'a running action never loses the turn');
  turn.finish('gpt'); at += 60_001;
  assert.equal(turn.claim('muse', 'Muse').ok, true, 'an idle holder gives way');
  turn.finish('muse'); turn.claim('gone', 'Gone'); turn.claim('claude', 'Claude'); turn.release('muse');
  at += 30_001; assert.equal(turn.claim('claude', 'Claude').ok, true, 'an unused offer passes on');
});

test('the image shows only the window, stays under the limit and is a valid picture', () => {
  const d = desktop(), rect = { x: 0, y: 0, width: 1920, height: 1080 };
  const picture = windowImage(d.frame(), rect);
  assert.ok(picture.png.length <= MAX_IMAGE_BYTES); assert.ok(d.png.length > MAX_IMAGE_BYTES);
  assert.equal(decodePng(picture.png).width, picture.width);
  const flat = Buffer.alloc(100 * 100 * 3); for (let y = 40; y < 80; y++) for (let x = 20; x < 60; x++) flat[(y * 100 + x) * 3] = 200;
  const crop = windowImage({ png: encodePng({ width: 100, height: 100, data: flat }), width: 100, height: 100, capture: { x: 0, y: 0, width: 200, height: 200 } }, { x: 40, y: 80, width: 80, height: 80 });
  const pixels = decodePng(crop.png); assert.equal(crop.width, 40);
  assert.ok(pixels.data.every((v, i) => v === (i % 3 ? 0 : 200)), 'nothing outside the window is in the picture');
  assert.equal(windowImage(d.frame(), { x: 5000, y: 0, width: 100, height: 100 }), null);
});

test('a model without vision can see and act; a full view with an image fits JACO Link', async () => {
  const d = desktop({ images: false });
  let view = await d.session.see({ holder: 'a' });
  assert.equal(view.imageUnavailable, 'SCREEN_IMAGES_NOT_ALLOWED'); assert.equal(view.image, undefined);
  const result = await d.session.act({ holder: 'a', viewId: view.viewId, element: numberOf(view, 'Body'), action: 'type', text: 'Hej' });
  assert.equal(result.outcome, 'CHANGED'); assert.equal(result.view.elements.find(e => e.label === 'Body').value, 'Hej');
  const pressed = await d.session.act({ holder: 'a', viewId: result.view.viewId, element: numberOf(result.view, 'Save'), action: 'click' });
  assert.equal(pressed.outcome, 'NO_CHANGE_SEEN', 'an unchanged window is never reported as success');
  d.images = true; d.windows[0].rect = { x: 0, y: 0, width: 1920, height: 1080 };
  d.windows[0].children = Array.from({ length: 400 }, (_, i) => field(`Field ${i} ${'å'.repeat(100)}`, { value: 'ö'.repeat(400) }));
  view = await d.session.see({ holder: 'a' });
  assert.ok(view.image); assert.equal(view.elements.length, 120); assert.equal(view.omitted, 280);
  assert.ok(Buffer.byteLength(JSON.stringify({ success: true, ...view })) < MAX_RESPONSE_BYTES, 'fits in one Link answer');
});

test('no picture while a password manager is open, or from a stale stream; credential windows are closed to both', async () => {
  const d = desktop();
  assert.ok((await d.session.see({ holder: 'a' })).image);
  d.windows.push({ hwnd: 9, processId: 90, processName: 'KeePass', name: 'Vault', children: [] });
  const view = await d.session.see({ holder: 'a' });
  assert.equal(view.imageUnavailable, 'CREDENTIAL_WINDOW_OPEN'); assert.ok(!JSON.stringify(view).includes('Vault'));
  d.windows.pop(); d.frame = () => ({ state: 'STALE', error: 'WITNESS_STREAM_STALE' });
  assert.equal((await d.session.see({ holder: 'a' })).imageUnavailable, 'WITNESS_STREAM_STALE');
  d.windows[0].blocked = 'credential';
  await assert.rejects(d.session.see({ holder: 'a' }), /SCREEN_CREDENTIAL_WINDOW/);
});

// Seen on a real Windows desktop: deep in the tree PowerShell serializes nested values as text.
test('patterns joined into one string and an unreadable rectangle still give usable elements', async () => {
  const d = desktop();
  d.windows[0].children = [button('File', { patterns: 'Invoke ScrollItem', rect: 'System.Collections.Specialized.OrderedDictionary' }), button('Row', { patterns: ['Invoke Value SelectionItem ScrollItem'] }), button('Plain', { patterns: ['ScrollItem'] })];
  const view = await d.session.see({ holder: 'a' }), of = label => view.elements.find(e => e.label === label);
  assert.deepEqual(of('File').can, ['click']); assert.equal(of('File').at, undefined);
  assert.deepEqual(of('Row').can, ['click', 'type', 'select']); assert.deepEqual(of('Plain').can, [], 'ScrollItem is not Scroll');
  await d.session.act({ holder: 'a', viewId: view.viewId, element: of('File').n, action: 'click' }); assert.equal(d.log.at(-1).name, 'File');
});

test('refusals: no grant, wrong program, secrets, payments, another model\'s view, spent and old views', async () => {
  const d = desktop();
  d.windows[0].children.push(field('Lösenord', { value: 'hemligt' }), button('Betala nu'), button('OK'), button('OK'), button('Payments overview'));
  let view = await d.session.see({ holder: 'a' });
  const act = (label, action, extra = {}) => d.session.act({ holder: 'a', viewId: view.viewId, element: numberOf(view, label), action, ...extra });
  assert.ok(!JSON.stringify(view.elements).includes('hemligt'));
  await assert.rejects(act('Lösenord', 'type', { text: 'x' }), /SCREEN_SECRET_FIELD/);
  await assert.rejects(act('Betala nu', 'click'), /PAYMENT_NEEDS_OPERATOR/);
  assert.equal(view.elements.find(e => e.label === 'OK').blocked, 'NOT_UNIQUE');
  assert.deepEqual(view.elements.find(e => e.label === 'Payments overview').can, ['click'], 'a word that only contains pay is not a payment');
  await assert.rejects(act('OK', 'click'), /SCREEN_ACTION_NOT_AVAILABLE/);
  await assert.rejects(d.session.act({ holder: 'b', viewId: view.viewId, element: 1, action: 'click' }), /SCREEN_VIEW_UNKNOWN/);
  await assert.rejects(d.session.act({ holder: 'a', viewId: view.viewId, element: 1, action: 'constructor' }), /SCREEN_ACTION_NOT_SUPPORTED/);
  d.grant = { ...GRANT, expires_at: '2000-01-01T00:00:00Z' }; await assert.rejects(act('Save', 'click'), /SCREEN_CONTROL_NOT_GRANTED/);
  d.grant = { ...GRANT, allowed_processes: ['code'] }; await assert.rejects(act('Save', 'click'), /SCREEN_PROGRAM_NOT_GRANTED/);
  assert.ok((await d.session.see({ holder: 'a' })).elements.every(e => e.can.length === 0));
  d.grant = GRANT; await act('Save', 'click'); await assert.rejects(act('Save', 'click'), /SCREEN_VIEW_UNKNOWN/);
  view = await d.session.see({ holder: 'a' }); d.clock += 180_001; await assert.rejects(act('Save', 'click'), /SCREEN_VIEW_EXPIRED/);
  assert.equal(d.log.length, 1);
});

test('a moved window is still found; another document, process or element is not', async () => {
  for (const [change, ok] of [
    [w => { w.rect.x += 400; w.children.forEach(c => { c.rect.x += 400; }); }, true], [w => { w.name = '*Notes'; }, true],
    [w => { w.name = 'Other file'; }, false], [w => { w.processId = 71; }, false], [w => { w.children.shift(); }, false],
    [w => { w.children[0].enabled = false; }, false], [w => { w.children.push(button('Save')); }, false],
  ]) {
    const d = desktop(), view = await d.session.see({ holder: 'a' }); change(d.windows[0]);
    const run = d.session.act({ holder: 'a', viewId: view.viewId, element: numberOf(view, 'Save'), action: 'click' });
    if (ok) { await run; assert.equal(d.log.length, 1); } else { await assert.rejects(run, /SCREEN_CHANGED/); assert.equal(d.log.length, 0); }
  }
});

test('three models, 600 attempts, a desktop that keeps changing: never a wrong element', async t => {
  const random = prng(42);
  const d = desktop(), names = ['Save', 'Open', 'Close', 'Next']; let done = 0, stopped = 0;
  const shake = () => { const w = d.windows[0]; [() => { w.rect.x = random(900); }, () => { w.name = random(2) ? 'Notes' : 'Other'; }, () => { w.processId = 70 + random(2); }, () => { w.children.reverse(); }, () => { w.children.push(button(names[random(4)])); }, () => { w.children = names.slice(0, 1 + random(4)).map(n => button(n)); }][random(6)](); };
  for (let i = 0; i < 600; i++) {
    const holder = ['claude', 'gpt', 'muse'][random(3)], view = await d.session.see({ holder, image: false });
    const wanted = view.elements.filter(e => e.can.includes('click'))[0]; if (!wanted) { d.windows[0].children = names.map(n => button(n)); continue; }
    const seenTitle = view.window.title, before = d.log.length;
    if (random(3) === 0) shake(); d.beforeExecute = random(6) === 0 ? shake : null;
    try {
      await d.session.act({ holder, viewId: view.viewId, element: wanted.n, action: 'click', image: false, done: random(2) === 0 });
      assert.equal(d.log.length, before + 1); assert.equal(d.log.at(-1).name, wanted.label); done++;
      if (!d.beforeExecute) assert.equal(d.log.at(-1).window, seenTitle);
    } catch (error) { assert.match(error.message, /^SCREEN_(CHANGED|TAKEN)$/); assert.equal(d.log.length, before, 'a refusal touches nothing'); stopped++; d.clock += 61_000; }
  }
  t.diagnostic(`done ${done}, stopped ${stopped}`); assert.ok(done > 200 && stopped > 50, `done ${done}, stopped ${stopped}`);
});

test('link workspace: permission, turn, receipts without the typed text, unknown outcomes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-screen-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project'); fs.mkdirSync(project); const d = desktop(), actions = [];
  const make = extra => createLinkWorkspace({ file: path.join(dir, 'state', 'access.json'), root: () => project, protectedRoots: [path.join(dir, 'state')], queue: a => actions.push(a), find: id => actions.find(a => a.id === id), screen: d.session, ...extra });
  const ws = make(); ws.setAccess('act');
  await assert.rejects(ws.screenSee({ holder: 'a' }), /MANDATE_REQUIRED/);
  ws.setMandate({ purpose: 'shell only', scope: ['read', 'shell'], folder: project, chat: 't' }); await assert.rejects(ws.screenSee({ holder: 'a' }), /MANDATE_REQUIRED/);
  ws.setMandate({ purpose: 'use the screen', scope: ['read', 'screen'], folder: project, chat: 't' });
  const a = await ws.screenSee({ holder: 'a' });
  const typed = await ws.screenAct({ holder: 'a', viewId: a.viewId, element: numberOf(a, 'Body'), action: 'type', text: 'privat text', chat: 'Claude' });
  assert.equal(typed.status, 'DONE'); assert.equal(typed.verified, true); assert.equal(ws.status(typed.actionId).status, 'DONE');
  assert.ok(!fs.readFileSync(path.join(dir, 'state', 'link-receipts.jsonl'), 'utf8').includes('privat text'));
  const b2 = await ws.screenSee({ holder: 'b' });
  const wait = await ws.screenAct({ holder: 'b', viewId: b2.viewId, element: numberOf(b2, 'Save'), action: 'click', chat: 'ChatGPT' });
  assert.equal(wait.status, 'WAITING_FOR_TURN'); assert.equal(wait.turn.heldBy, 'Claude'); assert.equal(d.log.length, 1);
  assert.equal((await ws.screenAct({ holder: 'a', release: true })).released, true);
  assert.equal((await ws.screenAct({ holder: 'b', viewId: b2.viewId, element: numberOf(b2, 'Save'), action: 'click', chat: 'ChatGPT' })).status, 'DONE');
  const silent = createLinkWorkspace({ file: path.join(dir, 'state2', 'access.json'), root: () => project, protectedRoots: [path.join(dir, 'state2')], queue: x => actions.push(x), find: id => actions.find(x => x.id === id), standingAccess: true,
    screen: createScreenSession({ taskEnabled: () => true, observe: d.observe, listWindows: async () => ({ ok: false }), execute: async () => ({ success: false, error: 'bridge did not answer' }), grant: () => GRANT, frame: () => null, imagesAllowed: () => false }) });
  const v = await silent.screenSee({ holder: 'a' }), lost = await silent.screenAct({ holder: 'a', viewId: v.viewId, element: numberOf(v, 'Save'), action: 'click' });
  assert.equal(lost.status, 'UNKNOWN'); assert.equal(silent.status(lost.actionId).status, 'UNKNOWN');
});

test('revoking image consent while a fresh frame is pending withholds the late pixels',async()=>{
  const d=desktop();
  const original=d.frame;
  d.frame=()=>{ const frame=original(); d.images=false; return frame; };
  const view=await d.session.see({holder:'a'});
  assert.ok(!view.image,'no pixels after consent revocation');
  assert.equal(view.imageUnavailable,'SCREEN_IMAGES_NOT_ALLOWED');
  assert.equal(d.log.length,0);
});

test('a late revocation of the local control grant prevents the actuator from executing',async()=>{
  for(const changedGrant of [null,{...GRANT,allowed_processes:['code']},{...GRANT,allow_invoke:false}]){
    const d=desktop({images:false});
    let revoke=false;
    const session=createScreenSession({taskEnabled:()=>true,observe:async hwnd=>{
      const observed=await d.observe(hwnd);
      if(revoke)d.grant=changedGrant;
      return observed;
    },execute:d.execute,listWindows:async()=>({ok:false}),grant:()=>d.grant,imagesAllowed:()=>false});
    const v=await session.see({holder:'a',image:false});revoke=true;
    await assert.rejects(session.act({holder:'a',viewId:v.viewId,element:numberOf(v,'Save'),action:'click',image:false}),/SCREEN_(CONTROL_NOT_GRANTED|PROGRAM_NOT_GRANTED|ACTION_NOT_AVAILABLE)/);
    assert.equal(d.log.length,0,'revoked or reduced grant must not actuate');
  }
});
test('workspace mandate is rechecked while awaiting a view or final target',async t=>{
  for(const phase of ['see','act']){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-screen-revoke-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const project=path.join(dir,'project');fs.mkdirSync(project);
    const d=desktop({images:false});let revoke=false,ws;
    const session=createScreenSession({taskEnabled:()=>true,observe:async hwnd=>{
      const observed=await d.observe(hwnd);
      if(revoke)ws.revokeMandate();
      return observed;
    },execute:d.execute,listWindows:async()=>({ok:false}),grant:()=>d.grant,imagesAllowed:()=>false});
    ws=createLinkWorkspace({file:path.join(dir,'state','access.json'),root:()=>project,protectedRoots:[path.join(dir,'state')],queue:()=>{},screen:session});
    ws.setAccess('act');ws.setMandate({purpose:'synthetic screen fixture',scope:['read','screen'],folder:project});
    if(phase==='see'){
      revoke=true;await assert.rejects(ws.screenSee({holder:'a',image:false}),/SCREEN_WORKSPACE_ACCESS_CHANGED/);
    }else{
      const v=await ws.screenSee({holder:'a',image:false});revoke=true;
      await assert.rejects(ws.screenAct({holder:'a',viewId:v.viewId,element:numberOf(v,'Save'),action:'click',image:false}),/SCREEN_WORKSPACE_ACCESS_CHANGED/);
    }
    assert.equal(d.log.length,0);
  }
});

test('workspace revocation after dispatch retains the action receipt but never sends a new view',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-screen-post-revoke-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const project=path.join(dir,'project');fs.mkdirSync(project);
  const d=desktop({images:false});let ws;const actions=[];
  const session=createScreenSession({taskEnabled:()=>true,observe:d.observe,execute:async args=>{
    const receipt=await d.execute(args);ws.revokeMandate();return receipt;
  },listWindows:async()=>({ok:false}),grant:()=>d.grant,imagesAllowed:()=>false});
  ws=createLinkWorkspace({file:path.join(dir,'state','access.json'),root:()=>project,protectedRoots:[path.join(dir,'state')],queue:a=>actions.push(a),screen:session});
  ws.setAccess('act');ws.setMandate({purpose:'synthetic screen fixture',scope:['read','screen'],folder:project});
  const v=await ws.screenSee({holder:'a',image:false});
  const result=await ws.screenAct({holder:'a',viewId:v.viewId,element:numberOf(v,'Body'),action:'type',text:'fixture',image:false});
  assert.equal(d.log.length,1);assert.equal(result.status,'DONE');assert.equal(result.verified,true);
  assert.equal(actions.length,1);assert.equal(result.screen.view.unavailable,'SCREEN_WORKSPACE_ACCESS_CHANGED');
  assert.equal(result.screen.view.elements,undefined);assert.equal(result.screen.view.image,undefined);
});

test('actual witness interruption withholds old pixels from the scoped screen session and recovery shows new colors',async t=>{
  const {createWitnessPerception,inspectPublishedFrame}=await import('../../agents/lib/witness-perception.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-witness-screen-fixture-'));
  const d=desktop();d.windows[0].rect={x:0,y:0,width:160,height:90};
  const W=160,H=90;
  const shape=rgb=>{
    const data=Buffer.alloc(W*H*3);
    for(let i=0;i<data.length;i+=3){data[i]=rgb[0];data[i+1]=rgb[1];data[i+2]=rgb[2];}
    return {ok:true,sessionId:1,width:W,height:H,capture:{x:0,y:0,width:W,height:H},png:encodePng({width:W,height:H,data})};
  };
  let current=shape([220,0,0]);
  const witness=createWitnessPerception({capture:async()=>current,publishDir:dir,intervalMs:150});
  t.after(async()=>{await witness.stop();fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  d.frame=()=>inspectPublishedFrame(dir);
  const wait=async predicate=>{
    const deadline=Date.now()+5000;
    while(!predicate()&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
    assert.ok(predicate(),'fixture did not reach expected stream state');
  };
  witness.start();await wait(()=>d.frame().state==='OK');
  const before=await d.session.see({holder:'a'});assert.ok(before.image,before.imageUnavailable);
  const first=decodePng(Buffer.from(before.image.data,'base64'));
  assert.ok(first.data.every((v,i)=>v===(i%3===0?220:0)));
  const beforeSeq=before.image.frame;
  current={ok:false,error:'SCREEN_LOCKED'};await wait(()=>d.frame().state==='MISSING');
  const interrupted=await d.session.see({holder:'a'});
  assert.equal(interrupted.image,undefined);assert.equal(interrupted.imageUnavailable,'WITNESS_STREAM_MISSING');
  current=shape([0,200,0]);await wait(()=>d.frame().state==='OK');
  const after=await d.session.see({holder:'a'});assert.ok(after.image,after.imageUnavailable);
  const second=decodePng(Buffer.from(after.image.data,'base64'));
  assert.ok(second.data.every((v,i)=>v===(i%3===1?200:0)));
  assert.ok(after.image.frame>beforeSeq);
  const noImage=await d.session.see({holder:'a',image:false});assert.equal(noImage.image,undefined);
});


test('scoped reviewer proof only returns the disposable Notepad window and cannot act', async () => {
  const d=desktop();
  d.windows[0].name='JACO-HARNESS-SCREEN-TEST.txt - Notepad';
  d.windows.push({hwnd:9,processId:90,processName:'chrome',name:'PRIVATE_OTHER_WINDOW',rect:{x:1200,y:100,width:300,height:200},children:[field('PRIVATE_OTHER_CONTENT')]});
  const v=await d.session.see({holder:'reviewer',proof:true});
  assert.equal(v.scope,'SYNTHETIC_SCREEN_TEST');
  assert.equal(v.control,'TEST_READ_ONLY');
  assert.equal(v.window.hwnd,7);
  assert.deepEqual(v.windows.map(x=>x.hwnd),[7]);
  assert.ok(!JSON.stringify(v).includes('PRIVATE_OTHER'));
  assert.ok(v.image && v.image.mimeType==='image/png');
  assert.equal(decodePng(Buffer.from(v.image.data,'base64')).width,v.image.width);
  assert.ok(v.elements.every(e=>e.can.length===0));
  await assert.rejects(d.session.act({holder:'reviewer',viewId:v.viewId,element:numberOf(v,'Body'),action:'type',text:'not allowed'}),/SCREEN_PROOF_READ_ONLY/);
  assert.equal(d.log.length,0);
});
test('scoped reviewer proof refuses foreground fallback, duplicates and missing explicit local grant', async()=>{
  const d=desktop();
  await assert.rejects(d.session.see({proof:true}),/SCREEN_PROOF_WINDOW_REQUIRED/);
  d.windows[0].name='JACO-HARNESS-SCREEN-TEST.txt - Anteckningar';
  d.windows.push({...d.windows[0],hwnd:9,processId:90});
  await assert.rejects(d.session.see({proof:true}),/SCREEN_PROOF_WINDOW_REQUIRED/);
  d.windows.pop();
  await assert.rejects(d.session.see({proof:true,hwnd:7}),/SCREEN_PROOF_NOT_GRANTED/);
  await assert.rejects(d.session.see({proof:true,image:false}),/SCREEN_PROOF_NOT_GRANTED/);
  d.grant={...GRANT,enabled:false};
  await assert.rejects(d.session.see({proof:true}),/SCREEN_PROOF_NOT_GRANTED/);
  d.grant=GRANT;d.images=false;
  await assert.rejects(d.session.see({proof:true}),/SCREEN_PROOF_NOT_GRANTED/);
});
test('scoped reviewer proof withholds all results after target or grant changes during capture', async()=>{
  const d=desktop();
  d.windows[0].name='JACO-HARNESS-SCREEN-TEST.txt - Notepad';
  const frame=d.frame;
  d.frame=()=>{d.windows[0].name='PRIVATE_NEW_TITLE';return frame()};
  await assert.rejects(d.session.see({proof:true}),/SCREEN_PROOF_WINDOW_NOT_GRANTED/);
  d.windows[0].name='JACO-HARNESS-SCREEN-TEST.txt - Notepad';
  d.frame=()=>{d.grant={...GRANT,enabled:false};return frame()};
  await assert.rejects(d.session.see({proof:true}),/SCREEN_PROOF_WINDOW_NOT_GRANTED/);
});

// This registry is private to the server. No endpoint or model can approve a selection.
const ACTIVE_HOLDER='a'.repeat(32), ACTIVE_DEVICE='pc-fixture-one';
function scopedDesktop({image=true}={}) {
  let clock=1700000000000;
  const registry=createScreenViewGrants({now:()=>clock});
  const d=desktop({activeViewGrants:registry.reader,frameWaitMs:500});
  Object.assign(d.windows[0],{processBirth:'2026-12-27T18:00:00.1234567Z',windowRuntimeId:'42,7,70',className:'SyntheticNotepad'});
  d.windows.push({hwnd:9,processId:90,processName:'chrome',name:'PRIVATE_OTHER_WINDOW',rect:{x:1200,y:100,width:300,height:200},children:[field('PRIVATE_OTHER_CONTENT')]});
  const id=registry.operator.approveLocalSelection({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],image,ttlMs:1000});
  const args={holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,grantId:id,image,authorize:()=>{}};
  return {d,registry,id,args,advance:()=>{clock+=1001;},rollback:()=>{clock-=1;}};
}
test('explicit active view: exact approved holder/device/window, read-only and no other window enumeration',async()=>{
  const {d,registry,id,args}=scopedDesktop();
  assert.equal(registry.reader.approveLocalSelection,undefined);
  assert.throws(()=>registry.operator.approveLocalSelection({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],image:true,ttlMs:900001}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  const v=await d.session.seeActiveView(args);
  assert.equal(v.scope,'EXPLICIT_ACTIVE_VIEW');assert.equal(v.control,'ACTIVE_VIEW_READ_ONLY');
  assert.equal(v.window.hwnd,7);assert.deepEqual(v.windows.map(x=>x.hwnd),[7]);
  assert.ok(v.image && v.elements.every(e=>e.can.length===0));
  assert.ok(!JSON.stringify(v).includes('PRIVATE_OTHER'));assert.ok(!JSON.stringify(v).includes(id));
  await assert.rejects(d.session.act({holder:ACTIVE_HOLDER,viewId:v.viewId,element:numberOf(v,'Body'),action:'type',text:'not allowed'}),/SCREEN_ACTIVE_VIEW_READ_ONLY/);
  await assert.rejects(d.session.act({holder:ACTIVE_HOLDER,viewId:v.viewId,element:numberOf(v,'Body'),action:'type',text:'again'}),/SCREEN_ACTIVE_VIEW_READ_ONLY/);
  assert.equal(d.log.length,0);
});
test('explicit active view: unissued, wrong holder/device, expired/revoked replay and image scope refuse before frame',async()=>{
  const {d,registry,id,args,advance}=scopedDesktop({image:false});
  let frames=0;d.frame=()=>{frames++;throw Error('must not capture')};
  for(const bad of [{...args,authorize:undefined},{...args,grantId:'unissued'},{...args,holder:'b'.repeat(32)},{...args,device:'pc-fixture-two'},{...args,image:true}]) {
    await assert.rejects(d.session.seeActiveView(bad),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  }
  const read=await d.session.seeActiveView(args);assert.equal(read.image,undefined);
  assert.equal(frames,0);
  advance();await assert.rejects(d.session.seeActiveView(args),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  const next=registry.operator.approveLocalSelection({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],image:false,ttlMs:1000});
  assert.equal(registry.operator.revoke(next),true);
  await assert.rejects(d.session.seeActiveView({...args,grantId:next}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  await assert.rejects(desktop().session.seeActiveView({...args,grantId:id}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  assert.equal(frames,0);assert.equal(d.log.length,0);
  const rolled=scopedDesktop({image:false});rolled.rollback();
  await assert.rejects(rolled.d.session.seeActiveView(rolled.args),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
});
test('explicit active view: target drift or grant revocation in flight withholds the entire result',async()=>{
  for (const change of ['title','pid','rect','process-birth','runtime-id','class','revoke','process','desktop-grant']) {
    const {d,registry,id,args}=scopedDesktop();const frame=d.frame;
    d.frame=()=>{
      if(change==='title')d.windows[0].name='OTHER_PRIVATE_TITLE';
      if(change==='pid')d.windows[0].processId=71;
      if(change==='process-birth')d.windows[0].processBirth='2026-12-27T18:00:01.1234567Z';
      if(change==='runtime-id')d.windows[0].windowRuntimeId='42,7,71';
      if(change==='class')d.windows[0].className='OtherWindow';
      if(change==='rect')d.windows[0].rect={...d.windows[0].rect,x:101};
      if(change==='process')d.windows[0].processName='chrome';
      if(change==='revoke')registry.operator.revoke(id);
      if(change==='desktop-grant')d.grant={...GRANT,enabled:false};
      return frame();
    };
    await assert.rejects(d.session.seeActiveView(args),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
    assert.equal(d.log.length,0);
  }
});
test('explicit active view: password or payment appearing after selection withholds all semantic facts and pixels',async()=>{
  for(const image of [false,true]){
    const {d,args}=scopedDesktop({image});let frames=0;d.frame=()=>{frames++;throw Error('must not capture')};
    d.windows[0].children.push(field('Password',{isPassword:true}));
    await assert.rejects(d.session.seeActiveView(args),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);assert.equal(frames,0);
    d.windows[0].children.pop();d.windows[0].children.push(button('Pay now'),field('Card number'));
    await assert.rejects(d.session.seeActiveView(args),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);assert.equal(frames,0);
  }
  const {d,args}=scopedDesktop();const frame=d.frame;
  d.frame=()=>{d.windows[0].children.push(field('Password',{isPassword:true}));return frame();};
  await assert.rejects(d.session.seeActiveView(args),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
});
test('explicit active view: wrong target before capture and stale frame never leak pixels',async()=>{
  const changed=scopedDesktop();changed.d.windows[0].name='PRIVATE_NEW_TITLE';
  let captures=0;changed.d.frame=()=>{captures++;throw Error('must not capture')};
  await assert.rejects(changed.d.session.seeActiveView(changed.args),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  assert.equal(captures,0);
  const stale=scopedDesktop();stale.d.frame=()=>({state:'STALE',error:'WITNESS_FRAME_NOT_NEW'});
  const view=await stale.d.session.seeActiveView(stale.args);
  assert.equal(view.image,undefined);assert.equal(view.imageUnavailable,'WITNESS_FRAME_NOT_NEW');
  assert.deepEqual(view.windows.map(x=>x.hwnd),[7]);
});
test('explicit active view: missing target never falls back to another window',async()=>{
  const {d,args}=scopedDesktop({image:false});d.windows.shift();
  await assert.rejects(d.session.seeActiveView(args),/SCREEN_WINDOW_NOT_FOUND/);
});
test('explicit active view uses real workspace scope admission and rechecks mandate during frame',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-active-view-revoke-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const project=path.join(dir,'project');fs.mkdirSync(project);
  const {d,args}=scopedDesktop();
  const ws=createLinkWorkspace({file:path.join(dir,'state','access.json'),root:()=>project,protectedRoots:[path.join(dir,'state')],queue:()=>{},screen:d.session});
  await assert.rejects(ws.screenSeeActiveView(args),/WORKSPACE_TOOLS_OFF/);
  ws.setAccess('act');ws.setMandate({purpose:'synthetic read only',scope:['read'],folder:project});
  await assert.rejects(ws.screenSeeActiveView(args),/MANDATE_REQUIRED/);
  ws.setMandate({purpose:'synthetic scoped view',scope:['read','screen'],folder:project});
  const view=await ws.screenSeeActiveView(args);assert.equal(view.scope,'EXPLICIT_ACTIVE_VIEW');
  const frame=d.frame;d.frame=()=>{ws.revokeMandate();return frame();};
  await assert.rejects(ws.screenSeeActiveView(args),/SCREEN_WORKSPACE_ACCESS_CHANGED/);
  assert.equal(d.log.length,0);
});

test('scoped reviewer proof accepts the exact observed Swedish Notepad title, not lookalikes', async () => {
  const d=desktop();
  const valid='JACO-HARNESS-SCREEN-TEST.txt - Anteckningar++';
  d.windows[0].name=valid;
  const v=await d.session.see({holder:'reviewer',proof:true});
  assert.equal(v.window.title,valid);
  assert.equal(v.scope,'SYNTHETIC_SCREEN_TEST');
  assert.equal(v.control,'TEST_READ_ONLY');
  assert.deepEqual(v.windows.map(x=>x.hwnd),[7]);
  assert.ok(v.image && v.elements.every(e=>e.can.length===0));
  await assert.rejects(d.session.act({holder:'reviewer',viewId:v.viewId,element:numberOf(v,'Body'),action:'type',text:'not allowed'}),/SCREEN_PROOF_READ_ONLY/);
  for (const bad of ['JACO-HARNESS-SCREEN-TEST.txt - Anteckningar+','JACO-HARNESS-SCREEN-TEST.txt - Anteckningar+++','JACO-HARNESS-SCREEN-TEST.txt - Notepad++','OTHER.txt - Anteckningar++','JACO-HARNESS-SCREEN-TEST.txt.bak - Anteckningar++']) {
    d.windows[0].name=bad;
    await assert.rejects(d.session.see({holder:'reviewer',proof:true}),/SCREEN_PROOF_WINDOW_REQUIRED/);
  }
  d.windows[0].name=valid;d.windows[0].processName='notepad++';
  await assert.rejects(d.session.see({holder:'reviewer',proof:true}),/SCREEN_PROOF_WINDOW_REQUIRED/);
  assert.equal(d.log.length,0);
});

test('owner selection candidate metadata requires exact incarnation, local scope and known nonsecret target',async()=>{
  const {d,registry}=scopedDesktop({image:false});
  const candidates=await d.session.activeViewCandidates({authorize:()=>{},image:false});
  assert.equal(candidates.length,1);const selected=candidates[0];
  assert.deepEqual(Object.keys(selected).sort(),['hwnd','processId','processName','name','processBirth','windowRuntimeId','className','rect'].sort());
  assert.equal(selected.hwnd,7);assert.equal(selected.processBirth,'2026-12-27T18:00:00.1234567Z');
  assert.ok(!JSON.stringify(candidates).includes('PRIVATE_OTHER')&&!JSON.stringify(candidates).includes('Body'));
  assert.deepEqual(await d.session.verifyActiveViewCandidate({selectedWindow:selected,authorize:()=>{},image:false}),selected);
  await assert.rejects(d.session.activeViewCandidates({image:false}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  d.images=false;await assert.rejects(d.session.activeViewCandidates({authorize:()=>{},image:true}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  d.windows[0].children.push(field('Password',{isPassword:true}));
  assert.deepEqual(await d.session.activeViewCandidates({authorize:()=>{},image:false}),[]);
  d.windows[0].children.pop();
  d.windows[0].processBirth=null;
  assert.deepEqual(await d.session.activeViewCandidates({authorize:()=>{},image:false}),[]);
  assert.throws(()=>registry.operator.approveLocalSelection({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],image:false,ttlMs:1000}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  await assert.rejects(d.session.verifyActiveViewCandidate({selectedWindow:selected,authorize:()=>{},image:false}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  assert.equal(d.log.length,0);
});
test('owner selection does not retain a replaced local mandate or same-PID new process incarnation',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-owner-selection-mandate-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const project=path.join(dir,'project');fs.mkdirSync(project);
  const {d}=scopedDesktop({image:false});
  const ws=createLinkWorkspace({file:path.join(dir,'state','access.json'),root:()=>project,protectedRoots:[path.join(dir,'state')],queue:()=>{},screen:d.session});
  ws.setAccess('act');ws.setMandate({purpose:'synthetic selection',scope:['read','screen'],folder:project});
  const selection=await ws.activeViewCandidates({image:false});assert.equal(selection.candidates.length,1);
  const selected=selection.candidates[0];
  const registry=createScreenViewGrants(), holder='a'.repeat(32),device='fixture-device';
  const grantId=registry.operator.approveLocalSelection({holder,device,selectedWindow:selected,image:false,ttlMs:10000,admission:selection.authorize});
  assert.equal(registry.reader.authorize({id:grantId,holder,device}).target.hwnd,selected.hwnd);
  d.windows[0].processBirth='2026-12-27T18:00:05.1234567Z';
  await assert.rejects(selection.verify(selected),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  d.windows[0].processBirth=selected.processBirth;
  ws.setMandate({purpose:'different synthetic mandate',scope:['read','screen'],folder:project});
  await assert.rejects(selection.verify(selected),/SCREEN_WORKSPACE_ACCESS_CHANGED/);
  assert.throws(()=>registry.reader.authorize({id:grantId,holder,device}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  assert.equal(d.log.length,0);
});

test('selected task actions require an explicit bounded lease and exact fresh numbered target',async()=>{
  const {d,registry,args}=scopedDesktop({image:false});
  assert.throws(()=>registry.operator.approveLocalTask({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],actions:['type'],actionLimit:2,ttlMs:10000}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  const grantId=registry.operator.approveLocalTask({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],actions:['type','click'],actionLimit:2,ttlMs:10000,admission:()=>{}});
  const readArgs={...args,grantId},activeTask={id:grantId,holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,image:false};
  let view=await d.session.seeActiveView(readArgs);assert.equal(view.scope,'EXPLICIT_ACTIVE_TASK');assert.equal(view.control,'ACTIVE_VIEW_TASK');assert.equal(view.remainingActions,2);
  assert.ok(view.elements.find(e=>e.label==='Body').can.includes('type'));
  const action={holder:ACTIVE_HOLDER,viewId:view.viewId,element:numberOf(view,'Body'),action:'type',text:'synthetic',image:false};
  await assert.rejects(d.session.act(action),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  await assert.rejects(d.session.act({...action,activeTask:{...activeTask,id:'not-selected'}}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  await assert.rejects(d.session.act({...action,activeTask,action:'toggle'}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  await assert.rejects(d.session.act({...action,activeTask,image:true}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  assert.equal(d.log.length,0);
  let result=await d.session.act({...action,activeTask});assert.equal(result.outcome,'CHANGED');assert.equal(result.view.remainingActions,1);assert.equal(d.typed[0],'synthetic');
  await assert.rejects(d.session.act({...action,activeTask}),/SCREEN_VIEW_UNKNOWN/);
  view=result.view;result=await d.session.act({holder:ACTIVE_HOLDER,viewId:view.viewId,element:numberOf(view,'Save'),action:'click',image:false,activeTask});
  assert.equal(result.view.remainingActions,0);assert.ok(result.view.elements.every(e=>e.can.length===0));assert.equal(d.log.length,2);
  await assert.rejects(d.session.act({holder:ACTIVE_HOLDER,viewId:result.view.viewId,element:numberOf(result.view,'Save'),action:'click',image:false,activeTask}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
});
test('selected task cannot act after credential appearance, changed native incarnation or revoked admission',async()=>{
  for(const change of ['password','changed-birth','revoked']){
    const {d,registry,args}=scopedDesktop({image:false});let admitted=true;
    const grantId=registry.operator.approveLocalTask({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],actions:['type'],actionLimit:2,ttlMs:10000,admission:()=>{if(!admitted)throw Error('revoked');}});
    const view=await d.session.seeActiveView({...args,grantId}),activeTask={id:grantId,holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,image:false};
    if(change==='password')d.windows[0].children.push(field('Password',{isPassword:true}));
    if(change==='revoked')admitted=false;
    if(change==='changed-birth')d.beforeExecute=()=>{d.windows[0].processBirth='2026-12-27T18:00:02.1234567Z';};
    await assert.rejects(d.session.act({holder:ACTIVE_HOLDER,viewId:view.viewId,element:numberOf(view,'Body'),action:'type',text:'synthetic',image:false,activeTask}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED|SCREEN_CHANGED/);
    assert.equal(d.log.length,0);
  }
});
test('explicit navigation permission stays in the same browser incarnation and requires a fresh view each action',async()=>{
  const {d,registry,args}=scopedDesktop({image:false});
  assert.throws(()=>registry.operator.approveLocalTask({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],actions:['click'],actionLimit:2,ttlMs:10000,admission:()=>{},allowNavigation:true}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  d.windows[0].processName='chrome';d.grant={...GRANT,allowed_processes:['chrome']};
  const grantId=registry.operator.approveLocalTask({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:d.windows[0],actions:['click'],actionLimit:2,ttlMs:10000,admission:()=>{},allowNavigation:true});
  const activeTask={id:grantId,holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,image:false};
  const view=await d.session.seeActiveView({...args,grantId});
  d.windows[0].name='Different page';
  await assert.rejects(d.session.act({holder:ACTIVE_HOLDER,viewId:view.viewId,element:numberOf(view,'Save'),action:'click',image:false,activeTask}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED|SCREEN_CHANGED/);
  const fresh=await d.session.seeActiveView({...args,grantId});assert.equal(fresh.window.title,'Different page');
  await d.session.act({holder:ACTIVE_HOLDER,viewId:fresh.viewId,element:numberOf(fresh,'Save'),action:'click',image:false,activeTask});
  d.windows[0].windowRuntimeId='999,123';await assert.rejects(d.session.seeActiveView({...args,grantId}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  assert.equal(d.log.length,1);
});

test('selected task workspace issues only from act mandate and retains sanitized actual receipt',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-selected-task-workspace-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const project=path.join(dir,'project');fs.mkdirSync(project);
  const {d,registry}=scopedDesktop({image:false}),queued=[];
  const ws=createLinkWorkspace({file:path.join(dir,'state','access.json'),root:()=>project,protectedRoots:[path.join(dir,'state')],queue:a=>queued.push(a),screen:d.session});
  ws.setAccess('read');
  await assert.rejects(ws.activeViewCandidates({image:false,task:true}));
  ws.setAccess('act');ws.setMandate({purpose:'synthetic selected task',scope:['read','screen'],folder:project});
  const candidates=await ws.activeViewCandidates({image:false,task:true});const chosen=await candidates.verify(candidates.candidates[0]);
  const grantId=registry.operator.approveLocalTask({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,selectedWindow:chosen,image:false,actions:['type'],actionLimit:2,ttlMs:10000,admission:candidates.authorize});
  const view=await ws.screenSeeActiveView({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,grantId,image:false});
  const request={holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,grantId,viewId:view.viewId,element:numberOf(view,'Body'),action:'type',text:'synthetic typed value',image:false};
  const receipt=await ws.screenActActiveView(request);assert.equal(receipt.verified,true);assert.equal(receipt.status,'DONE');
  assert.equal(queued.length,1);assert.ok(!JSON.stringify(queued).includes('synthetic typed value'));assert.equal(receipt.screen.view.remainingActions,1);
  ws.setMandate({purpose:'different synthetic task',scope:['read','screen'],folder:project});
  await assert.rejects(ws.screenSeeActiveView({holder:ACTIVE_HOLDER,device:ACTIVE_DEVICE,grantId,image:false}),/SCREEN_ACTIVE_VIEW_NOT_GRANTED/);
  assert.equal(d.log.length,1);
});
