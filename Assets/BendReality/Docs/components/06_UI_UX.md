# 06 UI / UX: the design language

Status: 23:05 Thu 10 Dec, for the 09:00 stand-up. Folder: `Assets/BendReality/Scripts/UI/` · Spec: [SPEC.md](../SPEC.md) F9
**Owner: Harry (integrator).** Each owner builds their own stage's surfaces, and **every stage builds its UI from
`Scripts/UI/BRTheme.ts`**, at runtime with UIKit, the way the guided scan panel is built.
Stack: UIKit + Interaction Kit (both installed). Use the `specs-build-ui` skill when building panels.

## Why one design language
Harry cares most about this: Bend Reality has to look, sound and move like **one product**, not five demos taped
together. Five people and several Claudes are building stages in parallel until the 10:15 freeze. The only way that
stays cohesive is one source. Every colour, size, timing and on-screen line lives in `BRTheme.ts`. If something looks
wrong, fix it in BRTheme, not in your stage. If a value you need isn't there, add it there and say so in the chat.
Sofya's portal and Liam's skin follow the same palette and rules.

## Concept: field kit, bent
The Lens is a calm scientific instrument for stealing textures: specimen cards, a Geiger dosimeter, mono readouts,
light on glass. When reality bends, it breaks into glitchy, iridescent chaos. The world is the canvas; we only draw
light on top of it.

| Register | Colour | Sound | Motion | Used for |
|---|---|---|---|---|
| **READ** | Capture Ice | Glitter family | precise, no overshoot | scanning, the ink loop, catching |
| **BEND** | Rift Magenta + white flashes | Bend family | back-out overshoot, flash, glitch | splice, rift, payoff. Nothing else |
| **YOU** | Signal Lime | UI clicks | needle spring | everything pressable, filled slots, the needle, LOCK |
| **Alarm** | Signal Amber | alarm | the chip burst | SIGNAL, the dial's hot zone, errors |

Fixed nouns everywhere: **shape, texture, splice, hybrid, brew, signal, rift**. Signature motif: the hand-drawn ink
loop. You circle what you take, and at the end the rift's rim draws itself on the wall the same way.

## Palette (`BR_COLOUR`)
Specs' display is additive: black is see-through. Every colour here is light on nothing.

| Name | Hex | `BR_COLOUR` | Use |
|---|---|---|---|
| Ink | `#F2F2EF` | `ink` | all primary text and icons; card hairlines at rest |
| Fog | `#A3A39E` | `fog` (legacy `inkMuted`) | secondary text, empty slots, inactive chevrons and ticks. Never darker than this |
| Signal Lime | `#D5FD51` | `lime` (legacy `accent`) | YOU: primary buttons, guide cube and knob, filled slots, needle, chevrons, LOCK brackets, grab ring, the one key word in a line |
| Capture Ice | `#8CD9FF` | `ice` | READ: ink ribbon border and glow, card rim while cutting, ice half of the chromatic split |
| Ice Core | `#DBF5FF` | `iceCore` | hot centre of the ink ribbon, shutter flashes, wordmark scan line |
| Rift Magenta | `#F190FF` | `magenta` | BEND only: splice seam and shockwave, rift rim, wall shimmer, payoff front |
| Signal Amber | `#FFB23F` | `amber` | alarm only: SIGNAL, chip burst, dial above 1800 CPM, Error icon. Stands in for red, which is dim |
| Flash White | `#FFFFFF` | `white` | rift core and impact flashes; ≤ 150 ms except the core |
| Glass | `#0E0F12` | `glass` | optional 40–60% backplates and text outlines. Invisible in the headset, only steadies text on video. Never the source of contrast |

## Typography
- **Space Grotesk** Bold for the wordmark, instruction lines and buttons; Medium for secondary text.
- **Space Mono** Bold for every number and system word: `CPM 0420`, `1/2`, `No. 01`, `BREWING 0:42`, `SIGNAL`,
  `LOCK`, `SPLICED`, `RUST × MOSS`, step tags `01 SHAPE`.
- Both are OFL. Install tonight with the Lens Studio `FontSelector` tool (decided, about 5 min). **Not installed at
  22:45.** Fallback: the UIKit default sans, with caps for system words.
- Sentence case for lines and buttons. ALL CAPS with +8% tracking for mono instrument words only. Numbers zero-padded
  so they don't jitter. British spelling.
- Ink text with a thin Glass outline (`Text.outlineSettings`, size 0.15, as the scan countdown does).

Size text by visual angle, not by number:

| Element | Cap height | Example |
|---|---|---|
| Wordmark | about 2.5° | 3 cm at 70 cm |
| Instruction line | about 2° | 2.1 cm at 60 cm, 2.8 cm at 80 cm |
| Secondary | 1.3° | 1.4 cm at 60 cm |
| Dial readout | about 1.5° | 1.6 cm at 60 cm |
| Anything | ≥ 0.9° | never below 0.9 cm at 55 cm |
| Labels near the wall | ≥ 1.5° | scale with distance (about 5 cm at 2 m) |

`BR_SIZE.headline` (46) and `BR_SIZE.body` (42) are the scan panel's `Text.size` values at 80 cm.

## Shapes and motifs
1. **The ink loop** (Julia's ribbon and glow): the catch gesture, the rift rim drawing itself, the splice seam.
2. **Squares are things taken from this world**: swatches, photos, slots, specimen cards (rounded 12%, 2 mm hairline,
   mono tag on the bottom edge, `GrabCardMaterial` on `Grab Card Plane.mesh`). **Circles are things from the other
   side**: the chip dot, the dial, the rift, pulse rings.
3. **Corner brackets `[ ]`**: the scan cube's lime corners, reused as the `WALL 01` marker and the LOCK reticle.
4. **Pulse rings**: one per Geiger click on the dial's bezel; a magenta shockwave on splice and rift.
5. **Chromatic split**: ice left, magenta right, 2 mm, 0.3 s. Only on the wordmark and BEND moments.
6. **The mirrored 2×2 hybrid tile** (`SkinMixer` output): the visual signature of a splice.

Never: drop shadows, dark cards meant to read as solid, dark voids.

## Motion (`BR_MOTION`)
| Rule | Value | `BR_MOTION` |
|---|---|---|
| READ collect: appears where it came from, holds, flies (smoothstep) into its collection | 0.45 s hold, 0.35 s fly | `collectHold`, `collectFly` |
| Panels and grids open and close (cubic, no overshoot) | 0.3 s | `open` |
| Stagger between items | 40 ms | `stagger` |
| BEND pop: back-out to 1.1× | 0.45 s | `bendPop` |
| BEND white flash | 120 ms, never > 150 ms | `flash` |
| BEND glitch | 2–3 frames | `glitchFrames` (3) |
| Lazy follow (slerp rate); re-centre only beyond 20° (no dead zone in `BRLazyFollow` yet) | 4 /s | `follow` |
| Shockwave ring | 0.4 s | none yet |
| Held breath before the rift: motion and sound freeze | 250 ms | none yet |
| Dial needle: spring, kicked +3° per click | ζ 0.6, ω 25 rad/s | none (GeigerCounter) |

- **Cause and effect in space.** The swatch comes from its surface, the hybrid goes into the chip, the dial comes out
  of the chip, the object out of the wall, the tiles out of the rift. Nothing pops into mid-air.
- One moving focal element at a time. UI hides for rift, emerge and payoff.
- UI lazy-follows at 55–80 cm, 10–18° below the gaze. Never head-locked.
- At most one BEND impact per second. Nothing crosses the view faster than 90°/s. No large-area flashing above 3 Hz;
  strobes ≤ 1 s.

## Sound palette
| Family | Register | Sounds | Where |
|---|---|---|---|
| **Glitter** | READ / collect | `glitter_short_4` pen loop (volume follows pen speed), `shutter_click` (loop flash), `glitter_short_1` (card lands, photo taken), `glitter_short_3` (title and Caught stamp) | Julia's Glitter SFX Pack. In `Audio/SkinGrab/` now: short_1, short_4, shutter_click |
| **Instrument** | YOU / alarm | Geiger `click_01`–`04`, roar loop, alarm, lock. UI presses are `click_01` at −12 dB, so the interface sounds like the instrument | ✅ in `Audio/Geiger/` (uncommitted): `click_01`–`04`, `roar_loop`, `alarm`, `lock` |
| **Bend** | BEND | whoomp (60–80 Hz sub + reversed glitter) for brew start and rift; `glitter_short_2` + thud for the splice; `glitter_long_2` under the rift; `glitter_long_1` under the payoff | whoomp: `Audio/Geiger/portal_open.wav` (✅); the rest from the Glitter pack |

- Mono, 44.1 kHz, peak −1 dBFS. At most 7 voices at once (the Specs limit is 16).
- Geiger voices use `Audio.PlaybackMode.LowLatency`, set in `OnStartEvent` (script only; the default is LowPower).
  Non-spatial.
- Glitter ducks 6 dB under the Geiger. 250 ms of silence before the rift: silence is part of the palette.
- No music in the Lens; music goes in the edit. Lens audio is always mixed into captures, so keep clean WAV stems.

## Haptics
Specs has no motor. **Every cue has an audio twin (click rate) and a visual twin (needle kick, ring flash)**, fired
from the same call, so the Lens is complete without hardware. Roland's AtomS3R is an optional Wi-Fi mirror of the
Geiger level only, behind a small `HapticMirror` adapter (phone hotspot, at most one call every 0.8 s). Go/no-go at
10:15. The film never shows or claims wrist haptics unless the Atom buzzed live from the Lens.

## Specs display rules
1. **Additive display**: black is transparent and alpha follows brightness. The rift has a white-hot core, never a
   void. No dark text. Backplates are optional.
2. Bright, saturated, unlit or emissive materials for every effect. Catch only bright, high-contrast textures in the film.
3. Red and deep blue look dim. Use Lime, Ice, Magenta and Amber.
4. No large static white fills. White only for flashes (≤ 150 ms) and the rift core.
5. Narrow field of view: key content within ±15° of the gaze, the belt 10–18° below, nothing in the corners. Hero
   content at 1–2 m (rift ≤ 70 cm across, filmed from about 1.7 m). UI at 55–80 cm. Nothing nearer than 50 cm except
   the drawing hand (the capture camera sits 7.1 cm right of centre, so near content shifts).
6. Lines ≥ 2 mm at 70 cm and bold weights only, or they shimmer. Textures 256–512 px, mirror-tiled (no mipmaps, so
   they sparkle at distance).
7. Never more than two UI surfaces in view (the strip and the belt).
8. Comfort: lazy follow, no head-lock, glitch ≤ 3 frames, strobes ≤ 1 s. Never make anyone read while walking: the
   dial and the sound carry the hunt.
9. Depth is stereo, 5 Hz, about 4–4.5 m: textured matte walls, slow turns, half-speed walks.
10. Performance: one CaptureSession at a time (scan, then catch, never both); the hit-test session only during the
    hunt; ≤ 16 clones for ≤ 3 s; 60 fps target.
11. Check the capture: Roland's 09:10 black-to-white card test settles how black composites in recordings. Write the
    result here.

## Surfaces
Files marked "to build" don't exist yet; their paths are the plan's.

| Surface | Stage | Built by / file | Contents |
|---|---|---|---|
| Title card | Title | FlowHUD, `Scripts/UI/FlowHUD.ts` (to build) | BEND REALITY wordmark at 70 cm with the split settling, tagline, tags SHAPE · TEXTURES · RIFT, lime Start |
| Instruction strip | every stage | FlowHUD `say(tag, line)` | mono step tag + one Grotesk line, 60 cm, 12° below the gaze |
| Scan cube + panel | ScanShape | `Scripts/Capture/GuidedObjectScan.ts` (exists; Harry + Liam) | upright lime guide cube and knob, panel under it, Photo n of 4, countdown, review grid, Brew it. Frozen for the film except copy |
| Ink pen | Catch | `Scripts/SkinCapture/SkinGrab.ts` (🟨 port, Claude; Julia co-author) | ice ink ribbon. On close the ink dries and pulses ("Lower your hand…"), then a white flash, a shutter click and the still. The square flies to the badge |
| Specimen badge | Catch | SkinGrab, UI rebuilt at runtime from BRTheme | 2 square slots + mono `n/2`, lower right, lazy follow. Tap a tile to re-catch |
| Specimen card | Catch, Splice, Caught | SkinGrab, FlowHUD | swatch + mono tag (`No. 01 · RUST`), rounded 12%, 2 mm hairline |
| Splice view | Splice | SkinGrab (cards + Splice pinch) → `SkinMixer.ts` (✅); FlowHUD (spiral, flash, hybrid card) | two cards 45 cm ahead, lime Splice; then `SPLICED: RUST × MOSS` holds 1.2 s and flies into the chip. Both originals are kept (`skinA`, `skinB`) |
| Brewing chip | Brew it → Signal | FlowHUD | Glass capsule, lime dot, mono `BREWING 0:42`, hybrid icon once spliced, lower left. Bursts amber at SIGNAL |
| Dosimeter | Signal, Hunt | `Scripts/Hunt/DosimeterUI.ts`, owned by GeigerCounter (🟨 Claude) | `CPM 0420`, status word (SEARCHING Fog, STRONG and LOCK Lime, SIGNAL Amber), lime chevrons, bezel pulse per click. 60 cm, 18° below; 10 cm wide while walking. Arc + spring needle is a Should |
| Wall marker / LOCK brackets | Director set-up, Hunt | `GeigerTarget.ts`, GeigerCounter (🟨) | lime corner brackets, `WALL 01 · 2.4 m`. Magenta shimmer at the target under 3.5 m is a Should |
| Rift | Portal | Sofya's portal in `portalSlot`, else `Scripts/Hunt/PortalLite.ts` (to build) | ≤ 70 cm vortex of the hybrid, white-hot core, magenta rim that draws itself then overshoots, sparks |
| Grab ring | Emerge | `Scripts/Hunt/Emerge.ts` (to build) | lime ring under the bobbing object. Grab itself is a Should |
| Caught card | Caught | FlowHUD | A + B = hybrid, `No. 003 · RUST × MOSS`, "Reality: bent.", Again / Done. Beside the wall, not over it |
| Error card | any | FlowHUD (AppController triggers it) | amber icon, one Ink line, Retry / Use a spare |
| Director panel | off camera | `Scripts/Game/DirectorPanel.ts` (to build) | 2 s long-pinch on the wordmark: Register wall · Cached shape · Test textures · Pin seed · Force signal · Open rift here · Replay payoff · Reset, plus a build label. Never in frame |

## Copy deck
Voice: a field scientist, deadpan with a wink. Second person, verb first, ≤ 7 words, one line per stage, one Lime key
word. **Never say** Meshy, AI, upload, generate, model, GLB, API, loading or permission: the cloud step is "brewing".
No exclamation marks; the sound does the shouting. Errors blame reality and always give the next move. Every line must
make sense with the sound off. Texture names (`RUST × MOSS`, from a 12-word hue table) are a Should; until then cards
say `No. 01`.

| Stage | Line | `BR_COPY` key |
|---|---|---|
| Director | Wall set. | none |
| Title | Catch two textures. Splice them. Follow the ticks. | `title` |
| Title button | Start | none |
| Scan | Pick a shape. Fit it in the box. | `scan` |
| Scan progress | Photo 2 of 4 | none (in GuidedObjectScan) |
| Scan button | Brew it | none (the scan still says Generate) |
| Brew start | Shape is brewing. Go catch textures. | `brewStart` |
| Catch 1 | Catch a texture. Draw a loop round it. | `catch1` |
| Catch 2 | One more. Find a clash. | `catch2` |
| Catch, loop closed | Lower your hand… | `lowerHand` |
| Catch fail | Couldn't fit a square. Draw a rounder loop. | `catchFail` |
| Catch, camera busy | Camera busy. Finish the scan first, then draw again. | none (SkinGrab `BUSY_HINT`) |
| Splice prompt | Two textures. Splice them? | `splicePrompt` |
| Splice button | Splice (docs write SPLICE for the action; the label is sentence case) | none (SkinGrab still says Combine) |
| Splice done | SPLICED: RUST × MOSS | none |
| Brewing | BREWING. Keep your ears open. (the chip shows `BREWING 0:42`) | `brewing` |
| Signal | SIGNAL. Turn till it screams. | `signal` |
| Hunt walk | Now walk. Follow it to a wall. | `huntWalk` |
| Signal lost | Lost it. Turn slowly. | `signalLost` |
| Open-here chip | Open it here | `openHere` |
| Lock | LOCK | none |
| Emerge | It's yours. Grab it. | `emerge` |
| Caught | Reality: bent. Catch another? | `caught` |
| Caught buttons | Again · Done | none |
| Error | That didn't bend. Try again? | `error` |
| Error buttons | Retry · Use a spare | `useSpare` (Retry: none) |
| End card (edit only) | BEND REALITY. Catch two textures. Splice them. Follow the ticks. | none |

## How to build a panel
Build it at runtime in your stage's script, like `GuidedObjectScan.build()`. No hand-built panels in prefabs or
`Scene.scene`. This is the Error card:

```ts
import {FlexDirection} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {BR_COPY, BR_MOTION, BR_SIZE, BRLazyFollow, brButton, brLayout, brSlot, brText} from "../UI/BRTheme"

// In onAwake. this.sceneObject is the card's root.
const panel = child("Error layout", this.sceneObject)
new CanvasController(panel).ensure(new vec2(BR_SIZE.panelWidth, 10))
const layout = brLayout(panel, BR_SIZE.panelWidth, 10, FlexDirection.Column)
brText(brSlot(panel, "Error line", BR_SIZE.panelWidth, 3.5)).text = BR_COPY.error
const actions = brSlot(panel, "Error actions", BR_SIZE.panelWidth, BR_SIZE.controlHeight)
const row = brLayout(actions, BR_SIZE.panelWidth, BR_SIZE.controlHeight, FlexDirection.Row)
brButton(actions, "Retry", () => this.retry()) // add BR_COPY.retry, then use it here
brButton(actions, BR_COPY.useSpare, () => this.useSpare(), "Secondary")
row.refreshChildren(); layout.refreshChildren()
const follow = new BRLazyFollow(this.sceneObject.getTransform(), 60, 13, BR_MOTION.follow) // 60 cm, ~12° down
this.createEvent("UpdateEvent").bind(() => follow.update())
```

- No hex values, no `new vec4(...)` colours and no copy strings in stage scripts. Use `BR_COLOUR` and `BR_COPY`.
- One Primary button per panel (the action that moves the flow on); Secondary for the rest.
- `brText(object, size, colour, width, height)` defaults to body size, Ink, panel width. Use `BR_SIZE.headline` for
  counters and progress, `BR_COLOUR.fog` for secondary lines.
- Call `follow.snap()` when a panel is first shown, so it doesn't drift in from where it was.
- Text, images and buttons use `BR_RENDER_ORDER` (text 32, image 30, button 34).
- Hide your stage's UI on exit. AppController enables only the active stage's SceneObject.

## Done when
- [ ] Every stage's UI imports `BRTheme.ts`. No stage script has its own colours or copy (the scan's copies at
      `GuidedObjectScan.ts:59-61` move to `BR_COLOUR`).
- [ ] Every on-screen line in the copy deck has a `BR_COPY` key, including the buttons and system words.
- [ ] The scan says Brew it and SkinGrab says Splice.
- [ ] SkinGrab's badge, library and Splice view are rebuilt from BRTheme and match the scan panel.
- [ ] Space Grotesk + Space Mono installed and applied in `brText`, or the UIKit default is a recorded decision.
- [ ] Never more than two UI surfaces in view; UI hides for rift, emerge and payoff.
- [ ] Demo mode clicks through Title → Caught in Preview and it reads as one product.
- [ ] On device: lines readable at arm's length, nothing dark meant to read as solid, the black-card result noted here.
- [ ] Every Geiger cue has a sound and a visual twin; the Lens is complete with the Atom off.

## Open questions
- `BRLazyFollow` defaults to a rate of 5 /s, but `BR_MOTION.follow` is 4. Pick one (the example passes `BR_MOTION.follow`).
- `BR_COPY` has no button labels or system words yet: Start, Brew it, Splice, Retry, Again, Done, SPLICED, LOCK,
  Wall set., Photo n of 4.
- `BRLazyFollow` eases toward the target every frame. Add a 20° dead zone, as the motion table asks?
- `SkinMixer.ts` mixes through checker, stripes or blobs masks. It has no magenta seam and no brightness or saturation
  lift (the plan asked for ×1.2 / ×1.15 for the additive display). Add them, or drop the seam from the motifs?
- `BRTheme.ts` has no font field. Once the fonts are in, `brText` needs to set `text.font`.
- Not yet in the project: `glitter_short_2`, `glitter_short_3`, `glitter_long_1` and `glitter_long_2` (splice, stamp,
  rift and payoff sounds). They are real audio in Julia's Glitter SFX Pack (her `CameraCapturePrototype`); bring
  them in the way the first three were.
- Guide cube colour: Lime (YOU, as now) or the READ register's Ice? Retinting the scan pipes to Ice is a Should.
