// Deep-space backdrop for JACO Remote: nebula light and star particles on one canvas.
// Cheap by design: nebula is painted once, stars are capped by screen area, frames are throttled,
// it stops when the page is hidden and draws one still frame for people who ask for less motion.
export function startCosmos(canvas){
  if(!canvas?.getContext)return {burst(){},implode(){}};
  const g=canvas.getContext('2d');const still=matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w=0,h=0,dpr=1,stars=[],nebula=null,shoot=null,last=0,raf=0,parts=[];
  const rnd=(a,b)=>a+Math.random()*(b-a);
  function paintNebula(){
    nebula=document.createElement('canvas');nebula.width=w*dpr;nebula.height=h*dpr;const n=nebula.getContext('2d');n.scale(dpr,dpr);
    const blob=(x,y,r,c)=>{const gr=n.createRadialGradient(x,y,0,x,y,r);gr.addColorStop(0,c);gr.addColorStop(1,'rgba(0,0,0,0)');n.fillStyle=gr;n.fillRect(0,0,w,h);};
    n.globalCompositeOperation='lighter';
    blob(w*.5,h*.26,w*.75,'rgba(40,90,255,.12)');blob(w*.12,h*.55,w*.6,'rgba(110,50,220,.08)');
    blob(w*.92,h*.72,w*.55,'rgba(20,190,230,.05)');blob(w*.7,h*.12,w*.35,'rgba(255,170,80,.03)');
    for(let i=0;i<70;i++)blob(rnd(0,w),rnd(0,h),rnd(20,90),`rgba(${rnd(60,140)|0},${rnd(110,200)|0},255,${rnd(.004,.014)})`);
  }
  function resize(){
    dpr=Math.min(1.5,devicePixelRatio||1);w=innerWidth;h=innerHeight;canvas.width=w*dpr;canvas.height=h*dpr;
    const count=Math.min(420,Math.round(w*h/1400));
    stars=Array.from({length:count},()=>{const z=Math.random();return{x:rnd(0,w),y:rnd(0,h),z,r:.25+z*z*1.0,tw:rnd(0,6.3),sp:rnd(.6,2.2),hue:Math.random()<.12?'255,214,160':Math.random()<.3?'170,210,255':'235,242,255'};});
    paintNebula();draw(performance.now());
  }
  function draw(t){
    g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);g.drawImage(nebula,0,0,w,h);
    const drift=still?0:t*0.004;
    for(const s of stars){
      const a=still?.75:.45+.55*Math.abs(Math.sin(s.tw+t*0.001*s.sp));
      let y=(s.y+drift*s.z)%h;g.fillStyle=`rgba(${s.hue},${a*(.35+s.z*.65)})`;
      g.beginPath();g.arc(s.x,y,s.r,0,6.283);g.fill();
      if(s.r>1.1){g.fillStyle=`rgba(${s.hue},${a*.06})`;g.beginPath();g.arc(s.x,y,s.r*2.6,0,6.283);g.fill();}
    }
    drawParts();
    if(!still){
      if(!shoot&&Math.random()<.004)shoot={x:rnd(w*.2,w),y:rnd(0,h*.4),vx:-rnd(5,9),vy:rnd(2,4),life:1};
      if(shoot){const s=shoot;const gr=g.createLinearGradient(s.x,s.y,s.x-s.vx*14,s.y-s.vy*14);gr.addColorStop(0,`rgba(200,235,255,${s.life})`);gr.addColorStop(1,'rgba(200,235,255,0)');
        g.strokeStyle=gr;g.lineWidth=1.4;g.beginPath();g.moveTo(s.x,s.y);g.lineTo(s.x-s.vx*14,s.y-s.vy*14);g.stroke();s.x+=s.vx;s.y+=s.vy;s.life-=.018;if(s.life<=0)shoot=null;}
    }
  }
  function drawParts(){
    if(!parts.length)return;g.globalCompositeOperation='lighter';
    for(const p of parts){p.x+=p.vx;p.y+=p.vy;p.vx*=p.drag;p.vy*=p.drag;p.life-=p.decay;
      if(p.tx!==undefined){p.x+=(p.tx-p.x)*.08;p.y+=(p.ty-p.y)*.08;}
      const a=Math.max(0,p.life);g.fillStyle=`rgba(${p.c},${a})`;g.beginPath();g.arc(p.x,p.y,p.r,0,6.283);g.fill();
      g.fillStyle=`rgba(${p.c},${a*.18})`;g.beginPath();g.arc(p.x,p.y,p.r*3.2,0,6.283);g.fill();}
    g.globalCompositeOperation='source-over';parts=parts.filter(p=>p.life>0);
  }
  function loop(t){raf=requestAnimationFrame(loop);if(t-last<33)return;last=t;draw(t);}
  addEventListener('resize',resize);resize();
  const api={
    burst(x,y,r){if(still)return;for(let i=0;i<260;i++){const a=Math.random()*6.283,d=Math.random()*r,s=rnd(1.5,6);parts.push({x:x+Math.cos(a)*d,y:y+Math.sin(a)*d*.9,vx:Math.cos(a)*s,vy:Math.sin(a)*s-rnd(0,1.5),drag:.955,r:rnd(.6,2.2),life:1,decay:rnd(.012,.028),c:Math.random()<.15?'255,200,120':Math.random()<.5?'120,210,255':'225,240,255'});}},
    implode(x,y,r){if(still)return;for(let i=0;i<220;i++){const a=Math.random()*6.283,d=r*rnd(1.6,3.2);parts.push({x:x+Math.cos(a)*d,y:y+Math.sin(a)*d,vx:0,vy:0,tx:x+rnd(-r,r)*.3,ty:y+rnd(-r,r)*.3,drag:1,r:rnd(.6,2),life:1,decay:.03,c:Math.random()<.5?'120,210,255':'225,240,255'});}},
  };
  if(still)return api;
  document.addEventListener('visibilitychange',()=>{cancelAnimationFrame(raf);if(document.visibilityState==='visible')raf=requestAnimationFrame(loop);});
  raf=requestAnimationFrame(loop);
  return api;
}
