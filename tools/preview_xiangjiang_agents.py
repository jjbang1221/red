import bpy
import math
import os
from mathutils import Vector

ROOT = r"D:/red"
OUT = os.path.join(ROOT, "output", "xiangjiang-agent-previews")
os.makedirs(OUT, exist_ok=True)
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)

files = [
    ("boy", "assets/agents/小男孩.glb"),
    ("seated-wounded", "assets/agents/坐立伤员.glb"),
    ("commander", "assets/agents/指挥员.glb"),
    ("resting-marcher", "assets/models/field-supplied/resting-marcher.glb"),
    ("chinese-soldier", "assets/models/field-supplied/chinese-soldier.glb"),
    ("soldier", "assets/models/field-supplied/soldier.glb"),
]
for index, (name, rel) in enumerate(files):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    path = os.path.join(ROOT, rel)
    bpy.ops.import_scene.gltf(filepath=path)
    objects = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    coords = [o.matrix_world @ Vector(c) for o in objects for c in o.bound_box]
    lo = Vector([min(v[i] for v in coords) for i in range(3)])
    hi = Vector([max(v[i] for v in coords) for i in range(3)])
    size = hi - lo
    center = (hi + lo) * 0.5
    print("PREVIEW", name, "size=", tuple(round(v, 3) for v in size), "min=", tuple(round(v, 3) for v in lo), "max=", tuple(round(v, 3) for v in hi))
    for o in objects:
        o.location.x -= center.x
        o.location.y -= center.y
        o.location.z -= lo.z
    target = Vector((0, 0, size.z * 0.52))
    distance = max(size.x, size.y, size.z) * 1.65
    bpy.ops.object.camera_add(location=(distance * 0.55, -distance * 0.84, size.z * 0.58))
    camera = bpy.context.object
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = camera
    camera.data.lens = 58
    bpy.ops.object.light_add(type="AREA", location=(2, -3, 4))
    light = bpy.context.object
    light.data.energy = 650
    light.data.shape = "DISK"
    light.data.size = 4
    light.rotation_euler = (target - light.location).to_track_quat("-Z", "Y").to_euler()
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.render.resolution_x = 640
    scene.render.resolution_y = 800
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.world.color = (0.18, 0.18, 0.18)
    scene.render.filepath = os.path.join(OUT, name + ".png")
    bpy.ops.render.render(write_still=True)
print("PREVIEW_DIR", OUT)
