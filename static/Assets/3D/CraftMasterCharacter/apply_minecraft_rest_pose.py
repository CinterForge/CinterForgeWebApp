#!/usr/bin/env python3
"""Apply a Minecraft-style rest pose to a glTF 2.0 file by rotating limb joints around X.

Updates node rotations (quaternions) for:
  RightArmJoint: +20°
  LeftArmJoint : -20°
  RightLegJoint: -10°
  LeftLegJoint : +10°

Usage:
  python apply_minecraft_rest_pose.py in.gltf out.gltf
"""
import json, math, sys

POSE = {
    "RightArmJoint":  20.0,
    "LeftArmJoint":  -20.0,
    "RightLegJoint": -10.0,
    "LeftLegJoint":  10.0,
}

def quat_x(deg: float):
    half = math.radians(deg) / 2.0
    return [math.sin(half), 0.0, 0.0, math.cos(half)]

def main():
    if len(sys.argv) != 3:
        print("Usage: python apply_minecraft_rest_pose.py in.gltf out.gltf")
        sys.exit(1)
    in_path, out_path = sys.argv[1], sys.argv[2]
    gltf = json.load(open(in_path, "r", encoding="utf-8"))
    for node in gltf.get("nodes", []):
        name = node.get("name")
        if name in POSE:
            node["rotation"] = quat_x(POSE[name])
    json.dump(gltf, open(out_path, "w", encoding="utf-8"), indent=2)
    print("Wrote:", out_path)

if __name__ == "__main__":
    main()
