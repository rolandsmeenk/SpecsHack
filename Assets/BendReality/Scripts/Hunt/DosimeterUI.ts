import {FlexDirection} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {RoundedRectangle, RoundedRectBlendMode} from "UIKit.lspkg/Scripts/Visuals/RoundedRectangle/RoundedRectangle"
import {BR_COLOUR, BR_COPY, BR_MOTION, BR_RENDER_ORDER, BR_SIZE, BRControl, BRLazyFollow, brButton, brLayout, brText} from "../UI/BRTheme"
import {DEG, clamp} from "./HuntMath"

/** The instrument's one status word. SIGNAL is the alarm (Amber); SEARCHING is Fog; STRONG and LOCK are Lime. */
export type DosimeterStatus = "SIGNAL" | "SEARCHING" | "STRONG" | "LOCK"

export type DosimeterOptions = {
  /** Distance ahead of the eyes (cm). Design: 60. */
  distanceCm?: number
  /**
   * How far below the gaze the dial sits (degrees). Default 11: the design's 18° put the dial below the Specs
   * display, whose bottom edge is about 16° below the gaze.
   */
  dropDeg?: number
  /** Space Mono Bold, if the project has it: used for the readout and the status word. */
  monoFont?: Font
  /** Show the one-line instruction above the dial (turn off once FlowHUD owns the copy). */
  showLine?: boolean
  /** The "Open it here" button. */
  onOpenHere: () => void
}

// Layout in the dial's local space (cm, +Y up, +Z toward the wearer).
const WIDTH = 14
const HEIGHT = 5.6
const COMPACT_SCALE = 10 / WIDTH
const COLLAPSED_SCALE = 0.05
const COLLAPSE_SECONDS = 0.4
const FLASH_SECONDS = 0.12
const CHEVRON_X = WIDTH / 2 + 2.4
const CHEVRON_ARM = 1.7
/** Chevrons show beyond this error; their brightness runs from CHEVRON_FLOOR here up to full at 90°. */
const CHEVRON_FROM_DEG = 20
/** Lime × 0.7 is about as bright as Fog, BRTheme's floor: dimmer vanishes on the additive display. */
const CHEVRON_FLOOR = 0.7
/** Near ±180° the side flips with every wobble of the head, so the chevron keeps its side out there. */
const CHEVRON_HOLD_DEG = 160
// The copy line and the "Open it here" button share one row just above the bezel (the button replaces the line
// while it shows), so with the dial 11° down the row sits about 6° below the gaze: clear of the wall ahead,
// and the bezel's bottom edge stays about 13.5° down, inside the display.
const LINE_Y = HEIGHT / 2 + 1.7
const BUTTON_Y = HEIGHT / 2 + 0.6 + BR_SIZE.controlHeight / 2
/** Text sized for the scan panel at 80 cm, scaled to hold the same visual angle at the dial's 60 cm. */
const LINE_SIZE = Math.round(BR_SIZE.body * 60 / BR_SIZE.panelDistance)
const STATUS_SIZE = 28
/** Readout refreshes at most this often (s), so the digits tick rather than smear. */
const READOUT_PERIOD = 0.1

const STATUS_COLOUR: Record<DosimeterStatus, vec4> = {
  SIGNAL: BR_COLOUR.amber,
  SEARCHING: BR_COLOUR.fog,
  STRONG: BR_COLOUR.lime,
  LOCK: BR_COLOUR.lime,
}

function scaled(colour: vec4, k: number, alpha: number = 1): vec4 {
  return new vec4(colour.x * k, colour.y * k, colour.z * k, alpha)
}

function mix(a: vec4, b: vec4, t: number): vec4 {
  return new vec4(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, a.w + (b.w - a.w) * t)
}

/** "CPM 0420": counts per minute, zero-padded so the digits don't jitter. */
export function formatCpm(cpm: number): string {
  const value = clamp(Math.round(cpm), 0, 9999)
  return "CPM " + ("0000" + value).slice(-4)
}

/**
 * The Geiger counter's dosimeter: a lazy-follow dial 60 cm ahead and 11° below the gaze (inside the display),
 * built at runtime from BRTheme so it matches every other Bend Reality panel. A 'CPM 0420' readout, one status
 * word, Lime chevrons toward the target (brighter with the error, shown beyond 20°), a bezel that flashes with
 * each click inside 12°, and one row above it: a line of copy or, when the hunt stalls, an "Open it here" button.
 * Plain class: GeigerCounter owns it and calls update() every frame.
 */
export class DosimeterUI {
  readonly root: SceneObject
  private readonly body: SceneObject
  private readonly follow: BRLazyFollow
  private readonly readout: Text
  private readonly status: Text
  private readonly line: Text
  private readonly bezel: RoundedRectangle
  private readonly chevronLeft: SceneObject
  private readonly chevronRight: SceneObject
  private readonly chevronBars: RoundedRectangle[] = []
  private readonly openHereRow: SceneObject
  private readonly openHereButton: BRControl
  private readonly showLine: boolean
  /** Fog at rest (never darker: BRTheme's floor), flashing Lime with each click. */
  private readonly bezelRest = BR_COLOUR.fog
  private steerSide = 0
  private flash = 0
  private scale = 1
  private targetScale = 1
  private collapseFrom = -1
  private collapseScale = 1
  private readoutValue = 0
  private readoutAge = READOUT_PERIOD
  private readoutText = ""
  private chevronLevel = -1
  private statusWord?: DosimeterStatus
  private compact = false

  constructor(parent: SceneObject, options: DosimeterOptions) {
    const distance = options.distanceCm ?? 60
    const drop = distance * Math.tan((options.dropDeg ?? 11) * DEG)
    this.showLine = options.showLine ?? true

    this.root = child("Dosimeter", parent)
    this.follow = new BRLazyFollow(this.root.getTransform(), distance, drop, BR_MOTION.follow)
    this.body = child("Dosimeter body", this.root)

    // Bezel: a Glass plate (invisible in the headset, steadies the capture) with a hairline that flashes Lime.
    this.bezel = this.rect("Dosimeter bezel", this.body, new vec2(WIDTH, HEIGHT), 1.4, scaled(BR_COLOUR.glass, 1, 0.45))
    this.bezel.border = true
    this.bezel.borderSize = 0.2
    this.bezel.borderColor = this.bezelRest

    this.readout = this.label("Dosimeter readout", BR_SIZE.headline, BR_COLOUR.ink, WIDTH - 1, 2.6, 0.8, options.monoFont)
    this.readout.horizontalOverflow = HorizontalOverflow.Shrink
    this.readout.text = formatCpm(0)
    this.status = this.label("Dosimeter status", STATUS_SIZE, BR_COLOUR.fog, WIDTH - 1, 1.6, -1.6, options.monoFont)
    this.status.horizontalOverflow = HorizontalOverflow.Shrink
    this.line = this.label("Dosimeter line", LINE_SIZE, BR_COLOUR.ink, 26, 2.4, LINE_Y)

    this.chevronLeft = this.chevron("Chevron left", -1)
    this.chevronRight = this.chevron("Chevron right", 1)

    this.openHereRow = child("Open it here row", this.body)
    this.openHereRow.getTransform().setLocalPosition(new vec3(0, BUTTON_Y, 0.2))
    new CanvasController(this.openHereRow).ensure(new vec2(BR_SIZE.buttonWidth + 2, BR_SIZE.controlHeight))
    const row = brLayout(this.openHereRow, BR_SIZE.buttonWidth + 2, BR_SIZE.controlHeight, FlexDirection.Row)
    this.openHereButton = brButton(this.openHereRow, BR_COPY.openHere, options.onOpenHere, "Secondary")
    row.refreshChildren()

    this.setStatus("SIGNAL")
    this.setLine("")
    this.setSteer(0, false)
    this.showOpenHere(false)
    this.root.enabled = false
  }

  get visible(): boolean {
    return this.root.enabled
  }

  /** Unfolds in front of the wearer: jumps to its spot, full size, CPM 0000. */
  show(): void {
    this.root.enabled = true
    this.follow.snap()
    this.collapseFrom = -1
    this.compact = false
    this.scale = this.targetScale = 1
    this.body.getTransform().setLocalScale(vec3.one())
    this.setSteer(0, false)
    this.showOpenHere(false)
    this.flash = 0
    this.bezel.borderColor = this.bezelRest
    this.readoutValue = 0
    this.readoutAge = READOUT_PERIOD
    this.follow.update()
  }

  hide(): void {
    this.root.enabled = false
  }

  /** Counts per minute to show (rate × 60). Refreshed at 10 Hz. */
  setReading(cpm: number): void {
    this.readoutValue = cpm
  }

  setStatus(word: DosimeterStatus): void {
    if (this.statusWord === word) return
    this.statusWord = word
    this.status.text = word
    this.status.textFill.color = STATUS_COLOUR[word]
  }

  /** One instruction line above the dial ("" hides it). The "Open it here" button takes its place while shown. */
  setLine(text: string): void {
    this.line.text = text
    this.refreshLine()
  }

  /**
   * Points toward the target. `signedDeg` > 0 means the target is to the left. Only the chevron on that side
   * shows, brighter the further off the heading: from about Fog's brightness at 20° (BRTheme's floor) to full
   * Lime at 90°. Past ±160° it keeps the side it had, so it doesn't flicker with the target right behind.
   */
  setSteer(signedDeg: number, visible: boolean): void {
    let side = signedDeg > 0 ? 1 : signedDeg < 0 ? -1 : 0
    if (!visible) side = 0
    else if (this.steerSide !== 0 && Math.abs(signedDeg) > CHEVRON_HOLD_DEG) side = this.steerSide
    this.steerSide = side
    const left = side > 0
    const right = side < 0
    this.chevronLeft.enabled = left
    this.chevronRight.enabled = right
    if (!left && !right) return
    const t = clamp((Math.abs(signedDeg) - CHEVRON_FROM_DEG) / (90 - CHEVRON_FROM_DEG), 0, 1)
    const level = Math.round((CHEVRON_FLOOR + (1 - CHEVRON_FLOOR) * t) * 20) / 20
    if (level === this.chevronLevel) return
    this.chevronLevel = level
    const colour = scaled(BR_COLOUR.lime, level)
    for (const bar of this.chevronBars) bar.backgroundColor = colour
  }

  /** Flashes the bezel Lime. Call from the same place that plays the click. */
  pulse(): void {
    this.flash = 1
  }

  /** The walk: everything but the dial hides and it shrinks to 10 cm. */
  setCompact(compact: boolean): void {
    if (this.collapseFrom >= 0 || compact === this.compact) return
    this.compact = compact
    this.targetScale = compact ? COMPACT_SCALE : 1
    this.refreshLine()
  }

  /** LOCK: the dial collapses into a dot over 0.4 s. */
  collapse(): void {
    if (this.collapseFrom >= 0) return
    this.collapseFrom = getTime()
    this.collapseScale = this.scale
    this.setLine("")
    this.setSteer(0, false)
    this.showOpenHere(false)
  }

  /** Back from a collapse (LOCK lost during the roar): eases back to full or compact size. */
  uncollapse(): void {
    if (this.collapseFrom < 0) return
    this.collapseFrom = -1
  }

  /** The "Open it here" button, in the copy line's row (the line hides while it shows). */
  showOpenHere(visible: boolean): void {
    this.openHereRow.enabled = visible
    this.refreshLine()
  }

  get openHereVisible(): boolean {
    return this.openHereRow.enabled
  }

  private refreshLine(): void {
    this.line.getSceneObject().enabled = this.showLine && this.line.text.length > 0 && !this.compact
      && !this.openHereRow.enabled
  }

  /** Every frame while visible: lazy follow, bezel flash decay, scale easing, readout refresh. */
  update(): void {
    if (!this.root.enabled) return
    const dt = getDeltaTime()
    this.follow.update()

    if (this.flash > 0) {
      this.flash = Math.max(0, this.flash - dt / FLASH_SECONDS)
      this.bezel.borderColor = mix(this.bezelRest, BR_COLOUR.lime, this.flash)
    }

    if (this.collapseFrom >= 0) {
      const t = clamp((getTime() - this.collapseFrom) / COLLAPSE_SECONDS, 0, 1)
      const eased = t * t * t
      this.scale = this.collapseScale + (COLLAPSED_SCALE - this.collapseScale) * eased
    } else {
      this.scale += (this.targetScale - this.scale) * (1 - Math.exp(-dt / (BR_MOTION.open / 3)))
    }
    this.body.getTransform().setLocalScale(vec3.one().uniformScale(this.scale))

    this.readoutAge += dt
    if (this.readoutAge >= READOUT_PERIOD) {
      this.readoutAge = 0
      const text = formatCpm(this.readoutValue)
      if (text !== this.readoutText) {
        this.readoutText = text
        this.readout.text = text
      }
    }
  }

  private label(name: string, size: number, colour: vec4, width: number, height: number, y: number, font?: Font): Text {
    const object = child(name, this.body)
    object.getTransform().setLocalPosition(new vec3(0, y, 0.1))
    const text = brText(object, size, colour, width, height)
    if (font) text.font = font
    text.outlineSettings.enabled = true
    text.outlineSettings.size = 0.12
    text.outlineSettings.fill.color = BR_COLOUR.glass
    return text
  }

  private rect(name: string, parent: SceneObject, size: vec2, radius: number, fill: vec4): RoundedRectangle {
    const object = child(name, parent)
    const rect = object.createComponent(RoundedRectangle.getTypeName()) as RoundedRectangle
    rect.size = size
    rect.cornerRadius = radius
    rect.blendMode = RoundedRectBlendMode.Normal
    rect.backgroundColor = fill
    rect.renderOrder = BR_RENDER_ORDER.image
    rect.initialize()
    return rect
  }

  /** A "<" (side −1) or ">" (side 1) of two rounded bars, beside the bezel. */
  private chevron(name: string, side: number): SceneObject {
    const group = child(name, this.body)
    group.getTransform().setLocalPosition(new vec3(side * CHEVRON_X, 0, 0.1))
    const length = Math.SQRT2 * CHEVRON_ARM
    for (const arm of [1, -1]) {
      const bar = this.rect(name + (arm > 0 ? " upper" : " lower"), group, new vec2(length, 0.5), 0.25, BR_COLOUR.lime)
      bar.renderOrder = BR_RENDER_ORDER.text
      const transform = bar.getSceneObject().getTransform()
      transform.setLocalPosition(new vec3(0, arm * CHEVRON_ARM / 2, 0))
      transform.setLocalRotation(quat.angleAxis(-side * arm * 45 * DEG, vec3.forward()))
      this.chevronBars.push(bar)
    }
    return group
  }
}
