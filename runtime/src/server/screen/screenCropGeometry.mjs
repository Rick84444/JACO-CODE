export function crop(frame,rect){const c=frame?.capture;
if(!c||![c.x,c.y,c.width,c.height,frame.width,frame.height,rect?.x,rect?.y,rect?.width,rect?.height].every(Number.isFinite)||![frame.width,frame.height].every(Number.isSafeInteger)||c.width<=0||c.height<=0||frame.width<=0||frame.height<=0||rect.width<=0||rect.height<=0)return null;
const l=rect.x-c.x,t=rect.y-c.y,r=l+rect.width,b=t+rect.height;
if(![l,t,r,b].every(Number.isFinite)||l<0||t<0||r>c.width||b>c.height)return null;
const sx=frame.width/c.width,sy=frame.height/c.height;
const x=Math.ceil(l*sx),y=Math.ceil(t*sy),right=Math.floor(r*sx),bottom=Math.floor(b*sy);
if(![x,y,right,bottom].every(Number.isSafeInteger)||x<0||y<0||right>frame.width||bottom>frame.height||right-x<16||bottom-y<16)return null;
return {x,y,width:right-x,height:bottom-y};}