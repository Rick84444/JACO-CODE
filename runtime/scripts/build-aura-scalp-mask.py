# Find the skin that lies under the hair: from every body face, cast a ray outwards along its normal;
# if it meets the photo hair within a few centimetres, that face is scalp covered by hair. Rasterise those
# faces into a UV mask of the body texture.
import bpy, bmesh, sys, json, numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
argv = sys.argv[sys.argv.index('--') + 1:]
src, out_png, out_json = argv[0], argv[1], argv[2]
SIZE = 1024
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
dg = bpy.context.evaluated_depsgraph_get()
body = bpy.data.objects['Human']
hair = [o for o in bpy.data.objects if o.type == 'MESH' and 'photo hair' in o.name.lower()]
def world_bm(o):
    bm = bmesh.new(); bm.from_object(o, dg); bm.transform(o.matrix_world); bm.normal_update(); return bm
# One BVH per hair mesh, and the alpha of its photo texture, so a ray only counts where the hair is opaque.
import mathutils
def mat_image(m):
    for n in m.node_tree.nodes:
        if n.type == 'TEX_IMAGE' and n.image: return n.image
    return None
alpha_cache = {}
def alpha_of(img):
    if img.name not in alpha_cache:
        a = np.array(img.pixels[:], np.float32).reshape(img.size[1], img.size[0], 4)[..., 3]
        alpha_cache[img.name] = a
    return alpha_cache[img.name]
hairs = []
for h in hair:
    t = world_bm(h); t.faces.ensure_lookup_table()
    hairs.append((t, BVHTree.FromBMesh(t), t.loops.layers.uv.active, [mat_image(m) for m in h.data.materials]))
CUT = 0.3
def opaque_hit(origin, direction, dist):
    for t, tree, huv, imgs in hairs:
        o = origin.copy(); left = dist
        for _ in range(8):
            loc, nor, idx, d = tree.ray_cast(o, direction, left)
            if loc is None: break
            f = t.faces[idx]; img = imgs[f.material_index] if f.material_index < len(imgs) else None
            vs = [l.vert.co for l in f.loops][:3]; uvs = [l[huv].uv for l in f.loops][:3]
            w = mathutils.geometry.barycentric_transform(loc, vs[0], vs[1], vs[2], Vector((1,0,0)), Vector((0,1,0)), Vector((0,0,1)))
            u = uvs[0] * w.x + uvs[1] * w.y + uvs[2] * w.z
            if img is None: return True
            a = alpha_of(img); H, W = a.shape
            if a[min(H-1, max(0, int(u.y * H))), min(W-1, max(0, int(u.x * W)))] >= CUT: return True
            o = loc + direction * 0.0005; left -= d + 0.0005
            if left <= 0: break
    return False
bm = world_bm(body)
uv = bm.loops.layers.uv.active
mask = np.zeros((SIZE, SIZE), np.float32)
covered = 0
def raster(tri, value):
    (x0, y0), (x1, y1), (x2, y2) = tri
    minx, maxx = int(max(0, np.floor(min(x0, x1, x2)))), int(min(SIZE - 1, np.ceil(max(x0, x1, x2))))
    miny, maxy = int(max(0, np.floor(min(y0, y1, y2)))), int(min(SIZE - 1, np.ceil(max(y0, y1, y2))))
    if maxx < minx or maxy < miny: return
    xs, ys = np.meshgrid(np.arange(minx, maxx + 1) + .5, np.arange(miny, maxy + 1) + .5)
    d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
    if abs(d) < 1e-9: return
    a = ((y1 - y2) * (xs - x2) + (x2 - x1) * (ys - y2)) / d
    b = ((y2 - y0) * (xs - x2) + (x0 - x2) * (ys - y2)) / d
    inside = (a >= -0.02) & (b >= -0.02) & (1 - a - b >= -0.02)
    sub = mask[miny:maxy + 1, minx:maxx + 1]; sub[inside] = np.maximum(sub[inside], value)
for f in bm.faces:
    c = f.calc_center_median(); n = f.normal
    if not opaque_hit(c + n * 0.001, n, float(argv[3]) if len(argv) > 3 else 0.06): continue
    covered += 1
    pts = [l[uv].uv for l in f.loops]
    # glTF stores image rows from the top; Blender flips V on import.
    pix = [(p.x * SIZE, (1 - p.y) * SIZE) for p in pts]
    for i in range(1, len(pix) - 1): raster((pix[0], pix[i], pix[i + 1]), 1.0)
img = bpy.data.images.new('mask', SIZE, SIZE, alpha=False)
rgba = np.zeros((SIZE, SIZE, 4), np.float32); rgba[..., 0] = rgba[..., 1] = rgba[..., 2] = mask[::-1]; rgba[..., 3] = 1
img.pixels.foreach_set(rgba.ravel()); img.filepath_raw = out_png; img.file_format = 'PNG'; img.save()
json.dump({'faces': len(bm.faces), 'covered': covered, 'maskFraction': float(mask.mean()), 'hairMeshes': [h.name for h in hair]}, open(out_json, 'w'))
