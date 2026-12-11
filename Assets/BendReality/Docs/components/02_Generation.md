# 02 Generation: Meshy via Snap Cloud

Folders: `Assets/BendReality/Scripts/Generation/` (Lens) · `/supabase/` (Snap Cloud backend)
Owner: **Harry** · Branch: `harry/meshy-snapcloud` · Spec: F4

**Partly superseded on 10 Dec.** Still applies: Snap Cloud, the buckets, the `meshy` function, Meshy calls, file size.
Cut: the skin stage (`submitSkin`, retexture) and `ModelLoader` / `onModelReady`. The loop asks for the shape only and
skins it on device ([SPEC F4](../SPEC.md#f4-generation-snap-cloud--meshy)). The Meshy key was rotated and cleared (SC0).

> Meshy facts below were checked against docs.meshy.ai on 2026-12-10. **UNVERIFIED** marks anything that needs
> one real call before we rely on it.

## Where we are
- ✅ `MeshyUploadTest` (on the `BR_TripoTestPanel` panel) creates a Meshy multi-image task from the Lens with a real
  key, and polling works.
- 🟨 The finished GLB (about 24 MB) loads on Specs with `RemoteMediaModule`, but only after a few retries
  (`MeshyUploadTest.downloadWithRetry`). It works, but it's slow and fragile on hackathon wifi.
- ⛔ The real Meshy key is saved in `Assets/Scene.scene` (the `meshyApiKey` Inspector field), and the repo is
  public. **Rotate the key**, clear the field, and from now on keep the key only in Snap Cloud.
- Tripo: 403, insufficient balance. Dropped. `TripoProvider` and `TripoUploadTest` stay in the repo but aren't used.

## Plan at a glance
```
Lens (Specs)                         Snap Cloud: Bend Reality (iqtwxwfkyocynohxbewr)        Meshy
─────────────                        ───────────────────────────────────────────────       ─────
4 views ─ startShape() ────────────► fn meshy {action:"shape"} ─ save photos ───────────►  multi-image-to-3d
                                       row in `generations`                                 (no texture, remeshed)
skin ── submitSkin() (any time) ───► fn meshy {action:"skin"} ─ save photo, queue it
poll every 3 s ────────────────────► fn meshy {action:"status"} ─ check Meshy once ──────►  GET task
                                       shape done → copy GLB into `models/` bucket
                                                  → start the queued retexture ─────────►  retexture (skin photo)
                                       skin done  → copy GLB into `models/` bucket
◄── stable URL: models/<id>/shape.glb, then models/<id>/skin.glb
ModelLoader.load(url) → onModelReady(ModelResult)
```

**Why Snap Cloud sits in the middle**
1. **The key leaves the Lens.** The repo is public, and Inspector values end up in `Scene.scene`.
2. **We keep the models.** Meshy keeps API outputs for **at most 3 days**, and its download URLs are signed and
   expire (`expires_at`). We copy every GLB into our bucket as soon as it's done, which gives the Lens a stable URL.
3. **One place to control file size.** We pick the Meshy options in one spot and log the byte count of every model.
4. **History.** Every hybrid keeps its photos, shape, skin and timings, which makes a gallery possible later.

## Two-stage flow (shape first, skin later)
The user shouldn't wait for everything at the end. The shape job starts **the moment the 4th photo is taken**. It
then runs while the user captures and crops the skin.
1. `startShape(views)` → function action `shape` → Meshy multi-image-to-3d, **geometry only**. Returns `generationId`.
2. The user captures the skin (Julia's step). That takes about 20–40 s, all overlapped with step 1.
3. `submitSkin(skin)` → function action `skin`. If the shape is already done, the retexture starts at once.
   Otherwise the skin is **queued**, and the `status` call that sees the shape finish starts the retexture.
4. When the shape finishes: copy it to `models/<id>/shape.glb`, and the Lens loads it → `onModelReady(Shape)`.
   This gives an early preview, and Sofya can already start the wall flow with it.
5. When the skin finishes: copy it to `models/<id>/skin.glb`, and the Lens loads it → `onModelReady(Skin)`, which
   replaces the shape model in the same pose.

Fallback if retexture fails or looks bad: keep the shape model and use the photo-skin triplanar preview
([03](03_ModelDownload.md)).

## Meshy calls
Base `https://api.meshy.ai`, header `Authorization: Bearer <key>`. We use **v1**, because that's what
`MeshyProvider` already speaks. v1 is retired on 15 Mar 2027, after the hackathon. The API needs a Meshy **Pro** plan;
on the free plan it returns 402.

**1. Shape:** `POST /openapi/v1/multi-image-to-3d` → `{ "result": "<taskId>" }` · 20 credits
```json
{ "image_urls": ["<front>", "<left>", "<back>", "<right>"],
  "should_texture": false, "should_remesh": true, "topology": "triangle",
  "target_polycount": 20000, "target_formats": ["glb"] }
```
`image_urls` takes 1–4 images, each a public URL or a `data:image/jpeg;base64,…` data URI (≤ 20 MB, ≥ 32 px).
`should_remesh` defaults to **false** on most models. Left at false, you get the raw high-poly mesh, so always set it.

**2. Poll:** `GET /openapi/v1/multi-image-to-3d/{id}` → `status` (`PENDING | IN_PROGRESS | SUCCEEDED | FAILED |
CANCELED`), `progress` 0–100, `model_urls.glb`, `thumbnail_url`, `texture_urls`, `task_error`, `expires_at`.

**3. Skin:** `POST /openapi/v1/retexture` → `{ "result": "<taskId>" }` · 10 credits
```json
{ "input_task_id": "<shapeTaskId>",
  "multiview_image_urls": ["data:image/png;base64,<skin photo>"],
  "ai_model": "meshy-n1", "target_formats": ["glb"] }
```
- ⚠️ **Send the skin as PNG.** Retexture fails JPEGs made by the Lens (`Base64.encodeTextureAsync`, tested from
  Preview) with `invalid_input` after ~4 s, and stripping their metadata doesn't help. The same image as PNG works.
  A failed task costs 0 credits. Shape photos as Lens JPEGs are fine.
- ✅ **Use `meshy-n1` with the skin photo as a reference image (`multiview_image_urls`).** That's the only setting
  in our tests where the photo's *pattern* wraps the shape. With `image_style_url`, the default model only took the
  photo's colour palette. meshy-n1 produces base colour only; it doesn't allow `enable_pbr`.
- ✅ **`input_task_id` works with a multi-image task** (checked 2026-12-10), and the retexture keeps our 20k-triangle
  shape. `model_url` (our Snap Cloud copy of `shape.glb`) stays as a fallback. Never send a Meshy URL as `model_url`
  later: once it expires, the call fails.
- **The crop matters:** a tight crop of the pattern carried it across. The same photo uncropped didn't (see
  [01 Skin](01_Capture.md#skin-capture-design)).

**4. Poll:** `GET /openapi/v1/retexture/{id}`. Same fields as step 2.

**Measured on 2026-12-10** (4 dog photos + a compass-dial skin; full table in `tools/meshy-bench/RESULTS.md`):
shape **21 s**, 0.73 MB · skin **16 s**, 4.26 MB · about 40 s of generation per hybrid, 30 credits. One Meshy GLB
download dropped mid-stream and worked on retry, so both the function and the Lens retry downloads. The settings are
in code in `supabase/functions/meshy/meshy.ts`.

**End to end through Snap Cloud** (laptop, `tools/meshy-bench/e2e-snapcloud.mjs`: 4 dog photos, and `brick.png`
sent while the shape was generating). The `shape` call takes about 18 s (it uploads 2.8 MB to Meshy). The shape GLB was in our
bucket 27 s after that, the queued skin started by itself 2 s later, and the final GLB arrived 48 s after the
shape call: about 65 s in all, 0.73 MB + 3.99 MB. The brick came out as brick-red with a rough, brick-like surface
all over, but not neat rows of bricks. A tighter crop with fewer, bigger bricks may carry more of the layout.

Credits per hybrid: 20 (shape) + 10 (skin) = **30**. Meshy's free test key
(`msy_dummy_api_key_for_test_mode_12345678`) returns sample results and costs nothing, so use it to test the pipeline.

**One-shot alternative:** if two stages turn out unreliable, multi-image-to-3d also takes the skin photo directly
(`texture_image_url`, 30 credits). The cost is that the skin has to be captured *before* generation starts, so we
lose the overlap.

## Snap Cloud backend
Project **Bend Reality**, ref `iqtwxwfkyocynohxbewr`, `https://iqtwxwfkyocynohxbewr.snapcloud.dev`, region
us-east-1 (Snap Cloud rejected the EU regions), org "Lureo by Imvizar". Harry has the CLI access. Every command uses
`supabase --profile snap …` (see the `specs-snap-cloud` skill). Schema goes in migrations under `supabase/migrations/`.

**Storage**
| Bucket | Access | Paths |
|---|---|---|
| `captures` | private. Only the function uses it: a record of what was sent (Meshy gets the photos inline as data URIs) | `captures/<generationId>/{front,left,back,right}.jpg`, `skin.png` |
| `models` | **public read** (created public; a public URL alone doesn't make a bucket public). Only the function writes | `models/<generationId>/{shape,skin}.glb`, `thumb.png` |

**Table `generations`**: one row per hybrid. Task ids, storage paths, GLB sizes, `progress`, `error`, `timings`.
`status` only moves forward: `shape_starting → shape_running → shape_copying → shape_ready → skin_starting →
skin_running → skin_copying → done`, or `failed`. RLS is on with no policies, so only the function (service role)
can read or write it. `reserve_generation()` is callable by the service role only.

**Edge function `meshy`** (Deno, deployed). It reads `MESHY_API_KEY` from its secrets. JWT verification is on, so
calls need the project's public anon key; without it they get 401.
| Action | Input | Does | Returns |
|---|---|---|---|
| `shape` | `images: base64[]` (front, left, back, right) | Reserves a row (caps below), calls multi-image-to-3d, saves the photos | `{generationId}` |
| `skin` | `generationId`, `image: base64` | Saves the skin. Starts the retexture if the shape is ready, otherwise it waits for it | status view |
| `status` | `generationId` | Checks Meshy **once**. When a task finishes, copies its GLB into `models/` and starts a waiting retexture | `{status, shape:{state, progress, url?}, skin:{…}, error?}` |
| `reskin` | `image: base64`, `fromGenerationId` | Skin only (testing): a new generation that reuses that generation's stored shape and starts the retexture. 10 credits, ~20 s. No "latest" fallback: the anon key is public, so that would hand anyone the newest model | status view + `reskinOf` |

- Each call has to stay within the limits: **2 s CPU** (async I/O doesn't count), 150 s wall clock, 256 MB.
  So the function never waits for Meshy. The Lens polls `status` every 3 s.
- Request size: the 4 test photos make a 2.76 MB request, accepted. Meshy takes 15–18 s to accept them.
- Paid steps can't run twice: each step claims the row (a conditional update on `status`) and writes its result only
  if it still holds the claim. A retexture start that dies becomes `failed` rather than being retried.
- **Abuse guard.** The anon key is in this public repo, so anyone can call the function. The caps are **30 generations
  an hour and 60 a day**, counted under a lock before Meshy is called (secrets `MAX_GENERATIONS_PER_HOUR`,
  `MAX_GENERATIONS_PER_DAY`). Each generation spends at most 30 credits, so the worst case is 1,800 credits a day.
  There is no per-user sign-in yet: that needs Snap sign-in on the Lens. Pause the project after the event.
- Limits to remember: **50 MB per file**, 1 GB of storage in total, 500k function calls, 2 projects per account (we now
  use both).

## Lens side
- **No package needed.** `SnapCloudProvider.ts` ✅ calls the function with `InternetModule.fetch` and the project's
  public anon key from `Scripts/Generation/SnapCloudConfig.ts`. Add `SupabaseClient` only if we later need auth or
  realtime.
- The test panel (`MeshyUploadTest` on `BR_TripoTestPanel`) uses it by default (`useSnapCloud`). Set `skinPhoto`
  to test the skin as well. The skin is sent as PNG (see the ⚠️ under step 3). Two buttons: **Shape + skin** (the
  full run, 30 credits) and **Skin only** (retextures `reskinGenerationId`, else the last shape this Lens showed, kept in
  persistent storage: 10 credits, ~20 s). Laptop equivalent: `tools/meshy-bench/e2e-snapcloud.mjs --reskin --from <id>`. `MeshyProvider.ts` (direct to Meshy) stays for quick tests with the free test key.
- `GenerationService.ts` exposes this public surface (everyone codes against it):
  ```ts
  startShape(views: CapturedView[]): void   // right after the 4th view
  submitSkin(skin: SkinCapture): void       // any time after startShape
  cancel(): void
  onJobUpdate: PublicApi<GenerationJob>     // progress for the UI (phase Shape / Skin)
  onModelReady: PublicApi<ModelResult>      // fires for Shape, then for Skin
  onError: PublicApi<string>
  ```

## File size: the 25 MB problem
A 24 MB GLB **does** load on Specs, after a few retries. So this is about speed and reliability (download time on
hackathon wifi, memory, frame rate), not about whether it loads at all.

**Budget:** shape GLB ≤ 2 MB, final GLB ≤ 10 MB (SPEC §5), ≤ 30k triangles. Snap Cloud's hard cap is 50 MB per file.

✅ **Solved by settings.** The 24 MB came from the **polycount**, not the textures. Meshy's raw output for our
4 photos is **863k triangles and 19.75 MB with no texture at all**. Remeshing to 20k triangles makes it 0.73 MB.
| Stage | Settings | Size |
|---|---|---|
| Shape | `should_texture:false`, `should_remesh:true`, `target_polycount:20000` | **0.73 MB** |
| Skin | meshy-n1 retexture (one 2K base-colour PNG + the same 20k mesh) | **4.26 MB** |

If we ever need smaller files (for demo or pre-made models), use glTF Transform on a laptop. It took the skin GLB
from 4.26 MB to 1.14 MB (PNG → JPEG; pass `--formats "*"`, or `jpeg` skips PNGs), 0.83 MB (plus a resize to
1024), and 0.50 MB (plus `weld` and `simplify` to 10k). It still validates, and the pattern still shows.
Commands are in `tools/meshy-bench/RESULTS.md`. This can't run in the edge function (2 s of CPU, no `sharp`).
Avoid Draco and meshopt compression unless we confirm the Specs GLB loader reads them.

## Build order (Harry)
Task IDs match [TASKS.md, Day 1](../TASKS.md#day-1-done).
1. **G0** ✅ The 24 MB GLB loads on Specs after retries. Write down its download time and retry count as the
   baseline, so G7 can show how much a smaller file helps.
2. **T1** Put the contract additions (`ModelResult`, the `GenerationService` API) on `main`, install `SupabaseClient`, and add an AppController skeleton.
3. **SC1–SC3** Migration (buckets, table, RLS), then the `meshy` function and its secret. Test them with curl before the Lens.
4. **G5 + G3** `SnapCloudProvider` + `GenerationService` (two-stage, queued skin, polling, timeout).
5. **D1–D2** `ModelLoader` + normaliser, moved out of `MeshyUploadTest.fitModel`. Emit `ModelResult`.
6. **G7** Measure the sizes and apply the levers.
7. **G4** Demo provider: one good pre-made hybrid, both bundled and stored in Snap Cloud.

## Done when
- [ ] Test photos → shape GLB in Snap Cloud (≤ 2 MB) → loaded in Preview, logging `[BR] model ready Shape`.
- [ ] A skin submitted *during* shape generation is queued and applied automatically. The final GLB is ≤ 10 MB.
- [ ] The Meshy key exists only as a Snap Cloud secret: `grep -r msy_ Assets` finds nothing but the public test key.
- [x] Meshy times measured from a laptop: shape 21 s, skin 16 s. Still to measure: the total from the 4th photo
      to the model on Specs, ___ s.
