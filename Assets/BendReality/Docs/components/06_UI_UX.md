# 06 UI / UX

Folder: `Assets/BendReality/Scripts/UI/` (shared panels) · Owners: each feature owner builds the UI for their own stage
inside their own prefab (capture HUD: Liam, crop frame: Julia, WallHUD: Sofya). The shared FlowPanel, ProgressUI and
DebugPanel belong to Harry (integrator) · Spec: F7
Stack: **UIKit** + **Interaction Kit** (both installed: `Packages/UIKit.lspkg`, `Packages/InteractionKit.lspkg`).
Icons: `Packages/Icons.lspkg`. Use the `specs-build-ui` skill when building panels.

## Principles
- One instruction line per stage, in big text. Hands stay free, with auto-capture wherever possible.
- World-space, about 55 cm ahead, lazy follow. Never fully head-locked, except the small capture HUD.
- Every haptic cue has a visual and audio twin, so the demo still works without the buzzer.
- "Bend reality" look: an iridescent or glitch accent on transitions (shape and skin "merge" animation).

## Surfaces
| Surface | Prefab | Shown in | Contents |
|---|---|---|---|
| FlowPanel | `Prefabs/FlowPanel` | Idle, Ready, Placed, Error | title, one line, primary button, secondary button, BLE status dot |
| CaptureHUD | (in `CaptureRing`) | CaptureShape | 4 view markers on the ring, "Walk to the glowing marker", thumbnails strip, Done (≥ 1) |
| SkinCropFrame | `Prefabs/SkinCropFrame` | CaptureSkin | square frame, "Frame the surface you want, pinch to grab it", then preview + Use/Retake |
| ProgressUI | `Prefabs/ProgressRing` | Uploading, Generating | ring 0–100 %, phase label (Shape / Skin), mini preview of the 2 inputs, Cancel |
| WallHUD | (in `WallGhost`) | FindWall, Placing | distance readout "3.4 m", pulse ring synced to haptics, "Pinch to hang it" |
| Preview stage controls | `BR_DebugPanel` | Lens Studio Preview | Stage buttons, immediate stage status and demo controls |
| Diagnostics | Lens Studio Logger | Editor or connected Specs session | BLE activity, scan events, generation task IDs and errors |

Use the stage buttons to choose what runs. Read the Logger independently during or after a test.
An agent checking the existing output can use **RunAndCollectLogsTool** in **tail** mode, which leaves
the current Preview state in place.

## Copy (first draft)
| Stage | Line |
|---|---|
| Idle | **Bend Reality.** Steal one thing's shape and another thing's skin. [Start] |
| CaptureShape (anchor) | Look at the object you want the **shape** of, and pinch. |
| CaptureShape (walk) | Walk around it. Stop at each glowing marker. (2 / 4) |
| CaptureSkin | Now find a **skin**. Frame a texture and pinch. |
| CaptureSkin (shape running) | small status chip: "Shape: forging… 30 %" |
| Uploading | Sending the skin to the forge… |
| Generating | Bending reality… 42 % (shape) → (skin) |
| Ready | Your hybrid is ready. Find a wall: follow the buzz. |
| FindWall | Wall 3.4 m ahead. Keep going. |
| Placing | Point at the wall and pinch to hang it. |
| Placed | [Make another] [Photo skin ⇄ AI skin] |
| Error | That didn't bend. [Retry] [Demo mode] |

## Interaction details
- Buttons: UIKit `RectangleButton` (or the installed equivalent). Pinch-target and poke both work.
- The thumbnail strip is a horizontal row of 4 small quads; empty ones show the view name.
- After placement, use IK `InteractableManipulation` on the model: two-hand scale is limited to 0.5×–3×, and
  rotation only around the wall normal.

## Done when
- [ ] The whole flow can be clicked through in Preview with Demo mode and mocks, without reading the code.
- [ ] Text is readable at arm's length on device; no panel clips into a placed model.
