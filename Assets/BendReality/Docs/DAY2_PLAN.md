# Day 2 plan: run of show to the 11:00 shoot

Who does what, when, and what we fall back to, from Thu 22:45 to filming at 11:00 on Fri 11 Dec.
The board: [TASKS.md](TASKS.md). The game: [SPEC.md](SPEC.md). The look and the copy: [06_UI_UX.md](components/06_UI_UX.md).
How the portal, the payoff and Liam's skin plug in: [INTEGRATION §10](INTEGRATION.md#10-0900-plug-ins-portal-and-payoff).

## The loop
**Scan** a shape (it brews in the cloud) → **catch** two textures by drawing loops in the air → **splice** them into one
hybrid → a Geiger **signal** → **hunt** by sound to a wall → a **rift** opens → the shape **emerges** wearing the hybrid →
**reality bends** across the wall → **Caught**. Tagline: "Catch two textures. Splice them. Follow the ticks."

**One UI.** Build every stage's UI from `Scripts/UI/BRTheme.ts`, like the scan panel; Harry cares a lot about this ([06](components/06_UI_UX.md#why-one-design-language)).

## Decisions taken
Taken tonight with the recommended defaults. Harry can overrule any of them at the 09:00 stand-up at the latest; the
merge and fonts decisions need an answer tonight.

| Decision | Taken | Instead |
|---|---|---|
| Splice trigger | A deliberate **SPLICE** pinch. It is also the accept: it makes the hybrid and keeps both catches (`skinA`, `skinB`) | Automatic after slot 2 (saves about 2 s a take) |
| AiPreviewAgent Handler in `Scene.scene` | Removed before committing | Commit `Packages/AiPreviewAgentInteract.lspkg` (652 KB) with it |
| Nouns on screen | splice, hybrid, rift | fuse, fused, portal |
| Colour-word texture names (RUST × MOSS) | A Should | Plain "No. 01" |
| `harry/game-loop` | Merge tonight after a Preview click-through | Hold until the 09:10 device run |
| Fonts | Space Grotesk + Space Mono, installed tonight (FontSelector, 5 min) | UIKit default only |
| Hero object | A matte trainer or a toy dinosaur, scanned for real to bank the Cached shape | Another matte object with a strong silhouette |
| PR #6 (Julia) | Comment and mark draft tonight; close it after the port merges | Leave it open for Julia to close |

**Open for Harry:** Liam's MD needs Remote Service Gateway and an OpenAI token for its optional image edit. Take only
the local tile and the scrolling shader? See [INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md).

## Tonight: 22:45 → 02:00
Claude streams in parallel: **A** = Geiger, **B** = SkinGrab, plus Liam's skin (T11) since 23:00. Every step leaves a
build that runs in demo mode.
Task IDs are in [TASKS.md](TASKS.md#tonight-harry--claude-hard-stop-0200).

| Time | Harry | Claude | Cut line |
|---|---|---|---|
| 22:45 | 22:50: posts the team messages, linking this plan and [INTEGRATION §10](INTEGRATION.md#10-0900-plug-ins-portal-and-payoff) (the contract is quoted there). T1 hygiene (merge 1), then the contract + `BRTheme.ts` on `staging` by about 23:15 (merge 2) | A: Geiger (T3, running). B: SkinGrab port (T6, running). From 23:00: Liam's skin (T11) | |
| 23:30 | Reads Liam's MD (in at 22:55) and answers its open question; reads Sofya's push and reply; slots them into 09:10 | B: Skin Grab prefab + runtime UI via MCP (T4); Harry reviews in Preview | Sofya's push and Liam's answers due |
| 23:45 | Tunes the Geiger feel with the sliders | A: hand-off hooks (T5b) | T3 meets its done-when |
| 00:15 | Reviews in Preview | AppController + FlowHUD + Director + fonts (T7) | |
| 01:15 | | PortalLite + Emerge (T8), then TilePayoff (T10) if there's time | **SkinGrab** not 2/2 in Preview → stop the port. Catch ships as Director "Test textures"; Julia + Claude finish at 09:10 |
| 01:30 | Demo-mode click-through, Title → Caught. Commit `harry/game-loop`, PR, merge if green. Comment on PR #6, mark it draft (T9) | | **Merge** only if demo mode reaches Caught; else push unmerged and merge after the 09:10 device run |
| 01:40 | If the Specs are at hand: device push + a real hero scan; note its `generationId` in TASKS | | **PortalLite / Emerge** not done → first job at 09:00 |
| 02:00 | Stop | Stop | **Hard stop.** Anything unfinished (T8 PortalLite, T10 TilePayoff, T11, dial art) is Claude's first job at 09:00 |

## Morning: 08:45 → 11:00
| Time | Who | What | Gate / output |
|---|---|---|---|
| 08:45 | Roland (+ Sofya, optional) | Scout: hero wall (textured, matte, evenly lit, 4–6 m clear approach, quiet), two bright texture spots nearby, a table for the hero object. Tape a start mark 4–6 m back, facing about 150° away from the wall | Location chosen; photo in chat |
| 09:00 | All (Harry leads) | Stand-up: the demo-mode run, the loop, the one-UI rule, the contract, the rules (prefabs + new files only, Harry merges). Tracks and gates | Everyone knows their beat and their gate |
| 09:10–09:30 | Harry + Roland | Device baseline in the venue. Push the build; one real run: scan → brew → catch → splice → shape arrives (first Snap Cloud → GLB → triplanar on device: time it) → Register wall → Geiger → Open rift here. Bank the hero `generationId` and its GLB in `Assets/BendReality/Demo/`. Roland: 15 s test capture over a black-to-white card (gesture, length, resolution, fps, how black composites, audio mix). Check Meshy credits and the 30/h cap | Timings, banked `generationId`, capture format |
| 09:10–09:45 | Julia + Claude (stream A) | SkinGrab on device (M1): check the `toStillUv` crop against what was circled on the two film textures and tune it if off; the hand-out pause, output size, glitter levels. Scan → catch logs no camera errors. Julia photographs the two film textures (square, about 1024 px) into `Assets/BendReality/Demo/` for `testSkins` and `spareSwatches` (M4; Harry imports them) and pins the splice seed (or the pattern) | `julia/skin-grab-tune` merged at 09:45 |
| 09:10–09:45 | Sofya | (M2) Wraps her portal as `Prefabs/Portal.prefab` implementing `PortalModule`. Tests it against a fake Asset (`Models/Pipe.glb` + `brick.png`) in Preview and on Specs | Portal prefab PR by 09:45 |
| 09:10–09:45 | Claude stream B (Liam checks) | Fallbacks first: TilePayoff (T10) and PortalLite / Emerge (T8) if they slipped. Then Liam's skin on device (M3). A review of each PR | Fallbacks ready, then the skin PR |
| 09:20–10:15 | Roland | Atom timebox: phone hotspot, Wi-Fi IP, `rumbleIntensity` 50, one `requestRumble` buzz from the Lens on device | GO / NO-GO at 10:15 |
| 09:30 | Harry | **Gate 0:** did the live pipeline give a skinned shape on device? | Yes → the live honesty take stays. No → every take uses the Cached shape |
| 09:30–09:50 | Harry | Geiger walk test 1 on the registered wall: σ 50°, rMax 10 → 30, lock 220 cm, click volume against the room, Open-here timing | Slider values noted |
| 09:50 | Harry | **Gate 1:** merge Sofya's portal → Liam's skin (the SkinGrab tune is already in from 09:45), each with a 5-minute demo click-through and a device push | Integrated build on Specs |
| 09:50–10:15 | Julia + Sofya on a second Specs (Harry joins after the Gate 1 merges); Claude | Geiger walk tests 2 and 3 on the registered wall, with walk test 1's values. Claude, after Gate 1 only: SVG dial, copy pass in BRTheme, wall shimmer, grab | The hunt reads clearly on a test capture |
| 10:15 | Harry | **Gate 2:** feature freeze, Atom go/no-go, tag `film-1100`, the same build on every Specs | `film-1100` on GitHub |
| 10:15–10:45 | All | Two full rehearsals on device: one live (real scan + Meshy), one in director mode following the shot list. Watch the Performance Overlay and heat. Fix take-stopping bugs only | Rehearsal log; a known-good build |
| 10:45–11:00 | All | Both rehearsals passed → merge `staging` → `main`. Charge the Specs on USB-C, clear device storage, stage the props, print the shot list | Ready to roll |
| 11:00 | All | Film, in the order under [Shot list](#shot-list) | All beats in the can by about 12:30 |

## Go / no-go rules
| When | If | Then |
|---|---|---|
| 01:15 | SkinGrab doesn't fill 2/2 in Preview | Stop the port. Catch ships as Director "Test textures"; Julia + Claude finish at 09:10 |
| 02:00 | Anything is unfinished | Hard stop. It is Claude's first job at 09:00 |
| 09:30 | The live scan → Snap Cloud → skinned shape didn't work on device | Every take uses the banked `generationId` / bundled GLB; the honesty strip comes from a Preview screen recording. No network debugging after 09:45 |
| 09:45 | SkinGrab's crop is off on device and tuning `toStillUv` didn't fix it | Film catches on large flat textures at about 60 cm, or with `grabCentre`. If the cameras clash, film S4–S5 from Julia's prototype project and splice from Test textures of the same surfaces |
| 09:50 | Sofya's portal or Liam's skin isn't new-files-only, bright on Specs, and free of visible frame drops | PortalLite + the static hybrid skin, no debate (TilePayoff is the payoff either way). Their pieces can still be filmed as standalone B-roll |
| 10:00 | The integrated build breaks on device after a merge | Revert that one merge; keep the fallback |
| 10:15 | The Atom hasn't buzzed from the Lens on device | It is out of the build. The film never shows or claims wrist haptics |
| 10:15 | WallSeeker locked in fewer than 2 of 3 walk tests | Film S9–S10 with Director "Open rift here"; cut on the stop |
| 10:15 | (always) | Feature freeze: no new features after this |
| 10:45 | Either rehearsal failed | Don't merge `staging` → `main`; film from `film-1100` |

## Merge order
Local `staging` = `origin/staging` = `72e59e1`. One merge at a time, smoke test after each ([INTEGRATION §8](INTEGRATION.md#8-smoke-test-after-every-merge-to-staging)).

| # | What | When | How | Gate |
|---|---|---|---|---|
| 1 | Baseline hygiene (`harry/day1-hygiene`) | Tonight, first | Push `harry/day1-end` at `72e59e1` (no fast-forward needed). Stage only `Assets/Scene.scene` (T1's fixes), `.gitignore`, and `Textures/TestPhotos/skin_sesame.png` + its `.meta`. Don't commit `Leaf.lspkg`, `Bitmoji 3D.lsc`, `AiPreviewAgentInteract.lspkg` or `Assets/BendReality/3D/` | Opens with no missing references; the guided scan runs with `previewDemo`; `git status` shows only intended files |
| 2 | Contract + theme (`harry/contract`) | Tonight, after #1; by about 23:15 | Stage only `Scripts/Core/BendRealityTypes.ts` and `Scripts/UI/BRTheme.ts` + its `.meta`, in one small PR | Compiles; no existing type changed |
| 3 | Game loop (`harry/game-loop`) | About 01:30 | One PR: Geiger (`Scripts/Hunt/`, `Audio/Geiger/`), SkinMixer, hooks, AppController / FlowHUD / Director, SkinGrab (Co-authored-by Julia) with `Audio/SkinGrab/` and `Materials/SkinGrab/`, plus the tracked edits SkinGrab needs: `Capture/RightCameraAim.ts` (`toStillUv`) and `Generation/MeshyUploadTest.ts` (`setSkin`, the interim `skinGrab` input). PortalLite / Emerge / TilePayoff and Liam's skin if done | Demo mode reaches Caught; no "Camera start returned" or "Photo missed" in the logs; the scan still works on its own |
| 4 | SkinGrab tuning (`julia/skin-grab-tune`) | 09:45 | Julia + Claude branch from `staging`. Only `SkinGrab.ts`, tuning of `toStillUv` in `RightCameraAim.ts` (already wired) and the Skin Grab prefab change | On device, 2 catches of the film textures match what was circled; scan → catch logs no camera errors |
| 5 | Sofya's portal (`sofya/portal`) | 09:50 | New files only: `Scripts/Portal/`, `Prefabs/Portal.prefab`, `Materials/Portal/`. Harry adds one instance and drags it into `portalSlot` | Bright on Specs via Director "Open rift here" with the Cached shape. Else revert the instance, keep PortalLite |
| 6 | Liam's skin, built from his [handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md) | 09:50 (or in #3 if it's done tonight) | Claude, on a branch off `staging`. New files only: `Scripts/Skin/`, the layered skin material in `Materials/`. AppController applies it at the asset-ready join ([INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md)). No package installs | On device: the layered skin reads at 1.7 m, no visible frame drop, and it beats the static hybrid on the capture. Else keep the static hybrid |
| 7 | Roland's hardware files (optional) | 10:15, Atom GO only | On a branch off `staging`: `git checkout origin/roland/rumble -- AtomS3Hack Assets/SpecsBleTest/Scripts/SpecsBleTestSender.ts Assets/SpecsBleTest/Scripts/SpecsBleTestSender.ts.meta Assets/SpecsBleTest/Scripts/VibrationTestButton.ts Assets/SpecsBleTest/Scripts/VibrationTestButton.ts.meta`, never the two BendReality `.meta` files. Test buttons behind an input, off by default; `rumbleIntensity` 50; the HapticMirror adapter | `brick.png.meta` id still `a3526164…`; the brick skin renders; the Atom buzzed from the Lens on device |
| 8 | Freeze; `staging` → `main` | Tag at 10:15; `main` after 10:45 | Tag `film-1100`, push the same build to every Specs. `staging` → `main` only if both rehearsals pass | Two full rehearsals on device without a blocker |

## Roles on set
| Who | Role |
|---|---|
| Harry | Wears the Specs |
| Julia | The catch beats (S4–S6): her hands draw the loops |
| Sofya | Director calls and the take log |
| Roland | Third-person camera and clap slate |
| Liam | Directs and watches the frame |
| Claude | Laptop standby: take-stopping bugs only, from `film-1100` |

## Shot list
**Order:** money shots first on a cool device (S1, S10–S12 ×3 via Director), then the hunt S8–S9 ×2, catch and splice
S4–S6 ×2, scan S3, the live honesty take (S13 strip), title and end S2 / S13, inserts. S14 only on Atom GO.
Takes of 60–90 s with cool-downs, a clap per take.

**Director panel** (never in frame; 2 s long-pinch on the wordmark; how to reach it after Title is an
[open question](ARCHITECTURE.md#8-open-questions)): Register wall · Cached shape · Test textures · Pin seed ·
Force signal · Open rift here · Replay payoff · Reset.

| Beat | s | On screen | Filmable from |
|---|---|---|---|
| S1 Cold open: the wall tears | 4 | POV: needle pinned, LOCK, 250 ms of silence, the hybrid vortex rips open on the hero wall, magenta rim overshoot, sparks. Cut on the whoomp | Rift build only: Cached shape + Test textures + Force signal + Open rift here. No scan, catch or network |
| S2 Title | 4 | Third-person: the wearer puts the Specs on. POV: the title card, chromatic split settling; Start pinch | Any build (Director Reset); phone camera |
| S3 Scan a shape | 8 | POV at 2×: lime cube on the hero object, 3-2-1 countdowns, four thumbnails, Brew it, the panel folds into the BREWING chip. Caption "Scan a shape." | Today's staging scan (device-tested 10 Dec). Ends at Brew it, so no network. Its `generationId` becomes the Cached shape |
| S4 Catch texture 1 | 8 | POV: an ice loop drawn round a bright surface, the glitter rising with speed; pause, flash, click; the square flies into slot 1 (No. 01 · RUST). 2 s third-person insert of the hand. Caption "Catch two textures." | Skin Grab prefab via `begin()`. Fallback: Julia's prototype project as is |
| S5 Catch texture 2 | 5 | POV: a fast loop round a clashing surface; slot 2 lands, the badge pulses lime at 2/2 | Same as S4 |
| S6 Splice | 5 | POV: SPLICE pinch, the cards spiral and slam, flash and magenta shockwave; SPLICED: RUST × MOSS holds 1.2 s, then flies into the chip. Caption "Splice them." | Test textures + SkinMixer. No camera or network; the splice code is real either way |
| S7 Time jump | 2 | POV: the chip with the hybrid icon, BREWING 0:58. Caption "~60 seconds later" | Any build with FlowHUD |
| S8 Signal | 4 | POV: the chip bursts amber, the dosimeter unfolds, SIGNAL, the alarm, ticking starts. Caption "Follow the ticks." | Cached shape + Force signal. No Meshy |
| S9 The hunt | 12 | POV: a chevron glows, CPM climbs as the wearer turns. Third-person wide of the turn and walk, Specs audio laid over. POV walking to the wall, clicks roaring, brackets snap: LOCK | Registered wall + Force signal. Start mark 4–6 m back, facing about 150° away. Open-here as backup; phone synced with a clap |
| S10 Rift (full) | 4 | POV: LOCK, silence, the rim draws itself and the vortex opens. Hold, then one slow half-step sideways | Same as S1 |
| S11 It comes through | 6 | POV: the shape pushes out of the wall wearing the hybrid (or A and B layered, if Liam's skin passes Gate 1), spins and settles. A hand pulls it to about 60 cm, if grab ships | Rift build + Cached shape + Test textures |
| S12 Reality bends | 8 | POV after a 1 m step back: hybrid tiles flip in across the wall from the rift (`TilePayoff`) | Director Replay payoff, repeatable on the same wall |
| S13 Caught + honesty strip | 6 | POV: the Caught card (A + B = hybrid, "Reality: bent."). Third-person reaction. Credits over a 4× strip of one unedited live run | The 11:00 live take (a Preview screen recording if Gate 0 failed); any build for the card |
| S14 Wrist insert (optional) | 2 | Close-up of the AtomS3R buzzing with the ticks | Only on Atom GO, buzzing live from the Lens. Otherwise cut |

## The honesty rule
**Never show or claim what didn't run live.**
- Every POV frame is the Lens running on Specs; third-person shots are phone footage of the real wearer. Director shortcuts (Cached shape, Test textures, Force signal, Open rift here)
  are fine: they skip the waiting, and the code on screen is the real code.
- One unedited live run goes in the film (the S13 strip). If Gate 0 failed, that strip is a Preview screen recording of
  the real pipeline, and the edit doesn't pass it off as device footage.
- Captions state real timings: "~60 seconds later" only if the 09:10 run brewed in about that.
- Wrist haptics appear only if the Atom buzzed live from the Lens (10:15 GO).
- A teammate's piece that missed Gate 1 can be B-roll as what it is, never cut in as part of the loop.
