import {FlexDirection} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {PlaceholderSound} from "../Sound/PlaceholderSound"
import {BR_COLOUR, BR_MOTION, BR_SIZE, BRLazyFollow, brButton, brHeadPose, brLayout, brMono} from "../UI/BRTheme"
import {AppStage} from "./BendRealityTypes"

/**
 * DirectorPanel: the operator's off-camera shortcuts for rehearsals and the film (loop brief §3.7, §4.5).
 *
 * Every button lands on the same AppController entry point the flow uses (DirectorTarget); there are no special
 * paths. It opens from FlowHUD's onDirectorRequested (a 2 s long pinch on the step tag or the wordmark), which
 * AppController wires to toggle(). Hidden by default; `startOpen` opens it on start for Preview. Never in the film
 * frame unless someone opens it. Opening it never fires anything.
 */

const TAG = "[Director]"

/** Operator-only labels (never filmed), so they stay here rather than in BR_COPY. */
const LABELS = {
  registerWall: "Register wall",
  cachedShape: "Cached shape",
  testTextures: "Test textures",
  pinSeed: "Pin seed",
  forceSignal: "Force signal",
  openRift: "Open rift here",
  replayPayoff: "Replay payoff",
  nextEffect: "Next effect",
  reset: "Reset",
  close: "Close",
  header: "DIRECTOR",
  noTarget: "NO TARGET ATTACHED",
  registering: "REGISTERING WALL…",
}

// Layout, in scan-panel units (the panel is scaled distanceCm / 80). Four rows 4.6 apart, the block centred on the gaze.
const HEADER_Y = 11.9
const STATUS_Y = 9.3
const ROW_Y = [4.7, 0.1, -4.5, -9.1]
const BUTTON_WIDTH = 11
const BUTTON_GAP = 1.5
const ROW_WIDTH = 3 * BUTTON_WIDTH + 2 * BUTTON_GAP
const SIZE_HEADER = Math.round(BR_SIZE.body * 0.65) // 27
const SIZE_STATUS = Math.round(BR_SIZE.body * 0.5) // 21
/** The status line refreshes this often while open (s). */
const STATUS_PERIOD = 0.5
/** A second press of the same button this soon after the first is ignored (the simulated hand can fire twice). */
const REPEAT_GUARD_S = 0.5

/** What the Director drives. AppController implements it; DirectorPanel never imports AppController. */
export interface DirectorTarget {
  readonly stage: AppStage
  registerWall(): Promise<boolean>
  useCachedShape(): void
  useSpareTextures(): void
  /** The pinned seed, or null = random again. */
  togglePinnedSeed(): number | null
  forceSignal(): void
  openRiftHere(): void
  replayPayoff(): void
  /** Next payoff effect (PayoffDeck); replays at once in Emerge, Payoff or Caught. */
  nextPayoff(): void
  reset(): void
  /** One mono status line (stage, shape, hybrid, seed, wall, payoff effect). */
  describe(): string
}

@component
export class DirectorPanel extends BaseScriptComponent {
  @input
  @hint("Open the panel on start (Preview click-throughs). Off for the film")
  startOpen: boolean = false

  @input
  @hint("Distance ahead of the eyes (cm); the panel is centred on the gaze")
  distanceCm: number = 55

  @input
  @hint("Shown in the header, so takes can be matched to a build")
  buildLabel: string = "film-1100"

  private target: DirectorTarget | null = null
  private built = false
  private disposed = false
  private wantOpen = false
  private shown = false
  private registering = false
  private statusClock = 0
  private updateErrorLogged = false
  private lastPress: {label: string; at: number} = {label: "", at: -1}

  private root: SceneObject
  private follow: BRLazyFollow
  private statusText: Text
  private feedback?: PlaceholderSound

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.onStart())
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
    this.createEvent("OnDestroyEvent").bind(() => {
      this.disposed = true
    })
  }

  /** The thing every button drives (AppController). Safe before this component's OnStart. */
  attach(target: DirectorTarget): void {
    this.target = target ?? null
    this.refreshStatus()
  }

  /** Shows the panel in front of the wearer. Fires nothing. Safe before OnStart (it opens once built). */
  open(): void {
    if (!this.wantOpen) print(`${TAG} Open`)
    this.wantOpen = true
    this.apply()
  }

  /** Hides the panel. Safe any time, any number of times. */
  close(): void {
    if (this.wantOpen) print(`${TAG} Close`)
    this.wantOpen = false
    this.apply()
  }

  toggle(): void {
    if (this.wantOpen) this.close()
    else this.open()
  }

  get isOpen(): boolean {
    return this.wantOpen
  }

  // -------------------------------------------------------------------- build

  private onStart(): void {
    if (this.built || this.disposed) return
    this.feedback = new PlaceholderSound(this.sceneObject, ["press", "error"])
    if (this.startOpen) this.wantOpen = true
    try {
      this.build()
    } catch (error) {
      print(`${TAG} Build failed, the Director is unavailable: ${error}`)
      if (this.root) this.root.enabled = false
      return
    }
    this.built = true
    this.root.enabled = false
    this.shown = false
    print(`${TAG} Ready (${this.buildLabel || "no build label"})${this.wantOpen ? ", open" : ""}`)
    this.apply()
  }

  private build(): void {
    const distance = this.distance()
    const root = child("Director panel", this.sceneObject)
    root.getTransform().setWorldScale(vec3.one().uniformScale(distance / BR_SIZE.panelDistance))
    this.root = root
    this.follow = new BRLazyFollow(root.getTransform(), distance, 0, BR_MOTION.follow)

    const header = child("Director header", root)
    header.getTransform().setLocalPosition(new vec3(0, HEADER_Y, 0))
    const headerText = brMono(header, SIZE_HEADER, BR_COLOUR.fog, ROW_WIDTH, 2.6)
    headerText.horizontalOverflow = HorizontalOverflow.Shrink
    headerText.text = LABELS.header + (this.buildLabel ? " · " + this.buildLabel.toUpperCase() : "")

    const status = child("Director status", root)
    status.getTransform().setLocalPosition(new vec3(0, STATUS_Y, 0))
    this.statusText = brMono(status, SIZE_STATUS, BR_COLOUR.ink, ROW_WIDTH, 2.2)
    this.statusText.horizontalOverflow = HorizontalOverflow.Shrink
    this.statusText.text = ""

    // 3 × 3 + 1: the nine shortcuts (Secondary), then Close (Primary) on its own row.
    this.row(root, 0, [
      [LABELS.registerWall, () => this.registerWall()],
      [LABELS.cachedShape, () => this.call(LABELS.cachedShape, false, (t) => t.useCachedShape())],
      [LABELS.testTextures, () => this.call(LABELS.testTextures, true, (t) => t.useSpareTextures())],
    ])
    this.row(root, 1, [
      [LABELS.pinSeed, () => this.pinSeed()],
      [LABELS.forceSignal, () => this.call(LABELS.forceSignal, true, (t) => t.forceSignal())],
      [LABELS.openRift, () => this.call(LABELS.openRift, true, (t) => t.openRiftHere())],
    ])
    this.row(root, 2, [
      [LABELS.replayPayoff, () => this.call(LABELS.replayPayoff, true, (t) => t.replayPayoff())],
      [LABELS.nextEffect, () => this.call(LABELS.nextEffect, this.payoffOnStage(), (t) => t.nextPayoff())],
      [LABELS.reset, () => this.call(LABELS.reset, true, (t) => t.reset())],
    ])
    this.row(root, 3, [[LABELS.close, () => {
      this.feedback?.play("press")
      this.close()
    }]])
  }

  private row(root: SceneObject, index: number, buttons: [string, () => void][]): void {
    const row = child("Director row " + (index + 1), root)
    row.getTransform().setLocalPosition(new vec3(0, ROW_Y[index], 0))
    new CanvasController(row).ensure(new vec2(ROW_WIDTH, BR_SIZE.controlHeight))
    const layout = brLayout(row, ROW_WIDTH, BR_SIZE.controlHeight, FlexDirection.Row)
    layout.columnGap = BUTTON_GAP
    for (let i = 0; i < buttons.length; i++) {
      const [label, onPress] = buttons[i]
      brButton(row, label, onPress, label === LABELS.close ? "Primary" : "Secondary", BUTTON_WIDTH)
    }
    layout.refreshChildren()
  }

  // ------------------------------------------------------------------ buttons

  /**
   * Runs one shortcut on the target. Buttons that move the flow on close the panel first, so it is gone even if
   * the target throws.
   */
  private call(label: string, closes: boolean, action: (target: DirectorTarget) => void): void {
    const now = getTime()
    if (this.lastPress.label === label && now - this.lastPress.at < REPEAT_GUARD_S) {
      print(`${TAG} ${label} again within ${REPEAT_GUARD_S} s: ignored`)
      return
    }
    this.lastPress = {label, at: now}
    print(`${TAG} ${label}`)
    if (closes) this.close()
    const target = this.target
    if (!target) {
      print(`${TAG} ${label} ignored: no target attached`)
      this.refreshStatus()
      return
    }
    try {
      if (label !== LABELS.forceSignal && label !== LABELS.openRift) this.feedback?.play("press")
      action(target)
    } catch (error) {
      print(`${TAG} ${label} failed: ${error}`)
    }
    this.refreshStatus()
  }

  /** Next effect replays at once from these stages, so the panel closes like Replay payoff; earlier it stays open. */
  private payoffOnStage(): boolean {
    const stage = this.target ? this.target.stage : null
    return stage === AppStage.Emerge || stage === AppStage.Payoff || stage === AppStage.Caught
  }

  private registerWall(): void {
    print(`${TAG} ${LABELS.registerWall}`)
    const target = this.target
    if (!target) {
      print(`${TAG} ${LABELS.registerWall} ignored: no target attached`)
      return
    }
    if (this.registering) return
    this.registering = true
    this.feedback?.play("press")
    if (this.built) this.statusText.text = LABELS.registering
    let pending: Promise<boolean>
    try {
      pending = target.registerWall()
    } catch (error) {
      this.registering = false
      this.feedback?.play("error")
      print(`${TAG} ${LABELS.registerWall} failed: ${error}`)
      this.refreshStatus()
      return
    }
    if (!pending || typeof pending.then !== "function") {
      this.registering = false
      this.refreshStatus()
      return
    }
    pending.then(
      (ok) => {
        this.registering = false
        if (!ok) this.feedback?.play("error")
        print(`${TAG} Wall ${ok ? "registered" : "not found"}`)
        this.refreshStatus()
      },
      (error) => {
        this.registering = false
        this.feedback?.play("error")
        print(`${TAG} ${LABELS.registerWall} failed: ${error}`)
        this.refreshStatus()
      },
    )
  }

  private pinSeed(): void {
    print(`${TAG} ${LABELS.pinSeed}`)
    const target = this.target
    if (!target) {
      print(`${TAG} ${LABELS.pinSeed} ignored: no target attached`)
      return
    }
    try {
      const seed = target.togglePinnedSeed()
      this.feedback?.play("press")
      print(`${TAG} Seed ${seed === null || seed === undefined ? "random" : "pinned at " + seed}`)
    } catch (error) {
      print(`${TAG} ${LABELS.pinSeed} failed: ${error}`)
    }
    this.refreshStatus()
  }

  // ---------------------------------------------------------------- visibility

  private apply(): void {
    if (!this.built || this.disposed) return
    if (this.wantOpen === this.shown) return
    this.shown = this.wantOpen
    this.root.enabled = this.shown
    if (!this.shown) return
    this.follow.snap()
    try {
      this.follow.update(brHeadPose())
    } catch (error) {
      // No camera yet: the next frame places it.
    }
    this.statusClock = 0
    this.refreshStatus()
  }

  private refreshStatus(): void {
    if (!this.built || !this.shown || this.registering) return
    const target = this.target
    if (!target) {
      this.statusText.text = LABELS.noTarget
      return
    }
    try {
      this.statusText.text = target.describe() || String(target.stage ?? "")
    } catch (error) {
      this.statusText.text = String(target.stage ?? "")
    }
  }

  private onUpdate(): void {
    if (!this.built || !this.shown || this.disposed) return
    try {
      this.follow.update(brHeadPose())
      this.statusClock += getDeltaTime()
      if (this.statusClock >= STATUS_PERIOD) {
        this.statusClock = 0
        this.refreshStatus()
      }
    } catch (error) {
      if (!this.updateErrorLogged) print(`${TAG} Update failed (logged once): ${error}`)
      this.updateErrorLogged = true
    }
  }

  private distance(): number {
    return this.distanceCm > 0 ? this.distanceCm : 55
  }
}
