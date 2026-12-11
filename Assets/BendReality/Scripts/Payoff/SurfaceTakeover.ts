import {Asset as BRAsset, PayoffModule, WallHit} from "../Core/BendRealityTypes"
import {PlaceholderSound} from "../Sound/PlaceholderSound"
import {
  clamp01,
  destroyObject,
  easeInCubic,
  easeOutCubic,
  findFloor,
  hashSeed,
  lerp,
  makeRoot,
  PayoffClock,
  evenSkin,
  pickSkin,
  quickFloor,
  SeededRandom,
  smooth01,
  wallBasis,
  WallBasis,
} from "./PayoffKit"

/**
 * SurfaceTakeover: the real wall (or floor) turns into the caught material. It creeps out from the rift like a stain or
 * a growth, at real scale, with a lobed, feathered edge, and stays: the room has changed. Inside the stain it is lace,
 * not a sheet (veins along crazed-glaze cracks, a quarter of the cells filled): on device a solid sheet filled the view and
 * left the shape nothing to stand out against. Harry's rule: reality stays recognisable, so this is one seamless
 * surface at real scale (skinA and skinB, never the mirrored hybrid), not cards.
 *
 *   surface "wall"   the rift's wall, 0.5 cm in front of it, widthCm × heightCm centred on the rift, stopping at the
 *                    floor line. The stain grows from the rift's rim to maxRadiusCm, faster downward than up.
 *   surface "floor"  the material pours out of the rift's lower rim, runs down the wall to the floor, then pools out
 *                    across the floor toward the wearer (widthCm along the wall × heightCm out from it). Nothing is
 *                    drawn behind the wall.
 *
 * Timeline (s after play()): 0 opacity ramps in over 0.35 · 0 – growSeconds the stain spreads (ease-out, in surges),
 * with a brighter "wet" front that dries over 1 s · doneAfterSeconds (4) done() · +0.7 (the portal has closed at
 * Caught) the clear hole round the rift narrows to the shape's size in 1 s · the edge keeps creeping very slowly until
 * stop().
 * stop() recedes it over 0.5 s, then destroys the mesh, root and material clone. A second play() or stop() during the
 * recede finishes it at once.
 *
 * Drawing: one MeshBuilder mesh (one quad on the wall; a wall strip plus a floor quad for "floor") on ONE clone of
 * Materials/SurfaceTakeover.mat (graph shader SurfaceTakeover.graphShader). UV0 carries surface coordinates in cm:
 * the rift centre is (0, 0), y runs up the wall, and the floor is the wall unfolded downward past the fold (the corner),
 * so the texture runs on round the corner at the same scale. The shader does the real-scale repeat, the A/B patches,
 * the domain warp, the lobed edge, the rift hole and the fades; this script only animates its parameters.
 *
 * Specs' display is additive: black is see-through, so dark catches show faint (raise brightness). Render order 20,
 * below PortalLite's vortex (22). Preview has no World Query: the floor there is head − 150 cm.
 */

const TAG = "[Takeover]"

/** Below PortalLite's vortex (22). TilePayoff uses 20 too; the two never show together. */
const RENDER_ORDER = 20
/** The surface sits this far in front of the wall and above the floor (cm). */
const WALL_OFFSET_CM = 0.5
const FLOOR_OFFSET_CM = 0.5
/**
 * The open rift stays clear inside this radius (PortalLite's vortex is about 70 cm across, so its rim overlaps the
 * stain's start). Wide on purpose: the shape comes out here, and plain wall behind it is what makes it readable.
 */
const RIFT_CLEAR_CM = 58
/** Once the portal has closed the hole shrinks to this, not to nothing: the trophy still bobs in front of it. */
const SHAPE_CLEAR_CM = 44
/** The wall stain starts just inside the rim, so it seems to come out from under it. */
const RIM_START_CM = 30
/** The wall stain climbs this much slower than it runs down (stains run down). */
const WALL_SQUASH = {x: 1, up: 1.5}
/** Edge: how lobed (fraction of the radius) and how soft the fades at the drawn surface's edges are (cm). */
const EDGE_NOISE = 0.28
const BOUNDS_FEATHER_CM = 30
/** Soft patches of one catch and the other (cm), and the gentle bend of the repeat grid (in repeats). */
const MIX_CM = 130
const WARP = 0.12
/** Opacity ramps in over this long so the first frame never pops. */
const RAMP_SECONDS = 0.35
/** The advancing edge is brighter ("wet") while it grows, then dries over DRY_SECONDS. */
const WET_LEVEL = 0.5
const DRY_SECONDS = 1.0
/** Surges in the growth: amplitude (fraction) and how many over the grow (kept monotonic). */
const SURGE_AMPLITUDE = 0.035
const SURGE_COUNT = 2.5
/** The edge creeps at this fraction of real time once the growth is over (alive, not sliding). */
const IDLE_CREEP = 0.3
/** The hole round the rift narrows this long after done() (the portal closes over 0.4 s at Caught). */
const HEAL_DELAY_SECONDS = 0.7
const HEAL_SECONDS = 1.0
/** stop() recedes the stain over this long, then destroys it. */
const RECEDE_SECONDS = 0.5
const RECEDE_SHRINK = 0.7
/** The wall quad reaches at least this far below the floor guess, so a refined floor still has surface (cm). */
const WALL_BELOW_FLOOR_CM = 80
const WALL_MAX_DROP_CM = 350

/** Floor: the pour leaves just inside the rift's lower rim and runs down a strip this wide (half, cm). */
const POUR_ORIGIN_Y_CM = -26
const POUR_STRIP_HALF_CM = 90
const POUR_STRIP_TOP_CM = 40
/** The pour narrows (x) and barely climbs (up); its reach is this × the drop to the floor, plus POUR_EXTRA_CM. */
const POUR_SQUASH = {x: 3.6, up: 4}
const POUR_REACH = 1.35
const POUR_EXTRA_CM = 15
const POUR_SECONDS = 0.9
/** The pool starts when the pour is this far through, centred this far out from the wall's base. */
const POOL_START_AT = 0.75
const POOL_PULL_CM = 20

/**
 * Input defaults, also used when an input arrives undefined, NaN, 0 or less (a component created at runtime, or a stale
 * value in the .meta). repeatCm 0 means "by surface": 40 cm on a wall, 50 on the floor.
 */
const DEFAULTS = {
  repeatWallCm: 40,
  repeatFloorCm: 50,
  maxRadiusCm: 160,
  growSeconds: 2.8,
  featherCm: 15,
  opacity: 0.85,
  brightness: 0.8,
  widthCm: 400,
  heightCm: 300,
  doneAfterSeconds: 4,
}

type SurfaceKind = "wall" | "floor"

/** One takeover in the room: what play() made, so stop() can recede and destroy exactly that. */
interface Show {
  kind: SurfaceKind
  root: SceneObject
  builder: MeshBuilder | null
  visual: RenderMeshVisual | null
  material: Material | null
  pass: Pass | null
  basis: WallBasis
  /** Seconds after play() the spread began (the floor waits for findFloor). */
  startAt: number
  built: boolean
  destroyed: boolean
  timeOffset: number
  /** Live values, kept so the recede starts from where the show is. */
  radius: number
  radius2: number
  opacity: number
  clear: number
  /** Wall: the corner in surface cm (where the stain stops). */
  fold: number
  /** Floor: the pour's final reach (cm). */
  pourReach: number
}

@component
export class SurfaceTakeover extends BaseScriptComponent implements PayoffModule {
  @input("string")
  @hint("Which surface turns: wall (the rift's wall) or floor (it pours down the wall and pools toward you)")
  @widget(new ComboBoxWidget([new ComboBoxItem("Wall", "wall"), new ComboBoxItem("Floor", "floor")]))
  surface: string = "wall"

  @input
  @allowUndefined
  @hint("SurfaceTakeover material (graph shader), cloned once per play. Empty = Materials/SurfaceTakeover.mat")
  material?: Material

  @input
  @hint("Real-world size of one repeat of the caught texture, in cm. 0 = 40 on a wall, 50 on the floor")
  repeatCm: number = 0

  @input
  @hint("How far the stain spreads from the rift (wall) or the wall's base (floor), in cm (160)")
  maxRadiusCm: number = 160

  @input
  @hint("Seconds the spread takes to reach maxRadiusCm (2.8). Ease-out, in surges")
  growSeconds: number = 2.8

  @input
  @hint("Softness of the spreading edge in cm (15)")
  featherCm: number = 15

  @input
  @hint("0..1: how strongly the material shows (0.85)")
  opacity: number = 0.85

  @input
  @hint("Colour gain (0.8). Specs is additive: the full-strength catch filled the view on device, so keep it low")
  brightness: number = 0.8

  @input
  @hint("Width of the drawn surface in cm (400): along the wall, centred on the rift")
  widthCm: number = 400

  @input
  @hint("Height of the wall surface in cm, centred on the rift (300); on the floor, how far out from the wall (300)")
  heightCm: number = 300

  @input
  @hint("Seconds after play() that done() is called (4). Keep it under 5; the stain stays until stop()")
  doneAfterSeconds: number = 4

  @input
  @hint("Random seed for the edge's lobes. 0 = from the catch's name and the round")
  seed: number = 0

  private clock: PayoffClock
  private live: Show | null = null
  private onDone: (() => void) | null = null
  private playing = false
  private plays = 0
  private defaultMaterial: Material | null = null
  private defaultMaterialTried = false
  private feedback?: PlaceholderSound

  onAwake(): void {
    this.clock = new PayoffClock(this, TAG)
    this.createEvent("OnStartEvent").bind(() => {
      this.feedback = new PlaceholderSound(this.sceneObject, ["spread"])
    })
    this.createEvent("OnDestroyEvent").bind(() => this.stop())
  }

  /**
   * Turns the surface. done() fires once, doneAfterSeconds after play() (never inside it), whatever happens; the
   * stain stays until stop(). A second play() destroys the first at once. Never touches asset.model.
   */
  play(asset: BRAsset, hit: WallHit, anchor: SceneObject, done: () => void): void {
    this.stop()
    // The recede stop() just started goes at once (via clock.own): a new takeover is coming.
    this.clock.cancelAll()
    this.clock.start()
    this.playing = true
    this.plays++
    this.onDone = typeof done === "function" ? done : null
    const doneAt = positiveOr(this.doneAfterSeconds, DEFAULTS.doneAfterSeconds, 5)
    // Scheduled first, so done() comes on time even if the set-up below fails.
    this.clock.after(doneAt, () => this.finish())
    try {
      this.begin(asset, hit, anchor, doneAt)
    } catch (error) {
      print(TAG + " couldn't start, nothing to show: " + String(error))
      const show = this.live
      this.live = null
      if (show) this.destroyShow(show)
    }
  }

  /**
   * Cancels every timer and lets the stain recede over 0.5 s, then destroys it (mesh, root, material clone). A stop()
   * during that recede, a new play(), or the owner's destruction destroys it at once. Safe any time, any number of times.
   */
  stop(): void {
    this.feedback?.stop()
    const show = this.live
    const was = this.playing || show !== null
    this.live = null
    this.onDone = null
    this.playing = false
    if (this.clock) this.clock.cancelAll()
    if (show) this.recede(show)
    if (was) print(TAG + " stopped" + (show && !show.destroyed ? " (receding)" : ""))
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Set-up
  // ---------------------------------------------------------------------------------------------------------------

  private begin(asset: BRAsset, hit: WallHit, anchor: SceneObject, doneAt: number): void {
    if (!asset) {
      print(TAG + " no asset: nothing to show")
      return
    }
    const kind = this.surfaceKind()
    const base = this.resolveMaterial()
    if (!base) {
      print(TAG + " no SurfaceTakeover material: nothing to show")
      return
    }
    const pickedA = pickSkin(asset, "A")
    const pickedB = pickSkin(asset, "B")
    if (!pickedA || !pickedB) {
      print(TAG + " the catch has no skin (skinA, skinB or skin): nothing to show")
      return
    }
    const hybridOnly = !(asset.skinA && !isNull(asset.skinA)) && !(asset.skinB && !isNull(asset.skinB))
    // A 4 m wall repeats a catch ten times across: its photo lighting would step at every repeat, so even it out.
    const skinA = evenSkin(pickedA)
    const skinB = pickedB === pickedA ? skinA : evenSkin(pickedB)

    const material = base.clone()
    const pass = material.mainPass
    if (!pass || pass.radius === undefined) {
      print(TAG + " the material has no SurfaceTakeover pass (was SurfaceTakeover.mat saved with its pass?): nothing to show")
      return
    }

    const basis = wallBasis(anchor, hit)
    const random = new SeededRandom(this.seed > 0 ? Math.floor(this.seed) : hashSeed(asset.name + "#" + this.plays))
    const root = makeRoot(this, kind === "wall" ? "BR_WallTakeover" : "BR_FloorTakeover")
    root.getTransform().setWorldPosition(basis.origin)

    const show: Show = {
      kind, root, builder: null, visual: null, material, pass, basis,
      startAt: 0, built: false, destroyed: false, timeOffset: random.range(0, 400),
      radius: 0, radius2: 0, opacity: 0, clear: RIFT_CLEAR_CM, fold: -10000, pourReach: 0,
    }
    this.live = show

    const repeat = positiveOr(this.repeatCm, kind === "wall" ? DEFAULTS.repeatWallCm : DEFAULTS.repeatFloorCm, 1000)
    this.setupPass(pass, skinA, skinB, repeat)

    const width = clampInput(this.widthCm, DEFAULTS.widthCm, 50, 1200)
    const height = clampInput(this.heightCm, DEFAULTS.heightCm, 50, 1200)
    const maxRadius = clampInput(this.maxRadiusCm, DEFAULTS.maxRadiusCm, 40, 1000)
    const grow = clampInput(this.growSeconds, DEFAULTS.growSeconds, 0.3, 10)
    print(TAG + " play: " + kind + " at the " + basis.source + ", " + Math.round(width) + " × " + Math.round(height) +
      " cm, repeat " + Math.round(repeat) + " cm, to " + Math.round(maxRadius) + " cm in " + grow.toFixed(1) + " s, " +
      (hybridOnly ? "hybrid skin only (no skinA/skinB)" : "skins A + B") + ", done at " + doneAt.toFixed(1) + " s")

    if (kind === "wall") {
      // The wall starts at once on the best floor guess (where the stain stops); World Query refines it.
      const fold = this.foldOf(basis, quickFloor(basis))
      this.buildWall(show, width, height, fold)
      if (show.built) this.feedback?.play("spread")
      findFloor(this.clock, basis, (floorY) => {
        if (show.destroyed || this.live !== show) return
        show.fold = this.foldOf(basis, floorY)
        pass.foldY = show.fold
      })
    } else {
      // The floor needs the floor first: at once in Preview (head − 150 cm), within 0.6 s on Specs.
      findFloor(this.clock, basis, (floorY, source) => {
        if (show.destroyed || this.live !== show) return
        this.buildFloor(show, width, height, floorY)
        show.startAt = this.clock.elapsed
        if (show.built && this.playing) this.feedback?.play("spread")
        print(TAG + " floor " + Math.round(-show.fold) + " cm below the rift (" + source + "): pour " +
          Math.round(show.pourReach) + " cm, pool to " + Math.round(maxRadius) + " cm")
      })
    }

    this.clock.onFrame(() => {
      if (show.destroyed || this.live !== show) return false
      if (show.built) this.animate(show, maxRadius, grow, doneAt)
      return true
    })
  }

  /** Everything on the pass that doesn't move. */
  private setupPass(pass: Pass, skinA: Texture, skinB: Texture, repeat: number): void {
    try {
      pass.blendMode = BlendMode.Normal
      pass.depthWrite = false
      pass.depthTest = true
      pass.twoSided = true
    } catch (error) {
      print(TAG + " couldn't set the pass's blending: " + String(error))
    }
    pass.texA = skinA
    pass.texB = skinB
    try {
      pass.samplers.texA.wrap = WrapMode.Repeat
      pass.samplers.texB.wrap = WrapMode.Repeat
    } catch (error) {
      // The shader wraps with fract() anyway; Repeat only smooths the last half-texel.
    }
    pass.repeatCm = repeat
    pass.mixCm = MIX_CM
    pass.warp = WARP
    pass.gain = clampInput(this.brightness, DEFAULTS.brightness, 0.1, 4)
    pass.feather = clampInput(this.featherCm, DEFAULTS.featherCm, 1, 100)
    pass.edgeNoise = EDGE_NOISE
    pass.boundsFeather = BOUNDS_FEATHER_CM
    pass.opacity = 0
    pass.wetness = WET_LEVEL
    pass.radius = 0
    pass.radius2 = 0
    pass.clearRadius = RIFT_CLEAR_CM
    pass.time = 0
  }

  /** Surface y (cm, along the wall's up) of the wall/floor corner below the rift. */
  private foldOf(basis: WallBasis, floorY: number): number {
    return (floorY - basis.origin.y) / Math.max(basis.up.y, 0.5)
  }

  /** One quad on the wall: x across, y up, centred on the rift, reaching below the floor guess (the shader stops there). */
  private buildWall(show: Show, width: number, height: number, fold: number): void {
    const pass = show.pass
    if (!pass) return
    const basis = show.basis
    const half = width / 2
    const top = height / 2
    const bottom = Math.max(-WALL_MAX_DROP_CM, Math.min(-height / 2, fold - WALL_BELOW_FLOOR_CM))
    const at = (x: number, y: number): vec3 => basis.right.uniformScale(x).add(basis.up.uniformScale(y))
      .add(basis.normal.uniformScale(WALL_OFFSET_CM))
    const n = basis.normal
    const data: number[] = []
    const corners: [number, number][] = [[-half, bottom], [half, bottom], [half, top], [-half, top]]
    for (const [x, y] of corners) pushVertex(data, at(x, y), n, x, y)
    this.makeVisual(show, data, [0, 1, 2, 0, 2, 3])

    show.fold = fold
    pass.origin = new vec2(0, 0)
    pass.squash = new vec2(WALL_SQUASH.x, WALL_SQUASH.up)
    pass.origin2 = new vec2(0, fold - 100)
    pass.radius2 = 0
    pass.foldY = fold
    // No fade at the bottom: the fold (the floor line) stops the stain there.
    pass.bounds = new vec4(-half, bottom - BOUNDS_FEATHER_CM * 2, half, top)
    show.built = true
  }

  /**
   * A strip down the wall from the rift to the floor, plus the floor in front of the wall. Surface coordinates unfold
   * the floor below the corner: a floor point d cm out from the wall is at y = fold − d.
   */
  private buildFloor(show: Show, width: number, depth: number, floorY: number): void {
    const pass = show.pass
    if (!pass) return
    const basis = show.basis
    const fold = this.foldOf(basis, floorY)
    let out = new vec3(basis.normal.x, 0, basis.normal.z)
    out = out.length > 0.01 ? out.normalize() : basis.normal
    const right = basis.right
    const origin = basis.origin
    // The wall's foot under the rift, on the floor, just off the wall.
    const footWall = origin.add(basis.up.uniformScale(fold))
    const foot = new vec3(footWall.x, floorY + FLOOR_OFFSET_CM, footWall.z).add(out.uniformScale(WALL_OFFSET_CM))

    const data: number[] = []
    // Wall strip: from the corner up past the rift's lower rim.
    const wallAt = (x: number, y: number): vec3 => right.uniformScale(x).add(basis.up.uniformScale(y))
      .add(basis.normal.uniformScale(WALL_OFFSET_CM))
    const stripTop = Math.max(POUR_STRIP_TOP_CM, fold + 10)
    const strip: [number, number][] = [[-POUR_STRIP_HALF_CM, fold], [POUR_STRIP_HALF_CM, fold],
      [POUR_STRIP_HALF_CM, stripTop], [-POUR_STRIP_HALF_CM, stripTop]]
    for (const [x, y] of strip) pushVertex(data, wallAt(x, y), basis.normal, x, y)
    // Floor: x along the wall, d out from it; positions relative to the root (the rift centre).
    const half = width / 2
    const floorAt = (x: number, d: number): vec3 => foot.add(right.uniformScale(x)).add(out.uniformScale(d)).sub(origin)
    const floor: [number, number][] = [[-half, 0], [half, 0], [half, depth], [-half, depth]]
    for (const [x, d] of floor) pushVertex(data, floorAt(x, d), vec3.up(), x, fold - d)
    this.makeVisual(show, data, [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7])

    const drop = Math.max(10, POUR_ORIGIN_Y_CM - fold)
    show.fold = fold
    show.pourReach = drop * POUR_REACH + POUR_EXTRA_CM
    pass.origin = new vec2(0, POUR_ORIGIN_Y_CM)
    pass.squash = new vec2(POUR_SQUASH.x, POUR_SQUASH.up)
    pass.origin2 = new vec2(0, fold - POOL_PULL_CM)
    pass.foldY = fold
    pass.bounds = new vec4(-half, fold - depth, half, stripTop)
    show.built = true
  }

  /** The show's one mesh (MeshBuilder) and visual, on its one material clone, under its root. */
  private makeVisual(show: Show, data: number[], indices: number[]): void {
    const builder = new MeshBuilder([
      {name: "position", components: 3},
      {name: "normal", components: 3},
      {name: "texture0", components: 2},
    ])
    builder.topology = MeshTopology.Triangles
    builder.indexType = MeshIndexType.UInt16
    builder.appendVerticesInterleaved(data)
    builder.appendIndices(indices)
    builder.updateMesh()
    const object = global.scene.createSceneObject(show.kind === "wall" ? "BR_WallTakeoverSurface" : "BR_FloorTakeoverSurface")
    object.layer = show.root.layer
    object.setParent(show.root)
    const visual = object.createComponent("Component.RenderMeshVisual")
    visual.mesh = builder.getMesh()
    visual.mainMaterial = show.material
    visual.setRenderOrder(RENDER_ORDER)
    show.builder = builder
    show.visual = visual
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Animation
  // ---------------------------------------------------------------------------------------------------------------

  private animate(show: Show, maxRadius: number, grow: number, doneAt: number): void {
    const pass = show.pass
    if (!pass) return
    const now = this.clock.elapsed
    const t = Math.max(0, now - show.startAt)
    const opacity = clampInput(this.opacity, DEFAULTS.opacity, 0, 1)

    show.opacity = opacity * smooth01(t / RAMP_SECONDS)
    let growEnd: number
    if (show.kind === "wall") {
      show.radius = lerp(RIM_START_CM, maxRadius, surge(t / grow))
      growEnd = grow
    } else {
      // The pour runs down the wall (speeding up, like something falling), then the pool spreads across the floor.
      const pour = clamp01(t / POUR_SECONDS)
      show.radius = show.pourReach * Math.pow(pour, 1.6)
      const poolStart = POUR_SECONDS * POOL_START_AT
      show.radius2 = maxRadius * surge((t - poolStart) / grow)
      growEnd = poolStart + grow
    }
    const wet = WET_LEVEL * (1 - smooth01((t - growEnd) / DRY_SECONDS))
    // Alive but not sliding: the edge creeps at full speed while it grows, then much slower.
    const creep = t <= growEnd ? t : growEnd + (t - growEnd) * IDLE_CREEP
    // The hole round the rift narrows once the portal has closed (it closes at Caught, right after done()).
    const healAt = doneAt + HEAL_DELAY_SECONDS
    show.clear = RIFT_CLEAR_CM + (SHAPE_CLEAR_CM - RIFT_CLEAR_CM) * smooth01((now - healAt) / HEAL_SECONDS)

    pass.opacity = show.opacity
    pass.radius = show.radius
    pass.radius2 = show.radius2
    pass.wetness = wet
    pass.time = show.timeOffset + creep
    pass.clearRadius = show.clear
  }

  /** done(), once. The stain stays until stop(). */
  private finish(): void {
    this.feedback?.stop()
    const done = this.onDone
    this.onDone = null
    this.playing = false
    print(TAG + " done after " + this.clock.elapsed.toFixed(2) + " s (the stain stays until stop)")
    if (done) done()
  }

  /** Shrinks and fades the stain over RECEDE_SECONDS, then destroys it; any cancelAll() destroys it at once. */
  private recede(show: Show): void {
    const pass = show.pass
    const canAnimate = !this.clock.disposed && !isNull(this.getSceneObject()) && this.getSceneObject().isEnabledInHierarchy
    if (show.destroyed || !pass || !show.built || !canAnimate) {
      this.destroyShow(show)
      return
    }
    // Registered with the clock, so a second stop(), a new play() or the owner's destruction destroys it at once.
    this.clock.own(() => this.destroyShow(show))
    const radius = show.radius
    const radius2 = show.radius2
    const opacity = show.opacity
    this.clock.tween(RECEDE_SECONDS, (p) => {
      if (show.destroyed) return
      const k = easeInCubic(p)
      pass.radius = radius * (1 - RECEDE_SHRINK * k)
      pass.radius2 = radius2 * (1 - RECEDE_SHRINK * k)
      pass.opacity = opacity * (1 - easeOutCubic(p))
      pass.wetness = 0
    }, () => this.destroyShow(show))
  }

  /** Destroys the show's objects and drops its material clone and mesh. Idempotent; never throws. */
  private destroyShow(show: Show): void {
    if (show.destroyed) return
    show.destroyed = true
    destroyObject(show.root, TAG)
    show.visual = null
    show.builder = null
    show.pass = null
    show.material = null
    if (this.live === show) this.live = null
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Inputs
  // ---------------------------------------------------------------------------------------------------------------

  private surfaceKind(): SurfaceKind {
    const value = typeof this.surface === "string" ? this.surface.trim().toLowerCase() : ""
    if (value === "floor") return "floor"
    if (value !== "wall") print(TAG + " surface \"" + String(this.surface) + "\" isn't wall or floor: using the wall")
    return "wall"
  }

  private resolveMaterial(): Material | null {
    if (this.material && !isNull(this.material)) return this.material
    if (!this.defaultMaterialTried) {
      this.defaultMaterialTried = true
      try {
        this.defaultMaterial = requireAsset("../../Materials/SurfaceTakeover.mat") as Material
      } catch (error) {
        print(TAG + " SurfaceTakeover.mat missing: " + String(error))
        this.defaultMaterial = null
      }
    }
    return this.defaultMaterial
  }
}

// -------------------------------------------------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------------------------------------------------

/** position (3), normal (3), texture0 (2: surface cm). */
function pushVertex(data: number[], p: vec3, n: vec3, u: number, v: number): void {
  data.push(p.x, p.y, p.z, n.x, n.y, n.z, u, v)
}

/** Ease-out growth in a few gentle surges, 0 → 1 (monotonic: the surge's slope stays under the ease's). */
function surge(t: number): number {
  const e = easeOutCubic(t)
  return clamp01(e + SURGE_AMPLITUDE * Math.sin(e * Math.PI * 2 * SURGE_COUNT) * (1 - e))
}

/** A numeric input clamped to [min, max], or its default when undefined or NaN. */
function clampInput(value: number | undefined, fallback: number, min: number, max: number): number {
  const v = typeof value === "number" && isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, v))
}

/** A numeric input capped at `max`, or its default when undefined, NaN, 0 or less (e.g. a stale 0 from the editor). */
function positiveOr(value: number | undefined, fallback: number, max: number): number {
  const v = typeof value === "number" && isFinite(value) ? value : fallback
  return v > 0 ? Math.min(v, max) : fallback
}
