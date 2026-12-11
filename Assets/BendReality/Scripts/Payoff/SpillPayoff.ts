import {Asset as BRAsset, PayoffModule, WallHit} from "../Core/BendRealityTypes"
import {
  clamp01,
  cloneBudget,
  cloneModel,
  destroyObject,
  easeInCubic,
  easeOutBack,
  findFloor,
  GRAVITY_CM,
  headPose,
  lerp,
  lookRotation,
  makeBody,
  makeRoot,
  PayoffBody,
  PayoffClock,
  quickFloor,
  SeededRandom,
  stepBody,
  wallBasis,
  WallBasis,
  wallPoint,
} from "./PayoffKit"

/**
 * SpillPayoff ("Spill"): you catch the object, then about twenty more of it pour out of the rift, tumble, land on the
 * floor, knock into each other, pile up and lie there through the Caught card. Real objects at real sizes, real
 * physics: the weirdness is that there are twenty of them.
 *
 * How it works:
 * - findFloor() first (Preview: head − 150 cm at once; Specs: World Query within 0.6 s). The spill starts when the
 *   floor is known.
 * - Everything lives under one root at the scene root carrying its own Physics.WorldComponent, so the copies only
 *   collide with each other, our floor and our wall: not the hands, the UI panels, the trophy's grab box or the root
 *   world's ground plane. Our floor is a 700 × 40 × 700 cm static box whose top is the floor; our wall is a 40 cm box
 *   just behind the wall plane, so nothing falls back through the wall.
 * - Copies: cloneBudget(asset, wantedCopies) (19 for the banked 20k-triangle model). One every ~emitIntervalMs from a
 *   random point within 25 cm of the rift, clear of the wall and of the copies still near it, at a random 0.5–1.0 of
 *   the model's size, with a box collider fitted to sizeCm × scale. Early copies fly further (a cascade). Launch speeds
 *   are scaled down if the first copy would land past 65 % of the wearer's distance from the wall, so the pile lands in
 *   front of them, not on their feet.
 * - Each copy is a body holder at the box centre with the cloneModel copy as its child (the model is base-centred).
 *   They share asset.material: no material is cloned. Low damping in flight; more once landed, so they settle within
 *   about 2 s. After the last copy has had time to land, a copy that has been still for 0.5 s is frozen (made static).
 * - A soft thud on each copy's first landing (3 voices, quiet, louder for harder hits).
 * - done() at doneAfterSeconds (4.5 s). The copies stay on the floor until stop(); stop() shrinks them away over
 *   0.25 s and destroys everything (play() and OnDestroy destroy at once).
 *
 * Safety nets (each logs once): no WorldComponent → the root world; a copy that falls through the floor is laid on it;
 * a copy held up high by something invisible drops by script; if physics doesn't move the copies at all, every copy
 * falls by script (PayoffKit.stepBody) instead.
 */

const TAG = "[Spill]"

/**
 * Input defaults, also used when an input arrives undefined, NaN or out of range. @input defaults below must stay
 * number literals (Lens Studio reads them from the source text).
 */
const DEFAULTS = {
  wantedCopies: 20,
  minScale: 0.5,
  maxScale: 1.0,
  emitIntervalMs: 70,
  launchSpeedMin: 150,
  launchSpeedMax: 250,
  seed: -1,
  doneAfterSeconds: 4.5,
  impactVolume: 0.5,
}
/** done() never later than this after play() (the deck forces it at 5.5 s, the watchdog stops us at 6 s). */
const MAX_DONE_SECONDS = 5
const MAX_SCALE = 1.5
const MIN_SCALE = 0.1

// Emission ------------------------------------------------------------------------------------------------------------
/** The first copy leaves this long after the floor is known (s). */
const FIRST_EMIT_S = 0.1
/** Each interval is emitIntervalMs × (1 ± this). */
const INTERVAL_JITTER = 0.15
/** Copies leave from a disc this wide around the rift's centre (cm radius), this far out of the wall (cm). */
const SPAWN_RADIUS_CM = 25
const SPAWN_OUT_MIN_CM = 8
const SPAWN_OUT_MAX_CM = 12
/** Extra clearance between a new copy's box and the wall (cm). */
const SPAWN_CLEARANCE_CM = 2
/** Candidate spawn points per copy: the one farthest from the copies still near the rift wins. */
const SPAWN_CANDIDATES = 5
/** Copies within this distance of the rift's centre count as "still near it" (cm). */
const SPAWN_CROWD_CM = 70
/** Upward and sideways launch speeds, first copy → last (cm/s). */
const UP_SPEED_FIRST = 110
const UP_SPEED_LAST = 30
const UP_SPEED_JITTER = 20
const SIDE_SPEED_FIRST = 70
const SIDE_SPEED_LAST = 40
/** Each copy's outward speed is its cascade speed × (1 ± this). */
const SPEED_JITTER = 0.1
/** Spin, first copy → last (rad/s), × 0.7..1.2. */
const SPIN_FIRST = 6
const SPIN_LAST = 2.5
/** How far a copy's starting pose leans from "upright, facing out" toward a random tumble (0..1), and its yaw (rad). */
const START_TUMBLE = 0.35
const START_YAW = 0.6
/** The pile lands within this fraction of the wearer's distance from the wall (cm limits). */
const REACH_OF_DISTANCE = 0.65
const REACH_MIN_CM = 45
const REACH_MAX_CM = 150
const REACH_FALLBACK_CM = 110
/** Launch speeds are never scaled below this fraction by the reach. */
const MIN_SPEED_SCALE = 0.35

// Bodies --------------------------------------------------------------------------------------------------------------
/** The box collider is this fraction of the copy's bounds (a little inside, so nothing floats on its corners). */
const BOX_FIT = 0.9
const BOX_MIN_CM = 5
/** Model size used when asset.sizeCm is missing or broken (cm). */
const FALLBACK_SIZE_CM = 35
/** A full-size copy weighs this much; smaller ones by volume (kg). */
const MASS_FULL_KG = 1.5
const MASS_MIN_KG = 0.1
/**
 * Lens Studio damping is the fraction of velocity lost PER FRAME (0.01 = 1 % a frame), so small numbers: none in flight
 * (a real throw), a little once landed so the pile settles within about 2 s (0.02 leaves ~30 % after 1 s at 60 fps;
 * 0.03 angular still lets a copy balanced on an edge topple over at a natural speed).
 */
const FLIGHT_DAMPING = 0
const FLIGHT_ANGULAR_DAMPING = 0
const LANDED_DAMPING = 0.02
const LANDED_ANGULAR_DAMPING = 0.03

// World ---------------------------------------------------------------------------------------------------------------
const FLOOR_SIZE_CM = 700
const FLOOR_THICK_CM = 40
/** The floor box's centre sits this far out from the wall's base (cm). */
const FLOOR_OUT_CM = 150
const WALL_SIZE_CM = 700
const WALL_THICK_CM = 40
const SIMULATION_RATE = 60
/** Per-step travel limit relative to shape size (Lens default 0.5 would slow small copies' falls), and a hard cap. */
const RELATIVE_SPEED_LIMIT = 1
const ABSOLUTE_SPEED_LIMIT_CM = 900
const FLOOR_NAME = "BR_SpillFloor"
const WALL_NAME = "BR_SpillWall"

// Look ----------------------------------------------------------------------------------------------------------------
/** A new copy grows from this fraction of its size over POP_SECONDS, as if squeezing out of the rift. */
const POP_FROM = 0.3
const POP_SECONDS = 0.15
/** stop() shrinks the copies away over this long (s) before destroying them. */
const SHRINK_SECONDS = 0.25

// Checks --------------------------------------------------------------------------------------------------------------
/** The first copy must have moved this far by this age, or physics isn't running (s, cm). */
const STALL_CHECK_S = 0.3
const STALL_MIN_MOVE_CM = 2
/** A copy this far below the floor fell through it (cm). */
const FALL_THROUGH_CM = 40
/** A still copy this high above the floor for this long is held up by something invisible (cm, s, cm/s). */
const STUCK_HIGH_CM = 110
const STUCK_HOLD_S = 0.8
const STUCK_SPEED = 5
/** A copy whose lowest possible point is within this of the floor while not falling fast has landed (backs up the
 * collision events). Hitting another copy counts as landing only this close above the floor (on the pile, cm). */
const LAND_EPS_CM = 4
const PILE_HEIGHT_CM = 70
const COPY_PREFIX = "BR_SpillCopy_"
/** Settled: slower than this (cm/s, rad/s) for this long (s); freezing starts this long after the last copy left. */
const SETTLE_SPEED = 4
const SETTLE_SPIN = 0.4
const SETTLE_HOLD_S = 0.5
const FREEZE_AFTER_LAST_S = 1.8

// Sound ---------------------------------------------------------------------------------------------------------------
const THUD_VOICES = 3
const THUD_GAP_S = 0.05
/** Impact speeds (cm/s): quieter than the first is silent, the second is full volume. */
const THUD_MIN_SPEED = 80
const THUD_FULL_SPEED = 450
/** Landing on another copy is quieter than landing on the floor. */
const THUD_PILE_GAIN = 0.35

/** One planned copy: decided up front from the seed, so a seed films the same spill (physics aside). */
interface SpillPlan {
  index: number
  at: number
  scale: number
  rotation: quat
  velocity: vec3
  spin: vec3
  out: number
  candidates: vec2[]
}

interface SpillCopy {
  index: number
  holder: SceneObject
  holderTransform: Transform
  visualTransform: Transform
  scale: number
  /** Half the visual's height at full scale (cm): the holder sits at the copy's centre, the model's base below it. */
  halfHeight: number
  /** Half the visual's largest side at full scale (cm). */
  halfMax: number
  born: number
  spawn: vec3
  launch: vec3
  spin: vec3
  body: BodyComponent | null
  /** Set when the copy falls by script instead of by physics. */
  scripted: PayoffBody | null
  scriptedSpin: quat
  popped: boolean
  /** The launch has been checked a frame after creation (and set again if the body dropped it). */
  kicked: boolean
  landed: boolean
  lastVy: number
  stuckFor: number
  quietFor: number
  frozen: boolean
}

@component
export class SpillPayoff extends BaseScriptComponent implements PayoffModule {
  @input
  @hint("Copies that pour out of the rift (20). Capped by cloneBudget: 19 for the banked 20k-triangle model")
  wantedCopies: number = 20

  @input
  @hint("Smallest copy, as a fraction of the model's size (0.5)")
  minScale: number = 0.5

  @input
  @hint("Largest copy, as a fraction of the model's size (1.0)")
  maxScale: number = 1.0

  @input
  @hint("Milliseconds between one copy and the next, ±15 % (70)")
  emitIntervalMs: number = 70

  @input
  @hint("Outward launch speed of the last copies, cm/s (150). Scaled down if the pile would reach the wearer")
  launchSpeedMin: number = 150

  @input
  @hint("Outward launch speed of the first copies, cm/s (250). Early copies fly further")
  launchSpeedMax: number = 250

  @input
  @hint("Random seed: -1 = a new spill every time (the log prints it); 0 or more = the same spill again (filming)")
  seed: number = -1

  @input
  @hint("Seconds after play() that done() is called (4.5). Capped at 5")
  doneAfterSeconds: number = 4.5

  @input
  @hint("Thud on each copy's first landing. Empty = Audio/Payoff/spill_thud_01..03")
  @allowUndefined
  impactSound?: AudioTrackAsset

  @input
  @hint("Thud volume, 0..1 (0.5). Harder landings are louder")
  impactVolume: number = 0.5

  @input
  @hint("Freeze copies once the pile has settled, to save CPU on Specs (on)")
  freezeSettled: boolean = true

  @input
  @hint("Draw the colliders (floor, wall, copies) as wireframes in Preview, for tuning (off)")
  debugColliders: boolean = false

  private clock: PayoffClock
  /** Bumped by every play() and stop(): callbacks from an older take do nothing. */
  private take = 0
  private playing = false
  private onDone: (() => void) | null = null
  private root: SceneObject | null = null
  private dying: SceneObject[] = []
  private copies: SpillCopy[] = []
  private asset: BRAsset | null = null
  private basis: WallBasis | null = null
  private floorY = 0
  private floorSource = ""
  private begun = false
  private lastEmitAt = 0
  private planned = 0
  private landedCount = 0
  private settledCount = 0
  private firstLandingLogged = false
  /** True once every copy falls by script (physics never moved the first one). */
  private scriptedAll = false
  private physicsVerified = false
  private worldMade = false
  private noModelWarned = false
  private warned: {[key: string]: boolean} = {}
  private worldSettings: Physics.WorldSettingsAsset | null = null
  private worldSettingsTried = false

  private started = false
  private voices: AudioComponent[] = []
  private nextVoice = 0
  private lastThudAt = -1

  onAwake(): void {
    // One clock per effect: every timer and frame callback runs on it, and stop() cancels them all at once.
    this.clock = new PayoffClock(this, TAG)
    this.createEvent("OnStartEvent").bind(() => {
      this.started = true
      this.ensureVoices()
    })
    // At teardown there's no time for the shrink: destroy everything at once.
    this.createEvent("OnDestroyEvent").bind(() => this.halt(true))
  }

  // ---------------------------------------------------------------------------------------------------------------
  // PayoffModule
  // ---------------------------------------------------------------------------------------------------------------

  play(asset: BRAsset, hit: WallHit, anchor: SceneObject, done: () => void): void {
    // A second play() stops the first at once (no shrink), so there are never more copies than the budget.
    this.halt(true)
    const take = this.take
    this.playing = true
    this.onDone = typeof done === "function" ? done : null
    this.clock.start()
    this.resetCounters()

    const doneAfter = positiveOr(this.doneAfterSeconds, DEFAULTS.doneAfterSeconds, MAX_DONE_SECONDS)
    // done() once, on time, whatever happens below. The copies stay on the floor until stop().
    this.clock.after(doneAfter, () => this.finish(take))

    if (!asset || !asset.model || isNull(asset.model)) {
      print(TAG + " play: no model to copy, nothing spills")
      return
    }
    this.asset = asset
    const basis = wallBasis(anchor, hit)
    this.basis = basis
    this.root = makeRoot(this, "BR_SpillRoot")
    this.makeWorld(this.root)

    // The floor: Preview answers at once (head − 150 cm), Specs within 0.6 s. The spill starts when it's known.
    this.floorY = quickFloor(basis)
    this.floorSource = "quick guess"
    findFloor(this.clock, basis, (floorY, source) => {
      if (take !== this.take) return
      this.floorY = floorY
      this.floorSource = source
      this.begin(take)
    })
    // Belt and braces: findFloor always answers by 0.6 s, but never wait longer than this.
    this.clock.after(0.75, () => this.begin(take))
  }

  /** Shrinks the copies away over 0.25 s, then destroys everything. Safe any time, any number of times. */
  stop(): void {
    this.halt(false)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The spill
  // ---------------------------------------------------------------------------------------------------------------

  private begin(take: number): void {
    if (take !== this.take || this.begun || !this.root || !this.asset || !this.basis) return
    this.begun = true
    const asset = this.asset
    const basis = this.basis
    const root = this.root

    try {
      this.buildFloorAndWall(root, basis)
    } catch (error) {
      this.warnOnce("walls", "couldn't build the floor and wall colliders, copies fall by script: " + String(error))
      this.scriptedAll = true
    }

    const count = cloneBudget(asset, Math.round(positiveOr(this.wantedCopies, DEFAULTS.wantedCopies, 1000)))
    const seed = this.resolveSeed()
    const random = new SeededRandom(seed)
    const reach = this.reachCm(basis)
    const plans = this.plan(count, random, reach)
    this.planned = plans.length
    for (const plan of plans) this.clock.after(plan.at, () => this.spawn(plan, take))
    this.lastEmitAt = plans.length > 0 ? plans[plans.length - 1].at : 0

    this.clock.onFrame((dt) => this.update(dt, take))
    print(TAG + " play: " + count + " copies from the " + basis.source + ", floor at y " + this.floorY.toFixed(0)
      + " cm (" + this.floorSource + "), " + (this.floorY - basis.origin.y).toFixed(0) + " cm below the rift, reach "
      + reach.cm.toFixed(0) + " cm (speed ×" + reach.speedScale.toFixed(2) + "), seed " + seed
      + (this.seedIsRandom() ? " (random: set seed to this to film it again)" : "") + ", "
      + (this.worldMade ? "own physics world" : "root physics world"))
  }

  /** Every copy decided up front from the seed: when it leaves, its size, pose, launch and spin. */
  private plan(count: number, random: SeededRandom, reach: {cm: number; speedScale: number}): SpillPlan[] {
    const basis = this.basis as WallBasis
    let minScale = clampScale(this.minScale, DEFAULTS.minScale)
    let maxScale = clampScale(this.maxScale, DEFAULTS.maxScale)
    if (minScale > maxScale) {
      const swap = minScale
      minScale = maxScale
      maxScale = swap
    }
    const speeds = this.speedRange()
    const interval = positiveOr(this.emitIntervalMs, DEFAULTS.emitIntervalMs, 1000) / 1000
    const upright = basis.rotation
    const plans: SpillPlan[] = []
    let at = FIRST_EMIT_S
    for (let i = 0; i < count; i++) {
      const k = count > 1 ? i / (count - 1) : 0
      const scale = random.range(minScale, maxScale)
      // Upright and facing out, turned a little, then leant part-way toward a random tumble.
      const yawed = quat.angleAxis(random.range(-START_YAW, START_YAW), vec3.up()).multiply(upright)
      const rotation = quat.slerp(yawed, random.rotation(), START_TUMBLE)
      const outward = lerp(speeds.max, speeds.min, k) * random.range(1 - SPEED_JITTER, 1 + SPEED_JITTER) * reach.speedScale
      const sideways = random.range(-1, 1) * lerp(SIDE_SPEED_FIRST, SIDE_SPEED_LAST, k)
      const upward = lerp(UP_SPEED_FIRST, UP_SPEED_LAST, k) + random.range(-UP_SPEED_JITTER, UP_SPEED_JITTER)
      const velocity = basis.normal.uniformScale(outward).add(basis.right.uniformScale(sideways)).add(new vec3(0, upward, 0))
      const spin = random.direction().uniformScale(lerp(SPIN_FIRST, SPIN_LAST, k) * random.range(0.7, 1.2))
      const out = random.range(SPAWN_OUT_MIN_CM, SPAWN_OUT_MAX_CM)
      const candidates: vec2[] = []
      for (let c = 0; c < SPAWN_CANDIDATES; c++) {
        const angle = random.range(0, Math.PI * 2)
        const radius = SPAWN_RADIUS_CM * Math.sqrt(random.next())
        candidates.push(new vec2(Math.cos(angle) * radius, Math.sin(angle) * radius))
      }
      plans.push({index: i, at, scale, rotation, velocity, spin, out, candidates})
      at += interval * random.range(1 - INTERVAL_JITTER, 1 + INTERVAL_JITTER)
    }
    return plans
  }

  private spawn(plan: SpillPlan, take: number): void {
    const root = this.root
    const asset = this.asset
    const basis = this.basis
    if (take !== this.take || !root || isNull(root) || !asset || !basis) return
    const size = modelSize(asset)
    const holder = global.scene.createSceneObject(COPY_PREFIX + plan.index)
    holder.layer = root.layer
    holder.setParent(root)
    const visual = cloneModel(asset, holder, "BR_SpillModel")
    if (!visual) {
      destroyObject(holder, TAG)
      if (!this.noModelWarned) print(TAG + " couldn't copy the model: nothing spills")
      this.noModelWarned = true
      return
    }

    // Clear of the wall: the box's extent along the wall normal at its starting pose, plus a little.
    const half = size.uniformScale(plan.scale / 2)
    const depth = extentAlong(plan.rotation, half, basis.normal)
    const out = Math.max(plan.out, depth + SPAWN_CLEARANCE_CM)
    const start = this.pickSpawn(plan, out)
    const holderTransform = holder.getTransform()
    holderTransform.setWorldPosition(start)
    holderTransform.setWorldRotation(plan.rotation)
    holderTransform.setWorldScale(vec3.one())

    const copy: SpillCopy = {
      index: plan.index,
      holder,
      holderTransform,
      visualTransform: visual.getTransform(),
      scale: plan.scale,
      halfHeight: size.y / 2,
      halfMax: Math.max(size.x, size.y, size.z) / 2,
      born: this.clock.elapsed,
      spawn: start,
      launch: plan.velocity,
      spin: plan.spin,
      body: null,
      scripted: null,
      scriptedSpin: quat.quatIdentity(),
      popped: false,
      kicked: false,
      landed: false,
      lastVy: plan.velocity.y,
      stuckFor: 0,
      quietFor: 0,
      frozen: false,
    }
    this.setVisualScale(copy, POP_FROM)
    this.copies.push(copy)
    if (!this.scriptedAll) this.attachBody(copy, size, take)
    if (!copy.body) this.toScripted(copy, plan.velocity, null)
  }

  /** Of the plan's candidate points on the rift, the one farthest from the copies still near it. */
  private pickSpawn(plan: SpillPlan, out: number): vec3 {
    const basis = this.basis as WallBasis
    const crowd: vec3[] = []
    for (const copy of this.copies) {
      if (isNull(copy.holder)) continue
      const p = copy.holderTransform.getWorldPosition()
      if (p.distance(basis.origin) < SPAWN_CROWD_CM) crowd.push(p)
    }
    let best = wallPoint(basis, plan.candidates[0].x, plan.candidates[0].y, out)
    let bestScore = -1
    for (const c of plan.candidates) {
      const point = wallPoint(basis, c.x, c.y, out)
      let score = Number.MAX_VALUE
      for (const p of crowd) score = Math.min(score, p.distance(point))
      if (score > bestScore) {
        bestScore = score
        best = point
      }
    }
    return best
  }

  private attachBody(copy: SpillCopy, size: vec3, take: number): void {
    try {
      const body = copy.holder.createComponent("Physics.BodyComponent") as BodyComponent
      const shape = Shape.createBoxShape()
      shape.size = new vec3(
        Math.max(BOX_MIN_CM, size.x * copy.scale * BOX_FIT),
        Math.max(BOX_MIN_CM, size.y * copy.scale * BOX_FIT),
        Math.max(BOX_MIN_CM, size.z * copy.scale * BOX_FIT))
      body.shape = shape
      // After the shape: assigning a shape turns fitVisual back on.
      body.fitVisual = false
      body.dynamic = true
      body.mass = Math.max(MASS_MIN_KG, MASS_FULL_KG * copy.scale * copy.scale * copy.scale)
      body.damping = FLIGHT_DAMPING
      body.angularDamping = FLIGHT_ANGULAR_DAMPING
      body.debugDrawEnabled = this.debugColliders === true
      body.velocity = copy.launch
      body.angularVelocity = copy.spin
      body.onCollisionEnter.add((args) => this.onCollision(copy, args, take))
      copy.body = body
    } catch (error) {
      this.warnOnce("body", "couldn't give a copy a physics body, it falls by script: " + String(error))
      copy.body = null
    }
  }

  private onCollision(copy: SpillCopy, args: CollisionEnterEventArgs, take: number): void {
    if (take !== this.take || copy.landed || copy.scripted) return
    let other = ""
    try {
      other = args.collision.collider.getSceneObject().name
    } catch (error) {
      other = ""
    }
    if (other === FLOOR_NAME) {
      this.land(copy, -copy.lastVy, 1)
      return
    }
    // Bumping another copy counts only on the pile, not in the air by the rift; brushing the wall never counts.
    if (other.indexOf(COPY_PREFIX) !== 0 || isNull(copy.holder)) return
    const height = copy.holderTransform.getWorldPosition().y - this.floorY
    if (height < PILE_HEIGHT_CM + copy.halfMax * copy.scale) this.land(copy, -copy.lastVy, THUD_PILE_GAIN)
  }

  /** First landing: heavier damping so it settles, and a thud. */
  private land(copy: SpillCopy, impactSpeed: number, gain: number): void {
    if (copy.landed) return
    copy.landed = true
    this.landedCount++
    if (copy.body && !isNull(copy.body)) {
      try {
        copy.body.damping = LANDED_DAMPING
        copy.body.angularDamping = LANDED_ANGULAR_DAMPING
      } catch (error) {
        this.warnOnce("damping", "couldn't damp a landed copy: " + String(error))
      }
    }
    if (!this.firstLandingLogged) {
      this.firstLandingLogged = true
      print(TAG + " first copy landed at " + this.clock.elapsed.toFixed(2) + " s")
    }
    this.thud(impactSpeed, gain)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Every frame
  // ---------------------------------------------------------------------------------------------------------------

  private update(dt: number, take: number): boolean | void {
    if (take !== this.take) return false
    const now = this.clock.elapsed
    const canFreeze = this.freezeSettled !== false && now >= this.lastEmitAt + FREEZE_AFTER_LAST_S
    let busy = this.copies.length < this.planned
    for (const copy of this.copies) {
      if (isNull(copy.holder)) continue
      this.pop(copy, now)
      if (copy.scripted) {
        if (this.stepScripted(copy, dt)) busy = true
        continue
      }
      if (copy.frozen || !copy.body) continue
      busy = true
      this.checkBody(copy, dt, now, canFreeze)
    }
    // Everything out, landed and still: nothing left to watch until stop().
    if (!busy) {
      print(TAG + " the pile has settled at " + now.toFixed(2) + " s (" + this.settledCount + " frozen)")
      return false
    }
  }

  /** Grows a new copy out of the rift. */
  private pop(copy: SpillCopy, now: number): void {
    if (copy.popped) return
    const p = (now - copy.born) / POP_SECONDS
    if (p >= 1) {
      copy.popped = true
      this.setVisualScale(copy, 1)
    } else {
      this.setVisualScale(copy, lerp(POP_FROM, 1, easeOutBack(p)))
    }
  }

  private checkBody(copy: SpillCopy, dt: number, now: number, canFreeze: boolean): void {
    const body = copy.body as BodyComponent
    if (isNull(body)) {
      copy.body = null
      return
    }
    const position = copy.holderTransform.getWorldPosition()
    const velocity = body.velocity
    const age = now - copy.born

    // Is the physics running at all? Checked once, on the first copy old enough.
    if (!this.physicsVerified && age >= STALL_CHECK_S) {
      if (position.distance(copy.spawn) >= STALL_MIN_MOVE_CM) {
        this.physicsVerified = true
      } else {
        this.warnOnce("stall", "physics isn't moving the copies: every copy falls by script instead")
        this.scriptedAll = true
        for (const other of this.copies) {
          if (other.body && !other.scripted) this.toScripted(other, other.landed ? vec3.zero() : other.launch, other.spin)
        }
        return
      }
    }

    // The launch should have taken at creation; if the body dropped it, set it once more a frame later.
    if (!copy.kicked) {
      copy.kicked = true
      const basis = this.basis as WallBasis
      const wanted = copy.launch.dot(basis.normal)
      if (wanted > 0 && velocity.dot(basis.normal) < wanted * 0.3) {
        this.warnOnce("kick", "a copy's launch didn't take at creation: set again a frame later")
        body.velocity = copy.launch
        body.angularVelocity = copy.spin
      }
    }

    // Fell through the floor: lay it on the floor where it is (toScripted rests anything below the floor on it).
    if (position.y < this.floorY - FALL_THROUGH_CM) {
      this.warnOnce("through", "a copy fell through the floor: laid on it by script")
      this.toScripted(copy, vec3.zero(), null)
      return
    }

    // Held up high by something invisible (e.g. a ground plane at y 0 in the root world): drop it by script.
    const speed = velocity.length
    if (age > 1 && speed < STUCK_SPEED && position.y - this.floorY > STUCK_HIGH_CM) {
      copy.stuckFor += dt
      if (copy.stuckFor >= STUCK_HOLD_S) {
        this.warnOnce("stuck", "a copy is stuck " + (position.y - this.floorY).toFixed(0) + " cm above the floor: "
          + "it falls by script")
        this.toScripted(copy, vec3.zero(), copy.spin)
        return
      }
    } else {
      copy.stuckFor = 0
    }

    // Landed without a collision event (backs up onCollisionEnter): its lowest possible point is at the floor.
    if (!copy.landed && velocity.y > -30 && age > 0.2) {
      const lowest = position.y - copy.halfMax * copy.scale
      if (lowest <= this.floorY + LAND_EPS_CM) this.land(copy, -copy.lastVy, 1)
    }
    copy.lastVy = velocity.y

    // Settled after the last copy has had time to land: freeze it (static) to save CPU on Specs. Not gated on `landed`:
    // a copy resting high on the pile may never have counted as landed.
    if (canFreeze) {
      if (speed < SETTLE_SPEED && body.angularVelocity.length < SETTLE_SPIN) copy.quietFor += dt
      else copy.quietFor = 0
      if (copy.quietFor >= SETTLE_HOLD_S) {
        try {
          body.dynamic = false
          copy.frozen = true
          this.settledCount++
        } catch (error) {
          this.warnOnce("freeze", "couldn't freeze a settled copy (left dynamic): " + String(error))
          copy.frozen = true
        }
      }
    }
  }

  /** Scripted fall (PayoffKit.stepBody): tumble while falling, then settle upright where it lands. */
  private stepScripted(copy: SpillCopy, dt: number): boolean {
    const fall = copy.scripted as PayoffBody
    const transform = copy.holderTransform
    const lift = new vec3(0, copy.halfHeight * copy.scale, 0)
    if (fall.resting) {
      stepBody(fall, dt, this.floorY)
      transform.setWorldPosition(fall.position.add(lift))
      const rotation = transform.getWorldRotation()
      const target = upright(rotation)
      transform.setWorldRotation(quat.slerp(rotation, target, Math.min(1, dt * 8)))
      const moving = fall.velocity.length > 2 || Math.abs(rotation.dot(target)) < 0.9999
      return moving
    }
    const hit = stepBody(fall, dt, this.floorY, {restitution: 0.25, friction: 0.6, slideDrag: 3})
    transform.setWorldPosition(fall.position.add(lift))
    const step = quat.slerp(quat.quatIdentity(), copy.scriptedSpin, Math.min(1, dt))
    transform.setWorldRotation(step.multiply(transform.getWorldRotation()))
    if (hit && fall.bounces === 1) {
      if (!copy.landed) this.land(copy, -copy.lastVy, 1)
    }
    copy.lastVy = fall.velocity.y
    return true
  }

  /** Moves a copy off the physics and onto PayoffKit.stepBody, from where it is now. */
  private toScripted(copy: SpillCopy, velocity: vec3, spin: vec3 | null): void {
    if (copy.scripted) return
    const body = copy.body
    copy.body = null
    if (body && !isNull(body)) {
      try {
        body.destroy()
      } catch (error) {
        this.warnOnce("unbody", "couldn't remove a copy's body: " + String(error))
      }
    }
    const centre = copy.holderTransform.getWorldPosition()
    const base = centre.sub(new vec3(0, copy.halfHeight * copy.scale, 0))
    copy.scripted = makeBody(base, velocity)
    copy.scriptedSpin = spinQuat(spin ?? copy.spin)
    if (base.y <= this.floorY) {
      copy.scripted.position = new vec3(base.x, this.floorY, base.z)
      copy.scripted.resting = true
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // World, floor, wall
  // ---------------------------------------------------------------------------------------------------------------

  /** Our own physics world on the root: the copies meet only our floor, our wall and each other. */
  private makeWorld(root: SceneObject): void {
    this.worldMade = false
    try {
      const world = root.createComponent("Physics.WorldComponent") as WorldComponent
      const settings = this.ensureWorldSettings()
      if (settings) world.worldSettings = settings
      this.worldMade = true
    } catch (error) {
      this.warnOnce("world", "couldn't make a physics world, using the root world: " + String(error))
    }
  }

  private ensureWorldSettings(): Physics.WorldSettingsAsset | null {
    if (this.worldSettingsTried) return this.worldSettings
    this.worldSettingsTried = true
    try {
      const settings = Physics.WorldSettingsAsset.create()
      settings.gravity = new vec3(0, -GRAVITY_CM, 0)
      settings.simulationRate = SIMULATION_RATE
      settings.relativeSpeedLimit = RELATIVE_SPEED_LIMIT
      settings.absoluteSpeedLimit = ABSOLUTE_SPEED_LIMIT_CM
      this.worldSettings = settings
    } catch (error) {
      this.warnOnce("settings", "couldn't make world settings, using the project's: " + String(error))
      this.worldSettings = null
    }
    return this.worldSettings
  }

  private buildFloorAndWall(root: SceneObject, basis: WallBasis): void {
    let flatOut = new vec3(basis.normal.x, 0, basis.normal.z)
    if (flatOut.length < 0.01) flatOut = new vec3(0, 0, 1)
    flatOut = flatOut.normalize()
    const base = new vec3(basis.origin.x, this.floorY - FLOOR_THICK_CM / 2, basis.origin.z)
    this.staticBox(root, FLOOR_NAME, base.add(flatOut.uniformScale(FLOOR_OUT_CM)), lookRotation(flatOut),
      new vec3(FLOOR_SIZE_CM, FLOOR_THICK_CM, FLOOR_SIZE_CM))
    this.staticBox(root, WALL_NAME, basis.origin.sub(basis.normal.uniformScale(WALL_THICK_CM / 2)), basis.rotation,
      new vec3(WALL_SIZE_CM, WALL_SIZE_CM, WALL_THICK_CM))
  }

  private staticBox(root: SceneObject, name: string, position: vec3, rotation: quat, size: vec3): void {
    const object = global.scene.createSceneObject(name)
    object.layer = root.layer
    object.setParent(root)
    const transform = object.getTransform()
    transform.setWorldPosition(position)
    transform.setWorldRotation(rotation)
    transform.setWorldScale(vec3.one())
    const collider = object.createComponent("Physics.ColliderComponent") as ColliderComponent
    const shape = Shape.createBoxShape()
    shape.size = size
    collider.shape = shape
    collider.fitVisual = false
    collider.intangible = false
    collider.debugDrawEnabled = this.debugColliders === true
  }

  /** How far the pile may reach from the wall, and the launch speed scale that keeps the first copy inside it. */
  private reachCm(basis: WallBasis): {cm: number; speedScale: number} {
    const head = headPose().position
    const distance = head.sub(basis.origin).dot(basis.normal)
    const cm = distance > 30
      ? Math.min(REACH_MAX_CM, Math.max(REACH_MIN_CM, distance * REACH_OF_DISTANCE))
      : REACH_FALLBACK_CM
    const speeds = this.speedRange()
    const size = this.asset ? modelSize(this.asset) : new vec3(FALLBACK_SIZE_CM, FALLBACK_SIZE_CM, FALLBACK_SIZE_CM)
    // The first copy: fastest, highest throw, average size, leaving from the rift's centre.
    const height = Math.max(10, basis.origin.y - this.floorY - size.y * 0.75 / 2)
    const time = landingTime(height, UP_SPEED_FIRST)
    const travel = speeds.max * time + (SPAWN_OUT_MIN_CM + SPAWN_OUT_MAX_CM) / 2
    const speedScale = travel > cm ? Math.max(MIN_SPEED_SCALE, (cm - SPAWN_OUT_MAX_CM) / (speeds.max * time)) : 1
    return {cm, speedScale: Math.min(1, speedScale)}
  }

  private speedRange(): {min: number; max: number} {
    let min = positiveOr(this.launchSpeedMin, DEFAULTS.launchSpeedMin, 2000)
    let max = positiveOr(this.launchSpeedMax, DEFAULTS.launchSpeedMax, 2000)
    if (min > max) {
      const swap = min
      min = max
      max = swap
    }
    return {min, max}
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Done, stop
  // ---------------------------------------------------------------------------------------------------------------

  private finish(take: number): void {
    if (take !== this.take) return
    const done = this.onDone
    this.onDone = null
    this.playing = false
    print(TAG + " done after " + this.clock.elapsed.toFixed(2) + " s: " + this.copies.length + " out, "
      + this.landedCount + " landed, " + this.settledCount + " frozen" + (this.scriptedAll ? " (scripted falls)" : ""))
    if (done) done()
  }

  /**
   * Stops everything. `immediate` destroys at once (play(), OnDestroy); otherwise the copies shrink away over 0.25 s
   * first. Anything still shrinking from an earlier stop() goes at once. Never touches asset.model.
   */
  private halt(immediate: boolean): void {
    const was = this.playing || this.root !== null
    this.take++
    if (this.clock) this.clock.cancelAll()
    // The clock just cancelled any earlier shrink: destroy what it left.
    for (const old of this.dying) destroyObject(old, TAG)
    this.dying = []
    const root = this.root
    const copies = this.copies
    this.root = null
    this.copies = []
    this.asset = null
    this.basis = null
    this.onDone = null
    this.playing = false
    this.begun = false
    if (root && !isNull(root)) {
      if (immediate || !this.clock || this.clock.disposed || copies.length === 0) destroyObject(root, TAG)
      else this.shrinkAway(root, copies)
    }
    if (was) print(TAG + " stopped" + (root && !immediate && copies.length > 0 ? " (" + copies.length + " copies shrink away)" : ""))
  }

  private shrinkAway(root: SceneObject, copies: SpillCopy[]): void {
    this.dying.push(root)
    this.clock.tween(SHRINK_SECONDS, (p) => {
      const f = Math.max(0.001, 1 - easeInCubic(p))
      for (const copy of copies) {
        if (!isNull(copy.holder)) this.setVisualScale(copy, f)
      }
    }, () => {
      destroyObject(root, TAG)
      this.dying = this.dying.filter((object) => object !== root)
    })
  }

  private resetCounters(): void {
    this.copies = []
    this.floorY = 0
    this.floorSource = ""
    this.begun = false
    this.lastEmitAt = 0
    this.planned = 0
    this.landedCount = 0
    this.settledCount = 0
    this.firstLandingLogged = false
    this.scriptedAll = false
    this.physicsVerified = false
    this.lastThudAt = -1
    this.warned = {}
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------------------------------------------

  /** The model scaled by copy.scale × f, centred on the holder (the model's base sits half its height below). */
  private setVisualScale(copy: SpillCopy, f: number): void {
    const s = copy.scale * f
    copy.visualTransform.setLocalScale(new vec3(s, s, s))
    copy.visualTransform.setLocalPosition(new vec3(0, -copy.halfHeight * s, 0))
  }

  private seedIsRandom(): boolean {
    return !(typeof this.seed === "number" && isFinite(this.seed) && this.seed >= 0)
  }

  /** The seed input, or a fresh random one when it is −1 (or missing). */
  private resolveSeed(): number {
    if (!this.seedIsRandom()) return Math.floor(this.seed)
    return Math.floor(Math.random() * 1000000)
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned[key]) return
    this.warned[key] = true
    print(TAG + " " + message)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Sound
  // ---------------------------------------------------------------------------------------------------------------

  /** Three low-latency voices, built in OnStart (playbackMode belongs there on Specs). They live with this script. */
  private ensureVoices(): void {
    if (this.voices.length > 0) return
    const clips = this.resolveClips()
    if (clips.length === 0) return
    try {
      const holder = global.scene.createSceneObject("BR_SpillAudio")
      holder.setParent(this.getSceneObject())
      for (let i = 0; i < THUD_VOICES; i++) {
        const audio = holder.createComponent("Component.AudioComponent")
        audio.audioTrack = clips[i % clips.length]
        audio.volume = 0
        try {
          audio.playbackMode = Audio.PlaybackMode.LowLatency
        } catch (error) {
          if (i === 0) print(TAG + " LowLatency unavailable: " + String(error))
        }
        this.voices.push(audio)
      }
    } catch (error) {
      print(TAG + " couldn't make thud voices, the spill is silent: " + String(error))
      this.voices = []
    }
  }

  private resolveClips(): AudioTrackAsset[] {
    if (this.impactSound && !isNull(this.impactSound)) return [this.impactSound]
    const clips: AudioTrackAsset[] = []
    const load = (fn: () => AudioTrackAsset) => {
      try {
        clips.push(fn())
      } catch (error) {
        this.warnOnce("clip", "a thud clip is missing: " + String(error))
      }
    }
    load(() => requireAsset("../../Audio/Payoff/spill_thud_01.wav") as AudioTrackAsset)
    load(() => requireAsset("../../Audio/Payoff/spill_thud_02.wav") as AudioTrackAsset)
    load(() => requireAsset("../../Audio/Payoff/spill_thud_03.wav") as AudioTrackAsset)
    return clips
  }

  /** A soft thud: louder for harder landings, at most one every 50 ms, round-robin over three voices. */
  private thud(impactSpeed: number, gain: number): void {
    if (!this.started || this.voices.length === 0) return
    const now = this.clock.elapsed
    if (this.lastThudAt >= 0 && now - this.lastThudAt < THUD_GAP_S) return
    const strength = clamp01((impactSpeed - THUD_MIN_SPEED) / (THUD_FULL_SPEED - THUD_MIN_SPEED))
    if (strength <= 0) return
    const volume = clamp01(positiveOr(this.impactVolume, DEFAULTS.impactVolume, 1) * gain * (0.35 + 0.65 * strength))
    const voice = this.voices[this.nextVoice % this.voices.length]
    this.nextVoice = (this.nextVoice + 1) % this.voices.length
    this.lastThudAt = now
    try {
      if (voice.isPlaying()) voice.stop(false)
      voice.volume = volume
      voice.play(1)
    } catch (error) {
      this.warnOnce("thud", "thud failed: " + String(error))
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Maths
// ---------------------------------------------------------------------------------------------------------------------

/** The model's size (cm): asset.sizeCm, each side at least 1 cm, or 35 cm if it's missing or broken. */
function modelSize(asset: BRAsset): vec3 {
  const size = asset ? asset.sizeCm : null
  const ok = (v: number) => typeof v === "number" && isFinite(v) && v > 0 && v < 10000
  if (!size || !ok(size.x) || !ok(size.y) || !ok(size.z)) {
    return new vec3(FALLBACK_SIZE_CM, FALLBACK_SIZE_CM, FALLBACK_SIZE_CM)
  }
  return new vec3(Math.max(1, size.x), Math.max(1, size.y), Math.max(1, size.z))
}

/** Half-extent of a box (half sizes `half`, turned by `rotation`) along the unit direction `axis`. */
function extentAlong(rotation: quat, half: vec3, axis: vec3): number {
  const x = Math.abs(rotation.multiplyVec3(new vec3(1, 0, 0)).dot(axis)) * half.x
  const y = Math.abs(rotation.multiplyVec3(new vec3(0, 1, 0)).dot(axis)) * half.y
  const z = Math.abs(rotation.multiplyVec3(new vec3(0, 0, 1)).dot(axis)) * half.z
  return x + y + z
}

/** Seconds to fall `height` cm when thrown up at `upward` cm/s. */
function landingTime(height: number, upward: number): number {
  const g = GRAVITY_CM
  return (upward + Math.sqrt(upward * upward + 2 * g * Math.max(0, height))) / g
}

/** An angular velocity (rad/s, axis × speed) as a rotation per second. */
function spinQuat(spin: vec3): quat {
  const speed = spin.length
  if (speed < 1e-4) return quat.quatIdentity()
  return quat.angleAxis(Math.min(speed, Math.PI * 0.9), spin.uniformScale(1 / speed))
}

/** `rotation` turned upright: the same heading, base down. */
function upright(rotation: quat): quat {
  const forward = rotation.multiplyVec3(new vec3(0, 0, 1))
  const flat = new vec3(forward.x, 0, forward.z)
  return quat.lookAt(flat.length > 0.01 ? flat.normalize() : new vec3(0, 0, 1), vec3.up())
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

/** A scale input within 0.1..1.5, or its default. */
function clampScale(value: number | undefined, fallback: number): number {
  const v = positiveOr(value, fallback, MAX_SCALE)
  return Math.max(MIN_SCALE, v)
}
