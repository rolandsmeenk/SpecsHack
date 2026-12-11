# Task board: day 2

Status: ⬜ todo · 🟨 doing · ✅ done · ⛔ blocked · – superseded. Updated Thu 10 Dec, 23:05.
Team meets **09:00 Fri 11 Dec**. Filming starts **11:00**.
Run of show (timelines, gates, merge order, shot list): [DAY2_PLAN.md](DAY2_PLAN.md). The game: [SPEC.md](SPEC.md).
The look and the copy: [06_UI_UX.md](components/06_UI_UX.md). How the portal, the payoff and Liam's skin plug in: [INTEGRATION §10](INTEGRATION.md#10-0900-plug-ins-portal-and-payoff).

**The loop:** scan a shape → catch two textures → splice → Geiger hunt → rift on a wall → the object comes through → reality bends.

**One UI.** Build every stage's UI from `Scripts/UI/BRTheme.ts`, like the scan panel; Harry cares a lot about this ([06](components/06_UI_UX.md#why-one-design-language)).

**Rules today:** only Harry edits `Scene.scene` and merges into `staging`. Ship prefabs and new files only. Code against
the contract in `Scripts/Core/BendRealityTypes.ts`.

## Tonight (Harry + Claude, hard stop 02:00)
Claude streams run in parallel: A = Geiger, B = SkinGrab, and Liam's skin (T11) since 23:00. Times and cut lines: [DAY2_PLAN.md](DAY2_PLAN.md#tonight-2245--0200).

| ID | Task | Owner | Status | Done when |
|---|---|---|---|---|
| T1 | Baseline hygiene. Remove the AiPreviewAgent Handler from `Scene.scene`. Rename the screenshot in Lens Studio to `TestPhotos/skin_sesame.png` (keeps its UUID) and commit it with its `.meta`. Add `Plugins/`, `temp/`, `**/spk_debug_key.pem` to `.gitignore`. Disable `CompassTrackerRoot`, `CompassMarkerTracking`, `Specs BLE Test Sender`. Push `harry/day1-end` at `72e59e1`. PR into `staging`, merge | Harry | ⬜ | `origin/staging` has the hygiene commit, Preview opens with no missing references, `harry/day1-end` is on GitHub |
| T2 | Contract: game-loop types in `BendRealityTypes.ts` (new `AppStage` values, `WallHit`, `Asset`, `PortalModule`, `PayoffModule`) and the shared theme `Scripts/UI/BRTheme.ts` | Claude | ✅ | Both compile (✅). Landing them on `staging` is merge step 2, by about 23:15 (⬜) |
| T2b | Plan docs (SPEC v0.3, this board, DAY2_PLAN, INTEGRATION §10, 06_UI_UX) and the team messages | Claude (Harry reviews) | ⬜ | Harry has posted the messages ([Asks](#asks-out-tonight)) |
| T3 | Geiger counter, in the Lens. SFX in `Audio/Geiger/`. `Scripts/Hunt/GeigerCounter.ts`: yaw error from the flattened gaze, log-Gaussian rate, Poisson clicks, LowLatency voice pool, LOCK with hysteresis, debug sliders. `GeigerTarget.ts`: Register wall + ±150° fallback. `WallSeeker.ts`: 3-ray fan, `debugFakeWallCm`. Text dosimeter + chevrons built from BRTheme | Claude | 🟨 since 22:45 | In Preview: `simulateReady` plays the alarm; `simYawDeg` 90° → 0° speeds the clicks from about 1 to 10 cps, CPM and chevrons follow; `debugFakeWallCm` set to 200 (default 280) with e < 12° fires `onArrived` |
| T4 | Skin Grab prefab, minimal, built by Claude through the Lens Studio MCP. Its UI is rebuilt at runtime from BRTheme, so it matches the scan panel | Claude (Harry reviews in Preview) | ⬜ | The prefab opens with no missing references; one disabled `BR_SkinGrab` instance at the top level, below `InteractionKit`; badge, cards and SPLICE look like the scan panel |
| T5 | `Scripts/SkinCapture/SkinMixer.ts`: `combineSkins(a, b)` → one 512² seamless skin (mirrored 2×2; checker, stripes or blobs mask) | Claude | ✅ | Done. Not in yet: the magenta seam, the brightness and saturation lift, a `seed` (T7). Timing is logged by SkinGrab (`[SkinGrab] Mixed in N ms`), not by SkinMixer |
| T5b | Hand-off hooks: `MeshyUploadTest` `onShapeLoaded` / `onFailed` / `detachModel()` / `headless`; `GuidedObjectScan.setReceiver` + scan copy | Claude | ⬜ | In Preview the hybrid goes on the stored dog shape via `applyPreviewSkin` (`reuseGenerationId`, no credits), seamless at tiling 2; the scan's Generate still works with no receiver |
| T6 | SkinGrab: port Julia's TextureGrab into `Scripts/SkinCapture/SkinGrab.ts` (Julia co-author; PR #6 ported, not merged). Spec: [SPEC F2](SPEC.md#f2-texture-catch-catch-skingrab) | Claude | 🟨 since 22:45 | In Preview, `begin()` + `testSkins` (or `grabCentre()` twice) fills 2/2; SPLICE fires `onPairReady` with two 256² textures; `end()` logs that the session stopped. **Cut line 01:15** |
| T7 | `AppController` (the only stage writer) + `FlowHUD` (title, strip, brewing chip, splice view, Caught, Error) + `DirectorPanel`, all from BRTheme. Demo mode. `portalSlot` / `payoffSlot`, duck-typed; with an empty slot a stub places the model at the wall and skips the payoff until PortalLite / TilePayoff land. A `seed` param in `combineSkins` for Director Pin seed. Fonts: Space Grotesk + Space Mono via FontSelector | Claude | ⬜ | Preview demo mode: Start → scan → Catch (`testSkins`) → SPLICE → Force signal → sliders → Open rift here → hybrid-skinned shape at the fake wall (stub or PortalLite) → Caught → Again, one `[BR]` line per stage |
| T8 | `PortalLite` + `Emerge`: unlit quad of the hybrid, white core, magenta rim with a back-ease, emerge tween | Claude | ⬜ | Open rift here in Preview shows rim, vortex and emerge; `done(anchor)` moves on to Payoff. **Cut line 01:40**: else first job at 09:00 |
| T10 | `TilePayoff` (`Scripts/Hunt/TilePayoff.ts`): about 12×9 runtime 25 cm unlit quads of the hybrid flip in from the anchor, magenta front ([SPEC F8.2](SPEC.md#f8-payoff-payoff)). The payoff fallback at Gate 1 | Claude | ⬜ | In Preview, Director Replay payoff flips the quads out from the anchor in ≤ 6 s and fires `done()`. Tonight if T8 finishes early, else Claude's first job at 09:00 |
| T11 | Liam's skin from his [handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md): the local seamless tile (`Scripts/Skin/TilePixels.ts`, ported) and a layered A + B material, each layer scrolling its own way (`Materials/SkinLayers`, being built). No Remote Service Gateway: open question for Harry ([INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md)) | Claude (Harry reviews; Liam checks at 09:10) | 🟨 since 23:00 | In Preview a shape wears A and B layered and scrolling; with it off, the static hybrid still shows |
| T9 | Close-out. Demo-mode click-through; commit on `harry/game-loop` (Co-authored-by Julia on SkinGrab); PR, merge if green. Comment on PR #6, mark it draft. If the Specs are at hand: one device push and a real scan of the hero object (matte trainer or toy dinosaur) to bank its `generationId` | Harry + Claude | ⬜ | `harry/game-loop` is on GitHub (merged, or PR open); hero `generationId` noted here if the device run happened. **Hard stop 02:00** |

## Asks out tonight
| Who | Ask | By | Status |
|---|---|---|---|
| Everyone | The loop is locked (above). The contract is quoted in [INTEGRATION §10](INTEGRATION.md#10-0900-plug-ins-portal-and-payoff) and lands on `staging` by about 23:15: code against it. Read [DAY2_PLAN](DAY2_PLAN.md). Only Harry touches `Scene.scene` and merges; ship prefabs and new files only. Bring vivid props (leopard print, neon, bold stripes, a leafy plant, fruit, bubble wrap) and matte hero objects (trainer, toy dinosaur, rubber duck, mug). Charge Specs, phones and power banks. One phone ready as a 2.4 GHz hotspot; the Specs app installed to pull captures | 22:50 | ⬜ |
| Liam | MD received at 22:55: [handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md) (a scrolling object-space skin; its §8 says Preview only). Still to answer: is this the **one** effect you'd film? Did it ever run on Specs? Do you have a payoff too? The scan is frozen: no more `GuidedObjectScan` changes | 23:30 | 🟨 MD in, answers pending |
| Sofya | Commit and push `sofya/portal` tonight, even broken (it still has no commits), with a 20 s phone clip. Reply: does it find the wall by walking up or by point-and-pinch? Has it run on Specs? Is the inside dark? At 09:00 wrap it as `Prefabs/Portal.prefab` implementing `PortalModule`, bright inside (black is invisible on Specs), about 70 cm | Push + reply 23:30; prefab 09:45 | ⬜ drafted in Slack |
| Julia | We're porting TextureGrab as `SkinGrab.ts` with you as co-author, not merging PR #6: OK? Has it run on Specs? Did saved squares match what you circled? Did you ever see "Could not read pixels"? Are 2 slots + SPLICE good? At 09:10, 30–40 min of on-device tuning with Claude; scout the two film textures and photograph them for `Demo/` (M4) | Reply tonight; 09:10 | ⬜ |
| Roland | We're not merging `roland/rumble`. The Geiger lives in the Lens; the Atom is an optional Wi-Fi mirror. Did anything buzz from Specs (Wi-Fi GET or BLE)? Paste the logs. Is `rumbleIntensity` 50 in your scene (the `.meta` default is 0)? Why did `brick.png.meta` and `MeshyUploadTest.ts.meta` change in `85ddab6`? Tomorrow: 08:45 scout the wall, 09:10 test capture, Atom timebox to 10:15 | 08:30 | ⬜ |

## Morning tasks (09:00 → 10:15)
| ID | Task | Owner | Status | Done when |
|---|---|---|---|---|
| M1 | SkinGrab tune on device, on `julia/skin-grab-tune`: the `toStillUv` loop crop, the hand-out pause, output size, glitter levels | Julia + Claude (stream A) | ⬜ | 2 catches of the film textures match what was circled; scan → catch logs no camera errors. Merged at 09:45 |
| M2 | Sofya's `Prefabs/Portal.prefab` implementing `PortalModule` (Claude writes a 20-line adapter if her API differs) | Sofya | ⬜ | Runs on its own against the fake Asset in Preview and on Specs; bright, ≤ 70 cm. PR by 09:45 |
| M3 | Liam's skin on device (finishes T11) | Claude (stream B), Liam checks | ⬜ | On Specs the layered skin reads at 1.7 m with no visible frame drop, and Liam signs it off against his original. Gate 1 |
| M4 | Photograph the two film textures (square, about 1024 px) into `Assets/BendReality/Demo/` for `testSkins` and `spareSwatches`; Harry imports them | Julia | ⬜ | Director Test textures splices the two film textures. By 09:45 |

## Tomorrow by person
| Who | Morning job | Beat on film | Gate | Fallback |
|---|---|---|---|---|
| **Harry** | Leads the 09:00 stand-up. 09:10–09:30 device baseline: one real run, bank the hero `generationId` + GLB. After Gate 0: one Geiger walk test on the registered wall. 09:50 Gate 1 merges, one at a time with a smoke test; then joins the walk tests | Wears the Specs (POV) | 09:30 Gate 0, 09:50 Gate 1, 10:15 Gate 2 | Cached shape / bundled GLB; film from `film-1100` |
| **Julia** | 09:10–09:45 SkinGrab on device with Claude (M1): loop accuracy, the hand-out pause, output size, glitter levels. Photographs the two film textures (M4); pins the splice seed (or the pattern, if T7's seed didn't land). 09:50–10:15 Geiger walk tests with Sofya on a second Specs | S4–S6 catch + splice (her hands) | 09:45 `julia/skin-grab-tune` merged | Large flat textures at about 60 cm, or `grabCentre`. Last resort: S4–S5 from her prototype project, splice from Test textures |
| **Sofya** | Wraps her portal as `Prefabs/Portal.prefab` (M2); tests it against a fake Asset in Preview and on Specs. 09:50–10:15 Geiger walk tests with Julia. On set: Director calls and the take log | S1, S10, S11 rift | 09:45 prefab PR, 09:50 Gate 1 | PortalLite. Her portal as standalone B-roll |
| **Liam** | Checks Claude's build of his skin (M3) against his original, on Specs. On set: directs and watches the frame | S11: the object wearing his layered skin | 09:50 Gate 1 | The static hybrid skin |
| **Roland** | 08:45 scouts the hero wall. 09:10 15 s test capture. 09:20–10:15 Atom timebox on a phone hotspot. Then third-person camera and clap slate | S14 wrist insert (Atom GO only); third-person S2, S9, S13 | 10:15 Atom go/no-go | Atom out of the build; no wrist haptics in the film |
| **Claude** | Stream A 09:10–09:45: SkinGrab tune with Julia (M1). Stream B: fallbacks first (T10 TilePayoff, then T8 PortalLite / Emerge if they slipped), then Liam's skin (M3). Reviews each PR. After Gate 1 only: SVG dial, copy pass in BRTheme, wall shimmer, grab | – | 09:45, 09:50 (fallbacks ready first) | The Should list drops first |

## Gates
- **09:30 Gate 0:** did the live pipeline (scan → Snap Cloud → skinned shape) work on device? No → every take uses the Cached shape; the honesty strip comes from a Preview screen recording.
- **09:45 SkinGrab:** `julia/skin-grab-tune` merged; 2 catches on device match what was circled. No → large flat textures, `grabCentre`, or Test textures.
- **09:50 Gate 1:** merge Sofya's portal → Liam's skin (the SkinGrab tune is already in from 09:45), each only if prefab + new files only and bright on Specs. No → PortalLite / the static hybrid, no debate. The payoff is `TilePayoff` either way.
- **10:15 Gate 2:** feature freeze, Atom go/no-go, tag `film-1100`, the same build on every Specs.
- **10:45 Rehearsals:** both passed → merge `staging` → `main`. Otherwise film from `film-1100`.

## Day 1: done
| ID | What | Owner | Status | Note |
|---|---|---|---|---|
| C1 | `BendRealityTypes.ts` shared contracts | Claude | ✅ | Game-loop types added tonight (T2) |
| C6 | Merge guide + smoke test | Harry | ✅ | [INTEGRATION.md](INTEGRATION.md) |
| P2 | `ImageEncoder.ts` (base64 JPEG) | Claude | ✅ | Shared: call it, don't change it |
| P3 | 4 shape test photos | Harry | ✅ | `Textures/TestPhotos/dog_front/left/back/right.jpg` |
| P8 | Each scan photo aimed at the cube through the right camera (`Capture/RightCameraAim.ts`) | Harry + Claude | ✅ | Specs 10 Dec: centring good. Colour camera 7.1 cm right of centre, stills 4032×3024. The box stays on the gaze; the crop corrects |
| P9 | Walk mode: resizable cube on the surface (`CubeSizeHandle.ts`) | Harry + Claude | ✅ | Works in Preview and on Specs (a person: 234 → 168 cm). The film uses turn mode |
| G0 | Meshy GLB downloads and shows on Specs | Harry | ✅ | Old direct path: 24 MB, after a few retries |
| G1 | Spike K2: Meshy shape round trip from the Lens | Harry | ✅ | |
| G2 | `HttpJson.ts` + `MeshyProvider.ts` (direct) | Claude | ✅ | |
| G3 | `GenerationService.ts` | Harry | – | Cut until after the film: AppController uses hooks on `MeshyUploadTest` (T5b) |
| G4 | Demo provider + `DemoHybrid.glb` | Harry | – | Replaced by the banked hero `generationId` + GLB in `Assets/BendReality/Demo/` (09:10) |
| G5 | `SnapCloudProvider.ts` | Harry | ✅ | Default on the test panel (`useSnapCloud`) |
| G6 | `MeshyUploadTest` test panel | Claude | ✅ | Becomes headless generation behind AppController (T5b) |
| G7 | GLB file size | Harry + Claude | ✅ | Shape 0.73 MB / 21 s, skin 4.26 MB / 16 s. `tools/meshy-bench/RESULTS.md` |
| G8 | Preview: Snap Cloud → model, then skinned | Harry | ✅ | Preview only. Not yet on Specs (Gate 0) |
| G9 | **Skin only** button + function `reskin` action | Claude | ✅ | |
| G10 | Guided scan → test panel (interim) | Harry + Claude | – | Replaced by `GuidedObjectScan.setReceiver` → AppController (T5b, T7) |
| SC0 | Meshy key rotated; `meshyApiKey` cleared from `Scene.scene` | Harry | ✅ | The key is only a Snap Cloud secret. Keep `meshyApiKey` empty |
| SC1 | Snap Cloud project "Bend Reality" (`iqtwxwfkyocynohxbewr`) | Harry | ✅ | us-east-1; `supabase --profile snap` |
| SC2 | `captures` + `models` buckets, `generations` table, RLS | Harry | ✅ | `supabase/migrations/` |
| SC3 | Edge function `meshy` (`shape` / `skin` / `status`) + secret | Harry | ✅ | Laptop end to end: about 65 s |
| SC4 | `SnapCloudConfig.ts` (URL + public anon key) | Harry | ✅ | |
| D3 | `TriplanarSkinPreview`: the photo skin on the shape | Harry + Claude | ✅ | The hybrid goes on through `applyPreviewSkin` (tiling 2). Not yet on Specs |
| H1 | AtomS3R motor buzzes on a BLE write | Roland | ✅ | `AtomS3Hack/` compass firmware. `roland/rumble`'s BLE path from Specs is unverified: see Roland's ask |
