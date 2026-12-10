# Bend Reality: "Shape of one thing, skin of another"

Hackathon project for Snap Specs. Theme: **bend reality**.

Scan the **shape** of one real object (guided photos from several sides), take a photo of a **second**
object and crop it to use as its **skin**. Meshy builds the 3D model, through our Snap Cloud backend. A haptic buzzer on an
AtomS3R tells you when it is ready, then pulses faster as you walk toward a wall. The hybrid object
appears **on the wall**.

## Team

| Feature | Owner | Branch |
|---|---|---|
| 1 Shape capture: 4 guided photos + UX flow | Liam | `liam/shape-capture` |
| 2 Skin capture + crop | Julia | `julia/skin-capture` |
| 3 Generation (Meshy), Snap Cloud storage, download, file size | Harry | `harry/meshy-snapcloud` |
| 4 Vertical wall detection + model display | Sofya | `sofya/portal` |
| 5 BLE + haptics (AtomS3R) | Roland | `roland/ble-haptics` |
| Glue: AppController, scene, merging to `staging` (→ `main`) | Harry (proposed) | `staging` |

## Docs in this folder

| File | What it is |
|---|---|
| [OVERVIEW.md](OVERVIEW.md) | **Start here.** Bird's-eye view: the pipeline, who owns what, where we are |
| [INTEGRATION.md](INTEGRATION.md) | Branches, merging, and the plug points between features. **Read before you merge** |
| [SPEC.md](SPEC.md) | Product spec: user flow, requirements, acceptance criteria, scope |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Modules, data flow, state machine, scene layout, file layout |
| [TASKS.md](TASKS.md) | Task board by component, milestones, owners |
| [RISKS_AND_DEMO.md](RISKS_AND_DEMO.md) | Risks, spikes to run first, demo script, fallback plan |
| [components/01_Capture.md](components/01_Capture.md) | Guided multi-view photos + skin crop from the camera |
| [components/02_Generation.md](components/02_Generation.md) | Meshy via Snap Cloud: two-stage generation, storage, file size |
| [components/03_ModelDownload.md](components/03_ModelDownload.md) | Download the GLB from Snap Cloud, normalise it, hand it over |
| [components/04_Haptics_AtomS3R.md](components/04_Haptics_AtomS3R.md) | BLE link + vibration motor firmware + protocol |
| [components/05_WallDetection.md](components/05_WallDetection.md) | Vertical-wall finder and wall placement |
| [components/06_UI_UX.md](components/06_UI_UX.md) | Panels, HUD, copy, feedback |

## Where things live

```
Assets/BendReality/
  Docs/          <- you are here (planning docs)
  Scripts/
    Core/        <- BendRealityTypes.ts (shared contracts), AppController
    Capture/     <- shape: camera stills, guided 4-view capture, encode       (Liam)
    SkinCapture/ <- skin: crop frame, Use / Retake                            (Julia)
    Generation/  <- Snap Cloud / Meshy / Demo providers, GenerationService    (Harry)
    Download/    <- GLB loader + normaliser                                   (Harry)
    Wall/        <- wall finder + placer + model display                      (Sofya)
    Haptics/     <- BLE link to the AtomS3R                                   (Roland)
    UI/          <- shared UIKit panels + HUD                                 (Harry)
  SnapCloud/     <- Snap Cloud credentials asset (public anon key only)
  Materials/  Prefabs/<Feature>/  Models/  Textures/  Audio/

supabase/        <- Snap Cloud backend: migrations + the `meshy` edge function (repo root, Harry)
AtomS3Hack/      <- AtomS3R firmware, PlatformIO (repo root, Roland)
```

**Shared contracts:** `Scripts/Core/BendRealityTypes.ts` holds the stage enum, data types, the provider
interface, the BLE UUIDs and haptic command bytes, and the tuning constants. Every module imports from it.
Change it on purpose and tell the team, because everyone depends on it.

## Working rules for the team (and every Claude)
- New files go under `Assets/BendReality/<Kind>/`. Never under `Packages/`.
- Each component owns its own folder under `Scripts/`. Talk to other modules only through the
  types in `BendRealityTypes.ts` and the public methods listed in `ARCHITECTURE.md`.
- Every module needs an **editor mock path**, because camera, BLE and real wall hits only work on device.
- Check `.lscollab-team.md` before building something a teammate may already have made.
- No API keys in the project: the repo is public. The Meshy key lives only in Snap Cloud.
- Read [INTEGRATION.md](INTEGRATION.md) before your first merge. PRs go into `staging`; `main` only gets `staging` once it works on device.
