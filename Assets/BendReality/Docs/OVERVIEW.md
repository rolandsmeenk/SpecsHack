# Bend Reality: bird's-eye view

**Shape of one thing, skin of another.** On Specs, you walk around a real object while the Lens takes 4 photos
of it, then photograph and crop a second object's surface. Meshy turns the photos into a 3D model of the first
object wearing the second one's skin. A buzzer on your wrist tells you when it's ready and pulses faster as you
walk to a wall, where the hybrid object appears.

## The pipeline and who owns each part

```
 ┌───────────────────┐  4 photos (front, left, back, right)  ┌──────────────────────────────────┐
 │ 1 Shape capture   │ ────────────────────────────────────► │ 3 Generation        (Harry)      │
 │   (Liam)          │   generation starts straight away     │  Snap Cloud ─► Meshy             │
 └───────────────────┘                                       │  a. shape, no texture  (~1 MB)   │
 ┌───────────────────┐  1 cropped skin photo                 │     keeps running while the user │
 │ 2 Skin capture    │ ────────────────────────────────────► │     captures the skin            │
 │   + crop (Julia)  │   sent whenever it's ready            │  b. retexture with the skin      │
 └───────────────────┘                                       │  saved in Snap Cloud, downloaded │
                                                             └──────┬────────────────┬──────────┘
                                                      the 3D model  │                │ "model ready"
                                                                    ▼                ▼
                                             ┌───────────────────────┐  wall   ┌──────────────────────┐
                                             │ 4 Wall + display      │ ──────► │ 5 BLE + haptics      │
                                             │   (Sofya)             │ distance│   (Roland)           │
                                             │ find a wall, hang it  │         │ AtomS3R buzz / pulse │
                                             └───────────────────────┘         └──────────────────────┘
```

Every arrow goes through **AppController** (the glue in `Scripts/Core/`). Modules never call each other directly.
The exact hand-offs (types, methods, events) are in [INTEGRATION.md](INTEGRATION.md#3-the-plug-points).

| # | Feature | Owner | Branch | Code | Doc |
|---|---|---|---|---|---|
| 1 | Shape capture: 4 guided photos with a good UX flow | Liam | `liam/shape-capture` | `Scripts/Capture/` | [01](components/01_Capture.md) |
| 2 | Skin capture: photo + crop for the texture | Julia | `julia/skin-capture` | `Scripts/SkinCapture/` | [01](components/01_Capture.md#skin-capture-design) |
| 3 | Generation with Meshy, saving to Snap Cloud, download, file size | Harry | `harry/meshy-snapcloud` | `Scripts/Generation/`, `Scripts/Download/`, `/supabase/` | [02](components/02_Generation.md), [03](components/03_ModelDownload.md) |
| 4 | Vertical wall detection + display of the model (any model for now) | Sofya | `sofya/portal` | `Scripts/Wall/` | [05](components/05_WallDetection.md) |
| 5 | BLE link + haptics on the AtomS3R | Roland | `roland/ble-haptics` | `Scripts/Haptics/`, `/AtomS3Hack/` | [04](components/04_Haptics_AtomS3R.md) |
| – | Glue: AppController, scene root, Demo mode, merging to `staging` and promoting to `main` | Harry (proposed) | `staging` | `Scripts/Core/` | [INTEGRATION](INTEGRATION.md) |

## What happens, step by step

1. **Shape (Liam).** The user walks around the object. The Lens takes front, left, back and right photos.
2. **Generation starts at once (Harry).** The 4 photos go to our Snap Cloud backend, which asks Meshy for the
   **shape only** (no texture). That takes a minute or two, so it starts before the skin is captured.
3. **Skin (Julia).** Meanwhile the user frames a second object, crops it and confirms. The skin photo is sent
   as soon as it's confirmed.
4. **Retexture (Harry).** When the shape is done, Snap Cloud asks Meshy to retexture it with the skin photo.
   Every model is saved in Snap Cloud storage, and the Lens downloads it from there.
5. **Ready buzz (Roland).** The AtomS3R buzzes the "ready" pattern.
6. **Find a wall (Sofya + Roland).** The Lens looks for vertical surfaces. The buzzer pulses faster as the
   wall gets closer and locks at about 2 m.
7. **Hang it (Sofya).** The user points and pinches, and the hybrid object appears mounted on the wall.

## Tech in one line each
- **Specs + Lens Studio 5, TypeScript.** One scene, `Assets/Scene.scene`, with one root `BendReality`.
- **Meshy API** for multi-image → 3D and retexture. Its API key only lives in Snap Cloud, never in the Lens.
- **Snap Cloud** (Snap's hosted Supabase) for an edge function in front of Meshy, storage for photos and
  models, and a `generations` table. Managed with `supabase --profile snap …`.
- **M5Stack AtomS3R** (ESP32-S3) as a BLE peripheral driving a vibration motor. Firmware in `AtomS3Hack/`.

## Where we are (10 Dec, afternoon)
- ✅ Meshy creates a shape from 4 photos when called from the Lens (`MeshyUploadTest` on the test panel).
- ✅ The AtomS3R buzzes on a BLE write from Specs (compass firmware in `AtomS3Hack/`).
- 🟨 Guided 4-view capture (`GuidedObjectScan`) is being reworked.
- ✅ GLB size fixed by settings: the shape is 0.73 MB (was 24 MB) and the skinned model 4.26 MB, with about 40 s of
  generation in total (benchmarked from a laptop; not yet on Specs).
- ✅ The Meshy key lives only in Snap Cloud. The old one was revoked after it leaked in this public repo.
- ✅ The Snap Cloud pipeline works end to end from a laptop: 4 photos → shape → brick skin → both GLBs in our
  bucket in about 65 s. Next: the same from Specs (test panel, `useSnapCloud`).
- ⛔ Tripo is out of credits, so we use Meshy only.

## Read next
- [INTEGRATION.md](INTEGRATION.md): branches, merging, and how the parts plug together. **Read this before
  your first merge.**
- [TASKS.md](TASKS.md): everyone's task list.
- [SPEC.md](SPEC.md) and [ARCHITECTURE.md](ARCHITECTURE.md): the full flow, the state machine, and each module's public API.
- [RISKS_AND_DEMO.md](RISKS_AND_DEMO.md): spikes, risks, and the demo script.
