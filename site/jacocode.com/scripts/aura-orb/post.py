import sys,numpy as np
from PIL import Image,ImageFilter
src,dst,bgout=sys.argv[1:4]
im=Image.open(src).convert('RGBA');a=np.asarray(im).astype(np.float32)/255
rgb=a[...,:3]*a[...,3:]  # premultiplied
def blur(x,r):
    ch=[np.asarray(Image.fromarray((np.clip(x[...,i],0,1)*255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r))).astype(np.float32)/255 for i in range(3)]
    return np.stack(ch,-1)
glow=blur(rgb,3)*.35+blur(rgb,10)*.3+blur(rgb,28)*.28
out=np.clip(rgb+glow,0,1)
alpha=np.clip(np.maximum(a[...,3],glow.max(-1)*1.2),0,1)
un=np.where(alpha[...,None]>0,out/np.maximum(alpha[...,None],1e-4),0)
res=np.dstack([np.clip(un,0,1),alpha]);Image.fromarray((res*255).astype(np.uint8),'RGBA').save(dst)
bg=Image.new('RGBA',im.size,(5,9,18,255));bg.alpha_composite(Image.open(dst));bg.convert('RGB').save(bgout)
