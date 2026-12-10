# Meshy settings bench: results

Run on 2026-12-10 with [`bench.mjs`](bench.mjs) against Meshy API v1. Inputs:
- **Shape:** the 4 test photos `Assets/BendReality/Textures/TestPhotos/dog_{front,left,back,right}.jpg` (a small clay
  figurine, ~500 KB JPEGs each), sent as data URIs.
- **Skin:** `Assets/CompassTracking/Textures/CompassDialMarkerTexture.jpg` (a brass compass on red wood). Runs C uses the
  full photo; runs D and E use a 1000×1000 centre crop of the compass rose, which is what the skin capture step would send.

MB below means MiB (bytes / 1,048,576). Times are Meshy's `created_at` → `finished_at`, with no queueing seen. Our polling
adds up to 5 s on top. Each setting was run once, so treat the times as rough.

## Results

| Run | Settings | Time | Credits | GLB | Triangles | Texture | How it looks |
|---|---|---|---|---|---|---|---|
| **A shape** | default model (`latest`), `should_texture:false`, `should_remesh:true`, `target_polycount:20000` | **21 s** | 20 | **0.73 MB** | 20,000 | none (has UVs) | Best shape: face and neck details kept |
| A raw | the same task's `pre_remeshed_glb` (free) | – | – | **19.75 MB** | 862,902 | none | This is where our ~24 MB files came from: no remesh |
| B shape | same as A, with `ai_model:"meshy-6-lite"` | 34 s | 5 | 0.74 MB | 20,000 | none (has UVs) | Recognisable but softer |
| C skin | retexture A, `image_style_url` = full photo, `enable_pbr:false`, `texture_resolution:"2k"` | 21 s | 10 | 3.41 MB | 20,000 | 2048² JPEG, 2.85 MB | Flat tan/brass colour. **No pattern** |
| **D skin** | retexture A, `ai_model:"meshy-n1"`, `multiview_image_urls` = [crop] | **16 s** | 10 | **4.26 MB** | 20,000 | 2048² PNG, 3.64 MB | **The compass's black-and-cream engraving wraps the shape**, with a brass-brown head |
| E skin | retexture A, `image_style_url` = crop, `enable_pbr:false`, `texture_resolution:"2k"` | 36 s | 10 | 3.84 MB | 20,000 | 2048² JPEG, 3.27 MB | Pale cream, faint crosshatch. **No pattern** |

Other findings:
- **`input_task_id` works on a multi-image task.** All three retextures (C, D, E) used it; the `model_url` fallback
  was never needed. Retexture keeps the remeshed 20k-triangle geometry and makes new UVs.
- Data URIs were accepted for `image_urls`, `image_style_url` and `multiview_image_urls`.
- `image_style_url` is a **style hint**: it takes the photo's colour palette, not its pattern. meshy-n1 with the photo as a
  reference image is the only setting that made the shape look like it's *made of* the other object.
- A large GLB download from `assets.meshy.ai` dropped once mid-stream ("terminated"), and the retry worked. Keep retrying
  downloads in the function and in the Lens.
- Meshy's URLs expire about 3 days after the task (`expires_at`), which matches the documented retention.

## Recommended settings
Already set in [`supabase/functions/meshy/meshy.ts`](../../supabase/functions/meshy/meshy.ts).

| Stage | Settings | Why |
|---|---|---|
| Shape | `POST /openapi/v1/multi-image-to-3d`: default model, `should_texture:false`, `should_remesh:true`, `topology:"triangle"`, `target_polycount:20000`, `target_formats:["glb"]` | Fastest (21 s) and most detailed shape, at 0.73 MB. The remesh is what keeps it small (27× smaller than raw) |
| Skin | `POST /openapi/v1/retexture`: `input_task_id` = shape task, `ai_model:"meshy-n1"`, `multiview_image_urls:[skin photo]`, `target_formats:["glb"]` | The only setting that carries the skin photo's pattern across. Fast (16 s). 4.26 MB is within the 10 MB budget |
| Budget option | meshy-6-lite for the shape (5 credits instead of 20) | Only if credits run low. It was slower here and softer |

Per hybrid: **about 40 s of generation (21 s + 16 s), 30 credits**, giving a 0.73 MB preview and a 4.26 MB final GLB.

## Shrinking the final GLB (glTF Transform 4.5.1, on run D, free)

| Step | Command | Size |
|---|---|---|
| Meshy output (2048² PNG) | – | 4.26 MB |
| PNG → JPEG, still 2048² | `jpeg in.glb out.glb --formats "*" --quality 85` | 1.14 MB |
| Resize to 1024² (still PNG) | `resize in.glb out.glb --width 1024 --height 1024` | 2.12 MB |
| Resize + JPEG | the two above | 0.83 MB |
| + weld | `weld` | 0.71 MB |
| + simplify to 10k triangles | `simplify --ratio 0.5 --error 0.001` | **0.50 MB** |

`validate` reports no errors or warnings, and the 1024² JPEG texture still clearly shows the pattern. Notes:
- The commands run as `npx -y @gltf-transform/cli <command> …`. **`jpeg` skips PNG textures unless you pass `--formats "*"`.**
- Most of the gain is PNG → JPEG, which is one command. It needs `sharp`, so it can't run in a Snap Cloud edge function
  (2 s of CPU, no native modules). Use it on a laptop for the demo and pre-made models. Live models at 4.3 MB are fine as
  they are.

## Credits spent
A 20 + B 5 + C 10 + D 10 + E 10 = **55**.

## Re-running
```sh
node tools/meshy-bench/bench.mjs --env <file with MESHY_API_KEY=…> --out /tmp/meshy-bench shapeA skinC
node tools/meshy-bench/bench.mjs --env <file> --out /tmp/meshy-bench --skin <cropped skin.jpg> skinD skinE
node tools/meshy-bench/bench.mjs analyze some.glb          # triangles, vertices, textures, sizes
```
Task IDs are saved in `<out>/state.json`, so a second run only re-polls and re-downloads. Keep `--out` outside the repo.
