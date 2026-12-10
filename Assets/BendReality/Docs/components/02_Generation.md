# 02 Generation: Meshy via Snap Cloud

Folders: `Assets/BendReality/Scripts/Generation/` (Lens) · `/supabase/` (Snap Cloud backend)
Owner: **Harry** · Branch: `harry/meshy-snapcloud` · Spec: F3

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
  "image_style_url": "<signed URL of captures/<id>/skin.jpg>",
  "enable_pbr": false, "texture_resolution": "2k", "target_formats": ["glb"] }
```
- The style image field is **`image_style_url`**. (`texture_image_url` belongs to multi-image-to-3d, not retexture.)
- **UNVERIFIED:** whether `input_task_id` accepts a multi-image task. The docs only list text-to-3D, image-to-3D,
  remesh and retexture tasks. If Meshy refuses it, send `model_url` set to our Snap Cloud URL of `shape.glb` instead.
  Never send a Meshy URL as `model_url` later: once it expires, the call fails.
- `enable_original_uv: false` (the default) makes new UVs. The shape-only GLB may not have any UVs.

**4. Poll:** `GET /openapi/v1/retexture/{id}`. Same fields as step 2.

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
| `captures` | private. Only the function reads it, and it gives Meshy short-lived signed URLs | `captures/<generationId>/{front,left,back,right,skin}.jpg` |
| `models` | **public read** (created public; a public URL alone doesn't make a bucket public). Only the function writes | `models/<generationId>/{shape,skin}.glb`, `thumb.png` |

**Table `generations`**: `id uuid pk`, `created_at`, `user_id uuid default auth.uid()`, `status text`
(`shape_running | shape_ready | skin_queued | skin_running | done | failed`), `shape_task_id`, `skin_task_id`,
`shape_glb_path`, `skin_glb_path`, `shape_glb_bytes`, `skin_glb_bytes`, `error`, `timings jsonb`.
RLS is on. Users can select their own rows. All writes go through the function (service role).

**Edge function `meshy`** (Deno). It reads `MESHY_API_KEY` from its secrets and requires a signed-in user.
| Action | Input | Does | Returns |
|---|---|---|---|
| `shape` | `images: base64[]` (front, left, back, right) | Saves the photos, inserts a row, calls multi-image-to-3d | `{generationId, taskId}` |
| `skin` | `generationId`, `image: base64` | Saves the skin. Starts the retexture if the shape is done, otherwise marks it `skin_queued` | `{queued: boolean}` |
| `status` | `generationId` | Checks Meshy **once** for the active task. When a task finishes, streams its GLB into `models/`, records the bytes, and starts a queued retexture | `{phase, status, progress, shapeUrl?, skinUrl?, error?}` |

- Each call has to stay within the limits: **2 s CPU** (async I/O doesn't count), 150 s wall clock, 256 MB.
  So the function never waits for Meshy. The Lens polls `status` every 3 s.
- Request size: 4 photos × ~300 KB base64 ≈ 1.2 MB. The body limit isn't documented. If we get a 413, the
  Lens uploads the photos to `captures/` with `SupabaseClient` storage first and sends the paths instead.
- Abuse guard: the anon key ends up in a public repo, so the function caps generations per user (e.g. 10 an hour).
  Pause the project after the event.
- Limits to remember: **50 MB per file**, 1 GB of storage in total, 500k function calls, 2 projects per account (we now
  use both).

## Lens side
- Package **`SupabaseClient`**: install it on `main` (see [INTEGRATION §5](../INTEGRATION.md#5-lens-studio-files-the-hard-part)). The
  credentials asset goes in `Assets/BendReality/SnapCloud/`. It holds only the public anon key. Sign in anonymously
  (turn Anonymous on in the Snap Cloud dashboard), and check `error` before `data` on every call.
- `SnapCloudProvider.ts` implements `IGenerationProvider` by calling the function. Keep `MeshyProvider.ts`
  (direct to Meshy) for quick tests with the free test key.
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

The size comes from two places: **textures** (Meshy's smallest option is 2K; PBR adds metallic, roughness and normal
maps on top of the base colour) and **polycount** (without `should_remesh`, you get the raw high-poly mesh). Try
these levers in order. Measure after each one; the function logs `*_glb_bytes`, and `MeshyUploadTest` logs the
file size.
1. **Shape stage:** `should_texture:false` + `should_remesh:true` + `target_polycount:20000`. No textures at all,
   so we expect about 1 MB (an estimate; measure it).
2. **Skin stage:** `enable_pbr:false` (base colour only), `texture_resolution:"2k"`, `target_formats:["glb"]`.
   That's one 2K texture plus the mesh. We expect a few MB; measure it.
3. **Still too big:** Meshy Remesh, `POST /openapi/v1/remesh` (5 credits), with a lower `target_polycount` or
   `decimation_mode` 3 or 4. **UNVERIFIED:** whether it keeps the textures. Test it once.
4. **Our own optimiser, on a laptop, for demo and pre-made models only:** glTF Transform. For example:
   `npx @gltf-transform/cli resize in.glb a.glb --width 1024 --height 1024`, then `jpeg`, `weld`, and
   `simplify --ratio 0.5`. Check `--help` for each command. This can't run in the edge function (2 s of CPU, and no
   `sharp` or `libvips`). Avoid Draco and meshopt compression unless we confirm the Specs GLB loader reads them.

## Build order (Harry)
Task IDs match [TASKS.md](../TASKS.md#3-generation-download-snap-cloud-harry).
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
- [ ] Measured times are written here: shape ___ s, skin ___ s, total from the 4th photo ___ s.
