# Risks, spikes, pre-film checklist

Status: 23:05 Thu 10 Dec. Tonight runs to a **02:00 hard stop**; the team meets at 09:00 Fri 11 Dec; **filming starts
at 11:00**. The film is the deliverable, not a live demo.
**Shot list, roles and the 11:00 running order: [DAY2_PLAN.md](DAY2_PLAN.md#shot-list).** The look and sound: [06](components/06_UI_UX.md).

## Spikes
✅ proven · 🟨 partly · ⬜ not run. "Day 1" is what we know from 10 Dec. Spikes are K1–K9, so they don't clash with the
shot numbers S1–S14.

| ID | Question | Day 1 | Still to prove | When, who |
|---|---|---|---|---|
| **K1** | Do Camera + Internet work in one Lens on Specs? | 🟨 Camera stills on Specs ✅ (guided scan, P8). Internet on Specs ✅ (Meshy GLB, G0). Experimental APIs are on in the `.esproj`. Never both in one run | scan → Brew it → model in one session | tonight if the Specs are at hand, else 09:10, Harry |
| **K2** | Does the generation round trip work, and how long does it take? | 🟨 Direct Meshy: 24 MB GLB loads on Specs after retries (G0, G1). Snap Cloud: about 65 s end to end from a laptop, shape 0.73 MB (SC3, G7); works in Preview (G8) | Snap Cloud → GLB → triplanar skin **on Specs**, timed | 09:10–09:30, Harry. **Gate 0 at 09:30** |
| **K3** | How far away can World Query see a wall? | ⬜ Not run (W1). Depth rays work on device at table range (`RightCameraAim`, P8) | vertical hits from 4–6 m back; LOCK in 2 of 3 walks | walk tests 09:30–10:15: Harry, then Julia + Sofya |
| **K4** | Can the AtomS3R buzz on command from the Lens? | 🟨 BLE write → buzz recorded on day 1 (H1, compass firmware). `roland/rumble`'s BLE and Wi-Fi paths unverified. BLE is out of the film build | one Wi-Fi `requestRumble` buzz from the Lens on device, on a phone hotspot | Roland 09:20–10:15. **Go/no-go 10:15** |
| **K5** | Scan, then catch: do the two camera users clash? | ⬜ | no "Camera start returned" or "Photo missed" in the logs | Preview tonight; device 09:10 |
| **K6** | Does the catch match the loop, with the arm out of the photo? | ⬜ Julia's TextureGrab has never run in the main Lens | 2 catches on the film textures match what was circled | Julia + Claude 09:10–09:45 |
| **K7** | How long does the CPU splice take on Specs? | ⬜ `SkinMixer.ts` written ✅, not timed | read `[SkinGrab] Mixed in N ms` on device: 512² in under about 300 ms, else use 256² | 09:10 device run |
| **K8** | How does the capture record? | ⬜ | clip length, fps, how black composites, the audio mix | Roland's 15 s test capture over a black-to-white card, 09:10 |
| **K9** | Do the Geiger clicks read on a capture? | ⬜ Geiger build 🟨 tonight | clicks audible over room noise; the speed-up is obvious | walk tests 09:30–10:15 |

## Risk register
"Call by" is the gate where we stop trying and take the fallback.

| Risk | Fallback | Call by |
|---|---|---|
| The Snap Cloud → GLB → triplanar chain has never run on Specs. Venue Wi-Fi or Meshy is slow at 11:00. Credits run low, or we hit the 30-per-hour cap | First device run tonight or at 09:10, never later. Banked hero `generationId` (`reuseGenerationId`, no credits) plus a bundled GLB in `Assets/BendReality/Demo/`. Director Cached shape. Phone hotspot. A "~60 s later" caption. Error card "Use a spare". Don't debug the network after 09:45 | 09:30 (Gate 0) |
| **SkinGrab port not finished tonight.** Claude is porting Julia's TextureGrab now | If it doesn't fill 2/2 in Preview by 01:15, Catch ships as Director Test textures, and Julia + Claude finish at 09:10. Last-resort film source: Julia's `CameraCapturePrototype` as-is | 01:15 tonight |
| CaptureSession clash: SkinGrab and the guided scan (one session per Lens) | Strict sequence: the scan stops its camera at review and is disabled on hand-off. SkinGrab starts its session in `begin()`, stops it in `end()` and on destroy, and retries on each new loop (at most once a second). Then Test textures or the quick grab | 09:45 |
| Catch crop misaligned on device (camera 7.1 cm right of centre), the hand still in the photo, or the CPU readback fails | The capture waits 0.5–1.5 s for the hand to leave the loop. The loop crop is already aimed with `RightCameraAim.toStillUv`; tune it with Julia at 09:10. Film catches on large flat textures at about 60 cm, or use the quick grab. Julia's prototype as the last resort | 09:45 |
| **Liam's effect came as an MD, not code** ([handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md), 22:55). It is a skin, not a payoff, and ran in Preview only. Its optional AI edit needs a Remote Service Gateway install and an OpenAI token | Claude builds the local tile and a layered, scrolling A + B skin (T11, M3). The port leaves the Gateway edit unwired; Harry decides whether it stays out. Ask Liam: the one effect he'd film, and whether it ran on Specs. Fallbacks: the static hybrid skin; TilePayoff is the payoff | 09:50 (Gate 1) |
| **Sofya's portal is unpushed**: `sofya/portal` still has no commits. A Slack message on how to commit and push is drafted | PortalLite (+ Emerge) behind `portalSlot` is the default. Hers is preferred if it is bright on device at Gate 1; a 20-line adapter if her API differs | 09:50 (Gate 1) |
| `roland/rumble` is not merged and the Atom is unverified | The Geiger is complete in the Lens (audio + dosimeter). The Atom is an optional Wi-Fi mirror. If it hasn't buzzed from the Lens on device, it is out of the build and never claimed in the film | 10:15 |
| **Lens Studio crashed once tonight.** A crash loses unsaved scene or prefab work | Save after every step. Commit small and often. Runtime-built UI and prefabs, so a crash costs little. Never switch branches with `Scene.scene` unsaved | always |
| Tonight overruns (about 5 h of work in about 3¼ h) | Parallel Claude streams (Geiger, SkinGrab, Liam's skin). The 01:15 SkinGrab cut line. Every task leaves a working demo-mode build. PortalLite and TilePayoff are Claude's first jobs at 09:00 | 02:00 hard stop |
| World Query doesn't find the wall (≤ 4–4.5 m, 5 Hz, `null` outside the view, plain walls) | Register a textured matte wall. Snap to the stored point if there's no live hit. "Open it here" chip after 8 s. Director Open rift here. Half-speed walks | 10:15 (2 of 3 walks) |
| The additive display or the capture swallows the look (dark textures, thin text, a dark portal) | Bright saturated props only, a white-hot rift core, bold outlined text. The 09:10 black-card test decides backplates | 09:10 |
| The Geiger doesn't read on film (hall noise, clicks sound like a glitch) | A quiet location, LowLatency clicks at −1 dBFS, the visual twin fired from the same call, 250 ms of silence before the rift, clean stems plus a 30 s hunt bounce for the edit | 10:15 |
| `Scene.scene` conflicts or a broken scene at 09:50 with four people's work landing | Prefab-only and runtime-built modules. Only Harry edits `Scene.scene`. One merge at a time with a smoke test ([INTEGRATION.md](INTEGRATION.md#8-smoke-test-after-every-merge-to-staging)). Roll back to `72e59e1` or the `film-1100` tag; `main` untouched | 10:00 |
| Heat and frame rate across long takes (camera, World Query, CPU splice, clones) | Stop sessions on stage exit. ≤ 16 clones for ≤ 3 s. Splice at 256² if it's slow. 60–90 s takes, USB-C between takes, money shots first | 10:15–10:45 rehearsals |
| Public repo: PR #6 or `roland/rumble` merged by accident, or a Meshy key pasted overnight | Port, don't merge: comment on PR #6 and mark it draft. Only Roland's hardware files, after a GO. `meshyApiKey` stays empty. Remove the AiPreviewAgent Handler from `Scene.scene` before committing. Ignore `Plugins/` and `temp/` | every commit |

## Pre-film checklist
**Devices and network**
- [ ] Every Specs charged, on USB-C between takes, device storage cleared.
- [ ] The `film-1100` build pushed to every Specs.
- [ ] Phones and power banks charged; the Specs app on the phone that pulls the captures.
- [ ] Phone hotspot on (2.4 GHz; on iPhone, "Maximise Compatibility"), Specs joined.
- [ ] Meshy credits checked, Snap Cloud project active, under the 30-per-hour cap.

**Content**
- [ ] Hero wall registered with Director Register wall **after this launch** (the world origin resets every launch).
- [ ] Hero `generationId` banked as Cached shape (`reuseGenerationId`); its GLB and two spare swatch PNGs in
      `Assets/BendReality/Demo/`.
- [ ] Splice seed pinned (Julia's pick) for repeatable takes; only the pattern if T7's `seed` didn't land.
- [ ] Space Grotesk + Space Mono installed, or the UIKit default agreed.
- [ ] Props: the hero object (a matte trainer or toy dinosaur) and two bright, contrasting texture surfaces.

**Film build hygiene**
- [ ] Disabled: `CompassTrackerRoot`, `CompassMarkerTracking`, "Specs BLE Test Sender", and the test panel visuals.
- [ ] AiPreviewAgent Handler removed from `Scene.scene` (T1).
- [ ] `meshyApiKey` empty.
- [ ] Atom only on a GO: its test buttons gated off and `rumbleIntensity` 50. Otherwise nothing of `roland/rumble` in the build.
- [ ] Director panel closed and out of frame.

**Location**
- [ ] Hero wall textured, matte, evenly lit and quiet, with 4–6 m of clear approach. Start mark taped 4–6 m back,
      facing about 150° away from the wall.
- [ ] Capture settings known from the 09:10 test (clip length, fps, how black composites).
- [ ] A Director run of the whole flow done in the last hour.

## Open questions
- Has camera + internet ever run in one Lens session on Specs? Nothing on day 1 records it (K1).
- Has the `harry/day1-end` rollback marker been pushed? Until it is, the rollback point is commit `72e59e1`.
- The capture's length, fps and how black composites are unknown until Roland's 09:10 test (K8).
- Liam's MD: keep its Remote Service Gateway edit out of the film (a package install, a token in a public repo, and
  SPEC cuts AI image fusion)? Harry decides ([INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md)).
