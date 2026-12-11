import {Button} from "UIKit.lspkg/Scripts/Components/Button/Button"
import {addContentToElement} from "UIKit.lspkg/Scripts/Components/Content/ElementContentFactory"
import {FlexItem} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem"
import {FlexLayout} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout"
import {FlexAlign, FlexDirection, FlexJustify} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {GradientParameters} from "UIKit.lspkg/Scripts/Visuals/RoundedRectangle/RoundedRectangle"
import {RoundedRectangleVisual} from "UIKit.lspkg/Scripts/Visuals/RoundedRectangle/RoundedRectangleVisual"
import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"

/**
 * Bend Reality's shared look. Every stage's panel (scan, texture hunt, Geiger, portal, payoff) is built from these
 * colours, sizes and helpers, so the whole Lens reads as one product. Restyle here, not in a stage's script.
 * Lifted from the guided scan panel (GuidedObjectScan), which set the look first.
 */
function hex(value: string, alpha: number = 1): vec4 {
  const n = parseInt(value.replace("#", ""), 16)
  return new vec4(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha)
}

/**
 * Three registers, each with its own colour (Docs/components/06_UI_UX.md):
 * READ (Capture Ice: scanning, the ink loop, catching), BEND (Rift Magenta: splice, rift, payoff, nothing else),
 * YOU (Signal Lime: everything pressable, filled slots, the needle, LOCK). Amber is the instrument's alarm.
 * Specs' display is additive: black is see-through, so every colour here is light on nothing.
 */
export const BR_COLOUR = {
  /** Ink #F2F2EF: all primary text and icons. */
  ink: hex("#F2F2EF"),
  /** Fog #A3A39E: secondary text, empty slots, inactive ticks. Never darker than this. */
  fog: hex("#A3A39E"),
  /** Signal Lime #D5FD51: YOU. Primary buttons, guide cube, filled slots, needle, LOCK. */
  lime: hex("#D5FD51"),
  /** Capture Ice #8CD9FF: READ. Ink ribbon glow, card rims while cutting. */
  ice: hex("#8CD9FF"),
  /** Ice Core #DBF5FF: hot centre of the ink ribbon, shutter flashes. */
  iceCore: hex("#DBF5FF"),
  /** Rift Magenta #F190FF: BEND only. Splice seam, rift rim, payoff front. */
  magenta: hex("#F190FF"),
  /** Signal Amber #FFB23F: alarm only (SIGNAL, the dial's hot zone, errors). Stands in for red, which is dim. */
  amber: hex("#FFB23F"),
  /** Flash White: rift core and impact flashes, ≤ 150 ms. */
  white: hex("#FFFFFF"),
  /** Glass #0E0F12: optional backplates and text outlines. Invisible in the headset; steadies text on video. */
  glass: hex("#0E0F12"),
  /** Old names, kept so existing code keeps compiling. */
  inkMuted: hex("#A3A39E"),
  accent: hex("#D5FD51"),
}

export const BR_SIZE = {
  /** Panels sit this far ahead of the eyes (cm). */
  panelDistance: 80,
  panelWidth: 36,
  controlHeight: 4,
  buttonWidth: 14,
  /** Text sizes: headline (counters, progress) and body (instructions). */
  headline: 46,
  body: 42,
  rowGap: 0.6,
  columnGap: 4,
}

export const BR_RENDER_ORDER = {image: 30, text: 32, button: 34}

/**
 * A font from Assets/BendReality/Fonts, or undefined if it's missing (text then keeps Lens Studio's default).
 * Each caller passes `requireAsset("literal path")`: Lens Studio only finds assets named by a string literal.
 */
function loadFont(name: string, load: () => Asset): Font | undefined {
  try {
    return (load() as Font) ?? undefined
  } catch (error) {
    print("[BRTheme] " + name + " font missing, using the default: " + String(error))
    return undefined
  }
}

const SPACE_GROTESK_BOLD = loadFont("Space Grotesk Bold", () => requireAsset("../../Fonts/SpaceGrotesk-Bold.ttf"))
const SPACE_GROTESK = loadFont("Space Grotesk", () => requireAsset("../../Fonts/Space Grotesk.ttf"))
const SPACE_MONO_BOLD = loadFont("Space Mono Bold", () => requireAsset("../../Fonts/SpaceMono-Bold.ttf"))
const SPACE_MONO = loadFont("Space Mono", () => requireAsset("../../Fonts/Space Mono.ttf"))

/**
 * Typography: Space Grotesk Bold for lines people read (instructions, buttons, the wordmark) and Space Mono Bold for
 * every number and system word (CPM 0420, 1/2, BREWING 0:42, SIGNAL, LOCK). Bold because thin strokes shimmer on
 * the additive display. bodyMedium (secondary text) is still the Regular face until a static Medium TTF is imported.
 * The Bold faces are the static OFL files (Fonts/SpaceGrotesk-Bold.ttf, Fonts/SpaceMono-Bold.ttf). brText, brMono
 * and brButton labels all use these, so a change here re-weights every stage.
 */
export const BR_FONT: {body: Font | undefined; bodyMedium: Font | undefined; mono: Font | undefined} = {
  body: SPACE_GROTESK_BOLD ?? SPACE_GROTESK,
  bodyMedium: SPACE_GROTESK,
  mono: SPACE_MONO_BOLD ?? SPACE_MONO,
}

/** Shared motion timings (seconds). READ moves are precise; BEND moves overshoot. */
export const BR_MOTION = {
  /** Something taken from the world appears where it came from, holds, then flies into its collection. */
  collectHold: 0.45,
  collectFly: 0.35,
  /** Panels and grids open and close. */
  open: 0.3,
  stagger: 0.04,
  /** BEND: back-out to 1.1×, white flash, glitch frames. */
  bendPop: 0.45,
  flash: 0.12,
  glitchFrames: 3,
  /** Lazy follow rate (1/s). */
  follow: 4,
}

/** Copy lives here so every stage speaks with one voice (≤ 7 words, verb first, no exclamation marks). */
export const BR_COPY = {
  title: "Catch two textures. Splice them. Follow the ticks.",
  scan: "Pick a shape. Fit it in the box.",
  brewStart: "Shape is brewing. Go catch textures.",
  catch1: "Catch a texture. Draw round it.",
  catch2: "One more. Find a clash.",
  lowerHand: "Lower your hand…",
  catchFail: "No square fits. Draw a rounder loop.",
  /** The texture hunt (SkinGrab): its strip, splice view and buttons. */
  catchBusy: "Camera's busy. Finish the scan first.",
  catchMissed: "Missed it. Draw the loop again.",
  holdStill: "Hold still…",
  recatch: "Draw a loop round a new texture.",
  spliceReady: "Tap your textures to splice.",
  recatchTitle: "Tap a texture to re-catch it.",
  emptySlot: "Tap to catch",
  quickGrab: "Quick grab",
  keep: "Keep",
  again: "Again",
  splice: "Splice",
  close: "Close",
  brewing: "Still brewing. Catch another pair.",
  signal: "SIGNAL. Turn till it screams.",
  huntWalk: "Now walk. Follow it to a wall.",
  signalLost: "Lost it. Turn slowly.",
  openHere: "Open it here",
  emerge: "It's yours. Grab it.",
  error: "That didn't bend. Try again?",
  useSpare: "Use a spare",
}

export type BRPose = {position: vec3; forward: vec3; up: vec3; right: vec3}
export type BRControl = {object: SceneObject; button: Button; label: ReturnType<typeof addContentToElement>}

/** The wearer's head pose from the world camera. */
export function brHeadPose(): BRPose {
  const camera = WorldCameraFinder.getInstance()
  const position = camera.getWorldPosition()
  return {position, forward: camera.getForwardPosition(1).sub(position).normalize(), up: camera.up(), right: camera.right()}
}

/** A centred flex layout, the way every Bend Reality panel stacks its rows. */
export function brLayout(root: SceneObject, width: number, height: number, direction: FlexDirection): FlexLayout {
  const layout = root.createComponent(FlexLayout.getTypeName()) as FlexLayout
  layout.width = width
  layout.height = height
  layout.direction = direction
  layout.alignItems = FlexAlign.Center
  layout.justifyContent = FlexJustify.Center
  layout.rowGap = BR_SIZE.rowGap
  layout.columnGap = BR_SIZE.columnGap
  return layout
}

/** A fixed-size child of a flex layout. */
export function brSlot(parent: SceneObject, name: string, width: number, height: number): SceneObject {
  const item = child(name, parent)
  const flex = item.createComponent(FlexItem.getTypeName()) as FlexItem
  flex.overrideWidth = width
  flex.overrideHeight = height
  flex.flexShrink = 0
  return item
}

/**
 * Centred, wrapping text in the shared style. `width`/`height` are the text box in cm. `font` defaults to
 * BR_FONT.body; if no font loaded, the text keeps Lens Studio's default.
 */
export function brText(object: SceneObject, size: number = BR_SIZE.body, colour: vec4 = BR_COLOUR.ink,
  width: number = BR_SIZE.panelWidth, height: number = 3.5, font: Font | undefined = BR_FONT.body): Text {
  const text = object.createComponent("Component.Text")
  if (font) text.font = font
  text.size = size
  text.textFill.color = colour
  text.horizontalAlignment = HorizontalAlignment.Center
  text.verticalAlignment = VerticalAlignment.Center
  text.horizontalOverflow = HorizontalOverflow.Wrap
  text.verticalOverflow = VerticalOverflow.Shrink
  text.layoutRect = Rect.create(-width / 2, width / 2, -height / 2, height / 2)
  text.renderOrder = BR_RENDER_ORDER.text
  return text
}

/**
 * brText in Space Mono, for numbers and system words (CPM 0420, 1/2, No. 01, SIGNAL). Mono keeps changing digits
 * from shifting. ALL CAPS is the caller's job. Falls back to the body font if Space Mono is missing.
 */
export function brMono(object: SceneObject, size: number = BR_SIZE.body, colour: vec4 = BR_COLOUR.ink,
  width: number = BR_SIZE.panelWidth, height: number = 3.5): Text {
  return brText(object, size, colour, width, height, BR_FONT.mono)
}

/**
 * A UIKit button in a flex slot: Primary for the one action that moves the flow on (Signal Lime, YOU), Secondary
 * for the rest (UIKit's outline). The label is in BR_FONT.body.
 */
export function brButton(parent: SceneObject, name: string, onPress: () => void,
  style: "Primary" | "Secondary" = "Primary", width: number = BR_SIZE.buttonWidth,
  size?: {height?: number; textSize?: number}): BRControl {
  // A smaller size is for secondary, per-item actions (e.g. Retake under each photo), below the main pair.
  const height = size?.height ?? BR_SIZE.controlHeight
  const slot = brSlot(parent, name, width, height)
  const object = child(name + " button", slot)
  const button = object.createComponent(Button.getTypeName()) as Button
  button.setVariant({theme: "System3", shape: "Rectangle", style})
  button.size = new vec3(width, height, 1)
  button.renderOrder = BR_RENDER_ORDER.button
  button.initialize()
  const label = addContentToElement(object, size?.textSize ? {text: name, textSize: size.textSize} : {text: name})
  labelFont(label, BR_FONT.body)
  if (style === "Primary") paintLime(button, label)
  button.onTriggerUp.add(onPress)
  return {object, button, label}
}

/**
 * Puts a UIKit label in `font`. UIKit has no font option on addContentToElement, so this sets ElementContent's Font
 * input (applied each time it builds its Text: a label cleared to "" and set again is rebuilt) and the Text it has
 * already built, if any. The button keeps its size, so nothing needs re-measuring.
 */
function labelFont(label: BRControl["label"], font: Font | undefined): void {
  if (!font) return
  ;(label as unknown as {_font: Font})._font = font
  const text = label.textComponent
  if (text) text.font = font
}

function mix(a: vec4, b: vec4, t: number): vec4 {
  return new vec4(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, a.w + (b.w - a.w) * t)
}

function scaled(colour: vec4, k: number): vec4 {
  return new vec4(colour.x * k, colour.y * k, colour.z * k, colour.w)
}

/** A flat colour as UIKit gradient parameters (a Primary button's states are gradients). */
function flat(colour: vec4): GradientParameters {
  return {
    enabled: true,
    type: "Linear",
    start: new vec2(-1, 0),
    end: new vec2(1, 0),
    stop0: {enabled: true, percent: 0, color: colour},
    stop1: {enabled: true, percent: 1, color: colour},
  }
}

/**
 * YOU: a Primary button is Signal Lime (UIKit's is light grey), repainted per state, with a Glass label that reads as
 * a cut-out in the lime. Inactive drops the fill (a dark label on nothing would vanish on the additive display): a
 * Fog outline with a Fog label, like a dimmed Secondary.
 */
function paintLime(button: Button, label: BRControl["label"]): void {
  const visual = button.visual
  if (visual instanceof RoundedRectangleVisual) {
    const off = new vec4(0, 0, 0, 0)
    visual.defaultGradient = flat(BR_COLOUR.lime)
    visual.hoveredGradient = flat(mix(BR_COLOUR.lime, BR_COLOUR.white, 0.3))
    visual.triggeredGradient = flat(scaled(BR_COLOUR.lime, 0.75))
    visual.inactiveGradient = flat(off)
    visual.borderDefaultGradient = flat(BR_COLOUR.lime)
    visual.borderHoveredGradient = flat(BR_COLOUR.white)
    visual.borderTriggeredGradient = flat(scaled(BR_COLOUR.lime, 0.75))
    visual.borderInactiveGradient = flat(scaled(BR_COLOUR.fog, 0.6))
  } else {
    print("[BRTheme] " + button.getSceneObject().name + ": not a rounded-rectangle button, left in UIKit's Primary")
    return
  }
  label.useTextColorOverride = true
  const ink = () => {
    label.textColorOverride = button.inactive ? BR_COLOUR.fog : BR_COLOUR.glass
  }
  ink()
  button.onStateChanged.add(ink)
}

/** A dead-zone follow stops re-centring once the panel is this close to its target (degrees). */
const FOLLOW_SETTLE_DEG = 3
/** A dead-zone follow also re-centres when the wearer has walked this far nearer or further (part of `distance`). */
const FOLLOW_DISTANCE_SLACK = 0.25

/**
 * Keeps a panel in front of the wearer the way the scan panel does: level (no head roll), facing them,
 * `drop` cm below the gaze line, easing after them instead of being head-locked.
 *
 * `deadZoneDeg` (opt-in, 0 = always easing after the gaze): the panel stays where it is, still turning to face the
 * wearer, until the gaze has moved more than this many degrees off it (or the wearer has walked well nearer or
 * further). It then eases back until it is within a few degrees of its place, and rests again. The design's
 * re-centre-only-beyond-20° rule: a panel doesn't slide with every glance round the room.
 */
export class BRLazyFollow {
  private placed = false
  private recentring = false

  constructor(private readonly transform: Transform, public distance: number = BR_SIZE.panelDistance,
    public drop: number = 0, public rate: number = 5, public deadZoneDeg: number = 0) {}

  /** Call every frame. Returns false while the head looks straight up or down (nothing to level against). */
  update(pose: BRPose = brHeadPose()): boolean {
    const right = pose.forward.cross(vec3.up())
    if (right.length < 0.01) return false
    const up = right.normalize().cross(pose.forward)
    const target = pose.position.add(pose.forward.uniformScale(this.distance)).sub(up.uniformScale(this.drop))
    const position = this.transform.getWorldPosition()
    const blend = this.placed ? 1 - Math.exp(-this.rate * getDeltaTime()) : 1
    if (this.placed && this.deadZoneDeg > 0 && !this.shouldMove(pose, position, target)) {
      // Resting: hold the place, keep facing the wearer.
      const toEyes = pose.position.sub(position)
      if (toEyes.length > 0.01) {
        const facing = quat.lookAt(toEyes.normalize(), up)
        this.transform.setWorldRotation(quat.slerp(this.transform.getWorldRotation(), facing, blend))
      }
      return true
    }
    const facing = quat.lookAt(pose.position.sub(target).normalize(), up)
    this.transform.setWorldPosition(position.add(target.sub(position).uniformScale(blend)))
    this.transform.setWorldRotation(quat.slerp(this.transform.getWorldRotation(), facing, blend))
    this.placed = true
    return true
  }

  /** Jump straight to the target on the next update (when a panel is first shown). */
  snap(): void {
    this.placed = false
    this.recentring = false
  }

  /** Dead zone: start re-centring past deadZoneDeg (or a big change in distance), stop once nearly there. */
  private shouldMove(pose: BRPose, position: vec3, target: vec3): boolean {
    const offset = position.sub(pose.position)
    const wanted = target.sub(pose.position)
    if (offset.length < 0.01 || wanted.length < 0.01) return true
    const angle = offset.normalize().angleTo(wanted.normalize()) / (Math.PI / 180)
    const far = Math.abs(offset.length - wanted.length) > FOLLOW_DISTANCE_SLACK * wanted.length
    if (!this.recentring && (angle > this.deadZoneDeg || far)) this.recentring = true
    else if (this.recentring && angle < FOLLOW_SETTLE_DEG && !far) this.recentring = false
    return this.recentring
  }
}
