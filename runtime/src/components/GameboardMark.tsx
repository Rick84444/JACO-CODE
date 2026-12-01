import React, { useEffect, useRef } from 'react';
const moduleUrl='/branding/gameboard-mark.mjs';
export function GameboardMark({size}:{size:number}){
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{const canvas=ref.current;if(!canvas)return;let disposed=false;let detach:(()=>void)|undefined;
    import(/* @vite-ignore */ moduleUrl).then(m=>{if(!disposed)detach=m.attachGameboardMark(canvas);}).catch(()=>{});
    return()=>{disposed=true;detach?.();};},[]);
  return <span aria-hidden="true" data-testid="gameboard-v2-mark" style={{width:size,height:size,position:'relative',display:'inline-block',flexShrink:0}}>
    <img alt="" src="/branding/gameboard-v2-fallback.svg" style={{position:'absolute',inset:0,width:'100%',height:'100%'}}/>
    <canvas ref={ref} width={Math.min(160,size*2)} height={Math.min(160,size*2)} style={{position:'absolute',inset:0,width:size,height:size,opacity:0}}/>
  </span>;
}
