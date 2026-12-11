# Ceramic Compass audio handoff

Audited on `roland/sound` from `staging` at `3b0badf`. The 14 tracks are in [GeneratedSFX](../../GeneratedSFX/) and use the `cc_placeholder_` prefix. Each is a mono, 44.1 kHz, 16-bit PCM WAV peaking at −1 dBFS. Eleven tracks are wired from the runtime scripts, with no scene hookup required.

## Playback on `roland/sound`

- The scan plays a press, one tick per displayed countdown number, a shutter on each accepted still, and a warning when a step fails. Accepted Brew it plays its own cue through AppController.
- The HUD plays a press for accepted actions and holds, a warning on the Error card, and a stamp as the title settles. Caught and splice use their existing audio inputs when assigned and the placeholder cues otherwise. SkinGrab's standalone splice uses the same fallback rule. Silent specimen actions and catch failures get feedback without doubling the existing shutter or landing sounds. The Director has quiet button feedback and a warning for wall registration failures.
- Object emergence and the grab each have a cue. SurfaceTakeover and FaceBomb play their local cues when enabled as payoff effects. The base scene uses TilePayoff, which retains its existing ring audio.
- `cc_placeholder_rift_shimmer.wav`, `cc_placeholder_payoff_bed.wav`, and `cc_placeholder_payoff_tile_ring.wav` remain available for the final mix. The rift and the base scene's payoff already have audio. The Geiger, the Atom heartbeat, the texture draw, shutter and landing, and the spill impacts use their existing tracks.

## Placeholders to replace

| Placeholder WAV | Length | Trigger and final sound |
| --- | ---: | --- |
| `cc_placeholder_ui_press.wav` | 0.08 s | One dry instrument click on an accepted action. In `FlowHUD`, cover Start, Again, the completed hold for Rescan, Done, Retry, Use a spare, and the long-press that opens the Director. In `GuidedObjectScan`, cover Walk around / Turn object, Capture, Cancel, individual photo Retake, Use photos, Start over, Review again, New scan, and the release of a resized cube. In `SkinGrab`, cover specimen slot selection, retake, and Close. The Director plays the click for accepted buttons where a signal or lock cue does not already acknowledge the press. The final palette specifies Geiger `click_01` played at −12 dB. |
| `cc_placeholder_ui_error.wav` | 0.27 s | Short amber warning on `AppController` entering Error, a scan reporting Photo missed or a failed submission, or a texture catch that visibly asks the wearer to retry. Use the same family for an explicit Director wall registration failure during rehearsal. Play once per failed action. |
| `cc_placeholder_specimen_stamp.wav` | 0.58 s | `glitter_short_3` from Julia's pack for the title wordmark settling and the Caught card appearing. `FlowHUD` plays the title cue at the end of the wordmark animation. Caught uses `FlowHUD.caughtSound` when assigned. |
| `cc_placeholder_scan_countdown.wav` | 0.095 s | Short tick at each new positive countdown number in `GuidedObjectScan.tick()`. Reset the cue's state when the countdown hides or is cancelled, including when a retry starts on the same number. |
| `cc_placeholder_scan_shutter.wav` | 0.13 s | Small mechanical shutter with a light glitter tail for each accepted still in `GuidedObjectScan.capture()`, including demo photos and retakes. The final can share the SkinGrab shutter and photo-taken glitter palette. |
| `cc_placeholder_brew_start.wav` | 0.55 s | Low whoomp with a reversed glitter intake when `AppController.takePhotos()` accepts Brew it and hands off to Catch. The sound replaces the ordinary button tick for this action. The BREWING chip updates silently. |
| `cc_placeholder_splice_flash.wav` | 0.58 s | `glitter_short_2` plus a short thud on the magenta flash. In the game use `FlowHUD.spliceSound` at `flash()`. Use `SkinGrab.spliceSound` for its standalone splice show. The integrated path plays one flash sound per splice. |
| `cc_placeholder_rift_shimmer.wav` | 1.50 s | `glitter_long_2` as the rift opens, under the chosen opening impact. Trigger through the portal feedback owner after the hunt's 250 ms quiet beat. Follow the portal on close or reset. |
| `cc_placeholder_emerge.wav` | 0.45 s | Swish with a ceramic edge as the object breaks the plane and `Emerge.startFlash()` runs. A portal that performs the emergence itself should time the equivalent cue at its own crossing. |
| `cc_placeholder_emerge_grab.wav` | 0.14 s | Small tactile snap on a successful `Emerge.onGrabbed()` before the payoff. The automatic timeout uses the payoff entrance. |
| `cc_placeholder_payoff_bed.wav` | 2.15 s | `glitter_long_1` under the selected payoff, started with the effect and faded by Caught. Use a single quiet one-shot for the active effect where its own sound leaves room. |
| `cc_placeholder_payoff_tile_ring.wav` | 0.13 s | Dry ceramic tick on each new tile ring. Assign through `TilePayoff.ringClip`. A Geiger `click_02` fallback already plays at this point on the base scene. |
| `cc_placeholder_payoff_surface_spread.wav` | 1.40 s | Short textured rush when `SurfaceTakeover` starts visibly spreading on the wall or floor. Floor spread can start after floor detection. |
| `cc_placeholder_payoff_face_attach.wav` | 0.21 s | Soft pop as `FaceBomb.showFace()` shows a new copy. Limit rapid retriggers during reacquisition or when several faces appear together. The wall spread and face attachment apply when their effects are enabled in the payoff slot. |

Keep hover, continuous resize, gaze updates, motion guidance, the hand-out wait, loading updates, idle bob and object release quiet. The SkinGrab draw loop gives continuous feedback during intentional drawing. On SPLICE, a successful catch, or an authored transition that already gives direct confirmation, let that cue carry the action. Director operations use the same cues as the resulting game stages. Keep the template examples, generation test panels and standalone compass/Atom diagnostics out of the player mix.

## Existing tracks to review for the final mix

| Track on staging | Where it plays | Final audio decision |
| --- | --- | --- |
| `Audio/SkinGrab/glitter_short_4.mp3` | `SkinGrab.drawLoopSound` follows the speed of the pinch stroke. | Keep Julia's performance and deliver a mono WAV loop if a clean source is available. Verify the loop seam and that audio stops on release, cancel or exit. |
| `Audio/SkinGrab/shutter_click.wav` | `SkinGrab.shutterSound`, at the shutter flash after the hand lowers. | Keep if the final shoot mix reads clearly. Match the scan shutter to this family. |
| `Audio/SkinGrab/glitter_short_1.mp3` | `SkinGrab.landSound`, on a committed specimen and at collection in standalone splice. | Keep Julia's cue and source a mono WAV for final delivery if available. Use this same family if the integrated splice needs a separate collection accent. |
| `Audio/Geiger/click_01.wav` through `click_04.wav` | `GeigerCounter` search pulses, paired with dial flashes. `click_02.wav` also serves the fallback tile rings. | Review all four synthesized takes as a set. Replace the set if the clicks are hard to distinguish from venue noise, and keep the transient short at the fastest rate. The generic UI tick can share `click_01.wav` at lower gain. |
| `Audio/Geiger/alarm.wav` | The asset-ready signal as the HUD chip bursts, before the hunt begins. | Review or replace with a distinct warning onset. This is the asset-ready cue. |
| `Audio/Geiger/roar_loop.wav` and `lock.wav` | The rising roar and short sting on wall lock, then the quiet beat. Open rift here uses the forced lock path. | Review or replace both together. Confirm a clean loop and audible separation between search pulses and lock. |
| `Audio/Geiger/portal_open.wav` and `Assets/portalOpeningSound.wav` | Geiger fallback whoomp and the `Portal Reveal Effects` Opening Sound, respectively. On the audited scene, AppController has `portalFeedback` assigned and suppresses the Geiger whoomp. | Audition both and deliver the selected hero impact with the portal owner. Keep the fallback aligned in feel. The authored Opening Sound starts 0.12 s after its companion cue. Check the impact and new shimmer together. |
| `Assets/GeneratedSFX/Direction Cue.wav` | `DirectionCueFinder`, optional Atom discovery heartbeat. Playback can fall back to local audio. The audited scene leaves the Geiger volume enabled with the Atom assigned. | Review with both audio and the physical motor. Pick the hunt mix deliberately so the heartbeat and Geiger cadence are easy to tell apart. Verify the Lens remains usable with the Atom off. |
| `Audio/Payoff/spill_thud_01.wav` through `spill_thud_03.wav` | `SpillPayoff` uses three impacts gated by landing speed and voice availability when enabled. | Review or replace the set with short ceramic contact variants. Keep the collision gate and voice limits when auditioning. |

Paths beginning `Audio/` are relative to `Assets/BendReality/`.

## Preview verification

- 34 playback checks passed across three Interactive Preview runs. The tests drove the game handlers with sample photos, an offline bundled shape and test textures. Temporary counters recorded each `AudioComponent.play()` and its loaded track.
- The scan played two countdown ticks and one shutter per accepted still. Cancelling stopped the countdown. Texture captures played one existing shutter and one landing each, including a replacement catch. After fixing SkinGrab's first-frame setup, an immediate capture failure played one warning, then a successful retry played the existing shutter and landing once each. The SkinGrab SFX mute also covered the new cues.
- The integrated and standalone splice each played one flash cue. In both paths, an assigned cue took precedence over the placeholder. The assigned Caught cue also played once. The forced lock and rift each played their existing track once, the crossing and grab each played a new cue once, and automatic emergence skipped the grab cue. Tile and Spill used their existing playback. Recovery actions, the Director hold and Rescan also passed.
- After merging staging at `2edd0fd`, 10 regression checks passed on the merged branch. They covered Start, scan countdown and shutter, Brew it, first-frame capture failure, both texture catches, the integrated splice fallback, Caught, Again, and the assigned splice and Caught cues.
- Wall and floor spread audio was exercised with a Preview fixture because the optional SurfaceTakeover effect's default `.mat` is missing. Supply its material if enabling that effect. A two-face fixture verified that simultaneous FaceBomb attachments share one cue. On-device sound levels and recording mix still need a Specs pass before promotion to `main`.

## Integration and playback checks

- The approved playback hooks use the existing game scripts and respect assigned audio inputs. Harry owns `Scene.scene` and the staging merge. See [Integration §§1–5](INTEGRATION.md).
- Set immediate feedback players to `Audio.PlaybackMode.LowLatency` from script in `OnStartEvent`. Ambient layers can use `LowPower`. Keep the Geiger non-spatial, keep the mix to seven simultaneous voices, and duck glitter by 6 dB under the Geiger. Stop or fade active sounds on cancel, reset and effect changes. Specs recordings include Lens audio. Keep the clean WAV stems for the edit. See [Sound palette](components/06_UI_UX.md#sound-palette).
- After hookup, run Title → Scan → Catch twice → Splice → Signal / Hunt → Rift → Emerge → Payoff → Caught in Interactive Preview with sample photos and a cached shape. Check a cancelled countdown, Retry / Use a spare, Open rift here, an actual grab and the automatic emerge timeout, plus Again / Rescan / Done and Director replay. Listen for duplicate cues and tails after reset. Check Geiger, the quiet beat and the captured mix on Specs with the Atom connected and off.
