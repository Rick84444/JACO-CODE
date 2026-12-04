import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chatHeightLimits, mountChatResize } from '../../site/jacocode.com/public/link/chat-layout.mjs';
function target(extra={}) {
  const events=new Map(),attrs=new Map();
  return {events,attrs,...extra,addEventListener:(key,handler)=>events.set(key,handler),
    setAttribute:(key,v)=>attrs.set(key,v),getAttribute:key=>attrs.get(key),
    emit:(key,props={})=>events.get(key)?.({preventDefault(){},...props})};
}
function fixture(){
  const storage=new Map(),css=new Map();
  const panel={dataset:{},style:{setProperty:(name,value)=>css.set(name,value)}};
  const handle=target({setPointerCapture(id){this.pointer=id;}});
  const viewport=target({height:720});
  const win=target({visualViewport:viewport,innerHeight:720,localStorage:{getItem:key=>storage.get(key),setItem:(key,v)=>storage.set(key,v),removeItem:key=>storage.delete(key)}});
  mountChatResize({panel,handle,log:{getBoundingClientRect:()=>({height:parseInt(css.get('--link-chat-height'))})},win});
  return {panel,handle,viewport,css,storage};
}
test('one finger can shrink and grow the log in bounded steps and the value survives as a layout preference',()=>{
  const {panel,handle,css,storage}=fixture();
  const height=()=>parseInt(css.get('--link-chat-height'));
  const start=height();
  handle.emit('pointerdown',{button:0,isPrimary:true,pointerId:1,clientY:500});
  handle.emit('pointermove',{pointerId:1,clientY:430});
  assert.equal(height(),start-70);
  handle.emit('pointermove',{pointerId:1,clientY:850});
  assert.equal(height(),chatHeightLimits(720).max);
  handle.emit('pointerup',{pointerId:1});
  assert.equal(storage.size,1);
  assert.equal(panel.dataset.chatResizing,undefined);
  assert.equal(Number(handle.getAttribute('aria-valuenow')),height());
});
test('a cancel restores last accepted height; keyboard and smaller viewport stay bounded',()=>{
  const {handle,viewport,css}=fixture();
  const height=()=>parseInt(css.get('--link-chat-height'));
  const start=height();
  handle.emit('pointerdown',{button:0,isPrimary:true,pointerId:1,clientY:500});
  handle.emit('pointermove',{pointerId:1,clientY:345});
  assert.notEqual(height(),start);
  handle.emit('pointercancel',{pointerId:1});
  assert.equal(height(),start);
  handle.emit('keydown',{key:'End'});
  assert.equal(height(),chatHeightLimits(720).max);
  viewport.height=310;viewport.emit('resize');
  assert.equal(height(),chatHeightLimits(310).max);
  handle.emit('keydown',{key:'Home'});
  assert.equal(height(),chatHeightLimits(310).min);
});
test('Link uses the exact existing brand asset and a labeled keyboard-accessible splitter',()=>{
  const source=fs.readFileSync(new URL('../../site/jacocode.com/public/link/remote.html',import.meta.url),'utf8');
  assert.match(source,/class="link-brand-logo" src="\/brand\/jaco-logo.png"/);
  assert.match(source,/id="chat-resize"[^>]+role="separator"[^>]+aria-orientation="horizontal"[^>]+tabindex="0"/);
});
