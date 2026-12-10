# 01 Capture: guided shape views + skin crop

Folders: `Scripts/Capture/` (shape views: **Liam**, branch `liam/shape-capture`) · `Scripts/SkinCapture/` (skin crop:
**Julia**, branch `julia/skin-capture`) · Spec: F1, F2

## Goal
Get 1–4 clean, object-centred square photos of the **shape object** and one cropped square photo of the
**skin object**. Shape views: a `Texture` plus base64 JPEG. Skin: the cropped `Texture` (sent as PNG).

## Files
| File | Responsibility |
|---|---|
| `CameraStillCapture.ts` | Owns the one `CameraModule.CaptureSession`: start early, `capture(crop)` → `Texture`, re-creates the session after `Disconnected`. Editor mock: cycles through `@input testPhotos: Texture[]` |
| `ImageEncoder.ts` | `Base64.encodeTextureAsync` wrapped in a Promise: JPEG for the shape views, PNG for the skin |
| `ShapeCaptureGuide.ts` | Anchor + ring + 4 markers, bearing tracking, auto capture, retake. **Built as `GuidedObjectScan.ts`** (Liam) |
| `SkinCapture/SkinCapture.ts` | Crop frame UI, capture with a per-shot crop, confirm or retake (Julia) |

No pixel-copying cropper is needed: the SPECS camera's `CaptureSession` crops and scales on capture.

## Key APIs (checked against this project's `Support/StudioLib.d.ts`, Lens Scripting ≥ 387)
```ts
private cameraModule: CameraModule = require("LensStudio:CameraModule")

// 1. Pick a Capture capability (choose by operation, not by label)
const cam = this.cameraModule.getCameras()[0]          // check CameraInfo for the RGB/default colour camera
const stream = cam.getStreams().find(s => s.operation === CameraModule.Operation.Capture)

// 2. Configure: square output, default square centre crop
const cfg = new CameraModule.StreamConfig()
cfg.stream = stream
cfg.outputWidth = TUNING.capture.stillOutputPx           // even numbers, ≤ capability size
cfg.outputHeight = TUNING.capture.stillOutputPx
const c = centredSquareCrop(stream.width, stream.height, TUNING.capture.shapeCropHeightFrac)
cfg.crop = Rect.create(c.left, c.right, c.bottom, c.top)

// 3. Start EARLY (pre-warms; first capture still pays ~0.9 s warm-up), not in onAwake
const session = this.cameraModule.createCaptureSession()
session.onStatusChanged.add(s => { /* Disconnected → create a new session */ })
session.start(cfg)                                      // returns CameraModule.Result; check it

// 4. Shoot (optional per-shot crop for the skin)
const o = new CameraModule.StreamConfigOverrides()
o.crop = Rect.create(...)                                // same [-1,1] y-up space
const frame = await session.capture(o)                  // CameraModule.Frame
const tex = frame.texture                               // Base64.encodeTextureAsync works right away

// Keep an image: the session REUSES one Texture, so the next capture overwrites it.
// Encode to base64 immediately. For on-screen thumbnails, copy it on the next UpdateEvent with
// ProceduralTextureProvider.createFromTexture(tex). That throws if called inside onNewFrame or
// right after capture() resolves.
```
Gotchas from the type docs:
- The camera service ends a capture session after **60 s without a capture** and reports `Disconnected`.
  The guide can take longer than that, so re-create the session on `Disconnected`, or fire a throwaway
  capture every 45 s while the guide is open.
- Only **one started capture session per Lens**.
- Crop space is [-1, 1] with y up, using `Rect.create(left, right, bottom, top)`. Keep the crop's pixel
  aspect equal to the output aspect; `centredSquareCrop()` in `BendRealityTypes.ts` does that.
- The older `CameraModule.createCameraRequest()` / `requestCamera()` live texture still exists. Use it only
  if we want a live viewfinder quad.

Reference sample: Snap's Specs **Crop** sample (hand-framed crop of the camera feed).

## Guided shape capture: design
1. **Anchor.** The user looks at the object and pinches. A World Query hit test from the IK targeting ray
   gives `anchorWorldPos` (the object's base). Fallback: the hit from head-forward.
2. **Ring.** Spawn the `CaptureRing` prefab at the anchor: a flat ring of radius about 60 cm with 4
   `ViewMarker`s. Front (0°) is the user's current bearing to the object at the moment of the pinch. Then left
   at +90°, back at 180° and right at 270° (`VIEW_BEARING_DEG`).
3. **Bearing.** Each frame: `b = atan2(head.x - anchor.x, head.z - anchor.z)` relative to the front bearing.
   The marker within ±`viewWindowDeg` lights up.
4. **Centring check.** The object counts as centred when `dot(normalize(anchor - head), headForward) > 0.9`.
5. **Auto capture.** Marker active + centred + head steady for 400 ms → `capture()` → encode →
   `onViewCaptured`. The marker ticks off and a thumbnail appears.
6. **Done.** Fire `onComplete(views)` after all 4, or when the user presses **Done** with ≥ 1 view.

The camera is offset from the eyes, so the centre of the image isn't exactly the gaze point. A 70% centre
crop hides this. Refine with `deviceInfoSystem.getTrackingCameraForId(...).project()` only if needed.

## Skin capture: design
- Show the `SkinCropFrame` prefab (rounded square outline) about 50 cm ahead, head-locked with lazy follow.
  It shows roughly the area the default `skinCropHeightFrac` (40%) crop will grab.
- Stretch goal: pinch-drag a corner to resize it, and map the frame's size to the crop fraction.
- On pinch: `capture()` with a per-shot crop, then show the result on a quad with **Use** / **Retake**.
- The output is used both by the instant triplanar preview (texture) and by the provider (base64).
- **Crop tight to the pattern.** In the Meshy tests, a tight crop of the pattern carried it onto the shape, and the
  same photo uncropped only passed on its colours. A small default crop with the pattern filling the frame works best.

## Hand-offs to generation
- **Shape (Liam):** fire `onComplete(views)` **as soon as the 4th view is taken**. AppController calls
  `GenerationService.startShape(views)` straight away, so Meshy starts on the shape while the user captures the skin.
  Fill in `base64Jpeg` on every view. Order: front, left, back, right.
- **Skin (Julia):** fire `onComplete(skin)` when the user presses **Use**. AppController calls
  `GenerationService.submitSkin(skin)`. Generation is already running at that point, so the skin step never waits for it.
  **`skin.texture` must be the cropped square**: it is encoded as PNG and sent, and `base64Jpeg` is ignored. Meshy's
  retexture rejects the Lens's JPEGs as "invalid input".
- Both hand-offs log one tagged line (`[BR] views → generation (4)`, `[BR] skin → generation`). See
  [INTEGRATION §3](../INTEGRATION.md#3-the-plug-points).
- Only one capture session can run per Lens. Liam's session and Julia's must not both be started: hand the camera over
  (stop, then start), or share one still-capture helper.

## Editor mock
`useMock` input (default: `global.deviceInfoSystem.isEditor()`): `capture()` returns textures from
`@input testPhotos: Texture[]` in order. Put 4 shape photos and 1 skin photo in
`Assets/BendReality/Textures/TestPhotos/` (take them with a phone, square, about 1024 px).

## Done when
- [ ] On device, 4 views are captured by walking around the object, and the thumbnails look centred.
- [ ] The skin crop matches what was inside the frame.
- [ ] Each shape view's base64 JPEG is under about 400 KB (lower `stillOutputPx` if not). The skin PNG is larger
  (about 1 MB at 740×494), which is fine.
