# Bend Reality: "Shape of one thing, skin of another"

Hackathon project for Snap Specs. Theme: **bend reality**.

Scan the **shape** of one real object (guided photos from several sides), take a photo of a **second**
object and crop it to use as its **skin**. Meshy or Tripo builds the 3D model. A haptic buzzer on an
AtomS3R tells you when it is ready, then pulses faster as you walk toward a wall. The hybrid object
appears **on the wall**.

## Docs in this folder

| File | What it is |
|---|---|
| [SPEC.md](SPEC.md) | Product spec: user flow, requirements, acceptance criteria, scope |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Modules, data flow, state machine, scene layout, file layout |
| [TASKS.md](TASKS.md) | Task board by component, milestones, owners |
| [RISKS_AND_DEMO.md](RISKS_AND_DEMO.md) | Risks, spikes to run first, demo script, fallback plan |
| [components/01_Capture.md](components/01_Capture.md) | Guided multi-view photos + skin crop from the camera |
| [components/02_Generation.md](components/02_Generation.md) | Meshy / Tripo integration |
| [components/03_ModelDownload.md](components/03_ModelDownload.md) | Download GLB, normalise, show in AR |
| [components/04_Haptics_AtomS3R.md](components/04_Haptics_AtomS3R.md) | BLE link + vibration motor firmware + protocol |
| [components/05_WallDetection.md](components/05_WallDetection.md) | Vertical-wall finder and wall placement |
| [components/06_UI_UX.md](components/06_UI_UX.md) | Panels, HUD, copy, feedback |

## Where things live

```
Assets/BendReality/
  Docs/          <- you are here (planning docs)
  Scripts/
    Core/        <- BendRealityTypes.ts (shared contracts), AppController
    Capture/     <- camera stills, guided capture, crop, encode
    Generation/  <- Meshy / Tripo / Demo providers, job poller
    Download/    <- GLB loader + normaliser
    Haptics/     <- BLE link to the AtomS3R
    Wall/        <- wall finder + placer
    UI/          <- UIKit panels + HUD
  Firmware/      <- AtomS3R Arduino sketch (not used by the Lens)
  Materials/  Prefabs/  Models/  Textures/  Audio/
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
