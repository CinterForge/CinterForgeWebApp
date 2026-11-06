#!/usr/bin/env python3
"""
Minecraft Player GLTF Generator (Launcher-style)

What you get:
- steve.gltf / steve.bin
- alex.gltf  / alex.bin
- External texture reference: minecraft_skin.png (replace freely)
- Base + overlay ("hat/hood, jacket, sleeves, pants") cubes
- Two animations: Idle, Walk
- Materials are UNLIT (KHR_materials_unlit) so it matches launcher look.

Dependencies:
  pip install numpy pillow

Run:
  python generate_minecraft_player_gltf.py --outdir .

Notes:
- UVs are "hard-coded Minecraft skin atlas" per face (no procedural cube net).
- Alex arms are 3px wide; UV rectangles are adjusted accordingly.
"""
import os, json, math, argparse
import numpy as np
from PIL import Image, ImageDraw

# CCW corners per face, as seen from outside, for a cube centered at origin.
# Coordinates are in [-1, +1] and later scaled.
FACES_CCW = [
    ("+X",(1,0,0),  [(1, 1,-1),(1, 1, 1),(1,-1, 1),(1,-1,-1)]),
    ("-X",(-1,0,0), [(-1, 1, 1),(-1, 1,-1),(-1,-1,-1),(-1,-1, 1)]),
    ("+Y",(0,1,0),  [(-1, 1, 1),( 1, 1, 1),( 1, 1,-1),(-1, 1,-1)]),
    ("-Y",(0,-1,0), [(-1,-1,-1),( 1,-1,-1),( 1,-1, 1),(-1,-1, 1)]),
    ("+Z",(0,0,1),  [( 1, 1, 1),(-1, 1, 1),(-1,-1, 1),( 1,-1, 1)]),
    ("-Z",(0,0,-1), [(-1, 1,-1),( 1, 1,-1),( 1,-1,-1),(-1,-1,-1)]),
]

# For each face, define the "right" and "up" axes in model space for UV orientation.
# u increases to the right; v increases downward (we flip v later for glTF).
FACE_AXES = {
    "+Z": (np.array([ 1, 0, 0], float), np.array([0, 1, 0], float)),  # front
    "-Z": (np.array([-1, 0, 0], float), np.array([0, 1, 0], float)),  # back
    "+X": (np.array([ 0, 0,-1], float), np.array([0, 1, 0], float)),  # left side
    "-X": (np.array([ 0, 0, 1], float), np.array([0, 1, 0], float)),  # right side
    "+Y": (np.array([ 1, 0, 0], float), np.array([0, 0,-1], float)),  # top
    "-Y": (np.array([ 1, 0, 0], float), np.array([0, 0, 1], float)),  # bottom
}

def add_blob(buf: bytearray, data: bytes):
    off = len(buf)
    buf.extend(data)
    pad = (-len(buf)) % 4
    if pad:
        buf.extend(b"\x00"*pad)
    return off, len(data)

def quat_from_euler_xyz(x,y,z):
    cx,cy,cz = math.cos(x/2), math.cos(y/2), math.cos(z/2)
    sx,sy,sz = math.sin(x/2), math.sin(y/2), math.sin(z/2)
    qw = cx*cy*cz - sx*sy*sz
    qx = sx*cy*cz + cx*sy*sz
    qy = cx*sy*cz - sx*cy*sz
    qz = cx*cy*sz + sx*sy*cz
    return (qx,qy,qz,qw)

def rects_from_minecraft_net(u, v, w, h, d):
    """
    Minecraft model JSON 'box UV' net, expressed as per-face rectangles in the skin atlas.
    Returns dict mapping our face keys (+Z,-Z,+X,-X,+Y,-Y) to (x,y,w,h).
    This net orientation matches the *launcher*.
    """
    return {
        "+Y": (u + d,       v + 0,       w, d),  # top
        "-Y": (u + d + w,   v + 0,       w, d),  # bottom
        "-X": (u + 0,       v + d,       d, h),  # right
        "+Z": (u + d,       v + d,       w, h),  # front
        "+X": (u + d + w,   v + d,       d, h),  # left
        "-Z": (u + d + w + d, v + d,     w, h),  # back
    }

def cube_mesh(dim_px, face_rects_xywh, inflate_px=0.0, atlas_w=64, atlas_h=64):
    """
    Build a cube mesh with separate vertices per face (24 verts), using the provided
    per-face UV rectangles in pixel units.
    """
    sx,sy,sz = dim_px
    sx += 2*inflate_px; sy += 2*inflate_px; sz += 2*inflate_px
    hx,hy,hz = sx/2, sy/2, sz/2

    pos=[]; nrm=[]; uv=[]; idx=[]
    vi=0
    for face, normal, corners in FACES_CCW:
        x,y,w,h = face_rects_xywh[face]
        right, up = FACE_AXES[face]
        right = right / np.linalg.norm(right)
        up    = up    / np.linalg.norm(up)

        for (cx,cy,cz) in corners:
            p = np.array([cx*hx, cy*hy, cz*hz], float)
            denom_r = abs(right[0])*hx + abs(right[1])*hy + abs(right[2])*hz
            denom_u = abs(up[0])*hx    + abs(up[1])*hy    + abs(up[2])*hz
            sr = (np.dot(p, right)/denom_r + 1.0)/2.0   # 0..1 left->right
            su = (np.dot(p, up)/denom_u + 1.0)/2.0      # 0..1 bottom->top
            sv = 1.0 - su                               # 0..1 top->bottom (minecraft v-down)

            pu = x + sr*w
            pv = y + sv*h

            pos.append((p[0],p[1],p[2]))
            nrm.append(normal)
            # glTF v is up; we convert by (1 - pv/atlas_h)
            uv.append((pu/atlas_w, (pv/atlas_h)))

        idx.extend([vi,vi+1,vi+2, vi,vi+2,vi+3])
        vi += 4

    return (np.array(pos,np.float32),
            np.array(nrm,np.float32),
            np.array(uv,np.float32),
            np.array(idx,np.uint16))

def add_accessor(buf, bufferViews, accessors, arr: np.ndarray, componentType: int, type_str: str, add_minmax=False):
    raw = arr.tobytes()
    off, ln = add_blob(buf, raw)
    bv = len(bufferViews)
    bufferViews.append({"buffer":0,"byteOffset":off,"byteLength":ln})
    acc={"bufferView":bv,"componentType":componentType,"count":int(arr.shape[0]),"type":type_str}
    if add_minmax:
        if type_str == "SCALAR":
            acc["min"]=[float(arr.min())]
            acc["max"]=[float(arr.max())]
        else:
            acc["min"]=arr.min(axis=0).astype(float).tolist()
            acc["max"]=arr.max(axis=0).astype(float).tolist()
    accessors.append(acc)
    return len(accessors)-1

def build_player(variant: str):
    slim = (variant=="alex")
    s = 1/16.0  # px -> meters-ish

    buf=bytearray()
    bufferViews=[]; accessors=[]; meshes=[]

    def add_mesh(dim_px, rects_xywh, inflate_px, material_index):
        pos,nrm,uv,ind = cube_mesh(dim_px, rects_xywh, inflate_px=inflate_px)
        pos = (pos*s).astype(np.float32)

        acc_pos = add_accessor(buf, bufferViews, accessors, pos, 5126, "VEC3", add_minmax=True)
        acc_nrm = add_accessor(buf, bufferViews, accessors, nrm.astype(np.float32), 5126, "VEC3")
        acc_uv  = add_accessor(buf, bufferViews, accessors, uv.astype(np.float32), 5126, "VEC2")

        off, ln = add_blob(buf, ind.tobytes())
        bv = len(bufferViews)
        bufferViews.append({"buffer":0,"byteOffset":off,"byteLength":ln})
        accessors.append({"bufferView":bv,"componentType":5123,"count":int(ind.shape[0]),"type":"SCALAR"})
        acc_ind = len(accessors)-1

        meshes.append({
            "primitives":[{"attributes":{"POSITION":acc_pos,"NORMAL":acc_nrm,"TEXCOORD_0":acc_uv},
                          "indices":acc_ind,
                          "material":material_index}]
        })
        return len(meshes)-1

    # Dimensions (px)
    head=(8,8,8)
    body=(8,12,4)
    armw=3 if slim else 4
    arm=(armw,12,4)
    leg=(4,12,4)

    # --- Hard-coded per-face UV rectangles (pixel units) ---
    # Head base + hat
    head0 = rects_from_minecraft_net(0, 0, 8, 8, 8)
    head1 = rects_from_minecraft_net(32, 0, 8, 8, 8)

    # Body base + jacket
    body0 = rects_from_minecraft_net(16, 16, 8, 12, 4)
    body1 = rects_from_minecraft_net(16, 32, 8, 12, 4)

    # Right leg base + pants
    rleg0 = rects_from_minecraft_net(0, 16, 4, 12, 4)
    rleg1 = rects_from_minecraft_net(0, 32, 4, 12, 4)

    # Left leg base + pants (64x64 layout)
    lleg0 = rects_from_minecraft_net(16, 48, 4, 12, 4)
    lleg1 = rects_from_minecraft_net(0, 48, 4, 12, 4)   # left leg overlay

    # Arms: Steve (4 wide) vs Alex (3 wide). Both use 64x64 layout.
    # Right arm base + sleeve
    rarm0 = rects_from_minecraft_net(40, 16, armw, 12, 4)
    rarm1 = rects_from_minecraft_net(40, 32, armw, 12, 4)   # right sleeve overlay

    # Left arm base + sleeve (64x64)
    larm0 = rects_from_minecraft_net(32, 48, armw, 12, 4)
    larm1 = rects_from_minecraft_net(48, 48, armw, 12, 4)   # left sleeve overlay

    # Overlay inflations (px) closer to launcher
    INF_HEAD=0.5
    INF_BODY=0.25
    INF_LIMB=0.25

    # Build meshes
    mid_head0 = add_mesh(head, head0, 0.0, 0)
    mid_head1 = add_mesh(head, head1, INF_HEAD, 1)
    mid_body0 = add_mesh(body, body0, 0.0, 0)
    mid_body1 = add_mesh(body, body1, INF_BODY, 1)
    mid_ra0   = add_mesh(arm,  rarm0, 0.0, 0)
    mid_ra1   = add_mesh(arm,  rarm1, INF_LIMB, 1)
    mid_la0   = add_mesh(arm,  larm0, 0.0, 0)
    mid_la1   = add_mesh(arm,  larm1, INF_LIMB, 1)
    mid_rl0   = add_mesh(leg,  rleg0, 0.0, 0)
    mid_rl1   = add_mesh(leg,  rleg1, INF_LIMB, 1)
    mid_ll0   = add_mesh(leg,  lleg0, 0.0, 0)
    mid_ll1   = add_mesh(leg,  lleg1, INF_LIMB, 1)

    def v(px,py,pz): return [px*s, py*s, pz*s]

    # Node hierarchy: Root -> BodyJoint -> (HeadJoint, Arms, Legs, Body meshes)
    nodes=[]
    nodes.append({"name":"Root","children":[1]})
    nodes.append({"name":"BodyJoint","translation":v(0,12,0),"children":[2,3,4,5,6,7,8]})
    nodes.append({"name":"HeadJoint","translation":v(0,12,0),"children":[9,10]})
    nodes.append({"name":"RightArmJoint","translation":v(-6 if not slim else -5.5,12,0),"children":[11,12]})
    nodes.append({"name":"LeftArmJoint","translation":v( 6 if not slim else  5.5,12,0),"children":[13,14]})
    # legs attach at hips (y=0 local)
    nodes.append({"name":"RightLegJoint","translation":v(-2,0,0),"children":[15,16]})
    nodes.append({"name":"LeftLegJoint","translation":v( 2,0,0),"children":[17,18]})

    # body meshes sit centered in torso: translate +6 in Y under BodyJoint
    nodes.append({"name":"BodyBase","mesh":mid_body0,"translation":v(0,6,0)})
    nodes.append({"name":"BodyOverlay","mesh":mid_body1,"translation":v(0,6,0)})

    # head sits: +4 under HeadJoint
    nodes.append({"name":"HeadBase","mesh":mid_head0,"translation":v(0,4,0)})
    nodes.append({"name":"HeadOverlay","mesh":mid_head1,"translation":v(0,4,0)})

    # limbs: meshes centered; joints at top => translate -6 under joint
    nodes.append({"name":"RightArmBase","mesh":mid_ra0,"translation":v(0,-6,0)})
    nodes.append({"name":"RightArmOverlay","mesh":mid_ra1,"translation":v(0,-6,0)})
    nodes.append({"name":"LeftArmBase","mesh":mid_la0,"translation":v(0,-6,0)})
    nodes.append({"name":"LeftArmOverlay","mesh":mid_la1,"translation":v(0,-6,0)})
    nodes.append({"name":"RightLegBase","mesh":mid_rl0,"translation":v(0,-6,0)})
    nodes.append({"name":"RightLegOverlay","mesh":mid_rl1,"translation":v(0,-6,0)})
    nodes.append({"name":"LeftLegBase","mesh":mid_ll0,"translation":v(0,-6,0)})
    nodes.append({"name":"LeftLegOverlay","mesh":mid_ll1,"translation":v(0,-6,0)})

    # Animations (Idle + Walk)
    times_idle = np.array([0.0], np.float32)
    acc_t_idle = add_accessor(buf, bufferViews, accessors, times_idle, 5126, "SCALAR", add_minmax=True)
    idle_arm_out = math.radians(8)
    idle_arm_fwd = 0.0
    q_idle_r = np.array([quat_from_euler_xyz(idle_arm_fwd,0, idle_arm_out)], np.float32)
    q_idle_l = np.array([quat_from_euler_xyz(idle_arm_fwd,0,-idle_arm_out)], np.float32)
    acc_q_idle_r = add_accessor(buf, bufferViews, accessors, q_idle_r, 5126, "VEC4")
    acc_q_idle_l = add_accessor(buf, bufferViews, accessors, q_idle_l, 5126, "VEC4")

    idle_anim = {
        "name":"Idle",
        "samplers":[
            {"input":acc_t_idle,"output":acc_q_idle_r,"interpolation":"LINEAR"},
            {"input":acc_t_idle,"output":acc_q_idle_l,"interpolation":"LINEAR"},
        ],
        "channels":[
            {"sampler":0,"target":{"node":3,"path":"rotation"}},  # RightArmJoint
            {"sampler":1,"target":{"node":4,"path":"rotation"}},  # LeftArmJoint
        ]
    }

    times = np.array([0.0,0.5,1.0,1.5,2.0], np.float32)
    acc_t = add_accessor(buf, bufferViews, accessors, times, 5126, "SCALAR", add_minmax=True)
    a = math.radians(35)

    def quat_series(phase):
        return np.array([quat_from_euler_xyz(math.sin((t/2.0)*2*math.pi + phase)*a,0,0) for t in times], np.float32)

    q_fwd = quat_series(0.0)
    q_back= quat_series(math.pi)
    acc_q_fwd = add_accessor(buf, bufferViews, accessors, q_fwd, 5126, "VEC4")
    acc_q_back= add_accessor(buf, bufferViews, accessors, q_back,5126, "VEC4")

    walk_anim = {
        "name":"Walk",
        "samplers":[
            {"input":acc_t,"output":acc_q_fwd,"interpolation":"LINEAR"},
            {"input":acc_t,"output":acc_q_back,"interpolation":"LINEAR"},
        ],
        "channels":[
            {"sampler":0,"target":{"node":3,"path":"rotation"}},  # RightArmJoint
            {"sampler":1,"target":{"node":4,"path":"rotation"}},  # LeftArmJoint
            {"sampler":1,"target":{"node":5,"path":"rotation"}},  # RightLegJoint
            {"sampler":0,"target":{"node":6,"path":"rotation"}},  # LeftLegJoint
        ]
    }

    gltf = {
        "asset":{"version":"2.0","generator":"Cinter MC Player (hardcoded Minecraft UV, unlit)"},
        "scene":0,
        "scenes":[{"nodes":[0]}],
        "nodes":nodes,
        "meshes":[{"name":f"mesh_{i}", **m} for i,m in enumerate(meshes)],
        "extensionsUsed":["KHR_materials_unlit"],
        "materials":[
            {
                "name":"Skin_Base",
                "extensions":{"KHR_materials_unlit":{}},
                "pbrMetallicRoughness":{"baseColorFactor":[1,1,1,1],"baseColorTexture":{"index":0}},
                "alphaMode":"OPAQUE"
            },
            {
                "name":"Skin_Overlay",
                "extensions":{"KHR_materials_unlit":{}},
                "pbrMetallicRoughness":{"baseColorFactor":[1,1,1,1],"baseColorTexture":{"index":0}},
                "alphaMode":"MASK",
                "alphaCutoff":0.1
            }
        ],
        "textures":[{"source":0,"sampler":0}],
        "images":[{"uri":"minecraft_skin.png","mimeType":"image/png"}],
        "samplers":[{"magFilter":9728,"minFilter":9728,"wrapS":33071,"wrapT":33071}],
        "animations":[idle_anim, walk_anim],
        "buffers":[{"byteLength":len(buf),"uri":f"{variant}.bin"}],
        "bufferViews":bufferViews,
        "accessors":accessors
    }
    return gltf, bytes(buf)

def ensure_test_skin(path):
    # Creates a debug skin if none exists.
    if os.path.exists(path):
        return
    img = Image.new("RGBA",(64,64),(150,150,150,255))
    d=ImageDraw.Draw(img)
    # Body front (20,20)-(28,32) green
    d.rectangle([20,20,27,31], fill=(0,255,0,255))
    # Right leg front (4,20)-(8,32) red
    d.rectangle([4,20,7,31], fill=(255,0,0,255))
    # Head front (8,8)-(16,16) blue
    d.rectangle([8,8,15,15], fill=(0,0,255,255))
    img.save(path)

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--outdir", default=".")
    args=ap.parse_args()
    outdir=os.path.abspath(args.outdir)
    os.makedirs(outdir, exist_ok=True)

    ensure_test_skin(os.path.join(outdir,"minecraft_skin.png"))

    for variant in ("steve","alex"):
        gltf, bb = build_player(variant)
        with open(os.path.join(outdir,f"{variant}.gltf"),"w",encoding="utf-8") as f:
            json.dump(gltf,f,indent=2)
        with open(os.path.join(outdir,f"{variant}.bin"),"wb") as f:
            f.write(bb)

    print("Wrote steve/alex glTF to:", outdir)

if __name__=="__main__":
    main()
