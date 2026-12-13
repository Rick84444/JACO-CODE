// Deep-space backdrop for JACO Remote: nebula light and star particles on one canvas.
// Cheap by design: nebula is painted once, stars are capped by screen area, frames are throttled,
// it stops when the page is hidden and draws one still frame for people who ask for less motion.
export function startCosmos(canvas){
  if(!canvas?.getContext)return;
  const g=canvas.getContext('2d');const still=matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w=0,h=0,dpr=1,stars=[],nebula=null,shoot=null,last=0,raf=0;
  const rnd=(a,b)=>a+Math.random()*(b-a);
  function paintNebula(){
    nebula=document.createElement('canvas');nebula.width=w*dpr;nebula.height=h*dpr;const n=nebula.getContext('2d');n.scale(dpr,dpr);
    const blob=(x,y,r,c)=>{const gr=n.createRadialGradient(x,y,0,x,y,r);gr.addColorStop(0,c);gr.addColorStop(1,'rgba(0,0,0,0)');n.fillStyle=gr;n.fillRect(0,0,w,h);};
    n.globalCompositeOperation='lighter';
    blob(w*.5,h*.26,w*.75,'rgba(40,90,255,.26)');blob(w*.12,h*.55,w*.6,'rgba(130,60,230,.2)');
    blob(w*.92,h*.72,w*.55,'rgba(20,190,230,.10)');blob(w*.7,h*.12,w*.35,'rgba(255,170,80,.06)');
    for(let i=0;i<70;i++)blob(rnd(0,w),rnd(0,h),rnd(20,90),`rgba(${rnd(60,140)|0},${rnd(110,200)|0},255,${rnd(.008,.03)})`);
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
    if(!still){
      if(!shoot&&Math.random()<.004)shoot={x:rnd(w*.2,w),y:rnd(0,h*.4),vx:-rnd(5,9),vy:rnd(2,4),life:1};
      if(shoot){const s=shoot;const gr=g.createLinearGradient(s.x,s.y,s.x-s.vx*14,s.y-s.vy*14);gr.addColorStop(0,`rgba(200,235,255,${s.life})`);gr.addColorStop(1,'rgba(200,235,255,0)');
        g.strokeStyle=gr;g.lineWidth=1.4;g.beginPath();g.moveTo(s.x,s.y);g.lineTo(s.x-s.vx*14,s.y-s.vy*14);g.stroke();s.x+=s.vx;s.y+=s.vy;s.life-=.018;if(s.life<=0)shoot=null;}
    }
  }
  function loop(t){raf=requestAnimationFrame(loop);if(t-last<33)return;last=t;draw(t);}
  addEventListener('resize',resize);resize();
  if(still)return;
  document.addEventListener('visibilitychange',()=>{cancelAnimationFrame(raf);if(document.visibilityState==='visible')raf=requestAnimationFrame(loop);});
  raf=requestAnimationFrame(loop);
}
