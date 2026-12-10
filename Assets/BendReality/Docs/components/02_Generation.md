# 02 Generation: Meshy / Tripo integration

Folder: `Assets/BendReality/Scripts/Generation/` · Owner: ____ · Spec: F3

> Research snapshot from 2026-12-10, taken from official doc excerpts. Fields marked **UNVERIFIED** need one
> real call before we rely on them (spike S2). Meshy's free test key makes that call cost nothing.

## Decision
**Primary provider: Meshy (API v2).** Fallback: Tripo (v3). Offline: `DemoProvider`.

| | Meshy v2 | Tripo v3 |
|---|---|---|
| Multi-view input | 1–4 **unlabelled** images, as URLs or **base64 data URIs** (no upload step) | front required, plus optional left/back/right; needs a URL or a `file_token` from a multipart `POST /files` |
| Geometry only | `should_texture:false` (20 credits) | `texture:false` |
| Texture from a different object | `POST /retexture` with `texture_image_url` = **style reference** (not a projection) | `/models/texture`: `texture_prompt.image` targets the *same* object, so a different object needs `text` + `style_image` |
| GLB URL | `model_urls.glb`, signed, lasts days | `output.model_url`, signed, **expires within minutes** |
| Free test mode | Yes: test key `msy_dummy_api_key_for_test_mode_12345678` returns sample results (v2 support UNVERIFIED) | none found |
| Fit for Specs | Good: plain JSON over `InternetModule.fetch` | Harder: multipart upload and short-lived URLs |

## Meshy call sequence
Base `https://api.meshy.ai`, header `Authorization: Bearer <key>`, JSON bodies.

1. **Shape**: `POST /openapi/v2/multi-image-to-3d`
   ```json
   { "image_urls": ["data:image/jpeg;base64,<front>", "...left", "...back", "...right"],
     "should_texture": false, "should_remesh": true, "topology": "triangle", "target_polycount": 30000 }
   ```
   → `{ "result": "<shapeTaskId>" }` (response shape UNVERIFIED; log the raw body on first run)
2. **Poll**: `GET /openapi/v2/tasks/{id}`. `status` is `PENDING | IN_PROGRESS | SUCCEEDED | FAILED | CANCELED`,
   and `progress` runs 0–100. Honour `Retry-After`. (SSE `/stream` exists, but Specs fetch can't read
   streamed bodies, so **poll**.)
3. On `SUCCEEDED`: `model_urls.glb` holds the untextured shape. **Hand it to ModelLoader now** for the instant
   triplanar skin preview.
4. **Skin**: `POST /openapi/v2/retexture`
   ```json
   { "input_task_id": "<shapeTaskId>", "texture_image_url": "data:image/jpeg;base64,<skin>",
     "texture_model": "meshy-7", "uv_mode": "regenerate" }
   ```
   UNVERIFIED: whether retexture accepts a data URI (it does on image-to-3d), and the exact field names
   (`texture_image_url` vs older `image_style_url`, `texture_model` vs `ai_model`). If data URIs are refused,
   the proxy uploads the skin image and passes a URL.
5. Poll again, then `model_urls.glb` holds the **AI-skinned** model. Swap it in.

Rate limits: 429 when over the limit. Credits: about 30 per shape (20 untextured) + 10 per retexture.

> Product note: Meshy *reimagines* the skin in the style of the photo. Our local triplanar preview *projects*
> the real photo. Keep both, with a **Photo skin / AI skin** toggle in the UI. That makes a good demo
> moment, and it keeps the demo safe if retexture fails.

## Tripo fallback (only if Meshy blocks us)
`POST https://openapi.tripo3d.ai/v3/files` (multipart) for each view → `POST /generation/multiview-to-model`
`{inputs:[{front:token},{left:token},...], texture:false}` → `GET /tasks/{id}` (`queued|running|success|failed`)
→ `POST /models/texture` `{original_model_task_id, texture_prompt:{text:"surface made of <x>", style_image:token}}`
→ download `output.model_url` **immediately** (it expires in minutes). Multipart from a Lens is awkward,
so do Tripo through the proxy.

## API key handling (pick one, by end of hour 1)
| Option | Effort | Risk |
|---|---|---|
| **A. Test key in the Lens** (`@input apiKey`) | 0 | None with the public test key. A real key ends up in `Scene.scene` → git → the collab sync |
| **B. Tiny proxy** holding the real key: Cloudflare Worker, Vercel, or a Snap Cloud edge function if the team already has a Snap Cloud project (do **not** create a new one) | 1–2 h | Safest. Also fixes Tripo multipart, URL expiry and data-URI limits |
| C. Real key in the Lens, scene never pushed to a public remote, key rotated after the event | 0 | OK for a private repo only |

Recommendation: **A for development** with the test key, then **B** before the live demo. If time runs out, **C**.
The proxy exposes the same 3 routes for both providers: `POST /shape`, `POST /skin`, `GET /task/:id`.

## Files
| File | Responsibility |
|---|---|
| `GenerationService.ts` | Runs the pipeline (shape → poll → skin → poll), with timeouts, backoff and `onJobUpdate` |
| `MeshyProvider.ts` | `IGenerationProvider` for Meshy. Photos go in `image_urls` as `data:image/jpeg;base64,…` (no upload step). v1: `POST /openapi/v1/multi-image-to-3d` → `{result}`, poll `GET /openapi/v1/multi-image-to-3d/{id}`; v2: poll `GET /openapi/v2/tasks/{id}` (results under `output`). Public test key `msy_dummy_api_key_for_test_mode_12345678` returns sample results for free |
| `HttpJson.ts` | Shared JSON fetch helper: throws on non-2xx with the start of the body, never logs headers |
| `MeshyUploadTest.ts` | Test component on `BR_TripoTestPanel`: Run button → Meshy → GLB above the panel. Same public API as `TripoUploadTest` for the guided scan |
| `TripoProvider.ts` | `IGenerationProvider` for Tripo (via the proxy) |
| `DemoProvider.ts` | Fakes progress over about 20 s, then returns the URL of a hosted demo GLB, or flags ModelLoader to use the bundled `Models/DemoHybrid` |
| `HttpJson.ts` | `fetch` helper: JSON in/out, status checks, logs the raw body on error |

## Fetch notes (Specs)
- `this.internetModule.fetch(new Request(url, {method, headers, body: JSON.stringify(x)}))`. Only
  `text()`, `json()` and `bytes()` are supported.
- 4 × ~300 KB base64 makes a request of about 1.2 MB. Watch for 413 errors; if one comes back, drop
  `stillOutputPx` to 768.
- Needs Internet + Camera together, which means **Extended Permissions / Experimental APIs** (see SPEC §6).

## Done when
- [ ] Test key: a full Meshy round trip from Lens Studio Preview with the 4 test photos logs the GLB URL.
- [ ] Real key or proxy: a real object comes back recognisable, and the retexture visibly takes on the skin.
- [ ] Measured times are written here: shape ___ s, skin ___ s.
