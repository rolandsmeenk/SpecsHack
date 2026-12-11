import {Asset as BRAsset, PayoffModule, WallHit} from "../Core/BendRealityTypes"
import {PlaceholderSound} from "../Sound/PlaceholderSound"
import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"
import {
  clamp01,
  cloneBudget,
  cloneModel,
  destroyObject,
  easeInCubic,
  easeInOutCubic,
  easeOutBack,
  HeadPose,
  headPose,
  lookRotation,
  makeRoot,
  PayoffClock,
  SeededRandom,
  WallBasis,
  wallBasis,
  wallPoint,
} from "./PayoffKit"

/**
 * FaceBomb: "everybody's face nearby gets that asset placed in front of them". A payoff effect for PayoffDeck (put it
 * on BR_Payoffs → BR_FaceBomb). Real-scale copies of the caught object; the weirdness is where they end up.
 *
 * Second by second (defaults):
 * - 0 s     play(): one Head tracker per face index 0..maxFaces−1 (4), each on its own object under the world camera,
 *           attached at Candide Center (Specs supports only Candide Center and the eyeballs). Copies share
 *           asset.material; no material is cloned.
 * - any time a face is found: a copy (longest side copyScaleCm, 20 cm) pops in with a back-out (0.35 s), its centre
 *           offsetCm (12 cm) in front of the face centre on the line to the wearer, turned to face the wearer, with a
 *           gentle bob (±1.5 cm) and sway (±18°). It follows the face (smoothed). When the face is lost for 0.25 s the
 *           copy shrinks away (0.25 s); if the face comes back, the same copy pops in again.
 * - 1.5 s   if no face has had a copy for faceWaitSeconds (1.5 s): up to orbitCount (6) copies, real size (25 cm),
 *           come out of the rift one every 0.25 s, pop in, and drift out over 1.1 s in a little arc to their own
 *           orbit round the wearer (orbitRadiusCm 90 ± 12 cm, eye level −15..+8 cm, all going the same way at about
 *           0.3 rad/s ± 8 %, each with its own slow spin, tilt and bob). They start as an open fan (240° arc, the line
 *           of sight to the rift left clear), so it reads as things drifting round you, not a UI ring. The orbit's
 *           centre follows the wearer's head slowly. A face found later still gets a copy (one is kept in reserve;
 *           past the budget, a circling copy is taken for it).
 * - 4.8 s   done() (once). Everything stays: copies keep following faces and circling through the Caught card.
 * - stop()  removes every Head tracker at once (face tracking stops), then the copies shrink over 0.25 s and the root
 *           is destroyed. A second play() or the component's destruction removes everything immediately.
 *
 * Contract (PayoffModule in BendRealityTypes.ts, Docs/INTEGRATION.md §11): done() once by about 5 s, never inside
 * play(); stop() idempotent and safe mid-play; never touches asset.model (cloneModel copies only, at most
 * cloneBudget(asset, maxFaces + orbitCount)); every timer runs on a PayoffClock; everything under one scene-root
 * parent, except the trackers, which must sit under the camera (face poses are camera-relative).
 *
 * Face tracking is believed only when it makes sense: the tracker's trackingStatus says found (or, if no tracking
 * event has come yet, its object is enabled and its pose is moving), and the face is 30–800 cm from the wearer and
 * roughly in front of them. Preview's simulated Specs room has no faces, so Preview shows the orbit fallback.
 */

const TAG = "[FaceBomb]"

/**
 * Input defaults, also used when an input arrives undefined, NaN, 0 or less (e.g. a stale 0 from the editor). The
 * @input defaults below are number literals on purpose: Lens Studio reads them from the source text.
 */
const DEFAULTS = {maxFaces: 4, copyScaleCm: 20, offsetCm: 12, faceWaitSeconds: 1.5, orbitCount: 6, orbitRadiusCm: 90, seed: 1105}
/** Upper limits for the inputs. */
const LIMITS = {maxFaces: 6, copyScaleCm: 80, offsetCm: 60, faceWaitSeconds: 4.5, orbitCount: 12, orbitRadiusCm: 250}

/** done() this long after play() (s). The deck forces it at 5.5 s and AppController's watchdog cuts at 6 s. */
const DONE_AFTER_S = 4.8
/** done() this soon when there is nothing to copy (s). */
const DONE_EMPTY_S = 1.0

/** Pop-in (back-out), shrink-away on a lost face, and shrink-away on stop() (s). */
const POP_S = 0.35
const SHRINK_S = 0.25
const EXIT_S = 0.25
/** A face must stay lost this long before its copy shrinks (s): face tracking flickers. */
const LOST_GRACE_S = 0.25
/** How fast a face copy follows its face (1/s): higher is snappier, lower is calmer. */
const FACE_FOLLOW_RATE = 14
/** A tracked face nearer or further than this from the wearer (cm), or this far off the gaze (dot), isn't believed. */
const FACE_MIN_CM = 30
const FACE_MAX_CM = 800
const FACE_MIN_DOT = 0.3
/** With no tracking event yet: the tracker must have moved this far off the camera (cm) and moved this recently (s). */
const POSE_MOVED_CM = 5
const POSE_STALE_S = 0.5
/** Face copies: bob (cm, Hz) and sway about world up (degrees, Hz). */
const FACE_BOB_CM = 1.5
const FACE_BOB_HZ = 0.5
const FACE_SWAY_DEG = 18
const FACE_SWAY_HZ = 0.2

/** Circling copies: real size (longest side, cm) and their spread of radius (cm) and height about eye level (cm). */
const ORBIT_SIZE_CM = 25
const ORBIT_MIN_RADIUS_CM = 40
const ORBIT_RADIUS_JITTER_CM = 12
const ORBIT_HEIGHT_MIN_CM = -15
const ORBIT_HEIGHT_MAX_CM = 8
/** Angular speed round the wearer (rad/s) and its spread (fraction). All go the same way round. */
const ORBIT_SPEED_RAD_S = 0.3
const ORBIT_SPEED_JITTER = 0.08
/** The first formation: an open fan this wide (degrees) round the rift's bearing, with this gap either side of it. */
const ORBIT_ARC_DEG = 240
const ORBIT_GAP_DEG = 18
/** One copy out of the rift every ORBIT_STAGGER_S; each drifts to its orbit over ORBIT_FLY_S in an arc this high. */
const ORBIT_STAGGER_S = 0.25
const ORBIT_FLY_S = 1.1
const ORBIT_LIFT_CM = 15
/** Copies leave the rift this far out of the wall (cm), scattered this much across it (cm). */
const ORBIT_SPAWN_OUT_CM = 12
const ORBIT_SPAWN_SPREAD_CM = 12
/** Each circling copy's own slow spin (rad/s), tilt (degrees) and bob (cm, Hz). */
const ORBIT_SPIN_MIN = 0.25
const ORBIT_SPIN_MAX = 0.7
const ORBIT_TILT_DEG = 14
const ORBIT_BOB_CM = 3
const ORBIT_BOB_HZ = 0.3
/** How fast the orbit's centre follows the wearer's head (1/s). */
const ORBIT_FOLLOW_RATE = 1.5

/** Used when the asset's size is missing (cm). */
const FALLBACK_SIZE_CM = 35
/** Smallest scale ever set (never 0: a zero scale makes a degenerate matrix). */
const MIN_SCALE = 0.001
const DEG = Math.PI / 180
const TWO_PI = Math.PI * 2

interface Settings {
  maxFaces: number
  copyScaleCm: number
  offsetCm: number
  faceWaitSeconds: number
  orbitCount: number
  orbitRadiusCm: number
  seed: number
}

interface StatusListener {
  event: event0<void>
  registration: EventRegistration
}

/** One face index: its Head tracker under the camera and, once found, its copy under our root. */
interface FaceSlot {
  index: number
  tracker: SceneObject | null
  trackerTransform: Transform | null
  head: Head | null
  listeners: StatusListener[]
  /** Set before the tracker is destroyed, so its last onStopped is ignored. */
  dead: boolean
  /** True once trackingStatus has fired at all; from then on its events alone say found or lost. */
  eventsSeen: boolean
  statusTracked: boolean
  /** The tracker's last camera-local position and when it last changed (for the no-events fallback). */
  lastLocal: vec3
  lastLocalChangeAt: number
  lastSeenAt: number
  shown: boolean
  denied: boolean
  copy: SceneObject | null
  transform: Transform | null
  /** The face centre (world cm), smoothed. */
  centre: vec3 | null
  /** Pop factor (0 hidden, 1 full size; overshoots a little while popping). */
  scale: number
  popAt: number
  popFrom: number
  shrinkAt: number
  shrinkFrom: number
  phase: number
}

/** A copy circling the wearer. Its random values are drawn when the orbit starts, so a seed gives the same take. */
interface Orbiter {
  index: number
  copy: SceneObject | null
  transform: Transform | null
  born: number
  /** Start angle from the rift's bearing (rad). */
  phi: number
  speed: number
  radius: number
  height: number
  yaw: number
  spin: number
  tilt: quat
  phase: number
  spawnX: number
  spawnY: number
  spawn: vec3
}

/** A copy caught by stop(): where it is, so it can shrink in place. */
interface Leaving {
  object: SceneObject
  transform: Transform
  centre: vec3
  rotation: quat
  scale: number
}

@component
export class FaceBomb extends BaseScriptComponent implements PayoffModule {
  @input
  @hint("Faces to track at once (4): one Head tracker per face index 0..n−1, under the world camera. Up to 6")
  maxFaces: number = 4

  @input
  @hint("Size of the copy in front of each face: its longest side, in cm (20)")
  copyScaleCm: number = 20

  @input
  @hint("How far the copy's centre floats in front of the face centre, toward the wearer, in cm (12)")
  offsetCm: number = 12

  @input
  @hint("Seconds with no face before copies drift out of the rift and circle the wearer instead (1.5)")
  faceWaitSeconds: number = 1.5

  @input
  @hint("Copies that circle the wearer when no face is found (6). Capped by cloneBudget")
  orbitCount: number = 6

  @input
  @hint("Distance of the circling copies from the wearer's head, in cm (90)")
  orbitRadiusCm: number = 90

  @input
  @hint("Random seed: the same seed gives the same take (1105)")
  seed: number = 1105

  private clock: PayoffClock | null = null
  /** A second clock for the shrink after stop(), so stop() can cancel the show's clock and still animate out. */
  private exitClock: PayoffClock | null = null
  private root: SceneObject | null = null
  private dying: SceneObject | null = null
  private asset: BRAsset | null = null
  private basis: WallBasis | null = null
  private settings: Settings = {...DEFAULTS}
  private random: SeededRandom = new SeededRandom(DEFAULTS.seed)
  private slots: FaceSlot[] = []
  private orbiters: Orbiter[] = []
  private onDone: (() => void) | null = null
  private playing = false
  private budget = 0
  private made = 0
  private halfHeight = FALLBACK_SIZE_CM / 2
  private faceScale = 1
  private orbitScale = 1
  private lastFaceAt = 0
  private facesFound = 0
  private orbitStarted = false
  private orbitStartAt = 0
  private orbitBearing = 0
  private orbitCentre: vec3 | null = null
  private statusWarned = false
  private attachWarned = false
  private feedback?: PlaceholderSound
  private nextAttachCue = 0

  onAwake(): void {
    this.ensureClocks()
    this.createEvent("OnStartEvent").bind(() => {
      this.feedback = new PlaceholderSound(this.sceneObject, ["faceAttach"])
    })
    // Bound before the clocks hook their own OnDestroyEvent, so this runs while they still work.
    this.createEvent("OnDestroyEvent").bind(() => this.stopNow(true))
  }

  // ---------------------------------------------------------------- PayoffModule

  play(asset: BRAsset, hit: WallHit, anchor: SceneObject, done: () => void): void {
    // A second play() replaces the first at once (no shrink: the new show starts straight away).
    this.stopNow(true)
    try {
      this.begin(asset, hit, anchor, done)
    } catch (error) {
      // Leave nothing behind (above all no face trackers), then let the deck stand another effect in.
      print(TAG + " play failed: " + String(error))
      this.stopNow(true)
      throw error
    }
  }

  /**
   * Removes every face tracker at once (face tracking stops), then shrinks the copies over 0.25 s and destroys them.
   * Safe at any moment and any number of times. Never touches asset.model.
   */
  stop(): void {
    this.stopNow(false)
  }

  // ---------------------------------------------------------------- show

  private begin(asset: BRAsset, hit: WallHit, anchor: SceneObject, done: () => void): void {
    const clock = this.ensureClocks()
    this.playing = true
    this.onDone = done
    clock.start()

    const settings = this.readInputs()
    this.settings = settings
    this.random = new SeededRandom(settings.seed)
    this.asset = asset
    this.basis = wallBasis(anchor, hit)
    this.root = makeRoot(this, "BR_FaceBombRoot")
    this.made = 0
    this.facesFound = 0
    this.lastFaceAt = 0
    this.orbitStarted = false
    this.orbitStartAt = 0
    this.orbitCentre = null

    // Copies are base-centred at their natural size (asset.sizeCm): scale each by size / longest side.
    const size = sizeOf(asset)
    const longest = Math.max(1, size.x, size.y, size.z)
    this.halfHeight = Math.max(1, size.y) / 2
    this.faceScale = settings.copyScaleCm / longest
    this.orbitScale = ORBIT_SIZE_CM / longest

    const hasModel = !!asset && !!asset.model && !isNull(asset.model)
    this.budget = hasModel ? cloneBudget(asset, settings.maxFaces + settings.orbitCount) : 0
    if (!hasModel || this.budget <= 0) {
      print(TAG + " play: no model to copy; done in " + DONE_EMPTY_S + " s")
      clock.after(DONE_EMPTY_S, () => this.finish())
      return
    }

    const camera = findCameraObject()
    if (camera) {
      for (let i = 0; i < settings.maxFaces; i++) this.slots.push(this.makeSlot(i, camera))
    } else {
      print(TAG + " no world camera found: no face tracking, the copies will circle you")
    }
    const trackers = this.slots.filter((slot) => slot.tracker !== null).length
    print(TAG + " play: " + trackers + " face tracker" + plural(trackers) + (camera ? " under " + camera.name : "") +
      ", up to " + this.budget + " copies; " + settings.copyScaleCm + " cm, " + settings.offsetCm +
      " cm in front of each face; with no face by " + settings.faceWaitSeconds + " s, " + settings.orbitCount +
      " circle you at " + settings.orbitRadiusCm + " cm (rift from the " + this.basis.source + ")")

    clock.onFrame((dt) => this.frame(dt))
    clock.after(DONE_AFTER_S, () => this.finish())
  }

  private frame(dt: number): void {
    const clock = this.clock
    if (!clock || !this.root) return
    const now = clock.elapsed
    const head = headPose()

    let anyFace = false
    for (const slot of this.slots) {
      if (this.updateFace(slot, head, now, dt)) anyFace = true
    }
    if (anyFace) this.lastFaceAt = now
    if (!this.orbitStarted && now - this.lastFaceAt >= this.settings.faceWaitSeconds) this.startOrbit(head, now)

    if (this.orbitCentre) {
      this.orbitCentre = vec3.lerp(this.orbitCentre, head.position, 1 - Math.exp(-ORBIT_FOLLOW_RATE * Math.max(0, dt)))
    }
    for (const orbiter of this.orbiters) this.poseOrbiter(orbiter, now)
  }

  /** One face: found → pop a copy in front of it; lost (after a grace) → shrink it away. True while its copy shows. */
  private updateFace(slot: FaceSlot, head: HeadPose, now: number, dt: number): boolean {
    const seen = this.faceSeen(slot, head, now)
    if (seen) {
      slot.lastSeenAt = now
      if (!slot.shown) {
        this.showFace(slot, seen, head, now)
      } else if (slot.centre) {
        slot.centre = vec3.lerp(slot.centre, seen, 1 - Math.exp(-FACE_FOLLOW_RATE * Math.max(0, dt)))
      }
    } else if (slot.shown && now - slot.lastSeenAt > LOST_GRACE_S) {
      slot.shown = false
      slot.shrinkAt = now
      slot.shrinkFrom = slot.scale
      print(TAG + " face " + slot.index + " lost: its copy shrinks away")
    }

    const copy = slot.copy
    if (!copy || isNull(copy) || !slot.transform || !slot.centre) return false
    if (slot.shown) {
      const p = clamp01((now - slot.popAt) / POP_S)
      slot.scale = slot.popFrom + (1 - slot.popFrom) * easeOutBack(p)
    } else if (slot.shrinkAt >= 0) {
      const p = clamp01((now - slot.shrinkAt) / SHRINK_S)
      slot.scale = slot.shrinkFrom * (1 - easeInCubic(p))
      if (p >= 1) {
        slot.scale = 0
        slot.shrinkAt = -1
        copy.enabled = false
        return false
      }
    } else {
      return false
    }

    // In front of the face on the line to the wearer, turned to face them, with a gentle bob and sway.
    const toWearer = head.position.sub(slot.centre)
    const direction = toWearer.length > 1 ? toWearer.normalize() : head.forward.uniformScale(-1)
    const t = now + slot.phase
    const sway = quat.angleAxis(FACE_SWAY_DEG * DEG * Math.sin(TWO_PI * FACE_SWAY_HZ * t), vec3.up())
    const rotation = sway.multiply(lookRotation(direction, vec3.up()))
    const bob = FACE_BOB_CM * Math.sin(TWO_PI * FACE_BOB_HZ * t)
    const centre = slot.centre.add(direction.uniformScale(this.settings.offsetCm)).add(new vec3(0, bob, 0))
    this.place(slot.transform, centre, rotation, this.faceScale * slot.scale, this.halfHeight)
    return slot.shown
  }

  /** The face's centre (world cm) if its tracker is believed this frame, else null. */
  private faceSeen(slot: FaceSlot, head: HeadPose, now: number): vec3 | null {
    const tracker = slot.tracker
    const transform = slot.trackerTransform
    if (!tracker || !transform || isNull(tracker)) return null

    const local = transform.getLocalPosition()
    if (local.distance(slot.lastLocal) > 0.01) {
      slot.lastLocal = local
      slot.lastLocalChangeAt = now
    }
    let tracked: boolean
    if (slot.eventsSeen) {
      tracked = slot.statusTracked
    } else {
      // No tracking event yet (none supported, or one missed while the tracker was made): believe a pose that has
      // left the camera and is still moving. A tracked face always jitters a little; a frozen pose is a lost one.
      tracked = tracker.isEnabledInHierarchy && local.length > POSE_MOVED_CM && now - slot.lastLocalChangeAt < POSE_STALE_S
    }
    if (!tracked) return null

    const position = transform.getWorldPosition()
    const toFace = position.sub(head.position)
    const distance = toFace.length
    if (distance < FACE_MIN_CM || distance > FACE_MAX_CM) return null
    if (toFace.uniformScale(1 / distance).dot(head.forward) < FACE_MIN_DOT) return null
    return position
  }

  private showFace(slot: FaceSlot, seen: vec3, head: HeadPose, now: number): void {
    if (!slot.copy || isNull(slot.copy)) {
      slot.copy = null
      slot.transform = null
      const copy = this.takeCopy("BR_FaceBombFace_" + slot.index, true)
      if (!copy) {
        if (!slot.denied) print(TAG + " face " + slot.index + " found, but no copy is left for it (budget " + this.budget + ")")
        slot.denied = true
        return
      }
      slot.copy = copy
      slot.transform = copy.getTransform()
      slot.scale = 0
    }
    slot.copy.enabled = true
    slot.centre = seen
    slot.shown = true
    slot.popAt = now
    // Found again while shrinking: grow from where it is.
    slot.popFrom = clamp01(slot.scale)
    slot.shrinkAt = -1
    this.facesFound++
    if (this.playing && now >= this.nextAttachCue) {
      this.nextAttachCue = now + 0.21
      this.feedback?.play("faceAttach")
    }
    print(TAG + " face " + slot.index + " found " + Math.round(seen.distance(head.position)) +
      " cm away: the object pops in front of it")
  }

  /** A new copy within the budget; past it, if `steal`, a circling copy is taken instead. */
  private takeCopy(name: string, steal: boolean): SceneObject | null {
    const asset = this.asset
    const root = this.root
    if (!asset || !root || isNull(root)) return null
    if (this.made < this.budget) {
      const copy = cloneModel(asset, root, name)
      if (copy) this.made++
      return copy
    }
    if (!steal) return null
    const orbiter = this.orbiters.pop()
    if (!orbiter || !orbiter.copy || isNull(orbiter.copy)) return null
    print(TAG + " copy budget spent: a circling copy goes to the face")
    orbiter.copy.name = name
    return orbiter.copy
  }

  // ---------------------------------------------------------------- orbit fallback

  private startOrbit(head: HeadPose, now: number): void {
    this.orbitStarted = true
    const clock = this.clock
    if (!clock) return
    // Keep one copy back for a face that turns up later, if there are trackers waiting and the budget allows.
    const facesWaiting = this.slots.some((slot) => slot.tracker !== null && slot.copy === null)
    const free = this.budget - this.made
    const reserve = facesWaiting && free > 1 ? 1 : 0
    const count = Math.min(this.settings.orbitCount, free - reserve)
    if (count <= 0) {
      print(TAG + " no face yet, and no copies left to circle you (budget " + this.budget + ")")
      return
    }

    this.orbitCentre = head.position
    this.orbitStartAt = now
    const rift = this.basis ? this.basis.origin : head.position.add(head.forward.uniformScale(150))
    let flat = new vec3(rift.x - head.position.x, 0, rift.z - head.position.z)
    if (flat.length < 1) flat = new vec3(head.forward.x, 0, head.forward.z)
    this.orbitBearing = flat.length > 1e-3 ? Math.atan2(flat.x, flat.z) : 0

    // An open fan round the rift's bearing, alternating sides from the middle out; all go the same way round.
    const random = this.random
    const way = random.sign()
    const half = (ORBIT_ARC_DEG * DEG) / 2
    const gap = ORBIT_GAP_DEG * DEG
    const perSide = [Math.ceil(count / 2), Math.floor(count / 2)]
    for (let i = 0; i < count; i++) {
      const side = i % 2 === 0 ? 1 : -1
      const step = (half - gap) / Math.max(1, perSide[i % 2])
      const k = Math.floor(i / 2)
      const axisAngle = random.range(0, TWO_PI)
      const orbiter: Orbiter = {
        index: i,
        copy: null,
        transform: null,
        born: 0,
        phi: side * (gap + step * (k + 0.5) + random.range(-0.25, 0.25) * step),
        speed: way * ORBIT_SPEED_RAD_S * (1 + random.range(-ORBIT_SPEED_JITTER, ORBIT_SPEED_JITTER)),
        radius: Math.max(ORBIT_MIN_RADIUS_CM, this.settings.orbitRadiusCm + random.range(-ORBIT_RADIUS_JITTER_CM, ORBIT_RADIUS_JITTER_CM)),
        height: random.range(ORBIT_HEIGHT_MIN_CM, ORBIT_HEIGHT_MAX_CM),
        yaw: random.range(0, TWO_PI),
        spin: random.sign() * random.range(ORBIT_SPIN_MIN, ORBIT_SPIN_MAX),
        tilt: quat.angleAxis(random.range(0, ORBIT_TILT_DEG) * DEG, new vec3(Math.cos(axisAngle), 0, Math.sin(axisAngle))),
        phase: random.range(0, TWO_PI),
        spawnX: random.range(-ORBIT_SPAWN_SPREAD_CM, ORBIT_SPAWN_SPREAD_CM),
        spawnY: random.range(-ORBIT_SPAWN_SPREAD_CM, ORBIT_SPAWN_SPREAD_CM) * 0.6,
        spawn: rift,
      }
      clock.after(i * ORBIT_STAGGER_S, () => this.spawnOrbiter(orbiter))
    }
    print(TAG + " no face for " + this.settings.faceWaitSeconds + " s: " + count + " cop" + (count === 1 ? "y" : "ies") +
      " come out of the rift to circle you at " + this.settings.orbitRadiusCm + " cm (" + (way > 0 ? "anticlockwise" : "clockwise") +
      " from above" + (reserve > 0 ? ", one kept back for a late face" : "") + ")")
  }

  private spawnOrbiter(orbiter: Orbiter): void {
    const clock = this.clock
    if (!clock || !this.root) return
    const copy = this.takeCopy("BR_FaceBombOrbiter_" + orbiter.index, false)
    if (!copy) return
    orbiter.copy = copy
    orbiter.transform = copy.getTransform()
    orbiter.born = clock.elapsed
    if (this.basis) orbiter.spawn = wallPoint(this.basis, orbiter.spawnX, orbiter.spawnY, ORBIT_SPAWN_OUT_CM)
    this.orbiters.push(orbiter)
    // Placed now: the frame callback may already have run this frame, and a fresh copy sits at the origin, full size.
    this.poseOrbiter(orbiter, orbiter.born)
  }

  private poseOrbiter(orbiter: Orbiter, now: number): void {
    const copy = orbiter.copy
    const centre = this.orbitCentre
    if (!copy || isNull(copy) || !orbiter.transform || !centre) return
    const age = Math.max(0, now - orbiter.born)
    const angle = this.orbitBearing + orbiter.phi + orbiter.speed * (now - this.orbitStartAt)
    const bob = ORBIT_BOB_CM * Math.sin(TWO_PI * ORBIT_BOB_HZ * now + orbiter.phase)
    const target = new vec3(
      centre.x + Math.sin(angle) * orbiter.radius,
      centre.y + orbiter.height + bob,
      centre.z + Math.cos(angle) * orbiter.radius,
    )
    const fly = clamp01(age / ORBIT_FLY_S)
    const position = fly >= 1
      ? target
      : vec3.lerp(orbiter.spawn, target, easeInOutCubic(fly)).add(new vec3(0, ORBIT_LIFT_CM * Math.sin(Math.PI * fly), 0))
    const pop = easeOutBack(clamp01(age / POP_S))
    const rotation = quat.angleAxis(orbiter.yaw + orbiter.spin * age, vec3.up()).multiply(orbiter.tilt)
    this.place(orbiter.transform, position, rotation, this.orbitScale * pop, this.halfHeight)
  }

  // ---------------------------------------------------------------- copies

  /** Puts a base-centred copy with its middle at `centre`: `scale` × natural size, turned by `rotation` about its middle. */
  private place(transform: Transform, centre: vec3, rotation: quat, scale: number, halfHeight: number): void {
    const s = Math.max(MIN_SCALE, scale)
    transform.setWorldRotation(rotation)
    transform.setWorldScale(vec3.one().uniformScale(s))
    transform.setWorldPosition(centre.sub(rotation.multiplyVec3(new vec3(0, halfHeight * s, 0))))
  }

  // ---------------------------------------------------------------- face trackers

  /** A Head tracker for face `index`, on its own object under the camera (face poses are camera-relative). */
  private makeSlot(index: number, camera: SceneObject): FaceSlot {
    const slot: FaceSlot = {
      index,
      tracker: null,
      trackerTransform: null,
      head: null,
      listeners: [],
      dead: false,
      eventsSeen: false,
      statusTracked: false,
      lastLocal: vec3.zero(),
      lastLocalChangeAt: -1000,
      lastSeenAt: -1000,
      shown: false,
      denied: false,
      copy: null,
      transform: null,
      centre: null,
      scale: 0,
      popAt: 0,
      popFrom: 0,
      shrinkAt: -1,
      shrinkFrom: 0,
      phase: this.random.range(0, 10),
    }
    let tracker: SceneObject | null = null
    try {
      tracker = global.scene.createSceneObject("BR_FaceBombTracker_" + index)
      tracker.setParent(camera)
      const transform = tracker.getTransform()
      transform.setLocalPosition(vec3.zero())
      transform.setLocalRotation(quat.quatIdentity())
      transform.setLocalScale(vec3.one())
      slot.tracker = tracker
      slot.trackerTransform = transform
      slot.lastLocal = transform.getLocalPosition()

      const head = tracker.createComponent("Component.Head") as Head
      head.faceIndex = index
      try {
        // Specs supports only Candide Center and the eyeballs.
        head.setAttachmentPointType(AttachmentPointType.CandideCenter)
      } catch (error) {
        if (!this.attachWarned) print(TAG + " couldn't set Candide Center (keeping the default): " + String(error))
        this.attachWarned = true
      }
      slot.head = head
      this.listen(slot, head)
    } catch (error) {
      print(TAG + " couldn't make the tracker for face " + index + ": " + String(error))
      destroyObject(tracker, TAG)
      slot.tracker = null
      slot.trackerTransform = null
      slot.head = null
    }
    return slot
  }

  private listen(slot: FaceSlot, head: Head): void {
    let status: TrackingStatus | null = null
    try {
      status = head.trackingStatus
    } catch (error) {
      status = null
    }
    if (!status) {
      if (!this.statusWarned) print(TAG + " no trackingStatus on Head: judging faces by their tracker's pose")
      this.statusWarned = true
      return
    }
    const onStarted = (): void => {
      if (slot.dead) return
      slot.eventsSeen = true
      slot.statusTracked = true
    }
    const onStopped = (): void => {
      if (slot.dead) return
      slot.eventsSeen = true
      slot.statusTracked = false
    }
    try {
      slot.listeners.push({event: status.onStarted, registration: status.onStarted.add(onStarted)})
      slot.listeners.push({event: status.onStopped, registration: status.onStopped.add(onStopped)})
    } catch (error) {
      if (!this.statusWarned) print(TAG + " couldn't listen to face tracking: judging faces by their tracker's pose (" + String(error) + ")")
      this.statusWarned = true
    }
  }

  /** Unhooks and destroys every tracker (and its Head), so face tracking stops. Returns how many there were. */
  private releaseTrackers(): number {
    let count = 0
    for (const slot of this.slots) {
      slot.dead = true
      for (const listener of slot.listeners) {
        try {
          listener.event.remove(listener.registration)
        } catch (error) {
          // The tracker is going anyway.
        }
      }
      slot.listeners = []
      if (slot.tracker && !isNull(slot.tracker)) count++
      destroyObject(slot.tracker, TAG)
      slot.tracker = null
      slot.trackerTransform = null
      slot.head = null
    }
    return count
  }

  // ---------------------------------------------------------------- ending

  private finish(): void {
    this.feedback?.stop()
    const done = this.onDone
    this.onDone = null
    this.playing = false
    if (!done) return
    const clock = this.clock
    print(TAG + " done after " + (clock ? clock.elapsed.toFixed(2) : "?") + " s: " + this.facesFound + " face" +
      plural(this.facesFound) + " found, " + this.orbiters.length + " circling; they stay until stop()")
    done()
  }

  /**
   * Stops everything. `immediate` (play(), destruction) destroys the copies now; otherwise they shrink in place over
   * EXIT_S on the exit clock and are then destroyed. Trackers always go at once. Safe any number of times.
   */
  private stopNow(immediate: boolean): void {
    this.feedback?.stop()
    this.nextAttachCue = 0
    const was = this.playing || this.root !== null || this.slots.length > 0
    if (this.clock) this.clock.cancelAll()
    const trackers = this.releaseTrackers()
    const root = this.root
    const leaving = root && !immediate ? this.collectLeaving() : []
    // Only one shrink at a time: an older one ends now. A repeated stop() lets a running shrink finish.
    if (immediate || root) this.finishExit()

    this.root = null
    this.slots = []
    this.orbiters = []
    this.orbitCentre = null
    this.onDone = null
    this.playing = false
    this.asset = null
    this.basis = null

    let shrinking = false
    if (root) {
      const exit = this.exitClock
      if (!immediate && leaving.length > 0 && exit && !exit.disposed) {
        this.dying = root
        shrinking = this.shrinkAway(exit, leaving)
      }
      if (!shrinking) {
        this.dying = null
        destroyObject(root, TAG)
      }
    }
    if (was) {
      print(TAG + " stopped: " + trackers + " face tracker" + plural(trackers) + " removed, " +
        (shrinking ? leaving.length + " cop" + (leaving.length === 1 ? "y" : "ies") + " shrinking away" : "copies removed"))
    }
  }

  /** Every copy still showing, with the pose it shrinks from. */
  private collectLeaving(): Leaving[] {
    const items: Leaving[] = []
    const add = (object: SceneObject | null, transform: Transform | null): void => {
      if (!object || !transform || isNull(object) || !object.enabled) return
      const rotation = transform.getWorldRotation()
      const scale = transform.getWorldScale().x
      const centre = transform.getWorldPosition().add(rotation.multiplyVec3(new vec3(0, this.halfHeight * scale, 0)))
      items.push({object, transform, centre, rotation, scale})
    }
    for (const slot of this.slots) if (slot.scale > 0) add(slot.copy, slot.transform)
    for (const orbiter of this.orbiters) add(orbiter.copy, orbiter.transform)
    return items
  }

  private shrinkAway(exit: PayoffClock, items: Leaving[]): boolean {
    const halfHeight = this.halfHeight
    try {
      exit.tween(EXIT_S, (p) => {
        const keep = 1 - easeInCubic(p)
        for (const item of items) {
          if (!isNull(item.object)) this.place(item.transform, item.centre, item.rotation, item.scale * keep, halfHeight)
        }
      }, () => this.finishExit())
      return true
    } catch (error) {
      print(TAG + " couldn't shrink the copies away: " + String(error))
      return false
    }
  }

  private finishExit(): void {
    if (this.exitClock) this.exitClock.cancelAll()
    const dying = this.dying
    this.dying = null
    destroyObject(dying, TAG)
  }

  // ---------------------------------------------------------------- inputs and setup

  private ensureClocks(): PayoffClock {
    if (!this.clock) this.clock = new PayoffClock(this, TAG)
    if (!this.exitClock) this.exitClock = new PayoffClock(this, TAG)
    return this.clock
  }

  private readInputs(): Settings {
    return {
      maxFaces: Math.max(1, Math.round(positiveOr(this.maxFaces, DEFAULTS.maxFaces, LIMITS.maxFaces))),
      copyScaleCm: positiveOr(this.copyScaleCm, DEFAULTS.copyScaleCm, LIMITS.copyScaleCm),
      offsetCm: positiveOr(this.offsetCm, DEFAULTS.offsetCm, LIMITS.offsetCm),
      faceWaitSeconds: positiveOr(this.faceWaitSeconds, DEFAULTS.faceWaitSeconds, LIMITS.faceWaitSeconds),
      orbitCount: Math.max(1, Math.round(positiveOr(this.orbitCount, DEFAULTS.orbitCount, LIMITS.orbitCount))),
      orbitRadiusCm: Math.max(ORBIT_MIN_RADIUS_CM, positiveOr(this.orbitRadiusCm, DEFAULTS.orbitRadiusCm, LIMITS.orbitRadiusCm)),
      seed: numberOr(this.seed, DEFAULTS.seed),
    }
  }
}

/** The world camera's object (InteractionKit's finder, else the first perspective camera with device tracking). */
function findCameraObject(): SceneObject | null {
  try {
    const camera = WorldCameraFinder.getInstance().getComponent()
    if (camera && !isNull(camera)) return camera.getSceneObject()
  } catch (error) {
    print(TAG + " WorldCameraFinder has no camera, searching the scene: " + String(error))
  }
  const queue: SceneObject[] = []
  for (let i = 0; i < global.scene.getRootObjectsCount(); i++) queue.push(global.scene.getRootObject(i))
  let visited = 0
  while (queue.length > 0 && visited++ < 2048) {
    const object = queue.shift()!
    const camera = object.getComponent("Component.Camera")
    if (camera && object.enabled && camera.type === Camera.Type.Perspective && object.getComponent("Component.DeviceTracking")) {
      return object
    }
    for (let i = 0; i < object.getChildrenCount(); i++) queue.push(object.getChild(i))
  }
  return null
}

/** The asset's measured size (cm), or a 35 cm cube if it's missing. */
function sizeOf(asset: BRAsset | null | undefined): vec3 {
  const size = asset ? asset.sizeCm : null
  if (size && isFinite(size.x) && isFinite(size.y) && isFinite(size.z) && size.x > 0 && size.y > 0 && size.z > 0) return size
  return new vec3(FALLBACK_SIZE_CM, FALLBACK_SIZE_CM, FALLBACK_SIZE_CM)
}

function plural(count: number): string {
  return count === 1 ? "" : "s"
}

/** A numeric input, or its default when undefined or NaN. */
function numberOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? value : fallback
}

/** A numeric input capped at `max`, or its default when undefined, NaN, 0 or less (e.g. a stale 0 from the editor). */
function positiveOr(value: number | undefined, fallback: number, max: number): number {
  const v = numberOr(value, fallback)
  return v > 0 ? Math.min(v, max) : fallback
}
