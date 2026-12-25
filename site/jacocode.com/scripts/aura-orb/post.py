import sys,numpy as np
from PIL import Image,ImageFilter,ImageDraw
src,dst,prev=sys.argv[1:4]
im=Image.open(src).convert('RGBA');a=np.asarray(im).astype(np.float32)/255
rgb=a[...,:3]*a[...,3:]
lum=rgb.max(-1)
hi=np.clip((lum-.62)/.38,0,1)[...,None]*rgb
def blur(x,r):
    return np.stack([np.asarray(Image.fromarray((np.clip(x[...,i],0,1)*255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r))).astype(np.float32)/255 for i in range(3)],-1)
tint=np.array([.55,.78,1.0])
glow=(blur(hi,3)*.4+blur(hi,12)*.32+blur(hi,36)*.3)*tint
# lens glints at the brightest edge points
H,W=lum.shape;star=np.zeros_like(rgb);pts=[]
m=lum*(a[...,3]>.9)
for _ in range(0):
    y,x=np.unravel_index(np.argmax(m),m.shape)
    if m[y,x]<.85:break
    pts.append((x,y));m[max(0,y-60):y+60,max(0,x-160):x+160]=0
st=Image.new('L',(W,H),0);d=ImageDraw.Draw(st)
for x,y in pts:
    L=int(W*.06)
    for k in range(L):
        v=int(255*(1-k/L)**2.2);d.point([(x+k,y),(x-k,y)],fill=v)
    for k in range(L//4):
        v=int(255*(1-k/(L/4))**2.2);d.point([(x,y+k),(x,y-k)],fill=v)
    d.ellipse([x-3,y-3,x+3,y+3],fill=255)
s=np.asarray(st.filter(ImageFilter.GaussianBlur(1.2))).astype(np.float32)/255
star=s[...,None]*np.array([.75,.9,1.0])
sb=blur(star,8)*np.array([.3,.6,1])
add=glow+star+sb
out=np.clip(rgb+add,0,1);alpha=np.clip(np.maximum(a[...,3],add.max(-1)),0,1)
un=np.where(alpha[...,None]>0,out/np.maximum(alpha[...,None],1e-4),0)
Image.fromarray((np.dstack([np.clip(un,0,1),alpha])*255).astype(np.uint8),'RGBA').save(dst)
bg=Image.new('RGBA',im.size,(3,7,15,255));bg.alpha_composite(Image.open(dst));bg.convert('RGB').save(prev)
