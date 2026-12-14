"""Build an editable camera guide in a fresh background Blender session."""
import json
import sys
from pathlib import Path

import bpy
from mathutils import Vector

source, output = map(Path, sys.argv[sys.argv.index("--") + 1:])
if not bpy.app.background or output.suffix != ".blend" or output.exists():
    raise ValueError("Use background mode and a new .blend path")
plan = json.loads(source.read_text(encoding="utf-8"))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = plan["fps"]
scene.frame_start = 1
scene.frame_end = plan["totalFrames"]
scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
scene.render.resolution_percentage = 100
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.color_type = "OBJECT"


def point(xyz):
    x, y, z = xyz
    return Vector((x, -z, y))


def box(size, color):
    bpy.ops.mesh.primitive_cube_add(size=1)
    obj = bpy.context.object
    x, y, z = size
    obj.dimensions = (x, z, y)
    obj.color = color
    return obj


for pos, size in plan["set"]:
    box(size, (0.22, 0.3, 0.37, 1)).location = point(pos)
lead = box(plan["size"], (0.80, 0.1, 0.02, 1))
bpy.ops.object.camera_add()
camera = scene.camera = bpy.context.object
camera.data.sensor_width = 36
camera.data.clip_start, camera.data.clip_end = 0.035, 10000
camera.rotation_mode = "QUATERNION"
for i, shot in enumerate(plan["shots"], 1):
    scene.timeline_markers.new(f"Shot {i}", frame=shot["first"] + 1)
    camera.data.lens = shot["lens"]
    if abs(camera.data.lens - shot["lens"]) > 0.001:
        raise ValueError("Lens outside Blender range")
    for j in range(shot["frames"]):
        frame = shot["first"] + j + 1
        u = j / max(1, shot["frames"] - 1)

        def at(key):
            a, b = shot[key]
            return point(a).lerp(point(b), u)

        camera.location = at("camera")
        camera.rotation_quaternion = (at("target") - camera.location).to_track_quat("-Z", "Y")
        lead.location = at("lead")
        camera.keyframe_insert("location", frame=frame)
        camera.keyframe_insert("rotation_quaternion", frame=frame)
        lead.keyframe_insert("location", frame=frame)
        if j in (0, shot["frames"] - 1):
            camera.data.keyframe_insert("lens", frame=frame)
scene.frame_set(1)
bpy.ops.wm.save_as_mainfile(filepath=str(output.resolve()))
