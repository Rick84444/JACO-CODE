// A thin-plate spline from the model's face (x, y in metres, bind pose) to the operator's close-up portrait
// (pixels of the 1199 x 1312 bald front portrait, so no hair hides the forehead; the texture is the crop below), and the outline that keeps the photo on the
// face. Free of three.js so it can be tested without a renderer. Landmarks measured on the V31 head and the portrait.
export const PHOTO_CROP=Object.freeze({x:250,y:120,width:750,height:960});
export const FACE_LANDMARKS=Object.freeze([
  [[-.0294,1.6516],[437,502]], [[.0294,1.6516],[777,502]],           // eyes
  [[.0014,1.6121],[617,708]],                                        // nose tip
  [[.0026,1.5849],[615,862]],                                        // lips
  [[-.0245,1.5855],[490,860]], [[.0245,1.5855],[745,852]],           // mouth corners
  [[0,1.548],[610,1065]],                                            // chin
  [[-.060,1.640],[268,571]], [[.060,1.640],[945,571]],               // cheek bones
  [[-.046,1.575],[328,920]], [[.046,1.575],[885,920]],               // jaw
  [[-.031,1.668],[428,418]], [[.031,1.668],[786,418]],               // brows
  [[0,1.705],[607,194]],                                             // forehead
  [[-.065,1.690],[272,300]], [[.065,1.690],[942,300]]                // temples
]);
// The face outline in the portrait, kept clear of the hair; the photo fades in over FEATHER pixels inside it.
export const FACE_OUTLINE=Object.freeze([[607,140],[470,160],[350,220],[280,300],[318,400],[330,520],[336,620],[346,750],[364,875],[408,960],[462,1018],[552,1045],[610,1050],[668,1043],[752,1012],[822,955],[866,895],[900,750],[880,620],[886,520],[890,400],[920,300],[850,210],[750,160]]);
export const FEATHER=36;
// Skin around the photo takes the portrait's skin colour with soft frontal shading, so there is no seam and no hard
// studio shadow on the jaw and neck (sRGB medians sampled in the portrait).
export const PHOTO_TONES=Object.freeze({neck:Object.freeze([150,104,82]),face:Object.freeze([160,117,96]),forehead:Object.freeze([174,127,103])});
export function insideOutline(u,v,outline=FACE_OUTLINE){
  let inside=false,nearest=Infinity;
  for(let i=0,j=outline.length-1;i<outline.length;j=i++){
    const [ax,ay]=outline[j],[bx,by]=outline[i];
    if((ay>v)!==(by>v)&&u<ax+(v-ay)*(bx-ax)/(by-ay))inside=!inside;
    const dx=bx-ax,dy=by-ay,t=Math.min(1,Math.max(0,((u-ax)*dx+(v-ay)*dy)/(dx*dx+dy*dy)));
    nearest=Math.min(nearest,Math.hypot(u-ax-t*dx,v-ay-t*dy));
  }
  return inside?nearest:-nearest;
}
export function toneWeight(y){return smooth(1.43,1.50,y);}
const smooth=(a,b,v)=>{const t=Math.min(1,Math.max(0,(v-a)/(b-a)));return t*t*(3-2*t);};
const kernel=r2=>r2>1e-12?r2*Math.log(r2):0;
function solve(a,b){
  const n=b.length;
  for(let c=0;c<n;c++){
    let p=c;for(let r=c+1;r<n;r++)if(Math.abs(a[r][c])>Math.abs(a[p][c]))p=r;
    [a[c],a[p]]=[a[p],a[c]];[b[c],b[p]]=[b[p],b[c]];
    if(Math.abs(a[c][c])<1e-12)throw Error('PHOTO_LANDMARKS_DEGENERATE');
    for(let r=c+1;r<n;r++){const f=a[r][c]/a[c][c];for(let k=c;k<n;k++)a[r][k]-=f*a[c][k];b[r]-=f*b[c];}
  }
  const x=new Array(n).fill(0);
  for(let r=n-1;r>=0;r--){let s=b[r];for(let k=r+1;k<n;k++)s-=a[r][k]*x[k];x[r]=s/a[r][r];}
  return x;
}
// The lower face of the model is longer than the operator's: measured from the eye line at the portrait's own scale
// (eye distance), her nose, lips and chin sit 2.4, 4 and 6 mm higher. Below the eyes the head is shortened by
// LOWER_FACE_SCALE toward the eye line; the shift fades out into the neck and toward the back of the head.
export const EYE_LINE=1.6516,LOWER_FACE_SCALE=.94;
export function lowerFaceShift(y,z){
  if(!Number.isFinite(y)||!Number.isFinite(z)||y>=EYE_LINE)return 0;
  const neck=smooth(1.49,1.548,y),front=smooth(-.085,-.025,z);
  return (EYE_LINE-y)*(1-LOWER_FACE_SCALE)*neck*front;
}
// Her jaw also narrows more toward a rounder chin than the model's square one (portrait outline, eye-distance scale).
export const CHIN_TAPER=.12;
export function chinTaper(y,z){
  if(!Number.isFinite(y)||!Number.isFinite(z))return 0;
  return CHIN_TAPER*smooth(1.50,1.545,y)*(1-smooth(1.556,1.60,y))*smooth(-.085,-.025,z);
}
export function fitLowerFace(position){
  if(!position)return 0;
  let moved=0;
  for(let i=0;i<position.length;i+=3){
    const y=position[i+1],z=position[i+2],d=lowerFaceShift(y,z);
    if(d<=0)continue;
    const fy=y+d;position[i+1]=fy;position[i]*=1-chinTaper(fy,z);moved++;
  }
  return moved;
}
// The landmarks were measured on the head before it was fitted; they move with it.
const fitted=pairs=>pairs.map(([[x,y],p])=>{const fy=y+lowerFaceShift(y,.1);return [[x*(1-chinTaper(fy,.1)),fy],p];});
export function fitSpline(pairs=fitted(FACE_LANDMARKS),smoothing=1e-5){
  // Model coordinates are scaled to head size so the system is well conditioned.
  const src=pairs.map(([m])=>[m[0]*10,(m[1]-1.62)*10]),n=src.length;
  const maps=[0,1].map(axis=>{
    const a=Array.from({length:n+3},()=>new Array(n+3).fill(0)),b=new Array(n+3).fill(0);
    for(let i=0;i<n;i++){
      for(let j=0;j<n;j++){const dx=src[i][0]-src[j][0],dy=src[i][1]-src[j][1];a[i][j]=kernel(dx*dx+dy*dy)+(i===j?smoothing:0);}
      a[i][n]=a[n][i]=1;a[i][n+1]=a[n+1][i]=src[i][0];a[i][n+2]=a[n+2][i]=src[i][1];b[i]=pairs[i][1][axis];
    }
    return solve(a,b);
  });
  return (x,y)=>{
    const px=x*10,py=(y-1.62)*10;
    return maps.map(w=>{let s=w[n]+w[n+1]*px+w[n+2]*py;for(let i=0;i<n;i++){const dx=px-src[i][0],dy=py-src[i][1];s+=w[i]*kernel(dx*dx+dy*dy);}return s;});
  };
}
export function faceMaskWeight(u,v,normalZ,z){
  if(![u,v,normalZ,z].every(Number.isFinite))return 0;
  return smooth(0,FEATHER,insideOutline(u,v))*smooth(-.12,.18,normalZ)*smooth(.04,.08,z);
}
// Per-vertex [texture u, texture v, weight]; texture v grows upward, as three.js samples a flipped image.
export function photoAttribute(position,normal,spline=fitSpline()){
  const count=position.length/3,out=new Float32Array(count*3);
  for(let i=0;i<count;i++){
    const x=position[i*3],y=position[i*3+1],z=position[i*3+2];
    if(y<1.50||y>1.76||z<.03||Math.abs(x)>.09)continue;
    const [u,v]=spline(x,y);
    const w=faceMaskWeight(u,v,normal[i*3+2],z);
    if(w<=0)continue;
    out[i*3]=(u-PHOTO_CROP.x)/PHOTO_CROP.width;out[i*3+1]=1-(v-PHOTO_CROP.y)/PHOTO_CROP.height;out[i*3+2]=w;
  }
  return out;
}
// The hair, cut out of the same portrait, hangs as a curved sheet in front of the head and chest. Pixels map to bind
// space around the eyes at the portrait's own scale; depth follows the forehead, passes the neck and clears the chest.
export const HAIR_SHEET=Object.freeze({width:1199,height:1312,u0:0,u1:1199,pxPerMetre:3850,eyeU:619,eyeV:466,eyeY:1.6516,columns:64,rows:84});
export function hairDepth(x,y){
  const round=Math.sqrt(Math.max(0,1-(x/.105)**2));
  const head=.078+.098*round,crown=head+(.085-head)*smooth(1.725,1.785,y);
  const neck=.128+.022*round,chest=.208;
  const lower=neck+(chest-neck)*(1-smooth(1.43,1.52,y));
  return lower+(crown-lower)*smooth(1.545,1.625,y);
}
export function hairSheet(s=HAIR_SHEET){
  const position=[],uv=[],headWeight=[],index=[];
  for(let r=0;r<=s.rows;r++){
    const v=s.height*r/s.rows;
    for(let c=0;c<=s.columns;c++){
      const u=s.u0+(s.u1-s.u0)*c/s.columns;
      const x=(u-s.eyeU)/s.pxPerMetre,y=s.eyeY+(s.eyeV-v)/s.pxPerMetre;
      position.push(x,y,hairDepth(x,y));uv.push(u/s.width,1-v/s.height);headWeight.push(smooth(1.47,1.58,y));
    }
  }
  const row=s.columns+1;
  for(let r=0;r<s.rows;r++)for(let c=0;c<s.columns;c++){
    const a=r*row+c,b=a+row;index.push(a,b,a+1,a+1,b,b+1);
  }
  return {position,uv,headWeight,index};
}
