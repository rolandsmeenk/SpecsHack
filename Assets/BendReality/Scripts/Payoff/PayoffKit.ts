import {Asset as BRAsset, WallHit} from "../Core/BendRealityTypes"
import {brHeadPose} from "../UI/BRTheme"
import {makeTexture, readSquare} from "../Skin/TilePixels"

/**
 * PayoffKit: shared helpers for the payoff effects (plain module, no @component). Every effect under BR_Payoffs uses
 * these, so the pose maths, the floor, the copies, the clone budget and the timers behave the same in every effect.
 * Start from PayoffTemplate.ts; the rules are in Docs/INTEGRATION.md §11 and on PayoffModule (BendRealityTypes.ts).
 *
 *   headPose()                     the wearer's head: position, forward, up, right (never throws)
 *   wallBasis(anchor, hit)         the rift's wall: origin, right, up, normal (+Z out of the wall), rotation
 *   wallPoint(basis, x, y, z)      a point in wall space (cm): x right, y up, z out of the wall
 *   findFloor(clock, place, cb)    the floor's height under the rift (World Query on Specs, head − 150 cm otherwise)
 *   quickFloor(place)              the best floor height known right now (cache, else head − 150 cm), synchronous
 *   cloneModel(asset, parent)      a visual-only copy of asset.model, sharing its materials
 *   triangleCount(model)           triangles in a hierarchy's meshes
 *   cloneBudget(asset, wanted)     how many copies Specs can afford (≤ 24, ≤ 400k triangles with the trophy)
 *   PayoffClock                    after(), onFrame(), tween(), own(), cancelAll(): one UpdateEvent per effect
 *   SeededRandom, hashSeed()       deterministic randomness, so a take can be filmed twice the same
 *   easings                        clamp01, lerp, smooth01, smoothstep, easeOutCubic, easeInCubic, easeInOutCubic,
 *                                  easeOutBack, easeOutBounce
 *   PayoffBody, stepBody()         falling, bouncing, resting on the floor (gravity in cm/s²)
 *   makeRoot(), destroyObject()    a scene-root parent for an effect's objects, and a safe destroy
 *   pickSkin(), quadMesh(), unlitMaterial()   a seamless catch, a shared unit quad, the unlit image material
 *   evenSkin()                     a catch with its photo lighting evened out, for big real-scale repeats
 *
 * Units are cm and seconds; runtime rotations are radians. Specs' display is additive: black is see-through, so fade
 * by scaling colour towards black, and dark texels vanish.
 */

const TAG = "[PayoffKit]"

// ---------------------------------------------------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------------------------------------------------

/** Floor fallback: this far below the eyes (cm). Also what Preview always gets (World Query doesn't run there). */
export const FLOOR_BELOW_HEAD_CM = 150
/** The floor is never higher than this below the rift's centre (cm). */
export const FLOOR_BELOW_RIFT_MIN_CM = 70
/** The floor probes aim this far out from the wall's base, under the rift (cm). */
const FLOOR_PROBE_OUT_CM = 60
/** Side probes this far left and right of the middle one, along the wall (cm). */
const FLOOR_PROBE_SIDE_CM = 45
/** A floor hit's normal must point at least this much up. */
const FLOOR_MIN_NORMAL_Y = 0.8
/** Hits within this height of each other count as the same surface (cm). */
const FLOOR_AGREE_CM = 8
/** Floor hits outside this band below the eyes are ignored (cm): ceilings, shelves, holes in the depth. */
const FLOOR_BAND_MIN_CM = 50
const FLOOR_BAND_MAX_CM = 260
/** Two volleys of rays (s after the call), then the answer at the timeout. */
const FLOOR_VOLLEYS_S = [0.05, 0.3]
const FLOOR_TIMEOUT_S = 0.6
/** A good World Query floor is reused this long (s) while the rift stays within FLOOR_CACHE_RADIUS_CM of it. */
const FLOOR_CACHE_S = 30
const FLOOR_CACHE_RADIUS_CM = 300

/** Most copies of the model any effect may show at once. */
export const MAX_COPIES = 24
/** Triangle budget for the copies plus the trophy (Specs holds frame rate well under this). */
export const MAX_TRIANGLES = 400000
/** Assumed triangles per model if the mesh can't be read (Meshy's target polycount). */
const FALLBACK_TRIANGLES = 30000

/** Gravity in cm/s². */
export const GRAVITY_CM = 980

/** Hierarchy walks stop here (deep or huge hierarchies are not models). */
const MAX_DEPTH = 16
const MAX_NODES = 512

// ---------------------------------------------------------------------------------------------------------------------
// Poses
// ---------------------------------------------------------------------------------------------------------------------

export interface HeadPose {
  position: vec3
  /** Unit vector the wearer looks along. */
  forward: vec3
  up: vec3
  right: vec3
}

let headWarned = false

/** The wearer's head (the world camera). Never throws: with no camera yet it answers the origin, looking along −Z. */
export function headPose(): HeadPose {
  try {
    return brHeadPose()
  } catch (error) {
    if (!headWarned) print(TAG + " no camera yet, using the origin: " + String(error))
    headWarned = true
    return {position: vec3.zero(), forward: new vec3(0, 0, -1), up: vec3.up(), right: vec3.right()}
  }
}

/** The rift's wall. `rotation` turns +Z onto `normal` and +Y onto `up`. All vectors are unit length. */
export interface WallBasis {
  /** The rift's centre on the wall (world cm). */
  origin: vec3
  /** Along the wall, level with the floor. */
  right: vec3
  /** Along the wall, as close to world up as the wall allows. */
  up: vec3
  /** Out of the wall, toward the wearer. */
  normal: vec3
  rotation: quat
  /** Which input it came from: "anchor", "wall hit" or "gaze". */
  source: string
}

/** Anything wallBasis() and findFloor() accept: the anchor, the WallHit, or a basis already made. */
export type WallPlace = SceneObject | WallHit | WallBasis | null | undefined

/**
 * The wall basis of the first usable place, e.g. `wallBasis(anchor, hit)`: the anchor (its position, +Z out of the
 * wall), else the WallHit, else a pretend wall 150 cm ahead of the wearer. The basis is always level: `right` is
 * horizontal and `up` is world up laid onto the wall.
 */
export function wallBasis(...places: WallPlace[]): WallBasis {
  for (const place of places) {
    const basis = toBasis(place)
    if (basis) return basis
  }
  const head = headPose()
  let ahead = new vec3(head.forward.x, 0, head.forward.z)
  if (ahead.length < 0.01) ahead = new vec3(0, 0, -1)
  ahead = ahead.normalize()
  print(TAG + " no anchor or wall hit: using a pretend wall 150 cm ahead")
  return makeBasis(head.position.add(ahead.uniformScale(150)), ahead.uniformScale(-1), "gaze")
}

/** A point in wall space: `x` cm along `right`, `y` cm along `up`, `z` cm out of the wall, from the rift's centre. */
export function wallPoint(basis: WallBasis, x: number, y: number, z: number): vec3 {
  return basis.origin.add(basis.right.uniformScale(x)).add(basis.up.uniformScale(y)).add(basis.normal.uniformScale(z))
}

/** A rotation whose +Z is `forward` and whose +Y is as close to `up` as possible (safe when they're parallel). */
export function lookRotation(forward: vec3, up: vec3 = vec3.up()): quat {
  const f = forward.length > 1e-4 ? forward.normalize() : new vec3(0, 0, 1)
  const u = Math.abs(f.dot(up.normalize())) > 0.98 ? (Math.abs(f.y) > 0.9 ? new vec3(0, 0, 1) : vec3.up()) : up
  return quat.lookAt(f, u)
}

function toBasis(place: WallPlace): WallBasis | null {
  if (!place) return null
  const candidate = place as unknown as {getTransform?: unknown; origin?: unknown; right?: unknown}
  if (typeof candidate.getTransform === "function") {
    const anchor = place as SceneObject
    if (isNull(anchor)) return null
    const transform = anchor.getTransform()
    const normal = transform.getWorldRotation().multiplyVec3(new vec3(0, 0, 1))
    return makeBasis(transform.getWorldPosition(), normal, "anchor")
  }
  if (candidate.origin && candidate.right) return place as WallBasis
  const hit = place as WallHit
  if (hit.position && hit.normal && hit.normal.length > 0.01) return makeBasis(hit.position, hit.normal, "wall hit")
  return null
}

function makeBasis(origin: vec3, normalIn: vec3, source: string): WallBasis {
  const normal = normalIn.normalize()
  // World up laid onto the wall; a floor-like normal falls back to world forward for "up".
  let up = vec3.up().sub(normal.uniformScale(normal.y))
  if (up.length < 0.05) up = new vec3(0, 0, -1).sub(normal.uniformScale(-normal.z))
  up = up.normalize()
  const right = up.cross(normal).normalize()
  return {origin, right, up, normal, rotation: quat.lookAt(normal, up), source}
}

// ---------------------------------------------------------------------------------------------------------------------
// Floor
// ---------------------------------------------------------------------------------------------------------------------

/** Where a floor height came from, for logs: "world query", "cache", "head height" or "head height (Preview)". */
export type FloorSource = string

interface CachedFloor {
  y: number
  at: number
  near: vec3
}

let cachedFloor: CachedFloor | null = null

/**
 * The best floor height known right now, without waiting: a recent World Query floor near this place, else the head
 * height − 150 cm, clamped to at least 70 cm below the rift. Use it to start at once, then refine with findFloor().
 */
export function quickFloor(place: WallPlace): number {
  const basis = wallBasis(place)
  const cached = freshCache(basis.origin)
  return clampFloor(cached !== null ? cached : headPose().position.y - FLOOR_BELOW_HEAD_CM, basis)
}

/**
 * The floor's height (world y, cm) under the rift, passed to `callback(floorY, source)` exactly once, unless cancelled.
 *
 * On Specs: a World Query session casts three rays from the eyes down toward the floor about 60 cm out from the wall's
 * base (middle, left, right), in two volleys; the answer is the highest height that two hits agree on (normal.y > 0.8),
 * else head − 150 cm at the 0.6 s timeout. Preview (no World Query) answers head − 150 cm. Either way the floor is at
 * least 70 cm below the rift's centre. A good floor is cached for 30 s. The session is always stopped.
 *
 * The callback may run synchronously (cache, Preview) or up to 0.6 s later. Returns a cancel function; the search is
 * also cancelled by `clock.cancelAll()`, so an effect's stop() needs nothing extra.
 */
export function findFloor(clock: PayoffClock, place: WallPlace, callback: (floorY: number, source: FloorSource) => void): () => void {
  const basis = wallBasis(place)
  const head = headPose()
  const fallbackY = head.position.y - FLOOR_BELOW_HEAD_CM
  let settled = false
  let session: HitTestSession | null = null
  const timers: (() => void)[] = []

  const release = (): void => {
    for (const cancel of timers) cancel()
    timers.length = 0
    const open = session
    session = null
    if (!open) return
    try {
      open.stop()
    } catch (error) {
      print(TAG + " floor session stop failed: " + String(error))
    }
  }
  const answer = (y: number, source: FloorSource): void => {
    if (settled) return
    settled = true
    release()
    const floorY = clampFloor(y, basis)
    print(TAG + " floor at y " + floorY.toFixed(0) + " cm (" + source + (floorY !== y ? ", clamped under the rift" : "") + ")")
    try {
      callback(floorY, source)
    } catch (error) {
      print(TAG + " floor callback threw: " + String(error))
    }
  }
  const cancel = (): void => {
    settled = true
    release()
  }

  const cached = freshCache(basis.origin)
  if (cached !== null) {
    answer(cached, "cache")
    return cancel
  }
  if (global.deviceInfoSystem.isEditor()) {
    answer(fallbackY, "head height (Preview)")
    return cancel
  }
  if (clock.disposed) {
    // No timers can run, so a session opened now could never be released.
    answer(fallbackY, "head height (the effect is gone)")
    return cancel
  }

  try {
    const worldQuery = require("LensStudio:WorldQueryModule") as WorldQueryModule
    session = worldQuery.createHitTestSession()
    session.start()
  } catch (error) {
    session = null
    answer(fallbackY, "head height (no World Query: " + String(error) + ")")
    return cancel
  }

  // Aim points on a guessed floor, 60 cm out from the wall's base under the rift; rays run 1.8× past them.
  const base = basis.origin.add(basis.normal.uniformScale(FLOOR_PROBE_OUT_CM))
  const aims = [0, -FLOOR_PROBE_SIDE_CM, FLOOR_PROBE_SIDE_CM].map((side) => {
    const p = base.add(basis.right.uniformScale(side))
    return new vec3(p.x, Math.min(fallbackY, basis.origin.y - FLOOR_BELOW_RIFT_MIN_CM), p.z)
  })
  const hits: number[] = []
  let outstanding = 0
  let volleysFired = 0

  const decide = (final: boolean): void => {
    if (settled) return
    const y = agreedFloor(hits, head.position.y)
    if (y !== null && (final || hits.length >= 2)) {
      cachedFloor = {y, at: getTime(), near: basis.origin}
      answer(y, "world query, " + hits.length + " hit" + (hits.length === 1 ? "" : "s"))
    } else if (final) {
      answer(fallbackY, "head height (World Query found no floor)")
    }
  }
  const volley = (): void => {
    const open = session
    if (settled || !open) return
    volleysFired++
    const eye = headPose().position
    for (const aim of aims) {
      const end = eye.add(aim.sub(eye).uniformScale(1.8))
      outstanding++
      try {
        open.hitTest(eye, end, (result) => {
          outstanding--
          if (settled) return
          if (result && result.normal && result.normal.normalize().y > FLOOR_MIN_NORMAL_Y) hits.push(result.position.y)
          if (outstanding === 0) decide(volleysFired >= FLOOR_VOLLEYS_S.length)
        })
      } catch (error) {
        outstanding--
        print(TAG + " floor ray failed: " + String(error))
      }
    }
  }
  for (const at of FLOOR_VOLLEYS_S) timers.push(clock.after(at, volley))
  timers.push(clock.after(FLOOR_TIMEOUT_S, () => decide(true)))
  clock.own(cancel)
  return cancel
}

/** The highest floor height at least two hits agree on (or the only hit), inside the plausible band below the eyes. */
function agreedFloor(hits: number[], headY: number): number | null {
  const band = hits.filter((y) => y <= headY - FLOOR_BAND_MIN_CM && y >= headY - FLOOR_BAND_MAX_CM)
  if (band.length === 0) return null
  if (band.length === 1) return band[0]
  let best: number | null = null
  for (const y of band) {
    const agreeing = band.filter((other) => Math.abs(other - y) <= FLOOR_AGREE_CM)
    if (agreeing.length < 2) continue
    const mean = agreeing.reduce((sum, v) => sum + v, 0) / agreeing.length
    if (best === null || mean > best) best = mean
  }
  return best
}

function freshCache(near: vec3): number | null {
  const cache = cachedFloor
  if (!cache) return null
  if (getTime() - cache.at > FLOOR_CACHE_S) return null
  const dx = cache.near.x - near.x
  const dz = cache.near.z - near.z
  if (Math.sqrt(dx * dx + dz * dz) > FLOOR_CACHE_RADIUS_CM) return null
  return cache.y
}

function clampFloor(y: number, basis: WallBasis): number {
  return Math.min(y, basis.origin.y - FLOOR_BELOW_RIFT_MIN_CM)
}

// ---------------------------------------------------------------------------------------------------------------------
// Copies of the model
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A visual-only copy of `asset.model` (or of any model SceneObject) under `parent` (null = the scene root): the same
 * node tree, local transforms and RenderMeshVisuals (same meshes, same shared materials), enabled, at its natural
 * size, base-centred, with an identity local transform on its root, so you place it yourself. Never touches the
 * original. Skips runtime helpers on the original (Emerge's BR_Grab collider, labels, anything named BR_*, anything
 * with a collider or a script), so copies have no physics or interaction. Returns null if there's nothing to copy.
 * Destroy copies yourself in stop() (destroying their parent is enough).
 */
export function cloneModel(asset: BRAsset | SceneObject, parent: SceneObject | null, name: string = "BR_Copy"): SceneObject | null {
  const source = modelOf(asset)
  if (!source) {
    print(TAG + " cloneModel: no model to copy")
    return null
  }
  try {
    const root = global.scene.createSceneObject(name)
    root.layer = source.layer
    if (parent && !isNull(parent)) root.setParent(parent)
    const transform = root.getTransform()
    transform.setLocalPosition(vec3.zero())
    transform.setLocalRotation(quat.quatIdentity())
    transform.setLocalScale(vec3.one())
    const budget = {nodes: 0}
    copyVisuals(source, root)
    copyChildren(source, root, 1, budget)
    root.enabled = true
    return root
  } catch (error) {
    print(TAG + " cloneModel failed: " + String(error))
    return null
  }
}

function copyChildren(source: SceneObject, target: SceneObject, depth: number, budget: {nodes: number}): void {
  if (depth > MAX_DEPTH) return
  for (let i = 0; i < source.getChildrenCount(); i++) {
    const child = source.getChild(i)
    if (!isModelPart(child)) continue
    if (++budget.nodes > MAX_NODES) return
    const copy = global.scene.createSceneObject(child.name)
    copy.layer = child.layer
    copy.setParent(target)
    const from = child.getTransform()
    const to = copy.getTransform()
    to.setLocalPosition(from.getLocalPosition())
    to.setLocalRotation(from.getLocalRotation())
    to.setLocalScale(from.getLocalScale())
    copyVisuals(child, copy)
    copyChildren(child, copy, depth + 1, budget)
    copy.enabled = child.enabled
  }
}

function copyVisuals(source: SceneObject, target: SceneObject): void {
  for (const visual of source.getComponents("Component.RenderMeshVisual")) {
    const copy = target.copyComponent(visual)
    copy.enabled = visual.enabled
  }
}

/** A node that belongs to the mesh itself, not a helper someone parented under it at runtime. */
function isModelPart(object: SceneObject): boolean {
  if (object.name.indexOf("BR_") === 0) return false
  if (object.getComponent("Physics.ColliderComponent")) return false
  if (object.getComponent("Component.ScriptComponent")) return false
  return true
}

function modelOf(asset: BRAsset | SceneObject | null | undefined): SceneObject | null {
  if (!asset) return null
  const candidate = asset as unknown as {getTransform?: unknown; model?: SceneObject}
  const model = typeof candidate.getTransform === "function" ? (asset as SceneObject) : candidate.model
  return model && !isNull(model) ? model : null
}

/** Triangles in every RenderMeshVisual under `model` (helpers skipped, as cloneModel does). 0 if none can be read. */
export function triangleCount(model: SceneObject | null | undefined): number {
  if (!model || isNull(model)) return 0
  let total = 0
  const pending: {object: SceneObject; depth: number}[] = [{object: model, depth: 0}]
  let nodes = 0
  while (pending.length > 0 && nodes++ < MAX_NODES) {
    const {object, depth} = pending.pop()!
    for (const visual of object.getComponents("Component.RenderMeshVisual")) total += meshTriangles(visual.mesh)
    if (depth >= MAX_DEPTH) continue
    for (let i = 0; i < object.getChildrenCount(); i++) {
      const child = object.getChild(i)
      if (isModelPart(child)) pending.push({object: child, depth: depth + 1})
    }
  }
  return total
}

function meshTriangles(mesh: RenderMesh | null | undefined): number {
  if (!mesh) return 0
  try {
    let indices = 0
    try {
      indices = mesh.getIndexBuffer().length
    } catch (error) {
      indices = mesh.extractIndices().length
    }
    if (indices === 0) {
      // Not indexed: three positions (of three floats each) per triangle.
      return Math.floor(mesh.getVertexDataForAttribute("position").length / 9)
    }
    if (mesh.topology === MeshTopology.TriangleStrip) return Math.max(0, indices - 2)
    if (mesh.topology === MeshTopology.Triangles) return Math.floor(indices / 3)
    return 0
  } catch (error) {
    print(TAG + " couldn't read a mesh's triangles: " + String(error))
    return 0
  }
}

const triangleCache = new WeakMap<object, number>()

/**
 * How many copies of the asset's model to show: `wanted`, capped at MAX_COPIES (24) and so the copies plus the trophy
 * stay under `maxTriangles` (400k). At least 1 when wanted ≥ 1. Counts the model once per asset and logs the sums.
 */
export function cloneBudget(asset: BRAsset, wanted: number, maxTriangles: number = MAX_TRIANGLES): number {
  const want = Math.max(0, Math.floor(isFinite(wanted) ? wanted : 0))
  if (want === 0) return 0
  let triangles = asset ? triangleCache.get(asset) : undefined
  if (triangles === undefined) {
    triangles = asset ? triangleCount(asset.model) : 0
    if (triangles <= 0) {
      print(TAG + " couldn't count the model's triangles: assuming " + FALLBACK_TRIANGLES)
      triangles = FALLBACK_TRIANGLES
    }
    if (asset) triangleCache.set(asset, triangles)
  }
  const affordable = Math.floor(maxTriangles / triangles) - 1
  const count = Math.max(1, Math.min(want, MAX_COPIES, affordable))
  print(TAG + " clone budget: " + triangles + " triangles a copy, " + count + " of " + want + " wanted (cap " +
    MAX_COPIES + " copies, " + Math.round(maxTriangles / 1000) + "k triangles)")
  return count
}

// ---------------------------------------------------------------------------------------------------------------------
// Clock: one UpdateEvent per effect
// ---------------------------------------------------------------------------------------------------------------------

interface ClockTask {
  at: number
  started: number
  fn: (dt: number, t: number) => boolean | void
  repeat: boolean
  cancelled: boolean
}

/**
 * A tiny per-effect scheduler on its owner's UpdateEvent. Create it in onAwake: `this.clock = new PayoffClock(this,
 * "[Spill]")`. Everything it runs is cancelled by cancelAll() (call it first thing in stop()) and when the owner is
 * destroyed; nothing runs synchronously inside the call that schedules it. A callback that throws is logged with the
 * tag (an onFrame callback that throws is dropped), and the others carry on.
 */
export class PayoffClock {
  private event: SceneEvent | null = null
  private tasks: ClockTask[] = []
  private owned: (() => void)[] = []
  private generation = 0
  private startedAt = 0
  private dead = false
  private destroyHooked = false

  constructor(private readonly owner: BaseScriptComponent, private readonly tag: string = "[Payoff]") {
    this.startedAt = getTime()
  }

  /** Zeroes `elapsed`. Call it in play(). */
  start(): void {
    this.startedAt = getTime()
  }

  /** Seconds since start(). */
  get elapsed(): number {
    return getTime() - this.startedAt
  }

  /** True once the owner has been destroyed: nothing will run again. */
  get disposed(): boolean {
    return this.dead
  }

  /** Runs `fn` once, `seconds` from now (0 = next frame). Returns a cancel function. */
  after(seconds: number, fn: () => void): () => void {
    const delay = isFinite(seconds) ? Math.max(0, seconds) : 0
    return this.add(delay, () => {
      fn()
      return false
    }, false)
  }

  /**
   * Runs `fn(dt, t)` every frame from the next one, `t` = seconds since this onFrame began, until it returns false
   * (exactly false; undefined carries on) or is cancelled. Returns a cancel function.
   */
  onFrame(fn: (dt: number, t: number) => boolean | void): () => void {
    return this.add(0, fn, true)
  }

  /**
   * Calls `step(p)` every frame with p going 0 → 1 over `seconds` (the last call is exactly 1), then `then()`.
   * Ease p yourself (e.g. step(easeOutCubic(p))). Returns a cancel function.
   */
  tween(seconds: number, step: (p: number) => void, then?: () => void): () => void {
    const duration = isFinite(seconds) && seconds > 0 ? seconds : 0
    return this.onFrame((dt, t) => {
      const p = duration > 0 ? Math.min(1, t / duration) : 1
      step(p)
      if (p < 1) return true
      if (then) then()
      return false
    })
  }

  /** Something to undo on cancelAll() (a World Query session, a sound): `cancel` runs once, guarded. */
  own(cancel: () => void): void {
    if (this.dead) {
      this.safe("own", cancel)
      return
    }
    this.owned.push(cancel)
  }

  /** Cancels every timer, frame callback and owned thing. The clock stays usable. Safe any time, any number of times. */
  cancelAll(): void {
    this.generation++
    for (const task of this.tasks) task.cancelled = true
    this.tasks = []
    const owned = this.owned
    this.owned = []
    for (const cancel of owned) this.safe("cancel", cancel)
    this.setRunning(false)
  }

  private add(delay: number, fn: ClockTask["fn"], repeat: boolean): () => void {
    if (this.dead) return () => {}
    const now = getTime()
    const task: ClockTask = {at: now + delay, started: now, fn, repeat, cancelled: false}
    this.tasks.push(task)
    this.setRunning(true)
    return () => {
      task.cancelled = true
    }
  }

  private setRunning(on: boolean): void {
    if (on && !this.event && !this.dead) {
      try {
        this.event = this.owner.createEvent("UpdateEvent")
        this.event.bind(() => this.tick())
        if (!this.destroyHooked) {
          this.destroyHooked = true
          this.owner.createEvent("OnDestroyEvent").bind(() => this.dispose())
        }
      } catch (error) {
        print(this.tag + " clock couldn't start: " + String(error))
        this.event = null
      }
    }
    if (this.event) this.event.enabled = on && !this.dead
  }

  private tick(): void {
    if (this.dead) {
      this.setRunning(false)
      return
    }
    const now = getTime()
    const dt = getDeltaTime()
    const generation = this.generation
    // Tasks added while this frame runs wait for the next frame.
    const due = this.tasks.slice()
    for (const task of due) {
      if (generation !== this.generation || this.dead) break
      if (task.cancelled) continue
      if (task.at > now) continue
      let keep = false
      try {
        const result = task.fn(dt, now - task.started)
        keep = task.repeat && result !== false
      } catch (error) {
        print(this.tag + " " + (task.repeat ? "frame" : "timer") + " callback threw: " + String(error))
        keep = false
      }
      if (!keep) task.cancelled = true
    }
    this.tasks = this.tasks.filter((task) => !task.cancelled)
    if (this.tasks.length === 0) this.setRunning(false)
  }

  private dispose(): void {
    this.cancelAll()
    this.dead = true
    this.setRunning(false)
  }

  private safe(label: string, fn: () => void): void {
    try {
      fn()
    } catch (error) {
      print(this.tag + " " + label + " threw: " + String(error))
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Seeded randomness
// ---------------------------------------------------------------------------------------------------------------------

/** FNV-1a of a string: a seed from a name, e.g. hashSeed(asset.name). */
export function hashSeed(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Deterministic randomness (mulberry32): the same seed gives the same take. */
export class SeededRandom {
  private state: number

  constructor(seed: number | string = 1105) {
    this.state = (typeof seed === "string" ? hashSeed(seed) : Math.floor(seed)) >>> 0
  }

  /** [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0
    let t = this.state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  /** [min, max). */
  range(min: number, max: number): number {
    return min + (max - min) * this.next()
  }

  /** An integer in [0, count). */
  int(count: number): number {
    return Math.floor(this.next() * Math.max(0, count))
  }

  /** One of `items` (undefined if empty). */
  pick<T>(items: T[]): T {
    return items[this.int(items.length)]
  }

  chance(probability: number): boolean {
    return this.next() < probability
  }

  sign(): number {
    return this.next() < 0.5 ? -1 : 1
  }

  /** A random unit vector. */
  direction(): vec3 {
    const z = this.range(-1, 1)
    const a = this.range(0, Math.PI * 2)
    const r = Math.sqrt(1 - z * z)
    return new vec3(r * Math.cos(a), r * Math.sin(a), z)
  }

  /** A random rotation (uniform). */
  rotation(): quat {
    const u1 = this.next()
    const u2 = this.next() * Math.PI * 2
    const u3 = this.next() * Math.PI * 2
    const a = Math.sqrt(1 - u1)
    const b = Math.sqrt(u1)
    return new quat(a * Math.cos(u2), b * Math.sin(u3), b * Math.cos(u3), a * Math.sin(u2))
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Easings (t in 0..1 unless noted)
// ---------------------------------------------------------------------------------------------------------------------

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Hermite 3t² − 2t³ on a clamped t. */
export function smooth01(t: number): number {
  const x = clamp01(t)
  return x * x * (3 - 2 * x)
}

/** 0 below edge0, 1 above edge1, smooth between (GLSL smoothstep). */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1
  return smooth01((x - edge0) / (edge1 - edge0))
}

export function easeOutCubic(t: number): number {
  const x = 1 - clamp01(t)
  return 1 - x * x * x
}

export function easeInCubic(t: number): number {
  const x = clamp01(t)
  return x * x * x
}

export function easeInOutCubic(t: number): number {
  const x = clamp01(t)
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2
}

/** Overshoots past 1 and settles back (s = 1.70158 is about 10 %). */
export function easeOutBack(t: number, s: number = 1.70158): number {
  const x = clamp01(t) - 1
  return 1 + (s + 1) * x * x * x + s * x * x
}

/** A ball dropped on a hard floor: three shrinking bounces. */
export function easeOutBounce(t: number): number {
  let x = clamp01(t)
  const n = 7.5625
  const d = 2.75
  if (x < 1 / d) return n * x * x
  if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75
  if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375
  return n * (x -= 2.625 / d) * x + 0.984375
}

// ---------------------------------------------------------------------------------------------------------------------
// Falling bodies
// ---------------------------------------------------------------------------------------------------------------------

/** A thing that falls, bounces and comes to rest. `position` is its base (the model is base-centred). */
export interface PayoffBody {
  position: vec3
  velocity: vec3
  /** True once it has settled on the floor; stepBody leaves it alone after that. */
  resting: boolean
  /** Number of times it has hit the floor. */
  bounces: number
}

export interface BodyOptions {
  /** Bounce: fraction of the vertical speed kept (0.3). */
  restitution?: number
  /** Fraction of the sideways speed kept per bounce (0.6), and sliding drag per second on the floor (3). */
  friction?: number
  slideDrag?: number
  /** It rests once a bounce leaves less than this vertical speed (cm/s, 40). */
  restSpeed?: number
  /** cm/s² (GRAVITY_CM). */
  gravity?: number
}

export function makeBody(position: vec3, velocity: vec3 = vec3.zero()): PayoffBody {
  return {position, velocity, resting: false, bounces: 0}
}

/**
 * Advances `body` by `dt` seconds under gravity with a floor at `floorY`. Returns true on the frame it hits the floor
 * (play a thud, puff dust). A resting body slides to a stop and stays on the floor.
 */
export function stepBody(body: PayoffBody, dt: number, floorY: number, options: BodyOptions = {}): boolean {
  const step = Math.min(Math.max(dt, 0), 1 / 20)
  if (step <= 0) return false
  const gravity = options.gravity ?? GRAVITY_CM
  const restitution = options.restitution ?? 0.3
  const friction = options.friction ?? 0.6
  const slideDrag = options.slideDrag ?? 3
  const restSpeed = options.restSpeed ?? 40
  let p = body.position
  let v = body.velocity
  if (body.resting) {
    const keep = Math.max(0, 1 - slideDrag * step)
    v = new vec3(v.x * keep, 0, v.z * keep)
    body.velocity = v
    body.position = new vec3(p.x + v.x * step, floorY, p.z + v.z * step)
    return false
  }
  v = new vec3(v.x, v.y - gravity * step, v.z)
  p = p.add(v.uniformScale(step))
  let landed = false
  if (p.y <= floorY && v.y < 0) {
    landed = true
    body.bounces++
    p = new vec3(p.x, floorY, p.z)
    const up = -v.y * restitution
    v = new vec3(v.x * friction, up < restSpeed ? 0 : up, v.z * friction)
    if (v.y === 0) body.resting = true
  }
  body.position = p
  body.velocity = v
  return landed
}

// ---------------------------------------------------------------------------------------------------------------------
// Objects, textures and meshes
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A parent for an effect's objects at the scene root (never under the anchor: the portal destroys its anchor at
 * Caught), on the owner's render layer, placed on the wall basis if given (+Z out of the wall).
 */
export function makeRoot(owner: BaseScriptComponent, name: string, basis?: WallBasis): SceneObject {
  const root = global.scene.createSceneObject(name)
  root.layer = owner.getSceneObject().layer
  const transform = root.getTransform()
  if (basis) {
    transform.setWorldPosition(basis.origin)
    transform.setWorldRotation(basis.rotation)
  }
  transform.setWorldScale(vec3.one())
  return root
}

/** Destroys `object` if it still exists. Never throws. */
export function destroyObject(object: SceneObject | null | undefined, tag: string = TAG): void {
  if (!object || isNull(object)) return
  try {
    object.destroy()
  } catch (error) {
    print(tag + " couldn't destroy " + String(object.name) + ": " + String(error))
  }
}

/**
 * A seamless, real-scale catch for re-skinning a surface: skinA or skinB (the caller picks; default A), falling back
 * to the other, then to the hybrid. Prefer these to asset.skin, the mirrored 2×2 hybrid, which reads as a kaleidoscope.
 */
export function pickSkin(asset: BRAsset, which: "A" | "B" = "A"): Texture | null {
  if (!asset) return null
  const order = which === "B" ? [asset.skinB, asset.skinA, asset.skin] : [asset.skinA, asset.skinB, asset.skin]
  for (const texture of order) if (texture && !isNull(texture)) return texture
  return null
}

/**
 * Evens the catch pickSkin(asset, which) would give, ahead of time, so a payoff's evenSkin() is a cache hit. One per
 * call: AppController spreads A and B over separate frames while the hunt starts, away from the reveal.
 */
export function warmSkin(asset: BRAsset, which: "A" | "B"): void {
  const texture = pickSkin(asset, which)
  if (texture) evenSkin(texture)
}

/** evenSkin's results, per source texture (a replay or a second effect reuses them). */
const evenCache: {source: Texture; even: Texture}[] = []
/** evenSkin's lighting map: this many cells across, blurred over BLUR_CELLS each way (wrapping). */
const EVEN_GRID = 32
const EVEN_BLUR_CELLS = 6
/** The lighting map reads every EVEN_STEP-th texel each way, and the gain is worked out per EVEN_STEP² block. */
const EVEN_STEP = 4
/** How much of the lighting it takes out (1 = all), and the most it brightens or darkens a texel. */
const EVEN_STRENGTH = 0.85
const EVEN_GAIN_MIN = 0.6
const EVEN_GAIN_MAX = 1.8

/**
 * `source` with its photo lighting evened out: a wrapping, heavily blurred brightness map is divided out, so a catch lit
 * from one side no longer steps light-to-dark at every repeat across a wall. Colour and fine detail stay. CPU-readable
 * catches only (SkinGrab's slots, the seamless tiles); anything else, or any failure, returns `source` unchanged.
 * Cached per source. It used to run in play() at the reveal (84 + 109 ms on a Mac for two 512² catches, a visible
 * stall on Specs), so it now reads sparsely and AppController warms the cache during the hunt (warmSkins).
 * Call it outside per-frame code.
 */
export function evenSkin(source: Texture): Texture {
  if (!source || isNull(source)) return source
  for (const known of evenCache) if (known.source === source) return known.even
  try {
    const started = Date.now()
    const {size, bytes} = readSquare(source)
    const cell = size / EVEN_GRID
    // Every step-th texel each way: the lighting map is blurred heavily anyway, so a sparse read gives the same map.
    const step = Math.max(1, Math.min(EVEN_STEP, Math.floor(cell)))
    // Mean brightness per cell.
    const grid = new Float32Array(EVEN_GRID * EVEN_GRID)
    const counts = new Float32Array(EVEN_GRID * EVEN_GRID)
    for (let y = 0; y < size; y += step) {
      const row = Math.min(EVEN_GRID - 1, Math.floor(y / cell)) * EVEN_GRID
      for (let x = 0; x < size; x += step) {
        const o = (y * size + x) * 4
        const i = row + Math.min(EVEN_GRID - 1, Math.floor(x / cell))
        grid[i] += 0.299 * bytes[o] + 0.587 * bytes[o + 1] + 0.114 * bytes[o + 2]
        counts[i]++
      }
    }
    let mean = 0
    for (let i = 0; i < grid.length; i++) {
      grid[i] = counts[i] > 0 ? grid[i] / counts[i] : 0
      mean += grid[i]
    }
    mean /= grid.length
    // Box blur, twice each way, wrapping (the tile repeats).
    const blur = (from: Float32Array, horizontal: boolean): Float32Array => {
      const to = new Float32Array(from.length)
      const span = 2 * EVEN_BLUR_CELLS + 1
      for (let a = 0; a < EVEN_GRID; a++) {
        for (let b = 0; b < EVEN_GRID; b++) {
          let sum = 0
          for (let k = -EVEN_BLUR_CELLS; k <= EVEN_BLUR_CELLS; k++) {
            const c = (b + k + EVEN_GRID) % EVEN_GRID
            sum += horizontal ? from[a * EVEN_GRID + c] : from[c * EVEN_GRID + a]
          }
          if (horizontal) to[a * EVEN_GRID + b] = sum / span
          else to[b * EVEN_GRID + a] = sum / span
        }
      }
      return to
    }
    const light = blur(blur(blur(blur(grid, true), false), true), false)
    // The gain per step² block: divide by the bilinear (wrapping) lighting under it, towards the mean. The map is so
    // smooth that a block's texels would all get (nearly) the same gain anyway.
    const blocks = Math.ceil(size / step)
    const gains = new Float32Array(blocks * blocks)
    for (let by = 0; by < blocks; by++) {
      const gy = (by * step + step / 2) / cell - 0.5
      const y0 = Math.floor(gy)
      const fy = gy - y0
      const r0 = ((y0 % EVEN_GRID) + EVEN_GRID) % EVEN_GRID * EVEN_GRID
      const r1 = ((y0 + 1) % EVEN_GRID + EVEN_GRID) % EVEN_GRID * EVEN_GRID
      for (let bx = 0; bx < blocks; bx++) {
        const gx = (bx * step + step / 2) / cell - 0.5
        const x0 = Math.floor(gx)
        const fx = gx - x0
        const c0 = ((x0 % EVEN_GRID) + EVEN_GRID) % EVEN_GRID
        const c1 = ((x0 + 1) % EVEN_GRID + EVEN_GRID) % EVEN_GRID
        const here = (light[r0 + c0] * (1 - fx) + light[r0 + c1] * fx) * (1 - fy)
          + (light[r1 + c0] * (1 - fx) + light[r1 + c1] * fx) * fy
        const gain = Math.min(EVEN_GAIN_MAX, Math.max(EVEN_GAIN_MIN, mean / Math.max(here, 8)))
        gains[by * blocks + bx] = 1 + (gain - 1) * EVEN_STRENGTH
      }
    }
    // Each texel scaled by its block's gain; the clamped view caps at 255 with no Math calls.
    const out = new Uint8Array(bytes.length)
    const clamped = new Uint8ClampedArray(out.buffer)
    for (let y = 0; y < size; y++) {
      const gainRow = ((y / step) | 0) * blocks
      for (let x = 0, o = y * size * 4; x < size; x++, o += 4) {
        const k = gains[gainRow + ((x / step) | 0)]
        clamped[o] = bytes[o] * k
        clamped[o + 1] = bytes[o + 1] * k
        clamped[o + 2] = bytes[o + 2] * k
        clamped[o + 3] = 255
      }
    }
    const even = makeTexture(out, size)
    evenCache.push({source, even})
    if (evenCache.length > 6) evenCache.shift()
    print("[PayoffKit] evened a " + size + "² catch in " + (Date.now() - started) + " ms")
    return even
  } catch (error) {
    print("[PayoffKit] evenSkin: kept the catch as it is (" + String(error) + ")")
    return source
  }
}

let sharedQuad: RenderMesh | null = null
let sharedQuadBuilder: MeshBuilder | null = null

/** A unit quad in XY facing +Z, UV 0..1, built once and shared by every effect. Scale it to size. */
export function quadMesh(): RenderMesh {
  if (sharedQuad) return sharedQuad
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
  sharedQuadBuilder = builder
  sharedQuad = builder.getMesh()
  return sharedQuad
}

let unlitLoaded = false
let unlit: Material | null = null

/**
 * Materials/SkinGrab/ImageMaterial (image_unlit: baseTex, baseColor), loaded once; null if missing. Clone it ONCE per
 * effect (or per ring/layer), never per copy, then set blendMode, baseTex and baseColor on the clone.
 */
export function unlitMaterial(): Material | null {
  if (!unlitLoaded) {
    unlitLoaded = true
    try {
      unlit = requireAsset("../../Materials/SkinGrab/ImageMaterial.mat") as Material
    } catch (error) {
      print(TAG + " ImageMaterial missing: " + String(error))
      unlit = null
    }
  }
  return unlit
}
