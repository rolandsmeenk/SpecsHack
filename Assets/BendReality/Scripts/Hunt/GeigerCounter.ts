import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {WallHit} from "../Core/BendRealityTypes"
import {BR_COPY, brHeadPose} from "../UI/BRTheme"
import {DosimeterUI} from "./DosimeterUI"
import {GeigerAim, GeigerAimSource, GeigerTarget} from "./GeigerTarget"
import {clamp, flatDirection, horizontalDistance, makeWallHit, signedYawDeg} from "./HuntMath"
import {WallSeeker} from "./WallSeeker"

/**
 * Fixed parts of the hunt (Docs: final.json → geiger). The four knobs worth tuning on the day are inputs.
 */
const GEIGER = {
  /** Background rate facing away (clicks per second). */
  rMin: 1,
  /** Low-pass on the yaw error (s). */
  errorTau: 0.08,
  /** Poisson gap draws, in units of 1/rate: T = clamp(−ln(1−U), 0.25, 2.2). */
  gapMin: 0.25,
  gapMax: 2.2,
  maxClicksPerFrame: 2,
  /** LOCK needs e ≤ lockDeg and d ≤ lockCm and a live wall, all held lockHold seconds (no hysteresis on the hold). */
  lockDeg: 12,
  lockHold: 0.6,
  /** ...and once locked, leaves LOCK only past e > unlockDeg or d > lockCm + unlockMarginCm (260 at the default 220). */
  unlockDeg: 20,
  unlockMarginCm: 40,
  /**
   * The live wall must be at most max(wallMaxCm, lockCm + wallMarginCm) from the head (250 at the default 220)
   * and within wallMatchCm of the target (horizontally).
   */
  wallMaxCm: 250,
  wallMarginCm: 30,
  wallMatchCm: 60,
  /** Bezel flashes with each click inside this error. */
  pulseDeg: 12,
  /** Chevrons show beyond this error; STRONG inside it. */
  strongDeg: 20,
  /** e ≤ strongDeg held this long → "Now walk." */
  strongHold: 0.8,
  /** "Now walk." stays up this long before the dial goes compact for the walk. */
  walkLineSeconds: 1.5,
  /** While walking, e > lostDeg for lostHold → "Lost it. Turn slowly." */
  lostDeg: 45,
  lostHold: 1.0,
  /** LOCK: roar this long, then dead silence, then onArrived. */
  roarSeconds: 1.0,
  collapseAfter: 0.6,
  silenceSeconds: 0.25,
  roarFadeIn: 0.3,
  /** "Open it here" after this long standing still (moving less than stillRadiusCm) without LOCK. */
  openHereAfter: 8,
  stillRadiusCm: 30,
  /** "Open it here" with no wall in view: a pretend upright wall this far ahead, this far below the eyes. */
  openHereCm: 150,
  openHereDropCm: 25,
  /** The rift's height on the wall: between these distances below the eyes. */
  riftBelowEyesMin: 10,
  riftBelowEyesMax: 45,
  /** At most one haptic level change per this many seconds. */
  hapticPeriod: 0.8,
  /** Fallback when the alarm clip is missing. */
  alarmSeconds: 1.2,
  alarmPeakCps: 40,
}

type GeigerState = "idle" | "alarm" | "hunting" | "locked" | "silence" | "arrived"

/** The optional AtomS3R mirror. Called duck-typed, never imported (see design → haptics). */
type HapticMirror = {setLevel?: (level: number) => void}

/** What startSignal() accepts: a GeigerAim, a WallHit, or any point with an optional wall normal. */
export type GeigerTargetInput = {position: vec3; normal?: vec3; source?: GeigerAimSource}

const CLICK_VOICES = 4

/**
 * GeigerCounter: the hunt's instrument. When the object is ready, startSignal() sounds the alarm; then clicks
 * speed up as the wearer turns toward the target (yaw error, log-Gaussian), and again as they walk toward it
 * (distance raises the ceiling). Arriving at the wall (LOCK) roars for a second, goes silent for 250 ms and
 * fires onArrived(WallHit) for the rift.
 *
 * Works with no Inspector wiring: the clips default to Audio/Geiger/, and GeigerTarget / WallSeeker are found on
 * this object (or added to it). Builds the dosimeter at runtime from BRTheme.
 *
 * Preview: set simulateReady, then either turn the Preview camera toward the signal, or set simYawDeg and
 * simDistanceCm (both ≥ 0 pretend there is a wall at the target, so simYawDeg 0 + simDistanceCm 150 locks).
 */
@component
export class GeigerCounter extends BaseScriptComponent {
  @input
  @hint("Click variants, one per voice (click_01–04). Empty = the generated Geiger clicks")
  clickClips: AudioTrackAsset[] = []

  @input
  @hint("LOCK roar loop. Empty = Audio/Geiger/roar_loop")
  @allowUndefined
  roarClip?: AudioTrackAsset

  @input
  @hint("SIGNAL alarm (1.2 s crescendo). Empty = Audio/Geiger/alarm")
  @allowUndefined
  alarmClip?: AudioTrackAsset

  @input
  @hint("LOCK sting (rise into a thunk). Empty = Audio/Geiger/lock")
  @allowUndefined
  lockClip?: AudioTrackAsset

  @input
  @hint("Sub whoomp played with onArrived. Empty = Audio/Geiger/portal_open")
  @allowUndefined
  portalOpenClip?: AudioTrackAsset

  @input
  @hint("Play the whoomp when onArrived fires. Turn off if the portal plays its own")
  playPortalSound: boolean = true

  @input
  @hint("Overall Geiger volume (each click also varies 0.75–1.0)")
  volume: number = 1

  /** Silent clicks (AppController sets it when the heartbeat guides the hunt). The bezel still flashes; alarm, roar and sting still sound. */
  clicksMuted = false

  @input
  @hint("Where the signal comes from. Empty = the GeigerTarget on this object (added if missing)")
  @allowUndefined
  geigerTarget?: GeigerTarget

  @input
  @hint("Live wall finder. Empty = the WallSeeker on this object (added if missing)")
  @allowUndefined
  wallSeeker?: WallSeeker

  @input
  @hint("Optional haptic mirror: any script with setLevel(0..3). Called at most every 0.8 s")
  @allowUndefined
  hapticMirror?: ScriptComponent

  @input
  @hint("Width of the turn response (degrees): smaller = sharper peak")
  sigmaDeg: number = 50

  @input
  @hint("Peak clicks per second on the heading, 6 m or more from the wall")
  rMaxFar: number = 10

  @input
  @hint("Peak clicks per second on the heading, 2 m from the wall")
  rMaxNear: number = 30

  @input
  @hint("LOCK when the wall is this close (horizontal cm). LOCK lets go 40 cm further out, and the live wall may be up to max(250, lockCm + 30) cm away")
  lockCm: number = 220

  @input
  @hint("Build the dosimeter dial (CPM, status, chevrons, bezel)")
  showDosimeter: boolean = true

  @input
  @hint("Dial distance ahead of the eyes (cm)")
  dialDistanceCm: number = 60

  @input
  @hint("Dial angle below the gaze (degrees). The design said 18°, but the Specs display ends about 16° below the gaze, so 11° keeps the whole dial in view")
  dialDropDeg: number = 11

  @input
  @hint("Show the instruction line above the dial (turn off once FlowHUD owns the copy)")
  showCopyLine: boolean = true

  @input
  @hint("Space Mono Bold for the readout and status word. Empty = the default font")
  @allowUndefined
  monoFont?: Font

  @input
  @hint("Debug: pretend yaw error in degrees (positive = target on the left). −1 = off. Also applies on device (logs a warning): set back to −1 before building")
  simYawDeg: number = -1

  @input
  @hint("Debug: pretend horizontal distance to the target (cm). −1 = off. In Preview, with simYawDeg ≥ 0 too, it also pretends a wall at the target. Also applies on device (logs a warning): set back to −1 before building")
  simDistanceCm: number = -1

  @input
  @hint("Debug: start the signal by itself a second after the Lens starts, with a fallback target")
  simulateReady: boolean = false

  @input
  @hint("Preview only: a pretend wall this far along the target bearing (cm), inside GeigerTarget's 300 cm snap range so the fallback target snaps onto it. −1 = none. Ignored on device")
  debugFakeWallCm: number = 280

  @input
  @hint("Log the hunt once a second")
  debugLog: boolean = false

  private lockEvent = new Event<WallHit>()
  private unlockEvent = new Event<void>()
  private arrivedEvent = new Event<WallHit>()

  /**
   * LOCK: the wearer is at the wall (or pressed "Open it here"). The hit is the wall they locked on.
   * Can fire more than once in a hunt: each onLock is followed by onUnlock (lost it during the roar) or onArrived,
   * unless stop() is called first. Treat onArrived as the only commit point.
   */
  readonly onLock: PublicApi<WallHit> = this.lockEvent.publicApi()
  /** LOCK was lost during the roar (turned or stepped away): undo whatever onLock did. The hunt carries on. */
  readonly onUnlock: PublicApi<void> = this.unlockEvent.publicApi()
  /** After the roar and 250 ms of silence: where to open the rift (on the wall, normal toward the wearer). */
  readonly onArrived: PublicApi<WallHit> = this.arrivedEvent.publicApi()

  private state: GeigerState = "idle"
  private started = false
  /** startSignal() called before this component's OnStartEvent: run it from there (voices and dial are ready then). */
  private pendingStart?: {target?: GeigerTargetInput}
  private stateSince = 0
  private generation = 0
  private editor = false
  private disposed = false
  private aim?: GeigerAim
  private errorDeg = 180
  private signedDeg = 0
  private distanceCm = 0
  private rate = 0
  private acc = 0
  private threshold = 1
  private holding = false
  private holdFor = 0
  private strongFor = 0
  private lostFor = 0
  private walking = false
  private walkSince = 0
  private forced = false
  private collapsed = false
  private lockHit?: WallHit
  private stillAnchor = vec3.zero()
  private stillSince = 0
  private alarmSeconds = GEIGER.alarmSeconds
  private lockSeconds = GEIGER.roarSeconds
  private logAt = 0
  private voicesReady = false
  private clickVoices: AudioComponent[] = []
  private clickOrder: number[] = []
  private clickCursor = 0
  private loopVoice?: AudioComponent
  private oneShotVoice?: AudioComponent
  private portalClip?: AudioTrackAsset
  private alarmTrack?: AudioTrackAsset
  private lockTrack?: AudioTrackAsset
  private roarTrack?: AudioTrackAsset
  private ui?: DosimeterUI
  private hapticSent = 0
  private hapticAt = -Infinity

  onAwake(): void {
    this.editor = global.deviceInfoSystem.isEditor()
    this.createEvent("OnStartEvent").bind(() => this.onStart())
    this.createEvent("UpdateEvent").bind(() => this.tick())
    this.createEvent("OnDestroyEvent").bind(() => {
      this.disposed = true
      this.generation++
      this.stopVoices()
      this.wallSeeker?.stop()
    })
  }

  /** True from startSignal() until onArrived fires or stop() is called. */
  get isRunning(): boolean {
    return this.pendingStart !== undefined
      || this.state === "alarm" || this.state === "hunting" || this.state === "locked" || this.state === "silence"
  }

  /** The current target (after any snap onto a real wall). */
  get currentAim(): GeigerAim | undefined {
    return this.aim
  }

  /** Clicks per second right now (0 when not hunting). */
  get clicksPerSecond(): number {
    return this.state === "hunting" ? this.rate : 0
  }

  /**
   * Sounds the alarm and starts the hunt. `target` defaults to GeigerTarget.resolveTarget(): the registered wall,
   * else a fallback bearing 150° to a random side. Restarts if already running.
   */
  startSignal(target?: GeigerTargetInput): void {
    if (!this.started) {
      // Too early (another script's onAwake/OnStart ran first): playbackMode belongs in OnStartEvent and the dial
      // doesn't exist yet, so this runs from this component's own OnStartEvent, later the same frame.
      this.pendingStart = {target}
      print("[Geiger] SIGNAL requested before start: running it at OnStartEvent")
      return
    }
    this.pendingStart = undefined
    this.ensureVoices()
    this.reset()
    const pose = brHeadPose()
    const now = getTime()
    this.aim = target
      ? {position: target.position, normal: target.normal, source: target.source ?? "given"}
      : this.targetSource().resolveTarget()
    this.state = "alarm"
    this.stateSince = now
    this.stillAnchor = pose.position
    this.stillSince = now
    const bearing = flatDirection(this.aim.position.sub(pose.position))
    const gaze = flatDirection(pose.forward)
    this.signedDeg = bearing && gaze ? signedYawDeg(gaze, bearing) : 180
    this.errorDeg = Math.abs(this.signedDeg)
    if (!this.editor && (this.simYawDeg >= 0 || this.simDistanceCm >= 0)) {
      print("[Geiger] WARNING: debug inputs on device: simYawDeg " + this.simYawDeg + ", simDistanceCm "
        + this.simDistanceCm + " replace the real heading/distance. Set both to −1 before building")
    }

    const seeker = this.seeker()
    seeker.clearFakeWall()
    if (this.editor && this.debugFakeWallCm > 0 && bearing) {
      // Preview has no depth: stand a pretend wall on the target (registered or given) or along its bearing.
      const known = this.aim.normal !== undefined
      const point = known ? this.aim.position : pose.position.add(bearing.uniformScale(this.debugFakeWallCm))
      seeker.setFakeWall(point, this.aim.normal ?? bearing.uniformScale(-1))
    }
    seeker.start()

    this.alarmSeconds = this.play(this.oneShotVoice, this.alarmTrack) ?? GEIGER.alarmSeconds
    if (this.ui) {
      this.ui.show()
      this.ui.setStatus("SIGNAL")
      this.ui.setLine(BR_COPY.signal)
      this.ui.setReading(0)
    }
    print("[Geiger] SIGNAL: target " + this.aim.source + ", "
      + Math.round(horizontalDistance(pose.position, this.aim.position)) + " cm away, "
      + Math.round(this.errorDeg) + "° off the gaze")
  }

  /**
   * Stops everything: no sound, no rays, dial hidden. onArrived won't fire. After onArrived it only marks the
   * counter idle, so the rift's whoomp (started just before onArrived) plays out even if a handler calls stop().
   */
  stop(): void {
    this.pendingStart = undefined
    if (this.state === "idle") return
    if (this.state === "arrived") {
      this.state = "idle"
      return
    }
    this.reset()
    print("[Geiger] Stopped")
  }

  /**
   * "Open it here": opens on the wall in the gaze, else on a pretend upright wall 150 cm ahead facing the wearer.
   * The dosimeter's button calls this after 8 s standing still; a Director button can call it any time.
   */
  openHere(): void {
    if (this.state !== "hunting" && this.state !== "alarm") return
    const pose = brHeadPose()
    const head = pose.position
    const ahead = flatDirection(pose.forward) ?? new vec3(0, 0, -1)
    const live = this.seeker().latest()
    const hit = live ?? makeWallHit(
      new vec3(head.x, head.y - GEIGER.openHereDropCm, head.z).add(ahead.uniformScale(GEIGER.openHereCm)),
      ahead.uniformScale(-1), head)
    print("[Geiger] Open it here: " + (live ? "wall in the gaze" : "pretend wall 150 cm ahead"))
    this.aim = {position: hit.position, normal: hit.normal, source: this.aim?.source ?? "given"}
    this.lock(hit, true)
  }

  /** Plays the rift's sub whoomp (for a portal module that times its own opening). */
  playPortalOpen(): void {
    this.ensureVoices()
    this.play(this.oneShotVoice, this.portalClip)
  }

  private onStart(): void {
    this.ensureVoices()
    if (this.showDosimeter && !this.ui) {
      this.ui = new DosimeterUI(this.sceneObject, {
        distanceCm: this.dialDistanceCm,
        dropDeg: this.dialDropDeg,
        monoFont: this.monoFont,
        showLine: this.showCopyLine,
        onOpenHere: () => this.openHere(),
      })
    }
    // Resolve (or add) the helpers now, so their own lifecycle starts before the signal does.
    this.targetSource()
    this.seeker()
    this.started = true
    print("[Geiger] Ready" + (this.simulateReady ? ": simulated signal in 1 s" : ""))
    if (this.pendingStart) {
      this.startSignal(this.pendingStart.target)
    } else if (this.simulateReady) {
      this.after(1, () => {
        if (this.state === "idle") this.startSignal()
      }, false)
    }
  }

  private tick(): void {
    const now = getTime()
    this.haptics(now)
    if (!this.isRunning || !this.aim) return
    const dt = getDeltaTime()
    const pose = brHeadPose()
    const head = pose.position

    if (this.state === "silence") return
    if (this.state !== "locked" || !this.forced) {
      this.aim = this.targetSource().trySnap(this.aim, this.seeker().latest(), head)
    }
    this.measure(pose.forward, head, dt)

    if (this.state === "alarm") {
      const t = clamp((now - this.stateSince) / this.alarmSeconds, 0, 1)
      this.ui?.setReading(GEIGER.alarmPeakCps * t * 60)
      if (now - this.stateSince >= this.alarmSeconds) {
        this.state = "hunting"
        this.stateSince = now
        this.acc = 0
        this.threshold = this.drawGap()
        print("[Geiger] Hunting")
      }
    } else if (this.state === "hunting") {
      this.schedule(dt)
      this.hunt(dt, now, head)
    } else if (this.state === "locked") {
      this.whileLocked(now)
    }

    this.ui?.update()
    if (this.debugLog && now - this.logAt >= 1) {
      this.logAt = now
      const wall = this.liveHit()
      print("[Geiger] " + this.state + " e " + Math.round(this.errorDeg) + "° d " + Math.round(this.distanceCm)
        + " cm, " + this.rate.toFixed(1) + " cps, wall " + (wall ? Math.round(wall.distanceCm) + " cm" : "none")
        + ", target " + this.aim.source)
    }
  }

  /**
   * Flattened-gaze yaw error (low-passed) and horizontal distance to the target, or the debug overrides.
   * With no heading to measure (gaze straight up or down, or the head right over the target) the error holds its
   * last value rather than reading as "on target".
   */
  private measure(forward: vec3, head: vec3, dt: number): void {
    const aim = this.aim!
    const gaze = flatDirection(forward)
    const bearing = flatDirection(aim.position.sub(head))
    const signed = this.simYawDeg >= 0 ? this.simYawDeg : gaze && bearing ? signedYawDeg(gaze, bearing) : undefined
    if (signed !== undefined) {
      this.signedDeg = signed
      this.errorDeg += (Math.abs(signed) - this.errorDeg) * (1 - Math.exp(-dt / GEIGER.errorTau))
    }
    this.distanceCm = this.simDistanceCm >= 0 ? this.simDistanceCm : horizontalDistance(head, aim.position)
    this.rate = this.rateFor(this.errorDeg, this.distanceCm)
  }

  /**
   * rate = r_min·(r_max/r_min)^w(e), with w(e) = exp(−(e/σ)²) and r_max = rMaxFar + (rMaxNear − rMaxFar)·p(d),
   * p(d) = clamp((600 − d)/400, 0, 1). Far: 10/8.2/5.0/2.8/1.7/1.1/1.0 cps at e = 0/15/30/45/60/90/180°.
   */
  private rateFor(errorDeg: number, distanceCm: number): number {
    const w = Math.exp(-Math.pow(errorDeg / Math.max(1, this.sigmaDeg), 2))
    const p = clamp((600 - distanceCm) / 400, 0, 1)
    const rMax = Math.max(GEIGER.rMin, this.rMaxFar + (this.rMaxNear - this.rMaxFar) * p)
    return GEIGER.rMin * Math.pow(rMax / GEIGER.rMin, w)
  }

  /** Non-uniform Poisson: acc += rate·dt; a click each time acc passes the drawn gap; at most 2 per frame. */
  private schedule(dt: number): void {
    this.acc += this.rate * dt
    let fired = 0
    while (this.acc >= this.threshold && fired < GEIGER.maxClicksPerFrame) {
      this.acc -= this.threshold
      this.threshold = this.drawGap()
      this.click()
      fired++
    }
    // After a frame hitch, don't let a backlog machine-gun the next frames.
    if (this.acc > this.threshold) this.acc = this.threshold
  }

  private drawGap(): number {
    return clamp(-Math.log(1 - Math.random()), GEIGER.gapMin, GEIGER.gapMax)
  }

  /** One click: the next voice in the shuffled round-robin, volume 0.75–1.0, and the bezel flash with it. */
  private click(): void {
    if (this.clickOrder.length > 0) {
      const voice = this.clickVoices[this.clickOrder[this.clickCursor]]
      this.clickCursor++
      if (this.clickCursor >= this.clickOrder.length) this.shuffleClicks()
      if (voice && voice.audioTrack && !this.clicksMuted) {
        voice.volume = (0.75 + 0.25 * Math.random()) * this.volume
        if (voice.isPlaying()) voice.stop(false)
        voice.play(1)
      }
    }
    if (this.errorDeg < GEIGER.pulseDeg) this.ui?.pulse()
  }

  private hunt(dt: number, now: number, head: vec3): void {
    const strong = this.errorDeg <= GEIGER.strongDeg
    if (strong) {
      this.strongFor += dt
      this.lostFor = 0
    } else {
      this.strongFor = 0
      this.lostFor = this.walking && this.errorDeg > GEIGER.lostDeg ? this.lostFor + dt : 0
    }
    if (!this.walking && this.strongFor >= GEIGER.strongHold) {
      this.walking = true
      this.walkSince = now
      // The hunt is moving again: withdraw "Open it here" and restart the stillness clock.
      this.stillAnchor = head
      this.stillSince = now
      this.ui?.showOpenHere(false)
      this.ui?.setLine(BR_COPY.huntWalk)
    }
    if (this.walking && now - this.walkSince >= GEIGER.walkLineSeconds) this.ui?.setCompact(true)
    if (this.walking && this.lostFor >= GEIGER.lostHold) {
      this.walking = false
      this.ui?.setCompact(false)
      this.ui?.setLine(BR_COPY.signalLost)
    }

    if (this.ui) {
      this.ui.setStatus(strong ? "STRONG" : "SEARCHING")
      this.ui.setSteer(this.signedDeg, !strong)
      this.ui.setReading(this.rate * 60)
    }

    // LOCK: e ≤ 12°, d ≤ lockCm and a live wall ≤ wallMaxCm away within 60 cm of the target, all held 0.6 s.
    // The hold resets the moment any of them fails; the 20° / lockCm + 40 hysteresis applies only once locked.
    const wall = this.matchingWall()
    const inside = this.errorDeg <= GEIGER.lockDeg && this.distanceCm <= this.lockCm
    this.holding = !!wall && inside
    if (this.holding) {
      this.holdFor += dt
      this.lockHit = wall
      if (this.holdFor >= GEIGER.lockHold) {
        this.lock(wall!, false)
        return
      }
    } else {
      this.holdFor = 0
    }

    // "Open it here" after standing still for a while without LOCK.
    if (horizontalDistance(this.stillAnchor, head) > GEIGER.stillRadiusCm) {
      this.stillAnchor = head
      this.stillSince = now
      if (this.ui?.openHereVisible) this.ui.showOpenHere(false)
    }
    if (this.ui && !this.ui.openHereVisible && now - this.stillSince >= GEIGER.openHereAfter) {
      this.ui.showOpenHere(true)
      print("[Geiger] Standing still " + GEIGER.openHereAfter + " s: offering Open it here")
    }
  }

  /** LOCK: roar (or, from the button, just the sting), the dial collapses, then silence and onArrived. */
  private lock(hit: WallHit, forced: boolean): void {
    this.state = "locked"
    this.stateSince = getTime()
    this.forced = forced
    this.collapsed = false
    this.lockHit = hit
    this.rate = 0
    if (this.ui) {
      this.ui.setStatus("LOCK")
      this.ui.setSteer(0, false)
      this.ui.showOpenHere(false)
      this.ui.setLine("")
      if (forced) {
        this.ui.collapse()
        this.collapsed = true
      }
    }
    const sting = this.play(this.oneShotVoice, this.lockTrack)
    if (!forced) this.play(this.loopVoice, this.roarTrack, -1, GEIGER.roarFadeIn)
    // From the button there's no roar: the sting is the whole LOCK.
    this.lockSeconds = forced ? (sting ?? GEIGER.roarSeconds) : GEIGER.roarSeconds
    print("[Geiger] LOCK " + Math.round(hit.distanceCm) + " cm from the wall" + (forced ? " (Open it here)" : ""))
    this.lockEvent.invoke(hit)
  }

  private whileLocked(now: number): void {
    const elapsed = now - this.stateSince
    if (!this.forced && (this.errorDeg > GEIGER.unlockDeg || this.distanceCm > this.unlockCm)) {
      // Turned or stepped away during the roar: back to the hunt. The sting's arrival thunk goes too.
      this.loopVoice?.stop(true)
      if (this.oneShotVoice?.isPlaying()) this.oneShotVoice.stop(true)
      this.state = "hunting"
      this.stateSince = now
      this.holding = false
      this.holdFor = 0
      this.walking = false
      this.strongFor = 0
      this.stillAnchor = brHeadPose().position
      this.stillSince = now
      if (this.ui) {
        this.ui.uncollapse()
        this.ui.setCompact(false)
        this.ui.setLine(BR_COPY.signalLost)
      }
      print("[Geiger] Lost LOCK")
      this.unlockEvent.invoke()
      return
    }
    if (!this.collapsed && elapsed >= GEIGER.collapseAfter) {
      this.collapsed = true
      this.ui?.collapse()
    }
    if (elapsed >= this.lockSeconds) this.arrive()
  }

  /** Dead silence for 250 ms, then onArrived with the rift's pose. */
  private arrive(): void {
    const hit = this.portalPose()
    this.state = "silence"
    this.stateSince = getTime()
    this.stopVoices()
    this.ui?.hide()
    this.after(GEIGER.silenceSeconds, () => {
      this.state = "arrived"
      this.seeker().stop()
      if (this.playPortalSound) this.play(this.oneShotVoice, this.portalClip)
      print("[Geiger] Arrived: rift at " + Math.round(hit.distanceCm) + " cm")
      this.arrivedEvent.invoke(hit)
    })
  }

  /**
   * The rift's pose: the live wall hit if it's within 60 cm of the target (fresh geometry beats a stored point),
   * else the hit LOCK used, else the stored target. Then slid along the wall to between 10 and 45 cm below the eyes.
   */
  private portalPose(): WallHit {
    const head = brHeadPose().position
    const aim = this.aim!
    const live = this.liveHit()
    const near = live && horizontalDistance(live.position, aim.position) <= GEIGER.wallMatchCm ? live : undefined
    const base = near ?? this.lockHit
    const bearing = flatDirection(aim.position.sub(head)) ?? new vec3(0, 0, -1)
    const position = base ? base.position : aim.position
    const normal = base ? base.normal : (aim.normal ?? bearing.uniformScale(-1))
    const y = clamp(position.y, head.y - GEIGER.riftBelowEyesMax, head.y - GEIGER.riftBelowEyesMin)
    const placed = new vec3(position.x, y, position.z)
    return {position: placed, normal, distanceCm: placed.sub(head).length}
  }

  /** A live wall that counts toward LOCK: ≤ wallMaxCm (250 at the default lockCm) from the head, within 60 cm of the target. */
  private matchingWall(): WallHit | undefined {
    const live = this.liveHit()
    if (!live || !this.aim) return undefined
    if (live.distanceCm > this.wallMaxCm) return undefined
    return horizontalDistance(live.position, this.aim.position) <= GEIGER.wallMatchCm ? live : undefined
  }

  /** LOCK's exit distance follows the lockCm input: 260 cm at the default 220. */
  private get unlockCm(): number {
    return this.lockCm + GEIGER.unlockMarginCm
  }

  /** The farthest live wall that can LOCK, also following lockCm: 250 cm at the default 220. */
  private get wallMaxCm(): number {
    return Math.max(GEIGER.wallMaxCm, this.lockCm + GEIGER.wallMarginCm)
  }

  /**
   * WallSeeker's latest hit. In Preview with simDistanceCm set, its distance is the simulated one; with
   * simYawDeg set as well, the wall is simply at the target.
   */
  private liveHit(): WallHit | undefined {
    const real = this.seeker().latest()
    if (!this.editor || this.simDistanceCm < 0 || !this.aim) return real
    if (this.simYawDeg >= 0) {
      const head = brHeadPose().position
      const normal = this.aim.normal ?? (flatDirection(head.sub(this.aim.position)) ?? new vec3(0, 0, 1))
      return {position: this.aim.position, normal, distanceCm: this.simDistanceCm}
    }
    return real ? {position: real.position, normal: real.normal, distanceCm: this.simDistanceCm} : undefined
  }

  /** Haptic level: nothing beyond 45°, 1 within 45°, 2 within 20°, 3 at LOCK. Sent on change, ≤ every 0.8 s. */
  private haptics(now: number): void {
    const mirror = this.hapticMirror as unknown as HapticMirror | undefined
    if (!mirror || typeof mirror.setLevel !== "function") return
    let level = 0
    if (this.state === "locked") level = 3
    else if (this.state === "hunting" || this.state === "alarm") {
      level = this.errorDeg > GEIGER.lostDeg ? 0 : this.errorDeg > GEIGER.strongDeg ? 1 : 2
    }
    if (level === this.hapticSent || now - this.hapticAt < GEIGER.hapticPeriod) return
    this.hapticSent = level
    this.hapticAt = now
    try {
      mirror.setLevel(level)
    } catch (error) {
      print("[Geiger] Haptic mirror failed: " + String(error))
    }
  }

  private reset(): void {
    this.generation++
    this.state = "idle"
    this.stopVoices()
    this.seeker().stop()
    this.seeker().clearFakeWall()
    this.ui?.hide()
    this.rate = 0
    this.acc = 0
    this.holding = false
    this.holdFor = 0
    this.strongFor = 0
    this.lostFor = 0
    this.walking = false
    this.forced = false
    this.collapsed = false
    this.lockHit = undefined
  }

  // ---------------------------------------------------------------------------------------------------------
  // Audio: 4 click voices (round-robin, one variant each), 1 loop voice, 1 one-shot voice. Non-spatial.

  private ensureVoices(): void {
    if (this.voicesReady) return
    this.voicesReady = true
    const clips = this.clickClips && this.clickClips.length > 0 ? this.clickClips : this.defaultClicks()
    this.roarTrack = this.roarClip ?? this.defaultClip("roar")
    this.alarmTrack = this.alarmClip ?? this.defaultClip("alarm")
    this.lockTrack = this.lockClip ?? this.defaultClip("lock")
    this.portalClip = this.portalOpenClip ?? this.defaultClip("portal")

    const holder = child("Geiger voices", this.sceneObject)
    for (let index = 0; index < CLICK_VOICES && clips.length > 0; index++) {
      this.clickVoices.push(this.voice(holder, clips[index % clips.length]))
    }
    this.loopVoice = this.voice(holder, this.roarTrack)
    this.oneShotVoice = this.voice(holder)
    this.shuffleClicks()
    print("[Geiger] " + this.clickVoices.length + " click voices, LowLatency")
  }

  private voice(holder: SceneObject, track?: AudioTrackAsset): AudioComponent {
    const audio = holder.createComponent("Component.AudioComponent")
    if (track) audio.audioTrack = track
    audio.volume = this.volume
    try {
      // Script-only, and Specs defaults every AudioComponent to LowPower (latency): the clicks must be tight.
      audio.playbackMode = Audio.PlaybackMode.LowLatency
    } catch (error) {
      if (!this.editor) print("[Geiger] LowLatency unavailable: " + String(error))
    }
    return audio
  }

  /** Plays `track` on `voice`; returns its length in seconds (undefined if there's nothing to play). */
  private play(voice: AudioComponent | undefined, track: AudioTrackAsset | undefined, loops: number = 1,
    fadeIn: number = 0): number | undefined {
    if (!voice || !track) return undefined
    try {
      if (voice.isPlaying()) voice.stop(false)
      voice.audioTrack = track
      voice.volume = this.volume
      voice.fadeInTime = fadeIn
      voice.fadeOutTime = 0.05
      voice.play(loops)
      return voice.duration > 0 ? voice.duration : undefined
    } catch (error) {
      print("[Geiger] Couldn't play " + track.name + ": " + String(error))
      return undefined
    }
  }

  private stopVoices(): void {
    for (const voice of this.clickVoices) {
      if (voice.isPlaying()) voice.stop(false)
    }
    if (this.loopVoice?.isPlaying()) this.loopVoice.stop(false)
    if (this.oneShotVoice?.isPlaying()) this.oneShotVoice.stop(false)
  }

  /** A fresh order for the next round of the four voices, never repeating the variant just played. */
  private shuffleClicks(): void {
    const last = this.clickOrder.length > 0 ? this.clickOrder[this.clickOrder.length - 1] : -1
    const order = this.clickVoices.map((_, index) => index)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const swap = order[i]
      order[i] = order[j]
      order[j] = swap
    }
    if (order.length > 1 && order[0] === last) {
      const swap = order[0]
      order[0] = order[1]
      order[1] = swap
    }
    this.clickOrder = order
    this.clickCursor = 0
  }

  private defaultClicks(): AudioTrackAsset[] {
    try {
      return [
        requireAsset("../../Audio/Geiger/click_01.wav") as AudioTrackAsset,
        requireAsset("../../Audio/Geiger/click_02.wav") as AudioTrackAsset,
        requireAsset("../../Audio/Geiger/click_03.wav") as AudioTrackAsset,
        requireAsset("../../Audio/Geiger/click_04.wav") as AudioTrackAsset,
      ].filter((clip) => !!clip)
    } catch (error) {
      print("[Geiger] Click clips missing from Audio/Geiger: " + String(error))
      return []
    }
  }

  private defaultClip(name: "roar" | "alarm" | "lock" | "portal"): AudioTrackAsset | undefined {
    try {
      switch (name) {
        case "roar":
          return requireAsset("../../Audio/Geiger/roar_loop.wav") as AudioTrackAsset
        case "alarm":
          return requireAsset("../../Audio/Geiger/alarm.wav") as AudioTrackAsset
        case "lock":
          return requireAsset("../../Audio/Geiger/lock.wav") as AudioTrackAsset
        case "portal":
          return requireAsset("../../Audio/Geiger/portal_open.wav") as AudioTrackAsset
      }
    } catch (error) {
      print("[Geiger] " + name + " clip missing from Audio/Geiger: " + String(error))
    }
    return undefined
  }

  // ---------------------------------------------------------------------------------------------------------

  private targetSource(): GeigerTarget {
    if (!this.geigerTarget) {
      this.geigerTarget = (this.sceneObject.getComponent(GeigerTarget.getTypeName()) as GeigerTarget)
        ?? (this.sceneObject.createComponent(GeigerTarget.getTypeName()) as GeigerTarget)
    }
    return this.geigerTarget
  }

  private seeker(): WallSeeker {
    if (!this.wallSeeker) {
      this.wallSeeker = (this.sceneObject.getComponent(WallSeeker.getTypeName()) as WallSeeker)
        ?? (this.sceneObject.createComponent(WallSeeker.getTypeName()) as WallSeeker)
    }
    return this.wallSeeker
  }

  /** A delayed callback, dropped if the hunt was stopped or restarted in the meantime (unless `guarded` is false). */
  private after(seconds: number, callback: () => void, guarded: boolean = true): void {
    const generation = this.generation
    const timer = this.createEvent("DelayedCallbackEvent")
    timer.bind(() => {
      this.removeEvent(timer)
      if (this.disposed || (guarded && generation !== this.generation)) return
      callback()
    })
    timer.reset(seconds)
  }
}
