# Task board

Status: ⬜ todo · 🟨 doing · ✅ done · ⛔ blocked. Put your name in **Owner** when you take a task.
Keep tasks small (≤ 2 h). Update this file as you go; it syncs to everyone.

## Milestones
| ID | Milestone | Proves | Target |
|---|---|---|---|
| **M0** | Spikes pass (S1–S4 in RISKS_AND_DEMO.md) | the platform can do this at all | hour 0–2 |
| **M1** | Vertical slice: bundled photos → Meshy → GLB on a wall in Preview | the pipeline end to end | hour 4 |
| **M2** | Real capture on device (shape + skin) | the camera flow | hour 8 |
| **M3** | Haptics + wall finder on device | the "find the wall" moment | hour 12 |
| **M4** | Polish, Demo mode, backup video, rehearsal ×3 | a demo we can rely on | final hours |

## Core
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| C1 | `BendRealityTypes.ts` shared contracts | Claude | ✅ | `Scripts/Core/`; tell the team before changing |
| C2 | `AppController.ts` state machine + `onStageChanged` | | ⬜ | the only writer of `AppStage` |
| C3 | Scene root `BendReality` + `BR_*` children (ARCHITECTURE §5) | | ⬜ | after C2 |
| C4 | Project settings: Experimental APIs / Extended Permissions on | | ⬜ | needed for S1 |

## Capture (01)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| P1 | `CameraStillCapture.ts` (CaptureSession, crop, mock) | | ⬜ | |
| P2 | `ImageEncoder.ts` (base64 JPEG) | | ⬜ | |
| P3 | Test photos: 4 shape + 1 skin into `Textures/TestPhotos/` | Harry | 🟨 | dog_front/left/back/right.jpg (shape); skin photo still needed |
| P4 | `CaptureRing` + `ViewMarker` prefabs | | ⬜ | |
| P5 | `ShapeCaptureGuide.ts` (anchor, bearings, auto capture) | | ⬜ | |
| P6 | `SkinCapture.ts` + `SkinCropFrame` prefab | | ⬜ | |

## Generation (02)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| G1 | Spike S2: Meshy test-key call (curl/Postman first, then the Lens) | | ⬜ | record the response shapes in 02 |
| G2 | `HttpJson.ts` + `MeshyProvider.ts` (multi-image → 3D, data-URI images, v1/v2 polling) | Claude | 🟨 | compiles; live call untested. Retexture (`startSkin`) unverified |
| G3 | `GenerationService.ts` (pipeline, polling, timeout) | | ⬜ | |
| G4 | `DemoProvider.ts` + `Models/DemoHybrid.glb` | | ⬜ | demo insurance |
| G5 | Decide the key handling (A/B/C) and build the proxy if B | | ⬜ | |
| G6 | `MeshyUploadTest.ts` on the `Prefabs/TripoTestPanel` panel (scene: `BR_TripoTestPanel`, UI in `Scripts/UI/TripoTestPanelUI.ts`). `TripoUploadTest` stays on the panel but is disabled (Tripo: 403 insufficient balance) | Claude | 🟨 | runs in Preview; needs a Meshy key (or the test-key toggle). GuidedObjectScan still looks for `TripoUploadTest`: switch it to `MeshyUploadTest` (same `hasUploadCredentials` / `submitCapturedViews`) |

## Download (03)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| D1 | `ModelLoader.ts` (RemoteMedia GLB) | | ⬜ | |
| D2 | `ModelNormalizer.ts` (AABB, pivot, 35 cm) | | ⬜ | |
| D3 | `TriplanarSkinPreview` shader + `SkinPreview.ts` | | ⬜ | the killer fallback |
| D4 | Photo/AI skin swap | | ⬜ | |

## Haptics (04)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| H1 | Wire the motor to the AtomS3R, test the PWM | Liam? | ⬜ | |
| H2 | `Firmware/AtomS3RHaptics/AtomS3RHaptics.ino` (pattern engine, protocol) | Liam? | ⬜ | start from Esp32BleReceiver.ino |
| H3 | `HapticsLink.ts` (scan, persistent GATT, queue, reconnect, mock) | | ⬜ | reuse the existing BLE module asset |
| H4 | Audio + visual fallback cues | | ⬜ | `Audio/` |

## Wall (05)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| W1 | Spike S3: World Query vertical hits + range on device | | ⬜ | |
| W2 | `WallFinder.ts` (3 rays, median, hysteresis, debug slider) | | ⬜ | |
| W3 | `WallPlacer.ts` + `WallGhost` prefab | | ⬜ | |
| W4 | Reveal effect (`RevealDissolve` material) | | ⬜ | stretch |

## UI (06)
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| U1 | `FlowPanel` prefab + `FlowPanelUI.ts` | | ⬜ | |
| U2 | `ProgressRing` + `ProgressUI.ts` | | ⬜ | |
| U3 | WallHUD (distance + pulse ring) | | ⬜ | |
| U4 | DebugPanel + Demo mode toggle | | ⬜ | |
| U5 | Sounds: capture click, ready, lock, tick | | ⬜ | `build-sfx` skill |

## Demo
| # | Task | Owner | Status | Notes |
|---|---|---|---|---|
| X1 | Choose the demo objects: shape (mug? shoe? toy?) and skin (fruit? brick? fabric?) | | ⬜ | test which give good Meshy results |
| X2 | Record a backup video on device | | ⬜ | |
| X3 | Rehearse ×3 with the timer | | ⬜ | |
