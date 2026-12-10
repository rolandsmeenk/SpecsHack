# Task board

Status: ⬜ todo · 🟨 doing · ✅ done · ⛔ blocked. Keep tasks small (≤ 2 h). Update your own section as you go.
How branches and merging work: [INTEGRATION.md](INTEGRATION.md). The big picture: [OVERVIEW.md](OVERVIEW.md).

## Team
| Feature | Owner | Branch |
|---|---|---|
| 1 Shape capture (4 views + UX flow) | Liam | `liam/shape-capture` |
| 2 Skin capture + crop | Julia | `julia/skin-capture` |
| 3 Generation (Meshy), Snap Cloud, download, file size | Harry | `harry/meshy-snapcloud` |
| 4 Vertical wall detection + model display | Sofya | `sofya/portal` |
| 5 BLE + haptics (AtomS3R) | Roland | `roland/ble-haptics` |
| Glue / integration on `staging` (→ `main` after a device test) | Harry (proposed) | `staging` |

## Milestones
| ID | Milestone | Proves | Target |
|---|---|---|---|
| **M0** | Spikes pass (S1–S4 in RISKS_AND_DEMO.md) | the platform can do this at all | hour 0–2 |
| **M1** | Vertical slice: bundled photos → Snap Cloud → Meshy → GLB on a wall in Preview | the pipeline end to end | hour 4 |
| **M2** | Real capture on device (shape + skin), feeding generation | the camera flow | hour 8 |
| **M3** | Haptics + wall finder on device | the "find the wall" moment | hour 12 |
| **M4** | Polish, Demo mode, backup video, rehearsal ×3 | a demo we can rely on | final hours |

## Core / integration (Harry, proposed)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| C1 | `BendRealityTypes.ts` shared contracts | Claude | ✅ | `Scripts/Core/`. Change it only on `staging`, and tell the team |
| T1 | Contract additions: `ModelResult`, the `GenerationService` API (`startShape` / `submitSkin` / `onModelReady`) | Harry | ⬜ | **first**, in its own PR to `staging` ([INTEGRATION §3](INTEGRATION.md#3-the-plug-points)) |
| C2 | `AppController.ts` state machine + `onStageChanged` + `[BR]` hand-off logs | Harry | ⬜ | the only writer of `AppStage` |
| C3 | Scene root `BendReality` + one prefab slot per feature (ARCHITECTURE §5) | Harry | ⬜ | after C2 |
| C4 | Project settings: Experimental APIs / Extended Permissions on | | ⬜ | needed for S1; change it on `staging` |
| C5 | ~~Install the `SupabaseClient` package~~ | Harry | – | not needed: the Lens calls the function with plain `fetch`. Only add it if we need auth or realtime later |
| C6 | Merge guide + smoke test | Harry | ✅ | [INTEGRATION.md](INTEGRATION.md) |

## 1 Shape capture (Liam)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| P1 | Still capture session (CaptureSession, crop, mock) | Liam | 🟨 | currently inside `GuidedObjectScan.ts` |
| P2 | `ImageEncoder.ts` (base64 JPEG) | Claude | ✅ | shared: call it, don't change it |
| P3 | Test photos: 4 shape photos in `Textures/TestPhotos/` | Harry | ✅ | `dog_front/left/back/right.jpg` |
| P4 | Capture ring / view markers / viewfinder | Liam | 🟨 | `GuidedScanViewfinder.ts`, `GuidedScanPipe.ts` |
| P5 | Guided 4-view flow + UX (`GuidedObjectScan.ts`) | Liam | 🟨 | redoing the capture instructions |
| P7 | Hand-off: fire `onComplete(views)` → AppController → `startShape`, **as soon as the 4th photo is taken** | Liam | ⬜ | after T1. Until then G10 hands the photos to the test panel; P7 replaces the `generator` / `tripo` inputs |

## 2 Skin capture + crop (Julia)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| P6 | `SkinCapture.ts` + `SkinCropFrame` prefab | Julia | ⬜ | `Scripts/SkinCapture/`. Use the camera's per-shot crop (01 §Skin) |
| S2 | Adjustable crop frame (pinch-drag a corner) | Julia | ⬜ | stretch |
| S3 | Use / Retake, then hand off: `onComplete(skin)` → AppController → `submitSkin` | Julia | ⬜ | after T1. Generation is already running at this point, so don't block on it |
| S4 | A test skin photo in `Textures/TestPhotos/skin_*.jpg` | Julia | ⬜ | Harry and Sofya need it for testing |

## 3 Generation, download, Snap Cloud (Harry)
Plan: [components/02_Generation.md](components/02_Generation.md), [components/03_ModelDownload.md](components/03_ModelDownload.md).
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| G0 | Meshy GLB downloads and shows on Specs | Harry | ✅ | about 24 MB, works after a few retries. Baseline for G7 |
| G1 | Spike S2: Meshy shape round trip from the Lens | Harry | ✅ | photos → Meshy → GLB on Specs works end to end (24 MB, slow) |
| G2 | `HttpJson.ts` + `MeshyProvider.ts` (direct, v1) | Claude | ✅ | retexture (`startSkin`) not yet tested live |
| SC0 | Rotate the Meshy key; clear `meshyApiKey` from `Scene.scene` | Harry | ✅ | old key revoked; the new one is only a Snap Cloud secret |
| SC1 | Snap Cloud project "Bend Reality" (`iqtwxwfkyocynohxbewr`) | Harry | ✅ | us-east-1; `supabase --profile snap` |
| SC2 | Migration: `captures` (private) + `models` (public) buckets, `generations` table, RLS | Harry | ✅ | `supabase/migrations/` |
| SC3 | Edge function `meshy` (`shape` / `skin` / `status`, copies GLBs into storage), `MESHY_API_KEY` secret | Harry | ✅ | deployed; end-to-end test `tools/meshy-bench/e2e-snapcloud.mjs` passes (about 65 s) |
| SC4 | Lens → function config: `SnapCloudConfig.ts` (URL + public anon key) | Harry | ✅ | |
| G5 | `SnapCloudProvider.ts` (`IGenerationProvider` via the function) | Harry | ✅ | the test panel (`MeshyUploadTest`) uses it by default (`useSnapCloud`) |
| G8 | Preview: panel Run → Snap Cloud → model, then with `skinPhoto` = brick | Harry | ✅ | works in Preview (skin sent as PNG: Meshy rejects Lens JPEGs). Meshy's retexture took 15–97 s. Still to try on Specs |
| G9 | Test panel **Skin only** button + function `reskin` action (reskins a stored shape, 10 credits) | Claude | ✅ | remembers the last shape between sessions |
| G3 | `GenerationService.ts`: two-stage, queued skin, polling, timeout | Harry | ⬜ | |
| D1 | `ModelLoader.ts` (RemoteMedia GLB from the Snap Cloud URL) | Harry | ⬜ | |
| D2 | `ModelNormalizer.ts` (bounds, centre, 35 cm) → `ModelResult` | Harry | ⬜ | move the code out of `MeshyUploadTest.fitModel` |
| G7 | File size: measure, then apply the Meshy levers; glTF Transform fallback for demo GLBs | Harry + Claude | ✅ | shape 0.73 MB / 21 s, skin 4.26 MB / 16 s. Settings in `supabase/functions/meshy/meshy.ts`, data in `tools/meshy-bench/RESULTS.md` |
| G4 | Demo provider + `Models/DemoHybrid.glb` (bundled and in Snap Cloud) | Harry | ⬜ | demo insurance |
| D3 | `TriplanarSkinPreview` material: the photo skin on the shape model | Harry + Claude | ✅ | works in Preview: brick on a stored dog shape, level rows, same frame as the shape. `Download/SkinPreview.ts` + test panel: **Skin only** now applies the photo skin (free); the Meshy reskin is opt-in (`aiSkinUpgrade`, off). Still to try on Specs (the photo has no mipmaps, so it sparkles a little at a distance) |
| G6 | `MeshyUploadTest` test panel | Claude | ✅ | keep for testing. `TripoUploadTest` is disabled (no balance) |
| G10 | Guided scan → test panel (interim, before P7): **Generate** hands the 4 photos to `MeshyUploadTest` → Snap Cloud; the shape shows on the test panel wearing its Skin Photo (photo skin) | Harry + Claude | 🟨 | `GuidedObjectScan.generator` (empty = finds the panel). Preview's sample photos never spend credits: they show Reuse Generation Id's stored shape. Test panel moved 40 cm left so it doesn't cover the scan. Works in Preview, still rough: Harry (generation side) and Liam (scan side) polish it separately on `staging`. Not yet tried on Specs |

## 4 Wall detection + display (Sofya)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| W0 | Stand-in model (any GLB, longest side 35 cm) | Sofya | ⬜ | so you never wait for generation |
| W1 | Spike S3: World Query vertical hits + range on device | Sofya | ⬜ | |
| W2 | `WallFinder.ts` (3 rays, median, hysteresis, debug slider) | Sofya | ⬜ | fires `onWallSample`, `onLockChanged` |
| W3 | `WallPlacer.ts` + `WallGhost` prefab | Sofya | ⬜ | takes `ModelResult.object` + `sizeCm` |
| W5 | Display: grab / scale / rotate the placed model; swap shape → skinned in the same pose | Sofya | ⬜ | `onModelReady` fires twice |
| W4 | Reveal effect (`RevealDissolve` material) | Sofya | ⬜ | stretch |

## 5 BLE + haptics (Roland)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| H1 | Motor on the AtomS3R, BLE write → buzz | Roland | ✅ | `AtomS3Hack/` (compass firmware, U059 motor) |
| H2 | Firmware: command characteristic + pattern engine (`Stop`, `Ping`, `ModelReady`, `Proximity`, `WallLocked`, `Generating`) | Roland | ⬜ | protocol in 04; the UUIDs must match `BLE` in the types |
| H3 | `HapticsLink.ts` (scan by service UUID, persistent GATT, queue, reconnect, mock) | Roland | ⬜ | start from `SpecsBleTestSender.ts` / `CompassTracking` |
| H4 | Audio + visual fallback cues | Roland | ⬜ | `Audio/` |
| H5 | Align the advertised name (`AtomS3R Compass` vs `BLE.deviceName`) | Roland | ⬜ | scanning is by UUID, so this is cosmetic |

## UI
Each owner builds the UI for their own stage, inside their own prefab. Shared panels belong to the integrator.
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| U1 | `FlowPanel` prefab + `FlowPanelUI.ts` (Idle, Ready, Error) | Harry | ⬜ | |
| U2 | `ProgressRing` + `ProgressUI.ts` (Shape / Skin phases) | Harry | ⬜ | |
| U3 | WallHUD (distance + pulse ring) | Sofya | ⬜ | |
| U4 | DebugPanel + Demo mode toggle | Harry | ⬜ | |
| U5 | Sounds: capture click, ready, lock, tick | Roland | ⬜ | `build-sfx` skill; doubles as the haptic fallback |

## Demo (everyone)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| X1 | Choose the demo objects: shape (mug? shoe? toy?) and skin (fruit? brick? fabric?) | | ⬜ | test which give good Meshy results |
| X2 | Record a backup video on device | | ⬜ | |
| X3 | Rehearse ×3 with the timer | | ⬜ | |
