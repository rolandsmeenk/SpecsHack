# Integration: branches, merging, and plugging the parts together

Read this before your first merge. The short version is in §1. Everything else explains it.
Updated 10 Dec, 23:05, for day 2 (Fri 11 Dec): the game loop. Portal, payoff and Liam's skin: §10.

## 0. Branches: feature → `staging` → `main`
```
harry/game-loop      ─┐
julia/skin-grab-tune ─┤   PR    ┌──────────┐  tested on device  ┌──────┐
sofya/portal         ─┼───────▶ │ staging  │ ─────────────────▶ │ main │
harry/<fix>          ─┘         └──────────┘     (Harry)        └──────┘
                        ◀── merge staging into your branch
```
- **`staging`** is where everything comes together. Open your PRs into `staging`, and merge `staging` into your
  branch to stay current.
- **`main`** only gets `staging` once that has been **tested on device**. Nobody opens a PR into `main` from a feature
  branch. The integrator merges `staging` → `main` (§7).
- So `main` is always the last version that worked on Specs: the one to demo, and the one to fall back to.

## 1. The rules
**Day 2:** only Harry edits `Scene.scene` and merges into `staging`. Everyone else ships prefabs and new files only.
Every stage's UI is built from `Scripts/UI/BRTheme.ts`.

1. **One person, one branch, one folder.** Work on your own branch, in your own `Scripts/<Feature>/` and
   `Prefabs/<Feature>/` folders (table in §2). Don't edit someone else's folder: ask them.
2. **Your feature is a prefab.** Put your scripts and objects in a prefab. `Scene.scene` only gets one instance of it,
   and Harry adds it.
3. **Never hand-merge `Assets/Scene.scene`.** If it conflicts, keep `staging`'s copy, then re-add the prefab in
   Lens Studio (§5).
4. **Change the shared contract on `staging` first.** If you change `Scripts/Core/BendRealityTypes.ts`, put it in a
   small PR of its own and tell the team in chat, so everyone pulls it before writing code against it (§4).
5. **Talk to other features only through AppController,** using the plug points in §3 and §10.
6. **Every feature runs on its own.** Each one has a stub or mock for its inputs, so you never wait for someone else's
   branch (§6).
7. **No secrets in the project.** The repo is **public**. API keys go in Snap Cloud function secrets, never in an
   Inspector field (Inspector values are saved into `Scene.scene`).
8. **Merge `staging` into your branch every couple of hours.** Merge your branch back to `staging` in small pieces,
   through a PR, after the smoke test in §8. `staging` goes to `main` only after a device test (§0).

## 2. Who owns what (day 2)

| Track | Owner | Branch | Owns these paths | Gate |
|---|---|---|---|---|
| Integration: AppController, FlowHUD, Director, `Scene.scene`, merges | Harry (+ Claude) | `harry/game-loop` → `staging` | `Scripts/Core/`, `Scripts/UI/`, `Scripts/Game/`, `Assets/Scene.scene` | merge tonight after a Preview click-through |
| Scan (frozen for the film) | Harry + Liam | `staging` | `Scripts/Capture/`, `Prefabs/Guided Object Scan.prefab` | copy edits only |
| Texture catch: SkinGrab + SkinMixer (port of PR #6) | Claude porting; Julia co-author, tunes on device at 09:10 | `harry/game-loop`, then `julia/skin-grab-tune` | `Scripts/SkinCapture/`, `Prefabs/Skin Grab.prefab`, `Materials/SkinGrab/`, `Audio/SkinGrab/` | 09:45 |
| Generation: headless hooks | Harry (Claude builds the hooks, T5b) | `harry/game-loop` | `Scripts/Generation/`, `Scripts/Download/`, `/supabase/` | Gate 0, 09:30 |
| Geiger hunt (counter, target, wall seeker) + PortalLite, Emerge, TilePayoff | Claude | `harry/game-loop` | `Scripts/Hunt/`, `Audio/Geiger/` | walk tests by 10:15 |
| Rift (portal) | Sofya; PortalLite fallback (Claude) | `sofya/portal` | `Scripts/Portal/`, `Prefabs/Portal.prefab`, `Materials/Portal/` | Gate 1, 09:50 |
| Liam's skin (layered A + B, scrolling) | Liam explains in his MD; Claude builds it (T11) | `harry/game-loop`, or a branch off `staging` | `Scripts/Skin/`, the layered skin material in `Materials/` | Gate 1, 09:50 |
| Wrist buzz (optional mirror of the Geiger) | Roland | `roland/rumble` (not merged) | `/AtomS3Hack/`; the HapticMirror adapter | go/no-go 10:15 |

**Shared by everyone, change only on `staging` and announce it:** `Scripts/Core/BendRealityTypes.ts`,
`Scripts/UI/BRTheme.ts`, `Assets/Scene.scene` (Harry only), `Packages/`, `BaseTemplateWithExamples.esproj`, and project
settings such as Experimental APIs.

**One look.** Build every stage's UI from `BRTheme.ts`, like the scan panel; Harry cares a lot about this ([06](components/06_UI_UX.md#why-one-design-language)).

## 3. The plug points
Everything goes through AppController, which is the only code that changes `AppStage`. Each row below is a contract. If you
want to change one, see §4. The full state machine is in [ARCHITECTURE §3](ARCHITECTURE.md#3-state-machine-appstage).

| From → to | What | How | Type | Stub for working alone |
|---|---|---|---|---|
| Scan → AppController | 4 shape photos | Brew it calls `PhotoReceiver.submitCapturedViews(views, sample)`. AppController starts generation without awaiting it and resolves `true` | `CapturedView[]`: front, left, back, right | `previewDemo` + the `dog_*` test photos |
| AppController → generation | start, then the loaded shape | `MeshyUploadTest.submitCapturedViews` (not awaited), then `onShapeLoaded(obj, generationId)` or `onFailed(msg)` (⬜ hooks) | `SceneObject`, `string` | `reuseGenerationId`: a stored shape, no credits |
| SkinGrab → AppController | 2 textures | `onTextureCaptured({slot, texture})` per catch; `onPairReady([A, B])` on the SPLICE pinch | `GrabbedSkin`; `Texture[]` (256², CPU-readable) | `testSkins`, `grabCentre()` |
| AppController → SkinMixer | the hybrid | `combineSkins(A, B)` | `Texture` (512², seamless) | `brick.png` + any second PNG |
| Geiger → AppController | where the rift opens | `GeigerCounter.onArrived` | `WallHit` | `simYawDeg`, `simDistanceCm`, `debugFakeWallCm` |
| AppController → portal | open the rift | `portalSlot.open(hit, asset, done)` → `done(anchor)` | `PortalModule` | the fake Asset (§10) |
| AppController → payoff | reality bends | `payoffSlot.play(asset, hit, anchor, done)` → `done()` | `PayoffModule` | the fake Asset (§10) |
| AppController → everyone | stage, asset | `onStageChanged`, `onAssetReady` | `AppStage`, `Asset` | Director buttons |

Events use Interaction Kit's `Event` (`import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"`).
Keep the `Event` private, expose `event.publicApi()`, and fire it with `event.invoke(arg)`.

The v0.2 additions planned here (`ModelResult`, `GenerationService.startShape` / `submitSkin`, `WallPlacer`,
`HapticsLink`) are **cut until after the film**. The hooks on `MeshyUploadTest` are enough.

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
- **`Scene.scene` conflicts:** keep `staging`'s copy, then re-add the prefab:
  ```sh
  git merge origin/staging                   # on your branch
  git checkout --theirs Assets/Scene.scene   # during this merge, "theirs" means staging
  git add Assets/Scene.scene && git commit
  ```
  Then Harry opens the project, re-adds the prefab instance, sets its inputs, saves, and commits.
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
Every module needs an editor path, because the camera, real wall hits and the wrist buzzer only work on device.

| Feature | Runs in Preview with |
|---|---|
| Scan | `GuidedObjectScan`'s `previewDemo`, plus the `dog_*` test photos |
| Texture catch | SkinGrab's `testSkins` (slot n is cut from test skin n) or `grabCentre()`; Director Test textures |
| Generation | Preview's sample photos show `reuseGenerationId`'s stored shape, no credits; Director Cached shape |
| Geiger hunt | `simYawDeg`, `simDistanceCm`, `simulateReady`, and `debugFakeWallCm` for a fake wall; Director Force signal |
| Portal, payoff | the fake Asset in §10 (`Models/Pipe.glb` + `brick.png`); Director Open rift here / Replay payoff |
| Wrist buzz | nothing: the Lens is complete without it |

## 7. Merge order and cadence
- **Day 2 merge order:** see [DAY2_PLAN.md, Merge order](DAY2_PLAN.md#merge-order). One merge at a time, by Harry,
  with the smoke test (§8) after each.
- **Starting your branch (once):**
  ```sh
  git fetch origin
  git switch -c julia/skin-grab-tune origin/staging  # your branch name from §2
  git push -u origin julia/skin-grab-tune
  ```
- **Staying current:** merge `staging` into your branch every ~2 h, and right after any contract change is merged
  (`git fetch origin && git merge origin/staging`).
- **Merging back:** open a PR into **`staging`** (not `main`) when your feature works on its own with its stubs. Keep
  PRs small. The integrator runs the smoke test (§8) and merges.
- **Promoting to `main`:** when `staging` has been tested on device (the device checks in §8), the integrator merges it
  into `main` with a PR from `staging` → `main`. Nothing else goes into `main`.

## 8. Smoke test (after every merge to `staging`)
- [ ] The project opens with no "missing asset" or "missing script" errors.
- [ ] TypeScript compiles cleanly.
- [ ] Preview in demo mode runs `Title` → `Caught` with no red lines in the Logger (Director jumps allowed).
- [ ] Each hand-off logs one `[BR] <stage> …` line, so a broken link is easy to spot.
- [ ] No `[SkinGrab] Camera refused`, `Camera start returned` or `Photo missed` in the Logger.
- [ ] The guided scan still works on its own.
- [ ] **Before `staging` → `main`:** run it on device with Experimental APIs on, and check the features that changed
      since the last promotion.

## 9. If something won't plug together
1. Check the types in `BendRealityTypes.ts` first. Most mismatches are a field one side fills in and the other
   doesn't (for example `base64Jpeg` left empty).
2. Check the tagged `[BR]` log lines to see which hand-off didn't fire.
3. Ask the owner of the receiving end. Don't patch their code on your branch.

## 10. 09:00 plug-ins: portal and payoff
Sofya's rift plugs into `portalSlot` on AppController, and a teammate's payoff, if any, into `payoffSlot`. Ours fill
the slots until theirs pass Gate 1 (09:50): **PortalLite** + **Emerge** for the rift, **TilePayoff** for the payoff.
Liam's skin is not a slot: AppController puts it on the object at the asset-ready join ([below](#liams-skin-built-from-his-md)).
Either way the climax never depends on unpushed code.

### The contract
From `Scripts/Core/BendRealityTypes.ts`, word for word. It compiles; additive only (§4).
```ts
/** Where the hunt ended: a vertical, user-facing surface. World space, cm. */
export interface WallHit {
  position: vec3
  /** Unit normal pointing out of the wall, toward the wearer (|normal.y| < 0.25). */
  normal: vec3
  /** Head-to-hit distance when it was found. */
  distanceCm: number
}

/** The finished object, handed to the portal and the payoff. */
export interface Asset {
  generationId: string
  /** Disabled until the portal shows it. About 35 cm, centred on its base. You may re-parent and enable it. */
  model: SceneObject
  /** Size of the model's bounds in cm. */
  sizeCm: vec3
  /** The spliced hybrid: 512² seamless (mirrored 2×2) RGBA8, CPU-readable. */
  skin: Texture
  /** The two catches it was spliced from (256² each), kept for layered or animated skins. */
  skinA: Texture
  skinB: Texture
  /** The skin material on the model (a TriplanarSkinPreview clone). Reuse it for wall tiling. */
  material: Material
  /** Display name, e.g. "RUST × MOSS". */
  name: string
}

/** A rift on the wall. Implemented by PortalLite (ours) or Sofya's portal. */
export interface PortalModule {
  /** Open on `hit`; call `done(anchor)` once open. `anchor` sits on the wall, +Z out of it. */
  open(hit: WallHit, asset: Asset, done: (anchor: SceneObject) => void): void
  close(): void
  /** True if the module plays the object's emergence itself (otherwise Emerge.ts does). */
  emerges?: boolean
}

/**
 * The "reality bends" effect. Implemented by PayoffDeck (one effect per round from BR_Payoffs' children), each effect
 * under it, and TilePayoff (the fallback when payoffSlot is empty). Rules (Docs/INTEGRATION.md §11):
 * - play() starts it. Call done() exactly once, by about 5 s after play() (AppController's watchdog stops it at 6 s;
 *   PayoffDeck calls done() itself at 5.5 s). Never call done() synchronously inside play().
 * - After done() the visuals may stay in the room through the Caught card. stop() comes on Again, Done, Reset, the
 *   Director's Replay payoff and Next effect, and the watchdog.
 * - stop() is idempotent and safe at any moment, mid-play too: cancel every timer and event, destroy everything the
 *   effect made, and never touch asset.model itself (it is the trophy), only copies (PayoffKit.cloneModel).
 *   A second play() while one is running stops the first.
 * - Copies of the model: at most PayoffKit.cloneBudget(asset, wanted) (up to about 24, under 400k triangles with the
 *   trophy), sharing asset.material; never clone a material per copy.
 * - Keep reality recognisable: real scale, physical behaviour, seamless skins (skinA / skinB), no abstract tile grids.
 */
export interface PayoffModule {
  play(asset: Asset, hit: WallHit, anchor: SceneObject, done: () => void): void
  stop(): void
}
```

### How the slots work
- AppController has `@input @allowUndefined portalSlot: ScriptComponent` and `payoffSlot: ScriptComponent`.
- **Duck-typed, never imported.** AppController checks `typeof (c as any).open === "function"` (`play` for the
  payoff) and calls it. It never imports your file, so your code can't break our compile.
- Your script implements the interface. Import the types from `Scripts/Core/BendRealityTypes.ts` and colours from
  `Scripts/UI/BRTheme.ts`; don't change either.
- **Empty slot = ours** (PortalLite / TilePayoff, or the T7 stub until they land: it places the model at the wall and
  skips the payoff). Harry adds your one prefab instance to `Scene.scene` and drags its script into the slot.

### Call order
1. **LOCK** → `portal.open(hit, asset, done)`. Build everything under one anchor at `hit.position`, facing
   `hit.normal`. Call `done(anchor)` once it's open: `anchor` sits on the wall, +Z out of it.
2. If `emerges` is true, you play the object coming out. Otherwise `Emerge.ts` tweens `asset.model` out of the anchor.
   `asset.model` is disabled: re-parent it with `setParentPreserveWorldTransform`, then enable it.
3. **Grab or 3 s** → `payoff.play(asset, hit, anchor, done)`. Call `done()` when it's finished. AppController moves on
   after 6 s anyway.
4. `close()` and `stop()` must be safe to call at any time, and twice.

### Where your files go
| | Portal (Sofya) | Payoff (a teammate's, if any) | Liam's skin (Claude) |
|---|---|---|---|
| Scripts | `Scripts/Portal/` | `Scripts/Effects/` | `Scripts/Skin/` |
| Prefab | `Prefabs/Portal.prefab` | `Prefabs/Payoff_<Name>.prefab` | none: AppController applies it |
| Materials, shaders | `Materials/Portal/` | `Materials/Effects/` | the layered skin material in `Materials/` |

### Rules
- **Prefab only, new files only.** No `Scene.scene`, no edits to existing files or to other people's `.meta`, no
  package installs.
- **Bright and unlit only.** Specs' display is additive: black is see-through, so a dark hole shows as nothing. Give the
  rift a white-hot core, never a void.
- **Size and time.** Portal ≤ 70 cm across (it's filmed from about 1.7 m). Payoff: done() by about 5 s, copies within
  `cloneBudget` ([§11](#11-adding-a-payoff-effect-for-liam)).
- **Use the Asset's textures.** `asset.skin` is the hybrid. `asset.material` is the triplanar clone on the model: reuse
  it for wall tiling. `asset.skinA` and `skinB` are the two catches, for layered or animated skins. Never edit
  `TriplanarSkinPreview.graphShader`: duplicate it into your own Materials folder.
- **One look.** Rift Magenta (`BR_COLOUR.magenta`) is the colour of bending. All UI hides during the rift, emerge and
  payoff.

### Test it on its own first
Your module must run in its own Preview against a fake Asset before it touches the game:
```ts
// Test only: a fake wall 170 cm ahead and a fake Asset, so the module runs without the game.
const cam = camera.getTransform()                                     // the world camera
const hit: WallHit = {
  position: cam.getWorldPosition().add(cam.back.uniformScale(170)),  // back = where the camera looks
  normal: cam.forward,                                                // out of the wall, toward you
  distanceCm: 170,
}
const asset: Asset = {
  generationId: "fake",
  model: pipe,                              // an instance of Models/Pipe.glb, disabled
  sizeCm: new vec3(35, 35, 35),             // or measure the instance
  skin: brick, skinA: brick, skinB: brick,  // Textures/TestPhotos/brick.png
  material: brickMaterial,                  // any material showing brick.png
  name: "BRICK × BRICK",
}
portal.open(hit, asset, (anchor) => print("[Portal] open"))
```

### If your code can't take this shape
Claude writes a 20-line adapter script on your prefab that implements the interface and calls your API. Your internals
stay untouched.

### Liam's skin: built from his MD
- **Arrived 22:55:** [Object Reprojection and Seamless Tile Handoff.md](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md) ("Implementation handoff for
  Harry"). It has no author line; the port (`Scripts/Skin/TilePixels.ts`) credits Liam's prototype.
- **What it is: a skin, not a payoff.** One tile projected in object space (triplanar) and scrolled in X and Y by the
  shader (`scrollSpeedX`, `scrollSpeedY`); a local step that crops the tile and blends its wrap edges so it repeats; and
  an optional OpenAI image edit through Remote Service Gateway, kept only if it passes seam and material checks. It ran
  in Preview only (its §8).
- **What we build (T11, then M3 on device):** the local tile (`TilePixels.ts`, ported at 23:02; `SeamlessTile.ts`
  next) and a layered material with A and B on the object, each scrolling its own way (`Materials/SkinLayers`, being
  built). That's why the Asset carries `skinA` and `skinB`.
- **Plug point:** AppController applies the layered skin at the asset-ready join. Its `skinMaterial` input points at
  the layered material, and `asset.skinA` / `skinB` go into the material's two texture params (about 10 lines in
  AppController, Harry + Claude). With it off, the static hybrid (`applyPreviewSkin`) stays.
- **No payoff in the MD.** `TilePayoff` fills `payoffSlot` unless Liam has a payoff too.
- **Open question for Harry:** the Gateway edit needs a Remote Service Gateway 4.0.0 install and an OpenAI token in a
  `RemoteServiceGatewayCredentials` component. That clashes with "no package installs" (Rules above), the public repo
  (no keys), the cut of AI image fusion ([SPEC §7](SPEC.md#7-scope)) and "never say AI" (F9.4). Take only the local
  tile and the scrolling shader, and keep the Gateway edit out of the film? The port leaves it unwired so far.
- **Ask to Liam:** is this the one effect you'd film? Did it ever run on Specs? Is there a payoff too?
- **Fallbacks stay:** the static hybrid skin on the object; TilePayoff for the payoff.

### Sofya's portal
- `sofya/portal` still has no commits. A Slack message drafted for her explains how to commit and push it tonight.
- At 09:00 she wraps it as `Prefabs/Portal.prefab` with a script implementing `PortalModule`: bright inside, about
  70 cm across.
- PortalLite stays the fallback. Hers is preferred if it passes Gate 1.

### Gate 1 (09:50): what Harry checks
- The diff is new files only, in the folders above.
- It runs on its own against the fake Asset.
- On Specs, through the slot (Director Open rift here or Replay payoff, with the cached shape): bright, inside the size
  and time limits, no visible frame drop on the Performance Overlay. A payoff must also beat TilePayoff on the capture,
  and Liam's skin must beat the static hybrid.
- **Pass:** it stays in. **Fail:** Harry removes the instance and ours stays, no debate. Theirs can still be filmed as
  B-roll.

## 11. Adding a payoff effect (for Liam)
Added 11 Dec, 02:40. The payoff slot holds **PayoffDeck** (`Scripts/Payoff/PayoffDeck.ts`) on `BR_Payoffs`; it plays
one effect per round, so every round bends reality a different way. TilePayoff stays the fallback when the slot is empty.

**In the scene since 11 Dec, 10:30:** `BR_Payoffs` (PayoffDeck, AppController's `payoffSlot`) with `BR_Takeover`, `BR_Spill`
and `BR_FaceBomb`, played in that order. All three run clean in Preview (FaceBomb shows its orbit fallback: Preview has
no faces); not yet tried on Specs.

**The contract** (`PayoffModule` in `BendRealityTypes.ts`, quoted in §10):
- `play(asset, hit, anchor, done)` starts it. Call `done()` **exactly once, by about 5 s**, never inside `play()` itself.
  The deck calls it for you at 5.5 s if you forget; AppController's watchdog stops everything at 6 s.
- After `done()` your visuals **may stay** through the Caught card. `stop()` comes on Again, Done, Reset, the Director's
  Replay payoff and Next effect, and the watchdog.
- `stop()`: safe at any moment and any number of times. Cancel every timer, destroy everything you made. **Never touch
  `asset.model`** (it's the trophy): work on copies from `cloneModel()`. A second `play()` stops the first.
- Copies: at most `cloneBudget(asset, wanted)` (≤ 24, ≤ 400k triangles with the trophy; the banked shape is 20k
  triangles, so 19 fit). They share `asset.material`: never clone a material per copy.

**Start from the template.** Copy `Scripts/Payoff/PayoffTemplate.ts` to `Scripts/Payoff/<Name>Payoff.ts`, rename the
class and its `[Tag]`, and replace the show. It already uses the kit (`Scripts/Payoff/PayoffKit.ts`): `wallBasis` /
`wallPoint` (wall space in cm, +Z out of the wall), `findFloor` / `quickFloor` (World Query on Specs, head − 150 cm in
Preview), `cloneModel`, `cloneBudget`, `PayoffClock` (`after`, `onFrame`, `tween`, `own`, `cancelAll`), `SeededRandom`,
easings, `stepBody` (fall, bounce, rest), `makeRoot`, `pickSkin`, `evenSkin` (a catch with its photo lighting evened out, for
big real-scale repeats), `quadMesh`, `unlitMaterial`. Two traps:
- Write `@input` defaults as **number literals** (`count: number = 3`). Lens Studio reads them from the source text; a
  constant (`= DEFAULTS.count`) is stored as 0. Treat 0 or less as "use the default" in code as well.
- Make every timer through your `PayoffClock` so `stop()` is one `clock.cancelAll()` plus one `destroyObject(root)`.

**Add it to the deck** (Harry or Claude, in `Scene.scene`):
1. Under `BR_Payoffs` (the object with PayoffDeck), add a child named `BR_<Name>` (e.g. `BR_Spill`) with your script.
   The deck logs it as `[Deck] playing Spill (2/3)`.
2. Leave the deck's `effects` list empty to use the children in hierarchy order, or list the scripts in the order you
   want. Disable a child to drop it from the rotation.
3. After adding the component, read its inputs back in the Inspector and set them explicitly (a new component can keep
   stale values from the `.ts.meta`).

**Choosing what plays.** The deck plays the same effect on a Director Replay payoff and moves on only when a round ends
(Again, Rescan, Done, Reset after a payoff) or on the Director's **Next effect** (which replays at once in Emerge,
Payoff or Caught). The Director's status line shows `FX <NAME>`. For filming, set the deck's `pinIndex` to the effect's
index (0 = first); −1 cycles. `startIndex` picks the first round's effect.

**The look (Harry's rule).** Reality must stay recognisable. Real scale, seamless on-surface re-skins with organic,
feathered, spreading edges, physical behaviour (things fall, land, pile, rest). Use the seamless catches
(`pickSkin(asset, "A" | "B")`, i.e. `asset.skinA` / `skinB`), not `asset.skin` (the mirrored 2×2 hybrid reads as a
kaleidoscope). No card grids, kaleidoscopes or abstract tiles: the weirdness is in **what happens** (twenty copies
pour out, the wall turns to rust, a stranger's face gets the object), never in an unreadable image. Specs is additive:
black is see-through, so fade by scaling colour, and keep what you draw bright and unlit.
