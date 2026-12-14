import bpy,bmesh,math,random,sys
from mathutils import Vector
from math import pi,radians
bpy.ops.wm.read_factory_settings(use_empty=True)
W=int(sys.argv[-5]);F0=int(sys.argv[-4]);F1=int(sys.argv[-3]);SAMP=int(sys.argv[-2]);OUT=sys.argv[-1]
LOOP=120
sc=bpy.context.scene;random.seed(11)
bpy.context.preferences.edit.keyframe_new_interpolation_type='LINEAR'
def emit(name,col,s):
    m=bpy.data.materials.new(name);m.use_nodes=True;n=m.node_tree.nodes;n.clear()
    e=n.new('ShaderNodeEmission');e.inputs[0].default_value=(*col,1);e.inputs[1].default_value=s
    o=n.new('ShaderNodeOutputMaterial');m.node_tree.links.new(e.outputs[0],o.inputs[0]);return m,e
def chrome(name,col=(.75,.8,.88),rough=.12):
    m=bpy.data.materials.new(name);m.use_nodes=True;b=m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=(*col,1);b.inputs['Metallic'].default_value=1;b.inputs['Roughness'].default_value=rough;return m
root=bpy.data.objects.new('root',None);sc.collection.objects.link(root);root.location=(0,0,.35)
# ---- glass shell
bpy.ops.mesh.primitive_uv_sphere_add(radius=1,segments=128,ring_count=64);shell=bpy.context.active_object;bpy.ops.object.shade_smooth();shell.parent=root
m=bpy.data.materials.new('glass');m.use_nodes=True;n=m.node_tree.nodes;L=m.node_tree.links;n.clear()
out=n.new('ShaderNodeOutputMaterial');lw=n.new('ShaderNodeLayerWeight');lw.inputs[0].default_value=.12
tr0=n.new('ShaderNodeBsdfTransparent');dk=n.new('ShaderNodeEmission');dk.inputs[0].default_value=(.0005,.0015,.004,1);tr=n.new('ShaderNodeMixShader');tr.inputs[0].default_value=.08;L.new(tr0.outputs[0],tr.inputs[1]);L.new(dk.outputs[0],tr.inputs[2])
gl=n.new('ShaderNodeBsdfGlossy');gl.inputs['Roughness'].default_value=.05;gl.inputs['Color'].default_value=(.05,.09,.17,1)
mix=n.new('ShaderNodeMixShader');L.new(lw.outputs['Fresnel'],mix.inputs[0]);L.new(tr.outputs[0],mix.inputs[1]);L.new(gl.outputs[0],mix.inputs[2])
em=n.new('ShaderNodeEmission');em.inputs[0].default_value=(.25,.6,1,1)
pw=n.new('ShaderNodeMath');pw.operation='POWER';pw.inputs[1].default_value=4;L.new(lw.outputs['Facing'],pw.inputs[0])
mul=n.new('ShaderNodeMath');mul.operation='MULTIPLY';mul.inputs[1].default_value=.5;L.new(pw.outputs[0],mul.inputs[0]);L.new(mul.outputs[0],em.inputs[1])
add=n.new('ShaderNodeAddShader');L.new(mix.outputs[0],add.inputs[0]);L.new(em.outputs[0],add.inputs[1])
geo=n.new('ShaderNodeNewGeometry');bf=n.new('ShaderNodeMixShader');tr2=n.new('ShaderNodeBsdfTransparent');L.new(geo.outputs['Backfacing'],bf.inputs[0]);L.new(add.outputs[0],bf.inputs[1]);L.new(tr2.outputs[0],bf.inputs[2]);L.new(bf.outputs[0],out.inputs[0])
shell.data.materials.append(m)
bpy.ops.mesh.primitive_uv_sphere_add(radius=.97,segments=96,ring_count=48);inner=bpy.context.active_object;bpy.ops.object.shade_smooth();inner.parent=root
im=bpy.data.materials.new('inner');im.use_nodes=True;inn=im.node_tree.nodes;il=im.node_tree.links;inn.clear()
io=inn.new('ShaderNodeOutputMaterial');ilw=inn.new('ShaderNodeLayerWeight');ilw.inputs[0].default_value=.5
iv=inn.new('ShaderNodeMath');iv.operation='SUBTRACT';iv.inputs[0].default_value=1;il.new(ilw.outputs['Facing'],iv.inputs[1])
ig0=inn.new('ShaderNodeNewGeometry');idot=inn.new('ShaderNodeVectorMath');idot.operation='DOT_PRODUCT';il.new(ig0.outputs['Normal'],idot.inputs[0]);il.new(ig0.outputs['Incoming'],idot.inputs[1])
iab=inn.new('ShaderNodeMath');iab.operation='ABSOLUTE';il.new(idot.outputs['Value'],iab.inputs[0])
irim=inn.new('ShaderNodeMath');irim.operation='SUBTRACT';irim.inputs[0].default_value=1;il.new(iab.outputs[0],irim.inputs[1])
ip=inn.new('ShaderNodeMath');ip.operation='POWER';ip.inputs[1].default_value=3;il.new(irim.outputs[0],ip.inputs[0])
ie=inn.new('ShaderNodeEmission');ie.inputs[0].default_value=(.08,.35,1,1);imu=inn.new('ShaderNodeMath');imu.operation='MULTIPLY';imu.inputs[1].default_value=.7;il.new(ip.outputs[0],imu.inputs[0]);il.new(imu.outputs[0],ie.inputs[1])
# faint deep-blue fill so the interior reads as glass full of light, not grey
ie2=inn.new('ShaderNodeEmission');ie2.inputs[0].default_value=(.01,.05,.16,1);ie2.inputs[1].default_value=.04
it=inn.new('ShaderNodeBsdfTransparent');ia=inn.new('ShaderNodeAddShader');ia2=inn.new('ShaderNodeAddShader')
il.new(ie.outputs[0],ia.inputs[0]);il.new(ie2.outputs[0],ia.inputs[1]);il.new(ia.outputs[0],ia2.inputs[0]);il.new(it.outputs[0],ia2.inputs[1]);ig=inn.new('ShaderNodeNewGeometry');idk=inn.new('ShaderNodeEmission');idk.inputs[0].default_value=(.0004,.0012,.0035,1)
ibm=inn.new('ShaderNodeMixShader');ibm.inputs[0].default_value=.9;il.new(it.outputs[0],ibm.inputs[1]);il.new(idk.outputs[0],ibm.inputs[2])
ibk=inn.new('ShaderNodeAddShader');il.new(ie2.outputs[0],ibk.inputs[0]);il.new(ibm.outputs[0],ibk.inputs[1])
isel=inn.new('ShaderNodeMixShader');il.new(ig.outputs['Backfacing'],isel.inputs[0]);il.new(ia2.outputs[0],isel.inputs[1]);il.new(ibk.outputs[0],isel.inputs[2]);il.new(isel.outputs[0],io.inputs[0])
inner.data.materials.append(im)
if hasattr(m,'surface_render_method'):m.surface_render_method='BLENDED'
# ---- surface lattice: jittered icosphere wireframe + nodes
bpy.ops.mesh.primitive_ico_sphere_add(radius=1.0,subdivisions=3);lat=bpy.context.active_object;lat.parent=root
for v in lat.data.vertices:
    v.co=(v.co+Vector((random.uniform(-.05,.05),random.uniform(-.05,.05),random.uniform(-.05,.05)))).normalized()*1.004
wf=lat.modifiers.new('w','WIREFRAME');wf.thickness=.0045
lat.data.materials.append(emit('lat',(.15,.5,1),.7)[0])
spin_shell=bpy.data.objects.new('spinS',None);sc.collection.objects.link(spin_shell);spin_shell.parent=root
lat.parent=spin_shell
nodemats=[emit('nw',(.4,.8,1),18)[0],emit('no',(1,.6,.2),18)[0]]
for i,v in enumerate(lat.data.vertices):
    if random.random()<.22:
        bpy.ops.mesh.primitive_uv_sphere_add(radius=random.choice([.009,.012,.02]),segments=10,ring_count=6,location=v.co);o=bpy.context.active_object
        o.data.materials.append(nodemats[1 if random.random()<.25 else 0]);o.parent=spin_shell
# ---- inner intelligence: neurons + synapses
pts=[]
while len(pts)<170:
    p=Vector((random.uniform(-1,1),random.uniform(-1,1),random.uniform(-1,1)))
    if .18<p.length<.86:pts.append(p)
me=bpy.data.meshes.new('syn');bm=bmesh.new();vs=[bm.verts.new(p) for p in pts]
for i,p in enumerate(pts):
    near=sorted(range(len(pts)),key=lambda j:(pts[j]-p).length)[1:4]
    for j in near:
        if i<j:
            try:bm.edges.new((vs[i],vs[j]))
            except ValueError:pass
    # a few long axons to the core
    if random.random()<.18:
        c=bm.verts.new(p*0.12);bm.edges.new((vs[i],c))
bm.to_mesh(me);bm.free()
syn=bpy.data.objects.new('syn',me);sc.collection.objects.link(syn)
sk=syn.modifiers.new('sk','SKIN');
for v in syn.data.skin_vertices[0].data:v.radius=(.0035,.0035)
syn.modifiers.new('sub','SUBSURF').levels=1
synm,syne=emit('synm',(.15,.45,1),2.0);syn.data.materials.append(synm)
brain=bpy.data.objects.new('brain',None);sc.collection.objects.link(brain);brain.parent=root;syn.parent=brain
nm=[emit('nc',(.25,.65,1),16)[0],emit('nv',(.5,.4,1),14)[0],emit('ng',(1,.6,.2),16)[0]]
for p in pts:
    bpy.ops.mesh.primitive_uv_sphere_add(radius=random.uniform(.008,.02),segments=10,ring_count=6,location=p);o=bpy.context.active_object
    o.data.materials.append(random.choices(nm,[6,3,1])[0]);o.parent=brain
# core
bpy.ops.mesh.primitive_uv_sphere_add(radius=.11,segments=48,ring_count=24);core=bpy.context.active_object;core.parent=root
cm,ce=emit('core',(.75,.9,1),30);core.data.materials.append(cm)
bpy.ops.mesh.primitive_uv_sphere_add(radius=.26,segments=48,ring_count=24);halo=bpy.context.active_object;halo.parent=root
hm=bpy.data.materials.new('halo');hm.use_nodes=True;hn=hm.node_tree.nodes;hl=hm.node_tree.links;hn.clear()
ho=hn.new('ShaderNodeOutputMaterial');hlw=hn.new('ShaderNodeLayerWeight');hlw.inputs[0].default_value=.5
hp=hn.new('ShaderNodeMath');hp.operation='POWER';hp.inputs[1].default_value=4;hl.new(hlw.outputs['Facing'],hp.inputs[0])
hinv=hn.new('ShaderNodeMath');hinv.operation='SUBTRACT';hinv.inputs[0].default_value=1;hl.new(hp.outputs[0],hinv.inputs[1])
hinv2=hn.new('ShaderNodeMath');hinv2.operation='SUBTRACT';hinv2.inputs[0].default_value=1;hl.new(hinv.outputs[0],hinv2.inputs[1])
he=hn.new('ShaderNodeEmission');he.inputs[0].default_value=(.3,.6,1,1);hmul=hn.new('ShaderNodeMath');hmul.operation='MULTIPLY';hmul.inputs[1].default_value=4;hl.new(hinv2.outputs[0],hmul.inputs[0]);hl.new(hmul.outputs[0],he.inputs[1])
ht=hn.new('ShaderNodeBsdfTransparent');ha=hn.new('ShaderNodeAddShader');hl.new(he.outputs[0],ha.inputs[0]);hl.new(ht.outputs[0],ha.inputs[1]);hl.new(ha.outputs[0],ho.inputs[0])
halo.data.materials.append(hm)
# ---- rings: flat chrome ribbons (Saturn-like, tilted across the sphere) + comet streaks
def piv(tilt,roll):
    p=bpy.data.objects.new('piv',None);sc.collection.objects.link(p);p.parent=root;p.rotation_euler=(radians(tilt),radians(roll),0);return p
def ribbon(R,w,th,pv,mat):
    bpy.ops.mesh.primitive_torus_add(major_radius=R,minor_radius=w,major_segments=384,minor_segments=24);o=bpy.context.active_object
    o.scale=(1,1,th/w);bpy.ops.object.transform_apply(scale=True);bpy.ops.object.shade_smooth();o.data.materials.append(mat);o.parent=pv;return o
def streakmat(name,col,strength,n,pw=5):
    m=bpy.data.materials.new(name);m.use_nodes=True;nn=m.node_tree.nodes;ll=m.node_tree.links;nn.clear()
    tc=nn.new('ShaderNodeTexCoord');gr=nn.new('ShaderNodeTexGradient');gr.gradient_type='RADIAL';ll.new(tc.outputs['Object'],gr.inputs[0])
    mu=nn.new('ShaderNodeMath');mu.operation='MULTIPLY';mu.inputs[1].default_value=n;ll.new(gr.outputs['Fac'],mu.inputs[0])
    fr=nn.new('ShaderNodeMath');fr.operation='FRACT';ll.new(mu.outputs[0],fr.inputs[0])
    po=nn.new('ShaderNodeMath');po.operation='POWER';po.inputs[1].default_value=pw;ll.new(fr.outputs[0],po.inputs[0])
    mm=nn.new('ShaderNodeMath');mm.operation='MULTIPLY';mm.inputs[1].default_value=strength;ll.new(po.outputs[0],mm.inputs[0])
    em=nn.new('ShaderNodeEmission');em.inputs[0].default_value=(*col,1);ll.new(mm.outputs[0],em.inputs[1])
    tr=nn.new('ShaderNodeBsdfTransparent');ad=nn.new('ShaderNodeAddShader');ll.new(em.outputs[0],ad.inputs[0]);ll.new(tr.outputs[0],ad.inputs[1])
    o=nn.new('ShaderNodeOutputMaterial');ll.new(ad.outputs[0],o.inputs[0]);return m
chm=chrome('ribbon',(.85,.9,1),.06)
P1=piv(24,-11);P2=piv(-4,17);P3=piv(31,8)
r1=ribbon(1.55,.16,.012,P1,chm)            # main wide chrome ribbon
r1b=ribbon(1.78,.035,.008,P1,chm)          # thin outer chrome rail
r1e=ribbon(1.71,.006,.006,P1,emit('r1e',(.35,.8,1),10)[0])
r2=ribbon(1.36,.05,.01,P2,chrome('c2',(.7,.78,.9),.08))
spin=[]
for pv,R,col,st,n in [(P1,1.55,(.6,.9,1),60,2),(P1,1.78,(.5,.85,1),50,3),(P2,1.36,(1,.65,.3),45,1),(P2,1.95,(.4,.8,1),40,2),(P3,1.68,(.55,.85,1),55,3),(P3,2.15,(1,.7,.35),35,1)]:
    o=ribbon(R+.004,.012,.012,pv,streakmat('st',col,st,n));spin.append(o)
beads=[]
for pv,R,col in [(P1,1.71,(.85,.95,1)),(P1,1.71,(1,.65,.3)),(P2,1.36,(.8,.95,1)),(P3,1.68,(1,.7,.3))]:
    hub=bpy.data.objects.new('hub',None);sc.collection.objects.link(hub);hub.parent=pv
    bpy.ops.mesh.primitive_uv_sphere_add(radius=.03,segments=16,ring_count=10);b=bpy.context.active_object;b.data.materials.append(emit('bd',col,40)[0]);b.parent=hub;b.location=(R,0,0)
    hub.rotation_euler=(0,0,random.uniform(0,2*pi));beads.append(hub)
# ---- platform + beam
for i,(R,h,z) in enumerate([(1.9,.05,-1.55),(1.45,.06,-1.5),(1.0,.07,-1.44)]):
    bpy.ops.mesh.primitive_cylinder_add(vertices=192,radius=R,depth=h,location=(0,0,z));o=bpy.context.active_object;bpy.ops.object.shade_smooth()
    bv=o.modifiers.new('b','BEVEL');bv.width=.012;bv.segments=2;o.data.materials.append(chrome('plat',(.03,.04,.06),.45))
for R in [.6,.95,1.2,1.42,1.7,1.88,2.3,2.8]:
    bpy.ops.mesh.primitive_torus_add(major_radius=R,minor_radius=.006,major_segments=256,minor_segments=8,location=(0,0,-1.40 if R<1.45 else -1.47 if R<1.9 else -1.53));o=bpy.context.active_object
    o.data.materials.append(emit('pr',(.25,.6,1) if R!=1.7 else (1,.6,.25),1.4 if R<2 else .8)[0])
bpy.ops.mesh.primitive_cone_add(vertices=64,radius1=.16,radius2=.03,depth=.78,location=(0,0,-1.02),end_fill_type='NOTHING');beam=bpy.context.active_object
bmm=bpy.data.materials.new('beam');bmm.use_nodes=True;bn=bmm.node_tree.nodes;bl=bmm.node_tree.links;bn.clear()
bo=bn.new('ShaderNodeOutputMaterial');blw=bn.new('ShaderNodeLayerWeight');blw.inputs[0].default_value=.3
be=bn.new('ShaderNodeEmission');be.inputs[0].default_value=(.5,.8,1,1);bmul=bn.new('ShaderNodeMath');bmul.operation='MULTIPLY';bmul.inputs[1].default_value=9;bl.new(blw.outputs['Facing'],bmul.inputs[0]);bl.new(bmul.outputs[0],be.inputs[1])
bt=bn.new('ShaderNodeBsdfTransparent');ba=bn.new('ShaderNodeAddShader');bl.new(be.outputs[0],ba.inputs[0]);bl.new(bt.outputs[0],ba.inputs[1]);bl.new(ba.outputs[0],bo.inputs[0]);beam.data.materials.append(bmm)
# ---- sparks
sm=[emit('s1',(.7,.9,1),20)[0],emit('s2',(1,.7,.3),20)[0]]
sparks=bpy.data.objects.new('sparks',None);sc.collection.objects.link(sparks)
for i in range(140):
    a=random.uniform(0,2*pi);r=random.uniform(1.1,2.6);z=random.uniform(-1.4,1.6)
    bpy.ops.mesh.primitive_ico_sphere_add(radius=random.uniform(.004,.012),subdivisions=1,location=(r*math.cos(a),r*math.sin(a)*.7,z));o=bpy.context.active_object;o.data.materials.append(random.choice(sm));o.parent=sparks
# ---- lighting / world for chrome reflections
w=bpy.data.worlds.new('w');w.use_nodes=True;wn=w.node_tree.nodes;wl=w.node_tree.links;bg=wn['Background'];sc.world=w
tcw=wn.new('ShaderNodeTexCoord');sep=wn.new('ShaderNodeSeparateXYZ');mr=wn.new('ShaderNodeMapRange');mr.inputs['From Min'].default_value=-1;ramp=wn.new('ShaderNodeValToRGB')
wl.new(tcw.outputs['Generated'],sep.inputs[0]);wl.new(sep.outputs['Z'],mr.inputs['Value']);wl.new(mr.outputs['Result'],ramp.inputs[0]);wl.new(ramp.outputs[0],bg.inputs[0])
cr=ramp.color_ramp;cr.elements[0].color=(0,0,.01,1);cr.elements[1].color=(.05,.08,.15,1)
for p,c in [(.48,(.02,.04,.08)),(.53,(.55,.65,.85)),(.56,(.03,.05,.1)),(.7,(.1,.17,.32)),(.8,(.02,.03,.06))]:
    e=cr.elements.new(p);e.color=(*c,1)
for loc,col,en in [((-2.5,-4.5,4.5),(.85,.93,1),220),((-5,-4,3),(.3,.6,1),380),((5,-3,1),(1,.7,.4),160),((0,4,4),(.4,.7,1),320)]:
    l=bpy.data.objects.new('l',bpy.data.lights.new('l','AREA'));l.data.energy=en;l.data.size=3;l.data.color=col;l.location=loc;sc.collection.objects.link(l)
    l.rotation_euler=(Vector((0,0,0))-Vector(loc)).to_track_quat('-Z','Y').to_euler()
# ---- camera
cam=bpy.data.objects.new('c',bpy.data.cameras.new('c'));sc.collection.objects.link(cam);sc.camera=cam;cam.data.lens=55
cam.location=(0,-9.6,1.9);cam.rotation_euler=(radians(78.2),0,0);cam.data.lens=68
# ---- animation (seamless over LOOP frames)
sc.frame_start=1;sc.frame_end=LOOP
def key(o,f,rot):o.rotation_euler=rot;o.keyframe_insert('rotation_euler',frame=f)
for f,t in [(1,0),(LOOP+1,1)]:
    key(spin_shell,f,(0,0,2*pi*t*.5*2));key(brain,f,(0,0,-2*pi*t));
    for k,o in enumerate(spin):
        o.rotation_euler=(0,0,(-1)**k*2*pi*t*(2+k%3));o.keyframe_insert('rotation_euler',frame=f)
    for k,h in enumerate(beads):
        base=h.rotation_euler.z if f==1 else h['b0'];h['b0']=base
        h.rotation_euler=(0,0,base+(-1)**k*2*pi*t*(3+k));h.keyframe_insert('rotation_euler',frame=f)
    sparks.rotation_euler=(0,0,2*pi*t);sparks.keyframe_insert('rotation_euler',frame=f)
# core pulse (two beats per loop)
for f in range(1,LOOP+2,10):
    ph=(f-1)/LOOP;v=30+22*math.sin(ph*2*pi*2)**2;ce.inputs[1].default_value=v;ce.inputs[1].keyframe_insert('default_value',frame=f)
    syne.inputs[1].default_value=1.5+1.5*math.sin(ph*2*pi*2+1)**2;syne.inputs[1].keyframe_insert('default_value',frame=f)
sc.render.engine='CYCLES';sc.cycles.device='CPU';sc.cycles.samples=SAMP;sc.cycles.use_denoising=True;sc.cycles.max_bounces=4;sc.cycles.transparent_max_bounces=16
sc.render.use_motion_blur=True;sc.render.motion_blur_shutter=.9
sc.render.resolution_x=W;sc.render.resolution_y=W;sc.render.film_transparent=True;sc.view_settings.view_transform='Standard'
sc.render.image_settings.file_format='PNG';sc.render.image_settings.color_mode='RGBA';sc.render.filepath=OUT
if F0==F1:
    sc.frame_set(F0);bpy.ops.render.render(write_still=True)
else:
    sc.frame_start=F0;sc.frame_end=F1;bpy.ops.render.render(animation=True)
