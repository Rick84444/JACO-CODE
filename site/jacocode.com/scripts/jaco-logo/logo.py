import bpy,bmesh,math,sys
from mathutils import Vector
bpy.ops.wm.read_factory_settings(use_empty=True)
W,H,SAMP,OUT=int(sys.argv[-4]),int(sys.argv[-3]),int(sys.argv[-2]),sys.argv[-1]
sc=bpy.context.scene
def rr(x0,y0,x1,y1,r,seg=6,corners=(1,1,1,1)):
    # rounded rectangle, counter-clockwise from bottom-left; corners: bl,br,tr,tl
    pts=[]
    cs=[(x0+r,y0+r,180),(x1-r,y0+r,270),(x1-r,y1-r,0),(x0+r,y1-r,90)]
    raw=[(x0,y0),(x1,y0),(x1,y1),(x0,y1)]
    for i,(cx,cy,a0) in enumerate(cs):
        if corners[i]:
            for k in range(seg+1):
                a=math.radians(a0+90*k/seg);pts.append((cx+r*math.cos(a),cy+r*math.sin(a)))
        else: pts.append(raw[i])
    return pts
T=3.3  # stroke
glyphs={}
glyphs['J']=[[(0,0),(10.8,0),(13.4,2.6),(13.4,10),(10.0,10),(10.0,3.9),(9.4,3.3),(2.0,3.3)]]
glyphs['A']=[[(0,0),(6.2,10),(10.4,10),(16.6,0),(12.9,0),(11.6,2.4),(5.0,2.4),(3.7,0)],[(6.7,5.0),(9.9,5.0),(8.3,7.6)]]
C=[(14,0)]+[p for p in rr(0,0,14,10,2.6,8)[0:9]] # bl arc
def cpoly():
    o=rr(0,0,14.2,10,2.8,8,(1,0,0,1))
    # o order: bl arc..., br corner, tr corner, tl arc
    bl=o[0:9];br=o[9];tr=o[10];tl=o[11:]
    inner=[(14.2,7.3),(3.6,7.3),(2.7,6.4),(2.7,3.6),(3.6,2.7),(14.2,2.7)]
    return [tl[::1][0:0]+[]] and [ [br]+[tr]+tl+bl[:]][0]
glyphs['C']=[[(14.2,0),(14.2,3.2),(4.1,3.2),(3.3,4.0),(3.3,6.0),(4.1,6.8),(14.2,6.8),(14.2,10)]+[p for p in rr(0,0,14.2,10,2.8,8,(1,0,0,1))[10:]]+[p for p in rr(0,0,14.2,10,2.8,8,(1,0,0,1))[0:9]]]
glyphs['O']=[rr(0,0,16.4,10,3.0,10),rr(T,T,16.4-T,10-T,1.0,6)]
SH=0.42;GAP=1.3
x=0;objs=[]
for ch in 'JACO':
    loops=glyphs[ch];mx=max(p[0] for l in loops for p in l)
    me=bpy.data.meshes.new(ch);bm=bmesh.new()
    edges=[]
    for l in loops:
        vs=[bm.verts.new((x+px+py*SH,py,0)) for px,py in l]
        for i in range(len(vs)):edges.append(bm.edges.new((vs[i],vs[(i+1)%len(vs)])))
    bmesh.ops.triangle_fill(bm,use_beauty=True,use_dissolve=True,edges=edges)
    bmesh.ops.recalc_face_normals(bm,faces=bm.faces)
    for f in bm.faces:
        if f.normal.z<0: f.normal_flip()
    ext=bmesh.ops.extrude_face_region(bm,geom=bm.faces[:])
    nv=[e for e in ext['geom'] if isinstance(e,bmesh.types.BMVert)]
    bmesh.ops.translate(bm,vec=(0,0,-2.4),verts=nv)
    bmesh.ops.recalc_face_normals(bm,faces=bm.faces)
    bm.to_mesh(me);bm.free()
    o=bpy.data.objects.new(ch,me);sc.collection.objects.link(o);objs.append(o)
    bv=o.modifiers.new('bv','BEVEL');bv.width=.6;bv.segments=5;bv.limit_method='ANGLE';bv.angle_limit=math.radians(30);bv.profile=.6
    x+=mx+GAP
total=x-GAP+10*SH
for o in objs:
    o.location=(-total/2,-5,0);o.rotation_euler=(math.radians(82),0,math.radians(4))
    for p in o.data.polygons:p.use_smooth=False
# chrome material: brushed, scratched
m=bpy.data.materials.new('chrome');m.use_nodes=True;nt=m.node_tree;n=nt.nodes;L=nt.links
b=n['Principled BSDF'];b.inputs['Base Color'].default_value=(.82,.86,.92,1);b.inputs['Metallic'].default_value=1
tc=n.new('ShaderNodeTexCoord');mp=n.new('ShaderNodeMapping');mp.inputs['Scale'].default_value=(.6,30,1)
nz=n.new('ShaderNodeTexNoise');nz.inputs['Scale'].default_value=6;nz.inputs['Detail'].default_value=12
rmp=n.new('ShaderNodeMapRange');rmp.inputs['To Min'].default_value=.06;rmp.inputs['To Max'].default_value=.42
L.new(tc.outputs['Object'],mp.inputs[0]);L.new(mp.outputs[0],nz.inputs['Vector']);L.new(nz.outputs['Fac'],rmp.inputs['Value']);L.new(rmp.outputs['Result'],b.inputs['Roughness'])
sc2=n.new('ShaderNodeTexNoise');sc2.inputs['Scale'].default_value=140;sc2.inputs['Detail'].default_value=6
bump=n.new('ShaderNodeBump');bump.inputs['Strength'].default_value=.12;L.new(sc2.outputs['Fac'],bump.inputs['Height']);L.new(bump.outputs[0],b.inputs['Normal'])
nb=n.new('ShaderNodeTexNoise');nb.inputs['Scale'].default_value=.18;nb.inputs['Detail'].default_value=3
cb=n.new('ShaderNodeValToRGB');cb.color_ramp.elements[0].color=(.36,.40,.48,1);cb.color_ramp.elements[1].color=(.95,.97,1,1);cb.color_ramp.elements[0].position=.38;cb.color_ramp.elements[1].position=.62
L.new(tc.outputs['Object'],nb.inputs['Vector']);L.new(nb.outputs['Fac'],cb.inputs[0]);L.new(cb.outputs[0],b.inputs['Base Color'])
for o in objs:o.data.materials.append(m)
# lighting: reflection strips + blue rims
def strip(loc,rot,size,color,strength):
    bpy.ops.mesh.primitive_plane_add(size=1,location=loc,rotation=rot);p=bpy.context.active_object;p.scale=size
    em=bpy.data.materials.new('e');em.use_nodes=True;e=em.node_tree.nodes;e.clear();s=e.new('ShaderNodeEmission');s.inputs[0].default_value=color;s.inputs[1].default_value=strength
    oo=e.new('ShaderNodeOutputMaterial');em.node_tree.links.new(s.outputs[0],oo.inputs[0]);p.data.materials.append(em)
    p.visible_camera=False;return p
strip((-40,-8,4),(0,math.radians(80),0),(10,30,1),(.2,.5,1,1),18)
strip((40,-8,4),(0,math.radians(-80),0),(10,30,1),(.2,.5,1,1),18)
strip((0,12,8),(math.radians(110),0,0),(140,4,1),(.25,.6,1,1),30)
w=bpy.data.worlds.new('w');w.use_nodes=True;wn=w.node_tree.nodes;wl=w.node_tree.links;bg=wn['Background'];sc.world=w
tcw=wn.new('ShaderNodeTexCoord');sep=wn.new('ShaderNodeSeparateXYZ');ramp=wn.new('ShaderNodeValToRGB');wl.new(tcw.outputs['Generated'],sep.inputs[0])
mr=wn.new('ShaderNodeMapRange');mr.inputs['From Min'].default_value=-1;mr.inputs['From Max'].default_value=1;wl.new(sep.outputs['Z'],mr.inputs['Value']);wl.new(mr.outputs['Result'],ramp.inputs[0])
cr=ramp.color_ramp;cr.interpolation='EASE'
stops=[(0,(.01,.02,.05)),(.40,(.04,.08,.16)),(.47,(.55,.66,.85)),(.5,(.03,.05,.1)),(.53,(.05,.08,.14)),(.56,(1.6,1.7,1.9)),(.64,(.9,.95,1.05)),(.72,(.12,.16,.24)),(.85,(.6,.65,.75)),(1,(.2,.25,.35))]
cr.elements[0].position=stops[0][0];cr.elements[0].color=(*stops[0][1],1);cr.elements[1].position=stops[-1][0];cr.elements[1].color=(*stops[-1][1],1)
for p,c in stops[1:-1]:
    e=cr.elements.new(p);e.color=(*c,1)
wl.new(ramp.outputs[0],bg.inputs[0]);bg.inputs[1].default_value=1.0
cam=bpy.data.objects.new('cam',bpy.data.cameras.new('cam'));sc.collection.objects.link(cam);sc.camera=cam;cam.data.lens=70
cam.location=(0,-150,-16);cam.rotation_euler=(math.radians(97.6),0,0)
sc.render.engine='CYCLES';sc.cycles.device='CPU';sc.cycles.samples=SAMP;sc.cycles.use_denoising=True
sc.render.resolution_x=W;sc.render.resolution_y=H;sc.render.film_transparent=True
sc.view_settings.view_transform='Standard'
sc.render.image_settings.file_format='PNG';sc.render.image_settings.color_mode='RGBA';sc.render.filepath=OUT
bpy.ops.render.render(write_still=True)
