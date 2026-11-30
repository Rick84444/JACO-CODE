// Which parts of the suit mesh become which garment. Kept free of three.js so it can be tested without a renderer.
const HIDDEN=Object.freeze([
  'Aura suit / reinforced_textile','Aura suit / brushed_titanium','Aura suit / light_insert',
  'Aura seam graphite','Aura cyan narrow light guide'
]);
export const WAIST_HEIGHT=1.055;
export const OUTFIT_COLOURS=Object.freeze({sweater:0x8c847b,trousers:0x2a2a2d,boots:0x6a4f3f,sole:0x2a211b,laces:0x8a7666});
export function outfitPart(name){
  if(HIDDEN.includes(name))return 'hidden';
  return {'Aura suit / technical_textile':'garment','Aura suit / boot_upper':'boot','Aura suit / boot_outsole':'sole','Aura stitch thread':'thread'}[name]||null;
}
// How far the cloth stands off the fitted suit, in metres, by the bone it follows (operator 2026-11-29: "looser, not
// like a skin"). Hands, feet, neck and head stay where they are, so cuffs, collar and boots close on the body.
// Halved after the operator found the inflated arms unreal.
const LOOSE=[[/ForeArm$/,.007],[/Arm$/,.0075],[/Shoulder$/,.005],[/Spine2$/,.012],[/Spine1$/,.015],[/Spine$/,.014],[/Hips$/,.007],[/UpLeg$/,.006],[/Leg$/,.008]];
export function boneLooseness(name){
  for(const [pattern,amount] of LOOSE)if(pattern.test(name||''))return amount;
  return 0;
}
// The sweater's hem stands a little further out where it falls over the trousers.
export function bootTuck(y){const t=Math.min(1,Math.max(0,(y-.40)/.12));return t*t*(3-2*t);}
export function hemLooseness(y){return y>WAIST_HEIGHT&&y<WAIST_HEIGHT+.06?.007*(1-(y-WAIST_HEIGHT)/.06):0;}
// Pushes each vertex out along its normal; normals are averaged over vertices that share a position so seams in the
// mesh stay closed. joints/weights are the skin attributes (4 per vertex), bones the skeleton's bone names.
export function loosenCloth(position,normal,joints,weights,bones,sleeves=null){
  const count=position.length/3,key=i=>`${Math.round(position[i*3]*1e4)},${Math.round(position[i*3+1]*1e4)},${Math.round(position[i*3+2]*1e4)}`;
  const shared=new Map();
  for(let i=0;i<count;i++){const k=key(i),n=shared.get(k)||[0,0,0];n[0]+=normal[i*3];n[1]+=normal[i*3+1];n[2]+=normal[i*3+2];shared.set(k,n);}
  const amounts=bones.map(boneLooseness),out=new Float32Array(position);
  for(let i=0;i<count;i++){
    let d=0;for(let j=0;j<4;j++)d+=(amounts[joints[i*4+j]]||0)*weights[i*4+j];
    if(position[i*3+1]>WAIST_HEIGHT)d+=hemLooseness(position[i*3+1]);
    // The trouser legs close in at the boot tops, so they tuck in rather than stand over the shafts.
    d*=bootTuck(position[i*3+1]);
    // The sweater's short upper arm ends on top of the long sleeve; its edge is tucked just under the sleeve, so it
    // leaves no ring across the arm.
    if(sleeves&&!sleeves[i]&&position[i*3+1]>1.15)d-=ARMHOLE_TUCK*edge(.17,.23,Math.abs(position[i*3]));
    const n=shared.get(key(i)),l=Math.hypot(n[0],n[1],n[2]);
    if(!d||!l)continue;
    for(let c=0;c<3;c++)out[i*3+c]+=n[c]/l*d;
  }
  return out;
}
export const ARMHOLE_TUCK=.009;
const edge=(a,b,v)=>{const t=Math.min(1,Math.max(0,(v-a)/(b-a)));return t*t*(3-2*t);};
// Marks the vertices of the separate sleeve pieces: connected parts (by shared positions) that start away from the
// middle of the body and reach out along the arm.
export function sleeveVertices(position,index){
  const count=position.length/3,parent=Array.from({length:count},(_,i)=>i),first=new Map();
  const find=i=>{while(parent[i]!==i)i=parent[i]=parent[parent[i]];return i;},join=(a,b)=>{parent[find(a)]=find(b);};
  for(let i=0;i<count;i++){const k=`${Math.round(position[i*3]*1e4)},${Math.round(position[i*3+1]*1e4)},${Math.round(position[i*3+2]*1e4)}`;if(first.has(k))join(i,first.get(k));else first.set(k,i);}
  for(let k=0;k+2<index.length;k+=3){join(index[k],index[k+1]);join(index[k+1],index[k+2]);}
  const span=new Map();
  for(let i=0;i<count;i++){const r=find(i),x=Math.abs(position[i*3]),s=span.get(r)||[Infinity,0];s[0]=Math.min(s[0],x);s[1]=Math.max(s[1],x);span.set(r,s);}
  return Uint8Array.from({length:count},(_,i)=>{const s=span.get(find(i));return s[0]>.12&&s[1]>.35?1:0;});
}
// Ends each sleeve in a clean ring at the wrist: cloth of the forearm and hand beyond the cuff plane is pulled back
// onto it (the fitted suit reached down over the hand in a ragged edge). wrists: {side, at, axis} in bind space.
export function trimCuffs(position,joints,weights,bones,wrists){
  let moved=0;
  const arm=wrists.map(w=>bones.map(name=>name===w.side+'ForeArm'||String(name).startsWith(w.side+'Hand')));
  for(let i=0;i<position.length/3;i++){
    for(let s=0;s<wrists.length;s++){
      let share=0;for(let j=0;j<4;j++)if(arm[s][joints[i*4+j]])share+=weights[i*4+j];
      if(share<.5)continue;
      const {at,axis}=wrists[s];
      let t=0;for(let c=0;c<3;c++)t+=(position[i*3+c]-at[c])*axis[c];
      if(t<=0)continue;
      for(let c=0;c<3;c++)position[i*3+c]-=axis[c]*t;
      // Nothing pulled back may stand out past the cuff.
      const limit=wrists[s].radii?.[1];
      if(limit){
        const off=[0,1,2].map(c=>position[i*3+c]-at[c]),r=Math.hypot(...off);
        if(r>limit*.96)for(let c=0;c<3;c++)position[i*3+c]=at[c]+off[c]*limit*.96/r;
      }
      moved++;
    }
  }
  return moved;
}
// Keeps only the triangles the predicate accepts; used to drop the stitches on the former pockets.
export function keepTriangles(index,position,keep){
  const out=[];
  for(let k=0;k+2<index.length;k+=3){
    const tri=[index[k],index[k+1],index[k+2]];
    const centre=[0,1,2].map(c=>(position[tri[0]*3+c]+position[tri[1]*3+c]+position[tri[2]*3+c])/3);
    if(keep(centre))out.push(...tri);
  }
  return out;
}

// The clothes cut from the operator's full-figure photos (1024 x 1536, front and back), placed on the garment in the
// bind pose. Heights are matched at the collar, shoulders, hem, crotch and trouser ends; widths at the hips.
export const BODY_PHOTO=Object.freeze({width:1024,height:1536,front:512,back:510,pxPerMetre:720,
  heights:Object.freeze([[1.52,262],[1.46,300],[1.055,592],[.80,830],[.10,1385]]),
  // Each sleeve in the front photo: shoulder to cuff, centre line, image left is her right side.
  sleeve:Object.freeze({shoulder:[385,292],cuff:[356,630],halfWidth:20,radius:.045})});
export function photoHeight(y,s=BODY_PHOTO){
  const h=s.heights;
  if(y>=h[0][0])return h[0][1]-(y-h[0][0])*(h[1][1]-h[0][1])/(h[0][0]-h[1][0]);
  for(let i=1;i<h.length;i++)if(y>=h[i][0]){const [y0,v0]=h[i-1],[y1,v1]=h[i];return v0+(v1-v0)*(y0-y)/(y0-y1);}
  const [y0,v0]=h[h.length-2],[y1,v1]=h[h.length-1];return v1+(v1-v0)*(y1-y)/(y0-y1);
}
// [front u, front v, back u, back v] in texture space (v up) for a point of the body's cloth.
export function bodyPhotoUv(x,y,s=BODY_PHOTO){
  // Above the collar the photo shows her neck and hair.
  const v=1-Math.max(272,photoHeight(y,s))/s.height;
  return [(s.front+x*s.pxPerMetre)/s.width,v,(s.back-x*s.pxPerMetre)/s.width,v];
}
// For a sleeve: t from shoulder (0) to cuff (1) and the offset across the arm, seen from the front (metres).
export function sleevePhotoUv(side,t,across,s=BODY_PHOTO){
  const k=Math.min(1,Math.max(0,t)),{shoulder,cuff,halfWidth,radius}=s.sleeve;
  // The sleeve in the photo is a narrow strip; the arm's girth is fitted into it.
  across=Math.max(-1,Math.min(1,across/radius))*halfWidth/s.pxPerMetre;
  const cx=shoulder[0]+(cuff[0]-shoulder[0])*k,cy=shoulder[1]+(cuff[1]-shoulder[1])*k;
  // Her left side is the mirror image; the back photo shows each side on the other half.
  const front=side<0?cx+across*s.pxPerMetre:2*s.front-cx+across*s.pxPerMetre;
  const back=2*s.back-(side<0?cx:2*s.front-cx)-across*s.pxPerMetre;
  return [front/s.width,1-cy/s.height,back/s.width,1-cy/s.height];
}

// Reversible bind-space tailoring of the garment only. Do not scale the skeleton or exposed skin.
export function tailorUpperBody(position,joints,weights,bones){
  const out=new Float32Array(position);
  for(let i=0;i<position.length/3;i++){
    const x=position[i*3],y=position[i*3+1],z=position[i*3+2];
    let torso=0,upper=0;
    for(let j=0;j<4;j++){
      const n=bones[joints[i*4+j]]||'',w=weights[i*4+j];
      if(/^Spine[0-9]*$/.test(n))torso+=w;
      if(/Shoulder$|(?<!Fore)Arm$/.test(n))upper+=w;
    }
    const influence=Math.min(1,torso+upper);
    const shoulder=edge(1.30,1.42,y)*(1-edge(1.47,1.56,y))*influence;
    const chest=edge(1.14,1.30,y)*(1-edge(1.40,1.51,y))*torso;
    const waist=edge(1.055,1.13,y)*(1-edge(1.23,1.32,y))*torso;
    // Keep the joint centers and hands intact. Reduce the exaggerated shoulder contour; reduce the waist width without changing the skeleton.
    out[i*3]=x*(1-.075*shoulder-.065*waist);
    out[i*3+2]=z*(1-.065*chest-.035*waist);
  }
  return out;
}
