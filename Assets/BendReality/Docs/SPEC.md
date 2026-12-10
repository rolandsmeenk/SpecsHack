# SPEC: Bend Reality ("Shape of one, skin of another")

Status: draft v0.1, hackathon. Platform: Snap Specs (Lens Studio 5.x, TypeScript).

## 1. Pitch
Look at a mug. Walk around it while the Lens takes a few photos. Look at a slice of watermelon, pinch to
crop its skin. A minute later your wrist buzzes: your **watermelon mug** is ready. The buzzing speeds up as
you walk to the nearest wall, and the hybrid object appears there, mounted like a trophy.
Reality's shapes and surfaces, remixed.

## 2. Users and context
- One Specs wearer, indoors (hackathon hall or a room). Mixed lighting, wifi that may be slow.
- Judges watch a 2–3 minute live demo, plus a backup video.

## 3. User flow (happy path)

| # | Stage (`AppStage`) | What the user does | What the system does |
|---|---|---|---|
| 0 | `Idle` | Sees the welcome panel and presses **Start** | Connects to the AtomS3R over BLE in the background and shows the link status |
| 1 | `CaptureShape` | Looks at the **shape object** and pinches to mark it | Places a ring at the object with 4 view markers (front, left, back, right) |
| 2 | `CaptureShape` | Walks around the object | Takes a still automatically when the head is inside a marker's angle window and the object is centred. Each marker ticks off and a thumbnail appears |
| 3 | `CaptureSkin` | Looks at the **skin object** and adjusts a crop frame, then pinches | Takes a still, crops it, shows the crop and asks **Use / Retake** |
| 4 | `Uploading` | Waits | Encodes the images as base64 JPEG and starts the provider job(s) |
| 5 | `Generating` | Can keep browsing; a progress ring floats nearby | Polls the job. Optional slow "breathing" buzz on the AtomS3R |
| 6 | `Ready` | Feels a distinct **ready** buzz pattern | Downloads the GLB in the background, then asks the user to find a wall |
| 7 | `FindWall` | Walks toward a wall | Casts rays at about 5 Hz. While a vertical surface is in view, the buzzer pulses faster as the distance drops |
| 8 | `Placing` | Is within **2 m** of a wall | Plays a lock buzz and stops pulsing. A ghost of the model snaps to the wall where the user looks |
| 9 | `Placed` | Pinches to place, then can grab, scale and rotate it | The model shows with a reveal effect. Buttons: **Make another** and **Swap skin** |

`Error` is reachable from any stage. It shows a message plus Retry or Demo mode.

## 4. Functional requirements

### F1 Capture: shape views
- F1.1 Capture **4 views** in this order: front, left, back, right. Minimum 1 (front); 3–4 recommended.
- F1.2 Still capture through `CameraModule.createCaptureSession()` (SPECS still pipeline) with a
  1024×1024 output, started early to pre-warm.
- F1.3 Guided: show the target markers around the object and auto-capture inside ±20° of each bearing.
  A manual pinch capture is also available.
- F1.4 Each view is a centred square crop (70% of the image height), done by the camera's `crop`, so the
  API gets less background.
- F1.5 Let the user retake any single view.

### F2 Capture: skin
- F2.1 One still of the skin object. The user adjusts a crop frame (default: centre square, 40% of frame).
- F2.2 Output: a square cropped texture for local preview, plus base64 JPEG for upload.

### F3 Generation (Meshy / Tripo)
- F3.1 Provider-agnostic interface `IGenerationProvider` (see `BendRealityTypes.ts`). One provider is
  active, chosen in an inspector input. Providers: `Meshy`, `Tripo`, `Demo` (offline, returns a bundled GLB).
- F3.2 Two-step pipeline: **shape** (multi-image → 3D) then **skin** (retexture with the skin image).
  If the provider supports both in one call, the provider can do it in one call.
- F3.3 Poll every 3 s (backoff to 6 s), with a 6 min timeout. Surface progress as 0–100.
- F3.4 Request a GLB of at most about 30k triangles for Specs performance.
- F3.5 The API key is never in git. See `components/02_Generation.md` for options.

### F4 Model download and display
- F4.1 Download the GLB with `InternetModule.makeResourceFromUrl` + `RemoteMediaModule.loadResourceAsGltfAsset`,
  then `tryInstantiateAsync`.
- F4.2 Normalise: centre the pivot and scale the longest side to **35 cm** (tunable).
- F4.3 **Instant skin preview:** as soon as the untextured shape is ready, show it with the cropped skin photo
  on a triplanar material. Swap to the provider-textured GLB when it arrives. This keeps the demo alive if
  retexture is slow or fails.

### F5 Haptics (AtomS3R over BLE)
- F5.1 The Specs Lens is the BLE **central** and the AtomS3R is a **peripheral**, advertising the service UUID
  from `BendRealityTypes.ts`.
- F5.2 Command protocol, 1–3 bytes written to one characteristic (see `components/04_Haptics_AtomS3R.md`):
  `Stop`, `Ping`, `ModelReady`, `Proximity(interval, strength)`, `WallLocked`, `Generating`.
- F5.3 The firmware owns the pulse timing. The Lens only sends a new command when the interval changes
  by more than 10%, so it never streams.
- F5.4 Failsafe: the firmware stops buzzing after 3 s without a command while in proximity mode, and on disconnect.
- F5.5 The Lens works without the buzzer: there is an on-screen and audio fallback for every haptic cue.

### F6 Vertical wall detection
- F6.1 Hit-test rays from the head forward (centre plus 2 side rays at ±15°) with `WorldQueryModule`, at about 5 Hz.
- F6.2 A hit counts as a wall when `|normal.y| < 0.25` (the normal is close to horizontal).
- F6.3 Distance = head to hit point, median of the last 3 samples.
- F6.4 Pulse interval: 1000 ms at ≥ 6 m, down to 120 ms at 2 m (linear). Lock at **≤ 200 cm** and
  unlock at > 230 cm (hysteresis).
- F6.5 Placement: the model's back faces the wall (`quat.lookAt(normal, up)`), offset from the wall by its
  half-depth plus 2 cm.

### F7 UI/UX
- F7.1 Built with UIKit + Interaction Kit (both installed). World-space panels, about 50–60 cm from the head,
  following lazily.
- F7.2 Every stage has one clear instruction line, a progress cue and a back/cancel action.
- F7.3 The Preview stage panel provides buttons for running individual stages and their immediate status.
  Diagnostic details such as BLE activity, generation task IDs and errors go to the Lens Studio Logger.
  Reading diagnostics does not run or advance a stage.

## 5. Non-functional
- 60 fps target during capture and placement. Total GLB at most about 10 MB.
- The full loop from the last photo to the model on the wall in **under 3 minutes** on hackathon wifi
  (depends on the provider; see 02_Generation).
- Every device-only API has an editor mock, so the whole flow can be clicked through in Lens Studio Preview.

## 6. Platform constraints (read before building)
- **Camera + Internet + BLE in one Lens** needs **Experimental APIs / Extended Permissions**. Without them,
  camera frame access disables the open internet and BLE disables camera frames. Such a Lens can't be published
  publicly, but it can be pushed to our own Specs, which is fine for a hackathon. **Verify this first on device**
  (see RISKS_AND_DEMO.md, spike S1).
- Camera sessions start from `OnStartEvent` or later, never in `onAwake`. A capture session closes after
  60 s without a capture (re-create it), and only one can run per Lens.
- BLE only works on device (no Preview). World Query runs at about 5 Hz, returns `null` outside the camera
  FOV, and gets unreliable at long range.
- Fetch on device: `text()`, `json()` and `bytes()` only (no `blob()`). Preview internet needs
  Device Type Override = Specs.

## 7. Scope
**Must (demo-critical):** F1 with ≥ 1 view, F2, F3 for one provider, F4 including the instant skin preview,
F6 basic, F7 basic flow, Demo mode.
**Should:** 4-view guided capture, F5 haptics with proximity, provider retexture, reveal effect.
**Could:** Swap skin on an existing model, a gallery of past hybrids, two-user viewing via SyncKit,
spatial-anchor persistence on the wall.
**Won't (this hackathon):** Our own photogrammetry, publishing to the Lens store, multi-object scenes.

## 8. Acceptance criteria (demo checklist)
- [ ] On device: photograph an object and get a 3D shape back that recognisably matches it.
- [ ] The cropped skin photo visibly appears on that shape (instant preview at minimum).
- [ ] The AtomS3R buzzes the **ready** pattern when generation finishes.
- [ ] Walking toward a wall gives clearly faster pulses, and it locks at about 2 m.
- [ ] The model appears flush on the wall, facing the user, and can be grabbed.
- [ ] Demo mode runs the full flow with no internet and no buzzer.
