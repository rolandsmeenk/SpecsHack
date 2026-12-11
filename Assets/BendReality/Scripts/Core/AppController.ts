import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
import {AppStage, Asset, CapturedView, PayoffModule, PortalModule, WallHit} from "./BendRealityTypes"
import {DirectorPanel, DirectorTarget} from "./DirectorPanel"
import {
  AssembledSkin,
  assembleSkin,
  makeTile,
  makeTiles,
  nameTexture,
  pairTiles,
  SkinTile,
  SkinTiles,
  wrapModel
} from "./SkinAssembly"
import {FlowHUD} from "../UI/FlowHUD"
import {CompassIntro} from "../../Intro/CompassIntro"
import {PortalLite} from "../Portal/PortalLite"
import {Emerge} from "../Portal/Emerge"
import {TilePayoff} from "../Payoff/TilePayoff"
import {warmSkin} from "../Payoff/PayoffKit"
import {combineSkins, getLastMix} from "../SkinCapture/SkinMixer"
import {LoadedShape, MeshyUploadTest, SubmittedPhotos} from "../Generation/MeshyUploadTest"
import {SkinGrab} from "../SkinCapture/SkinGrab"
import {GuidedObjectScan} from "../Capture/GuidedObjectScan"
import {GeigerCounter} from "../Hunt/GeigerCounter"
import {GeigerTarget} from "../Hunt/GeigerTarget"
import {BR_COPY, brHeadPose} from "../UI/BRTheme"
import {AtomRumbleController} from "../../../SpecsBleTest/Scripts/AtomRumbleController"
import {PortalRevealEffects} from "../Haptics/PortalRevealEffects"
import {PlaceholderSound} from "../Sound/PlaceholderSound"
import {MusicBed} from "../Sound/MusicBed"

/**
 * AppController: the one place the game loop lives.
 *
 * Title → Intro → ScanShape → Catch → Splice → (Brewing) → Signal → Hunt → Portal → Emerge → Payoff → Caught → Again.
 * Only this script changes the stage. Every module is driven through its public API; every Director button lands on
 * the same entry points the flow uses (Docs: INTEGRATION.md §10, components/06_UI_UX.md, DAY2_PLAN.md). Logs exactly
 * one `[BR] <from> → <to>: <why>` line per hand-off, plus a few `[BR]` info lines (shape loaded, join, failures).
 *
 * Shapes: the generator (MeshyUploadTest in controlled mode) forwards the scan's photos and hands every loaded shape
 * over enabled; it's measured into a base-centred wrapper under BR_ModelRoot and disabled at once. Skin: the hybrid is
 * made under the splice show's white flash, the two seamless tiles during its still hold, and the join puts the tiles
 * on the shape with SkinLayers (falling back to the static hybrid on TriplanarSkinPreview).
 *
 * Scene: put BR_AppController directly under InteractionKit, above BR_GuidedScan, so this OnStart runs before the
 * modules'. Every input is optional: missing modules are found in the scene or created at runtime.
 */

/** What the Error card is about: the shape (brew) or the textures. */
export type ErrorCause = "brew" | "textures"

// TODO(BRTheme): move to BR_COPY (wallSet, noWall).
const APP_COPY = {
  wallSet: "Wall set.",
  noWall: "No wall. Look at it, step closer.",
}

/** Seconds before a splice show that never finished is ended for it. */
const SPLICE_WATCHDOG_S = 6
/** Seconds before a portal that never called done(anchor) is replaced by a plain anchor. */
const PORTAL_WATCHDOG_S = 4
/** A portal that plays the emergence itself gets this long before the payoff. */
const EMERGING_PORTAL_S = 2
/** Delay between the signal and the Director's "Open rift here" (the Geiger must be in its alarm state). */
const OPEN_HERE_DELAY_S = 0.1
/** If the Geiger hasn't arrived this long after "Open rift here", the rift opens on a pretend wall ahead. */
const OPEN_HERE_WATCHDOG_S = 4
/** After join, the payoff skins are lighting-evened at these delays (A, then B): early in Signal, not at the reveal. */
const WARM_A_S = 0.4
const WARM_B_S = 0.8
/** Pin seed with nothing mixed yet. */
const DEFAULT_PINNED_SEED = 1105
/** Side of the spliced hybrid (px). Drop to 256 if `[SkinMixer]` logs more than SLOW_MIX_MS on Specs. */
const MIX_SIZE = 512
const SLOW_MIX_MS = 300
/** Fallback rift when there is no Geiger (or it never arrives): a pretend wall this far ahead, this far below the eyes. */
const FALLBACK_WALL_CM = 150
const FALLBACK_WALL_DROP_CM = 25
/** Size assumed for a shape that couldn't be measured (cm). */
const UNMEASURED_SIZE_CM = 35
/** Spares bigger than this (px, either side) are skipped: every spare splice copies them to the CPU three times. */
const MAX_SPARE_PX = 2048

type ShapeSourceName = LoadedShape["source"]

/**
 * What a payoff slot may offer beyond play/stop: PayoffDeck does (one effect per round). Duck-typed, never imported:
 * a slot without these is played as a single effect.
 */
interface PayoffDeckLike {
  /** Name of the effect the next play() starts with. */
  current?: () => string
  /** Director: move to the next effect; returns its name. */
  next?: () => string
  /** A new round: move to the next effect (unless pinned). */
  advance?: () => void
}

/** A shape that has loaded but isn't skinned yet: disabled, waiting for the join (or the next round). */
interface PendingShape {
  wrapper: SceneObject
  sizeCm: vec3
  generationId: string
  source: ShapeSourceName
}

@component
export class AppController extends BaseScriptComponent implements DirectorTarget {
  @input
  @allowUndefined
  @hint("BR_TripoTestPanel → MeshyUploadTest. Empty = the first one in the scene. Never disabled: its polling runs on its events")
  generator: MeshyUploadTest

  @input
  @allowUndefined
  @hint("BR_SkinGrab → SkinGrab. Empty = the first one in the scene. Clear its own 'generator' input")
  skinGrab: SkinGrab

  @input
  @allowUndefined
  @hint("BR_Geiger → GeigerCounter. Empty = the first one in the scene. Never disabled")
  geiger: GeigerCounter

  @input
  @allowUndefined
  @hint("Atom Rumble controller for direction cues during the hunt")
  atomRumble?: AtomRumbleController

  @input
  @hint("Hunt sound: Roland's heartbeat (the Atom direction cues, audio-only without the Atom) instead of the Geiger's clicks. The Geiger's alarm and lock roar still sound. Off = clicks and heartbeat together")
  heartbeatHunt: boolean = true

  @input
  @allowUndefined
  @hint("Portal Reveal Effects component for the opening sound and rumble")
  portalFeedback?: PortalRevealEffects

  @input
  @allowUndefined
  @hint("BR_Geiger → GeigerTarget (Register wall). Empty = the one on the Geiger's object")
  geigerTarget: GeigerTarget

  @input
  @allowUndefined
  @hint("BR_GuidedScan. Empty = the object holding GuidedObjectScan. On only in ScanShape")
  guidedScan: SceneObject

  @input
  @allowUndefined
  @hint("FlowHUD. Empty = the one in the scene, else created on BR_FlowHUD")
  hud: FlowHUD

  @input
  @allowUndefined
  @hint("DirectorPanel. Empty = the one in the scene, else created on BR_Director")
  director: DirectorPanel

  @input
  @allowUndefined
  @hint("A teammate's portal (any script with open/close). Empty = PortalLite")
  portalSlot: ScriptComponent

  @input
  @allowUndefined
  @hint("A teammate's payoff (any script with play/stop). Empty = TilePayoff")
  payoffSlot: ScriptComponent

  @input
  @allowUndefined
  @hint("Materials/TriplanarSkinPreview.mat: the static hybrid skin. Empty = loaded by path")
  previewMaterial: Material

  @input
  @allowUndefined
  @hint("Materials/SkinLayers.mat: the two scrolling tiles. Empty = loaded by path")
  layersMaterial: Material

  @input
  @hint("Skin the shape with the two scrolling tiles (SkinLayers). Off = the static hybrid (TriplanarSkinPreview)")
  useLayeredSkin: boolean = true

  @input
  @allowUndefined
  @hint("Parent for loaded shapes. Must stay enabled. Empty = BR_ModelRoot, created at the scene root")
  modelRoot: SceneObject

  @input
  @hint("Rehearsal: submitted photos load the banked shape instead of generating one (no credits)")
  demoMode: boolean = false

  @input
  @hint("Banked generation id for the cached shape. Empty = MeshyUploadTest's reuseGenerationId")
  demoGenerationId: string = ""

  @input
  @allowUndefined
  @hint("Banked hero shape (an imported GLB is an ObjectPrefab). Wins over demoGenerationId: offline and instant")
  demoPrefab: ObjectPrefab

  @input
  @allowUndefined
  @hint("Two film textures for Test textures and Use a spare, 1024 px or less (over 2048 px is skipped). Empty = TestPhotos/brick.png and the sesame bun")
  spareSwatches: Texture[]

  @input
  @hint("Seconds in Brewing before the Error card")
  brewTimeoutSeconds: number = 90

  @input
  @hint("Seconds of SIGNAL before the hunt")
  signalSeconds: number = 1.5

  @input
  @hint("Seconds the brew-start line shows before the catch begins")
  catchIntroSeconds: number = 1.6

  @input
  @hint("Seconds the shape idles before the payoff if nobody grabs it (sent to Emerge when this script creates it)")
  emergeHoldSeconds: number = 3

  @input
  @hint("Longest the payoff may run (s)")
  payoffMaxSeconds: number = 6

  @input
  @hint("Extra log lines")
  debugLog: boolean = false

  private readonly stageChangedEvent = new Event<AppStage>()
  private readonly assetReadyEvent = new Event<Asset>()

  private currentStage: AppStage = AppStage.Idle
  private stageToken = 0
  private readonly compassIntro = new CompassIntro()
  private started = false
  private destroyed = false
  private unsubscribers: (() => void)[] = []
  private feedback?: PlaceholderSound
  /** Harry's music loops: background from the start, noise from the catch, drums from the reveal. */
  private music?: MusicBed
  private createdObjects: SceneObject[] = []
  private skinGrabWired = false

  private guidedScanObject: SceneObject | null = null
  private portalLite: PortalLite | null = null
  private emerge: Emerge | null = null
  private tilePayoff: TilePayoff | null = null
  private activePortal: PortalModule | null = null
  private activePayoff: PayoffModule | null = null
  private spares: Texture[] = []

  // The round: two textures, their hybrid and tiles.
  private pairId = 0
  private rawA: Texture | null = null
  private rawB: Texture | null = null
  private nameA = ""
  private nameB = ""
  private hybrid: Texture | null = null
  private tileA: SkinTile | null = null
  private tiles: SkinTiles | null = null
  private spliceFinished = false
  private freshBrew = false

  // The shape.
  private pendingShape: PendingShape | null = null
  private joinedShape: PendingShape | null = null
  private shapeInFlight = false
  private shapeFailed: string | null = null
  private brewStartedAt: number | null = null
  private lastViews: CapturedView[] = []
  private modelCount = 0

  // The rift and the catch.
  private currentAsset: Asset | null = null
  private errorCause: ErrorCause = "brew"
  private pinnedSeed: number | null = null
  private lastSeed: number | null = null
  /** The alpha pattern the current pair was spliced through (AlphaPatterns index), or -1 for a procedural mix. */
  private alphaIndex = -1
  private lastHit: WallHit | null = null
  private lastAnchor: SceneObject | null = null
  private fallbackAnchor: SceneObject | null = null
  private trophy: SceneObject | null = null
  private caughtCount = 0
  /** The Caught number goes up once per round, whatever the Director replays. */
  private roundCounted = false
  private openRiftOnSignal = false
  private openHereSeq = 0
  private replaying = false
  private portalOpened = false
  /** A payoff was started this round, so the deck moves on when the round ends. */
  private payoffShown = false

  onAwake(): void {
    // Only bindings here: lower objects aren't awake yet, so every module is touched from OnStart.
    this.createEvent("OnStartEvent").bind(() => this.onStart())
    this.createEvent("UpdateEvent").bind(() => this.updateRumbleAim())
    this.createEvent("LateUpdateEvent").bind(() => this.updateCompassIntro())
    this.createEvent("OnDestroyEvent").bind(() => this.onDestroyed())
  }

  // ---------------------------------------------------------------- public API

  get stage(): AppStage {
    return this.currentStage
  }

  /** Fires after every stage change (after FlowHUD has been told). */
  get onStageChanged(): PublicApi<AppStage> {
    return this.stageChangedEvent.publicApi()
  }

  /** Fires once per round, when the shape and the hybrid have been joined into an Asset (just before Signal). */
  get onAssetReady(): PublicApi<Asset> {
    return this.assetReadyEvent.publicApi()
  }

  get asset(): Asset | null {
    return this.currentAsset
  }

  /** PhotoReceiver (same shape as MeshyUploadTest), for a future GuidedObjectScan.setReceiver. */
  hasUploadCredentials(): boolean {
    if (this.demoMode || this.demoPrefab || (this.demoGenerationId ?? "").trim().length > 0) return true
    const generator = this.generator
    if (!generator) return false
    try {
      return generator.hasUploadCredentials() || (generator.reuseGenerationId ?? "").trim().length > 0
    } catch (error) {
      print("[BR] hasUploadCredentials failed: " + String(error))
      return false
    }
  }

  /** PhotoReceiver: the scan's four photos. Resolves true at once; the shape arrives through the generator. */
  submitCapturedViews(views: CapturedView[], sample: boolean = false): Promise<boolean> {
    this.onPhotos({views: views ?? [], sample})
    return Promise.resolve(true)
  }

  /** Play the compass reveal before opening the scan. */
  start(): void {
    if (!this.expect("start", AppStage.Title)) return
    this.setStage(AppStage.Intro, "start")
  }

  /** Caught → Catch with the same shape (no credits). */
  again(): void {
    if (!this.expect("again", AppStage.Caught)) return
    this.startNewRound(true)
    this.freshBrew = false
    this.setStage(AppStage.Catch, "again, same shape")
    this.refreshChip()
  }

  /** Caught → ScanShape (Again held). */
  rescan(): void {
    if (!this.expect("rescan", AppStage.Caught)) return
    this.startNewRound(false)
    this.setStage(AppStage.ScanShape, "rescan")
  }

  /** Caught → Title (Done). */
  finish(): void {
    if (!this.expect("finish", AppStage.Caught)) return
    this.softReset(false)
    this.setStage(AppStage.Title, "done")
  }

  /** Error → repeat the failed step. */
  retry(): void {
    if (!this.expect("retry", AppStage.Error)) return
    if (this.errorCause === "textures") {
      this.freshBrew = false
      this.setStage(AppStage.Catch, "retry the catch")
      return
    }
    // retryLast re-fetches a generation that finished, timed out or is still in flight without spending credits;
    // only a generate that never got a generation id is sent again.
    this.shapeFailed = null
    const generator = this.generator
    this.shapeInFlight = true
    const started = generator ? this.callBool("generator.retryLast", () => generator.retryLast()) : false
    if (started) {
      print("[BR] shape requested (retry)")
    } else {
      this.shapeInFlight = false
      if (!this.requestCachedShape("retry had nothing to repeat")) {
        this.withHud("showError", (hud) => hud.showError())
        return
      }
    }
    if (this.hybrid) {
      this.setStage(AppStage.Brewing, "retry the brew")
    } else {
      this.freshBrew = false
      this.setStage(AppStage.Catch, "retry: catch while it brews")
      this.refreshChip()
    }
  }

  /** Error → the spare shape and/or the spare textures. */
  useSpare(): void {
    if (!this.expect("useSpare", AppStage.Error)) return
    if (this.errorCause === "textures") {
      this.useSpareTextures()
      return
    }
    if (!this.requestCachedShape("use a spare")) {
      print("[BR] no spare shape banked: the Error card stays")
      this.withHud("showError", (hud) => hud.showError())
      return
    }
    if (this.hybrid) this.setStage(AppStage.Brewing, "spare shape")
    else this.spliceSpares("spare shape and textures")
  }

  // ---------------------------------------------------------------- DirectorTarget

  /** Register wall: the wall in the gaze becomes the Geiger's target. */
  registerWall(): Promise<boolean> {
    const target = this.resolveGeigerTarget()
    if (!target) {
      print("[BR] Register wall: no GeigerTarget in the scene")
      this.withHud("toast", (hud) => hud.toast(APP_COPY.noWall))
      return Promise.resolve(false)
    }
    return target
      .registerFromGaze()
      .then((hit) => {
        if (this.destroyed) return false
        this.withHud("toast", (hud) => hud.toast(hit ? APP_COPY.wallSet : APP_COPY.noWall))
        return hit !== undefined
      })
      .catch((error) => {
        print("[BR] Register wall failed: " + String(error))
        this.withHud("toast", (hud) => hud.toast(APP_COPY.noWall))
        return false
      })
  }

  /** Cached shape: the banked shape replaces an unused one and supersedes a brew. The stage doesn't change. */
  useCachedShape(): void {
    this.discardPendingShape()
    if (this.requestCachedShape("director: cached shape")) this.refreshChip()
  }

  /** Test textures: the two spare textures go through the real splice. */
  useSpareTextures(): void {
    const stage = this.currentStage
    const allowed = stage === AppStage.Title || stage === AppStage.ScanShape || stage === AppStage.Catch
      || stage === AppStage.Brewing || stage === AppStage.Caught || stage === AppStage.Error
    if (!allowed) {
      print("[BR] Test textures ignored in " + stage)
      return
    }
    if (this.spares.length < 2) {
      this.toError("textures", "no spare textures")
      return
    }
    if (stage === AppStage.Caught) this.startNewRound(true)
    this.stopSkinGrab()
    this.spliceSpares("spare textures")
  }

  /** Pin seed: the next splices reuse one seed (the last mix's, else 1105). Returns it, or null = random again. */
  togglePinnedSeed(): number | null {
    this.pinnedSeed = this.pinnedSeed === null ? (this.lastSeed ?? DEFAULT_PINNED_SEED) : null
    print("[BR] seed " + (this.pinnedSeed === null ? "random" : "pinned to " + this.pinnedSeed))
    return this.pinnedSeed
  }

  /** Force signal: whatever is missing is made at once (spare textures, banked shape), then the join. */
  forceSignal(): void {
    const stage = this.currentStage
    if (stage === AppStage.Signal || stage === AppStage.Hunt || stage === AppStage.Portal
      || stage === AppStage.Emerge || stage === AppStage.Payoff) {
      print("[BR] Force signal ignored in " + stage)
      return
    }
    if (stage === AppStage.Caught) this.startNewRound(true)
    this.stopSkinGrab()
    if (!this.hybrid && this.rawA && this.rawB) this.makeHybridNow()
    if (!this.hybrid) {
      if (this.spares.length < 2) {
        this.toError("textures", "force signal: no spare textures")
        return
      }
      this.takePair(this.spares[0], this.spares[1])
      this.makeHybridNow()
    }
    this.ensureTiles()
    if (!this.pendingShape && !this.shapeInFlight) this.requestCachedShape("force signal")
    if (this.pendingShape) {
      this.join("forced")
    } else if (this.shapeFailed && !this.shapeInFlight) {
      this.toError("brew", "forced: " + this.shapeFailed)
    } else if (this.currentStage === AppStage.Brewing) {
      print("[BR] Force signal: already brewing, the join fires when the shape lands")
    } else {
      this.setStage(AppStage.Brewing, "forced, waiting for the shape")
    }
  }

  /** Open rift here: in the hunt, on the wall in the gaze; before it, a forced signal that opens at once. */
  openRiftHere(): void {
    const stage = this.currentStage
    if (stage === AppStage.Signal || stage === AppStage.Hunt) {
      this.openHereNow()
      return
    }
    if (stage === AppStage.Portal || stage === AppStage.Emerge || stage === AppStage.Payoff
      || stage === AppStage.Caught) {
      print("[BR] Open rift here ignored in " + stage)
      return
    }
    this.openRiftOnSignal = true
    this.forceSignal()
  }

  /** Replay payoff: the same payoff again on the same rift, then Caught. */
  replayPayoff(): void {
    const stage = this.currentStage
    if (!this.currentAsset || !this.lastHit) {
      print("[BR] Replay payoff needs a caught shape")
      return
    }
    if (stage !== AppStage.Emerge && stage !== AppStage.Payoff && stage !== AppStage.Caught) {
      print("[BR] Replay payoff ignored in " + stage)
      return
    }
    this.stopPayoff()
    this.withHud("hideAll", (hud) => hud.hideAll())
    this.replaying = true
    this.setStage(AppStage.Payoff, "director replay")
  }

  /**
   * Next effect: the payoff deck moves on. In Emerge, Payoff or Caught with a caught shape it replays at once with the
   * new effect; otherwise the new effect plays at the next payoff.
   */
  nextPayoff(): void {
    const deck = this.payoffDeck()
    if (!deck || typeof deck.next !== "function") {
      print("[BR] Next effect: the payoff slot isn't a deck (" + this.payoffName() + ")")
      return
    }
    let name = "?"
    this.guard("deck.next", () => {
      name = String(deck.next!())
    })
    const stage = this.currentStage
    const canReplay = this.currentAsset !== null && this.lastHit !== null
      && (stage === AppStage.Emerge || stage === AppStage.Payoff || stage === AppStage.Caught)
    if (canReplay) {
      print("[BR] next effect: " + name + ", replaying")
      this.replayPayoff()
    } else {
      print("[BR] next effect: " + name + " (plays at the next payoff)")
    }
  }

  /** Reset: back to Title from anywhere. Keeps an unused shape, the pinned seed, the wall and the count. */
  reset(): void {
    this.softReset(true)
    this.setStage(AppStage.Title, "director reset")
  }

  /** One mono status line for the Director. */
  describe(): string {
    const parts: string[] = [String(this.currentStage).toUpperCase()]
    let shape = "NONE"
    if (this.pendingShape || this.currentAsset) shape = "READY"
    else if (this.shapeInFlight) shape = "BREWING " + this.clock(this.brewStartedAt)
    else if (this.shapeFailed) shape = "FAILED"
    parts.push("SHAPE " + shape)
    parts.push("HYBRID " + (this.hybrid ? "YES" : "NO"))
    parts.push("SEED " + (this.pinnedSeed === null ? "RANDOM" : String(this.pinnedSeed)))
    let wall = "NONE"
    try {
      const registered = this.resolveGeigerTarget()?.registered
      if (registered) wall = (registered.distanceCm / 100).toFixed(1) + " m"
    } catch (error) {
      wall = "?"
    }
    parts.push("WALL " + wall)
    parts.push("FX " + this.payoffName().toUpperCase())
    if (this.demoMode) parts.push("DEMO")
    return parts.join(" · ")
  }

  // ---------------------------------------------------------------- start-up

  private onStart(): void {
    if (this.started) return
    this.started = true
    this.feedback = new PlaceholderSound(this.sceneObject, ["brew"])
    this.guard("music", () => {
      this.music = new MusicBed(this)
      this.music.start()
    })
    this.guard("resolve modules", () => this.resolveModules())
    this.guard("model root", () => this.ensureModelRoot())
    this.guard("create modules", () => this.createOwnModules())
    this.guard("take control", () => this.takeControl())
    this.guard("subscribe", () => this.subscribe())
    this.guard("load assets", () => this.resolveAssets())
    this.setStage(AppStage.Title, "lens start")
  }

  private resolveModules(): void {
    if (!this.generator) this.generator = this.findFirst(MeshyUploadTest.getTypeName())
    if (!this.skinGrab) this.skinGrab = this.findFirst(SkinGrab.getTypeName())
    if (!this.geiger) this.geiger = this.findFirst(GeigerCounter.getTypeName())
    if (!this.guidedScan) {
      const scan = this.findFirst(GuidedObjectScan.getTypeName())
      if (scan) this.guidedScan = scan.getSceneObject()
    }
    this.guidedScanObject = this.guidedScan ?? null
    this.resolveGeigerTarget()
    print("[BR] modules: generator " + this.found(this.generator) + ", SkinGrab " + this.found(this.skinGrab)
      + ", Geiger " + this.found(this.geiger) + ", GeigerTarget " + this.found(this.geigerTarget)
      + ", scan " + this.found(this.guidedScanObject))
  }

  private ensureModelRoot(): SceneObject {
    if (!this.modelRoot || isNull(this.modelRoot)) {
      const root = global.scene.createSceneObject("BR_ModelRoot")
      this.createdObjects.push(root)
      this.modelRoot = root
    }
    // Shapes are measured under it, so it stays enabled; each shape's wrapper is disabled instead.
    if (!this.modelRoot.enabled) {
      this.modelRoot.enabled = true
      print("[BR] BR_ModelRoot was disabled: enabled it (shapes are measured under it)")
    }
    return this.modelRoot
  }

  private createOwnModules(): void {
    if (!this.hud) this.hud = this.findFirst(FlowHUD.getTypeName()) ?? this.spawn("BR_FlowHUD", FlowHUD.getTypeName())
    if (!this.director) {
      this.director = this.findFirst(DirectorPanel.getTypeName()) ?? this.spawn("BR_Director", DirectorPanel.getTypeName())
    }
    this.portalLite = this.findFirst(PortalLite.getTypeName()) ?? this.spawn("BR_PortalLite", PortalLite.getTypeName())
    let emerge = this.findFirst(Emerge.getTypeName())
    if (!emerge) {
      emerge = this.spawn("BR_Emerge", Emerge.getTypeName())
      if (emerge) emerge.holdSeconds = this.emergeHoldSeconds
    }
    this.emerge = emerge
    this.tilePayoff = this.findFirst(TilePayoff.getTypeName()) ?? this.spawn("BR_TilePayoff", TilePayoff.getTypeName())
  }

  /** Controlled mode on the generator, and the two interim links cut (so nothing double-fires). */
  private takeControl(): void {
    const generator = this.generator
    if (generator) {
      this.guard("generator.setControlled", () => generator.setControlled(true, this.ensureModelRoot()))
      const link = generator as unknown as {skinGrab?: unknown}
      if (link.skinGrab) {
        link.skinGrab = undefined
        print("[BR] cleared MeshyUploadTest.skinGrab: AppController starts the catch (clear it in the scene too)")
      }
    }
    const grab = this.skinGrab
    if (grab) {
      const link = grab as unknown as {generator?: unknown}
      if (link.generator) {
        link.generator = undefined
        print("[BR] cleared SkinGrab.generator: AppController owns the skin (clear it in the scene too)")
      }
    }
    // simulateReady would sound a signal 1 s after the Geiger's OnStart (at Title). Runs before that OnStart when
    // BR_AppController sits above BR_Geiger.
    const geiger = this.geiger
    if (geiger && this.atomRumble && this.heartbeatHunt) geiger.clicksMuted = true
    if (geiger && this.portalFeedback) geiger.playPortalSound = false
    if (geiger && geiger.simulateReady) {
      geiger.simulateReady = false
      print("[BR] turned off GeigerCounter.simulateReady: AppController starts the signal (turn it off in the scene too)")
    }
  }

  private subscribe(): void {
    const generator = this.generator
    if (generator) {
      this.track(generator.onPhotosSubmitted.add((photos) => this.guard("photos", () => this.onPhotos(photos))))
      // Synchronous on purpose: the shape is measured and disabled before a frame renders.
      this.track(generator.onShapeLoaded.add((shape) => this.guard("shape loaded", () => this.onShapeLoaded(shape))))
      this.track(generator.onFailed.add((message) => this.guard("shape failed", () => this.onShapeFailed(message))))
    } else {
      print("[BR] no MeshyUploadTest in the scene: no shape can load")
    }
    this.wireSkinGrab()
    const geiger = this.geiger
    if (geiger) {
      this.track(geiger.onArrived.add((hit) => this.guard("arrived", () => this.arrive(hit, "arrived at the wall"))))
    } else {
      print("[BR] no GeigerCounter in the scene: the rift opens ahead after the signal")
    }
    const hud = this.hud
    if (hud) {
      // A frame later: never change stage (and hide the button) inside the button's own callback.
      this.track(hud.onStartPressed.add(() => this.nextFrame("start", () => this.start())))
      this.track(hud.onAgainPressed.add(() => this.nextFrame("again", () => this.again())))
      this.track(hud.onRescanPressed.add(() => this.nextFrame("rescan", () => this.rescan())))
      this.track(hud.onDonePressed.add(() => this.nextFrame("done", () => this.finish())))
      this.track(hud.onRetryPressed.add(() => this.nextFrame("retry", () => this.retry())))
      this.track(hud.onSparePressed.add(() => this.nextFrame("use a spare", () => this.useSpare())))
      this.track(hud.onDirectorRequested.add(() => this.nextFrame("director", () => this.director?.toggle())))
    } else {
      print("[BR] no FlowHUD: the flow runs without its cards")
    }
    const director = this.director
    if (director) this.guard("director.attach", () => director.attach(this))
  }

  /** SkinGrab may not be awake at our OnStart (its object off in the scene): retried when the catch starts. */
  private wireSkinGrab(): void {
    const grab = this.skinGrab
    if (!grab || this.skinGrabWired) return
    try {
      this.track(grab.onPairReady.add((textures) => this.guard("pair ready", () => this.onPairReady(textures))))
      this.track(grab.onTextureCaptured.add((grabbed) => {
        print("[BR] texture caught in slot " + (grabbed.slot + 1))
      }))
      this.skinGrabWired = true
    } catch (error) {
      print("[BR] SkinGrab isn't awake yet, wiring it when the catch starts: " + String(error))
    }
  }

  private resolveAssets(): void {
    if (!this.previewMaterial) {
      this.previewMaterial = this.loadAsset<Material>("TriplanarSkinPreview.mat",
        () => requireAsset("../../Materials/TriplanarSkinPreview.mat"))
    }
    if (!this.layersMaterial) {
      this.layersMaterial = this.loadAsset<Material>("SkinLayers.mat", () => requireAsset("../../Materials/SkinLayers.mat"))
    }
    const wired = (this.spareSwatches ?? []).filter((texture) => texture && !isNull(texture) && this.spareFits(texture))
    const spares = wired.slice(0, 2)
    // Small defaults only (740×494 and 462×470): the 37 MP dog photos would freeze the Lens on every spare splice.
    if (spares.length < 2) {
      const brick = this.loadAsset<Texture>("brick.png", () => requireAsset("../../Textures/TestPhotos/brick.png"))
      if (brick && this.spareFits(brick)) spares.push(brick)
    }
    if (spares.length < 2) {
      const bun = this.loadAsset<Texture>("sesame bun",
        () => requireAsset("../../Textures/TestPhotos/Screenshot 2026-12-10 at 17.57.29.png"))
      if (bun && this.spareFits(bun)) spares.push(bun)
    }
    if (spares.length === 1) {
      print("[BR] only one spare texture: it splices with itself")
      spares.push(spares[0])
    }
    this.spares = spares
    if (spares.length < 2) print("[BR] fewer than two spare textures: Test textures and Use a spare can't splice")
  }

  // ---------------------------------------------------------------- the stage machine

  private setStage(next: AppStage, reason: string): void {
    const from = this.currentStage
    this.stageToken++
    const token = this.stageToken
    this.currentStage = next
    print("[BR] " + from + " → " + next + ": " + reason)
    this.guard("stage objects", () => this.applyObjects(next, from))
    this.withHud("showStage", (hud) => hud.showStage(next))
    this.guard("onStageChanged", () => this.stageChangedEvent.invoke(next))
    if (token !== this.stageToken) return
    this.guard("enter " + next, () => this.enter(next))
  }

  /**
   * §3.3: the scan is on only in ScanShape (reset as it's left); SkinGrab only in Catch and Brewing (each turns it on); the
   * Geiger stops in Title, Error and Portal. Portal covers a rift opened by our own fallback (the Geiger never
   * arrived, so its dial and clicks would run on); after a real onArrived, stop() only marks it idle, so the rift's
   * whoomp plays out.
   */
  private applyObjects(stage: AppStage, from: AppStage): void {
    this.guard("music.onStage", () => this.music?.onStage(stage))
    if (from === AppStage.Intro) this.compassIntro.stop()
    if (from === AppStage.ScanShape && stage !== AppStage.ScanShape) this.resetGuidedScan()
    this.setGuidedScan(stage === AppStage.ScanShape)
    this.stopSkinGrab()
    if (stage === AppStage.Title || stage === AppStage.Error || stage === AppStage.Portal) this.stopGeiger()
  }

  private enter(stage: AppStage): void {
    switch (stage) {
      case AppStage.Intro:
        try {
          this.compassIntro.begin()
        } catch (error) {
          print("[BR] Compass intro unavailable: " + String(error))
          this.setStage(AppStage.ScanShape, "intro unavailable")
        }
        break
      case AppStage.Catch:
        this.enterCatch()
        break
      case AppStage.Splice:
        this.enterSplice()
        break
      case AppStage.Brewing:
        this.enterBrewing()
        break
      case AppStage.Signal:
        this.enterSignal()
        break
      case AppStage.Portal:
        this.enterPortal()
        break
      case AppStage.Emerge:
        this.enterEmerge()
        break
      case AppStage.Payoff:
        this.enterPayoff()
        break
      case AppStage.Caught:
        this.enterCaught()
        break
      case AppStage.Error:
        this.withHud("showError", (hud) => hud.showError())
        break
      default:
        // Title, ScanShape, Hunt: FlowHUD's showStage and the objects above are the whole entry.
        break
    }
  }

  private updateCompassIntro(): void {
    if (this.currentStage !== AppStage.Intro) return
    try {
      if (!this.compassIntro.update()) return
    } catch (error) {
      print("[BR] Compass intro stopped: " + String(error))
    }
    this.setStage(AppStage.ScanShape, "intro finished")
  }

  private enterCatch(): void {
    const token = this.stageToken
    if (this.freshBrew) {
      this.freshBrew = false
      this.withHud("say", (hud) => hud.say(BR_COPY.brewStart, this.catchIntroSeconds))
      this.later(this.catchIntroSeconds, () => this.startSkinGrab(), token)
    } else {
      this.startSkinGrab()
    }
  }

  private enterSplice(): void {
    const token = this.stageToken
    const pair = this.pairId
    this.spliceFinished = false
    this.later(SPLICE_WATCHDOG_S, () => this.afterSplice("splice watchdog"), token)
    // Next frame: never inside SkinGrab's emit.
    this.later(0, () => this.playSpliceShow(pair, token), token)
  }

  private playSpliceShow(pair: number, token: number): void {
    const a = this.rawA
    const b = this.rawB
    if (!a || !b) {
      this.afterSplice("no textures to splice")
      return
    }
    const hud = this.hud
    if (hud) {
      try {
        hud.playSplice({a, b, nameA: this.nameA, nameB: this.nameB}, {
          makeHybrid: () => this.makeHybridNow() ?? a,
          onHold: () => this.startTiles(pair),
        }, () => {
          if (token === this.stageToken) this.guard("after splice", () => this.afterSplice("spliced"))
        })
        return
      } catch (error) {
        print("[BR] splice show failed, splicing without it: " + String(error))
      }
    }
    this.makeHybridNow()
    this.ensureTiles()
    this.afterSplice(hud ? "spliced (no show)" : "spliced (no FlowHUD)")
  }

  private afterSplice(reason: string): void {
    if (this.currentStage !== AppStage.Splice || this.spliceFinished) return
    this.spliceFinished = true
    if (!this.hybrid) this.makeHybridNow()
    if (!this.hybrid) {
      this.toError("textures", "no hybrid after the splice")
      return
    }
    if (this.shapeFailed && !this.shapeInFlight && !this.pendingShape) {
      this.toError("brew", "the shape failed during the catch (" + this.shapeFailed + ")")
      return
    }
    if (!this.pendingShape && !this.shapeInFlight) this.requestCachedShape("spliced with no shape on the way")
    if (this.pendingShape) {
      this.join(reason + ", shape ready")
    } else if (this.shapeFailed && !this.shapeInFlight) {
      this.toError("brew", "no shape: " + this.shapeFailed)
    } else {
      this.setStage(AppStage.Brewing, reason + ", shape still brewing")
    }
  }

  private enterBrewing(): void {
    const token = this.stageToken
    if (this.brewStartedAt === null) this.brewStartedAt = getTime()
    const startedAt = this.brewStartedAt
    this.withHud("setChip", (hud) => hud.setChip("brewing", startedAt))
    this.later(this.brewTimeoutSeconds, () => {
      this.toError("brew", "no shape after " + this.brewTimeoutSeconds + " s")
    }, token)
    if (!this.pendingShape && !this.shapeInFlight && !this.shapeFailed) this.requestCachedShape("brewing with nothing on the way")
    this.later(0, () => {
      if (this.pendingShape && this.hybrid) this.join("shape ready")
      else if (this.shapeFailed && !this.shapeInFlight) this.toError("brew", this.shapeFailed)
      else this.catchWhileBrewing(token)
    }, token)
  }

  /**
   * Still brewing after a splice: something to do while it waits. SkinGrab comes back (its slots emptied, as the last
   * pair was spliced) and a new pair splices again, so the latest pair is the one that joins the shape. The shape
   * landing ends it: join() moves on to Signal and applyObjects stops SkinGrab.
   */
  private catchWhileBrewing(token: number): void {
    this.withHud("say", (hud) => hud.say(BR_COPY.brewing, this.catchIntroSeconds))
    this.later(this.catchIntroSeconds, () => this.startSkinGrab(), token)
  }

  private enterSignal(): void {
    const token = this.stageToken
    this.withHud("chipBurst", (hud) => hud.chipBurst())
    const geiger = this.geiger
    if (!geiger) {
      this.later(this.signalSeconds, () => this.arrive(this.hitAhead(), "no Geiger, rift ahead"), token)
      return
    }
    this.guard("geiger.startSignal", () => geiger.startSignal())
    if (this.openRiftOnSignal) {
      this.openRiftOnSignal = false
      this.later(OPEN_HERE_DELAY_S, () => this.openHereNow(), token)
    }
    this.later(this.signalSeconds, () => this.setStage(AppStage.Hunt, "signal sounded"), token)
  }

  private updateRumbleAim(): void {
    if (!this.atomRumble || (this.currentStage !== AppStage.Signal && this.currentStage !== AppStage.Hunt)) return
    const model = this.currentAsset?.model
    const aim = this.geiger?.currentAim
    if (!model || isNull(model) || !aim) return
    this.atomRumble.beginObjectSearch(model, aim.position.sub(brHeadPose().position))
  }

  private enterPortal(): void {
    const token = this.stageToken
    const hit = this.lastHit
    const asset = this.currentAsset
    this.destroyTrophy()
    this.destroyFallbackAnchor()
    this.lastAnchor = null
    this.portalOpened = false
    if (!hit || !asset) {
      this.later(0, () => this.toError("brew", "the rift opened without a shape"), token)
      return
    }
    this.later(PORTAL_WATCHDOG_S, () => {
      print("[BR] the portal didn't open in " + PORTAL_WATCHDOG_S + " s: using a plain anchor")
      this.portalDone(token, this.makeFallbackAnchor(hit), "portal watchdog", true)
    }, token)
    this.guard("portal feedback", () => this.portalFeedback?.playFeedbackAt(hit.position, quat.lookAt(hit.normal, vec3.up())))
    const slot = this.slotPortal()
    if (slot && this.openPortal(slot, hit, asset, token)) return
    if (this.portalLite && this.openPortal(this.portalLite, hit, asset, token)) return
    this.activePortal = null
    this.later(0, () => this.portalDone(token, this.makeFallbackAnchor(hit), "no portal, plain anchor", true), token)
  }

  private openPortal(portal: PortalModule, hit: WallHit, asset: Asset, token: number): boolean {
    this.activePortal = portal
    try {
      portal.open(hit, asset, (anchor) => this.guard("portal done", () => this.portalDone(token, anchor, "rift open", false)))
      return true
    } catch (error) {
      print("[BR] portal open failed: " + String(error))
      return false
    }
  }

  private portalDone(token: number, anchor: SceneObject | null, reason: string, forceEmerge: boolean): void {
    if (token !== this.stageToken || this.currentStage !== AppStage.Portal || this.portalOpened) return
    const hit = this.lastHit
    this.portalOpened = true
    this.lastAnchor = anchor && !isNull(anchor) ? anchor : hit ? this.makeFallbackAnchor(hit) : null
    const portal = this.activePortal
    const emerges = !forceEmerge && portal !== null && portal.emerges === true
    if (emerges) {
      this.later(EMERGING_PORTAL_S, () => this.setStage(AppStage.Payoff, "the portal brought it out"), token)
    } else {
      this.setStage(AppStage.Emerge, reason)
    }
  }

  private enterEmerge(): void {
    const token = this.stageToken
    const asset = this.currentAsset
    const anchor = this.lastAnchor
    this.later(this.emergeHoldSeconds + 2, () => this.setStage(AppStage.Payoff, "emerge watchdog"), token)
    if (!asset || isNull(asset.model) || !anchor || isNull(anchor)) {
      this.later(0, () => this.setStage(AppStage.Payoff, "nothing to bring out"), token)
      return
    }
    const emerge = this.emerge
    if (emerge) {
      try {
        emerge.play(asset.model, anchor, asset.sizeCm, (grabbed) => {
          if (token !== this.stageToken) return
          this.guard("emerge done", () => this.setStage(AppStage.Payoff, grabbed ? "grabbed" : "out and idling"))
        })
        return
      } catch (error) {
        print("[BR] Emerge failed, placing the shape by hand: " + String(error))
      }
    }
    this.placeAtAnchor(asset, anchor)
    this.later(this.emergeHoldSeconds, () => this.setStage(AppStage.Payoff, "out (no Emerge)"), token)
  }

  private enterPayoff(): void {
    const token = this.stageToken
    const asset = this.currentAsset
    const hit = this.lastHit
    this.replaying = false
    let finished = false
    const finish = (why: string): void => {
      if (finished || token !== this.stageToken) return
      finished = true
      // Once per round: a replay that cut the round's first payoff short still counts it, a later one doesn't.
      if (!this.roundCounted) {
        this.caughtCount++
        this.roundCounted = true
      }
      this.setStage(AppStage.Caught, why)
    }
    this.later(this.payoffMaxSeconds, () => {
      this.stopPayoff()
      finish("payoff watchdog")
    }, token)
    const anchor = this.anchorOrFallback()
    if (!asset || !hit || !anchor) {
      this.later(0, () => finish("nothing to pay off"), token)
      return
    }
    this.payoffShown = true
    const slot = this.slotPayoff()
    if (slot && this.playPayoff(slot, asset, hit, anchor, finish)) return
    if (this.tilePayoff && this.playPayoff(this.tilePayoff, asset, hit, anchor, finish)) return
    this.activePayoff = null
    this.later(0, () => finish("no payoff"), token)
  }

  private playPayoff(payoff: PayoffModule, asset: Asset, hit: WallHit, anchor: SceneObject,
    finish: (why: string) => void): boolean {
    this.activePayoff = payoff
    try {
      payoff.play(asset, hit, anchor, () => this.guard("payoff done", () => finish("payoff done")))
      return true
    } catch (error) {
      print("[BR] payoff failed: " + String(error))
      return false
    }
  }

  private enterCaught(): void {
    const asset = this.currentAsset
    // Out of the rift first: a teammate's portal may destroy its anchor on close. Emerge keeps it bobbing.
    const root = this.modelRoot
    if (asset && !isNull(asset.model) && root && !isNull(root) && !this.sameObject(asset.model.getParent(), root)) {
      this.guard("keep the trophy", () => asset.model.setParentPreserveWorldTransform(root))
    }
    this.closePortal()
    if (!asset) return
    const hybrid = this.hybrid ?? asset.skin
    this.withHud("showCaught", (hud) => hud.showCaught({
      a: this.rawA ?? asset.skinA,
      b: this.rawB ?? asset.skinB,
      hybrid,
      name: asset.name,
      number: this.caughtCount,
      riftPosition: this.lastHit ? this.lastHit.position : undefined,
    }))
  }

  private toError(cause: ErrorCause, reason: string): void {
    // A forced "Open rift here" that ended in Error is dropped: a later signal hunts as normal.
    this.openRiftOnSignal = false
    this.errorCause = cause
    if (this.currentStage === AppStage.Error) {
      print("[BR] still in Error (" + cause + "): " + reason)
      return
    }
    this.setStage(AppStage.Error, cause + ": " + reason)
  }

  private expect(action: string, stage: AppStage): boolean {
    if (this.currentStage === stage) return true
    print("[BR] " + action + " ignored in " + this.currentStage)
    return false
  }

  // ---------------------------------------------------------------- photos, shapes and the join

  private onPhotos(photos: SubmittedPhotos): void {
    const views = photos && photos.views ? photos.views.slice() : []
    const sample = !!(photos && photos.sample)
    // A frame later: the scan is still inside its own Brew it call.
    this.nextFrame("photos", () => this.takePhotos(views, sample))
  }

  private takePhotos(views: CapturedView[], sample: boolean): void {
    if (this.currentStage !== AppStage.ScanShape) {
      print("[BR] photos arrived in " + this.currentStage + ": ignored")
      return
    }
    this.lastViews = views
    this.discardPendingShape()
    this.shapeFailed = null
    this.brewStartedAt = getTime()
    if (this.demoMode || sample) {
      // Never spend credits on rehearsal or Preview sample photos.
      this.requestCachedShape(sample ? "Preview sample photos" : "demo mode")
    } else {
      const generator = this.generator
      this.shapeInFlight = true
      const started = generator ? this.callBool("generator.generateShape", () => generator.generateShape(views)) : false
      if (started) {
        print("[BR] shape requested (generating from " + views.length + " photos)")
      } else {
        this.shapeInFlight = false
        print("[BR] generation didn't start: using the banked shape")
        this.requestCachedShape("generation didn't start")
      }
    }
    this.freshBrew = true
    this.feedback?.play("brew")
    this.setStage(AppStage.Catch, "photos submitted")
    this.refreshChip()
  }

  /** The banked shape: the bundled prefab (offline, instant), else the stored generation id (download, no credits). */
  private requestCachedShape(reason: string): boolean {
    const generator = this.generator
    if (!generator) {
      this.noteShapeFailure("no generator in the scene")
      return false
    }
    if (this.brewStartedAt === null) this.brewStartedAt = getTime()
    this.shapeFailed = null
    this.shapeInFlight = true
    let started = false
    let what = ""
    const prefab = this.demoPrefab
    if (prefab) {
      what = "bundled"
      started = this.callBool("generator.loadBundledShape", () => generator.loadBundledShape(prefab, "bundled"))
    }
    if (!started) {
      const id = (this.demoGenerationId || generator.reuseGenerationId || "").trim()
      if (id) {
        what = "stored " + id
        started = this.callBool("generator.loadStoredShape", () => generator.loadStoredShape(id))
      }
    }
    if (!started) {
      this.noteShapeFailure("nothing banked: set demoPrefab, demoGenerationId or reuseGenerationId")
      return false
    }
    print("[BR] shape requested (" + what + "): " + reason)
    return true
  }

  /** Again: an unused shape, else the last one again (no network), else the banked one. */
  private ensureShapeForNextRound(): void {
    if (this.pendingShape || this.shapeInFlight) return
    const generator = this.generator
    if (!generator) {
      this.noteShapeFailure("no generator in the scene")
      return
    }
    this.brewStartedAt = getTime()
    this.shapeInFlight = true
    if (this.callBool("generator.respawnShape", () => generator.respawnShape())) {
      print("[BR] shape requested (respawn)")
      return
    }
    this.shapeInFlight = false
    this.requestCachedShape("again, nothing to respawn")
  }

  private noteShapeFailure(message: string): void {
    this.shapeInFlight = false
    this.shapeFailed = message
    print("[BR] shape failed: " + message)
    if (this.currentStage === AppStage.Brewing) {
      const token = this.stageToken
      this.later(0, () => this.toError("brew", message), token)
    }
  }

  /** Runs inside the generator's instantiate callback with the model enabled: measure, wrap, disable. */
  private onShapeLoaded(shape: LoadedShape): void {
    this.shapeInFlight = false
    const model = shape ? shape.model : null
    if (!model || isNull(model)) {
      print("[BR] shape loaded without a model: ignored")
      return
    }
    this.modelCount++
    let wrapper: SceneObject = model
    let sizeCm = new vec3(UNMEASURED_SIZE_CM, UNMEASURED_SIZE_CM, UNMEASURED_SIZE_CM)
    try {
      const wrapped = wrapModel(model, this.ensureModelRoot(), "BR_Model_" + this.modelCount)
      wrapper = wrapped.wrapper
      sizeCm = wrapped.sizeCm
    } catch (error) {
      print("[BR] couldn't wrap the shape, using it as it is: " + String(error))
    } finally {
      // Hidden before this returns: no frame renders between the load and here.
      if (!isNull(wrapper)) wrapper.enabled = false
      if (wrapper !== model && !isNull(model) && !this.sameObject(model.getParent(), wrapper)) model.enabled = false
    }
    this.shapeFailed = null
    this.discardPendingShape()
    this.pendingShape = {wrapper, sizeCm, generationId: shape.generationId ?? "", source: shape.source}
    print("[BR] shape loaded (" + shape.source + ") " + (shape.generationId || "no id") + ", "
      + Math.round(sizeCm.x) + "×" + Math.round(sizeCm.y) + "×" + Math.round(sizeCm.z) + " cm")
    if (this.currentStage === AppStage.Catch || this.currentStage === AppStage.Splice) {
      this.withHud("setChip", (hud) => hud.setChip("ready"))
    }
    this.nextFrame("join on load", () => this.maybeJoin("shape loaded"))
  }

  private onShapeFailed(message: string): void {
    this.shapeInFlight = false
    const stage = this.currentStage
    print("[BR] shape failed in " + stage + ": " + message)
    if (stage === AppStage.Brewing) {
      this.shapeFailed = message
      const token = this.stageToken
      this.later(0, () => this.toError("brew", message), token)
    } else if (stage === AppStage.Title || stage === AppStage.ScanShape || stage === AppStage.Catch
      || stage === AppStage.Splice || stage === AppStage.Error) {
      // The catch is never interrupted: Error comes when the splice ends.
      this.shapeFailed = message
    }
  }

  private maybeJoin(reason: string): void {
    if (!this.pendingShape || !this.hybrid) return
    if (this.currentStage === AppStage.Brewing) this.join(reason)
    else if (this.currentStage === AppStage.Error && this.errorCause === "brew") this.join("late shape")
  }

  /** Shape + hybrid + tiles → the Asset, then Signal. */
  private join(reason: string): void {
    const shape = this.pendingShape
    const hybrid = this.hybrid
    if (!shape || !hybrid) {
      print("[BR] join skipped: " + (shape ? "no hybrid" : "no shape"))
      return
    }
    if (isNull(shape.wrapper)) {
      this.pendingShape = null
      print("[BR] join skipped: the shape was destroyed")
      return
    }
    const tiles: SkinTiles = this.ensureTiles() ?? {a: hybrid, b: hybrid, tiled: false, ms: 0}
    let skin: AssembledSkin
    try {
      skin = assembleSkin(shape.wrapper, tiles, hybrid, {
        layers: this.useLayeredSkin ? this.layersMaterial ?? null : null,
        preview: this.previewMaterial ?? null,
      }, undefined, this.alphaIndex)
    } catch (error) {
      print("[BR] skinning failed: " + String(error))
      skin = {material: null, skinA: tiles.a, skinB: tiles.b, mode: "none", visuals: 0}
    }
    const material = skin.material ?? this.previewMaterial ?? null
    if (!material) print("[BR] warning: the asset has no skin material")
    const asset: Asset = {
      generationId: shape.generationId,
      model: shape.wrapper,
      sizeCm: shape.sizeCm,
      skin: hybrid,
      skinA: skin.skinA,
      skinB: skin.skinB,
      material: material as Material,
      name: this.nameA + " × " + this.nameB,
    }
    this.pendingShape = null
    this.joinedShape = shape
    this.currentAsset = asset
    print("[BR] join: " + skin.mode + " skin on " + skin.visuals + " meshes, seed "
      + (this.lastSeed === null ? "?" : String(this.lastSeed)))
    this.guard("onAssetReady", () => this.assetReadyEvent.invoke(asset))
    this.setStage(AppStage.Signal, reason)
    // The payoffs' lighting-evened skins, made now (one a frame apart, early in Signal) rather than at the reveal.
    this.delay(WARM_A_S, () => {
      if (this.currentAsset === asset) this.guard("warm skin A", () => warmSkin(asset, "A"))
    })
    this.delay(WARM_B_S, () => {
      if (this.currentAsset === asset) this.guard("warm skin B", () => warmSkin(asset, "B"))
    })
  }

  // ---------------------------------------------------------------- textures, hybrid and tiles

  private onPairReady(textures: Texture[]): void {
    if (this.currentStage !== AppStage.Catch && this.currentStage !== AppStage.Brewing) {
      print("[BR] SkinGrab paired in " + this.currentStage + ": ignored")
      return
    }
    const token = this.stageToken
    const list = (textures ?? []).filter((texture) => texture && !isNull(texture))
    if (list.length < 2) {
      print("[BR] SkinGrab paired " + list.length + " texture(s), 2 needed: catching again")
      this.later(0, () => this.startSkinGrab(), token)
      return
    }
    // A frame later: SkinGrab is still inside its close callback.
    this.later(0, () => this.onPair(list[0], list[1], "textures caught"), token)
  }

  private spliceSpares(reason: string): void {
    this.onPair(this.spares[0], this.spares[1], reason)
  }

  private onPair(a: Texture, b: Texture, reason: string): void {
    this.takePair(a, b)
    this.setStage(AppStage.Splice, reason)
  }

  private takePair(a: Texture, b: Texture): void {
    this.pairId++
    this.rawA = a
    this.rawB = b
    this.hybrid = null
    this.alphaIndex = -1
    this.tileA = null
    this.tiles = null
    this.spliceFinished = false
    this.nameA = this.safeName(a, 1)
    this.nameB = this.safeName(b, 2)
  }

  /** The hybrid, made once per pair (under the splice's white flash). Never throws. */
  private makeHybridNow(): Texture | null {
    if (this.hybrid) return this.hybrid
    const a = this.rawA
    const b = this.rawB
    if (!a || !b) return null
    try {
      const seed = this.pinnedSeed === null ? undefined : this.pinnedSeed
      this.hybrid = combineSkins(a, b, undefined, MIX_SIZE, seed)
      const mix = getLastMix()
      this.lastSeed = mix.seed
      this.alphaIndex = mix.alphaIndex
      if (mix.ms > SLOW_MIX_MS) {
        print("[BR] note: the splice mix took " + Math.round(mix.ms) + " ms; try MIX_SIZE 256 in AppController")
      }
    } catch (error) {
      print("[BR] splice mix failed, texture 1 is the hybrid: " + String(error))
      this.hybrid = a
    }
    return this.hybrid
  }

  /** Called when the splice's still hold starts: tile A now, tile B a frame later (two small hitches, hidden). */
  private startTiles(pair: number): void {
    if (pair !== this.pairId || this.tiles || !this.rawA) return
    if (!this.tileA) this.tileA = this.safeTile(this.rawA)
    this.nextFrame("tile B", () => {
      if (pair === this.pairId && !this.tiles) this.ensureTiles()
    })
  }

  /** Both tiles, or both raw catches if either failed (one mirror flag then covers both layers). Never throws. */
  private ensureTiles(): SkinTiles | null {
    if (this.tiles) return this.tiles
    const a = this.rawA
    const b = this.rawB
    if (!a || !b) return null
    if (this.tileA) {
      const tileA = this.tileA
      const tileB = this.safeTile(b)
      try {
        this.tiles = pairTiles(a, b, tileA, tileB)
      } catch (error) {
        print("[BR] pairing the tiles failed, using the raw catches: " + String(error))
        this.tiles = {a, b, tiled: false, ms: tileA.ms + tileB.ms}
      }
    } else {
      try {
        this.tiles = makeTiles(a, b)
      } catch (error) {
        print("[BR] tiling failed, using the raw catches: " + String(error))
        this.tiles = {a, b, tiled: false, ms: 0}
      }
    }
    return this.tiles
  }

  private safeTile(raw: Texture): SkinTile {
    try {
      return makeTile(raw)
    } catch (error) {
      print("[BR] tile failed: " + String(error))
      return {texture: raw, tiled: false, ms: 0}
    }
  }

  private safeName(texture: Texture, index: number): string {
    try {
      return nameTexture(texture, index)
    } catch (error) {
      return "No. " + (index < 10 ? "0" : "") + index
    }
  }

  // ---------------------------------------------------------------- rounds and resets

  /** Again, Rescan, and Director paths out of Caught: stop the show, keep the trophy, clear the round. */
  private startNewRound(requestShape: boolean): void {
    this.guard("emerge.stop", () => this.emerge?.stop())
    this.stopPayoff()
    this.advancePayoffDeck()
    this.closePortal()
    const asset = this.currentAsset
    if (asset && !isNull(asset.model)) {
      if (this.trophy && this.trophy !== asset.model) this.destroyTrophy()
      // The trophy stays on the wall until the next rift opens.
      this.trophy = asset.model
    }
    this.joinedShape = null
    this.clearRound()
    this.shapeFailed = null
    this.brewStartedAt = null
    this.openRiftOnSignal = false
    const grab = this.skinGrab
    if (grab) this.guard("skinGrab.clear", () => grab.clear())
    if (requestShape) this.ensureShapeForNextRound()
  }

  /** Reset (Director) and Done: everything off and back to a clean Title. */
  private softReset(cancelBrew: boolean): void {
    this.feedback?.stop()
    this.stopGeiger()
    const grab = this.skinGrab
    if (grab) {
      this.guard("skinGrab.end", () => grab.end())
      this.guard("skinGrab.clear", () => grab.clear())
    }
    this.closePortal()
    const lite = this.portalLite
    if (lite) this.guard("portalLite.close", () => lite.close())
    this.guard("emerge.stop", () => this.emerge?.stop())
    this.stopPayoff()
    this.advancePayoffDeck()
    if (cancelBrew) {
      const generator = this.generator
      if (generator) this.guard("generator.cancel", () => generator.cancel())
      this.shapeInFlight = false
    }
    this.withHud("hideAll", (hud) => hud.hideAll())
    this.reclaimOrDestroyAsset()
    this.destroyTrophy()
    this.destroyFallbackAnchor()
    this.clearRound()
    this.shapeFailed = null
    this.openRiftOnSignal = false
    this.openHereSeq++
    this.replaying = false
    this.lastHit = null
    this.lastAnchor = null
    if (!this.shapeInFlight) this.brewStartedAt = null
  }

  /** A joined shape that never came out of the rift goes back to being the unused shape; one that did is destroyed. */
  private reclaimOrDestroyAsset(): void {
    const asset = this.currentAsset
    const shape = this.joinedShape
    this.joinedShape = null
    if (!asset || isNull(asset.model) || asset.model === this.trophy) return
    const model = asset.model
    const unused = !model.enabled && this.sameObject(model.getParent(), this.modelRoot)
    if (unused && !this.pendingShape && shape) {
      this.pendingShape = shape
      print("[BR] kept the unused shape for the next round")
    } else {
      model.destroy()
    }
  }

  private clearRound(): void {
    this.guard("portal feedback.stop", () => this.portalFeedback?.stop())
    this.pairId++
    this.rawA = null
    this.rawB = null
    this.nameA = ""
    this.nameB = ""
    this.hybrid = null
    this.alphaIndex = -1
    this.tileA = null
    this.tiles = null
    this.spliceFinished = false
    this.freshBrew = false
    this.currentAsset = null
    this.roundCounted = false
  }

  private discardPendingShape(): void {
    const shape = this.pendingShape
    this.pendingShape = null
    if (shape && !isNull(shape.wrapper)) {
      shape.wrapper.destroy()
      print("[BR] dropped an unused shape (" + shape.source + ")")
    }
  }

  private destroyTrophy(): void {
    const trophy = this.trophy
    this.trophy = null
    if (trophy && !isNull(trophy)) trophy.destroy()
  }

  private destroyFallbackAnchor(): void {
    const anchor = this.fallbackAnchor
    this.fallbackAnchor = null
    if (anchor && !isNull(anchor)) {
      if (this.lastAnchor === anchor) this.lastAnchor = null
      anchor.destroy()
    }
  }

  // ---------------------------------------------------------------- modules

  private setGuidedScan(on: boolean): void {
    const object = this.guidedScanObject
    if (!object || isNull(object)) return
    if (object.enabled !== on) object.enabled = on
  }

  /**
   * Leaving ScanShape: the scan goes back to its first screen, which also closes its camera and depth sessions.
   * Turning its object off doesn't (GuidedObjectScan has no OnDisable yet), and a camera session left open makes
   * every SkinGrab catch say the camera's busy. Duck-typed: choose() is the scan's own reset; skipped until the scan
   * has built (model is set in its OnStart). Harmless once GuidedObjectScan stops its sessions on disable itself.
   */
  private resetGuidedScan(): void {
    const object = this.guidedScanObject
    if (!object || isNull(object)) return
    const scan = object.getComponent(GuidedObjectScan.getTypeName()) as unknown as
      {choose?: () => void; model?: unknown} | null
    if (!scan || !scan.model || typeof scan.choose !== "function") return
    this.guard("scan.choose", () => scan.choose!())
  }

  private startSkinGrab(): void {
    const grab = this.skinGrab
    if (!grab || isNull(grab)) {
      print("[BR] no SkinGrab: use the Director's Test textures")
      return
    }
    const object = grab.getSceneObject()
    if (!object.enabled) object.enabled = true
    this.wireSkinGrab()
    this.guard("skinGrab.begin", () => grab.begin())
  }

  private stopSkinGrab(): void {
    const grab = this.skinGrab
    if (!grab || isNull(grab)) return
    try {
      if (grab.isActive) grab.end()
    } catch (error) {
      print("[BR] skinGrab.end failed: " + String(error))
    }
    const object = grab.getSceneObject()
    if (object.enabled) object.enabled = false
  }

  private stopGeiger(): void {
    this.guard("atom.clearDirectionCue", () => this.atomRumble?.clearDirectionCue())
    const geiger = this.geiger
    if (geiger) this.guard("geiger.stop", () => geiger.stop())
  }

  private openHereNow(): void {
    const seq = ++this.openHereSeq
    const geiger = this.geiger
    if (geiger) this.guard("geiger.openHere", () => geiger.openHere())
    // For the film: if the Geiger doesn't arrive, the rift opens on a pretend wall ahead anyway.
    this.delay(OPEN_HERE_WATCHDOG_S, () => {
      if (seq !== this.openHereSeq) return
      if (this.currentStage !== AppStage.Signal && this.currentStage !== AppStage.Hunt) return
      print("[BR] the Geiger didn't arrive: opening on a pretend wall ahead")
      this.arrive(this.hitAhead(), "open rift here (pretend wall)")
    })
  }

  private arrive(hit: WallHit, reason: string): void {
    if (this.currentStage !== AppStage.Signal && this.currentStage !== AppStage.Hunt) {
      print("[BR] arrival in " + this.currentStage + ": ignored")
      return
    }
    if (!hit || !hit.position || !hit.normal) {
      print("[BR] arrival without a wall: using a pretend wall ahead")
      hit = this.hitAhead()
    }
    this.openHereSeq++
    this.lastHit = hit
    this.guard("atom.confirmObjectFound", () => this.atomRumble?.confirmObjectFound(this.currentAsset?.model))
    this.setStage(AppStage.Portal, reason)
  }

  private closePortal(): void {
    const portal = this.activePortal
    this.activePortal = null
    if (portal) this.guard("portal.close", () => portal.close())
  }

  private stopPayoff(): void {
    const payoff = this.activePayoff
    if (payoff) this.guard("payoff.stop", () => payoff.stop())
    const tiles = this.tilePayoff
    if (tiles && (tiles as PayoffModule) !== payoff) this.guard("tilePayoff.stop", () => tiles.stop())
  }

  /** portalSlot is used only if it has open() (duck-typed: never import a teammate's file). */
  private slotPortal(): PortalModule | null {
    const slot = this.portalSlot
    if (!slot || isNull(slot)) return null
    const candidate = slot as unknown as {open?: unknown; close?: unknown}
    if (typeof candidate.open !== "function") {
      print("[BR] portalSlot has no open(): using PortalLite")
      return null
    }
    return slot as unknown as PortalModule
  }

  /** payoffSlot is used only if it has play(). */
  private slotPayoff(): PayoffModule | null {
    const slot = this.payoffSlot
    if (!slot || isNull(slot)) return null
    const candidate = slot as unknown as {play?: unknown}
    if (typeof candidate.play !== "function") {
      print("[BR] payoffSlot has no play(): using TilePayoff")
      return null
    }
    return slot as unknown as PayoffModule
  }

  /** The payoff slot as a deck (current/next/advance, any of them), or null if the slot is empty. */
  private payoffDeck(): PayoffDeckLike | null {
    const slot = this.payoffSlot
    if (!slot || isNull(slot)) return null
    return slot as unknown as PayoffDeckLike
  }

  /** The effect the next payoff plays, for the Director: the deck's current one, the slot's name, or Tiles. */
  private payoffName(): string {
    const slot = this.payoffSlot
    // Same test as slotPayoff(), without its log line (describe() runs twice a second).
    if (!slot || isNull(slot) || typeof (slot as unknown as {play?: unknown}).play !== "function") return "Tiles"
    const deck = slot as unknown as PayoffDeckLike
    if (typeof deck.current === "function") {
      try {
        return String(deck.current())
      } catch (error) {
        return "?"
      }
    }
    try {
      return slot.getSceneObject().name.replace(/^BR_/, "")
    } catch (error) {
      return "slot"
    }
  }

  /** A round that showed a payoff has ended (Again, Rescan, Done, Reset): the deck deals the next effect. */
  private advancePayoffDeck(): void {
    if (!this.payoffShown) return
    this.payoffShown = false
    const deck = this.payoffDeck()
    if (deck && typeof deck.advance === "function") this.guard("deck.advance", () => deck.advance!())
  }

  private resolveGeigerTarget(): GeigerTarget | null {
    if (this.geigerTarget && !isNull(this.geigerTarget)) return this.geigerTarget
    const geiger = this.geiger
    if (!geiger || isNull(geiger)) return null
    const target = geiger.geigerTarget
      ?? geiger.getSceneObject().getComponent(GeigerTarget.getTypeName()) as GeigerTarget | null
    if (target) this.geigerTarget = target
    return target ?? null
  }

  /** Emerge didn't run: the shape stands out of the rift, base on the rift's lower edge. */
  private placeAtAnchor(asset: Asset, anchor: SceneObject): void {
    const anchorTransform = anchor.getTransform()
    const rotation = anchorTransform.getWorldRotation()
    const out = rotation.multiplyVec3(new vec3(0, 0, 1))
    const position = anchorTransform.getWorldPosition()
      .add(out.uniformScale(asset.sizeCm.z / 2 + 30))
      .add(new vec3(0, -asset.sizeCm.y / 2, 0))
    const model = asset.model.getTransform()
    model.setWorldPosition(position)
    model.setWorldRotation(rotation)
    asset.model.enabled = true
  }

  private anchorOrFallback(): SceneObject | null {
    if (this.lastAnchor && !isNull(this.lastAnchor)) return this.lastAnchor
    const hit = this.lastHit
    if (!hit) return null
    this.lastAnchor = this.makeFallbackAnchor(hit)
    return this.lastAnchor
  }

  /** A plain anchor on the wall: +Z out of it, +Y up (the same pose PortalLite uses). */
  private makeFallbackAnchor(hit: WallHit): SceneObject {
    this.destroyFallbackAnchor()
    const anchor = global.scene.createSceneObject("BR_FallbackAnchor")
    const transform = anchor.getTransform()
    transform.setWorldPosition(hit.position.add(hit.normal.uniformScale(1)))
    transform.setWorldRotation(quat.lookAt(hit.normal, vec3.up()))
    this.fallbackAnchor = anchor
    return anchor
  }

  /** A pretend upright wall 150 cm ahead, 25 cm below the eyes, facing the wearer. */
  private hitAhead(): WallHit {
    const pose = brHeadPose()
    let ahead = new vec3(pose.forward.x, 0, pose.forward.z)
    ahead = ahead.length < 0.01 ? new vec3(0, 0, -1) : ahead.normalize()
    const position = pose.position.add(ahead.uniformScale(FALLBACK_WALL_CM)).add(new vec3(0, -FALLBACK_WALL_DROP_CM, 0))
    return {position, normal: ahead.uniformScale(-1), distanceCm: FALLBACK_WALL_CM}
  }

  private refreshChip(): void {
    const stage = this.currentStage
    if (stage !== AppStage.Catch && stage !== AppStage.Splice && stage !== AppStage.Brewing) return
    if (this.pendingShape) {
      this.withHud("setChip", (hud) => hud.setChip("ready"))
    } else if (this.shapeInFlight) {
      const startedAt = this.brewStartedAt ?? getTime()
      this.withHud("setChip", (hud) => hud.setChip("brewing", startedAt))
    }
  }

  // ---------------------------------------------------------------- helpers

  private withHud(label: string, action: (hud: FlowHUD) => void): void {
    const hud = this.hud
    if (!hud || isNull(hud)) return
    this.guard("hud." + label, () => action(hud))
  }

  private guard(label: string, action: () => void): void {
    try {
      action()
    } catch (error) {
      print("[BR] " + label + " failed: " + String(error))
    }
  }

  private callBool(label: string, action: () => boolean): boolean {
    try {
      return action() === true
    } catch (error) {
      print("[BR] " + label + " failed: " + String(error))
      return false
    }
  }

  /** Runs `action` after `seconds` only if the stage is still the one `token` was taken in. */
  private later(seconds: number, action: () => void, token: number): void {
    const event = this.createEvent("DelayedCallbackEvent")
    event.bind(() => {
      this.removeEvent(event)
      if (this.destroyed || token !== this.stageToken) return
      this.guard("timer", action)
    })
    event.reset(Math.max(0, seconds))
  }

  /** Runs `action` after `seconds` whatever the stage (the action re-checks its own conditions). */
  private delay(seconds: number, action: () => void): void {
    const event = this.createEvent("DelayedCallbackEvent")
    event.bind(() => {
      this.removeEvent(event)
      if (this.destroyed) return
      this.guard("delay", action)
    })
    event.reset(Math.max(0, seconds))
  }

  private nextFrame(label: string, action: () => void): void {
    this.delay(0, () => this.guard(label, action))
  }

  private track(unsubscribe: () => void): void {
    this.unsubscribers.push(unsubscribe)
  }

  private findFirst<T>(typeName: TypeName<T>): T | null {
    const pending: SceneObject[] = []
    for (let i = 0; i < global.scene.getRootObjectsCount(); i++) pending.push(global.scene.getRootObject(i))
    while (pending.length > 0) {
      const object = pending.pop()!
      const found = object.getComponent(typeName as unknown as TypeName<Component>) as unknown as T | null
      if (found) return found
      for (let i = 0; i < object.getChildrenCount(); i++) pending.push(object.getChild(i))
    }
    return null
  }

  private spawn<T>(objectName: string, typeName: TypeName<T>): T | null {
    try {
      const object = global.scene.createSceneObject(objectName)
      this.createdObjects.push(object)
      const component = object.createComponent(typeName as unknown as TypeName<Component>) as unknown as T
      print("[BR] created " + objectName)
      return component
    } catch (error) {
      print("[BR] couldn't create " + objectName + ": " + String(error))
      return null
    }
  }

  private loadAsset<T>(label: string, load: () => unknown): T | undefined {
    try {
      const loaded = load()
      return loaded ? (loaded as T) : undefined
    } catch (error) {
      print("[BR] " + label + " missing: " + String(error))
      return undefined
    }
  }

  /** Same native object: script wrappers aren't guaranteed to be the same JS object, so compare with isSame. */
  private sameObject(a: SceneObject | null | undefined, b: SceneObject | null | undefined): boolean {
    if (!a || !b || isNull(a) || isNull(b)) return false
    try {
      return a.isSame(b)
    } catch (error) {
      return a === b
    }
  }

  /** A spare must be small: each splice copies it to the CPU three times (name, mix, tile). */
  private spareFits(texture: Texture): boolean {
    try {
      const width = texture.getWidth()
      const height = texture.getHeight()
      if (Math.max(width, height) <= MAX_SPARE_PX) return true
      print("[BR] spare " + texture.name + " is " + width + "×" + height + ": too large, skipped (use 1024 px or less)")
      return false
    } catch (error) {
      return true
    }
  }

  private found(thing: unknown): string {
    return thing ? "found" : "missing"
  }

  private clock(startedAt: number | null): string {
    if (startedAt === null) return "0:00"
    const seconds = Math.max(0, Math.floor(getTime() - startedAt))
    const s = seconds % 60
    return Math.floor(seconds / 60) + ":" + (s < 10 ? "0" : "") + s
  }

  private onDestroyed(): void {
    this.destroyed = true
    this.guard("compass intro cleanup", () => this.compassIntro.stop())
    this.guard("atom.clearDirectionCue", () => this.atomRumble?.clearDirectionCue())
    this.guard("portal feedback.stop", () => this.portalFeedback?.stop())
    for (const unsubscribe of this.unsubscribers) {
      try {
        unsubscribe()
      } catch (error) {
        // The other module is already gone.
      }
    }
    this.unsubscribers = []
    this.destroyTrophy()
    this.destroyFallbackAnchor()
    for (const object of this.createdObjects) {
      if (object && !isNull(object)) {
        try {
          object.destroy()
        } catch (error) {
          // Already destroyed with the scene.
        }
      }
    }
    this.createdObjects = []
  }
}
