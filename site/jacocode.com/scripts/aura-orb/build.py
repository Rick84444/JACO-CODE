import bpy,sys,math,random,mathutils
from math import pi
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
W=int(sys.argv[-4]);FR=int(sys.argv[-3]);SAMP=int(sys.argv[-2]);OUT=sys.argv[-1]
def emit(name,color,strength):
    m=bpy.data.materials.new(name);m.use_nodes=True;n=m.node_tree.nodes;n.clear()
    e=n.new('ShaderNodeEmission');e.inputs[0].default_value=color;e.inputs[1].default_value=strength
    o=n.new('ShaderNodeOutputMaterial');m.node_tree.links.new(e.outputs[0],o.inputs[0]);return m
def principled(name,color,metal,rough,**kw):
    m=bpy.data.materials.new(name);m.use_nodes=True;b=m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=color;b.inputs['Metallic'].default_value=metal;b.inputs['Roughness'].default_value=rough
    for k,v in kw.items(): b.inputs[k].default_value=v
    return m
def mesh_obj(name,bm_fn):
    bpy.ops.object.select_all(action='DESELECT');bm_fn();o=bpy.context.active_object;o.name=name;return o
# core: dark glass sphere with soft emissive fresnel
bpy.ops.mesh.primitive_uv_sphere_add(radius=1,segments=96,ring_count=64);core=bpy.context.active_object;bpy.ops.object.shade_smooth()
m=bpy.data.materials.new('core');m.use_nodes=True;n=m.node_tree.nodes;l=m.node_tree.links;n.clear()
fr=n.new('ShaderNodeLayerWeight');fr.inputs[0].default_value=.35
ramp=n.new('ShaderNodeValToRGB');ramp.color_ramp.elements[0].color=(0.01,0.03,0.09,1);ramp.color_ramp.elements[1].color=(.2,.65,1,1);ramp.color_ramp.elements[1].position=.85
em=n.new('ShaderNodeEmission');em.inputs[1].default_value=.9;out=n.new('ShaderNodeOutputMaterial')
l.new(fr.outputs['Fresnel'],ramp.inputs[0]);l.new(ramp.outputs[0],em.inputs[0]);l.new(em.outputs[0],out.inputs[0]);core.data.materials.append(m)
# network: wireframe icosphere with chrome-blue lines, nodes at vertices
bpy.ops.mesh.primitive_ico_sphere_add(radius=1.012,subdivisions=3);net=bpy.context.active_object
w=net.modifiers.new('w','WIREFRAME');w.thickness=.006;w.use_even_offset=True
net.data.materials.append(emit('net',(.25,.65,1,1),1.1))
random.seed(7)
# nodes: small glowing spheres on some vertices
verts=[v.co.normalized()*1.014 for v in net.data.vertices]
nodes=[]
for i,v in enumerate(verts):
    if i%3: continue
    bpy.ops.mesh.primitive_uv_sphere_add(radius=.012 if i%9 else .022,segments=12,ring_count=8,location=v)
    o=bpy.context.active_object;o.data.materials.append(emit('nd',(1,.55,.15,1) if i%9==0 else (.6,.9,1,1),5));nodes.append(o)
# dotted shell
bpy.ops.mesh.primitive_ico_sphere_add(radius=1.03,subdivisions=5);dots=bpy.context.active_object
dots.data.materials.append(emit('dots',(.3,.65,1,1),.7))
mod=dots.modifiers.new('wf','WIREFRAME');mod.thickness=.0012
# orbit rings (chrome) + emissive inner ring
def ring(R,tilt,rot,t,metal=True,col=None):
    bpy.ops.mesh.primitive_torus_add(major_radius=R,minor_radius=t,major_segments=160,minor_segments=16);o=bpy.context.active_object
    o.rotation_euler=(tilt,0,rot);bpy.ops.object.shade_smooth()
    o.data.materials.append(principled('ch',(.8,.9,1,1),1,.12) if metal else emit('rg',col,1.6));return o
r1=ring(1.55,math.radians(72),math.radians(-18),.018);r2=ring(1.38,math.radians(105),math.radians(30),.012);r3=ring(1.7,math.radians(80),math.radians(-18),.006,False,(.4,.85,1,1))
r4=ring(1.46,math.radians(72),math.radians(-18),.004,False,(1,.65,.3,1))
# orbiting beads
beads=[]
for R,tilt,rot,c in [(1.55,72,-18,(.8,.95,1,1)),(1.38,105,30,(1,.7,.3,1))]:
    bpy.ops.mesh.primitive_uv_sphere_add(radius=.05,segments=24,ring_count=16);b=bpy.context.active_object;b.data.materials.append(emit('b',c,7));beads.append((b,R,tilt,rot))
# base: concentric glowing discs beneath
for i,R in enumerate([1.1,1.45,1.9,2.4]):
    bpy.ops.mesh.primitive_torus_add(major_radius=R,minor_radius=.006,major_segments=200,minor_segments=8,location=(0,0,-1.45));o=bpy.context.active_object;o.data.materials.append(emit('base',(.15,.5,1,1),1.6-.3*i))
# camera, world
cam=bpy.data.objects.new('c',bpy.data.cameras.new('c'));sc.collection.objects.link(cam);sc.camera=cam;cam.data.lens=60
cam.location=(0,-9.4,.1);cam.rotation_euler=(math.radians(86),0,0)
wd=bpy.data.worlds.new('w');wd.use_nodes=True;wd.node_tree.nodes['Background'].inputs[0].default_value=(.05,.12,.3,1);wd.node_tree.nodes['Background'].inputs[1].default_value=.6;sc.world=wd
l=bpy.data.objects.new('k',bpy.data.lights.new('k','AREA'));l.data.energy=900;l.data.size=4;l.location=(-4,-5,4);l.rotation_euler=(math.radians(55),0,math.radians(-40));sc.collection.objects.link(l)
bpy.context.preferences.edit.keyframe_new_interpolation_type='LINEAR'
# animation loop: globe spins, rings counter-rotate, beads orbit
sc.frame_start=1;sc.frame_end=FR
parent=bpy.data.objects.new('spin',None);sc.collection.objects.link(parent)
for o in [core,net,dots]+nodes: o.parent=parent
for f,ang in [(1,0),(FR+1,2*pi)]:
    parent.rotation_euler=(0,0,ang);parent.keyframe_insert('rotation_euler',frame=f)
    r1.rotation_euler=(math.radians(72),0,math.radians(-18)-ang);r1.keyframe_insert('rotation_euler',frame=f)
    r2.rotation_euler=(math.radians(105),0,math.radians(30)+ang);r2.keyframe_insert('rotation_euler',frame=f)
for b,R,tilt,rot in beads:
    bpy.ops.object.empty_add();pv=bpy.context.active_object;pv.rotation_euler=(math.radians(tilt),0,math.radians(rot))
    b.parent=pv;b.location=(R,0,0)
    # orbit around the ring's local Z
    pv2=bpy.data.objects.new('pv2',None);sc.collection.objects.link(pv2);pv.parent=None
    b.parent=pv2;pv2.parent=pv;pv2.rotation_mode='XYZ'
    for f,a in [(1,0),(FR+1,2*pi)]:
        pv2.rotation_euler=(0,0,a);pv2.keyframe_insert('rotation_euler',frame=f)
sc.render.engine='CYCLES';sc.cycles.device='CPU';sc.cycles.samples=SAMP;sc.cycles.use_denoising=True
sc.cycles.max_bounces=3;sc.render.resolution_x=W;sc.render.resolution_y=W
sc.render.film_transparent=True;sc.view_settings.view_transform='Standard';sc.view_settings.look='None';sc.render.image_settings.file_format='PNG';sc.render.image_settings.color_mode='RGBA'
sc.render.filepath=OUT
bpy.context.view_layer.update()
if FR==1: bpy.ops.render.render(write_still=True)
else:
    sc.frame_end=FR
    bpy.ops.render.render(animation=True)
