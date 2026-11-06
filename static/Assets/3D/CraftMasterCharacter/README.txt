Minecraft Player GLTF (HARD-CODED UV, UNLIT)

- Uses KHR_materials_unlit (matches launcher look)
- Hard-coded Minecraft skin atlas UVs (per face)
- Base + overlay cubes (hat, jacket, sleeves, pants)
- Idle + Walk animations
- External texture: minecraft_skin.png (replace it)

Regenerate:
  python generate_minecraft_player_gltf.py --outdir .
