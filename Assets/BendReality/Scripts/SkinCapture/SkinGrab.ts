import {Interactor, InteractorInputType} from "InteractionKit.lspkg/Core/Interactor/Interactor"
import {InteractionManager} from "InteractionKit.lspkg/Core/InteractionManager/InteractionManager"
import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"
import {HandInputData} from "InteractionKit.lspkg/Providers/HandInputData/HandInputData"
import TrackedHand from "InteractionKit.lspkg/Providers/HandInputData/TrackedHand"
import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
import {Button} from "UIKit.lspkg/Scripts/Components/Button/Button"
import {FlexLayout} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout"
import {FlexDirection} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {RoundedRectangle, RoundedRectBlendMode} from "UIKit.lspkg/Scripts/Visuals/RoundedRectangle/RoundedRectangle"
import {measureDepth, RightCameraAim} from "../Capture/RightCameraAim"
import {MeshyUploadTest} from "../Generation/MeshyUploadTest"
import {PlaceholderSound} from "../Sound/PlaceholderSound"
import {
  BR_COLOUR,
  BR_COPY,
  BR_FONT,
  BR_MOTION,
  BR_RENDER_ORDER,
  BR_SIZE,
  BRControl,
  BRLazyFollow,
  BRPose,
  brButton,
  brHeadPose,
  brLayout,
  brMono,
  brText
} from "../UI/BRTheme"
import {combineSkins} from "./SkinMixer"

/**
 * SkinGrab: the "magic mask" texture hunt. Ported from Julia's TextureGrab (CameraCapturePrototype, PR #6): her ink
 * ribbon, glitter draw sound, largest-inscribed-square cut and swatch flight are kept as she made them. The UI is
 * built at runtime from BRTheme, so the prefab needs only this component and its asset inputs.
 *
 * Catch
 *   pinch with one hand and draw a loop around a texture -> release. The loop closes, the ink dries and pulses, and
 *   the strip says "Lower your hand…". After captureDelaySec, once no part of either hand (all its joints, plus a
 *   stand-in for the forearm) has been inside the loop as the camera sees it for a moment (or after
 *   captureMaxWaitSec anyway), the loop flashes white with a shutter click and the still is taken: the drawing arm
 *   is out of the photo. The largest square inside the loop is cut out at outputSize and flies from where it was cut
 *   into its slot on the specimen badge (autoSave; off = Keep / Again buttons under the loop).
 * UI (all lazy-follow, never head-locked; sized in scan-panel centimetres and scaled to hold the scan panel's
 * visual angle at their own distance)
 *   Strip: a mono step tag and one instruction line, panelDistance ahead and panelDropDeg below the gaze, resting
 *   until the gaze is 20° off it. Under it, Quick grab (always in Preview; on Specs while showQuickGrab is on) and,
 *   lower right, the specimen badge: one square slot per texture (empty = Fog outline, filled = the swatch with a
 *   Lime hairline, Ice while it's being re-caught) and a mono n/2 (Ink, Lime when full, Ice while re-catching).
 *   While the hunt runs, the guided scan panel steps aside (GuidedObjectScan).
 *   Splice view: opens by itself once requiredCount textures are in (and after a re-catch); tap the badge, or pinch
 *   anywhere with every slot full, to open it. The specimen cards fly out of their badge slots (BR_MOTION stagger and
 *   open). Tap a card to re-catch that slot (Julia's re-mask). Close goes back to catching. Splice (lime):
 *   - standalone (`generator` set, no AppController): the BEND moment (cards slam, flash, magenta shockwave, the
 *     hybrid pops under SPLICED and flies into the badge), then end() -> onPairReady(textures) -> generator.setSkin.
 *   - with AppController (it clears `generator`): the view folds away, end() -> onPairReady, and FlowHUD plays the
 *     splice show. The step tag and the brewing line are FlowHUD's then too.
 *   The next begin() starts a new round.
 *
 * Camera: only one CaptureSession can run per Lens, and the guided scan needs it too. SkinGrab holds it only from
 * pinch-down until the photo is read back (a few seconds), never on Lens start or while idle, so the scan can
 * retake photos or start again while the hunt is armed. A refused start says "Camera's busy" before any ink is drawn.
 *
 * Aim: the loop floats at hand depth, but the texture is on a surface behind it, and the colour camera sits 7.1 cm
 * right of the eyes (RightCameraAim). A depth probe through the loop finds the surface, the loop is pushed out onto
 * it along the eye rays, and that outline is what is projected into the still: what the camera cuts is what the
 * wearer circled, at any distance.
 *
 * Cut: on Specs the camera crops the square itself (a per-shot StreamConfigOverrides.crop with an outputSize²
 * still), so only outputSize² pixels are read back. In Preview the still comes from testSkins (slot n from skin n),
 * else the simulated camera feed, and the square is cut with the Screen Crop Texture (RectCropTextureProvider,
 * -1..1 space, +1 = right / top).
 */

enum GrabState {
  Idle,
  Drawing,
  /** Loop closed: waiting for the wearer's hand to leave the shot. */
  Settling,
  /** Flash and click: the still is on its way. */
  Shutter,
  /** Keep / Again buttons (autoSave off). */
  Review,
  Saving,
  /** The splice view is open. */
  Library,
  Animating,
}

/** A swatch that landed in its slot: outputSize² RGBA8, CPU-readable (a ProceduralTexture, unless readback failed). */
export type GrabbedSkin = {slot: number; texture: Texture}

interface Pixel {
  x: number
  y: number
}

/** The largest square inside the loop, in still pixels. */
interface Square {
  cx: number
  cy: number
  half: number
}

/** A cut, ready to show: the texture plus where its square sat in the still (0–1, top-left origin). */
interface Swatch {
  texture: Texture
  u: number
  v: number
  halfU: number
}

/** What a shot gave: a swatch, or the hint to show instead. Null when the round moved on while it was taken. */
type ShotResult = {swatch: Swatch} | {hint: string} | null

interface Tween {
  elapsed: number
  delay: number
  duration: number
  step: (k: number) => void
  done?: () => void
}

/** A specimen card in the splice view: tap it to re-catch its slot. */
interface SpecimenCard {
  object: SceneObject
  swatch: RoundedRectangle
  empty: Text
  /** Its mono No. 01 tag (hidden for the splice: the hybrid is no one slot's). */
  tag: Text
  /** Where it sits in the open view (splice view local space). */
  layout: vec3
}

const TAG = "[SkinGrab]"
/** The shutter click is louder than the landing and splice, so it plays at this share of sfxVolume (30% down). */
const SHUTTER_GAIN = 0.7
const DEG = Math.PI / 180
/** Frames to wait after re-pointing the crop provider before its output is valid. */
const CROP_SETTLE_FRAMES = 2
/** Most slots a round can have (the layout is designed for 2). */
const MAX_SLOTS = 4
/** Most points kept in one stroke. */
const MAX_POINTS = 400
/** Ribbon width relative to the ink width: the extra is the glow + translucent border. */
const INK_RIBBON_SCALE = 3
/** Smoothed points per stroke segment. */
const INK_SUBDIVISIONS = 3
/** Scale of the splice title and buttons while they're folded into the badge. */
const TILE_FOLDED_SCALE = 0.15
/** The ink dries over this long once the loop closes (s), then breathes gently until the shutter. */
const DRY_SECONDS = 0.5
const PULSE_HZ = 1.6
/** The flash: the loop pops and burns white for the first BR_MOTION.flash, then settles back to dried ink. */
const FLASH_SECONDS = 0.35
const FLASH_WHITE_PART = BR_MOTION.flash / FLASH_SECONDS
const FLASH_POP = 0.5
/** The soft white fill of the loop at the shutter, fading out. */
const FILL_SECONDS = 0.15
const FILL_ALPHA = 0.6
/** Quick grab: a circle on the gaze stands in for a drawn loop. */
const QUICK_GRAB_DISTANCE = 55
const QUICK_GRAB_RADIUS = 9
const QUICK_GRAB_POINTS = 48
/** Every Nth loop point is enough for the "is a hand still in the shot" test. */
const HAND_TEST_STRIDE = 3
/** The hands must stay out of the loop this long before the shutter fires (s): one dropped frame isn't "clear". */
const CLEAR_HOLD_SECONDS = 0.12
/** A hand that loses tracking while inside the loop still counts as inside for this long (s). */
const LOST_HAND_GRACE = 0.2
/** Stand-in forearm: this far from the wrist, away from the knuckles (cm). */
const FOREARM_CM = 20
/** Past captureMaxWaitSec, wait up to this much longer for the camera's warm-up shot (s). */
const WARMUP_GRACE = 1
/** Give up on a warm-up shot or a still after this long (s). A lost capture would otherwise reject after 30 s. */
const WARMUP_TIMEOUT = 2
const CAPTURE_TIMEOUT = 3
/** The probed surface must be at least this far behind the loop (cm) to move the cut onto it. */
const SURFACE_MIN_GAP = 3
/** Don't retry a refused camera start more often than this (s). */
const SESSION_RETRY_SECONDS = 1

// Every wearer-facing line and button label is in BR_COPY (one voice across the stages).

// Layout, in scan-panel centimetres (the scan panel sits BR_SIZE.panelDistance away). Each surface is scaled by its
// distance / BR_SIZE.panelDistance, so text and buttons hold the scan panel's visual angle wherever they are.
/** Strip: the mono step tag, the instruction line, with Quick grab under it and the badge lower right. */
const LINE_Y = 2.2
const ROW_Y = -2.2
/** The step tag sits just above the line (FlowHUD's in-strip tag sits here too). */
const STEP_TAG_Y = 5.2
const STEP_TAG = "02 TEXTURES"
/** Secondary text (step tag, n/2, card tags, "Tap to catch"): about the body size, so it reads on the display. */
const SECONDARY_SIZE = 40
/** How long the strip says the shape is brewing before it asks for the first texture (s). */
const BREW_LINE_SECONDS = 2.5
/** The strip grows in from this fraction of its size when the hunt begins. */
const STRIP_GROW_FROM = 0.6
/** The strip and splice view rest until the gaze is this far off them (degrees), then re-centre. */
const FOLLOW_DEAD_ZONE_DEG = 20
/** Specimen badge: square slots side by side, then the n/2 label. */
const BADGE_SLOT = 3.2
const BADGE_GAP = 0.5
/** "2/2" in Space Mono at BADGE_LABEL_SIZE is under 2 cm wide, so it never shrinks in this box. */
const BADGE_LABEL_WIDTH = 3.6
const BADGE_LABEL_SIZE = 48
const BADGE_PAD = 0.5
/**
 * The badge's right edge lines up with the instruction line's: about 12.7° right of the gaze at 60 cm (its bottom
 * about 15° down at the 12° drop), out of the display's corner. FlowHUD mirrors it with the brew chip lower left and
 * starts its splice show from these slots (its BADGE_SLOT_X), so move them together.
 */
const BADGE_RIGHT = BR_SIZE.panelWidth / 2
/** Quick grab keeps at least this much clear of the badge, moving left of centre if it has to. */
const QUICK_GRAB_CLEARANCE = 1
/** Specimen squares: 12 % rounded corners and a hairline about 2 mm wide at 60 cm. */
const CORNER = 0.12
const HAIRLINE = 0.27
/** Splice view: title, cards (each with a mono tag under it), Close + Splice. */
const SPLICE_DROP_DEG = 2
const SPLICE_TITLE_Y = 9.5
const CARD_Y = 1.5
const CARD_SIDE = 10
const CARD_PAD = 0.8
const CARD_GAP = 3
/** The card's mono tag hangs just under its bottom edge. */
const TAG_BELOW_CARD = 0.9
const SPLICE_ACTIONS_Y = -9
/**
 * BEND, the splice moment (standalone only: with AppController, FlowHUD plays its own show). The cards wind into
 * each other and slam (ease-in), a white flash and a magenta shockwave, the hybrid pops (back-out to about 1.08)
 * under a magenta SPLICED, holds for the camera, then flies into the badge (BR_MOTION.collectFly).
 */
const SPLICE_SLAM = 0.35
const SPLICE_TURN = Math.PI
const SPLICE_MEET_SCALE = 0.7
/** Back-out strength: a pop from SPLICE_MEET_SCALE to 1 peaks near 1.08. */
const SPLICE_POP_BACK = 3
const SPLICE_HOLD = 1.2
const SPLICE_GLITCH_FRAMES = 3
const SPLICE_GLITCH_CM = 0.6
const SHOCKWAVE_SECONDS = 0.4
const SHOCKWAVE_SCALE = 2.6
const SHOCKWAVE_LINE = 0.35
/** The tween clock's longest step (s), as FlowHUD's: a hitch slows an animation for a frame instead of skipping it. */
const MAX_TWEEN_STEP = 0.05
/** Keep / Again: this far under the closed loop (cm, at the loop's depth). */
const REVIEW_GAP = 3.5
const REVIEW_BUTTON_WIDTH = 10
/** Draw order on top of the UIKit buttons: hover halo, then the swatch, then text, then the flying card. */
const ORDER_SWATCH = BR_RENDER_ORDER.button + 1
const ORDER_OVERLAY = BR_RENDER_ORDER.button + 2
const ORDER_CARD = BR_RENDER_ORDER.button + 4
const CLEAR = new vec4(0, 0, 0, 0)

@component
export class SkinGrab extends BaseScriptComponent {
  @input
  @hint("Screen Crop Texture the square is cut through in Preview (Materials/SkinGrab/Grab Crop Texture). On Specs the camera crops it")
  cropTexture: Texture

  @input
  @hint("The ink loop's material (Materials/SkinGrab/StrokeMaterial). Cloned at start; its texture and colour are set at runtime")
  strokeMaterial: Material

  @input
  @allowUndefined
  @hint("Not used any more: the flying swatch card is now a rounded specimen square. Kept so the prefab's wiring still loads; safe to clear")
  cardMaterial: Material

  @input
  @allowUndefined
  @hint("Not used any more: the flying swatch card is now a rounded specimen square. Kept so the prefab's wiring still loads; safe to clear")
  cardMesh: RenderMesh

  @input
  @allowUndefined
  @hint("Device-tracked Lens camera. Empty = the world camera (WorldCameraFinder)")
  camera: Camera

  @input
  @hint("Textures a round needs before Splice (2 is what the layout is designed for; up to 4)")
  requiredCount: number = 2

  @input
  @hint("Side of a saved texture, in pixels. On Specs it is also the still's size: the camera crops the square and scales it to this")
  outputSize: number = 256

  @input
  @hint("Cut and file the square straight after the flash. Off = Keep / Again buttons under the loop")
  autoSave: boolean = true

  @input
  @hint("Shortest wait between closing the loop and the shutter (s), so the wearer can lower their hand")
  captureDelaySec: number = 0.5

  @input
  @hint("Longest wait for the hands to leave the loop before the shutter fires anyway (s)")
  captureMaxWaitSec: number = 1.5

  @input
  @hint("Soft white fill of the loop at the shutter. AR only: the camera never sees it")
  flashFill: boolean = true

  @input
  @hint("Begin on Lens start (standalone testing). Off = wait for begin()")
  beginOnStart: boolean = false

  @input
  @hint("Show Quick grab on Specs too (the filming fallback when hands track badly). Preview always shows it: it has no tracked hands to draw with")
  showQuickGrab: boolean = true

  @input
  @allowUndefined
  @hint("Preview only: slot n is cut from test skin n instead of the simulated camera (Textures/TestPhotos)")
  testSkins: Texture[]

  @input
  @allowUndefined
  @hint("Interim hand-off until AppController: Splice mixes the textures and sends the skin here (setSkin)")
  generator: MeshyUploadTest

  @input
  @allowUndefined
  @hint("Looping sparkle while drawing (Audio/SkinGrab/glitter_short_4)")
  drawLoopSound: AudioTrackAsset

  @input
  @hint("Loudest the draw sound gets (0..1), reached on fast strokes")
  drawSoundMaxVolume: number = 0.8

  @input
  @allowUndefined
  @hint("Shutter click at the flash (Audio/SkinGrab/shutter_click)")
  shutterSound: AudioTrackAsset

  @input
  @allowUndefined
  @hint("A swatch landing in its slot (Audio/SkinGrab/glitter_short_1)")
  landSound: AudioTrackAsset

  @input
  @allowUndefined
  @hint("Optional: plays at the splice flash (e.g. glitter_short_2 + thud). Standalone only: with AppController, FlowHUD plays the splice")
  spliceSound: AudioTrackAsset

  @input
  @hint("Volume of the click, the landing and the splice (0..1)")
  sfxVolume: number = 0.9

  @input
  @hint("Ink width of the line at normal drawing speed, in cm (the soft border is drawn around it)")
  strokeWidth: number = 0.3

  @input
  @hint("Smallest distance between two stroke points, in cm")
  minPointSpacing: number = 0.4

  @input
  @hint("Distance of the instruction strip and specimen badge from the eyes, in cm")
  panelDistance: number = 60

  @input
  @hint("How far below the gaze the strip sits, in degrees (the Specs display ends about 16° down)")
  panelDropDeg: number = 12

  @input
  @hint("Distance of the open splice view from the eyes, in cm")
  spliceDistance: number = 58

  @input
  @hint("Preview only: smaller side of the simulated camera feed, in pixels (used when there are no test skins)")
  viewfinderResolution: number = 756

  private readonly textureCapturedEvent = new Event<GrabbedSkin>()
  private readonly pairReadyEvent = new Event<Texture[]>()

  private cameraModule: CameraModule = require("LensStudio:CameraModule")
  private editor = false
  private ready = false
  private disposed = false
  private active = false
  /** Bumped by begin(), end() and clear(): async steps from an earlier round stop there. */
  private epoch = 0

  private hands: TrackedHand[] = []
  private handInteractors: (Interactor | null)[] = []
  private drawingHand: TrackedHand | null = null

  private cropProvider: RectCropTextureProvider
  private liveCameraTexture: Texture | null = null
  private session: CameraModule.CaptureSession | null = null
  /** A capture in flight (the warm-up shot, or a real one): only one at a time. Resolves when it lands or fails. */
  private inFlight: Promise<boolean> | null = null
  /** The session's warm-up shot has landed: a capture now is taken at once, not up to 0.9 s later. */
  private warm = false
  /** Ends the current wait for the camera early (an Interrupted status). */
  private abortCapture: (() => void) | null = null
  private stillStream: CameraModule.StreamInfo | null = null
  private aim: RightCameraAim | null = null
  private nextSessionAttempt = 0
  /** The last camera start was refused (another capture session holds the camera). */
  private cameraRefused = false
  private warnedUncalibrated = false
  private depthSession: HitTestSession | null = null

  private state: GrabState = GrabState.Idle
  /** True until every hand has let go once (a pinch that pressed a button must not start a stroke). */
  private waitForRelease = true
  private points: vec3[] = []
  private widths: number[] = [] // ink width per point, from the pen speed when it was laid down
  private inkWidth = 0
  private smoothed: vec3 | null = null
  private settleStart = 0
  /** Bumped for every new stroke: a flash, a depth probe or a shot from the last one leaves the new one alone. */
  private strokeSerial = 0
  /** The outline the still must contain: the loop, or the loop pushed out onto the surface behind it. */
  private targetPoints: vec3[] = []
  private depthPending = false
  /** When the hands were last seen clear of the loop without a break (-1: not clear). */
  private clearSince = -1
  /** Per hand (right, left): inside the loop on its last tracked frame, and when that was. */
  private handWasIn: boolean[] = [false, false]
  private handSeenAt: number[] = [0, 0]
  private settleHint = ""

  // Frozen at the shutter, used to cut and place the swatch.
  private shutterPose: mat4 | null = null
  private shutterTime = 0
  /** Loop points (hand depth, where the card appears) and where their target points land in the still. */
  private loopWorld: vec3[] = []
  private loopUv: vec2[] = []
  private shapeDepth = 50
  private shotPromise: Promise<ShotResult> | null = null
  private shotDone = false

  private inkTexture: Texture
  private flashInkTexture: Texture
  /** The swatch has lifted out of the loop: the flash must not brighten the ink again. */
  private inkDimmed = false
  private fillVisual: RenderMeshVisual | null = null

  // Built at runtime under this object (buildUI).
  private strokeVisual: RenderMeshVisual
  /** The swatch in flight from the loop to its badge slot: a unit specimen square, scaled to the cut. */
  private cardObject: SceneObject
  private cardRect: RoundedRectangle
  private strip: SceneObject
  private stripScale = 1
  private stripFollow: BRLazyFollow
  private stepTag: Text
  private hintText: Text
  private quickGrab: BRControl
  /** Quick grab is offered: always in Preview, on Specs only with showQuickGrab. */
  private quickGrabAllowed = false
  private badge: SceneObject
  private badgeButton: Button
  private badgeSlots: RoundedRectangle[] = []
  private badgeLabel: Text
  private spliceRoot: SceneObject
  private spliceFollow: BRLazyFollow
  private spliceTitle: Text
  private spliceTitleFont: Font | undefined
  private spliceActions: FlexLayout
  private spliceButton: BRControl
  /** The magenta ring the splice sends out (a circle: things from the other side). */
  private shockwave: RoundedRectangle
  private reviewRow: SceneObject | null = null

  // Library: the slots, shown on the badge and as specimen cards in the splice view.
  private slotCount = 2
  private library: (Texture | null)[] = []
  /** Splice sent this round's textures: the next begin() starts a new round. */
  private roundCombined = false
  /** Slot being re-caught, or null to fill the next free slot. */
  private targetSlot: number | null = null
  private cards: SpecimenCard[] = []
  private spliceExtras: SceneObject[] = [] // the title and the Close / Splice row, animated with the cards
  private extrasLayout: vec3[] = []

  private tweens: Tween[] = []

  // Sound: the draw loop's volume follows hand speed, fades in on pinch and out on release.
  private drawAudio: AudioComponent | null = null
  private shutterAudio: AudioComponent | null = null
  private landAudio: AudioComponent | null = null
  private spliceAudio: AudioComponent | null = null
  private feedback?: PlaceholderSound
  private soundLevel = 0
  private handSpeed = 0
  private lastPinchPos: vec3 | null = null

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => {
      if (!this.setUp()) return
      if (this.beginOnStart) this.begin()
    })
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
    // Hiding the Skin Grab object (or this script) ends the hunt: the UI hides and the camera is released.
    this.createEvent("OnDisableEvent").bind(() => this.end())
    this.createEvent("OnDestroyEvent").bind(() => this.onDestroy())
  }

  // ---------------------------------------------------------------- public API

  /** Fires when a swatch lands in its slot (a new catch or a re-mask). */
  public get onTextureCaptured(): PublicApi<GrabbedSkin> {
    return this.textureCapturedEvent.publicApi()
  }

  /** Fires on Splice with the requiredCount textures, in slot order. SkinGrab has already ended; slots are kept. */
  public get onPairReady(): PublicApi<Texture[]> {
    return this.pairReadyEvent.publicApi()
  }

  public get isActive(): boolean {
    return this.active
  }

  /**
   * Shows the strip and badge and arms pinch-to-draw. The camera isn't opened here: each loop opens it at pinch-down
   * and lets it go once its photo is read back, so the guided scan can use it in between. After a Splice, the slots
   * are emptied for a new round.
   */
  public begin(): void {
    if (this.active) return
    if (!this.sceneObject.enabled) this.sceneObject.enabled = true
    if (!this.setUp()) return
    if (this.roundCombined) {
      this.roundCombined = false
      this.library = new Array(this.slotCount).fill(null)
      this.targetSlot = null
      print(`${TAG} New round: last round's textures were spliced, slots emptied`)
    }
    this.active = true
    this.epoch++
    this.strip.enabled = true
    this.stripFollow.snap()
    this.stripFollow.update(this.headPose())
    this.growStrip()
    this.setState(GrabState.Idle)
    // The hand-off from the scan: the shape is brewing, then the first ask. (AppController says this via FlowHUD.)
    if (this.standalone() && this.savedCount() === 0) {
      this.setHint(BR_COPY.brewStart)
      this.later(BREW_LINE_SECONDS, () => {
        if (this.state === GrabState.Idle && this.hintText.text === BR_COPY.brewStart) this.setHint(this.idleLine())
      })
    }
    if (this.editor) {
      this.startPreviewCamera()
    } else {
      this.prepareAim()
      this.startDepth()
    }
    print(`${TAG} Begin: catch ${this.slotCount} texture${this.slotCount === 1 ? "" : "s"} (${this.savedCount()} kept)`)
  }

  /** Hides everything, ignores pinches and releases the camera. The slots are kept (clear() empties them). */
  public end(): void {
    if (!this.active) return
    this.active = false
    this.epoch++
    this.tweens = []
    this.strip.getTransform().setLocalScale(vec3.one().uniformScale(this.stripScale))
    this.drawingHand = null
    this.targetSlot = null
    this.points = []
    this.state = GrabState.Idle
    this.stopDrawSound()
    this.feedback?.stop()
    this.strokeVisual.sceneObject.enabled = false
    this.hideFill()
    this.cardObject.enabled = false
    this.spliceRoot.enabled = false
    if (this.reviewRow) this.reviewRow.enabled = false
    this.strip.enabled = false
    this.setHint("")
    this.stopSession()
    this.stopDepth()
    print(`${TAG} End: ${this.savedCount()}/${this.slotCount} textures kept, camera released`)
  }

  /** The slots in order (null = empty), requiredCount long. */
  public getSlots(): (Texture | null)[] {
    return this.library.slice()
  }

  /** Empties the slots for a new round. */
  public clear(): void {
    if (!this.ready) return
    this.epoch++
    this.tweens = []
    this.strip.getTransform().setLocalScale(vec3.one().uniformScale(this.stripScale))
    this.library = new Array(this.slotCount).fill(null)
    this.targetSlot = null
    this.drawingHand = null
    this.cardObject.enabled = false
    this.spliceRoot.enabled = false
    this.hideFill()
    if (this.active) this.setState(GrabState.Idle)
    else this.refreshSpecimens()
    print(`${TAG} Slots cleared`)
  }

  /**
   * Grabs a square from the middle of the view without drawing (Preview, filming fallback): a circle on the gaze
   * stands in for the loop, then the usual wait for the hand, flash and cut. Begins first if needed.
   */
  public grabCentre(): void {
    if (!this.active) this.begin()
    if (!this.active) return
    if (this.state !== GrabState.Idle || !this.canCapture()) {
      print(`${TAG} Quick grab ignored: ${this.canCapture() ? "busy" : "all slots are full (tap a texture to re-catch it)"}`)
      return
    }
    if (!this.editor && !this.ensureSession(true)) {
      this.refuse()
      return
    }
    const head = this.cam().getTransform().getWorldTransform()
    this.resetStroke()
    for (let i = 0; i < QUICK_GRAB_POINTS; i++) {
      const angle = (i / QUICK_GRAB_POINTS) * Math.PI * 2
      const local = new vec3(Math.cos(angle) * QUICK_GRAB_RADIUS, Math.sin(angle) * QUICK_GRAB_RADIUS, -QUICK_GRAB_DISTANCE)
      this.points.push(head.multiplyPoint(local))
      this.widths.push(this.strokeWidth)
    }
    print(`${TAG} Quick grab: circle on the gaze`)
    this.closeLoop()
  }

  // ---------------------------------------------------------------- setup

  /** Once, on Lens start or the first begin(). False if the prefab is missing an asset. */
  private setUp(): boolean {
    if (this.ready) return true
    const missing = [
      ["Crop Texture", this.cropTexture],
      ["Stroke Material", this.strokeMaterial],
    ].filter(([, value]) => !value).map(([name]) => name)
    if (missing.length > 0) {
      print(`${TAG} Missing inputs: ${missing.join(", ")}. Check the Skin Grab prefab`)
      return false
    }
    this.editor = global.deviceInfoSystem.isEditor()
    this.quickGrabAllowed = this.editor || this.showQuickGrab
    this.slotCount = Math.max(1, Math.min(MAX_SLOTS, Math.round(this.requiredCount)))
    this.library = new Array(this.slotCount).fill(null)

    const handData = HandInputData.getInstance()
    this.hands = [handData.getHand("right"), handData.getHand("left")]
    const im = InteractionManager.getInstance()
    this.handInteractors = [
      im.getInteractorsByType(InteractorInputType.RightHand)[0] ?? null,
      im.getInteractorsByType(InteractorInputType.LeftHand)[0] ?? null,
    ]

    this.cropProvider = this.cropTexture.control as RectCropTextureProvider
    this.inkTexture = createInkTexture(false)
    this.flashInkTexture = createInkTexture(true)
    this.buildUI()
    this.strokeVisual.mainPass.baseTex = this.inkTexture
    this.strokeVisual.sceneObject.getTransform().setWorldTransform(mat4.identity())
    this.createFill()

    this.drawAudio = this.makeAudio(this.drawLoopSound)
    this.shutterAudio = this.makeAudio(this.shutterSound)
    this.landAudio = this.makeAudio(this.landSound)
    this.spliceAudio = this.makeAudio(this.spliceSound)
    this.feedback = new PlaceholderSound(this.sceneObject, ["press", "error", "splice"])

    // Nothing shows until begin().
    this.strokeVisual.sceneObject.enabled = false
    this.cardObject.enabled = false
    this.spliceRoot.enabled = false
    if (this.reviewRow) this.reviewRow.enabled = false
    this.strip.enabled = false
    this.setHint("")
    this.refreshSpecimens()
    this.ready = true
    print(`${TAG} Ready: ${this.slotCount} slots, ${this.outputSize}px textures, ${this.autoSave ? "auto save" : "Keep / Again"}`
      + `, Quick grab ${this.quickGrabAllowed ? "on" : "off"}`)
    return true
  }

  /**
   * Everything the wearer sees, built under this object from BRTheme: the ink loop and the swatch card (from the
   * asset inputs), the strip with the specimen badge, the splice view and (autoSave off) the Keep / Again row.
   */
  private buildUI(): void {
    const root = this.sceneObject

    const stroke = child("Ink loop", root).createComponent("Component.RenderMeshVisual")
    stroke.mainMaterial = this.strokeMaterial.clone()
    this.strokeVisual = stroke

    // A specimen square like the slot it flies into: 12 % corners, an Ice hairline while it's cut, Lime as it lands.
    this.cardObject = child("Swatch card", root)
    this.cardRect = specimenSquare(this.cardObject, "Swatch", 1, vec3.zero())
    this.cardRect.renderOrder = ORDER_CARD

    this.buildStrip(root)
    this.buildSpliceView(root)
    if (!this.autoSave) this.buildReviewRow(root)
  }

  /** The instruction strip: a mono step tag, one line, Quick grab under it, the specimen badge lower right. */
  private buildStrip(root: SceneObject): void {
    const strip = child("Catch strip", root)
    this.stripScale = this.panelDistance / BR_SIZE.panelDistance
    strip.getTransform().setLocalScale(vec3.one().uniformScale(this.stripScale))
    this.strip = strip
    this.stripFollow = new BRLazyFollow(strip.getTransform(), this.panelDistance,
      this.panelDistance * Math.tan(this.panelDropDeg * DEG), BR_MOTION.follow, FOLLOW_DEAD_ZONE_DEG)

    // Standalone only (begin() decides): with AppController, FlowHUD shows the step tag.
    const tag = child("Step tag", strip)
    tag.getTransform().setLocalPosition(new vec3(0, STEP_TAG_Y, 0))
    this.stepTag = outlined(brMono(tag, SECONDARY_SIZE, BR_COLOUR.fog, BR_SIZE.panelWidth, 2))
    this.stepTag.text = STEP_TAG

    const line = child("Instruction line", strip)
    line.getTransform().setLocalPosition(new vec3(0, LINE_Y, 0))
    this.hintText = outlined(brText(line, BR_SIZE.body, BR_COLOUR.ink, BR_SIZE.panelWidth, 3.5))

    const badgeLeft = this.buildBadge(strip)

    // Centred under the line unless that would crowd the badge.
    const row = child("Strip actions", strip)
    const x = Math.min(0, badgeLeft - QUICK_GRAB_CLEARANCE - BR_SIZE.buttonWidth / 2)
    row.getTransform().setLocalPosition(new vec3(x, ROW_Y, 0))
    new CanvasController(row).ensure(new vec2(BR_SIZE.buttonWidth, BR_SIZE.controlHeight))
    const layout = brLayout(row, BR_SIZE.buttonWidth, BR_SIZE.controlHeight, FlexDirection.Row)
    this.quickGrab = brButton(row, BR_COPY.quickGrab, () => this.grabCentre(), "Secondary")
    layout.refreshChildren()
  }

  /**
   * Specimen badge: one square slot per texture and a mono n/2. Tap it to open (or close) the splice view. Returns
   * its left edge (strip space).
   */
  private buildBadge(strip: SceneObject): number {
    const n = this.slotCount
    const width = n * BADGE_SLOT + n * BADGE_GAP + BADGE_LABEL_WIDTH
    const size = new vec2(width + 2 * BADGE_PAD, BADGE_SLOT + 2 * BADGE_PAD)
    const badge = child("Specimen badge", strip)
    badge.getTransform().setLocalPosition(new vec3(BADGE_RIGHT - size.x / 2, ROW_Y, 0))
    // Its own canvas, so the slots and label draw over the button's hover halo, in hierarchy order.
    new CanvasController(badge).ensure(size)
    this.badgeButton = ghostButton(badge, "Badge button", size, () => this.onBadgeTapped())
    for (let i = 0; i < n; i++) {
      const x = -width / 2 + BADGE_SLOT / 2 + i * (BADGE_SLOT + BADGE_GAP)
      this.badgeSlots.push(specimenSquare(badge, `Badge slot ${i + 1}`, BADGE_SLOT, new vec3(x, 0, 0.2)))
    }
    const label = child("Badge count", badge)
    label.getTransform().setLocalPosition(new vec3(width / 2 - BADGE_LABEL_WIDTH / 2, 0, 0.2))
    this.badgeLabel = outlined(brMono(label, BADGE_LABEL_SIZE, BR_COLOUR.fog, BADGE_LABEL_WIDTH, BADGE_SLOT))
    this.badgeLabel.horizontalOverflow = HorizontalOverflow.Shrink
    this.badgeLabel.renderOrder = ORDER_OVERLAY
    this.badge = badge
    return BADGE_RIGHT - size.x
  }

  /** The splice view: title, one specimen card per slot (tap to re-catch), the lime Splice and Close. */
  private buildSpliceView(root: SceneObject): void {
    const view = child("Splice view", root)
    view.getTransform().setLocalScale(vec3.one().uniformScale(this.spliceDistance / BR_SIZE.panelDistance))
    this.spliceRoot = view
    this.spliceFollow = new BRLazyFollow(view.getTransform(), this.spliceDistance,
      this.spliceDistance * Math.tan(SPLICE_DROP_DEG * DEG), BR_MOTION.follow, FOLLOW_DEAD_ZONE_DEG)

    const title = child("Splice title", view)
    title.getTransform().setLocalPosition(new vec3(0, SPLICE_TITLE_Y, 0))
    this.spliceTitle = outlined(brText(title, BR_SIZE.body, BR_COLOUR.ink, BR_SIZE.panelWidth, 3.5))
    this.spliceTitleFont = this.spliceTitle.font

    const n = this.slotCount
    const side = Math.min(CARD_SIDE, (BR_SIZE.panelWidth - (n - 1) * CARD_GAP) / n - CARD_PAD)
    const frame = side + CARD_PAD
    for (let i = 0; i < n; i++) {
      const card = child(`Specimen card ${i + 1}`, view)
      card.getTransform().setLocalPosition(new vec3((i - (n - 1) / 2) * (frame + CARD_GAP), CARD_Y, 0))
      new CanvasController(card).ensure(new vec2(frame, frame + 4))
      ghostButton(card, "Card button", new vec2(frame, frame), () => this.onTileTapped(i))
      const swatch = specimenSquare(card, "Swatch", side, new vec3(0, 0, 0.2))
      const emptyObject = child("Empty label", card)
      emptyObject.getTransform().setLocalPosition(new vec3(0, 0, 0.3))
      const empty = outlined(brText(emptyObject, SECONDARY_SIZE, BR_COLOUR.ink, side - 1, side - 1))
      empty.text = BR_COPY.emptySlot
      empty.renderOrder = ORDER_OVERLAY
      const tagObject = child("Tag", card)
      tagObject.getTransform().setLocalPosition(new vec3(0, -frame / 2 - TAG_BELOW_CARD, 0.2))
      const tag = outlined(brMono(tagObject, SECONDARY_SIZE, BR_COLOUR.ink, frame, 1.8))
      tag.text = "No. " + ("0" + (i + 1)).slice(-2)
      tag.renderOrder = ORDER_OVERLAY
      this.cards.push({object: card, swatch, empty, tag, layout: card.getTransform().getLocalPosition()})
    }

    // The splice's shockwave: a magenta ring, hidden until the cards meet.
    const ring = child("Splice shockwave", view)
    ring.getTransform().setLocalPosition(new vec3(0, CARD_Y, 0.4))
    this.shockwave = specimenSquare(ring, "Ring", frame, vec3.zero())
    this.shockwave.cornerRadius = frame / 2
    this.shockwave.borderSize = SHOCKWAVE_LINE
    this.shockwave.borderColor = BR_COLOUR.magenta
    this.shockwave.renderOrder = ORDER_CARD
    ring.enabled = false

    const actions = child("Splice actions", view)
    actions.getTransform().setLocalPosition(new vec3(0, SPLICE_ACTIONS_Y, 0))
    const width = 2 * BR_SIZE.buttonWidth + BR_SIZE.columnGap
    new CanvasController(actions).ensure(new vec2(width, BR_SIZE.controlHeight))
    this.spliceActions = brLayout(actions, width, BR_SIZE.controlHeight, FlexDirection.Row)
    // Primary first, as on the scan panel. Splice hides until the set is full; Close then centres.
    this.spliceButton = brButton(actions, BR_COPY.splice, () => this.onCombine(), "Primary")
    brButton(actions, BR_COPY.close, () => this.onCloseTapped(), "Secondary")
    this.spliceActions.refreshChildren()

    this.spliceExtras = [title, actions]
    this.extrasLayout = this.spliceExtras.map((o) => o.getTransform().getLocalPosition())
  }

  /** autoSave off: the lime Keep and Again, placed under the closed loop at the shutter. */
  private buildReviewRow(root: SceneObject): void {
    const row = child("Keep or again", root)
    const width = 2 * REVIEW_BUTTON_WIDTH + BR_SIZE.columnGap
    new CanvasController(row).ensure(new vec2(width, BR_SIZE.controlHeight))
    const layout = brLayout(row, width, BR_SIZE.controlHeight, FlexDirection.Row)
    brButton(row, BR_COPY.keep, () => void this.save(), "Primary", REVIEW_BUTTON_WIDTH)
    brButton(row, BR_COPY.again, () => this.retake(), "Secondary", REVIEW_BUTTON_WIDTH)
    layout.refreshChildren()
    this.reviewRow = row
  }

  /** The head pose the panels follow: the camera input if set, else the world camera (as brHeadPose). */
  private headPose(): BRPose {
    if (!this.camera) return brHeadPose()
    const t = this.camera.getTransform()
    const world = t.getWorldTransform()
    return {
      position: t.getWorldPosition(),
      forward: world.multiplyDirection(new vec3(0, 0, -1)).normalize(),
      up: world.multiplyDirection(vec3.up()).normalize(),
      right: world.multiplyDirection(vec3.right()).normalize(),
    }
  }

  private makeAudio(track: AudioTrackAsset | undefined): AudioComponent | null {
    if (!track) return null
    const audio = this.sceneObject.createComponent("Component.AudioComponent")
    audio.audioTrack = track
    // Tied to the wearer's hand: Specs' default (LowPower) would lag.
    audio.playbackMode = Audio.PlaybackMode.LowLatency
    return audio
  }

  /** The flash fill: a fan over the loop, drawn with a copy of the ink material. Built at runtime under the stroke. */
  private createFill(): void {
    const object = global.scene.createSceneObject("Loop flash fill")
    object.setParent(this.strokeVisual.sceneObject)
    object.layer = this.strokeVisual.sceneObject.layer
    const fill = object.createComponent("Component.RenderMeshVisual")
    fill.mainMaterial = this.strokeVisual.mainMaterial.clone()
    fill.mainPass.baseTex = createFillTexture()
    fill.mainPass.baseColor = new vec4(1, 1, 1, 0)
    object.enabled = false
    this.fillVisual = fill
  }

  private onDestroy(): void {
    this.disposed = true
    this.stopSession()
    this.stopDepth()
  }

  // ---------------------------------------------------------------- per frame

  private onUpdate(): void {
    if (!this.ready) return
    const dt = getDeltaTime()
    // Panels first: a card flying into the badge (or out of it) aims at where the badge is this frame.
    if (this.active) {
      const pose = this.headPose()
      this.stripFollow.update(pose)
      if (this.spliceRoot.enabled) this.spliceFollow.update(pose)
    }
    this.updateTweens(dt)

    if (this.active) {
      switch (this.state) {
        case GrabState.Idle: {
          const i = this.hands.findIndex((h) => this.isPinching(h))
          if (i < 0) {
            this.waitForRelease = false
          } else if (!this.waitForRelease) {
            if (this.isTargetingUI(i)) {
              this.waitForRelease = true // a tap on the badge or a button, not a stroke
            } else if (this.canCapture()) {
              this.startDrawing(this.hands[i])
            } else {
              // Every slot is full (the wearer closed the splice view): the pinch brings it back, not nothing.
              this.waitForRelease = true
              print(`${TAG} All ${this.slotCount} slots full: the pinch opens the splice view`)
              this.openLibrary()
            }
          }
          break
        }
        case GrabState.Drawing:
          if (this.drawingHand && this.isPinching(this.drawingHand)) {
            const p = this.pinchPoint(this.drawingHand)
            this.trackHandSpeed(p, dt)
            this.addPoint(p)
          } else {
            this.finishDrawing()
          }
          break
        case GrabState.Settling:
          this.updateSettling()
          break
      }
    }
    this.updateDrawSound(dt)
  }

  // ---------------------------------------------------------------- draw sound

  private trackHandSpeed(p: vec3, dt: number): void {
    if (this.lastPinchPos && dt > 0) {
      const speed = p.distance(this.lastPinchPos) / dt // cm/s
      this.handSpeed += (speed - this.handSpeed) * (1 - Math.exp(-dt * 10))
    }
    this.lastPinchPos = p
  }

  private startDrawSound(): void {
    const audio = this.drawAudio
    if (!audio || audio.isPlaying()) return // still fading out from the last stroke: just carry on
    this.soundLevel = 0
    audio.volume = 0
    audio.play(-1)
    // Start somewhere random in the clip so repeated strokes don't sound identical.
    if (audio.duration > 0) audio.position = Math.random() * audio.duration
  }

  private updateDrawSound(dt: number): void {
    const audio = this.drawAudio
    if (!audio || !audio.isPlaying()) return
    const drawing = this.active && this.state === GrabState.Drawing
    // Quiet bed while the hand hovers, full sparkle on a fast stroke (~25 cm/s).
    const target = drawing ? 0.25 + 0.75 * Math.min(1, this.handSpeed / 25) : 0
    // Fast attack, slower release, so it swells with the stroke and tails off naturally.
    const rate = target > this.soundLevel ? 14 : drawing ? 4 : 6
    this.soundLevel += (target - this.soundLevel) * (1 - Math.exp(-dt * rate))
    audio.volume = this.soundLevel * this.drawSoundMaxVolume
    if (!drawing && this.soundLevel < 0.01) this.stopDrawSound()
  }

  private stopDrawSound(): void {
    if (this.drawAudio && this.drawAudio.isPlaying()) this.drawAudio.stop(false)
    this.soundLevel = 0
  }

  private playOneShot(audio: AudioComponent | null, gain = 1): void {
    if (!audio) return
    try {
      if (audio.isPlaying()) audio.stop(false)
      audio.volume = this.sfxVolume * gain
      audio.play(1)
    } catch (error) {
      print(`${TAG} Sound failed: ${String(error)}`)
    }
  }

  // ---------------------------------------------------------------- hands

  private isPinching(hand: TrackedHand): boolean {
    return hand && hand.isTracked() && hand.isPinching()
  }

  private isTargetingUI(handIndex: number): boolean {
    const interactor = this.handInteractors[handIndex]
    return !!interactor && !!interactor.currentInteractable
  }

  private pinchPoint(hand: TrackedHand): vec3 {
    return hand.thumbTip.position.add(hand.indexTip.position).uniformScale(0.5)
  }

  /**
   * Whether either hand is in the part of the still that will be cut, right now: any of its joints, or its forearm
   * (a segment from the wrist, away from the knuckles), inside the target outline as the still camera sees it. A hand
   * that loses tracking counts as gone, except for a moment after it was last seen inside (fast motion drops frames).
   */
  private handInLoop(now: number): boolean {
    const pose = this.cam().getTransform().getWorldTransform()
    const sample = this.targetPoints.filter((_, i) => i % HAND_TEST_STRIDE === 0)
    const loop = this.project(sample, pose).filter((uv): uv is vec2 => !!uv)
    if (loop.length < 3) return false
    let inside = false
    this.hands.forEach((hand, h) => {
      if (!hand || !hand.isTracked()) {
        if (this.handWasIn[h] && now - this.handSeenAt[h] < LOST_HAND_GRACE) inside = true
        return
      }
      const within = this.handCovers(hand, pose, loop)
      this.handWasIn[h] = within
      this.handSeenAt[h] = now
      if (within) inside = true
    })
    return inside
  }

  private handCovers(hand: TrackedHand, pose: mat4, loop: vec2[]): boolean {
    const joints = hand.points.map((keypoint) => keypoint.position)
    const wrist = hand.wrist.position
    const along = wrist.sub(hand.middleKnuckle.position)
    const elbow = along.length > 1e-3 ? wrist.add(along.normalize().uniformScale(FOREARM_CM)) : wrist
    const uv = this.project(joints.concat([wrist, elbow]), pose)
    for (let i = 0; i < joints.length; i++) {
      const p = uv[i]
      if (p && pointInPolygon(p.x, p.y, loop)) return true
    }
    const a = uv[joints.length]
    const b = uv[joints.length + 1]
    return !!a && !!b && (pointInPolygon(b.x, b.y, loop) || segmentCrossesPolygon(a, b, loop))
  }

  private canCapture(): boolean {
    return this.targetSlot !== null || this.savedCount() < this.slotCount
  }

  // ---------------------------------------------------------------- drawing

  private resetStroke(): void {
    this.strokeSerial++
    this.points = []
    this.widths = []
    this.targetPoints = []
    this.depthPending = false
    this.inkWidth = 0
    this.smoothed = null
    this.shotPromise = null
    this.shotDone = false
    this.inkDimmed = false
    this.strokeVisual.mainPass.baseTex = this.inkTexture
  }

  /** The camera is busy: say so before any ink is drawn, and ignore the pinch that asked. */
  private refuse(): void {
    this.drawingHand = null
    this.setState(GrabState.Idle, false)
    this.setHint(this.cameraRefused ? BR_COPY.catchBusy : BR_COPY.catchMissed)
    this.playFeedback("error")
  }

  private playFeedback(cue: "press" | "error" | "splice"): void {
    this.feedback?.play(cue, this.sfxVolume)
  }

  private startDrawing(hand: TrackedHand): void {
    // The camera opens at pinch-down: its warm-up shot runs while the wearer draws.
    if (!this.editor && !this.ensureSession()) {
      this.refuse()
      return
    }
    this.drawingHand = hand
    this.resetStroke()
    this.setState(GrabState.Drawing)
    this.lastPinchPos = this.pinchPoint(hand)
    this.handSpeed = 0
    this.startDrawSound()
    this.addPoint(this.lastPinchPos)
  }

  private addPoint(raw: vec3): void {
    this.smoothed = this.smoothed ? vec3.lerp(this.smoothed, raw, 0.5) : raw
    const last = this.points[this.points.length - 1]
    if (last && last.distance(this.smoothed) < this.minPointSpacing) return
    if (this.points.length >= MAX_POINTS) return
    // Ink flow: slow strokes pool thicker ink, fast flicks run thinner; eased so it never jumps.
    const target = this.strokeWidth * (1.3 - 0.65 * Math.min(1, this.handSpeed / 35))
    this.inkWidth = this.inkWidth > 0 ? this.inkWidth + (target - this.inkWidth) * 0.35 : target
    this.points.push(this.smoothed)
    this.widths.push(this.inkWidth)
    this.rebuildStroke(false)
  }

  private finishDrawing(): void {
    this.drawingHand = null
    if (this.points.length < 8) {
      print(`${TAG} Shape too short, cancelled`)
      this.setState(GrabState.Idle)
      return
    }
    const toCam = this.cam().getTransform().getInvertedWorldTransform()
    const depth = -this.points.reduce((sum, p) => sum + toCam.multiplyPoint(p).z, 0) / this.points.length
    if (depth < 5) {
      print(`${TAG} Shape too close to the eyes, cancelled`)
      this.setState(GrabState.Idle)
      return
    }
    this.closeLoop()
  }

  /**
   * The loop closes and its ink dries while the wearer lowers their hand; the shutter waits for the hand. Meanwhile a
   * depth probe finds the surface behind the loop.
   */
  private closeLoop(): void {
    this.rebuildStroke(true)
    this.targetPoints = this.points
    this.clearSince = -1
    this.handWasIn = [false, false]
    this.settleStart = getTime()
    this.setState(GrabState.Settling)
    this.settleHint = BR_COPY.lowerHand
    this.probeSurface()
  }

  private updateSettling(): void {
    const now = getTime()
    const t = now - this.settleStart
    // The ink "settles" as it dries (a touch darker than the wet line), then breathes gently while it waits.
    const dry = smooth01(Math.min(1, t / DRY_SECONDS))
    const breath = 0.5 - 0.5 * Math.cos(t * PULSE_HZ * Math.PI * 2)
    this.setInkAlpha(1 - 0.18 * dry - 0.12 * dry * breath)
    this.rebuildStroke(true, 1 + 0.07 * dry * breath)

    // Clear = no hand in the shot for CLEAR_HOLD_SECONDS without a break.
    if (this.handInLoop(now)) this.clearSince = -1
    else if (this.clearSince < 0) this.clearSince = now
    const clear = this.clearSince >= 0 && now - this.clearSince >= CLEAR_HOLD_SECONDS

    const shortest = Math.max(0, this.captureDelaySec)
    const longest = Math.max(shortest, this.captureMaxWaitSec)
    if (t < shortest) return
    // The camera's warm-up shot must land first, or the still would be taken up to 0.9 s after the click.
    if (!this.cameraReady()) {
      if (!this.session) this.ensureSession() // it disconnected or was refused: try again (at most once a second)
      if (t < longest + WARMUP_GRACE) {
        if (clear) this.showSettleHint(BR_COPY.holdStill)
        return
      }
    }
    if (clear && !this.depthPending) {
      this.shutter(`after ${t.toFixed(2)} s (hands clear of the loop)`)
    } else if (t >= longest) {
      this.shutter(`after ${t.toFixed(2)} s (${clear ? "no depth yet" : "a hand was still in the loop"})`)
    } else if (clear) {
      this.showSettleHint(BR_COPY.holdStill)
    }
  }

  private showSettleHint(text: string): void {
    if (this.settleHint === text) return
    this.settleHint = text
    this.setHint(text)
  }

  private setInkAlpha(alpha: number): void {
    if (!this.inkDimmed) this.strokeVisual.mainPass.baseColor = new vec4(1, 1, 1, alpha)
  }

  /**
   * Ink-pen ribbon: Catmull-Rom smoothed, width from the pen speed of each point, a nib swell at the start and a wet
   * taper at the tip. The ribbon is INK_RIBBON_SCALE times the ink width (times `widthScale` for the pulse and the
   * flash pop); the gradient texture paints a glowing core plus a soft translucent border.
   */
  private rebuildStroke(closed: boolean, widthScale: number = 1): void {
    const n = this.points.length
    const builder = new MeshBuilder([
      {name: "position", components: 3},
      {name: "texture0", components: 2},
    ])
    builder.topology = MeshTopology.Triangles
    builder.indexType = MeshIndexType.UInt16

    if (n >= 2) {
      // Per-point ink width, with nib tapers on an open (still drawing) stroke.
      const widths = this.widths.map((w, i) => {
        if (closed) return w
        const touchDown = Math.min(1, (i + 1) / 6)
        const tip = Math.min(1, (n - 1 - i) / 5)
        return w * (0.35 + 0.65 * smooth01(touchDown)) * (0.45 + 0.55 * smooth01(tip))
      })
      const at = (i: number) => (closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i)))

      // Smooth the polyline (closed loops wrap around to the first point).
      const pos: vec3[] = []
      const wid: number[] = []
      const segments = closed ? n : n - 1
      for (let i = 0; i < segments; i++) {
        const p0 = this.points[at(i - 1)]
        const p1 = this.points[at(i)]
        const p2 = this.points[at(i + 1)]
        const p3 = this.points[at(i + 2)]
        for (let s = 0; s < INK_SUBDIVISIONS; s++) {
          const t = s / INK_SUBDIVISIONS
          pos.push(catmullRom(p0, p1, p2, p3, t))
          wid.push(widths[at(i)] + (widths[at(i + 1)] - widths[at(i)]) * t)
        }
      }
      pos.push(this.points[at(segments)])
      wid.push(widths[at(segments)])

      const eye = this.cam().getTransform().getWorldPosition()
      for (let i = 0; i < pos.length; i++) {
        const prev = pos[Math.max(i - 1, 0)]
        const next = pos[Math.min(i + 1, pos.length - 1)]
        let side = next.sub(prev).cross(eye.sub(pos[i]))
        const half = wid[i] * INK_RIBBON_SCALE * 0.5 * widthScale
        side = side.length > 1e-5 ? side.normalize().uniformScale(half) : vec3.zero()
        const a = pos[i].add(side)
        const b = pos[i].sub(side)
        builder.appendVerticesInterleaved([a.x, a.y, a.z, 0, 0.5, b.x, b.y, b.z, 1, 0.5])
        if (i > 0) {
          const v = i * 2
          builder.appendIndices([v - 2, v - 1, v, v - 1, v + 1, v])
        }
      }
    }
    if (builder.isValid()) {
      this.strokeVisual.mesh = builder.getMesh()
      builder.updateMesh()
    }
  }

  /** A fan over the loop for the flash: white-hot in the middle, softer at the ink. */
  private rebuildFill(): boolean {
    const fill = this.fillVisual
    const n = this.points.length
    if (!fill || n < 3) return false
    let centre = vec3.zero()
    for (const p of this.points) centre = centre.add(p)
    centre = centre.uniformScale(1 / n)
    const builder = new MeshBuilder([
      {name: "position", components: 3},
      {name: "texture0", components: 2},
    ])
    builder.topology = MeshTopology.Triangles
    builder.indexType = MeshIndexType.UInt16
    builder.appendVerticesInterleaved([centre.x, centre.y, centre.z, 0.5, 0.5])
    for (const p of this.points) builder.appendVerticesInterleaved([p.x, p.y, p.z, 0, 0.5])
    for (let i = 0; i < n; i++) builder.appendIndices([0, 1 + i, 1 + ((i + 1) % n)])
    if (!builder.isValid()) return false
    fill.mesh = builder.getMesh()
    builder.updateMesh()
    return true
  }

  private hideFill(): void {
    if (this.fillVisual) this.fillVisual.sceneObject.enabled = false
  }

  // ---------------------------------------------------------------- shutter

  /**
   * The flash: freeze the head pose, project the outline into the still, cut the square, click, and take the still
   * now. AR content isn't visible to the camera, so the flash never spoils the photo. No click or flash when there's
   * no camera or no square to cut: the wearer is told why instead.
   */
  private shutter(reason: string): void {
    if (!this.editor && !this.ensureSession(true)) {
      print(`${TAG} Shutter skipped ${reason}: no camera`)
      this.refuse()
      return
    }
    const slot = this.nextSlot()
    const preview = this.editor ? this.previewStill(slot) : null
    if (this.editor && !preview) {
      print(`${TAG} Shutter skipped: no test skin and no simulated camera in Preview`)
      this.setState(GrabState.Idle, false)
      this.setHint(BR_COPY.catchMissed)
      this.playFeedback("error")
      return
    }
    const size = preview ? new vec2(preview.getWidth(), preview.getHeight()) : this.stillPixels()
    this.freezeShot()
    const square = this.cutSquare(size)
    if (!square) {
      print(`${TAG} Shape too thin to fit a square, try a rounder shape`)
      this.setState(GrabState.Idle, false)
      this.setHint(BR_COPY.catchFail)
      this.playFeedback("error")
      return
    }
    print(`${TAG} Shutter ${reason}`)

    this.shutterTime = getTime()
    const serial = this.strokeSerial
    const shot = preview ? this.cutPreview(preview, square, size) : this.captureSquare(square, size)
    this.shotPromise = shot.then((result) => {
      if (serial === this.strokeSerial) this.shotDone = true
      return result
    })
    this.setState(GrabState.Shutter)
    this.playOneShot(this.shutterAudio, SHUTTER_GAIN)
    this.flash()
    if (!this.manualSave()) void this.save()
  }

  /**
   * Freezes the head pose and projects the target outline into the still with it. The loop points are kept beside
   * their still uv: the card is placed on the loop, where the wearer drew it.
   */
  private freezeShot(): void {
    const pose = this.cam().getTransform().getWorldTransform()
    this.shutterPose = pose
    const toCam = pose.inverse()
    this.shapeDepth = -this.points.reduce((sum, p) => sum + toCam.multiplyPoint(p).z, 0) / this.points.length
    this.loopWorld = []
    this.loopUv = []
    this.project(this.targetPoints, pose).forEach((uv, i) => {
      if (!uv) return
      this.loopWorld.push(this.points[i])
      this.loopUv.push(uv)
    })
  }

  /** The largest square inside the frozen outline, in pixels of a still `size` big. Null if none fits. */
  private cutSquare(size: vec2): Square | null {
    // Clamp to the image: parts of the loop outside the camera's view can't be grabbed.
    const poly = this.loopUv.map((uv) => ({x: clamp01(uv.x) * size.x, y: clamp01(uv.y) * size.y}))
    const square = poly.length >= 3 ? largestSquareInside(poly) : null
    return square && square.half * 2 >= 4 ? square : null
  }

  /** The still stream's full size in pixels: the space the per-shot crop is given in. */
  private stillPixels(): vec2 {
    const stream = this.findStillStream()
    return stream ? new vec2(stream.width, stream.height) : new vec2(4, 3)
  }

  private flash(): void {
    const pass = this.strokeVisual.mainPass
    pass.baseTex = this.flashInkTexture
    this.setInkAlpha(1)
    let white = true
    const serial = this.strokeSerial
    this.animate(0, FLASH_SECONDS, (k) => {
      if (serial !== this.strokeSerial) return
      // Pops out and burns white, then settles back to the dried ink.
      this.rebuildStroke(true, 1 + FLASH_POP * Math.pow(1 - k, 3))
      if (white && k >= FLASH_WHITE_PART) {
        white = false
        pass.baseTex = this.inkTexture
      }
      this.setInkAlpha(white ? 1 : 1 - 0.18 * smooth01((k - FLASH_WHITE_PART) / (1 - FLASH_WHITE_PART)))
    }, () => {
      if (serial === this.strokeSerial && this.manualSave() && this.state === GrabState.Shutter) {
        this.placeReviewRow()
        this.setState(GrabState.Review)
      }
    })

    const fill = this.fillVisual
    if (this.flashFill && fill && this.rebuildFill()) {
      fill.mainPass.baseColor = new vec4(1, 1, 1, FILL_ALPHA)
      fill.sceneObject.enabled = true
      this.animate(0, FILL_SECONDS, (k) => {
        fill.mainPass.baseColor = new vec4(1, 1, 1, FILL_ALPHA * (1 - k) * (1 - k))
      }, () => this.hideFill())
    }
  }

  private manualSave(): boolean {
    return !this.autoSave && !!this.reviewRow
  }

  /** Keep / Again sit REVIEW_GAP under the closed loop, facing the wearer, sized for the loop's depth. */
  private placeReviewRow(): void {
    const pose = this.shutterPose
    if (!pose || !this.reviewRow) return
    const toCam = pose.inverse()
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity
    for (const point of this.points) {
      const p = toCam.multiplyPoint(point)
      xMin = Math.min(xMin, p.x)
      xMax = Math.max(xMax, p.x)
      yMin = Math.min(yMin, p.y)
    }
    const t = this.reviewRow.getTransform()
    t.setWorldPosition(pose.multiplyPoint(new vec3((xMin + xMax) * 0.5, yMin - REVIEW_GAP, -this.shapeDepth)))
    t.setWorldRotation(this.cam().getTransform().getWorldRotation())
    t.setLocalScale(vec3.one().uniformScale(this.shapeDepth / BR_SIZE.panelDistance))
  }

  // ---------------------------------------------------------------- save

  private async save(): Promise<void> {
    if (this.state !== GrabState.Review && this.state !== GrabState.Shutter) return
    const epoch = this.epoch
    const slot = this.nextSlot()
    const pending = this.shotPromise
    this.setState(GrabState.Saving, false)
    // "Hold still" until the camera has the frame; the head moving before then would move the photo.
    this.setHint(this.shotDone ? "" : BR_COPY.holdStill)

    const result = pending ? await pending : null
    if (epoch !== this.epoch || pending !== this.shotPromise) return
    const swatch = result && "swatch" in result ? result.swatch : null
    if (!swatch) {
      print(`${TAG} No square to save`)
      this.setHint(result && "hint" in result ? result.hint : BR_COPY.catchMissed)
      this.playFeedback("error")
      this.setState(GrabState.Idle, false)
      return
    }
    if (slot < 0) {
      print(`${TAG} No free slot`)
      this.setState(GrabState.Idle)
      return
    }
    // The flying card is the one thing moving now: the line goes quiet until it lands.
    this.setHint("")
    // Let the flash play out before the card lifts out of the loop (in Preview the cut lands within a frame or two).
    const rest = FLASH_SECONDS - (getTime() - this.shutterTime)
    if (rest > 0) {
      await this.wait(rest)
      if (epoch !== this.epoch || pending !== this.shotPromise) return
    }

    const {texture, u, v, halfU} = swatch
    const replacing = this.targetSlot !== null
    this.showSwatch(texture, u, v, halfU)
    this.flySwatchToSlot(slot, () => this.fileSwatch(slot, texture, replacing))
  }

  private retake(): void {
    if (this.state !== GrabState.Review) return
    this.playFeedback("press")
    this.setState(GrabState.Idle)
  }

  private fileSwatch(slot: number, texture: Texture, replacing: boolean): void {
    this.library[slot] = texture
    this.targetSlot = null
    this.refreshSpecimens()
    this.playOneShot(this.landAudio)
    print(`${TAG} Saved ${texture.getWidth()}x${texture.getHeight()} texture in slot ${slot + 1}/${this.slotCount}`)
    this.emit(this.textureCapturedEvent, {slot, texture})
    if (!this.active) return
    if (replacing || this.savedCount() >= this.slotCount) {
      this.openLibrary() // review after a re-catch, or the set is complete
    } else {
      this.setState(GrabState.Idle)
    }
  }

  private nextSlot(): number {
    return this.targetSlot ?? this.library.indexOf(null)
  }

  /** Shows the square where it was taken from, on the loop. `u`, `v`, `halfU`: the square in still uv. */
  private showSwatch(texture: Texture, u: number, v: number, halfU: number): void {
    const toWorld = this.uvToWorld()
    const side = toWorld(u - halfU, v).distance(toWorld(u + halfU, v))
    showSpecimen(this.cardRect, texture, BR_COLOUR.ice)
    const t = this.cardObject.getTransform()
    t.setWorldPosition(toWorld(u, v))
    // Facing the wearer, as the strip's slots do (a specimen square's front is its +Z).
    t.setWorldRotation(this.cam().getTransform().getWorldRotation())
    this.sizeCard(side)
    this.cardObject.enabled = true
  }

  /** The flying card at `side` world cm across, its hairline kept at the slots' width whatever its size. */
  private sizeCard(side: number): void {
    const parentScale = Math.max(1e-4, this.sceneObject.getTransform().getWorldScale().x)
    const local = Math.max(1e-3, side / parentScale)
    this.cardObject.getTransform().setLocalScale(vec3.one().uniformScale(local))
    this.cardRect.borderSize = (HAIRLINE * this.stripScale) / local
  }

  /**
   * Still uv back onto the loop: a least-squares affine fit of the loop's own points (uv -> world), so the card lands
   * on the loop whichever camera took the still. Without enough points, the Lens camera at the shutter pose.
   */
  private uvToWorld(): (u: number, v: number) => vec3 {
    const pairs: {uv: vec2; p: vec3}[] = []
    this.loopUv.forEach((uv, i) => {
      if (uv.x >= 0 && uv.x <= 1 && uv.y >= 0 && uv.y <= 1) pairs.push({uv, p: this.loopWorld[i]})
    })
    if (pairs.length >= 3) {
      let mu = 0, mv = 0
      let mp = vec3.zero()
      for (const {uv, p} of pairs) {
        mu += uv.x
        mv += uv.y
        mp = mp.add(p)
      }
      mu /= pairs.length
      mv /= pairs.length
      mp = mp.uniformScale(1 / pairs.length)
      let suu = 0, suv = 0, svv = 0
      let pu = vec3.zero()
      let pv = vec3.zero()
      for (const {uv, p} of pairs) {
        const du = uv.x - mu
        const dv = uv.y - mv
        suu += du * du
        suv += du * dv
        svv += dv * dv
        const d = p.sub(mp)
        pu = pu.add(d.uniformScale(du))
        pv = pv.add(d.uniformScale(dv))
      }
      const det = suu * svv - suv * suv
      if (Math.abs(det) > 1e-12) {
        const a = pu.uniformScale(svv).sub(pv.uniformScale(suv)).uniformScale(1 / det)
        const b = pv.uniformScale(suu).sub(pu.uniformScale(suv)).uniformScale(1 / det)
        return (u, v) => mp.add(a.uniformScale(u - mu)).add(b.uniformScale(v - mv))
      }
    }
    const camera = this.cam()
    const pose = this.shutterPose ?? camera.getTransform().getWorldTransform()
    return (u, v) => {
      const world = camera.screenSpaceToWorldSpace(new vec2(u, v), this.shapeDepth)
      return pose.multiplyPoint(camera.getTransform().getInvertedWorldTransform().multiplyPoint(world))
    }
  }

  /**
   * Mac-style "minimise": the swatch holds where it was cut (BR_MOTION.collectHold), then shrinks into its slot on
   * the badge (collectFly, smoothstep), its rim turning from Ice (READ) to Lime (YOU, filled). The slot follows the
   * wearer, so it's re-read every frame.
   */
  private flySwatchToSlot(slot: number, done: () => void): void {
    this.strokeVisual.mainPass.baseColor = new vec4(1, 1, 1, 0.35)
    this.inkDimmed = true
    const t = this.cardObject.getTransform()
    const fromPos = t.getWorldPosition()
    const fromRot = t.getWorldRotation()
    const parentScale = Math.max(1e-4, this.sceneObject.getTransform().getWorldScale().x)
    const fromSide = t.getLocalScale().x * parentScale
    const target = (this.badgeSlots[slot]?.getSceneObject() ?? this.badge).getTransform()
    this.animate(BR_MOTION.collectHold, BR_MOTION.collectFly, (k) => {
      const ease = smooth01(k)
      const rotation = target.getWorldRotation()
      // A hair in front of the slot, so the landing card isn't drawn into it.
      const to = target.getWorldPosition().add(rotation.multiplyVec3(vec3.forward()).uniformScale(0.2))
      t.setWorldPosition(vec3.lerp(fromPos, to, ease))
      t.setWorldRotation(quat.slerp(fromRot, rotation, ease))
      this.sizeCard(fromSide + (BADGE_SLOT * target.getWorldScale().x - fromSide) * ease)
      this.cardRect.borderColor = mix(BR_COLOUR.ice, BR_COLOUR.lime, ease)
    }, () => {
      this.cardObject.enabled = false
      done()
    })
  }

  // ---------------------------------------------------------------- library

  private savedCount(): number {
    return this.library.filter((t) => t !== null).length
  }

  /**
   * The slots, shown twice: on the badge (empty = Fog outline, filled = the swatch with a Lime hairline, Ice while
   * it's being re-caught) and as the splice view's specimen cards. The n/2 is Fog at 0, Ink part-way, Lime when full,
   * and Ice while a slot is being re-caught (the set isn't done).
   */
  private refreshSpecimens(): void {
    const count = this.savedCount()
    const full = count >= this.slotCount
    for (let i = 0; i < this.slotCount; i++) {
      const texture = this.library[i]
      const rim = texture ? BR_COLOUR.lime : BR_COLOUR.fog
      const slot = this.badgeSlots[i]
      if (slot) showSpecimen(slot, texture, this.targetSlot === i ? BR_COLOUR.ice : rim)
      const card = this.cards[i]
      if (card) {
        showSpecimen(card.swatch, texture, rim)
        card.empty.getSceneObject().enabled = !texture
      }
    }
    this.badgeLabel.text = `${count}/${this.slotCount}`
    this.badgeLabel.textFill.color = this.targetSlot !== null ? BR_COLOUR.ice
      : full ? BR_COLOUR.lime : count > 0 ? BR_COLOUR.ink : BR_COLOUR.fog
    // Nothing to splice or re-catch yet: the badge only shows progress.
    this.badgeButton.inactive = count === 0
    // Full: the Splice button says it all, so no line above it. Otherwise how to re-catch (a tap isn't obvious).
    this.spliceTitle.text = full ? "" : BR_COPY.recatchTitle
    // Back from a splice's magenta mono SPLICED.
    if (this.spliceTitleFont) this.spliceTitle.font = this.spliceTitleFont
    this.spliceTitle.textFill.color = BR_COLOUR.ink
    // Splice only once the set is complete; Close re-centres when it's alone.
    const spliceSlot = this.spliceButton.object.getParent()
    if (spliceSlot && spliceSlot.enabled !== full) {
      spliceSlot.enabled = full
      this.spliceActions.refreshChildren()
    }
  }

  private onBadgeTapped(): void {
    if (!this.active) return
    if (this.state === GrabState.Library) {
      this.closeLibrary(() => this.setState(GrabState.Idle))
    } else if ((this.state === GrabState.Idle || this.state === GrabState.Review) && this.savedCount() > 0) {
      this.targetSlot = null // opening the splice view cancels a pending re-catch
      this.openLibrary()
    }
  }

  private onCloseTapped(): void {
    if (this.state !== GrabState.Library) return
    this.playFeedback("press")
    this.closeLibrary(() => this.setState(GrabState.Idle))
  }

  private onTileTapped(slot: number): void {
    if (this.state !== GrabState.Library || slot >= this.slotCount) return
    this.playFeedback("press")
    this.closeLibrary(() => {
      this.targetSlot = slot
      this.setState(GrabState.Idle)
    })
  }

  private onCombine(): void {
    if (this.state !== GrabState.Library || this.savedCount() < this.slotCount) return
    const textures = this.library.slice(0, this.slotCount) as Texture[]
    print(`${TAG} Splice with ${textures.length} texture${textures.length === 1 ? "" : "s"}`)
    if (this.standalone()) {
      this.playSplice(textures)
      return
    }
    // AppController owns the splice: the view folds away and FlowHUD plays the show from the badge.
    this.roundCombined = true
    this.closeLibrary(() => {
      this.end()
      this.emit(this.pairReadyEvent, textures)
    })
  }

  /**
   * Standalone: no AppController, so SkinGrab hands the skin to `generator` itself (interim) and stages the parts of
   * the stage FlowHUD would otherwise show (the step tag, the brewing line, the splice moment). AppController clears
   * `generator` when it takes over.
   */
  private standalone(): boolean {
    return !!this.generator
  }

  /**
   * BEND, the splice moment: rims go magenta on the press; a frame later the mix is made while nothing moves (a few
   * hundred ms of CPU on Specs); the cards wind into each other and slam; a white flash, a magenta shockwave and a
   * short glitch; the hybrid pops under a magenta mono SPLICED and holds for the camera; then it flies into the
   * badge, the hunt ends, onPairReady fires and the hybrid goes to the generator.
   */
  private playSplice(textures: Texture[]): void {
    this.setState(GrabState.Animating)
    const epoch = this.epoch
    this.cards.forEach((card, i) => {
      showSpecimen(card.swatch, this.library[i], BR_COLOUR.magenta)
      card.tag.getSceneObject().enabled = false
    })
    this.spliceActions.getSceneObject().enabled = false
    this.spliceTitle.text = ""
    this.later(0, () => {
      if (epoch !== this.epoch) return
      const hybrid = this.mix(textures)
      this.slamCards(epoch, () => this.revealHybrid(epoch, hybrid, textures))
    })
  }

  /** The cards wind round the view's centre into each other, shrinking as they go (ease-in: a slam). */
  private slamCards(epoch: number, done: () => void): void {
    const centre = new vec3(0, CARD_Y, 0)
    const starts = this.cards.map((card) => card.layout.sub(centre))
    this.animate(0, SPLICE_SLAM, (k) => {
      if (epoch !== this.epoch) return
      const pull = k * k
      this.cards.forEach((card, i) => {
        const r = starts[i].length * (1 - pull)
        const angle = Math.atan2(starts[i].y, starts[i].x) + SPLICE_TURN * k
        const t = card.object.getTransform()
        t.setLocalPosition(centre.add(new vec3(Math.cos(angle) * r, Math.sin(angle) * r * 0.5, 0.05 * i)))
        t.setLocalRotation(quat.angleAxis(-0.25 * SPLICE_TURN * k * (i % 2 === 0 ? 1 : -1), vec3.forward()))
        t.setLocalScale(vec3.one().uniformScale(1 + (SPLICE_MEET_SCALE - 1) * pull))
      })
    }, () => {
      if (epoch === this.epoch) done()
    })
  }

  /** The meet: one card becomes the hybrid behind a white flash; shockwave, glitch, pop, SPLICED, hold, collect. */
  private revealHybrid(epoch: number, hybrid: Texture, textures: Texture[]): void {
    const card = this.cards[0]
    const t = card.object.getTransform()
    const centre = new vec3(0, CARD_Y, 0)
    this.cards.forEach((other, i) => {
      if (i > 0) other.object.enabled = false
    })
    t.setLocalPosition(centre)
    t.setLocalRotation(quat.quatIdentity())
    // Flash White for BR_MOTION.flash (≤ 150 ms), then the hybrid in its magenta rim.
    card.empty.getSceneObject().enabled = false
    card.swatch.useTexture = false
    card.swatch.backgroundColor = BR_COLOUR.white
    card.swatch.borderColor = BR_COLOUR.white
    if (this.spliceAudio) this.playOneShot(this.spliceAudio)
    else this.playFeedback("splice")
    this.later(BR_MOTION.flash, () => {
      if (epoch === this.epoch) showSpecimen(card.swatch, hybrid, BR_COLOUR.magenta)
    })
    this.sendShockwave(epoch)

    this.spliceTitle.font = BR_FONT.mono ?? this.spliceTitle.font
    this.spliceTitle.textFill.color = BR_COLOUR.magenta
    this.spliceTitle.text = "SPLICED"

    let frames = 0
    this.animate(0, BR_MOTION.bendPop, (k) => {
      if (epoch !== this.epoch) return
      // A few frames of glitch, then the back-out pop (to about 1.08, settling at 1).
      const glitch = frames < SPLICE_GLITCH_FRAMES ? (frames % 2 === 0 ? 1 : -1) * SPLICE_GLITCH_CM : 0
      frames++
      t.setLocalPosition(centre.add(new vec3(glitch, 0, 0)))
      t.setLocalScale(vec3.one().uniformScale(SPLICE_MEET_SCALE + (1 - SPLICE_MEET_SCALE) * backOut(k)))
    })

    this.later(SPLICE_HOLD, () => {
      if (epoch !== this.epoch) return
      this.collectHybrid(epoch, () => {
        this.playOneShot(this.landAudio)
        this.roundCombined = true
        this.end()
        this.emit(this.pairReadyEvent, textures)
        this.sendSkin(hybrid)
      })
    })
  }

  /** The magenta ring grows out of the meet and fades (a circle at a constant line width). */
  private sendShockwave(epoch: number): void {
    const ring = this.shockwave.getSceneObject().getParent()
    if (!ring) return
    ring.enabled = true
    const t = ring.getTransform()
    this.animate(0, SHOCKWAVE_SECONDS, (k) => {
      if (epoch !== this.epoch) return
      const scale = SPLICE_MEET_SCALE + (SHOCKWAVE_SCALE - SPLICE_MEET_SCALE) * (1 - Math.pow(1 - k, 3))
      t.setLocalScale(vec3.one().uniformScale(scale))
      this.shockwave.borderSize = SHOCKWAVE_LINE / scale
      const m = BR_COLOUR.magenta
      this.shockwave.borderColor = new vec4(m.x, m.y, m.z, (1 - k) * (1 - k))
    }, () => {
      ring.enabled = false
    })
  }

  /** The hybrid card flies into the badge (smoothstep, BR_MOTION.collectFly), shrinking to a badge slot. */
  private collectHybrid(epoch: number, done: () => void): void {
    const t = this.cards[0].object.getTransform()
    const view = this.spliceRoot.getTransform()
    const badge = this.badge.getTransform()
    const fromPos = t.getWorldPosition()
    const fromScale = t.getLocalScale().x
    const cardSide = this.cards[0].swatch.size.x
    const slotScale = (BADGE_SLOT * this.strip.getTransform().getWorldScale().x)
      / Math.max(1e-4, cardSide * view.getWorldScale().x)
    this.spliceTitle.text = ""
    this.animate(0, BR_MOTION.collectFly, (k) => {
      if (epoch !== this.epoch) return
      const ease = smooth01(k)
      t.setWorldPosition(vec3.lerp(fromPos, badge.getWorldPosition(), ease))
      t.setLocalScale(vec3.one().uniformScale(fromScale + (slotScale - fromScale) * ease))
    }, () => {
      if (epoch === this.epoch) done()
    })
  }

  /** The mixed skin (SkinMixer): the hybrid card shows it and the generator gets it. Texture 1 alone if it fails. */
  private mix(textures: Texture[]): Texture {
    let skin = textures[0]
    if (textures.length < 2) return skin
    try {
      const started = getRealTimeNanos()
      skin = combineSkins(textures[0], textures[1])
      print(`${TAG} Mixed in ${Math.round((getRealTimeNanos() - started) / 1e6)} ms`)
    } catch (error) {
      print(`${TAG} Mixing failed, sending texture 1 alone: ${String(error)}`)
    }
    return skin
  }

  /** Interim, until AppController: give the skin to the generator's model. */
  private sendSkin(skin: Texture): void {
    const generator = this.generator
    if (!generator) return
    try {
      generator.setSkin(skin)
    } catch (error) {
      print(`${TAG} Generator hand-off failed: ${String(error)}`)
    }
  }

  /** Mac-style maximise: the specimen cards grow out of their badge slots into the splice view. */
  private openLibrary(): void {
    if (!this.active) return
    this.setState(GrabState.Animating)
    this.resetSpliceView()
    this.spliceRoot.enabled = true
    this.spliceFollow.snap()
    this.spliceFollow.update(this.headPose())
    this.refreshSpecimens()

    this.animateSplice(true, () => this.setState(GrabState.Library))
  }

  /** Undoes a splice moment (or one cut short): every card back, upright, the buttons back, no ring. */
  private resetSpliceView(): void {
    for (const card of this.cards) {
      card.object.enabled = true
      card.object.getTransform().setLocalRotation(quat.quatIdentity())
      card.tag.getSceneObject().enabled = true
    }
    this.spliceActions.getSceneObject().enabled = true
    const ring = this.shockwave.getSceneObject().getParent()
    if (ring) ring.enabled = false
  }

  private closeLibrary(done: () => void): void {
    this.setState(GrabState.Animating)
    this.animateSplice(false, () => {
      this.spliceRoot.enabled = false
      done()
    })
  }

  /**
   * Card n flies between badge slot n (at the slot's size) and its place in the view; the title and buttons fold
   * into the badge. Julia's timing, from BR_MOTION: open over `open`, `stagger` apart, cubic.
   */
  private animateSplice(opening: boolean, done: () => void): void {
    const badge = this.badge.getTransform()
    const view = this.spliceRoot.getTransform()
    const objects = this.cards.map((card) => card.object).concat(this.spliceExtras)
    const layout = this.cards.map((card) => card.layout).concat(this.extrasLayout)
    const from = this.cards.map((_, i) => (this.badgeSlots[i]?.getSceneObject() ?? this.badge).getTransform())
      .concat(this.spliceExtras.map(() => badge))
    // A card starts exactly as big as its badge slot.
    const cardSide = this.cards.length > 0 ? this.cards[0].swatch.size.x : CARD_SIDE
    const slotFold = (BADGE_SLOT * this.strip.getTransform().getWorldScale().x)
      / Math.max(1e-4, cardSide * view.getWorldScale().x)
    const folded = this.cards.map(() => Math.max(0.05, Math.min(1, slotFold)))
      .concat(this.spliceExtras.map(() => TILE_FOLDED_SCALE))
    if (objects.length === 0) {
      done()
      return
    }
    let remaining = objects.length
    objects.forEach((obj, i) => {
      const t = obj.getTransform()
      const delay = (opening ? i : objects.length - 1 - i) * BR_MOTION.stagger
      const step = (k: number) => {
        const p = opening ? 1 - Math.pow(1 - k, 3) : k * k * k
        const a = opening ? p : 1 - p // 0 = in the badge, 1 = in the view
        const target = view.getWorldTransform().multiplyPoint(layout[i])
        t.setWorldPosition(vec3.lerp(from[i].getWorldPosition(), target, a))
        t.setLocalScale(vec3.one().uniformScale(folded[i] + (1 - folded[i]) * a))
      }
      // Start folded now, not a frame later: nothing pops up full size before its turn.
      step(0)
      this.animate(delay, BR_MOTION.open, step, () => {
        if (--remaining === 0) done()
      })
    })
  }

  // ---------------------------------------------------------------- state

  private setState(state: GrabState, updateHint: boolean = true): void {
    this.state = state
    if (state === GrabState.Idle) this.waitForRelease = true
    // Nothing to photograph: let the guided scan have the camera (the next pinch opens it again).
    if (state === GrabState.Idle || state === GrabState.Library || state === GrabState.Animating) this.stopSession()

    const reviewing = state === GrabState.Review
    if (this.reviewRow) this.reviewRow.enabled = this.active && reviewing
    if (state !== GrabState.Saving) this.cardObject.enabled = false
    this.strokeVisual.sceneObject.enabled = this.active && (state === GrabState.Drawing || state === GrabState.Settling
      || state === GrabState.Shutter || reviewing || state === GrabState.Saving)
    if (state === GrabState.Drawing) {
      this.strokeVisual.mainPass.baseTex = this.inkTexture
      this.strokeVisual.mainPass.baseColor = new vec4(1, 1, 1, 1)
    }
    if (state === GrabState.Idle) this.hideFill()
    this.quickGrab.object.enabled = this.active && this.quickGrabAllowed && state === GrabState.Idle && this.canCapture()
    // The step tag is standalone only (FlowHUD shows it with AppController) and steps aside for the splice view.
    this.stepTag.getSceneObject().enabled = this.active && this.standalone()
      && state !== GrabState.Library && state !== GrabState.Animating
    if (state === GrabState.Idle || state === GrabState.Library) this.refreshSpecimens()

    if (!updateHint) return
    switch (state) {
      case GrabState.Idle:
        this.setHint(this.idleLine())
        break
      case GrabState.Settling:
        this.setHint(BR_COPY.lowerHand)
        break
      default:
        // Saving: the flying card says it. The splice view has its own title.
        this.setHint("")
    }
  }

  /** The strip's line while nothing is happening: what to catch next, or what to do with a full set. */
  private idleLine(): string {
    if (this.targetSlot !== null) return BR_COPY.recatch
    const count = this.savedCount()
    const left = this.slotCount - count
    if (left <= 0) return BR_COPY.spliceReady
    return left === 1 && count > 0 ? BR_COPY.catch2 : BR_COPY.catch1
  }

  private setHint(text: string): void {
    if (this.hintText) this.hintText.text = text
  }

  private emit<T>(event: Event<T>, value: T): void {
    try {
      event.invoke(value)
    } catch (error) {
      print(`${TAG} A listener failed: ${String(error)}`)
    }
  }

  private cam(): Camera {
    return this.camera ?? WorldCameraFinder.getInstance().getComponent()
  }

  // ---------------------------------------------------------------- animation

  private animate(delay: number, duration: number, step: (k: number) => void, done?: () => void): void {
    this.tweens.push({elapsed: 0, delay, duration, step, done})
  }

  /** Runs `callback` after `seconds` (0 = next frame) on the tween clock, so end() and clear() cancel it. */
  private later(seconds: number, callback: () => void): void {
    this.animate(seconds, 1e-3, () => {}, callback)
  }

  /** The strip grows in where it will sit (ease-out cubic over BR_MOTION.open): nothing pops into mid-air. */
  private growStrip(): void {
    const t = this.strip.getTransform()
    const step = (k: number) => {
      const grow = STRIP_GROW_FROM + (1 - STRIP_GROW_FROM) * (1 - Math.pow(1 - k, 3))
      t.setLocalScale(vec3.one().uniformScale(this.stripScale * grow))
    }
    step(0)
    this.animate(0, BR_MOTION.open, step)
  }

  private updateTweens(frameDt: number): void {
    if (this.tweens.length === 0) return
    // A CPU hitch (the splice's mix) must not skip a beat: the tween clock advances at most MAX_TWEEN_STEP a frame.
    const dt = Math.min(frameDt, MAX_TWEEN_STEP)
    const finished: Tween[] = []
    for (const tw of this.tweens) {
      tw.elapsed += dt
      const k = Math.max(0, Math.min(1, (tw.elapsed - tw.delay) / tw.duration))
      tw.step(k)
      if (k >= 1) finished.push(tw)
    }
    this.tweens = this.tweens.filter((tw) => finished.indexOf(tw) < 0)
    for (const tw of finished) tw.done?.()
  }

  // ---------------------------------------------------------------- camera

  /**
   * World points to 0–1 still uv (top-left origin) as seen from head pose `pose`. On Specs through the colour camera's
   * calibration (RightCameraAim: it sits 7.1 cm right of centre); in Preview, or without a calibration, through the
   * Lens camera as if it stood at `pose`. Undefined for a point behind the camera.
   */
  private project(points: vec3[], pose: mat4): (vec2 | undefined)[] {
    if (this.aim) {
      const uv = this.aim.toStillUv(points, pose)
      if (uv) return uv
      if (!this.warnedUncalibrated) {
        this.warnedUncalibrated = true
        print(`${TAG} No colour camera calibration: projecting through the Lens camera (cuts may sit off to one side)`)
      }
    }
    const camera = this.cam()
    const toCam = pose.inverse()
    const camWorld = camera.getTransform().getWorldTransform()
    return points.map((point) => {
      const local = toCam.multiplyPoint(point)
      if (local.z > -1) return undefined
      const uv = camera.worldSpaceToScreenSpace(camWorld.multiplyPoint(local))
      return Number.isFinite(uv.x) && Number.isFinite(uv.y) ? uv : undefined
    })
  }

  /**
   * Specs: the camera crops the square itself (a per-shot crop, scaled to the session's outputSize² still), so only
   * outputSize² pixels come back to the CPU. The camera is released as soon as they're read.
   */
  private async captureSquare(square: Square, size: vec2): Promise<ShotResult> {
    const session = this.session
    if (!session) return {hint: BR_COPY.catchMissed}
    const serial = this.strokeSerial
    const epoch = this.epoch
    const stale = () => serial !== this.strokeSerial || epoch !== this.epoch
    try {
      if (this.inFlight) {
        // The warm-up shot hasn't landed (the shutter gave up waiting for it): only one capture at a time.
        // Null: timed out or interrupted. False (the warm-up shot itself failed) still lets the real one try.
        const landed = await this.withTimeout(this.inFlight, WARMUP_TIMEOUT)
        if (stale()) return null
        if (landed === null || this.session !== session) throw new Error("the camera didn't warm up")
        // Time has passed since the click: aim with where the head is now.
        this.freezeShot()
        const again = this.cutSquare(size)
        if (!again) return {hint: BR_COPY.catchFail}
        square = again
        print(`${TAG} Waited ${Math.round((getTime() - this.shutterTime) * 1000)} ms for the camera, re-aimed`)
      }
      const {cx, cy, half} = square
      const overrides = new CameraModule.StreamConfigOverrides()
      overrides.crop = Rect.create(
        ((cx - half) / size.x) * 2 - 1,
        ((cx + half) / size.x) * 2 - 1,
        1 - ((cy + half) / size.y) * 2,
        1 - ((cy - half) / size.y) * 2
      )
      const shot = session.capture(overrides)
      this.track(session, shot)
      const frame = await this.withTimeout(shot, CAPTURE_TIMEOUT)
      if (stale()) return null
      if (!frame) throw new Error(`no frame within ${CAPTURE_TIMEOUT} s`)
      if (!frame.texture) throw new Error("the frame has no image")
      print(`${TAG} Square ${Math.round(half * 2)}px at (${Math.round(cx)}, ${Math.round(cy)}) in ${size.x}x${size.y}`
        + ` -> still ${frame.width}x${frame.height}, ${Math.round((getTime() - this.shutterTime) * 1000)} ms after the click`)
      // Read back outside the camera's callback (createFromTexture throws inside it).
      await this.waitFrames(1)
      if (stale()) return null
      const texture = this.readBack(frame.texture)
      return {swatch: {texture, u: cx / size.x, v: cy / size.y, halfU: half / size.x}}
    } catch (error) {
      print(`${TAG} Still capture failed: ${String(error)}`)
      return {hint: BR_COPY.catchMissed}
    } finally {
      if (this.session === session) this.stopSession()
    }
  }

  /** Preview: the square is cut from the test skin (or the simulated feed) with the Screen Crop Texture. */
  private async cutPreview(still: Texture, square: Square, size: vec2): Promise<ShotResult> {
    const serial = this.strokeSerial
    const epoch = this.epoch
    const {cx, cy, half} = square
    print(`${TAG} Square ${Math.round(half * 2)}px at (${Math.round(cx)}, ${Math.round(cy)}) in ${size.x}x${size.y} (Preview)`)
    this.cropProvider.inputTexture = still
    this.cropProvider.cropRect = Rect.create(
      ((cx - half) / size.x) * 2 - 1,
      ((cx + half) / size.x) * 2 - 1,
      1 - ((cy + half) / size.y) * 2,
      1 - ((cy - half) / size.y) * 2
    )
    await this.waitFrames(CROP_SETTLE_FRAMES)
    if (serial !== this.strokeSerial || epoch !== this.epoch) return null
    return {swatch: {texture: this.readBack(this.cropTexture), u: cx / size.x, v: cy / size.y, halfU: half / size.x}}
  }

  /** A CPU-readable outputSize² copy; the GPU texture itself if it can't be read back. */
  private readBack(source: Texture): Texture {
    const size = Math.max(8, Math.round(this.outputSize))
    try {
      return resampleToSquare(source, size)
    } catch (error) {
      print(`${TAG} Could not read pixels (${error}), keeping a GPU copy instead`)
      return source.copyFrame()
    }
  }

  /** Preview: test skin n for slot n, else a frame of the simulated camera feed. */
  private previewStill(slot: number): Texture | null {
    const skins = (this.testSkins ?? []).filter((skin) => !!skin)
    if (skins.length > 0) return skins[Math.max(0, slot) % skins.length]
    return this.liveCameraTexture ? this.liveCameraTexture.copyFrame() : null
  }

  /** Preview only (a live stream costs power on Specs): the simulated camera feed, when there are no test skins. */
  private startPreviewCamera(): void {
    if (this.liveCameraTexture || (this.testSkins ?? []).some((skin) => !!skin)) return
    try {
      const request = CameraModule.createCameraRequest()
      request.cameraId = CameraModule.CameraId.Default_Color
      request.imageSmallerDimension = this.viewfinderResolution
      this.liveCameraTexture = this.cameraModule.requestCamera(request)
    } catch (error) {
      print(`${TAG} No simulated camera in Preview: ${String(error)}`)
    }
  }

  /** The still stream: an RGB camera that isn't facing the wearer, JPEG stills first (as the scan uses), largest. */
  private findStillStream(): CameraModule.StreamInfo | null {
    if (this.stillStream) return this.stillStream
    try {
      const streams = this.cameraModule.getCameras()
        .filter((c) => c.type === CameraModule.CameraType.Rgb && c.facing !== CameraModule.CameraFacing.User)
        .flatMap((c) => c.getStreams())
        .filter((s) => s.operation === CameraModule.Operation.Capture)
      const jpeg = (s: CameraModule.StreamInfo) => (s.imageFormat === CameraModule.ImageFormat.Jpeg ? 1 : 0)
      streams.sort((a, b) => jpeg(b) - jpeg(a) || b.width * b.height - a.width * a.height)
      this.stillStream = streams[0] ?? null
    } catch (error) {
      print(`${TAG} Could not list the cameras: ${String(error)}`)
    }
    return this.stillStream
  }

  private prepareAim(): void {
    if (this.aim) return
    const stream = this.findStillStream()
    if (!stream) return
    this.aim = RightCameraAim.forStream(stream)
    print(`${TAG} Camera ${this.aim.describe()}`)
  }

  /**
   * Starts the still session if it isn't running (pinch-down, Quick Grab, the shutter). Only one capture session can
   * run per Lens: a refusal is logged, shown by the caller, and not retried for a second unless `force`d. Off in
   * Preview (no still camera).
   */
  private ensureSession(force: boolean = false): boolean {
    if (this.session) return true
    if (this.editor || this.disposed || !this.active) return false
    const now = getTime()
    if (!force && now < this.nextSessionAttempt) return false
    const stream = this.findStillStream()
    if (!stream) {
      print(`${TAG} No still-capture stream on this device`)
      this.cameraRefused = false
      this.nextSessionAttempt = now + SESSION_RETRY_SECONDS
      return false
    }
    this.prepareAim()
    try {
      // Square stills at the saved size: each shot crops its square out of the full image and the camera scales it.
      // The default crop (the centred square) is only used by the warm-up shot.
      const side = Math.max(8, Math.floor(Math.min(this.outputSize, stream.width, stream.height) / 2) * 2)
      const config = new CameraModule.StreamConfig()
      config.stream = stream
      config.outputWidth = side
      config.outputHeight = side
      config.crop = stream.width >= stream.height
        ? Rect.create(-stream.height / stream.width, stream.height / stream.width, -1, 1)
        : Rect.create(-1, 1, -stream.width / stream.height, stream.width / stream.height)
      const session = this.cameraModule.createCaptureSession()
      const result = session.start(config)
      if (result !== CameraModule.Result.Success) {
        const busy = result === CameraModule.Result.ErrorGeneric
        print(`${TAG} Camera refused: CaptureSession.start returned ${result}`
          + (busy ? " (ErrorGeneric: another capture session, e.g. the guided scan's, probably still holds the camera)" : ""))
        this.cameraRefused = busy
        this.nextSessionAttempt = now + SESSION_RETRY_SECONDS
        return false
      }
      session.onStatusChanged.add((status) => {
        if (this.session !== session) return
        if (status === CameraModule.StreamStatus.Disconnected) {
          // Idle sessions end after 60 s without a capture: the next stroke starts a new one.
          this.session = null
          this.inFlight = null
          this.abortCapture?.()
          print(`${TAG} Camera session disconnected: a new one starts with the next loop`)
        } else if (status === CameraModule.StreamStatus.Interrupted) {
          // A capture in flight may be lost (it would only reject ~30 s later): give it up now.
          print(`${TAG} Camera interrupted${this.abortCapture ? ": dropping the shot in flight" : ""}`)
          this.abortCapture?.()
        }
      })
      this.session = session
      this.warm = false
      this.cameraRefused = false
      print(`${TAG} Still camera open: ${side}x${side} squares cut from ${stream.width}x${stream.height}`)
      // The first capture of a session pays the pipeline warm-up (up to 0.9 s). A throwaway shot now, while the
      // wearer draws, keeps the real shutter on the click. Its frame is never read.
      this.track(session, session.capture())
      return true
    } catch (error) {
      print(`${TAG} Could not start the still camera: ${String(error)}`)
      this.cameraRefused = false
      this.nextSessionAttempt = now + SESSION_RETRY_SECONDS
      return false
    }
  }

  /** Device: a session is open and its warm-up shot has landed. Preview is always ready. */
  private cameraReady(): boolean {
    return this.editor || (!!this.session && this.warm && !this.inFlight)
  }

  /** Remembers a capture as the one in flight; once it lands (or fails) the session counts as warm. */
  private track(session: CameraModule.CaptureSession, shot: Promise<CameraModule.Frame>): void {
    const done = shot.then(() => true, () => false)
    this.inFlight = done
    void done.then(() => {
      if (this.inFlight === done) this.inFlight = null
      if (this.session === session) this.warm = true
    })
  }

  private stopSession(): void {
    const session = this.session
    this.session = null
    this.inFlight = null
    this.warm = false
    if (!session) return
    try {
      session.stop()
      print(`${TAG} Camera released`)
    } catch (error) {
      print(`${TAG} Camera stop failed: ${String(error)}`)
    }
  }

  /**
   * `promise`'s value, or null if it fails, takes longer than `seconds`, or the camera is interrupted meanwhile
   * (abortCapture).
   */
  private withTimeout<T>(promise: Promise<T>, seconds: number): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      let settled = false
      const finish = (value: T | null) => {
        if (settled) return
        settled = true
        if (this.abortCapture === abort) this.abortCapture = null
        resolve(value)
      }
      const abort = () => finish(null)
      this.abortCapture = abort
      this.after(seconds, abort)
      promise.then(finish, (error) => {
        print(`${TAG} Capture rejected: ${String(error)}`)
        finish(null)
      })
    })
  }

  // ---------------------------------------------------------------- depth

  /** Device: depth hit tests for the surface behind each loop. Sessions share the depth data, so this adds no cost. */
  private startDepth(): void {
    if (this.depthSession || this.editor) return
    try {
      const worldQuery = require("LensStudio:WorldQueryModule") as WorldQueryModule
      const session = worldQuery.createHitTestSession()
      session.start()
      this.depthSession = session
    } catch (error) {
      print(`${TAG} Depth unavailable, cuts use the loop's own depth: ${String(error)}`)
    }
  }

  private stopDepth(): void {
    const session = this.depthSession
    this.depthSession = null
    try {
      session?.stop()
    } catch (error) {
      print(`${TAG} Depth stop failed: ${String(error)}`)
    }
  }

  /**
   * Finds the surface behind the loop (a small fan of depth rays through its middle, from the eyes) and pushes the
   * loop out onto it along the eye rays. The camera sits 7.1 cm right of the eyes, so projecting the loop at hand depth
   * would cut a patch beside the circled one: about 7.1 × (surface / loop − 1) cm, 28 cm on a wall 2 m away.
   */
  private probeSurface(): void {
    const session = this.depthSession
    const n = this.points.length
    if (!session || n < 3) return
    const eye = this.cam().getTransform().getWorldPosition()
    let centre = vec3.zero()
    for (const p of this.points) centre = centre.add(p)
    centre = centre.uniformScale(1 / n)
    const toCentre = centre.sub(eye)
    if (toCentre.length < 1) return
    const forward = toCentre.normalize()
    const loopDepth = this.points.reduce((sum, p) => sum + p.sub(eye).dot(forward), 0) / n
    const radius = this.points.reduce((sum, p) => sum + p.distance(centre), 0) / n
    // Rays fan out to 40% of the loop's radius: through its middle, clear of the rim the hand let go at.
    const spread = Math.max(0.005, Math.min(0.25, (0.4 * radius) / Math.max(1, loopDepth)))
    const serial = this.strokeSerial
    this.depthPending = true
    measureDepth(session, eye, forward, spread, (seconds, callback) => this.after(seconds, callback)).then((depth) => {
      if (serial !== this.strokeSerial) return
      this.depthPending = false
      if (!depth) {
        print(`${TAG} No depth behind the loop: cutting at the loop itself`)
        return
      }
      if (depth.distance < loopDepth + SURFACE_MIN_GAP) {
        print(`${TAG} Surface at the loop (${Math.round(depth.distance)} cm): cutting at the loop itself`)
        return
      }
      this.targetPoints = this.points.map((p) => {
        const ray = p.sub(eye)
        const along = ray.dot(forward)
        return along > 1 ? eye.add(ray.uniformScale(depth.distance / along)) : p
      })
      print(`${TAG} Surface ${Math.round(depth.distance)} cm away behind a ${Math.round(loopDepth)} cm loop`
        + ` (${depth.hits}/${depth.rays} rays): cutting there`)
    }, (error) => {
      if (serial === this.strokeSerial) this.depthPending = false
      print(`${TAG} Depth probe failed: ${String(error)}`)
    })
  }

  // ---------------------------------------------------------------- timing

  private after(seconds: number, callback: () => void): void {
    const timer = this.createEvent("DelayedCallbackEvent")
    timer.bind(() => {
      this.removeEvent(timer)
      if (!this.disposed) callback()
    })
    timer.reset(seconds)
  }

  private wait(seconds: number): Promise<void> {
    return new Promise((resolve) => this.after(seconds, resolve))
  }

  private waitFrames(count: number): Promise<void> {
    return new Promise((resolve) => {
      let remaining = count
      const ev = this.createEvent("UpdateEvent")
      ev.bind(() => {
        remaining--
        if (remaining <= 0) {
          this.removeEvent(ev)
          resolve()
        }
      })
    })
  }
}

// ---------------------------------------------------------------- helpers

function smooth01(t: number): number {
  return t * t * (3 - 2 * t)
}

/** Back-out ease (BEND): overshoots past 1 and settles there. 0 -> 0, 1 -> 1. */
function backOut(t: number): number {
  const c = SPLICE_POP_BACK
  const x = t - 1
  return 1 + (c + 1) * x * x * x + c * x * x
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function catmullRom(p0: vec3, p1: vec3, p2: vec3, p3: vec3, t: number): vec3 {
  const t2 = t * t
  const t3 = t2 * t
  return p1
    .uniformScale(2)
    .add(p2.sub(p0).uniformScale(t))
    .add(p0.uniformScale(2).sub(p1.uniformScale(5)).add(p2.uniformScale(4)).sub(p3).uniformScale(t2))
    .add(p1.uniformScale(3).sub(p0).sub(p2.uniformScale(3)).add(p3).uniformScale(t3))
    .uniformScale(0.5)
}

/**
 * Cross-section of the ink line (u = 0..1 across the ribbon): Julia's ribbon in the READ colours. An Ice Core centre
 * that reads as a slight emission glow, shading to Capture Ice at the core's rim, a translucent Ice border around it,
 * and a soft falloff at the very edge. `white`: the flash version, burnt to Flash White with a brighter border.
 */
function createInkTexture(white: boolean): Texture {
  const W = 64
  const H = 2
  const core = 1 / INK_RIBBON_SCALE // the ink itself, as a fraction of the half-width
  const hot = BR_COLOUR.iceCore
  const ice = BR_COLOUR.ice
  const flashRim = mix(BR_COLOUR.iceCore, BR_COLOUR.white, 0.5)
  const data = new Uint8Array(W * H * 4)
  for (let x = 0; x < W; x++) {
    const t = Math.abs(((x + 0.5) / W) * 2 - 1) // 0 at the centre, 1 at the edge
    let colour: vec4
    let a: number
    if (t < core) {
      // Glowing core: Ice Core in the middle, Capture Ice at its rim.
      colour = white ? BR_COLOUR.white : mix(hot, ice, smooth01(t / core))
      a = 1
    } else {
      // Translucent border, then a soft glow fading to nothing.
      const k = (t - core) / (1 - core)
      colour = white ? flashRim : ice
      a = k < 0.55 ? 0.34 - 0.08 * (k / 0.55) : 0.26 * Math.pow(1 - smooth01((k - 0.55) / 0.45), 1.5)
      if (white) a = Math.min(1, a * 1.6)
    }
    const r = colour.x
    const g = colour.y
    const b = colour.z
    for (let y = 0; y < H; y++) {
      const i = (y * W + x) * 4
      data[i] = r * 255
      data[i + 1] = g * 255
      data[i + 2] = b * 255
      data[i + 3] = a * 255
    }
  }
  const tex = ProceduralTextureProvider.createWithFormat(W, H, TextureFormat.RGBA8Unorm)
  ;(tex.control as ProceduralTextureProvider).setPixels(0, 0, W, H, data)
  return tex
}

/** The flash fill's falloff (u = 0.5 at the loop's middle, 0 at the ink): white, softer towards the edge. */
function createFillTexture(): Texture {
  const W = 64
  const H = 2
  const data = new Uint8Array(W * H * 4)
  for (let x = 0; x < W; x++) {
    const t = Math.abs(((x + 0.5) / W) * 2 - 1)
    const a = 0.9 - 0.5 * t * t
    for (let y = 0; y < H; y++) {
      const i = (y * W + x) * 4
      data[i] = 255
      data[i + 1] = 255
      data[i + 2] = 255
      data[i + 3] = a * 255
    }
  }
  const tex = ProceduralTextureProvider.createWithFormat(W, H, TextureFormat.RGBA8Unorm)
  ;(tex.control as ProceduralTextureProvider).setPixels(0, 0, W, H, data)
  return tex
}

function mix(a: vec4, b: vec4, t: number): vec4 {
  return new vec4(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, a.w + (b.w - a.w) * t)
}

/** A Glass outline: invisible in the headset, it steadies text in the capture video (as the dosimeter's). */
function outlined(text: Text): Text {
  text.outlineSettings.enabled = true
  text.outlineSettings.size = 0.12
  text.outlineSettings.fill.color = BR_COLOUR.glass
  return text
}

/** An invisible UIKit button (Ghost: a soft halo on hover) that makes a badge or a card tappable. */
function ghostButton(parent: SceneObject, name: string, size: vec2, onPress: () => void): Button {
  const button = child(name, parent).createComponent(Button.getTypeName()) as Button
  button.setVariant({theme: "System3", shape: "Rectangle", style: "Ghost"})
  button.size = new vec3(size.x, size.y, 1)
  button.renderOrder = BR_RENDER_ORDER.button
  button.initialize()
  button.onTriggerUp.add(onPress)
  return button
}

/** A specimen square: 12 % rounded, hairline rim, empty until showSpecimen gives it a swatch. */
function specimenSquare(parent: SceneObject, name: string, side: number, position: vec3): RoundedRectangle {
  const object = child(name, parent)
  object.getTransform().setLocalPosition(position)
  const rect = object.createComponent(RoundedRectangle.getTypeName()) as RoundedRectangle
  rect.size = new vec2(side, side)
  rect.cornerRadius = side * CORNER
  rect.blendMode = RoundedRectBlendMode.Normal
  rect.backgroundColor = CLEAR
  rect.border = true
  rect.borderSize = HAIRLINE
  rect.borderColor = BR_COLOUR.fog
  rect.renderOrder = ORDER_SWATCH
  rect.initialize()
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
    rect.backgroundColor = CLEAR
  }
  rect.borderColor = rim
}

function pointInPolygon(x: number, y: number, poly: Pixel[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** Whether segment a-b crosses any edge of `poly`. */
function segmentCrossesPolygon(a: Pixel, b: Pixel, poly: Pixel[]): boolean {
  const side = (p: Pixel, q: Pixel, r: Pixel) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const c = poly[j]
    const d = poly[i]
    if (side(a, b, c) > 0 !== side(a, b, d) > 0 && side(c, d, a) > 0 !== side(c, d, b) > 0) return true
  }
  return false
}

function distanceToEdges(x: number, y: number, poly: Pixel[]): number {
  let best = Infinity
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]
    const b = poly[i]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0
    const ex = a.x + t * dx - x
    const ey = a.y + t * dy - y
    best = Math.min(best, ex * ex + ey * ey)
  }
  return Math.sqrt(best)
}

/**
 * Largest axis-aligned square inside a free-drawn polygon (approximate): find the point deepest inside the shape
 * (coarse grid, then a finer one around the best cell), then grow a square around it until a side touches the outline.
 */
function largestSquareInside(poly: Pixel[]): {cx: number; cy: number; half: number} | null {
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity
  for (const p of poly) {
    xMin = Math.min(xMin, p.x)
    xMax = Math.max(xMax, p.x)
    yMin = Math.min(yMin, p.y)
    yMax = Math.max(yMax, p.y)
  }
  let best: {x: number; y: number; d: number} | null = null
  const search = (x0: number, x1: number, y0: number, y1: number, steps: number) => {
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const x = x0 + ((x1 - x0) * i) / steps
        const y = y0 + ((y1 - y0) * j) / steps
        if (!pointInPolygon(x, y, poly)) continue
        const d = distanceToEdges(x, y, poly)
        if (!best || d > best.d) best = {x, y, d}
      }
    }
  }
  search(xMin, xMax, yMin, yMax, 24)
  if (!best) return null
  const cellX = (xMax - xMin) / 24
  const cellY = (yMax - yMin) / 24
  search(best.x - cellX, best.x + cellX, best.y - cellY, best.y + cellY, 10)

  const {x: cx, y: cy} = best
  const fits = (h: number) => {
    const n = 8
    for (let k = 0; k <= n; k++) {
      const s = -h + (2 * h * k) / n
      if (
        !pointInPolygon(cx + s, cy - h, poly) ||
        !pointInPolygon(cx + s, cy + h, poly) ||
        !pointInPolygon(cx - h, cy + s, poly) ||
        !pointInPolygon(cx + h, cy + s, poly)
      )
        return false
    }
    return true
  }
  let half = best.d / Math.SQRT2
  const step = Math.max(best.d * 0.02, 0.5)
  while (fits(half + step) && half < best.d) half += step
  return {cx, cy, half}
}

/**
 * Reads a (GPU) texture back as size x size pixels: box-filtered when shrinking, bilinear when the source is smaller
 * (a small loop's square), so an enlarged swatch is soft rather than blocky.
 */
function resampleToSquare(source: Texture, size: number): Texture {
  const readable = ProceduralTextureProvider.createFromTexture(source)
  const w = readable.getWidth()
  const h = readable.getHeight()
  const src = new Uint8Array(w * h * 4)
  ;(readable.control as ProceduralTextureProvider).getPixels(0, 0, w, h, src)

  const out = new Uint8Array(size * size * 4)
  const sx = w / size
  const sy = h / size
  if (sx < 1 || sy < 1) {
    for (let y = 0; y < size; y++) {
      const fy = Math.max(0, Math.min(h - 1, (y + 0.5) * sy - 0.5))
      const y0 = Math.floor(fy)
      const y1 = Math.min(h - 1, y0 + 1)
      const ay = fy - y0
      for (let x = 0; x < size; x++) {
        const fx = Math.max(0, Math.min(w - 1, (x + 0.5) * sx - 0.5))
        const x0 = Math.floor(fx)
        const x1 = Math.min(w - 1, x0 + 1)
        const ax = fx - x0
        const i00 = (y0 * w + x0) * 4
        const i10 = (y0 * w + x1) * 4
        const i01 = (y1 * w + x0) * 4
        const i11 = (y1 * w + x1) * 4
        const o = (y * size + x) * 4
        for (let c = 0; c < 4; c++) {
          const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * ax
          const bottom = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * ax
          out[o + c] = top + (bottom - top) * ay
        }
      }
    }
    const result = ProceduralTextureProvider.createWithFormat(size, size, TextureFormat.RGBA8Unorm)
    ;(result.control as ProceduralTextureProvider).setPixels(0, 0, size, size, out)
    return result
  }
  const taps = Math.max(1, Math.min(4, Math.floor(Math.min(sx, sy))))
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let ty = 0; ty < taps; ty++) {
        for (let tx = 0; tx < taps; tx++) {
          const px = Math.min(w - 1, Math.floor((x + (tx + 0.5) / taps) * sx))
          const py = Math.min(h - 1, Math.floor((y + (ty + 0.5) / taps) * sy))
          const i = (py * w + px) * 4
          r += src[i]
          g += src[i + 1]
          b += src[i + 2]
          a += src[i + 3]
        }
      }
      const n = taps * taps
      const o = (y * size + x) * 4
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
      out[o + 3] = a / n
    }
  }
  const result = ProceduralTextureProvider.createWithFormat(size, size, TextureFormat.RGBA8Unorm)
  ;(result.control as ProceduralTextureProvider).setPixels(0, 0, size, size, out)
  return result
}
