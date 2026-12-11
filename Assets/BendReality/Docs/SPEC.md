# SPEC: Bend Reality

Status: **v0.3, 10 Dec night, the texture-catching game loop.** Replaces v0.2 (photo skin, wall finder, BLE haptics).
Platform: Snap Specs (Lens Studio 5.x, TypeScript). Deliverable: a film, shot on Fri 11 Dec from 11:00.
Tonight's tasks, the gates and the shot list: [DAY2_PLAN.md](DAY2_PLAN.md). Board: [TASKS.md](TASKS.md).

## 1. Pitch
**BEND REALITY. Catch two textures. Splice them. Follow the ticks.**

Bend Reality turns Snap Specs into a field kit for stealing textures from the real world. You scan any object, and
while its 3D shape brews in the cloud, you draw glowing loops in the air to cut two textures out of the room and
splice them into one impossible skin. When the shape is ready a Geiger counter goes off: turn until it screams, walk
until it roars, and a rift tears open in the wall. Your object pushes out of it wearing the spliced skin, and then
reality bends: the skin spreads across the wall. Everything is live on the headset: real scans, real textures, real walls.

## 2. Users and context
The user who matters tomorrow is the **camera**. We are making a film, not running a live booth.

| Who / what | Detail |
|---|---|
| Wearer | Harry. One Specs wearer; a phone shoots third person |
| Crew on the shoot | [DAY2_PLAN, Roles on set](DAY2_PLAN.md#roles-on-set) |
| Location | A textured, matte, evenly lit hero wall with 4–6 m of clear approach; two bright texture spots nearby; a table for the hero object; quiet. Start mark 4–6 m back, facing about 150° away from the wall |
| Hero object | Matte, strong silhouette: a trainer or a toy dinosaur. Scanned for real so its generationId can be banked as "Cached shape" |
| Props | Vivid, high-contrast textures: leopard print, neon, bold stripes, a leafy plant, fruit, bubble wrap |
| Network | Venue Wi-Fi or a phone hotspot. Meshy caps: 30 jobs an hour, 60 a day |
| Takes | 60–90 s, money shots first on a cool device, USB-C between takes. Every beat can be filmed on its own through the Director panel (F10) |
| Times (Fri 11 Dec) | 09:00 stand-up · 09:30 Gate 0 (live pipeline on device) · 09:50 Gate 1 (teammates' modules) · 10:15 freeze, tag `film-1100` · 10:15–10:45 two rehearsals · 11:00 film |

## 3. The core loop
**SCAN** a shape → **CATCH** two textures while it brews → **SPLICE** them → **SIGNAL** → **HUNT** with a Geiger
counter → **RIFT** opens in the wall → the object **EMERGES** → **PAYOFF**: reality bends → **CAUGHT** → Again.

One texture is the currency the whole way through. The hybrid shows on the splice card, the brewing chip, the object's
skin, the rift, the wall tiles and the end card. **AppController** is the only writer of the stage.

| # | Stage (`AppStage`) | What the user does | What the system does | Powered by |
|---|---|---|---|---|
| 0 | none (Director, off camera) | From about 2.5 m, long-pinches the wordmark (2 s), looks at the hero wall, pinches **Register wall** | Stores the first vertical World Query hit as the Geiger target. Lime brackets and `WALL 01 · 2.4 m` flash on the wall | `GeigerTarget`, Director panel (Claude, to build) |
| 1 | `Title` | Pinches **Start** | Wordmark about 70 cm ahead, lazy follow, tagline, lime Start | AppController + FlowHUD (Claude, to build) |
| 2 | `ScanShape` | Boxes the object in the lime cube, takes 4 countdown shots, reviews, pinches **Brew it** | Sends the 4 photos to Snap Cloud → Meshy (shape only) without waiting. Stops the scan camera. The panel folds into a BREWING chip | `GuidedObjectScan`, `RightCameraAim`, `CubeSizeHandle` (exists, Harry + Liam). `MeshyUploadTest` → `SnapCloudProvider` (exists, Harry) |
| 3 | `Catch` (×2) | Pinches and draws a loop round a bright surface, releases, lowers the hand. Taps a tile to re-catch it, then pinches **SPLICE** | Waits until the arm is out of the loop, flashes, clicks, takes the still. The square inside the loop flies into slot 1, then slot 2 | `SkinGrab` (Julia's TextureGrab, Claude porting now) |
| 4 | `Splice` | Watches (the SPLICE pinch ended Catch) | Mixes A and B into one seamless 512² hybrid and keeps A and B. Flash, magenta shockwave, `SPLICED: A × B` card, which flies into the chip | `SkinMixer` (done), FlowHUD |
| 5 | `Brewing` (only if the shape isn't back) | Waits | Chip shows `BREWING 0:42`. After 90 s: Error card | Snap Cloud + Meshy (exists); load hooks (to build) |
| 6 | `Signal` | Stops and listens | Once the shape is loaded **and** the splice exists: skins the hidden shape, builds the `Asset`. 1.2 s alarm, the dosimeter unfolds | `GeigerCounter` (Claude, in progress) |
| 7 | `Hunt` | Turns till it screams, then walks to the wall and stops about 1.7 m away | Clicks speed up with heading, then with distance. LOCK → `WallHit` | `GeigerCounter`, `GeigerTarget`, `WallSeeker` (Claude) |
| 8 | `Portal` | Stands still | UI hides, 250 ms of silence, a bright rift of the hybrid opens on the wall | Sofya's portal if it passes Gate 1, else `PortalLite` |
| 9 | `Emerge` | Watches; (Should) pinches the object and pulls it close | The shape pushes out of the rift wearing the hybrid skin (or Liam's layered A + B skin, if it passes Gate 1), settles and bobs | `Emerge.ts`, unless the portal emerges it itself |
| 10 | `Payoff` | Steps back and watches | The hybrid spreads across the wall in tiles (≤ 6 s) | `TilePayoff`. Liam's MD is a skin, not a payoff; a teammate payoff only if it passes Gate 1 |
| 11 | `Caught` | Pinches **Again** or **Done** | Card: A + B = hybrid, name, "Reality: bent." Again keeps the shape and goes back to Catch: no new brew, no credits. Done goes back to `Title` | AppController + FlowHUD |
| E | `Error` (from any stage) | Pinches **Retry** or **Use a spare** | One card, amber icon. A spare is the banked shape plus the spare swatches | AppController |

The old values (`Idle`, `CaptureShape` … `Placed`) stay in the enum so existing code compiles. The loop uses only the
values above.

## 4. Functional requirements

### The contract
`Scripts/Core/BendRealityTypes.ts` (compiles on 10 Dec), quoted word for word in
[INTEGRATION §10](INTEGRATION.md#the-contract), the one copy. Change it additively only, on `staging`, and tell the team.
- `AppStage` adds `Title`, `ScanShape`, `Catch`, `Splice`, `Brewing`, `Signal`, `Hunt`, `Portal`, `Emerge`, `Payoff`,
  `Caught`. The old values stay.
- `WallHit`: `position`, `normal` (out of the wall, toward the wearer), `distanceCm`.
- `Asset`: `generationId`, `model` (disabled, about 35 cm, centred on its base), `sizeCm`, `skin` (the 512² hybrid),
  `skinA` and `skinB` (the 256² catches), `material` (the triplanar clone on the model), `name`.
- `PortalModule`: `open(hit, asset, done(anchor))`, `close()`, `emerges?`.
- `PayoffModule`: `play(asset, hit, anchor, done)`, `stop()`. At most 6 s and 16 clones.

### F1 Shape scan (`ScanShape`)
- F1.1 Capture **4 views** in this order: front, left, back, right (`VIEW_ORDER`).
- F1.2 Stills come from `CameraModule.createCaptureSession()` (the SPECS JPEG still stream), square output of at most
  768 px (`GuidedObjectScan.openCamera`).
- F1.3 Guided by the upright lime guide cube. Turn mode (object on a table, countdown shots) is the film mode; walk
  mode stays available. A review grid follows the 4th shot.
- F1.4 Each view is a square crop by the camera's per-shot `crop`, **aimed**, not centred. The colour camera sits
  7.1 cm right of the device centre, so `Capture/RightCameraAim.ts` projects the guide cube through the camera's
  calibration (`DeviceCamera`) at the object's depth (WorldQuery depth rays) and crops the cube plus `framing` (1.2×).
  The cube stays centred on the wearer's gaze: the crop, not the cube, makes up for the camera offset. It turns with the
  head but never pitches or rolls, and the scan panel hangs just under it, inside the display's ~32° height.
- F1.5 Walk mode's cube stands on the surface under the object, and a knob on its top corner resizes it (pinch and
  drag). Whatever is in the cube is in the photo.
- F1.6 The user can retake any single view from the review grid.
- F1.7 **Brew it** hands the views to AppController (`GuidedObjectScan.setReceiver`, to build: T5b) and does not wait for Meshy. The
  scan's CaptureSession is already stopped at review; AppController disables the scan before SkinGrab starts its camera.
- F1.8 The scan is frozen for the film: copy changes only (`BR_COPY.scan`, the **Brew it** label).

### F2 Texture catch (`Catch`): SkinGrab
`Scripts/SkinCapture/SkinGrab.ts`, ported from Julia's TextureGrab (PR #6). Julia is credited as co-author; PR #6 is
ported, not merged.
- F2.1 Pinch with one hand and draw a loop round a surface. Julia's ink ribbon (Ice) follows the pinch, and the glitter
  sound follows the pen speed. A pinch that starts on a button never draws.
- F2.2 **Pause, flash, click.** When the loop closes, the hint says "Lower your hand…". The shutter waits at least
  `captureDelaySec` (0.5 s), then until no hand point (index tip, thumb tip, middle knuckle, wrist) is inside the loop as
  the camera sees it, and at most `captureMaxWaitSec` (1.5 s). Then the loop flashes white, a shutter click plays and the
  still is taken. The drawing arm is not in the photo.
- F2.3 The largest square inside the loop is cut, shrunk to `outputSize` (256² RGBA8, CPU-readable) and **saved
  automatically** (`autoSave` on, no Save button). The swatch appears where it was cut, holds 0.45 s, then flies 0.35 s
  into its slot.
- F2.4 **2 slots** (`requiredCount` 2), not 4. Tap a tile to re-catch that slot. A loop too thin for a square shows
  "Couldn't fit a square. Draw a rounder loop."
- F2.5 Camera: `begin()` starts SkinGrab's own CaptureSession (never on Lens start); `end()` and destroy stop it. Stills
  are capped at 1344×1008 (`maxStillSide`). Never run it while the scan holds the camera.
- F2.6 Events: `onTextureCaptured` (`{slot, texture}`) per catch and `onPairReady` (`Texture[]`) on SPLICE.
- F2.7 Fallbacks: `grabCentre()` (a circle on the gaze stands in for a loop) and, in Preview or from the Director,
  `testSkins` (slot n from test skin n).
- F2.8 Its UI is rebuilt at runtime from `BRTheme` so it matches the scan panel. The prefab is minimal, built by Claude
  through the Lens Studio MCP.

### F3 Splice (`Splice`): SkinMixer
- F3.1 **SPLICE is a deliberate pinch** and it is the accept. It makes the hybrid **and** keeps both originals as
  `skinA` and `skinB` for layered skins. The slots are not wiped. Docs write SPLICE for the action; the button says
  "Splice" (sentence case; SkinGrab still says Combine).
- F3.2 `combineSkins(a, b, pattern?, size = 512)` in `Scripts/SkinCapture/SkinMixer.ts`: CPU, one-off. A mask
  (`checker`, `stripes` or `blobs`; random by default, with random scale and phase) mixes A and B inside one tile, and
  the tile is mirrored 2×2, so the 512² result tiles with no seams. Any `Texture` works as input (GPU textures are
  copied with `createFromTexture`). Call it from an UpdateEvent or a button, never from a camera frame callback.
- F3.3 Presentation: the two cards spiral together (0.6 s), a 120 ms white flash, a magenta shockwave, ≤ 3 glitch
  frames, then the hybrid card unfolds under `SPLICED: A × B`, holds 1.2 s for the camera and flies into the chip.
- F3.4 If the splice takes over 300 ms on Specs, drop `size` to 256.
- F3.5 Should: colour-word names from a 12-word hue table (`RUST × MOSS`); otherwise `No. 01 × No. 02`.
- F3.6 Should, not yet in `SkinMixer.ts`: a magenta seam, a brightness ×1.2 / saturation ×1.15 lift for the additive
  display, and a `seed` so the Director can pin the pattern for repeatable takes.

### F4 Generation (Snap Cloud + Meshy)
- F4.1 Provider interface `IGenerationProvider`. `SnapCloud` is the default (Meshy behind our `meshy` edge function);
  `Meshy` (direct) is for tests. Tripo is dropped. The `Demo` provider is cut: offline runs use `reuseGenerationId`
  (stored shape, no credits) or the bundled GLB in `Assets/BendReality/Demo/` (F10.3).
- F4.2 The loop asks for the **shape only**: multi-image → 3D, no texture, remeshed to 20k triangles. It starts on
  **Brew it** and runs during Catch and Splice. The Meshy AI retexture is off (`aiSkinUpgrade` off): the skin is our hybrid.
- F4.3 Poll every 3 s, backing off to 6 s. After 90 s in `Brewing`, show the Error card.
- F4.4 Shape GLB ≤ 2 MB (measured 0.73 MB) and ≤ 30k triangles.
- F4.5 The Meshy API key is never in the Lens or in git. It lives only as a Snap Cloud function secret; `meshyApiKey`
  stays empty in the scene.
- F4.6 Every generation is saved in Snap Cloud: input photos, GLB, and a `generations` row with sizes and timings. Meshy
  deletes its outputs after at most 3 days.
- F4.7 Preview and rehearsals use `reuseGenerationId` (no credits). The hero scan's generationId is banked as
  "Cached shape".
- F4.8 Hooks on `MeshyUploadTest` (to build): `onShapeLoaded(obj, generationId)`, `onFailed(msg)`, `detachModel()`, and a
  `headless` flag (no spin, test panel hidden). The full GenerationService / ModelLoader refactor waits until after the film.
- F4.9 Expected time from Brew it to the shape: about 45–70 s (estimated from laptop runs; never timed on Specs).

### F5 Model display and the Asset
- F5.1 Download the GLB from its Snap Cloud public URL (`RemoteMediaModule.loadResourceAsGltfAsset`), with a probe
  and 3 retries, then instantiate.
- F5.2 Normalise to about 35 cm (`TUNING.model.targetSizeCm`), centred on its base.
- F5.3 The model stays **disabled** under `BR_ModelRoot` until the rift. When the shape is loaded and the hybrid exists
  (whichever comes last), AppController calls `applyPreviewSkin(model, hybrid, TriplanarSkinPreview.mat, {tiling: 2})`.
- F5.4 AppController then builds the `Asset` (contract above), fires `onAssetReady` and enters `Signal`.
- F5.5 Should: **Again** re-instantiates the cached GltfAsset, so round two needs no Meshy call.

### F6 Geiger signal and hunt (`Signal`, `Hunt`)
The Geiger counter is built in the Lens: audio plus a dosimeter. Specs has no haptic motor; the sound and the dial
**are** the experience.
- F6.1 **Signal** fires once the shape is loaded **and** the splice exists: a 1.2 s alarm, then live ticking. `Hunt`
  starts after 1.5 s.
- F6.2 **Heading target rule.** The target is one world-space point in the DeviceTracking frame, never north or a
  compass.
  - Primary: Director **Register wall** casts a World Query ray along the gaze and stores the first vertical hit
    (`|normal.y| < 0.25`) as `{position, normal}`. Register from about 2.5 m, and again after every Lens launch.
  - Fallback (nothing registered): at Signal, the bearing is the flattened gaze yaw ± 150° (random side), with a
    provisional target 450 cm along it. A live vertical, user-facing hit ≤ 300 cm within ±20° of the bearing replaces it.
- F6.3 **Yaw error.** `g = flat(cam.getForwardPosition(100) − camPos)` via `WorldCameraFinder`. Don't use Interaction
  Kit's `forward()`: it is +Z, which points behind the gaze. `b = flat(target − head)`.
  `e_signed = atan2((g × b)·up, g·b)` in degrees (positive = target on the left). `e = |e_signed|`, low-passed with
  τ = 0.08 s. `d` = horizontal head-to-target distance in cm.
- F6.4 **Tick rate.**
  ```
  w(e)  = exp(−(e/50)²)
  p(d)  = clamp((600 − d)/400, 0, 1)
  r_max = 10 + 20·p(d) clicks/s,  r_min = 1 click/s
  rate  = r_min · (r_max/r_min)^w(e)
  ```

  | e | 0° | 15° | 30° | 45° | 60° | 90° | 180° |
  |---|---|---|---|---|---|---|---|
  | far (d ≥ 6 m), clicks/s | 10 | 8.2 | 5.0 | 2.8 | 1.7 | 1.1 | 1.0 |
  | near (d = 2 m), clicks/s | 30 | 22.4 | 10.7 | 4.5 | 2.2 | 1.1 | 1.0 |

  Clicks are Poisson: each UpdateEvent `acc += rate·dt`; when `acc ≥ T`, fire a click, `acc −= T`, and draw
  `T = clamp(−ln(1−U), 0.25, 2.2)`. At most 2 clicks per frame. The needle kick and the click fire from the same call.
  Inputs: `sigmaDeg` 50, `rMaxFar` 10, `rMaxNear` 30, `lockCm` 220.
- F6.5 **LOCK rule.** LOCK = `e ≤ 12°` **and** `d ≤ 220 cm` **and** a live vertical, user-facing World Query hit
  (`|n.y| < 0.25`, `n·g < −0.5`) ≤ 250 cm away and within 60 cm of the target, all held 0.6 s. Unlock on `e > 20°` or
  `d > 260 cm`. On LOCK: roar 1.0 s, 250 ms of silence, then `onArrived(WallHit)`.
- F6.6 `WallSeeker` casts 3 rays (gaze, ±12°) every 150 ms, 450 cm long, median of 3; a null is no hit. The rift pose is
  the live hit snapped to the stored point (60 cm radius). With no live hit, use the stored point and normal, with the
  height clamped to 10–45 cm below the head.
- F6.7 Fallbacks: an **Open it here** chip after 8 s standing still without LOCK (gaze hit, else a fake upright wall
  150 cm ahead), and Director **Open rift here**. Preview inputs on GeigerCounter: `debugFakeWallCm` (280, inside GeigerTarget's
  300 cm snap range), `simYawDeg`, `simDistanceCm`, `simulateReady`.
- F6.8 Audio, generated with `build-sfx` into `Audio/Geiger/` (in, uncommitted): `click_01`–`04`, `roar_loop`, `alarm`,
  `lock`, and the rift whoomp `portal_open`. Mono,
  44.1 kHz, peak −1 dBFS, non-spatial. A pool of 4 click voices plus 1 loop and 1 one-shot voice, all
  `Audio.PlaybackMode.LowLatency`, set in `OnStartEvent`. The glitter ducks 6 dB while the Geiger runs.
- F6.9 Dosimeter: lazy follow, 60 cm ahead, 18° below the gaze. Space Mono `CPM 0420`; status SEARCHING (Fog) →
  STRONG (Lime) → LOCK (Lime), SIGNAL in Amber; lime chevrons on the side to turn when `e > 20°`; the bezel ring flashes
  on each click when `e < 12°`. Should: an SVG arc with a spring needle, and a magenta shimmer at the target under 3.5 m.
- F6.10 Optional wrist buzz: Roland's AtomS3R mirrors the Geiger **level**, not each click, over Wi-Fi
  (`GET /specs-rumble`, both devices on a 2.4 GHz phone hotspot, no BLE), at most every 0.8 s, through a small
  `HapticMirror` input. It switches itself off after a failed `/health` or 2 slow or failed calls. Off by default.
  Go/no-go at 10:15. Never shown or claimed in the film unless it buzzed live from the Lens.

### F7 Rift (`Portal`, `Emerge`)
- F7.1 The rift implements `PortalModule`. Sofya's portal sits in `AppController.portalSlot` if it passes Gate 1 (09:50)
  on device; otherwise our `PortalLite`.
- F7.2 Look rules:
  - **Bright, never a dark hole.** Black is see-through on Specs.
  - At most 70 cm across, so it fits the view from 1.7 m. Unlit, additive.
  - A vortex disc of the hybrid spiralling inward to a white-hot core.
  - A magenta rim that draws itself like the ink loop, then scales 0 → 1.1 → 1.0 (back-ease, 0.5 s).
  - A spark burst and the whoomp.
  - Anchor at `hit.position + normal·1 cm`, rotation `quat.lookAt(normal, up)`.
  - Cut: depth-mask tunnels, stencil portals, dark occluder portals.
- F7.3 All UI hides and the sound drops out for 250 ms before the rift opens.
- F7.4 Emerge is a tween, no physics (`Emerge.ts`; skipped if the portal sets `emerges`). Once the rift is 80% open:
  - Re-parent the model under the anchor at local z = −(half depth + 15 cm), scale 0.4.
  - Over 1.4 s, back-out ease: z → +(half depth + 30 cm), scale → 1, yaw 360° → 0. A white flash as it crosses the
    wall plane.
  - Idle: bob ±1.5 cm at 0.5 Hz, spin 15°/s, a lime grab ring underneath.
- F7.5 Should: grab the object (collider, Interactable, InteractableManipulation, scale 0.5–3×, as in
  `CubeSizeHandle.ts`). The payoff starts on grab or after 3 s.
- F7.6 Teammate modules: new files only (`Scripts/Portal/`, `Prefabs/Portal.prefab`, `Materials/Portal/`). The slot is
  duck-typed, so their code is never imported and can't break our compile. Each must run on its own against a fake
  `Asset` (`Models/Pipe.glb` + `brick.png`). Harry adds the one prefab instance to `Scene.scene`.

### F8 Payoff (`Payoff`)
- F8.1 The payoff implements `PayoffModule`. Limits: ≤ 6 s, ≤ 16 clones of a 20k-triangle mesh, bright and unlit. Drop
  clone depth if frames average over 20 ms.
- F8.2 Effects, ranked:

  | Rank | Effect | Level | Notes |
  |---|---|---|---|
  | 1 | Wall tile spread | Must | The hybrid flips in across the wall from the rift, ring by ring (25 ms per 10 cm), about 3 m across, fading at the edges, with a magenta front. `TilePayoff`: about 12×9 runtime 25 cm unlit quads, no shader work |
  | 2 | Matryoshka spew | Should | Each copy spawns 2 smaller copies (×0.65), depth 3, cap 16 copies and 3 s, mid-air at 1–2 m, then vacuumed back into the rift. Fallback: 8 copies orbiting at 80 cm |
  | 3 | Dissolve-in | Should | Noise-threshold reveal with a cyan-white edge during the emerge |
  | 4 | Texture strobe + giant pop | Should | Skin flicks A / B / hybrid at about 12 Hz for ≤ 1 s, and/or scale 1 → 6 → 1 |

- F8.3 **Liam's effect** arrived at 22:55 as [his handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md). It is a **skin**, not a payoff: one tile
  projected in object space and scrolled in X and Y. Claude builds it as a layered A + B skin on the object (T11), which
  is why the `Asset` carries `skinA` and `skinB` ([INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md)). It
  goes in only if it passes Gate 1 on device and beats the static hybrid on the capture. `TilePayoff` is the payoff; the
  static hybrid skin stays as the fallback.
- F8.4 Director **Replay payoff** repeats it without redoing the hunt.

### F9 UI/UX
- F9.1 **One cohesive UI.** Every stage's UI is built at runtime with UIKit from `Scripts/UI/BRTheme.ts`, the way the
  guided scan panel is. Restyle there, never per stage. Harry cares a lot about this: the Lens must read as one product.
- F9.2 `BRTheme` exports `BR_COLOUR`, `BR_SIZE`, `BR_RENDER_ORDER`, `BR_MOTION`, `BR_COPY` (every on-screen line) and
  the helpers `brHeadPose`, `brLayout`, `brSlot`, `brText`, `brButton`, `BRLazyFollow`.
- F9.3 Three registers: READ in Capture Ice (scan, ink loop, catching), BEND in Rift Magenta (splice, rift, payoff,
  nothing else), YOU in Signal Lime (everything pressable, filled slots, the needle, LOCK). Amber is the alarm.
- F9.4 Copy: one line per stage, ≤ 7 words, verb first, no exclamation marks, British spelling. On-screen nouns:
  shape, texture, **splice**, **hybrid**, brew, signal, **rift**. Never say Meshy, AI, upload, generate, model, GLB,
  API, loading or permission.
- F9.5 UI lazy-follows 55–80 cm ahead, 10–18° below the gaze, never head-locked. At most two UI surfaces in view. UI
  hides for the rift, emerge and payoff.
- F9.6 Fonts: Space Grotesk and Space Mono (to install tonight with FontSelector); the UIKit default is the fallback.
- F9.7 Every stage has a way out: the Error card (Retry / Use a spare).
- Details, palette and surfaces: [components/06_UI_UX.md](components/06_UI_UX.md).

### F10 Director panel and demo mode
- F10.1 The Director panel never appears in frame. It opens with a 2 s long-pinch on the wordmark. The wordmark is only
  on the Title card: how to reach the panel in later stages is open for T7 ([ARCHITECTURE §8](ARCHITECTURE.md#8-open-questions)). Buttons: Register
  wall · Cached shape · Test textures · Pin seed · Force signal · Open rift here · Replay payoff · Reset, plus a build label.
- F10.2 Director buttons call the same entry points as the flow. No special-case paths.
- F10.3 Demo mode: `demoGenerationId` (the banked hero scan, no credits), a bundled GLB and two spare swatch PNGs in
  `Assets/BendReality/Demo/`. It runs Title → Caught in Preview with no camera and no credits.
- F10.4 One `[BR] <stage> …` log line per hand-off, for the smoke test.
- F10.5 Film build: `CompassTrackerRoot`, `CompassMarkerTracking`, `Specs BLE Test Sender` and the test panel visuals
  are off. The AiPreviewAgent Handler is removed from `Scene.scene` (T1).

## 5. Non-functional
- 60 fps target; check the Performance Overlay on device.
- One camera user at a time: the scan, then the catch, never both. The hit-test session runs only during the hunt.
  Every session stops when its stage exits.
- Every stage can be reached in Preview (demo mode, Director, sim inputs). Every device-only API has an editor path.
- Comfort: flashes ≤ 150 ms, glitch ≤ 3 frames, strobes ≤ 1 s, nothing crosses the view faster than 90°/s, no reading
  while walking (the dial and the sound carry the hunt).
- Audio: at most 7 voices at once, peak −1 dBFS. No music in the Lens; music goes in the edit.
- Heat: 60–90 s takes; ≤ 16 clones for ≤ 3 s.
- Public repo: no keys, no LFS sources, no nested projects.

## 6. Platform constraints (read before building)
- **One CaptureSession per Lens.** `start()` fails when the Lens already has a started session. Start sessions from
  `OnStartEvent` or later, never in `onAwake`. A session closes after 60 s without a capture (create a new one).
- **Experimental APIs / Extended Permissions** are on (`EXPERIMENTAL_API` in the `.esproj`). Camera frames plus internet
  in one Lens need them, as does plain `http` to the AtomS3R on the LAN. Such a Lens can't be published publicly, but it
  can be pushed to our own Specs.
- **World Query** reaches about 4–4.5 m (often about 4 m), updates at 5 Hz, returns `null` outside the camera's view,
  and drops out on plain white walls, glass and mirrors. Use a textured matte wall, slow turns and half-speed walks.
- **Additive display.** Black is see-through and alpha follows brightness. Red and deep blue look dim. Lines under
  2 mm at 70 cm shimmer. Runtime textures have no mipmaps, so they sparkle at a distance.
- The colour camera sits 7.1 cm right of the device centre; full stills are 4032×3024. Crops must be aimed (F1.4).
- Specs has no haptic motor. Audio plays in LowPower mode unless a script sets LowLatency in `OnStartEvent`.
- `ProceduralTextureProvider.createFromTexture` throws inside a camera frame callback.
- Fetch on device: `text()`, `json()` and `bytes()` only. Preview internet needs Device Type Override = Specs.
- Snap Cloud: 50 MB per file, 1 GB in total. Edge functions get 2 s of CPU and 150 s of wall clock per call.

## 7. Scope
**Must (the film fails without it):**
- Shape scan as it is, with the Brew it hand-off and the load hooks (F1, F4).
- Texture catch: SkinGrab with 2 slots, pause-flash-click, auto-save, `testSkins` and `grabCentre` fallbacks (F2).
- Splice with SkinMixer, keeping A and B, plus the splice presentation (F3).
- The in-Lens Geiger: clicks, rate formula, text dosimeter and chevrons, LOCK, Register wall, WallSeeker, Open it
  here, sim inputs (F6).
- AppController (the only stage writer), FlowHUD, Director panel, demo mode, Error card (F10).
- `PortalLite`, `Emerge` and `TilePayoff` behind the same slots, so the climax never waits on anyone (F7, F8).
- Every stage's UI built from `BRTheme` (F9).
- A banked hero generationId, a bundled GLB and two spare swatches in `Assets/BendReality/Demo/`.
- At least one full device run before 09:45; freeze at 10:15.

**Should:**
- Sofya's portal and Liam's skin, each only if it passes Gate 1 on device.
- Grab the emerged object. "Again" reusing the cached shape.
- SVG arc dial with a spring needle; magenta shimmer at the target.
- Space Grotesk and Space Mono; scan pipes retinted Ice.
- Colour-word texture names; splice seam, brightness lift and pinned seed.
- A layered, animated A + B skin on the object (Liam's method, T11).
- Matryoshka spew, dissolve-in, strobe and pop.
- AtomS3R Wi-Fi mirror, only after a 10:15 GO.

**Cut:**
- Merging PR #6 as it is (ported instead), `roland/rumble`, or any Liam branch (we implement from his MD).
- BLE in the film build; a compass or north heading.
- Meshy AI retexture in the flow; AI image fusion.
- Julia's 4-slot library and pick-2. Rarity tiers.
- Depth-mask tunnels, stencil or dark portals, physics clones.
- The GenerationService / ModelLoader refactor before the film.
- Gallery, persistence, SyncKit, anchors, two-hand gestures.
- Head-locked HUDs; a second instruction line.
- `Scene.scene` edits by anyone but Harry; any new feature after 10:15.

## 8. Acceptance criteria (film checklist)
Shot numbers match the shot list in [DAY2_PLAN.md](DAY2_PLAN.md).
- [ ] **S1, S10 Rift:** from the Director (Cached shape, Test textures, Force signal, Open rift here), a bright rift of
      the hybrid opens on the hero wall, ≤ 70 cm across, with the rim overshoot and the whoomp.
- [ ] **S2 Title:** the card is readable at 70 cm and Start works with a pinch.
- [ ] **S3 Scan:** 4 countdown shots of the hero object; Brew it folds the panel into the chip.
- [ ] **S4–S5 Catch:** two catches on device. The arm is not in either photo, each swatch matches what was circled, and
      the logs show no `Camera start returned` or `Photo missed`.
- [ ] **S6 Splice:** one SPLICE pinch makes the hybrid; A and B are kept; the SPLICED card holds 1.2 s.
- [ ] **S7 Brewing:** the chip shows the hybrid icon and a running timer.
- [ ] **S8 Signal:** alarm, the dosimeter unfolds, ticking starts.
- [ ] **S9 Hunt:** turning takes the clicks from about 1 to about 10 a second; walking takes them toward 30; LOCK fires in
      at least 2 of 3 walk tests on the registered wall (otherwise film with Open rift here).
- [ ] **S11 Emerge:** the hero shape comes out of the rift wearing the hybrid skin. (Should: a hand grabs it.)
- [ ] **S12 Payoff:** ≤ 6 s, no visible frame drop, replayable from the Director.
- [ ] **S13 Caught:** the card shows A + B = hybrid. One unedited live run is recorded for the honesty strip (a Preview
      recording if Gate 0 failed).
- [ ] **S14 Wrist:** only if the AtomS3R buzzed live from the Lens; otherwise cut.
- [ ] Every stage's UI matches the scan panel (`BRTheme`); no test buttons, compass objects or test panels in frame.
- [ ] Demo mode runs Title → Caught in Preview with no camera and no credits.
- [ ] Two full rehearsals on device pass; the build is tagged `film-1100`.
