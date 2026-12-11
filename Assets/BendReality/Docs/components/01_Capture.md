# 01 Capture: the shape scan + the texture catch

Folders: `Scripts/Capture/` (shape scan: Harry + Liam, frozen, on `staging`) · `Scripts/SkinCapture/` (texture catch:
**SkinGrab**, ported by Claude from Julia's TextureGrab, Julia co-author; tuning branch `julia/skin-grab-tune`) ·
Spec: F1, F2

## Goal
Get 1–4 clean, object-centred square photos of the **shape object**, and **catch two textures** from real surfaces to
splice into one skin. Shape views: a `Texture` plus base64 JPEG. Textures: two 256² CPU-readable squares; the spliced
hybrid is 512².

## Files
| File | Responsibility |
|---|---|
| `GuidedObjectScan.ts` | The shape scan: upright guide cube, turn and walk modes, 4 countdown stills, review grid, Generate (Brew it). Owns its CaptureSession (`openCamera()` / `stopCamera()`) |
| `RightCameraAim.ts` | Aims each crop through the colour camera's calibration (7.1 cm right of centre). `toStillUv(points, head)` maps world points into the still for SkinGrab's loop crop |
| `CubeSizeHandle.ts` | Walk mode's pinch-and-drag knob that resizes the cube |
| `GuidedScanViewfinder.ts`, `GuidedScanPipe.ts` | The guide cube's wireframe and the scan's pipe graphics |
| `ImageEncoder.ts` | `Base64.encodeTextureAsync` wrapped in a Promise: JPEG for the shape views, PNG for the skin |
| `SkinCapture/SkinGrab.ts` | The texture catch: draw a loop, pause, flash, still, square cut, 2 slots, SPLICE (port of Julia's TextureGrab) |
| `SkinCapture/SkinMixer.ts` | `combineSkins(a, b)`: the two catches → one seamless 512² hybrid |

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

## Shape scan
Built, device-tested on 10 Dec and frozen for the film. The design is [SPEC F1](../SPEC.md#f1-shape-scan-scanshape); the
code is `GuidedObjectScan.ts`. Each crop is aimed through `RightCameraAim`, not centred.

## Skin capture: design
**SkinGrab** (`Scripts/SkinCapture/SkinGrab.ts`, 🟨 porting now) is the texture catch, ported by Claude from Julia's
TextureGrab (`CameraCapturePrototype`, PR #6). Julia is co-author. PR #6 is ported, not merged: it gets a comment and
goes to draft. Her ink ribbon, glitter draw sound, largest-inscribed-square cut, swatch flight and library stay as she
made them. Julia + Claude tune it on device at 09:10.

**Target (T4, ⬜):** a minimal `Prefabs/Skin Grab.prefab` built by Claude through the Lens Studio MCP, its UI rebuilt at
runtime from `Scripts/UI/BRTheme.ts` so it matches the scan panel, and its lines from `BR_COPY` (`catch1`, `catch2`,
`lowerHand`, `catchFail`, `splicePrompt`). **Today** SkinGrab doesn't import BRTheme yet: it still needs prefab parts
(`cropTexture`, `cardRoot`, `cardVisual`, `strokeVisual`, `folderButton`, `libraryRoot`), hard-codes its hints, and its
button says Combine.

### What the wearer does
| # | Wearer | SkinGrab |
|---|---|---|
| 1 | Pinches, draws a loop round a texture, lets go | Ice ink ribbon; the glitter sound rises with pen speed. The loop closes and dries. Hint: "Lower your hand…" |
| 2 | Lowers the drawing hand | **Pause:** at least `captureDelaySec` (0.5 s), then until no hand point (index tip, thumb tip, middle knuckle, wrist) is inside the loop as the camera sees it, at most `captureMaxWaitSec` (1.5 s). Then the loop **flashes** white, the **shutter clicks** and the still is taken. The arm is not in the photo |
| 3 | Watches | The largest square inside the loop is cut, shrunk to `outputSize` (256) and flies from where it was cut into its slot. It saves by itself (`autoSave`) → `onTextureCaptured({slot, texture})` |
| 4 | Catches a second texture | Slot 2 fills (**2 slots**, not 4) and the tiles open by themselves |
| 5 | Taps a tile (optional) | Re-catches that slot |
| 6 | Pinches **SPLICE** | The accept. `end()` releases the camera, then `onPairReady([A, B])`. AppController makes the hybrid with `combineSkins(A, B)` and keeps A and B as `Asset.skinA` / `skinB` for layered skins |

### API
| Member | What it does |
|---|---|
| `begin()` | Shows the hint and slots, arms pinch-to-draw, starts the still camera. Call only while no other CaptureSession runs |
| `end()` | Hides everything, ignores pinches, stops the CaptureSession. The slots are kept |
| `onTextureCaptured: PublicApi<GrabbedSkin>` | `{slot, texture}` each time a square lands: a new catch or a re-catch |
| `onPairReady: PublicApi<Texture[]>` | On SPLICE: the `requiredCount` textures in slot order. SkinGrab has already ended |
| `getSlots(): (Texture \| null)[]` | The slots in order; `null` = empty |
| `clear()` | Empties the slots for a new round (Again) |
| `grabCentre()` | Grabs a square from the middle of the view without drawing (a circle on the gaze stands in for the loop). Preview and filming fallback. Begins first if needed |
| `isActive` | True between `begin()` and `end()` |
| `requiredCount` | Slots per round: 2 |
| `outputSize` | Side of a saved square: 256 px (Julia's was 100) |
| `testSkins` | Preview: slot n is cut from test skin n instead of the simulated camera feed |
| `captureDelaySec`, `captureMaxWaitSec` | The pause before the shutter: 0.5 s and 1.5 s |
| `maxStillSide` | Longest side of the still: 1344 (1344×1008) |
| `generator` | Interim, until AppController: SPLICE mixes the pair and calls `MeshyUploadTest.setSkin(hybrid)` |

Each saved square is an `outputSize`² RGBA8 `ProceduralTexture`, CPU-readable. If the pixel readback fails, it logs
`[SkinGrab] Could not read pixels` and keeps the GPU crop. SkinMixer reads either.

### Splice: SkinMixer
`combineSkins(a, b, pattern?, size = 512): Texture` in `Scripts/SkinCapture/SkinMixer.ts` (✅). It masks A against B in
one tile (`"checker"`, `"stripes"` or `"blobs"`, random if omitted), then mirrors the tile 2×2, so it repeats with no
seams. The output is 512² and CPU-readable, ready for `applyPreviewSkin(model, hybrid, TriplanarSkinPreview,
{tiling: 2})`, wall tiling and the rift. Call it from an UpdateEvent or a button callback, never from a camera frame
callback.

### Camera
- **One CaptureSession per Lens.** The scan stops its session at review, and AppController disables `BR_GuidedScan`
  before `SkinGrab.begin()`.
- SkinGrab starts its session in `begin()` (never on Lens start) and stops it in `end()` and on destroy. A refused
  start logs `[SkinGrab] Camera refused: …` and retries with the next loop.
- **The loop crop is aimed** with `RightCameraAim.toStillUv(points, head)`, the scan crop's calibration. The colour
  camera sits 7.1 cm right of centre, so a crop taken from the eyes' view would land to one side.
- Preview has no camera stills: SkinGrab cuts from `testSkins`, else from a simulated feed.

### Fallbacks for filming
- Director **Test textures** fills both slots from bundled PNGs (`testSkins`). The splice still runs live.
- If the loop crop is off on device: `grabCentre()`, or catch large flat textures from about 60 cm.
- **Catch bright, high-contrast textures.** Specs' display is additive, so dark textures look faint.

## Hand-offs to generation
- **Shape:** Brew it (after review) → `PhotoReceiver.submitCapturedViews(views, sample)` on AppController (through
  `GuidedObjectScan.setReceiver`, to build: T5b). It resolves `true` at once; generation runs during Catch
  ([ARCHITECTURE §2](../ARCHITECTURE.md#2-data-flow)). Each view carries `base64Jpeg`; order front, left, back, right.
- **Textures (SkinGrab):** `onPairReady([A, B])` on SPLICE → AppController → `combineSkins(A, B)`. Nothing is sent to
  Meshy: the hybrid goes on the shape on device, through the triplanar material. Meshy's AI reskin stays off in the
  film. See [Skin capture: design](#skin-capture-design).
- Each hand-off logs one tagged `[BR] …` line. See [INTEGRATION §3](../INTEGRATION.md#3-the-plug-points).
- Only one capture session can run per Lens: the scan's stops at review, before SkinGrab begins (see Camera above).

## Editor mock
- Scan: `previewDemo` plus `Textures/TestPhotos/dog_front/left/back/right.jpg`.
- SkinGrab: `testSkins` (slot n is cut from test skin n, e.g. `brick.png`), else a simulated feed; or `grabCentre()`.

## Done when
- [x] On device, 4 views are captured and the thumbnails look centred (P8, P9, 10 Dec).
- [ ] On device, 2 catches on the film textures match what was circled, and the arm is not in either.
- [ ] Scan → catch logs no `Camera refused`, `Camera start returned` or `Photo missed`.
- [ ] Each shape view's base64 JPEG is under about 400 KB (lower `stillOutputPx` if not).
