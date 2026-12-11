import {Interactable} from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable"
import {TargetingMode} from "InteractionKit.lspkg/Core/Interactor/Interactor"
import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
import {FlexDirection} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {RoundedRectangle, RoundedRectBlendMode} from "UIKit.lspkg/Scripts/Visuals/RoundedRectangle/RoundedRectangle"
import {AppStage} from "../Core/BendRealityTypes"
import {PlaceholderSound} from "../Sound/PlaceholderSound"
import {
  BR_COLOUR,
  BR_COPY,
  BR_MOTION,
  BR_RENDER_ORDER,
  BR_SIZE,
  BRLazyFollow,
  BRPose,
  brButton,
  brHeadPose,
  brLayout,
  brMono,
  brText,
} from "./BRTheme"

/**
 * FlowHUD: every surface the game loop owns, built at runtime from BRTheme (loop brief §4).
 *
 * - Step tag: mono `02 TEXTURES`, 60 cm, 10° above the gaze. A 2 s long pinch on it (or on the wordmark at Title)
 *   fires onDirectorRequested.
 * - Strip: one Grotesk line where SkinGrab's line sits (60 cm, 12° below), and the brew chip lower left.
 * - Title card, splice show, Error card and Caught card.
 *
 * FlowHUD never duplicates a module's own copy: the scan panel (ScanShape), SkinGrab's strip and badge (Catch) and
 * the dial's line and SIGNAL word (Signal, Hunt: the step tag keeps only its invisible Director hit box there). No
 * toasts over the scan panel or SkinGrab's line. It shows nothing at all in Portal, Emerge and Payoff.
 *
 * Every following surface rests until the gaze is FOLLOW_DEAD_ZONE_DEG off it (as SkinGrab's strip), and every
 * surface but the splice show grows in from GROW_FROM over BR_MOTION.open.
 *
 * AppController drives it: showStage(), say(), setChip(), playSplice(), showCaught(), showError(). Every method is
 * safe straight after createComponent (before this component's OnStart): the request is kept and applied when the
 * surfaces are built.
 */

const TAG = "[FlowHUD]"
const DEG = Math.PI / 180

/**
 * Where a long pinch opens the Director (loop brief §3.8). Change the trigger here; any other trigger just calls
 * director.toggle(). Empty = no hotspot.
 */
const DIRECTOR_HOTSPOTS: ("stepTag" | "wordmark")[] = ["stepTag", "wordmark"]

// TODO(BRTheme): move to BR_COPY (wordmark, titleTags, start, again, done, retry, spliced, brewingChip, ready,
// wallSet, stepTags).
const HUD_COPY = {
  wordmark: "BEND REALITY",
  titleTags: "SHAPE · TEXTURES · RIFT",
  start: "Start",
  again: "Again",
  done: "Done",
  retry: "Retry",
  spliced: "SPLICED",
  brewing: "BREWING",
  ready: "READY",
  number: "No.",
  wallSet: "Wall set.",
  tags: {
    ScanShape: "01 SHAPE",
    Catch: "02 TEXTURES",
    Splice: "03 SPLICE",
    Brewing: "04 BREW",
    Signal: "05 SIGNAL",
    Hunt: "05 SIGNAL",
    Portal: "06 RIFT",
    Emerge: "06 RIFT",
    Payoff: "06 RIFT",
    Caught: "07 CAUGHT",
  } as {[stage: string]: string},
}

// TODO(BRTheme): move to BR_MOTION (spliceSpiral, spliceHold, shockwave).
const SPLICE_SPIRAL = 0.6
const SPLICE_HOLD = 1.2
const SHOCKWAVE = 0.4
/** The chip's amber burst at SIGNAL (s). */
const CHIP_BURST = 0.4
const TOAST_SECONDS = 1.6
/** Animation clock step cap (s): a CPU hitch (the hybrid, the tiles) can't skip the flash or the hold. */
const MAX_STEP = 0.05
/** Presses on the same card closer than this are one press (s). */
const PRESS_DEBOUNCE = 0.4
/** Surfaces rest until the gaze is this far off them (degrees), as SkinGrab's. TODO(BRTheme): BR_MOTION.followDeadZoneDeg. */
const FOLLOW_DEAD_ZONE_DEG = 20
/** Surfaces grow in from this fraction of their size (SkinGrab's STRIP_GROW_FROM). */
const GROW_FROM = 0.6

// Text sizes, in scan-panel units (BR_SIZE values are cm at 80 cm; each surface is scaled by distance / 80, so a
// size is a visual angle wherever the surface sits).
const SIZE_WORDMARK = Math.round(BR_SIZE.body * 1.25) // 53, about 2.5°
const SIZE_SECONDARY = Math.round(BR_SIZE.body * 0.65) // 27, about 1.3°
/** Step tag and specimen card tags: SkinGrab's SECONDARY_SIZE, so the same tags read the same. TODO(BRTheme): BR_SIZE.secondary. */
const SIZE_STEP_TAG = 40
const SIZE_CHIP = 25
const SIZE_SPLICED = 30
const SIZE_CAUGHT_NAME = 34

// Strip (shared with SkinGrab's strip so the two line up).
const LINE_Y = 2.2
const ROW_Y = -2.2
const LINE_HEIGHT = 3.5
/** stepTagInStrip: the tag sits just above the strip line. */
const TAG_IN_STRIP_Y = 5.2
/** The step tag's text box, and its invisible hit box (x, y, depth). */
const TAG_BOX = new vec3(16, 3, 0.5)

// Brew chip, lower left (SkinGrab's badge sits lower right). It spans x −19.5…−9.5, 0.5 clear of SkinGrab's Quick
// grab (centred at x −2, 14 wide: −9…5, same row).
const CHIP_X = -14.5
const CHIP_W = 10
const CHIP_H = 3
const CHIP_PAD = 0.5
const CHIP_DOT = 0.8
const CHIP_ICON = 2.4
const CHIP_DOT_X = -CHIP_W / 2 + CHIP_PAD + CHIP_DOT / 2
const CHIP_ICON_X = CHIP_W / 2 - 0.3 - CHIP_ICON / 2
const CHIP_TEXT_LEFT = CHIP_DOT_X + CHIP_DOT / 2 + 0.5
const CHIP_TEXT_RIGHT_ICON = CHIP_ICON_X - CHIP_ICON / 2 - 0.4
const CHIP_TEXT_RIGHT = CHIP_W / 2 - CHIP_PAD

/** SkinGrab's badge slots in strip units (its BADGE_RIGHT 18, 3.2 slots, 0.5 gaps): where the catches start. */
const BADGE_SLOT_X = [8.1, 11.8]
const BADGE_SLOT = 3.2

// Splice show, in its own surface's units.
const CARD_SIDE = 8
const CARD_X = 7
const CARD_TAG_Y = -5.3
const HYBRID_SIDE = 12
const SPLICED_Y = 8.4
const GLITCH_OFFSET = 0.6
const FLASH_CM = 20
const SHOCKWAVE_CM = 30
const SPIRAL_TURN = 3 * Math.PI // 540°
const SPIRAL_END_SCALE = 0.6
/** Back-out strength that peaks near 1.08 (BEND pop 0 → 1.08 → 1). */
const POP_OVERSHOOT = 1.4

// Title card.
const WORDMARK_Y = 5.6
const WORDMARK_BOX = new vec3(34, 5, 0.5)
const SPLIT_OFFSET = 0.3
const TITLE_LINE_Y = 1.4
const TITLE_TAGS_Y = -2.4
const TITLE_ACTIONS_Y = -6.2

// Error card.
const ERROR_ICON_Y = 5.2
const ERROR_ICON = 4.4
const ERROR_LINE_Y = 1.0
const ERROR_ACTIONS_Y = -3.6

// Caught card.
const CAUGHT_DROP_DEG = 4
const CAUGHT_SQUARE = 6
const CAUGHT_SQUARE_X = 11
const CAUGHT_ROW_Y = 4.6
const CAUGHT_NAME_Y = 0.4
const CAUGHT_LINE_Y = -2.8
const CAUGHT_ACTIONS_Y = -6.8

/** Specimen squares: 12 % rounded corners, a hairline about 2 mm wide (as SkinGrab's). */
const CORNER = 0.12
const HAIRLINE = 0.27
const ACTIONS_WIDTH = 2 * BR_SIZE.buttonWidth + BR_SIZE.columnGap

const ORDER_CAPSULE = BR_RENDER_ORDER.image
const ORDER_SQUARE = BR_RENDER_ORDER.button + 1
const ORDER_OVERLAY = BR_RENDER_ORDER.button + 2
// TODO(BRTheme): move to BR_RENDER_ORDER.fx (36).
const ORDER_FX = 36

/** Stages where say() lines show (the strip is FlowHUD's there). */
const LINE_STAGES: AppStage[] = [AppStage.Title, AppStage.Catch, AppStage.Splice, AppStage.Brewing, AppStage.Caught]
/** Stages where the strip must stay clear: the dial owns copy (Signal, Hunt), the rift owns the view. */
const QUIET_STAGES: AppStage[] = [AppStage.Signal, AppStage.Hunt, AppStage.Portal, AppStage.Emerge, AppStage.Payoff]
const RIFT_STAGES: AppStage[] = [AppStage.Portal, AppStage.Emerge, AppStage.Payoff]
/** Not Error: a ticking BREWING under "That didn't bend" contradicts the card. The chip's state is kept for after. */
const CHIP_STAGES: AppStage[] = [AppStage.Catch, AppStage.Splice, AppStage.Brewing, AppStage.Signal]
/**
 * stepTagInStrip: the tag only shows where FlowHUD owns the strip. Not Error: the Error card's line sits where the
 * in-strip tag would (about 8° below the gaze).
 */
const STRIP_TAG_STAGES: AppStage[] = [AppStage.Splice, AppStage.Brewing, AppStage.Caught]

export type ChipState = "hidden" | "brewing" | "ready"

export interface SpliceShow {
  /** Catch A (raw, 256²). */
  a: Texture
  /** Catch B. */
  b: Texture
  /** e.g. "RUST". */
  nameA: string
  /** e.g. "MOSS". */
  nameB: string
}

export interface SpliceHooks {
  /**
   * Called exactly once, at the start of the 120 ms white flash. Returns the hybrid. AppController runs
   * combineSkins here, so the CPU hitch hides under the flash. If it throws, FlowHUD logs and uses `a`.
   */
  makeHybrid: () => Texture
  /** Called once when the 1.2 s hold starts (nothing moves then). AppController makes the two seamless tiles here. */
  onHold?: () => void
}

export interface CaughtShow {
  a: Texture
  b: Texture
  hybrid: Texture
  /** "RUST × MOSS". */
  name: string
  /** 1, 2, 3 … shown "No. 003". */
  number: number
  /** World position of the rift; the card goes beside it, not over it. */
  riftPosition?: vec3
}

type SplicePhase = "fly" | "spiral" | "unfold" | "glitch" | "hold" | "collect"

interface SpliceRun {
  show: SpliceShow
  hooks: SpliceHooks
  done: () => void
  phase: SplicePhase
  /** Seconds in the current phase (capped steps). */
  phaseT: number
  hybrid: Texture | null
  /** Seconds since the flash; -1 before it and once the flash and shockwave are over. */
  fxT: number
  glitchFrame: number
  fromA: vec3
  fromB: vec3
  fromScale: number
  flyFrom: vec3
  flyToScale: number
}

interface PendingSplice {
  show: SpliceShow
  hooks: SpliceHooks
  done: () => void
}

interface SpliceCard {
  object: SceneObject
  rect: RoundedRectangle
  tag: Text
}

interface FxQuad {
  object: SceneObject
  material: Material
}

/** One surface: its root (scaled distance / 80) and, unless it is placed once, its lazy follow. */
class Surface {
  shown = false
  /** getTime() when it last appeared (it grows in over BR_MOTION.open); -1 = at full size. */
  openedAt = -1

  constructor(
    readonly root: SceneObject,
    readonly follow: BRLazyFollow | null,
    /** distance / 80: its full world scale. */
    readonly baseScale: number,
  ) {}
}

/** A long pinch: started on trigger, cancelled on release, fired once by whoever reads progress(). */
class Hold {
  private since = -1
  fired = false

  start(): void {
    this.since = getTime()
    this.fired = false
  }

  cancel(): void {
    this.since = -1
  }

  get holding(): boolean {
    return this.since >= 0
  }

  progress(seconds: number): number {
    if (this.since < 0) return 0
    return Math.min(1, (getTime() - this.since) / Math.max(0.1, seconds))
  }
}

@component
export class FlowHUD extends BaseScriptComponent {
  @input
  @allowUndefined
  @hint("Unlit image material for the splice flash, shockwave and glitch copies (Materials/SkinGrab/ImageMaterial). Cloned additive at start. Empty = loaded from that path")
  fxMaterial: Material

  @input
  @allowUndefined
  @hint("Optional: plays at the splice flash (e.g. glitter_short_2 + thud)")
  spliceSound: AudioTrackAsset

  @input
  @allowUndefined
  @hint("Optional: plays when the Caught card appears (e.g. glitter_short_3)")
  caughtSound: AudioTrackAsset

  @input
  @hint("Long pinch on the step tag (or the wordmark at Title) that opens the Director, and Again's hold for a new scan (s)")
  directorHoldSeconds: number = 2

  @input
  @hint("Step tag angle above the gaze (degrees)")
  stepTagDeg: number = 10

  @input
  @hint("On: the step tag sits just above the strip line and only shows where FlowHUD owns the strip (Splice, Brewing, Caught)")
  stepTagInStrip: boolean = false

  @input
  @hint("Strip, step tag and Error card distance (cm)")
  stripDistanceCm: number = 60

  @input
  @hint("Strip angle below the gaze (degrees); SkinGrab's strip sits at the same place")
  stripDropDeg: number = 12

  @input
  @hint("Title card distance (cm)")
  titleDistanceCm: number = 70

  @input
  @hint("Title card angle below the gaze (degrees)")
  titleDropDeg: number = 3

  @input
  @hint("Splice show distance (cm)")
  spliceDistanceCm: number = 58

  @input
  @hint("Splice show angle below the gaze (degrees)")
  spliceDropDeg: number = 2

  @input
  @hint("Error card angle below the gaze (degrees)")
  errorDropDeg: number = 8

  @input
  @hint("Caught card distance (cm)")
  caughtDistanceCm: number = 70

  @input
  @hint("Caught card: degrees right of the head-to-rift direction. 22 keeps its left edge (about 11° left of its centre) clear of a 35 cm trophy and its ring")
  caughtSideDeg: number = 22

  private readonly startPressed = new Event<void>()
  private readonly againPressed = new Event<void>()
  private readonly rescanPressed = new Event<void>()
  private readonly donePressed = new Event<void>()
  private readonly retryPressed = new Event<void>()
  private readonly sparePressed = new Event<void>()
  private readonly directorRequested = new Event<void>()

  private built = false
  private disposed = false
  private tickErrorLogged = false

  // Requested state (kept before the build, applied by refresh()).
  private tagText = ""
  private tagAllowed = false
  /** Signal and Hunt: the tag's label hides (the dial says SIGNAL), its Director hit box stays. */
  private tagMuted = false
  private lineText = ""
  private lineUntil = 0
  private lineAllowed = false
  private toastText = ""
  private toastUntil = 0
  private toastAllowed = true
  private chipState: ChipState = "hidden"
  private chipAllowed = false
  private brewStartedAt = 0
  private burstT = -1
  private chipIcon: Texture | null = null
  private chipSeconds = -1
  private titleVisible = false
  private titleSplitT = -1
  private errorVisible = false
  private caught: CaughtShow | null = null
  private caughtFilled = false
  private pendingSplice: PendingSplice | null = null
  private run: SpliceRun | null = null
  private lastPressAt = -10

  private readonly tagHold = new Hold()
  private readonly wordmarkHold = new Hold()
  private readonly againHold = new Hold()

  // Built surfaces.
  private hudRoot: SceneObject
  private surfaces: Surface[] = []
  private stripSurface: Surface
  private tagSurface: Surface | null = null
  private titleSurface: Surface
  private spliceSurface: Surface
  private errorSurface: Surface
  private caughtSurface: Surface

  private tagObject: SceneObject
  private tagLabel: Text
  private lineObject: SceneObject
  private lineLabel: Text

  private chipObject: SceneObject
  private chipCapsule: RoundedRectangle
  private chipDot: RoundedRectangle
  private chipText: Text
  private chipIconObject: SceneObject
  private chipIconRect: RoundedRectangle
  private chipIconShown: boolean | null = null

  private splitIce: Text
  private splitMagenta: Text

  private cardA: SpliceCard
  private cardB: SpliceCard
  private hybridObject: SceneObject
  private hybridRectObject: SceneObject
  private hybridRect: RoundedRectangle
  private glitchIce: FxQuad | null = null
  private glitchMagenta: FxQuad | null = null
  private flashQuad: FxQuad | null = null
  private ringQuad: FxQuad | null = null
  private splicedObject: SceneObject
  private splicedWord: Text
  private splicedNames: Text

  private caughtA: RoundedRectangle
  private caughtB: RoundedRectangle
  private caughtHybrid: RoundedRectangle
  private caughtName: Text

  private fxBase: Material | null = null
  private quad: RenderMesh | null = null
  private ringMesh: RenderMesh | null = null
  private radialTex: Texture | null = null
  private ribbonTex: Texture | null = null
  private spliceAudio: AudioComponent | null = null
  private caughtAudio: AudioComponent | null = null
  private feedback?: PlaceholderSound

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.onStart())
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
    this.createEvent("OnDestroyEvent").bind(() => this.onDestroyed())
  }

  // ------------------------------------------------------------------ events

  /** Title: Start. */
  get onStartPressed(): PublicApi<void> {
    return this.startPressed.publicApi()
  }

  /** Caught: Again (short press). */
  get onAgainPressed(): PublicApi<void> {
    return this.againPressed.publicApi()
  }

  /** Caught: Again held directorHoldSeconds (a new scan). */
  get onRescanPressed(): PublicApi<void> {
    return this.rescanPressed.publicApi()
  }

  /** Caught: Done. */
  get onDonePressed(): PublicApi<void> {
    return this.donePressed.publicApi()
  }

  /** Error: Retry. */
  get onRetryPressed(): PublicApi<void> {
    return this.retryPressed.publicApi()
  }

  /** Error: Use a spare. */
  get onSparePressed(): PublicApi<void> {
    return this.sparePressed.publicApi()
  }

  /** A long pinch on the step tag or the wordmark (DIRECTOR_HOTSPOTS). */
  get onDirectorRequested(): PublicApi<void> {
    return this.directorRequested.publicApi()
  }

  get isBuilt(): boolean {
    return this.built
  }

  // -------------------------------------------------------------- public API

  /** Applies the loop brief's §4.1 row for `stage`; cancels anything left from the previous stage. */
  showStage(stage: AppStage): void {
    this.applyStage(stage)
    this.refresh()
  }

  /** Strip line. "" hides it; holdSeconds > 0 hides it after that long. */
  say(line: string, holdSeconds?: number): void {
    this.lineText = line ?? ""
    this.lineUntil = this.lineText !== "" && holdSeconds !== undefined && holdSeconds > 0 ? getTime() + holdSeconds : 0
    this.refresh()
  }

  /** The brew chip. brewStartedAt = getTime() at Brew it (the clock counts from there). */
  setChip(state: ChipState, brewStartedAt?: number): void {
    this.chipState = state
    if (brewStartedAt !== undefined && brewStartedAt !== null) {
      this.brewStartedAt = brewStartedAt
    } else if (state === "brewing" && this.brewStartedAt <= 0) {
      this.brewStartedAt = getTime()
    }
    if (state !== "hidden") this.burstT = -1
    this.chipSeconds = -1
    this.refresh()
  }

  /** Amber burst (0.4 s), then the chip hides. Safe to call twice: a running burst carries on. */
  chipBurst(): void {
    if (this.burstT >= 0) return
    this.burstT = 0
    this.refresh()
  }

  /**
   * The splice show (≈ 3 s): the two catches fly out of the badge, spiral in, flash (makeHybrid), the hybrid pops,
   * glitches, holds (onHold) and flies into the chip. `done` fires at most once, never after hideAll() or a
   * showStage() to another stage. A second playSplice replaces the first (whose done never fires).
   */
  playSplice(show: SpliceShow, hooks: SpliceHooks, done: () => void): void {
    if (!show || !show.a || !hooks || typeof hooks.makeHybrid !== "function") {
      print(`${TAG} playSplice ignored: it needs two textures and a makeHybrid hook`)
      return
    }
    const safeDone = typeof done === "function" ? done : () => {}
    if (!this.built) {
      this.pendingSplice = {show, hooks, done: safeDone}
      return
    }
    this.startSplice(show, hooks, safeDone)
  }

  /** The Caught card, placed once beside the rift (no follow). */
  showCaught(show: CaughtShow): void {
    if (!show) return
    this.caught = show
    this.caughtFilled = false
    this.againHold.cancel()
    this.refresh()
  }

  /** BR_COPY.error with Retry and Use a spare. */
  showError(): void {
    this.errorVisible = true
    this.refresh()
  }

  /** A strip line for `seconds` (default 1.6), then the strip line returns to what it was. */
  toast(line: string, seconds?: number): void {
    this.toastText = line ?? ""
    const hold = seconds !== undefined && seconds > 0 ? seconds : TOAST_SECONDS
    this.toastUntil = this.toastText !== "" ? getTime() + hold : 0
    this.refresh()
  }

  /** Hides every surface and cancels the splice show (its done never fires). The next showStage() shows them again. */
  hideAll(): void {
    this.cancelSplice("hideAll")
    this.tagText = ""
    this.tagAllowed = false
    this.lineText = ""
    this.lineUntil = 0
    this.toastText = ""
    this.toastUntil = 0
    this.titleVisible = false
    this.errorVisible = false
    this.caught = null
    this.chipState = "hidden"
    this.burstT = -1
    this.cancelHolds()
    this.refresh()
  }

  // --------------------------------------------------------------- the stages

  private applyStage(stage: AppStage): void {
    if (stage !== AppStage.Splice) this.cancelSplice("stage " + stage)
    this.feedback?.stop("stamp")
    this.feedback?.stop("error")
    this.cancelHolds()
    this.titleVisible = stage === AppStage.Title
    if (this.titleVisible) this.titleSplitT = 0
    this.errorVisible = stage === AppStage.Error
    if (stage !== AppStage.Caught) this.caught = null
    // Error keeps the tag of the stage that failed.
    if (stage !== AppStage.Error) this.tagText = HUD_COPY.tags[stage] ?? ""
    this.tagAllowed = this.tagShownIn(stage)
    this.tagMuted = stage === AppStage.Signal || stage === AppStage.Hunt
    this.lineText = stage === AppStage.Brewing ? BR_COPY.brewing : ""
    this.lineUntil = 0
    this.lineAllowed = LINE_STAGES.indexOf(stage) >= 0
    // Not over the scan panel or SkinGrab's line either: the Director's status line reports the wall there.
    this.toastAllowed = QUIET_STAGES.indexOf(stage) < 0 && stage !== AppStage.ScanShape && stage !== AppStage.Catch
    this.chipAllowed = CHIP_STAGES.indexOf(stage) >= 0

    switch (stage) {
      case AppStage.Title:
        this.chipState = "hidden"
        this.chipIcon = null
        this.brewStartedAt = 0
        this.burstT = -1
        break
      case AppStage.ScanShape:
      case AppStage.Catch:
        // A new round: the last hybrid's icon goes.
        this.chipIcon = null
        break
      case AppStage.Brewing:
        if (this.chipState === "hidden") {
          this.chipState = "brewing"
          if (this.brewStartedAt <= 0) this.brewStartedAt = getTime()
        }
        break
      case AppStage.Signal:
        // The dial comes out of the chip: burst now, whether or not AppController calls chipBurst().
        if (this.burstT < 0 && this.chipState !== "hidden") this.burstT = 0
        break
      case AppStage.Splice:
      case AppStage.Error:
        break
      default:
        this.chipState = "hidden"
        this.burstT = -1
        break
    }
  }

  private tagShownIn(stage: AppStage): boolean {
    if (stage === AppStage.Title || RIFT_STAGES.indexOf(stage) >= 0) return false
    if (stage !== AppStage.Error && HUD_COPY.tags[stage] === undefined) return false
    if (this.stepTagInStrip) return STRIP_TAG_STAGES.indexOf(stage) >= 0
    return true
  }

  // -------------------------------------------------------------------- build

  private onStart(): void {
    if (this.built || this.disposed) return
    try {
      this.build()
    } catch (error) {
      print(`${TAG} Build failed, the HUD stays hidden: ${error}`)
      if (this.hudRoot) this.hudRoot.enabled = false
      return
    }
    this.built = true
    print(`${TAG} Ready: step tag ${this.stepTagInStrip ? "in the strip" : this.stepTagDeg + "° above the gaze"}, `
      + `Director hotspots [${DIRECTOR_HOTSPOTS.join(", ")}], FX ${this.fxBase ? "on" : "off (no image material)"}`)
    const pending = this.pendingSplice
    this.pendingSplice = null
    if (pending) this.startSplice(pending.show, pending.hooks, pending.done)
    this.refresh()
  }

  private build(): void {
    const root = child("FlowHUD surfaces", this.sceneObject)
    this.hudRoot = root
    this.loadFx()
    this.buildStrip(root)
    this.buildTag(root)
    this.buildTitle(root)
    this.buildSplice(root)
    this.buildError(root)
    this.buildCaught(root)
    this.spliceAudio = this.makeAudio(this.spliceSound)
    this.caughtAudio = this.makeAudio(this.caughtSound)
    this.feedback = new PlaceholderSound(this.sceneObject, ["press", "error", "stamp", "splice"])
    // Everything was built enabled (UIKit initialises on enabled objects); now hide it all.
    for (let i = 0; i < this.surfaces.length; i++) {
      this.surfaces[i].root.enabled = false
      this.surfaces[i].shown = false
    }
  }

  private loadFx(): void {
    let base: Material | null = this.fxMaterial ?? null
    if (!base) {
      try {
        base = requireAsset("../../Materials/SkinGrab/ImageMaterial.mat") as Material
      } catch (error) {
        print(`${TAG} ImageMaterial missing, the splice show runs without flash and shockwave: ${error}`)
        base = null
      }
    }
    this.fxBase = base
    this.quad = quadMesh()
    this.ringMesh = ringMesh(64, 0.86)
    this.radialTex = radialTexture(64)
    this.ribbonTex = ribbonTexture()
  }

  /** A surface root scaled distance / 80, with a lazy follow `dropDeg` below the gaze (null = placed once). */
  private surface(parent: SceneObject, name: string, distance: number, dropDeg: number | null): Surface {
    const root = child(name, parent)
    const scale = distance / BR_SIZE.panelDistance
    root.getTransform().setWorldScale(vec3.one().uniformScale(scale))
    const follow = dropDeg === null ? null
      : new BRLazyFollow(root.getTransform(), distance, distance * Math.tan(dropDeg * DEG), BR_MOTION.follow,
        FOLLOW_DEAD_ZONE_DEG)
    const surface = new Surface(root, follow, scale)
    this.surfaces.push(surface)
    return surface
  }

  private buildStrip(root: SceneObject): void {
    this.stripSurface = this.surface(root, "Flow strip", this.stripDistance(), this.stripDropDeg)
    const strip = this.stripSurface.root

    const line = child("Strip line", strip)
    line.getTransform().setLocalPosition(new vec3(0, LINE_Y, 0))
    this.lineLabel = outlined(brText(line, BR_SIZE.body, BR_COLOUR.ink, BR_SIZE.panelWidth, LINE_HEIGHT))
    this.lineObject = line

    const chip = child("Brew chip", strip)
    chip.getTransform().setLocalPosition(new vec3(CHIP_X, ROW_Y, 0))
    new CanvasController(chip).ensure(new vec2(CHIP_W, CHIP_H))
    this.chipCapsule = roundRect(chip, "Chip capsule", new vec2(CHIP_W, CHIP_H), CHIP_H / 2, vec3.zero(),
      ORDER_CAPSULE, withAlpha(BR_COLOUR.glass, 0.45), 0.15, BR_COLOUR.fog)
    this.chipDot = roundRect(chip, "Chip dot", new vec2(CHIP_DOT, CHIP_DOT), CHIP_DOT / 2,
      new vec3(CHIP_DOT_X, 0, 0.2), ORDER_SQUARE, BR_COLOUR.lime, 0, null)
    const text = child("Chip text", chip)
    text.getTransform().setLocalPosition(new vec3(0, 0, 0.2))
    this.chipText = brMono(text, SIZE_CHIP, BR_COLOUR.ink, CHIP_W, CHIP_H)
    this.chipText.horizontalAlignment = HorizontalAlignment.Left
    this.chipText.horizontalOverflow = HorizontalOverflow.Shrink
    this.chipText.renderOrder = ORDER_OVERLAY
    this.chipIconRect = specimenSquare(chip, "Chip hybrid", CHIP_ICON, new vec3(CHIP_ICON_X, 0, 0.2))
    this.chipIconObject = this.chipIconRect.getSceneObject()
    this.chipObject = chip
  }

  private buildTag(root: SceneObject): void {
    let parent: SceneObject
    if (this.stepTagInStrip) {
      parent = this.stripSurface.root
      this.tagSurface = null
    } else {
      this.tagSurface = this.surface(root, "Step tag", this.stripDistance(), -this.stepTagDeg)
      parent = this.tagSurface.root
    }
    const tag = child("Step tag label", parent)
    if (this.stepTagInStrip) tag.getTransform().setLocalPosition(new vec3(0, TAG_IN_STRIP_Y, 0))
    this.tagLabel = brMono(tag, SIZE_STEP_TAG, BR_COLOUR.fog, TAG_BOX.x, TAG_BOX.y)
    this.tagLabel.horizontalOverflow = HorizontalOverflow.Shrink
    if (DIRECTOR_HOTSPOTS.indexOf("stepTag") >= 0) this.hitBox(tag, "Director hotspot", TAG_BOX, this.tagHold)
    this.tagObject = tag
  }

  private buildTitle(root: SceneObject): void {
    this.titleSurface = this.surface(root, "Title card", positive(this.titleDistanceCm, 70), this.titleDropDeg)
    const card = this.titleSurface.root

    // Wordmark: Ink, with an Ice copy left and a Magenta copy right behind it that fade on show (chromatic split).
    const word = child("Wordmark", card)
    word.getTransform().setLocalPosition(new vec3(0, WORDMARK_Y, 0))
    const ice = child("Wordmark ice", word)
    ice.getTransform().setLocalPosition(new vec3(-SPLIT_OFFSET, 0, -0.05))
    this.splitIce = brText(ice, SIZE_WORDMARK, BR_COLOUR.ice, WORDMARK_BOX.x, WORDMARK_BOX.y)
    this.splitIce.renderOrder = BR_RENDER_ORDER.text - 1
    this.splitIce.text = HUD_COPY.wordmark
    const magenta = child("Wordmark magenta", word)
    magenta.getTransform().setLocalPosition(new vec3(SPLIT_OFFSET, 0, -0.05))
    this.splitMagenta = brText(magenta, SIZE_WORDMARK, BR_COLOUR.magenta, WORDMARK_BOX.x, WORDMARK_BOX.y)
    this.splitMagenta.renderOrder = BR_RENDER_ORDER.text - 1
    this.splitMagenta.text = HUD_COPY.wordmark
    const ink = child("Wordmark ink", word)
    outlined(brText(ink, SIZE_WORDMARK, BR_COLOUR.ink, WORDMARK_BOX.x, WORDMARK_BOX.y)).text = HUD_COPY.wordmark
    if (DIRECTOR_HOTSPOTS.indexOf("wordmark") >= 0) this.hitBox(word, "Director hotspot", WORDMARK_BOX, this.wordmarkHold)

    const line = child("Title line", card)
    line.getTransform().setLocalPosition(new vec3(0, TITLE_LINE_Y, 0))
    outlined(brText(line, BR_SIZE.body, BR_COLOUR.ink, BR_SIZE.panelWidth, 6)).text = BR_COPY.title

    const tags = child("Title tags", card)
    tags.getTransform().setLocalPosition(new vec3(0, TITLE_TAGS_Y, 0))
    brMono(tags, SIZE_SECONDARY, BR_COLOUR.fog, BR_SIZE.panelWidth, 2.5).text = HUD_COPY.titleTags

    const actions = child("Title actions", card)
    actions.getTransform().setLocalPosition(new vec3(0, TITLE_ACTIONS_Y, 0))
    new CanvasController(actions).ensure(new vec2(BR_SIZE.buttonWidth, BR_SIZE.controlHeight))
    const layout = brLayout(actions, BR_SIZE.buttonWidth, BR_SIZE.controlHeight, FlexDirection.Row)
    brButton(actions, HUD_COPY.start, () => this.press("Start", this.titleVisible, this.startPressed), "Primary")
    layout.refreshChildren()
  }

  private buildSplice(root: SceneObject): void {
    const distance = this.spliceDistance()
    this.spliceSurface = this.surface(root, "Splice show", distance, this.spliceDropDeg)
    const view = this.spliceSurface.root
    const scale = distance / BR_SIZE.panelDistance

    this.cardA = this.spliceCard(view, "Splice card A")
    this.cardB = this.spliceCard(view, "Splice card B")

    // The hybrid: a 12 × 12 specimen with a Magenta rim, and its Ice / Magenta glitch copies.
    const hybrid = child("Splice hybrid", view)
    this.hybridRect = specimenSquare(hybrid, "Hybrid", HYBRID_SIDE, new vec3(0, 0, 0.2))
    this.hybridRectObject = this.hybridRect.getSceneObject()
    this.glitchIce = this.fxQuad(hybrid, "Glitch ice", this.quad, this.radialTex, BR_COLOUR.ice, ORDER_FX)
    this.glitchMagenta = this.fxQuad(hybrid, "Glitch magenta", this.quad, this.radialTex, BR_COLOUR.magenta, ORDER_FX)
    if (this.glitchIce) {
      this.glitchIce.object.getTransform().setLocalPosition(new vec3(-GLITCH_OFFSET, 0, 0.35))
      this.glitchIce.object.getTransform().setLocalScale(new vec3(HYBRID_SIDE, HYBRID_SIDE, 1))
    }
    if (this.glitchMagenta) {
      this.glitchMagenta.object.getTransform().setLocalPosition(new vec3(GLITCH_OFFSET, 0, 0.35))
      this.glitchMagenta.object.getTransform().setLocalScale(new vec3(HYBRID_SIDE, HYBRID_SIDE, 1))
    }
    this.hybridObject = hybrid

    // SPLICED: RUST × MOSS, split at the colon so SPLICED can be Magenta and the names Ink.
    const spliced = child("Spliced title", view)
    spliced.getTransform().setLocalPosition(new vec3(0, SPLICED_Y, 0.2))
    const half = BR_SIZE.panelWidth / 2
    const wordObject = child("Spliced word", spliced)
    this.splicedWord = outlined(brMono(wordObject, SIZE_SPLICED, BR_COLOUR.magenta, half, 3))
    this.splicedWord.horizontalAlignment = HorizontalAlignment.Right
    this.splicedWord.horizontalOverflow = HorizontalOverflow.Shrink
    this.splicedWord.layoutRect = Rect.create(-half, -0.4, -1.5, 1.5)
    this.splicedWord.text = HUD_COPY.spliced + ":"
    const namesObject = child("Spliced names", spliced)
    this.splicedNames = outlined(brMono(namesObject, SIZE_SPLICED, BR_COLOUR.ink, half, 3))
    this.splicedNames.horizontalAlignment = HorizontalAlignment.Left
    this.splicedNames.horizontalOverflow = HorizontalOverflow.Shrink
    this.splicedNames.layoutRect = Rect.create(0.4, half, -1.5, 1.5)
    this.splicedObject = spliced

    // FX: the white flash disc and the Magenta shockwave ring (additive, in front of the cards).
    this.flashQuad = this.fxQuad(view, "Splice flash", this.quad, this.radialTex, BR_COLOUR.white, ORDER_FX)
    if (this.flashQuad) {
      const side = FLASH_CM / scale
      this.flashQuad.object.getTransform().setLocalPosition(new vec3(0, 0, 0.6))
      this.flashQuad.object.getTransform().setLocalScale(new vec3(side, side, 1))
    }
    this.ringQuad = this.fxQuad(view, "Splice shockwave", this.ringMesh, this.ribbonTex, BR_COLOUR.magenta, ORDER_FX)
    if (this.ringQuad) this.ringQuad.object.getTransform().setLocalPosition(new vec3(0, 0, 0.5))

    this.resetSpliceVisuals()
  }

  private spliceCard(parent: SceneObject, name: string): SpliceCard {
    const object = child(name, parent)
    const rect = specimenSquare(object, "Swatch", CARD_SIDE, new vec3(0, 0, 0.2))
    const tagObject = child("Tag", object)
    tagObject.getTransform().setLocalPosition(new vec3(0, CARD_TAG_Y, 0.2))
    const tag = outlined(brMono(tagObject, SIZE_STEP_TAG, BR_COLOUR.ink, CARD_SIDE + 6, 2))
    tag.horizontalOverflow = HorizontalOverflow.Shrink
    tag.renderOrder = ORDER_OVERLAY
    return {object, rect, tag}
  }

  private buildError(root: SceneObject): void {
    this.errorSurface = this.surface(root, "Error card", this.stripDistance(), this.errorDropDeg)
    const card = this.errorSurface.root

    const icon = child("Error icon", card)
    icon.getTransform().setLocalPosition(new vec3(0, ERROR_ICON_Y, 0))
    roundRect(icon, "Error ring", new vec2(ERROR_ICON, ERROR_ICON), ERROR_ICON / 2, vec3.zero(), ORDER_SQUARE,
      fade(BR_COLOUR.glass, 0), 0.3, BR_COLOUR.amber)
    const mark = child("Error mark", icon)
    mark.getTransform().setLocalPosition(new vec3(0, 0, 0.2))
    const markText = brMono(mark, BR_SIZE.headline, BR_COLOUR.amber, ERROR_ICON, ERROR_ICON)
    markText.renderOrder = ORDER_OVERLAY
    markText.text = "!"

    const line = child("Error line", card)
    line.getTransform().setLocalPosition(new vec3(0, ERROR_LINE_Y, 0))
    outlined(brText(line, BR_SIZE.body, BR_COLOUR.ink, BR_SIZE.panelWidth, LINE_HEIGHT)).text = BR_COPY.error

    const actions = child("Error actions", card)
    actions.getTransform().setLocalPosition(new vec3(0, ERROR_ACTIONS_Y, 0))
    new CanvasController(actions).ensure(new vec2(ACTIONS_WIDTH, BR_SIZE.controlHeight))
    const layout = brLayout(actions, ACTIONS_WIDTH, BR_SIZE.controlHeight, FlexDirection.Row)
    brButton(actions, HUD_COPY.retry, () => this.press("Retry", this.errorVisible, this.retryPressed), "Primary")
    brButton(actions, BR_COPY.useSpare, () => this.press("Use a spare", this.errorVisible, this.sparePressed), "Secondary")
    layout.refreshChildren()
  }

  private buildCaught(root: SceneObject): void {
    this.caughtSurface = this.surface(root, "Caught card", positive(this.caughtDistanceCm, 70), null)
    const card = this.caughtSurface.root

    const row = child("Caught specimens", card)
    row.getTransform().setLocalPosition(new vec3(0, CAUGHT_ROW_Y, 0))
    this.caughtA = specimenSquare(row, "Catch A", CAUGHT_SQUARE, new vec3(-CAUGHT_SQUARE_X, 0, 0))
    this.caughtB = specimenSquare(row, "Catch B", CAUGHT_SQUARE, new vec3(0, 0, 0))
    this.caughtHybrid = specimenSquare(row, "Hybrid", CAUGHT_SQUARE, new vec3(CAUGHT_SQUARE_X, 0, 0))
    this.operator(row, "Plus", "+", -CAUGHT_SQUARE_X / 2)
    this.operator(row, "Equals", "=", CAUGHT_SQUARE_X / 2)

    const name = child("Caught name", card)
    name.getTransform().setLocalPosition(new vec3(0, CAUGHT_NAME_Y, 0))
    this.caughtName = brMono(name, SIZE_CAUGHT_NAME, BR_COLOUR.ink, BR_SIZE.panelWidth, 2.6)
    this.caughtName.horizontalOverflow = HorizontalOverflow.Shrink

    const line = child("Caught line", card)
    line.getTransform().setLocalPosition(new vec3(0, CAUGHT_LINE_Y, 0))
    outlined(brText(line, BR_SIZE.body, BR_COLOUR.ink, BR_SIZE.panelWidth, LINE_HEIGHT)).text = BR_COPY.caught

    const actions = child("Caught actions", card)
    actions.getTransform().setLocalPosition(new vec3(0, CAUGHT_ACTIONS_Y, 0))
    new CanvasController(actions).ensure(new vec2(ACTIONS_WIDTH, BR_SIZE.controlHeight))
    const layout = brLayout(actions, ACTIONS_WIDTH, BR_SIZE.controlHeight, FlexDirection.Row)
    // Again: a short press goes again with the same shape; held directorHoldSeconds it asks for a new scan.
    const again = brButton(actions, HUD_COPY.again, () => this.onAgainReleased(), "Primary")
    again.button.onTriggerDown.add(() => {
      if (this.caught) this.againHold.start()
    })
    again.button.onTriggerEndOutside.add(() => this.againHold.cancel())
    again.button.onTriggerCanceled.add(() => this.againHold.cancel())
    brButton(actions, HUD_COPY.done, () => this.press("Done", this.caught !== null, this.donePressed), "Secondary")
    layout.refreshChildren()
  }

  private operator(parent: SceneObject, name: string, glyph: string, x: number): void {
    const object = child(name, parent)
    object.getTransform().setLocalPosition(new vec3(x, 0, 0))
    brMono(object, BR_SIZE.body, BR_COLOUR.fog, 3, CAUGHT_SQUARE).text = glyph
  }

  /** An invisible box the hands can long-pinch (collider + Interactable), driving `hold`. */
  private hitBox(parent: SceneObject, name: string, size: vec3, hold: Hold): void {
    const object = child(name, parent)
    const collider = object.createComponent("Physics.ColliderComponent")
    const shape = Shape.createBoxShape()
    shape.size = size
    collider.shape = shape
    collider.fitVisual = false
    const interactable = object.createComponent(Interactable.getTypeName()) as Interactable
    interactable.targetingMode = TargetingMode.All
    interactable.colliders = [collider]
    interactable.onTriggerStart.add(() => hold.start())
    const end = () => this.endHold(hold)
    interactable.onTriggerEnd.add(end)
    interactable.onTriggerEndOutside.add(end)
    interactable.onTriggerCanceled.add(end)
  }

  /** An additive unlit quad (black = see-through), hidden until used. Null without the image material. */
  private fxQuad(parent: SceneObject, name: string, mesh: RenderMesh | null, texture: Texture | null, colour: vec4,
    order: number): FxQuad | null {
    if (!this.fxBase || !mesh || !texture) return null
    const object = child(name, parent)
    const visual = object.createComponent("Component.RenderMeshVisual")
    visual.mesh = mesh
    const material = this.fxBase.clone()
    material.mainPass.blendMode = BlendMode.Add
    material.mainPass.depthWrite = false
    material.mainPass.twoSided = true
    material.mainPass.baseTex = texture
    material.mainPass.baseColor = colour
    visual.mainMaterial = material
    visual.setRenderOrder(order)
    object.enabled = false
    return {object, material}
  }

  private makeAudio(track: AudioTrackAsset | undefined): AudioComponent | null {
    if (!track) return null
    const audio = this.sceneObject.createComponent("Component.AudioComponent")
    audio.audioTrack = track
    audio.playbackMode = Audio.PlaybackMode.LowLatency
    return audio
  }

  private play(audio: AudioComponent | null): void {
    if (!audio) return
    try {
      audio.play(1)
    } catch (error) {
      print(`${TAG} Sound failed: ${error}`)
    }
  }

  // ------------------------------------------------------------------ refresh

  /** Applies the requested state to the built surfaces. Cheap; called on every state change. */
  private refresh(): void {
    if (!this.built || this.disposed) return

    const tagOn = this.tagAllowed && this.tagText !== ""
    if (tagOn) this.tagLabel.text = this.tagText
    else this.endHold(this.tagHold)
    this.tagObject.enabled = tagOn
    this.tagLabel.enabled = !this.tagMuted

    const line = this.visibleLine()
    if (line !== "") this.lineLabel.text = line
    this.lineObject.enabled = line !== ""

    const chipOn = this.chipAllowed && (this.chipState !== "hidden" || this.burstT >= 0)
    this.chipObject.enabled = chipOn
    if (chipOn) this.paintChip()

    this.show(this.stripSurface, line !== "" || chipOn || (this.stepTagInStrip && tagOn))
    this.show(this.tagSurface, tagOn)
    if (this.show(this.titleSurface, this.titleVisible) || this.titleSplitT === 0) this.restartSplit()
    if (!this.titleVisible) this.endHold(this.wordmarkHold)
    if (this.show(this.errorSurface, this.errorVisible)) this.feedback?.play("error")
    if (this.caught && !this.caughtFilled) this.fillCaught()
    this.show(this.caughtSurface, this.caught !== null)
    this.show(this.spliceSurface, this.run !== null)
  }

  /** Shows or hides a surface; a surface that appears jumps straight to its place. True if it just appeared. */
  private show(surface: Surface | null, on: boolean): boolean {
    if (!surface || surface.shown === on) return false
    surface.shown = on
    surface.root.enabled = on
    // Panels open over BR_MOTION.open from GROW_FROM (as SkinGrab's strip); the splice show animates itself.
    surface.openedAt = on && surface !== this.spliceSurface ? getTime() : -1
    this.applyGrow(surface, getTime())
    if (!on || !surface.follow) return on
    surface.follow.snap()
    const pose = this.pose()
    if (pose) surface.follow.update(pose)
    return true
  }

  /** A surface's scale while it grows in (cubic, no overshoot); its full scale otherwise. */
  private applyGrow(surface: Surface, now: number): void {
    let k = 1
    if (surface.openedAt >= 0) {
      const t = clamp01((now - surface.openedAt) / BR_MOTION.open)
      k = GROW_FROM + (1 - GROW_FROM) * easeOutCubic(t)
      if (t >= 1) surface.openedAt = -1
    }
    surface.root.getTransform().setWorldScale(vec3.one().uniformScale(surface.baseScale * k))
  }

  private visibleLine(): string {
    if (this.toastText !== "" && this.toastAllowed) return this.toastText
    return this.lineAllowed ? this.lineText : ""
  }

  private paintChip(): void {
    const bursting = this.burstT >= 0
    const ready = this.chipState === "ready" || this.chipState === "hidden"
    const colour = bursting ? BR_COLOUR.amber : ready ? BR_COLOUR.lime : BR_COLOUR.ink
    this.chipText.text = ready ? HUD_COPY.ready : this.brewLabel()
    this.chipText.textFill.color = colour
    this.chipDot.backgroundColor = bursting ? BR_COLOUR.amber : BR_COLOUR.lime
    this.chipCapsule.borderColor = bursting ? BR_COLOUR.amber : BR_COLOUR.fog
    const iconOn = this.chipIcon !== null
    if (iconOn) showSpecimen(this.chipIconRect, this.chipIcon, BR_COLOUR.magenta)
    this.chipIconObject.enabled = iconOn
    if (this.chipIconShown !== iconOn) {
      this.chipIconShown = iconOn
      this.chipText.layoutRect = Rect.create(CHIP_TEXT_LEFT, iconOn ? CHIP_TEXT_RIGHT_ICON : CHIP_TEXT_RIGHT,
        -CHIP_H / 2, CHIP_H / 2)
    }
  }

  private brewLabel(): string {
    const seconds = Math.max(0, Math.floor(getTime() - this.brewStartedAt))
    this.chipSeconds = seconds
    return HUD_COPY.brewing + " " + Math.floor(seconds / 60) + ":" + pad(seconds % 60, 2)
  }

  private restartSplit(): void {
    this.titleSplitT = this.titleVisible ? 0 : -1
    this.splitIce.getSceneObject().enabled = this.titleVisible
    this.splitMagenta.getSceneObject().enabled = this.titleVisible
    this.splitIce.textFill.color = BR_COLOUR.ice
    this.splitMagenta.textFill.color = BR_COLOUR.magenta
    if (this.titleVisible) this.titleSplitT = 1e-4
  }

  private fillCaught(): void {
    const show = this.caught
    if (!show) return
    this.caughtFilled = true
    showSpecimen(this.caughtA, show.a ?? null, BR_COLOUR.ink)
    showSpecimen(this.caughtB, show.b ?? null, BR_COLOUR.ink)
    showSpecimen(this.caughtHybrid, show.hybrid ?? null, BR_COLOUR.magenta)
    const number = Math.max(1, Math.floor(show.number || 1))
    this.caughtName.text = HUD_COPY.number + " " + pad(number, 3) + " · " + (show.name || "")
    this.placeCaught(show)
    if (this.caughtAudio) this.play(this.caughtAudio)
    else this.feedback?.play("stamp")
  }

  /** Beside the rift: the flat head-to-rift direction turned caughtSideDeg right, 4° below eye level, facing the head. */
  private placeCaught(show: CaughtShow): void {
    const pose = this.pose()
    if (!pose) return
    const toward = show.riftPosition ? show.riftPosition.sub(pose.position) : pose.forward
    let flat = new vec3(toward.x, 0, toward.z)
    if (flat.length < 0.001) flat = new vec3(pose.forward.x, 0, pose.forward.z)
    if (flat.length < 0.001) flat = new vec3(0, 0, -1)
    const dir = quat.angleAxis(-this.caughtSideDeg * DEG, vec3.up()).multiplyVec3(flat.normalize())
    const distance = positive(this.caughtDistanceCm, 70)
    const position = pose.position.add(dir.uniformScale(distance))
      .sub(vec3.up().uniformScale(distance * Math.tan(CAUGHT_DROP_DEG * DEG)))
    const transform = this.caughtSurface.root.getTransform()
    transform.setWorldPosition(position)
    transform.setWorldRotation(quat.lookAt(pose.position.sub(position).normalize(), vec3.up()))
  }

  // ---------------------------------------------------------------- per frame

  private onUpdate(): void {
    if (!this.built || this.disposed) return
    try {
      this.tick()
    } catch (error) {
      if (!this.tickErrorLogged) print(`${TAG} Update failed (logged once): ${error}`)
      this.tickErrorLogged = true
    }
  }

  private tick(): void {
    const now = getTime()
    const dt = Math.min(getDeltaTime(), MAX_STEP)

    let changed = false
    if (this.lineUntil > 0 && now >= this.lineUntil) {
      this.lineText = ""
      this.lineUntil = 0
      changed = true
      // SkinGrab's strip appears (and snaps) about now: rest from the same pose, so the chip and badge stay one belt.
      if (this.stripSurface.follow) this.stripSurface.follow.snap()
    }
    if (this.toastUntil > 0 && now >= this.toastUntil) {
      this.toastText = ""
      this.toastUntil = 0
      changed = true
    }
    if (changed) this.refresh()

    const pose = this.pose()
    if (pose) {
      const paused = this.run !== null && (this.run.phase === "hold" || this.run.phase === "collect")
      for (let i = 0; i < this.surfaces.length; i++) {
        const surface = this.surfaces[i]
        if (!surface.shown || !surface.follow) continue
        if (paused && surface === this.spliceSurface) continue
        surface.follow.update(pose)
      }
    }

    for (let i = 0; i < this.surfaces.length; i++) {
      const surface = this.surfaces[i]
      if (surface.shown && surface.openedAt >= 0) this.applyGrow(surface, now)
    }

    this.tickChip(now, dt)
    this.tickTitle(dt)
    this.tickSplice(dt)
    this.tickHolds()
  }

  private tickChip(now: number, dt: number): void {
    if (this.burstT >= 0) {
      this.burstT += dt
      const k = clamp01(this.burstT / CHIP_BURST)
      const opacity = 1 - k
      this.chipObject.getTransform().setLocalScale(vec3.one().uniformScale(1 + 0.3 * easeOutCubic(k)))
      this.chipCapsule.opacity = opacity
      this.chipDot.opacity = opacity
      this.chipIconRect.opacity = opacity
      this.chipText.textFill.color = withAlpha(BR_COLOUR.amber, opacity)
      if (k < 1) return
      this.burstT = -1
      this.chipState = "hidden"
      this.chipObject.getTransform().setLocalScale(vec3.one())
      this.chipCapsule.opacity = 1
      this.chipDot.opacity = 1
      this.chipIconRect.opacity = 1
      this.refresh()
      return
    }
    if (this.chipState !== "brewing" || !this.chipObject.enabled) return
    if (Math.max(0, Math.floor(now - this.brewStartedAt)) !== this.chipSeconds) this.chipText.text = this.brewLabel()
  }

  private tickTitle(dt: number): void {
    if (this.titleSplitT <= 0 || !this.titleSurface.shown) return
    this.titleSplitT += dt
    const k = clamp01(this.titleSplitT / BR_MOTION.open)
    this.splitIce.textFill.color = withAlpha(BR_COLOUR.ice, 1 - k)
    this.splitMagenta.textFill.color = withAlpha(BR_COLOUR.magenta, 1 - k)
    if (k < 1) return
    this.titleSplitT = -1
    this.splitIce.getSceneObject().enabled = false
    this.splitMagenta.getSceneObject().enabled = false
    this.feedback?.play("stamp")
  }

  private tickHolds(): void {
    const seconds = positive(this.directorHoldSeconds, 2)
    if (this.tagHold.holding) {
      const k = this.tagHold.progress(seconds)
      this.tagLabel.textFill.color = mixColour(BR_COLOUR.fog, BR_COLOUR.lime, k)
      if (k >= 1) {
        this.endHold(this.tagHold)
        this.emit(this.directorRequested, "Director requested (step tag)")
      }
    }
    if (this.wordmarkHold.holding && this.wordmarkHold.progress(seconds) >= 1) {
      this.endHold(this.wordmarkHold)
      this.emit(this.directorRequested, "Director requested (wordmark)")
    }
    if (this.againHold.holding && !this.againHold.fired && this.againHold.progress(seconds) >= 1) {
      this.againHold.fired = true
      if (this.caught) this.emit(this.rescanPressed, "Again held: new scan")
    }
  }

  private endHold(hold: Hold): void {
    hold.cancel()
    if (hold === this.tagHold && this.built) this.tagLabel.textFill.color = BR_COLOUR.fog
  }

  private cancelHolds(): void {
    this.endHold(this.tagHold)
    this.endHold(this.wordmarkHold)
    this.againHold.cancel()
    this.againHold.fired = false
  }

  // ------------------------------------------------------------ splice show

  private startSplice(show: SpliceShow, hooks: SpliceHooks, done: () => void): void {
    if (this.run) this.cancelSplice("replaced by a new splice")
    const run: SpliceRun = {
      show,
      hooks,
      done,
      phase: "fly",
      phaseT: 0,
      hybrid: null,
      fxT: -1,
      glitchFrame: 0,
      fromA: new vec3(-CARD_X, 0, 0),
      fromB: new vec3(CARD_X, 0, 0),
      fromScale: 1,
      flyFrom: vec3.zero(),
      flyToScale: 0.2,
    }
    this.run = run
    this.resetSpliceVisuals()
    this.refresh() // shows the splice surface and places it

    // The catches start where SkinGrab's badge holds them, in this surface's space.
    const stripScale = this.stripDistance() / BR_SIZE.panelDistance
    const spliceScale = this.spliceDistance() / BR_SIZE.panelDistance
    const pose = this.pose()
    if (pose) {
      const inverse = this.spliceSurface.root.getTransform().getInvertedWorldTransform()
      run.fromA = inverse.multiplyPoint(this.surfacePoint(pose, this.stripDistance(), this.stripDropDeg,
        BADGE_SLOT_X[0], ROW_Y, stripScale))
      run.fromB = inverse.multiplyPoint(this.surfacePoint(pose, this.stripDistance(), this.stripDropDeg,
        BADGE_SLOT_X[1], ROW_Y, stripScale))
    }
    run.fromScale = (BADGE_SLOT * stripScale) / (CARD_SIDE * spliceScale)

    showSpecimen(this.cardA.rect, show.a, BR_COLOUR.ink)
    showSpecimen(this.cardB.rect, show.b ?? show.a, BR_COLOUR.ink)
    this.cardA.tag.text = HUD_COPY.number + " 01 · " + (show.nameA || "")
    this.cardB.tag.text = HUD_COPY.number + " 02 · " + (show.nameB || "")
    this.splicedNames.text = (show.nameA || "") + " × " + (show.nameB || "")
    this.placeCard(this.cardA, run.fromA, run.fromScale, 0)
    this.placeCard(this.cardB, run.fromB, run.fromScale, 0)
    this.cardA.object.enabled = true
    this.cardB.object.enabled = true
    print(`${TAG} Splice show: ${show.nameA} × ${show.nameB}`)
  }

  private tickSplice(dt: number): void {
    const run = this.run
    if (!run) return
    run.phaseT += dt
    if (run.fxT >= 0) this.tickFx(run, dt)

    switch (run.phase) {
      case "fly": {
        // READ: precise, no overshoot.
        const k = clamp01(run.phaseT / BR_MOTION.open)
        const e = easeOutCubic(k)
        const scale = lerp(run.fromScale, 1, e)
        this.placeCard(this.cardA, lerp3(run.fromA, new vec3(-CARD_X, 0, 0), e), scale, e)
        this.placeCard(this.cardB, lerp3(run.fromB, new vec3(CARD_X, 0, 0), e), scale, e)
        if (k >= 1) this.enterPhase(run, "spiral")
        break
      }
      case "spiral": {
        const k = clamp01(run.phaseT / SPLICE_SPIRAL)
        const radius = CARD_X * (1 - smooth(k))
        const turn = SPIRAL_TURN * k * k
        const scale = lerp(1, SPIRAL_END_SCALE, k)
        const tagAlpha = 1 - clamp01(k * 2)
        const a = Math.PI - turn
        const b = -turn
        this.placeCard(this.cardA, new vec3(radius * Math.cos(a), radius * Math.sin(a), 0), scale, tagAlpha)
        this.placeCard(this.cardB, new vec3(radius * Math.cos(b), radius * Math.sin(b), 0), scale, tagAlpha)
        if (k >= 1) this.flash(run)
        break
      }
      case "unfold": {
        // BEND pop: back-out, 0 → 1.08 → 1.
        const k = clamp01(run.phaseT / BR_MOTION.bendPop)
        const scale = Math.max(0.001, easeOutBack(k, POP_OVERSHOOT))
        this.hybridObject.getTransform().setLocalScale(vec3.one().uniformScale(scale))
        this.setSplicedAlpha(smooth(k))
        if (k >= 1) this.enterPhase(run, "glitch")
        break
      }
      case "glitch": {
        if (run.glitchFrame < BR_MOTION.glitchFrames) {
          this.glitch(run.glitchFrame)
          run.glitchFrame++
          break
        }
        this.glitch(-1)
        this.enterPhase(run, "hold")
        print(`${TAG} Splice hold`)
        if (run.hooks.onHold) {
          try {
            run.hooks.onHold()
          } catch (error) {
            print(`${TAG} onHold threw: ${error}`)
          }
        }
        break
      }
      case "hold": {
        if (run.phaseT >= SPLICE_HOLD) this.beginCollect(run)
        break
      }
      case "collect": {
        // READ collect: smoothstep into the chip, shrinking to the icon.
        const k = clamp01(run.phaseT / BR_MOTION.collectFly)
        const e = smooth(k)
        const transform = this.hybridObject.getTransform()
        transform.setWorldPosition(lerp3(run.flyFrom, this.chipIconPoint(run), e))
        transform.setLocalScale(vec3.one().uniformScale(Math.max(0.001, lerp(1, run.flyToScale, e))))
        this.setSplicedAlpha(1 - e)
        if (k >= 1) this.finishSplice(run)
        break
      }
    }
  }

  private enterPhase(run: SpliceRun, phase: SplicePhase): void {
    run.phase = phase
    run.phaseT = 0
  }

  /** The catches vanish into a white flash; the hybrid is made under it. */
  private flash(run: SpliceRun): void {
    this.cardA.object.enabled = false
    this.cardB.object.enabled = false
    let hybrid: Texture = run.show.a
    try {
      const made = run.hooks.makeHybrid()
      if (made) hybrid = made
      else print(`${TAG} makeHybrid returned nothing, showing catch A`)
    } catch (error) {
      print(`${TAG} makeHybrid threw, showing catch A: ${error}`)
    }
    if (this.run !== run) return // the hook moved the flow on
    run.hybrid = hybrid

    showSpecimen(this.hybridRect, hybrid, BR_COLOUR.magenta)
    if (this.glitchIce) this.glitchIce.material.mainPass.baseTex = hybrid
    if (this.glitchMagenta) this.glitchMagenta.material.mainPass.baseTex = hybrid
    const transform = this.hybridObject.getTransform()
    transform.setLocalPosition(vec3.zero())
    transform.setLocalScale(vec3.one().uniformScale(0.001))
    this.hybridObject.enabled = true
    this.setSplicedAlpha(0)
    this.splicedObject.enabled = true

    run.fxT = 0
    if (this.flashQuad) {
      this.flashQuad.material.mainPass.baseColor = BR_COLOUR.white
      this.flashQuad.object.enabled = true
    }
    if (this.ringQuad) {
      this.ringQuad.material.mainPass.baseColor = BR_COLOUR.magenta
      this.ringQuad.object.getTransform().setLocalScale(vec3.one().uniformScale(0.001))
      this.ringQuad.object.enabled = true
    }
    if (this.spliceAudio) this.play(this.spliceAudio)
    else this.feedback?.play("splice")
    this.enterPhase(run, "unfold")
    print(`${TAG} Splice flash`)
  }

  private tickFx(run: SpliceRun, dt: number): void {
    run.fxT += dt
    const f = clamp01(run.fxT / BR_MOTION.flash)
    if (this.flashQuad) {
      this.flashQuad.material.mainPass.baseColor = fade(BR_COLOUR.white, 1 - f)
      this.flashQuad.object.enabled = f < 1
    }
    const w = clamp01(run.fxT / SHOCKWAVE)
    if (this.ringQuad) {
      const radius = (SHOCKWAVE_CM / 2) / (this.spliceDistance() / BR_SIZE.panelDistance)
      this.ringQuad.object.getTransform().setLocalScale(vec3.one().uniformScale(Math.max(0.001, radius * easeOutCubic(w))))
      this.ringQuad.material.mainPass.baseColor = fade(BR_COLOUR.magenta, 1 - w)
      this.ringQuad.object.enabled = w < 1
    }
    if (f >= 1 && w >= 1) run.fxT = -1
  }

  /** Glitch frame `frame` (0, 1, 2): the hybrid jumps ±0.6 with an Ice and a Magenta copy. -1 = back to rest. */
  private glitch(frame: number): void {
    const on = frame >= 0
    const x = on ? (frame % 2 === 0 ? GLITCH_OFFSET : -GLITCH_OFFSET) : 0
    this.hybridRectObject.getTransform().setLocalPosition(new vec3(x, 0, 0.2))
    if (this.glitchIce) this.glitchIce.object.enabled = on
    if (this.glitchMagenta) this.glitchMagenta.object.enabled = on
  }

  private beginCollect(run: SpliceRun): void {
    // The chip shows in its current state; if nothing has set it yet, it starts brewing now.
    if (this.chipState === "hidden" && this.burstT < 0) {
      this.chipState = "brewing"
      if (this.brewStartedAt <= 0) this.brewStartedAt = getTime()
      this.chipSeconds = -1
    }
    this.refresh()
    const stripScale = this.stripDistance() / BR_SIZE.panelDistance
    const spliceScale = this.spliceDistance() / BR_SIZE.panelDistance
    run.flyFrom = this.hybridObject.getTransform().getWorldPosition()
    run.flyToScale = (CHIP_ICON * stripScale) / (HYBRID_SIDE * spliceScale)
    this.enterPhase(run, "collect")
  }

  /** Where the chip's hybrid icon is: the real one if the strip is showing, else where it would be. */
  private chipIconPoint(run: SpliceRun): vec3 {
    if (this.stripSurface.shown) return this.chipIconObject.getTransform().getWorldPosition()
    const pose = this.pose()
    if (!pose) return run.flyFrom
    const stripScale = this.stripDistance() / BR_SIZE.panelDistance
    return this.surfacePoint(pose, this.stripDistance(), this.stripDropDeg, CHIP_X + CHIP_ICON_X, ROW_Y, stripScale)
  }

  private finishSplice(run: SpliceRun): void {
    if (this.run !== run) return
    this.run = null
    this.resetSpliceVisuals()
    this.chipIcon = run.hybrid ?? run.show.a
    this.refresh()
    print(`${TAG} Splice show done`)
    try {
      run.done()
    } catch (error) {
      print(`${TAG} Splice done handler threw: ${error}`)
    }
  }

  /** Stops the splice show; its done never fires. Safe any time. */
  private cancelSplice(reason: string): void {
    this.pendingSplice = null
    this.feedback?.stop("splice")
    if (!this.run) return
    this.run = null
    this.resetSpliceVisuals()
    print(`${TAG} Splice show cancelled (${reason})`)
  }

  private resetSpliceVisuals(): void {
    if (!this.cardA) return
    this.cardA.object.enabled = false
    this.cardB.object.enabled = false
    this.hybridObject.enabled = false
    this.hybridObject.getTransform().setLocalPosition(vec3.zero())
    this.hybridObject.getTransform().setLocalScale(vec3.one())
    this.hybridRectObject.getTransform().setLocalPosition(new vec3(0, 0, 0.2))
    if (this.glitchIce) this.glitchIce.object.enabled = false
    if (this.glitchMagenta) this.glitchMagenta.object.enabled = false
    if (this.flashQuad) this.flashQuad.object.enabled = false
    if (this.ringQuad) this.ringQuad.object.enabled = false
    this.splicedObject.enabled = false
  }

  private placeCard(card: SpliceCard, position: vec3, scale: number, tagAlpha: number): void {
    const transform = card.object.getTransform()
    transform.setLocalPosition(position)
    transform.setLocalScale(vec3.one().uniformScale(Math.max(0.001, scale)))
    card.tag.textFill.color = withAlpha(BR_COLOUR.ink, tagAlpha)
    card.tag.outlineSettings.fill.color = withAlpha(BR_COLOUR.glass, tagAlpha)
  }

  private setSplicedAlpha(alpha: number): void {
    this.splicedWord.textFill.color = withAlpha(BR_COLOUR.magenta, alpha)
    this.splicedNames.textFill.color = withAlpha(BR_COLOUR.ink, alpha)
    this.splicedWord.outlineSettings.fill.color = withAlpha(BR_COLOUR.glass, alpha)
    this.splicedNames.outlineSettings.fill.color = withAlpha(BR_COLOUR.glass, alpha)
  }

  // ------------------------------------------------------------------ helpers

  private onAgainReleased(): void {
    const fired = this.againHold.fired
    this.againHold.cancel()
    this.againHold.fired = false
    if (fired) return // the hold already asked for a new scan
    this.press("Again", this.caught !== null, this.againPressed)
  }

  private press(name: string, allowed: boolean, event: Event<void>): void {
    if (!allowed) {
      print(`${TAG} ${name} ignored: its card isn't showing`)
      return
    }
    const now = getTime()
    if (now - this.lastPressAt < PRESS_DEBOUNCE) return
    this.lastPressAt = now
    this.emit(event, name)
  }

  private emit(event: Event<void>, name: string): void {
    print(`${TAG} ${name}`)
    this.feedback?.play("press")
    try {
      event.invoke()
    } catch (error) {
      print(`${TAG} ${name} listener threw: ${error}`)
    }
  }

  private pose(): BRPose | null {
    try {
      return brHeadPose()
    } catch (error) {
      return null
    }
  }

  /** World point of surface-local (x, y) for a surface `distance` cm ahead and `dropDeg` below (as BRLazyFollow). */
  private surfacePoint(pose: BRPose, distance: number, dropDeg: number, x: number, y: number, scale: number): vec3 {
    const ahead = pose.position.add(pose.forward.uniformScale(distance))
    const side = pose.forward.cross(vec3.up())
    if (side.length < 0.01) return ahead
    const right = side.normalize()
    const up = right.cross(pose.forward)
    return ahead.sub(up.uniformScale(distance * Math.tan(dropDeg * DEG)))
      .add(right.uniformScale(x * scale))
      .add(up.uniformScale(y * scale))
  }

  private stripDistance(): number {
    return positive(this.stripDistanceCm, 60)
  }

  private spliceDistance(): number {
    return positive(this.spliceDistanceCm, 58)
  }

  private onDestroyed(): void {
    this.disposed = true
    this.pendingSplice = null
    this.run = null
  }
}

// ---------------------------------------------------------------------- utilities

function positive(value: number, fallback: number): number {
  return value > 0 ? value : fallback
}

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function lerp3(a: vec3, b: vec3, t: number): vec3 {
  return new vec3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t)
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t)
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

function easeOutBack(t: number, s: number): number {
  return 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2)
}

function pad(n: number, width: number): string {
  let s = String(n)
  while (s.length < width) s = "0" + s
  return s
}

/** A BR_COLOUR at another opacity. */
function withAlpha(colour: vec4, alpha: number): vec4 {
  return new vec4(colour.x, colour.y, colour.z, alpha)
}

/** A BR_COLOUR dimmed for additive blending (black = see-through), alpha with it. */
function fade(colour: vec4, k: number): vec4 {
  return new vec4(colour.x * k, colour.y * k, colour.z * k, colour.w * k)
}

function mixColour(a: vec4, b: vec4, t: number): vec4 {
  return new vec4(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, a.w + (b.w - a.w) * t)
}

/** A Glass outline: invisible in the headset, it steadies text in the capture video (as SkinGrab's). */
function outlined(text: Text): Text {
  text.outlineSettings.enabled = true
  text.outlineSettings.size = 0.12
  text.outlineSettings.fill.color = BR_COLOUR.glass
  return text
}

/** A UIKit rounded rectangle: fill, optional border (size 0 = none). */
function roundRect(parent: SceneObject, name: string, size: vec2, radius: number, position: vec3, order: number,
  fill: vec4, borderSize: number, borderColour: vec4 | null): RoundedRectangle {
  const object = child(name, parent)
  object.getTransform().setLocalPosition(position)
  const rect = object.createComponent(RoundedRectangle.getTypeName()) as RoundedRectangle
  rect.size = size
  rect.cornerRadius = radius
  rect.blendMode = RoundedRectBlendMode.Normal
  rect.backgroundColor = fill
  rect.border = borderSize > 0
  if (borderSize > 0) {
    rect.borderSize = borderSize
    rect.borderColor = borderColour ?? BR_COLOUR.fog
  }
  rect.renderOrder = order
  rect.initialize()
  return rect
}

/** A specimen square (as SkinGrab's): 12 % rounded, hairline rim, empty until showSpecimen gives it a swatch. */
function specimenSquare(parent: SceneObject, name: string, side: number, position: vec3): RoundedRectangle {
  const rect = roundRect(parent, name, new vec2(side, side), side * CORNER, position, ORDER_SQUARE,
    fade(BR_COLOUR.glass, 0), HAIRLINE, BR_COLOUR.fog)
  return rect
}

/** Filled: the swatch, edge to edge, inside its rim. Empty: just the rim. */
function showSpecimen(rect: RoundedRectangle, texture: Texture | null, rim: vec4): void {
  if (texture) {
    rect.texture = texture
    rect.backgroundColor = BR_COLOUR.white
    rect.useTexture = true
  } else {
    rect.useTexture = false
    rect.backgroundColor = fade(BR_COLOUR.glass, 0)
  }
  rect.borderColor = rim
}

/** Unit quad in XY facing +Z, UV 0..1 (scale the SceneObject for size). */
function quadMesh(): RenderMesh {
  const builder = new MeshBuilder([
    {name: "position", components: 3},
    {name: "normal", components: 3},
    {name: "texture0", components: 2},
  ])
  builder.topology = MeshTopology.Triangles
  builder.indexType = MeshIndexType.UInt16
  builder.appendVerticesInterleaved([
    -0.5, -0.5, 0, 0, 0, 1, 0, 0,
    0.5, -0.5, 0, 0, 0, 1, 1, 0,
    0.5, 0.5, 0, 0, 0, 1, 1, 1,
    -0.5, 0.5, 0, 0, 0, 1, 0, 1,
  ])
  builder.appendIndices([0, 1, 2, 0, 2, 3])
  builder.updateMesh()
  return builder.getMesh()
}

/** Unit-radius ring in XY facing +Z: u runs across the ribbon (0 inside, 1 outside), v around it. */
function ringMesh(segments: number, inner: number): RenderMesh {
  const builder = new MeshBuilder([
    {name: "position", components: 3},
    {name: "normal", components: 3},
    {name: "texture0", components: 2},
  ])
  builder.topology = MeshTopology.Triangles
  builder.indexType = MeshIndexType.UInt16
  const vertices: number[] = []
  const indices: number[] = []
  for (let i = 0; i <= segments; i++) {
    const angle = (i / segments) * Math.PI * 2
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    const v = i / segments
    vertices.push(c * inner, s * inner, 0, 0, 0, 1, 0, v)
    vertices.push(c, s, 0, 0, 0, 1, 1, v)
  }
  for (let i = 0; i < segments; i++) {
    const k = i * 2
    indices.push(k, k + 1, k + 3, k, k + 3, k + 2)
  }
  builder.appendVerticesInterleaved(vertices)
  builder.appendIndices(indices)
  builder.updateMesh()
  return builder.getMesh()
}

/** Radial glow: white centre to black edge ((1 − r)^1.6). */
function radialTexture(size: number): Texture {
  const texture = ProceduralTextureProvider.createWithFormat(size, size, TextureFormat.RGBA8Unorm)
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = ((x + 0.5) / size) * 2 - 1
      const dy = ((y + 0.5) / size) * 2 - 1
      const v = Math.round(255 * Math.pow(Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy)), 1.6))
      const o = (y * size + x) * 4
      pixels[o] = v
      pixels[o + 1] = v
      pixels[o + 2] = v
      pixels[o + 3] = 255
    }
  }
  ;(texture.control as ProceduralTextureProvider).setPixels(0, 0, size, size, pixels)
  return texture
}

/** Ribbon: bright across the middle of u, black at both edges. */
function ribbonTexture(): Texture {
  const width = 32
  const height = 4
  const texture = ProceduralTextureProvider.createWithFormat(width, height, TextureFormat.RGBA8Unorm)
  const pixels = new Uint8Array(width * height * 4)
  for (let x = 0; x < width; x++) {
    const u = (x + 0.5) / width
    const v = Math.round(255 * Math.pow(Math.max(0, 1 - Math.abs(u * 2 - 1)), 1.5))
    for (let y = 0; y < height; y++) {
      const o = (y * width + x) * 4
      pixels[o] = v
      pixels[o + 1] = v
      pixels[o + 2] = v
      pixels[o + 3] = 255
    }
  }
  ;(texture.control as ProceduralTextureProvider).setPixels(0, 0, width, height, pixels)
  return texture
}
