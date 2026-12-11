# Bend Reality: catch two textures, splice them, follow the ticks

Hackathon project for Snap Specs. Theme: **bend reality**.

Scan the **shape** of a real object. While Meshy brews it in Snap Cloud, draw loops in the air to **catch** two
textures from the room, and pinch to **splice** them into one hybrid skin. A Geiger counter then leads you to a wall,
a **rift** opens, and your object comes out wearing the hybrid while the skin spreads across the wall. We film it on
Fri 11 Dec from 11:00.

## Team

| Person | Owns tomorrow | Branch / source |
|---|---|---|
| Harry | Integrator: `Scene.scene`, merges, gates; the scan and the brew; wears the Specs on the shoot | `staging`, `harry/game-loop` |
| Julia | Texture catch (SkinGrab, co-author): device tuning at 09:10, the two film textures, the splice seed; hands for the catch shots | PR #6 `julia-texturegrab` (ported, not merged); `julia/skin-grab-tune` |
| Sofya | The rift (`PortalModule`); Director calls and the take log on the shoot | `sofya/portal` |
| Liam | His effect, a scrolling object-space skin, explained in an MD that Harry + Claude implement; directs the film. The scan is frozen | his own repo → [Liam's handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md) (arrived 22:55) |
| Roland | Optional wrist buzz (AtomS3R Wi-Fi mirror, go/no-go 10:15); wall scout at 08:45; third-person camera and slate | `roland/rumble` (not merged) |
| Claude | SkinGrab port, SkinMixer, Geiger counter, AppController, FlowHUD, Director panel, `PortalLite`, `Emerge`, `TilePayoff`, Liam's skin from his MD | `harry/game-loop` |

## Docs in this folder

| File | What it is |
|---|---|
| [OVERVIEW.md](OVERVIEW.md) | **Start here.** The loop, who owns each beat, where we are |
| [DAY2_PLAN.md](DAY2_PLAN.md) | Tonight to 02:00, the morning, the gates (09:30, 09:50, 10:15) and the shot list. **Read at 09:00** |
| [INTEGRATION.md](INTEGRATION.md) | Branches, merging, and the plug points between features. **Read before you merge** |
| [SPEC.md](SPEC.md) | Product spec v0.3: the loop, requirements, scope, film checklist |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Modules, data flow, state machine, scene layout, file layout |
| [TASKS.md](TASKS.md) | Task board, owners, gates |
| [RISKS_AND_DEMO.md](RISKS_AND_DEMO.md) | Risks, spikes, fallbacks, pre-film checklist. The demo script is the [shot list](DAY2_PLAN.md#shot-list) |
| [components/01_Capture.md](components/01_Capture.md) | The texture catch (SkinGrab): what the wearer does, API, camera rules. The shape scan's files and camera notes; its design is [SPEC F1](SPEC.md#f1-shape-scan-scanshape) |
| [components/02_Generation.md](components/02_Generation.md) | Meshy via Snap Cloud: storage, file size. Its skin stage and ModelLoader are cut ([SPEC F4](SPEC.md#f4-generation-snap-cloud--meshy)) |
| [components/03_ModelDownload.md](components/03_ModelDownload.md) | Download the GLB, normalise it, the triplanar skin. Its `ModelResult` hand-off and AI-skin swap are cut ([SPEC F5](SPEC.md#f5-model-display-and-the-asset)) |
| [components/04_Haptics_AtomS3R.md](components/04_Haptics_AtomS3R.md) | Day-1 BLE haptics plan. The film uses the optional Wi-Fi mirror instead ([SPEC F6.10](SPEC.md#f6-geiger-signal-and-hunt-signal-hunt)) |
| [components/05_WallDetection.md](components/05_WallDetection.md) | Day-1 wall finder. The hunt uses `WallSeeker` instead ([SPEC F6](SPEC.md#f6-geiger-signal-and-hunt-signal-hunt)) |
| [components/06_UI_UX.md](components/06_UI_UX.md) | The look: palette, type, motion, copy, surfaces |
| [Liam's handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md) | Liam's effect: an object-space tile that scrolls in X and Y, a local seamless-tile step, an optional AI edit. Arrived 22:55; how we use it: [INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md) |

## Where things live

```
Assets/BendReality/
  Docs/          <- you are here (planning docs)
  Scripts/
    Core/        <- BendRealityTypes.ts (shared contract), AppController*                  (Harry + Claude)
    Capture/     <- shape scan: GuidedObjectScan, RightCameraAim, CubeSizeHandle,
                    ImageEncoder (shared)                                                  (Harry + Liam; frozen)
    SkinCapture/ <- texture catch + splice: SkinGrab.ts (Julia's, ported), SkinMixer.ts    (Claude, Julia)
    Generation/  <- Snap Cloud / Meshy providers, SnapCloudConfig, MeshyUploadTest         (Harry)
    Download/    <- SkinPreview.ts: the triplanar skin                                     (Harry)
    Hunt/        <- GeigerCounter, DosimeterUI, HuntMath, GeigerTarget, WallSeeker,
                    PortalLite*, Emerge*, TilePayoff*                                      (Claude)
    Skin/        <- Liam's skin from his MD: TilePixels.ts (ported 23:02), SeamlessTile*   (Claude)
    Game/*       <- DirectorPanel*                                                         (Claude)
    Portal/*     <- Sofya's rift (PortalModule), new files only                            (Sofya)
    UI/          <- BRTheme.ts: the shared look for every stage; FlowHUD*                  (Harry + Claude)
  Audio/         <- SkinGrab/ (glitter, shutter click), Geiger/ (click_01-04, roar_loop, alarm, lock,
                    portal_open = the rift whoomp)
  Demo/*         <- banked hero GLB + 2 spare swatch PNGs
  Materials/     <- TriplanarSkinPreview, SkinGrab/ (ink, card, crop texture),
                    SkinLayers* (Liam's layered skin), Portal/*
  Prefabs/  Models/  Textures/TestPhotos/

supabase/        <- Snap Cloud backend: migrations + the `meshy` edge function (repo root, Harry)
AtomS3Hack/      <- AtomS3R firmware, PlatformIO (repo root, Roland)
tools/           <- meshy-bench: Meshy and Snap Cloud benchmarks
```
`*` = planned, not created yet (folder or file).

**Shared contract:** `Scripts/Core/BendRealityTypes.ts` holds the stage enum, the game-loop types (`WallHit`, `Asset`,
`PortalModule`, `PayoffModule`), the provider interface and the tuning constants. Change it additively, on `staging`,
and tell the team. **Shared look:** `Scripts/UI/BRTheme.ts`.

## Working rules for the team (and every Claude)
- **Build every stage's UI from `BRTheme.ts`** (UIKit at runtime, like the guided scan panel). Restyle there, never
  per stage. Harry cares a lot about one cohesive UI.
- **Only Harry edits `Scene.scene`** and merges into `staging`. Ship prefabs and new files only; Harry adds the one
  instance.
- New files go under `Assets/BendReality/<Kind>/`. Never under `Packages/`.
- Each component owns its folder under `Scripts/`. Talk to other modules only through the types in
  `BendRealityTypes.ts` and AppController. The portal and payoff plug into slots and are never imported.
- Every module needs an **editor path**, because the camera and real wall hits only work on device.
- No API keys in the project: the repo is public. The Meshy key lives only in Snap Cloud.
- Read [INTEGRATION.md](INTEGRATION.md) before your first merge. PRs go into `staging`; `main` only gets `staging` once
  it works on device.
- Check [TASKS.md](TASKS.md) before building something a teammate may already have made.
- Nothing new after the 10:15 freeze.
