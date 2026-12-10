# Integration: branches, merging, and plugging the parts together

Read this before your first merge. The short version is in §1. Everything else explains it.

## 0. Branches: feature → `staging` → `main`
```
liam/shape-capture ─┐
julia/skin-capture ─┤   PR    ┌──────────┐  tested on device  ┌──────┐
harry/...          ─┼───────▶ │ staging  │ ─────────────────▶ │ main │
sofya/portal       ─┤         └──────────┘   (integrator)     └──────┘
roland/ble-haptics ─┘   ◀── merge staging into your branch
```
- **`staging`** is where everything comes together. Open your PRs into `staging`, and merge `staging` into your
  branch to stay current.
- **`main`** only gets `staging` once that has been **tested on device**. Nobody opens a PR into `main` from a feature
  branch. The integrator merges `staging` → `main` (§7).
- So `main` is always the last version that worked on Specs: the one to demo, and the one to fall back to.

## 1. The rules
1. **One person, one branch, one folder.** Work on your own branch, in your own `Scripts/<Feature>/` and
   `Prefabs/<Feature>/` folders (table in §2). Don't edit someone else's folder: ask them.
2. **Your feature is a prefab.** Put your scripts and objects in a prefab. `Scene.scene` only gets one instance of it,
   under the `BendReality` root.
3. **Never hand-merge `Assets/Scene.scene`.** If it conflicts, keep `staging`'s copy, then re-add your prefab in
   Lens Studio (§5).
4. **Change the shared contract on `staging` first.** If you change `Scripts/Core/BendRealityTypes.ts`, put it in a
   small PR of its own and tell the team in chat, so everyone pulls it before writing code against it (§4).
5. **Talk to other features only through AppController,** using the plug points in §3.
6. **Every feature runs on its own.** Each one has a stub or mock for its inputs, so you never wait for someone else's
   branch (§6).
7. **No secrets in the project.** The repo is **public**. API keys go in Snap Cloud function secrets, never in an
   Inspector field (Inspector values are saved into `Scene.scene`).
8. **Merge `staging` into your branch every couple of hours.** Merge your branch back to `staging` in small pieces,
   through a PR, after the smoke test in §8. `staging` goes to `main` only after a device test (§0).

## 2. Who owns what

| Feature | Owner | Branch | Owns these paths | Doesn't touch without asking |
|---|---|---|---|---|
| 1 Shape capture (4 views + UX) | Liam | `liam/shape-capture` | `Scripts/Capture/`, `Prefabs/Capture/` (+ existing `Guided Object Scan.prefab`) | |
| 2 Skin capture + crop | Julia | `julia/skin-capture` | `Scripts/SkinCapture/`, `Prefabs/SkinCapture/`, `Textures/TestPhotos/skin_*` | `Scripts/Capture/` (Liam's; `ImageEncoder.ts` is shared, so call it, don't change it) |
| 3 Generation, Snap Cloud, download | Harry | `harry/meshy-snapcloud` | `Scripts/Generation/`, `Scripts/Download/`, `/supabase/`, `Assets/BendReality/SnapCloud/` | |
| 4 Wall detection + display | Sofya | `sofya/portal` | `Scripts/Wall/`, `Prefabs/Wall/`, `Models/` stand-in GLBs | |
| 5 BLE + haptics | Roland | `roland/ble-haptics` | `Scripts/Haptics/`, `/AtomS3Hack/`, `Audio/` | |
| Glue | Harry (proposed integrator) | `staging` (→ `main`) | `Scripts/Core/AppController.ts`, `Assets/Scene.scene`, shared UI (`FlowPanel`, `ProgressUI`, Debug/Demo panel) | |

**Shared by everyone, change only on `staging` and announce it:** `Scripts/Core/BendRealityTypes.ts`,
`Assets/Scene.scene`, `Packages/`, `BaseTemplateWithExamples.esproj`, and project settings such as Experimental APIs.

Each owner also builds the UI for their own stage (Liam the capture HUD, Julia the crop frame, Sofya the wall HUD),
inside their own prefab.

## 3. The plug points
Everything goes through AppController, which is the only code that changes `AppStage`. Each row below is a contract. If you
want to change one, see §4.

| From → to | What | How | Type in `BendRealityTypes.ts` | Stub for working alone |
|---|---|---|---|---|
| Liam → Harry | 4 shape photos | `ShapeCapture.onComplete` → AppController → `GenerationService.startShape(views)`. Fires **as soon as the 4th photo is taken**, before the skin step | `CapturedView[]`: front, left, back, right, with `base64Jpeg` filled in | Harry: Inspector test photos (`Textures/TestPhotos/dog_*`). Liam: log the views, or keep using `MeshyUploadTest.submitCapturedViews` |
| Julia → Harry | 1 cropped square skin photo | `SkinCapture.onComplete` → AppController → `GenerationService.submitSkin(skin)`. Can come before **or** after the shape is done | `SkinCapture` whose `texture` is the cropped square (sent as PNG; `base64Jpeg` isn't used) | Harry: a test skin photo. Julia: show the crop on a quad |
| Harry → UI | progress | `GenerationService.onJobUpdate` | `GenerationJob` (`phase` Shape or Skin, `progress` 0–100) | |
| Harry → Sofya | the 3D model | `GenerationService.onModelReady` → AppController → `WallPlacer.beginGhost(result.object)`. Fires twice: the untextured **shape**, then the final **skinned** model, which replaces it in the same pose | `ModelResult` (**new**, below) | Sofya: any GLB or prefab, e.g. a cube, scaled so its longest side is 35 cm |
| Harry → Roland | ready / generating | AppController → `HapticsLink.send({command: ModelReady})`, or `Generating` | `HapticMessage` | Roland: heartbeat and gaze-triggered reveal in Preview |
| Sofya → Roland | wall distance | `WallFinder.onWallSample` → AppController → `HapticsLink.send({command: Proximity, intervalMs: proximityIntervalMs(d)})`. `onLockChanged(true)` → `WallLocked` | `WallSample` | Roland: a debug distance slider. Sofya: log the samples |
| AppController → everyone | stage | `AppController.onStageChanged` | `AppStage` | |

Events use Interaction Kit's `Event` (`import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"`).
Keep the `Event` private, expose `event.publicApi()`, and fire it with `event.invoke(arg)`.

**Contract additions (Harry lands these on `staging` first):**
```ts
/** A downloaded, normalised model. Phase Shape = untextured, Skin = final. */
export interface ModelResult {
  generationId: string
  phase: GenerationPhase
  /** Disabled until the receiver shows it. Centred on its bounds; longest side = TUNING.model.targetSizeCm. */
  object: SceneObject
  /** Size of the normalised bounds in cm, so the wall placer can offset by half the depth. */
  sizeCm: vec3
  /** Stable Snap Cloud URL of the GLB. */
  url: string
  bytes?: number
}
```
`GenerationService` changes from `start(views, skin)` to `startShape(views)` + `submitSkin(skin)`, because the shape
now starts before the skin is captured. See [02_Generation.md](components/02_Generation.md#lens-side).

## 4. Changing the shared contract (`BendRealityTypes.ts`)
- Make **additive** changes only: new fields (optional where you can), new types, new enum values. Don't rename or
  delete anything someone else uses.
- Branch off `staging` as `<you>/contract-<thing>`, make only that change, open a PR into `staging`, and post in the
  team chat. Merge it quickly. Everyone then merges `staging` into their branch.
- The `BLE` UUIDs and `HapticCommand` bytes must match the firmware. Roland owns that block.

## 5. Lens Studio files: the hard part
Lens Studio's scene, prefab and `.meta` files are YAML full of UUID references. `.gitattributes` names a
`lens-studio-yaml-merge` driver, but **nobody has it configured**, so Git falls back to a plain text merge. A text
merge can "succeed" and still leave a broken scene (references that point nowhere, or duplicate IDs).

- **Before** switching branches, pulling or merging, save and close the project in Lens Studio. It rewrites files
  when it saves, and that can undo a merge.
- **`Scene.scene` conflicts:** keep `staging`'s copy, then re-add your prefab:
  ```sh
  git merge origin/staging                   # on your branch
  git checkout --theirs Assets/Scene.scene   # during this merge, "theirs" means staging
  git add Assets/Scene.scene && git commit
  ```
  Then open the project, drag your prefab under `BendReality`, set its inputs, save, and commit.
- **Prefab conflicts:** prefabs belong to one owner, so this shouldn't happen. If it does, keep the owner's version.
- **`.meta` files:** commit every `.meta` with its file. Never delete or regenerate someone else's `.meta`, because the
  UUID inside is what scenes and prefabs point at. A missing `.meta` means "Missing reference" for everyone else.
- **After every merge:** open the project and check the Logger for missing assets or missing scripts before you push.
- **Packages:** install packages on `staging` only, once, and announce it. (Snap Cloud needs no package: the Lens calls
  our function with plain `fetch`.)
  If two people install the same package on two branches, it gets two different IDs and the merge conflicts.
- **CLAD Collab** has been committing straight to `main`. Now that we're on branches, don't keep a Collab session
  syncing files into your working copy while you're on your branch, or other people's edits will end up in your
  commits.

## 6. Working alone: stubs and mocks
Every module needs an editor path, because the camera, BLE and real wall hits only work on device.

| Feature | Runs in Preview with |
|---|---|
| Shape capture | `GuidedObjectScan`'s `previewDemo`, plus test photos |
| Skin capture | an `@input testSkinPhoto` instead of the camera |
| Generation | Inspector test photos; `reuseGenerationId` to re-download a stored Snap Cloud shape without spending credits (Skin only then puts the photo skin on it, free); Meshy's free test key (returns a sample model); or Demo mode (bundled GLB, no network) |
| Wall + display | a stand-in GLB, plus a `debugDistanceCm` slider instead of World Query |
| Haptics | a mock `HapticsLink` that logs `[Haptics] Proximity 340ms` |

## 7. Merge order and cadence
- **Starting your branch (once):**
  ```sh
  git fetch origin
  git switch -c liam/shape-capture origin/staging  # your branch name from §2
  git push -u origin liam/shape-capture
  ```
- **Staying current:** merge `staging` into your branch every ~2 h, and right after any contract change is merged
  (`git fetch origin && git merge origin/staging`).
- **Merging back:** open a PR into **`staging`** (not `main`) when your feature works on its own with its stubs. Keep
  PRs small. The integrator runs the smoke test (§8) and merges.
- **Promoting to `main`:** when `staging` has been tested on device (the device checks in §8), the integrator merges it
  into `main` with a PR from `staging` → `main`. Nothing else goes into `main`.
- **First integration, in pipeline order.** This order means each hand-off can be tested as soon as it lands:
  1. Harry: contract additions, an AppController skeleton, `SupabaseClient`, and the `BendReality` scene root.
  2. Harry: generation working end to end from test photos.
  3. Liam: real views → `startShape`. (This replaces the `GuidedObjectScan` → `TripoUploadTest` link.)
  4. Julia: real skin → `submitSkin`.
  5. Sofya: wall finder + display, receiving `ModelResult`.
  6. Roland: `HapticsLink` driven by AppController.

  If you're ready earlier, merge earlier, as long as the smoke test passes.

## 8. Smoke test (after every merge to `staging`)
- [ ] The project opens with no "missing asset" or "missing script" errors.
- [ ] TypeScript compiles cleanly.
- [ ] Preview with Demo mode runs Idle → Placed with no red lines in the Logger.
- [ ] Each hand-off logs one tagged line, so a broken link is easy to spot:
      `[BR] views → generation (4)`, `[BR] skin → generation`, `[BR] model ready Shape 1.1 MB`,
      `[BR] model ready Skin 4.8 MB`, `[BR] wall locked 1.9 m`, `[BR] haptic ModelReady`.
- [ ] **Before `staging` → `main`:** run it on device with Experimental APIs on, and check the features that changed
      since the last promotion. Same before each milestone (M1–M4 in [TASKS.md](TASKS.md)).

## 9. If something won't plug together
1. Check the types in `BendRealityTypes.ts` first. Most mismatches are a field one side fills in and the other
   doesn't (for example `base64Jpeg` left empty).
2. Check the tagged `[BR]` log lines to see which hand-off didn't fire.
3. Ask the owner of the receiving end. Don't patch their code on your branch.
