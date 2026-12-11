# Architecture

v0.3, 10 Dec night: the game loop. **Scan a shape → catch 2 textures → splice → Geiger hunt → rift → emerge →
payoff.** The v0.2 modules (GenerationService, ModelLoader, WallFinder, WallPlacer, HapticsLink) are not in the film
build. The product flow is in [SPEC §3](SPEC.md#3-the-core-loop). Merging and the portal/payoff plug-ins are in
[INTEGRATION.md](INTEGRATION.md#10-0900-plug-ins-portal-and-payoff).

State in the tables below: ✅ exists (on `staging` or in tonight's working copy) · 🟨 being built now · ⬜ to build
(tonight, or first thing at 09:00).

## 1. Module map

```
          ┌──────────────── AppController (Core) · the only writer of AppStage ─────────────────┐
          │  FlowHUD (title, strip, BREWING chip, splice view, Caught, Error) · DirectorPanel   │
          └──┬─────────────┬───────────────┬─────────────────┬───────────────┬────────────┬─────┘
             │             │               │                 │               │            │
    GuidedObjectScan    SkinGrab      MeshyUploadTest     GeigerCounter    portalSlot   payoffSlot
    4 stills, review    catch 2       (headless hooks)    GeigerTarget     PortalLite   TilePayoff
    RightCameraAim      textures      SnapCloudProvider   WallSeeker       or Sofya's   (or a
    CubeSizeHandle      SkinMixer     ─► fn `meshy`       (Signal, Hunt,   + Emerge     teammate's)
                        (splice)      ─► Meshy            LOCK → WallHit)
                                      SkinPreview (triplanar skin), or Liam's
                                      layered A + B skin (Scripts/Skin/, T11)
  ────────────────────────────────────────────────────────────────────────────────────────────────
  BRTheme (Scripts/UI/BRTheme.ts): colours, sizes, motion, copy and UIKit helpers for every stage
```

Rules:
- **AppController is the only writer of `AppStage`.** Modules expose methods and fire events. They never change stage.
- **Modules don't reference each other.** AppController wires them. Shared helpers are the exception: `ImageEncoder`,
  `RightCameraAim`, `SkinMixer`, `SkinPreview`, `BRTheme`.
- **Teammates' modules are never imported.** The portal and the payoff sit in duck-typed `ScriptComponent` slots on
  AppController, so their code can't break our compile ([INTEGRATION §10](INTEGRATION.md#10-0900-plug-ins-portal-and-payoff)).
- **One look.** Build every stage's UI from `Scripts/UI/BRTheme.ts`, like the scan panel; Harry cares a lot about this
  ([06](components/06_UI_UX.md#why-one-design-language)).
- **One stage, one module.** Each stage enables only its own module's SceneObject. Disabling a module stops its
  camera or hit-test session.

## 2. Data flow

```
GuidedObjectScan ─Brew it─► AppController.submitCapturedViews(views)   resolves true at once (fire-and-forget)
                              │ the scan stopped its camera at review; AppController disables BR_GuidedScan
                              ├─► MeshyUploadTest.submitCapturedViews ─► SnapCloudProvider ─► fn `meshy` {shape}
                              │     poll {status} every 3–6 s ─► GLB in `models/` ─► download ─► onShapeLoaded(obj, id)
                              └─► SkinGrab.begin()
SkinGrab   loop ─► pause ─► flash + click ─► still ─► square ─► onTextureCaptured({slot, texture})   ×2
           SPLICE pinch ─► end() releases the camera ─► onPairReady([A, B])
AppController ─► combineSkins(A, B) ─► hybrid: 512², seamless (mirrored 2×2), CPU-readable
Join, when the shape is loaded AND the hybrid exists (whichever comes last):
           applyPreviewSkin(model, hybrid, TriplanarSkinPreview, {tiling: 2}) on the still-disabled model
           (or Liam's layered skin with A and B, if it passed Gate 1: INTEGRATION §10)
           ─► Asset {generationId, model, sizeCm, skin, skinA, skinB, material, name} ─► onAssetReady ─► Signal
GeigerCounter + GeigerTarget + WallSeeker ─► onArrived(WallHit)
portalSlot.open(hit, asset, done) ─► done(anchor) ─► Emerge (unless portal.emerges)
payoffSlot.play(asset, hit, anchor, done) ─► done() ─► Caught
```

- **One texture is the currency.** The hybrid shows on the BREWING chip, the object's skin, the rift, the wall tiles
  and the Caught card. A and B travel with it (`Asset.skinA`, `skinB`) for layered or animated skins.
- **Brewing time.** Expect about 45–70 s from Brew it to a skinned shape. Measured only from a laptop (about 65 s end
  to end); never timed on Specs. The texture catch is there to fill that wait.
- **Interim wiring tonight, until AppController lands.** `MeshyUploadTest.skinGrab` starts the catch
  (`SkinGrab.begin()`) once the photos are handed over, and `SkinGrab.generator` mixes the pair and sends it back with
  `MeshyUploadTest.setSkin(hybrid)`.

## 3. State machine (`AppStage`)

```
Title ─Start─► ScanShape ─Brew it─► Catch ─SPLICE─► Splice ─┬─ shape loaded ──────────────────► Signal ─1.5 s─► Hunt
                (shape starts brewing in the background)     └─ not yet ─► Brewing ─shape loaded─┘                │
                                                                                                LOCK, Open here or
                                                                                                Director "Open rift here"
Caught ◄─done() or 6 s─ Payoff ◄─grab or 3 s─ Emerge ◄─done(anchor)─ Portal ◄──────────────────────────────────┘
  ├─Again─► Catch (same shape, no credits)            any ─failure or 90 s brew─► Error ─Retry / Use a spare─► …
  ├─Done─► Title
  └─long-press Again─► ScanShape (off camera)
```

| Stage | Module enabled | Leaves when → next |
|---|---|---|
| `Title` | FlowHUD (title card) | Start pinched → `ScanShape` |
| `ScanShape` | `BR_GuidedScan` | Brew it calls `submitCapturedViews` → generation starts, not awaited → `Catch` |
| `Catch` | `BR_SkinGrab` (`begin()`) | SPLICE pinch → `onPairReady` → `skinGrab.end()` → `Splice` |
| `Splice` | FlowHUD (splice view) | `combineSkins` returns → `Signal` if the shape is loaded, else `Brewing` |
| `Brewing` | FlowHUD (BREWING chip) | `onShapeLoaded` → join → `Signal`. 90 s → `Error` |
| `Signal` | `BR_Geiger` (alarm) | 1.5 s → `Hunt` |
| `Hunt` | `BR_Geiger` (counter, target, wall seeker) | `onArrived(WallHit)` on LOCK, the Open-here chip (after 8 s standing still) or Director → `Portal` |
| `Portal` | `portalSlot` (PortalLite or Sofya's) | `done(anchor)` → `Emerge` |
| `Emerge` | `Emerge.ts`, skipped if `portal.emerges` | grab (`onManipulationStart`) or 3 s → `Payoff` |
| `Payoff` | `payoffSlot` (TilePayoff, or a teammate's after Gate 1) | `done()` or 6 s → `Caught` |
| `Caught` | FlowHUD (Caught card) | Again → `Catch` (re-uses the cached shape, `skinGrab.clear()`). Done → `Title`. Long-press Again → `ScanShape` (off camera) |
| `Error` | FlowHUD (Error card) | Retry repeats the step. Use a spare loads `reuseGenerationId` (no credits) or the bundled GLB, plus `testSkins` |

- **Error triggers:** a generator failure (`onFailed`), a 90 s brew timeout, a SkinGrab camera error, or "Couldn't
  fit a square" twice.
- **Director buttons call the same entry points** as the real flow. There are no special-case paths.
- **One `[BR] <stage> …` log line per hand-off**, for the smoke test ([INTEGRATION §8](INTEGRATION.md#8-smoke-test-after-every-merge-to-staging)).
- The v0.2 values (`Idle`, `CaptureShape`, `CaptureSkin`, `Uploading`, `Generating`, `Ready`, `FindWall`, `Placing`,
  `Placed`) stay in the enum so nothing breaks, but the game loop doesn't use them. `Error` is shared.

## 4. Public API per module

| Module | Owner | File | State | Public surface |
|---|---|---|---|---|
| AppController | Harry + Claude | `Scripts/Core/AppController.ts` | ⬜ tonight | `stage`, `onStageChanged: PublicApi<AppStage>`, `onAssetReady: PublicApi<Asset>`. Implements the scan's `PhotoReceiver`: `hasUploadCredentials()`, `submitCapturedViews(views, sample?)` (resolves `true` at once). Inputs: `guidedScan`, `generator`, `skinGrab`, `geiger`, `geigerTarget`, `wallSeeker`, `hud`, `skinMaterial`, `portalSlot?`, `payoffSlot?`, `demoMode`, `demoGenerationId`, `demoGlb?`, `spareSwatches` (2) |
| FlowHUD | Claude | `Scripts/UI/FlowHUD.ts` | ⬜ tonight | `say(tag, line)`, the only place stage copy is shown (text from `BR_COPY`). Title card, instruction strip, BREWING chip, splice view, Caught card, Error card |
| DirectorPanel | Claude | `Scripts/Game/DirectorPanel.ts` | ⬜ tonight | Opens on a 2 s long-pinch on the wordmark, never in frame. Register wall · Cached shape · Test textures · Pin seed · Force signal · Open rift here · Replay payoff · Reset |
| Theme | Claude | `Scripts/UI/BRTheme.ts` | ✅ | `BR_COLOUR` (ink, fog, lime, ice, iceCore, magenta, amber, white, glass), `BR_SIZE`, `BR_RENDER_ORDER`, `BR_MOTION`, `BR_COPY`, `brHeadPose()`, `brLayout()`, `brSlot()`, `brText()`, `brButton()`, `BRLazyFollow` |
| GuidedObjectScan | Harry + Liam | `Scripts/Capture/GuidedObjectScan.ts` (+ `CubeSizeHandle`, `GuidedScanViewfinder`, `GuidedScanPipe`) | ✅ frozen for the film | Turn/walk modes, 4 countdown stills, review, Generate (Brew it). Hands off through `PhotoReceiver.submitCapturedViews(views, sample)`. Stops its camera at review (`stopCamera`). ⬜ `setReceiver(target, name)`, checked first in `receiver()`, plus copy edits |
| RightCameraAim | Harry + Claude | `Scripts/Capture/RightCameraAim.ts` | ✅ | Aims the scan crop at the cube. `toStillUv(points, head)` maps world points into the still (0–1, top-left), used by SkinGrab's loop crop |
| SkinGrab | Claude (port of Julia's TextureGrab; Julia co-author) | `Scripts/SkinCapture/SkinGrab.ts`, `Prefabs/Skin Grab.prefab` (to build, T4) | 🟨 porting | `begin()`, `end()`, `onTextureCaptured: PublicApi<GrabbedSkin>`, `onPairReady: PublicApi<Texture[]>`, `getSlots()`, `clear()`, `grabCentre()`, `isActive`. Inputs `requiredCount` (2), `outputSize` (256), `testSkins`. Details: [01_Capture.md](components/01_Capture.md#skin-capture-design) |
| SkinMixer | Claude | `Scripts/SkinCapture/SkinMixer.ts` | ✅ | `combineSkins(a, b, pattern?: MixPattern, size = 512): Texture`. `MixPattern` is `"checker"`, `"stripes"` or `"blobs"` (random if omitted) |
| MeshyUploadTest (generation) | Harry | `Scripts/Generation/MeshyUploadTest.ts` | ✅, hooks ⬜ | Exists: `hasUploadCredentials()`, `submitCapturedViews(views, sample)`, `setSkin(tex)`, `reuseGenerationId`. ⬜ `onShapeLoaded(cb: (obj: SceneObject, generationId: string) => void)`, `onFailed(cb: (msg: string) => void)`, `detachModel()` (so the next load can't destroy a handed-off model), `headless` (no spin, test panel hidden) |
| SnapCloudProvider | Harry | `Scripts/Generation/SnapCloudProvider.ts` | ✅ | `IGenerationProvider` through the Snap Cloud function `meshy` (`shape`, `status`). The Meshy AI reskin stays off in the film |
| SkinPreview | Harry | `Scripts/Download/SkinPreview.ts` | ✅ | `applyPreviewSkin(root, skinTex, material, {tiling?, blendSharpness?})`: clones the triplanar material onto every mesh |
| GeigerCounter | Claude | `Scripts/Hunt/GeigerCounter.ts`, with `DosimeterUI.ts` (the dial) and `HuntMath.ts` (yaw and distance helpers) | 🟨 started 22:45 | `startSignal(target?)`, `stop()`, `openHere()`, `onLock: PublicApi<WallHit>`, `onArrived: PublicApi<WallHit>`. Generated clicks on a LowLatency audio pool, text dosimeter + chevrons. Inputs `sigmaDeg` 50, `rMaxFar` 10, `rMaxNear` 30, `lockCm` 220, `hapticMirror` (any script with `setLevel(0..3)`); Preview `debugFakeWallCm` (280), `simYawDeg`, `simDistanceCm`, `simulateReady`. Values may still move |
| GeigerTarget | Claude | `Scripts/Hunt/GeigerTarget.ts` | 🟨 | `registerFromGaze()` (Director Register wall). With no wall registered: a bearing ±150° from the gaze, snapped to a live wall hit |
| WallSeeker | Claude | `Scripts/Hunt/WallSeeker.ts` | 🟨 | 3 World Query rays (gaze, ±12°) every 150 ms, 450 cm, median of 3. Produces the `WallHit`. Preview: `debugFakeWallCm` (−1 = off; GeigerCounter sets the fake wall) |
| Portal | Sofya, or Claude's PortalLite | `portalSlot`: Sofya's `Scripts/Portal/` + `Prefabs/Portal.prefab`, or `Scripts/Hunt/PortalLite.ts` | Sofya: unpushed. PortalLite ⬜ | `PortalModule`: `open(hit, asset, done)`, `close()`, `emerges?`. Sofya's goes in only if it passes Gate 1 (09:50) |
| Emerge | Claude | `Scripts/Hunt/Emerge.ts` | ⬜ | Tween out of the wall along its normal. Skipped when `portal.emerges` is true |
| Payoff | Claude's TilePayoff, or a teammate's after Gate 1 | `payoffSlot`: `Scripts/Hunt/TilePayoff.ts` | ⬜ T10 | `PayoffModule`: `play(asset, hit, anchor, done)`, `stop()` |
| Liam's skin | Claude, from Liam's [handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md) | `Scripts/Skin/TilePixels.ts` ✅ (ported 23:02), `SeamlessTile.ts` ⬜, the layered material `Materials/SkinLayers` 🟨 | 🟨 T11 | A and B on the model, each scrolling its own way. AppController applies it at the asset-ready join ([INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md)) |
| HapticMirror (optional) | Roland | adapter `@input` on GeigerCounter | ⬜ 10:15 go/no-go | `setLevel(0–3)`, mirrored to the AtomS3R by Wi-Fi GET on a phone hotspot, at most every 0.8 s. No BLE. Off by default |

Types (`WallHit`, `Asset`, `PortalModule`, `PayoffModule`, `AppStage`) live in `Scripts/Core/BendRealityTypes.ts` ✅.
Events use Interaction Kit's helper, `import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"`. Keep the
`Event` private, expose `event.publicApi()`, and fire it with `event.invoke(arg)`.

**Cut until after the film:** extracting `GenerationService` / `ModelLoader` / `ModelResult` out of `MeshyUploadTest`
(the hooks above are enough), BLE, and the wall placer.

## 5. Camera and sessions: one at a time

- **One started `CaptureSession` per Lens.** The scan and the catch never run their cameras together.
- **The scan stops its session at review** (`stopCamera`), before `SkinGrab.begin()`. AppController then disables
  `BR_GuidedScan`.
- **SkinGrab starts its session lazily in `begin()`** (never on Lens start), and stops it in `end()` and on destroy.
  A refused start logs `[SkinGrab] Camera refused: …` and retries with the next loop.
- **Each stage enables only its module.** The World Query hit-test session runs only during `Hunt` (and Director
  Register wall).
- Camera sessions start from `OnStartEvent` or later, never in `onAwake`. An idle session closes after 60 s without a
  capture, so it's re-created when needed.

## 6. Scene layout

Top-level `BR_` roots, below `Camera Object` and `InteractionKit`. **Only Harry edits `Scene.scene`.** Most UI is built
at runtime, so the scene stays small.

```
BR_AppController     AppController + FlowHUD + DirectorPanel (their UI is built at runtime)        ⬜ Harry + Claude
BR_GuidedScan        Guided Object Scan prefab                                                    ✅ Harry + Liam
BR_SkinGrab          Skin Grab prefab: minimal, built by Claude through the MCP; UI from BRTheme   ⬜ Claude (T4)
BR_TripoTestPanel    MeshyUploadTest + TripoTestPanelUI, headless in the film                      ✅ Harry
BR_ModelRoot         parent of the loaded shape, disabled until the portal shows it               ⬜
BR_Geiger            GeigerCounter + GeigerTarget + WallSeeker, disabled until Signal             🟨 Claude
Portal               instance of Sofya's Prefabs/Portal.prefab, only after Gate 1                 ⬜ Harry adds it
Payoff_<Name>        instance of a teammate's payoff prefab, only after Gate 1 (none expected)    ⬜ Harry adds it
```

- **Disabled in the film build:** `CompassTrackerRoot`, `CompassMarkerTracking`, `Specs BLE Test Sender`, and the test
  panel's visuals. `AiPreviewAgent Handler` is removed from `Scene.scene` before committing.
- **Assets:** `Materials/TriplanarSkinPreview` (object skin; never edit its `.graphShader`, duplicate it),
  `Materials/SkinGrab/` (ink stroke, card, crop texture), `Audio/SkinGrab/` (glitter, shutter click),
  `Audio/Geiger/` (`click_01`–`04`, `roar_loop`, `alarm`, `lock`, and the rift whoomp `portal_open`; ✅ uncommitted),
  `Materials/SkinLayers` (Liam's layered skin, 🟨), `Materials/Pipe Fresnel.mat`
  (rift rim), `Models/Pipe.glb` + `Textures/TestPhotos/brick.png` (the fake Asset for standalone tests), `Demo/`
  (⬜ banked hero GLB and its `generationId`, plus two spare swatches).
- **Modules used:** `InternetModule`, `RemoteMediaModule`, `CameraModule`, `WorldQueryModule`, all through `require`.
  No BLE in the film build.

## 7. Editor and device matrix

| Module | Lens Studio Preview | Specs |
|---|---|---|
| Guided scan | `previewDemo` + the `dog_*` test photos; the crop aim only logs | ✓ tested 10 Dec |
| SkinGrab | stills cut from `testSkins` (slot n = test skin n), else a simulated feed; `grabCentre()` | first run tonight or 09:10; Julia + Claude tune the loop crop |
| SkinMixer | ✓ | not yet timed: pass `size` 256 if it's slow |
| Generation (Snap Cloud → GLB → triplanar skin) | ✓. Sample photos show `reuseGenerationId`'s stored shape, no credits | never run on Specs: first run tonight or 09:10, Gate 0 at 09:30 |
| Geiger audio + dosimeter | ✓ with `simYawDeg`, `simDistanceCm`, `simulateReady` | ✓ (LowLatency audio); walk tests 09:50–10:15 |
| GeigerTarget, WallSeeker (World Query) | `debugFakeWallCm` puts a fake wall on the target bearing | ✓, about 4–4.5 m range at 5 Hz, nothing outside the camera's view |
| Portal, Emerge, payoff | ✓ through Director Open rift here / Replay payoff | ✓, bright and unlit only (black is see-through) |
| Director panel | ✓ | ✓ |
| Atom wrist buzz (HapticMirror) | ✗ | Wi-Fi on a 2.4 GHz phone hotspot, only after a 10:15 GO |

Each module checks `global.deviceInfoSystem.isEditor()` (or a debug input) and switches to its mock. Demo mode plus the
Director run the whole loop in Preview with no credits.

## 8. Open questions

- **Pin seed.** `combineSkins` takes a `pattern` but no seed yet ([SPEC F3.6](SPEC.md#f3-splice-splice-skinmixer)). T7 adds a
  `seed` param; until then Director "Pin seed" can only pin the pattern.
- **Director after Title.** The 2 s long-pinch is on the wordmark, which only the Title card shows. S1 and S10–S12 need
  Open rift here and Replay payoff mid-flow and after Caught. Proposal for T7: the long-pinch also works on the
  instruction strip's step tag, in every stage.
- **Layered skin.** AppController applies Liam's layered skin at the asset-ready join: `skinMaterial` set to the layered
  material, `asset.skinA` / `skinB` into its two texture params (about 10 lines, Harry + Claude). Settle the param
  names when T11 lands.
- **Liam's Gateway edit.** His MD's optional AI edit needs a Remote Service Gateway install and an OpenAI token. Take
  only the local tile and the scrolling shader? Harry decides ([INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md)).
- **Who animates the splice.** The plan puts the SPLICE button in SkinGrab's library and the splice animation in
  FlowHUD's splice view. Settle which one draws the two cards before building the view.
- **Again.** Re-using the cached shape needs the loaded `GltfAsset` kept somewhere (a `MeshyUploadTest` hook or
  AppController). Not specified yet.
- **When `close()` and `stop()` are called** (Again, Reset, Error). Decide when AppController lands; until then both
  must be safe to call at any time.
