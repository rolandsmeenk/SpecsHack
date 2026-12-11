import {Asset, PortalModule, WallHit} from "../Core/BendRealityTypes"
import {BR_COLOUR, brHeadPose} from "../UI/BRTheme"

/**
 * PortalLite: our fallback rift (Docs: loop brief §6.C). A bright rift on the wall, never a dark hole: Specs'
 * display is additive, so black is see-through and every layer here is unlit, additive and bright.
 *
 *   0 – drawSeconds   a Magenta rim draws itself like an ink loop (small, from the top, clockwise)
 *   drawSeconds       spark burst; the rim pops 0.25 → ~1.1 → 1 (back-out); the vortex opens over openSeconds
 *   80 % open         done(anchor), about 1.1 s after open()
 *   idle              the hybrid keeps flowing inward in four spinning layers round a white-hot core
 *   close()           the vortex shrinks and the rim fades over 0.4 s, then PortalLite's own visuals go
 *
 * Everything is runtime geometry (MeshBuilder) on clones of one unlit image material (no new shader).
 * Hierarchy: BR_RiftAnchor (scene root, +Z out of the wall, +Y up) → BR_RiftFX (ours) → Vortex, Rim, Sparks.
 * close() destroys only BR_RiftFX; the anchor stays until the next open().
 */

/** World FX render orders. TODO(BRTheme): move to BR_RENDER_ORDER (riftVortex 22, riftCore 23, riftRim 24, sparks 25). */
const ORDER = {vortex: 22, core: 23, rim: 24, sparks: 25}

const TAG = "[PortalLite]"
/** Nothing we draw at rest is wider than this (the narrow Specs view from 1.7 m). */
const HARD_CAP_CM = 70
const RIM_SEGMENTS = 96
const RIM_CORE_WIDTH_CM = 1.6
const RIM_HALO_WIDTH_CM = 5
const RIM_CORE_BRIGHTNESS = 1.3
const RIM_HALO_BRIGHTNESS = 0.45
/** Ink-loop wobble: R(θ) = R0·(1 + 0.025 sin(3θ + φ) + 0.015 sin(5θ + φ2)). */
const WOBBLE_3 = 0.025
const WOBBLE_5 = 0.015
const RIM_DRAW_SCALE = 0.25
const RIM_POP_SECONDS = 0.5
const NIB_CM = 2.5
const CLOSE_SECONDS = 0.4
/** done(anchor) fires once the vortex is this far open (linear time fraction). */
const OPEN_DONE_AT = 0.8
const LAYERS = 4
const FLOW_RATE = 0.45
/** The hybrid disc under the flowing layers: bright enough that the outer band never reads as a gap (additive). */
const BASE_BRIGHTNESS = 0.8
const CORE_CM = 20
const CORE_PULSE_HZ = 2
const SPARK_CM = 1.4
const SPARK_DRAG = 2.5
const SPARK_GRAVITY_CM = 50
/** Zero scale gives a degenerate matrix; this is "not there yet". */
const TINY = 0.001

const DEFAULTS = {diameterCm: 70, drawSeconds: 0.45, openSeconds: 0.8, sparkCount: 20}

interface RibbonDraw {
  builder: MeshBuilder
  drawn: number
}

interface Layer {
  transform: Transform
  material: Material
  colour: vec4
}

interface Spark {
  object: SceneObject
  transform: Transform
  px: number
  py: number
  pz: number
  vx: number
  vy: number
  vz: number
  age: number
  life: number
}

interface Rift {
  anchor: SceneObject
  fx: SceneObject
  started: number
  drawSeconds: number
  openSeconds: number
  radius: number
  /** Random ink-loop phases, so no two rifts wobble the same. */
  phase3: number
  phase5: number
  /** Gravity in the anchor's local space (cm/s²). */
  gravity: vec3
  done: ((anchor: SceneObject) => void) | null
  closingAt: number
  closeFrom: number
  openNow: number
  burst: boolean
  sparksAlive: number
  vortex: Transform | null
  baseMaterial: Material | null
  layers: Layer[]
  core: Transform | null
  coreMaterial: Material | null
  rim: Transform | null
  rimDraws: RibbonDraw[]
  rimMaterials: {material: Material; colour: vec4}[]
  nib: SceneObject | null
  sparks: Spark[]
}

@component
export class PortalLite extends BaseScriptComponent implements PortalModule {
  @input
  @hint("Unlit image material, cloned additive for every rift layer. Empty = Materials/SkinGrab/ImageMaterial")
  @allowUndefined
  unlitMaterial: Material

  @input
  @hint("Rift diameter in cm at rest, rim glow included (hard cap 70)")
  diameterCm: number = 70

  @input
  @hint("Seconds the rim takes to draw itself like an ink loop")
  drawSeconds: number = 0.45

  @input
  @hint("Seconds the vortex takes to open once the rim has drawn")
  openSeconds: number = 0.8

  @input
  @hint("Sparks in the burst when the rim pops open")
  sparkCount: number = 20

  @input
  @hint("Optional sound when the rim pops. Empty = silent (the Geiger already plays the whoomp)")
  @allowUndefined
  openClip: AudioTrackAsset

  /** PortalLite opens the rift only; Emerge plays the object's emergence. */
  readonly emerges: boolean = false

  private rift: Rift | null = null
  private lastAnchor: SceneObject | null = null
  private baseMaterial: Material | null = null
  private materialTried = false
  private audio: AudioComponent | null = null

  onAwake(): void {
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
    this.createEvent("OnDestroyEvent").bind(() => this.teardown())
  }

  get anchor(): SceneObject | null {
    return this.lastAnchor && !isNull(this.lastAnchor) ? this.lastAnchor : null
  }

  get isOpen(): boolean {
    return this.rift !== null && this.rift.closingAt < 0
  }

  /**
   * Builds the rift at hit.position + normal·1 cm, rotation quat.lookAt(hit.normal, vec3.up()) (+Z out of the wall).
   * Calls done(anchor) once, when the vortex is 80% open (about 1.1 s). A second open() closes the first instantly.
   */
  open(hit: WallHit, asset: Asset, done: (anchor: SceneObject) => void): void {
    if (this.rift) print(TAG + " a new rift replaces the open one")
    this.killRift()
    this.dropOldAnchor()

    const pose = riftPose(hit)
    const layer = this.getSceneObject().layer
    const anchor = global.scene.createSceneObject("BR_RiftAnchor")
    anchor.layer = layer
    anchor.getTransform().setWorldPosition(pose.position)
    anchor.getTransform().setWorldRotation(pose.rotation)
    this.lastAnchor = anchor

    const fx = global.scene.createSceneObject("BR_RiftFX")
    fx.layer = layer
    fx.setParent(anchor)
    fx.getTransform().setLocalPosition(vec3.zero())
    fx.getTransform().setLocalRotation(quat.quatIdentity())
    fx.getTransform().setLocalScale(vec3.one())

    const diameter = Math.min(HARD_CAP_CM, Math.max(20, finite(this.diameterCm, DEFAULTS.diameterCm)))
    // The rim's outer glow edge (wobble + half the halo) stays inside the diameter.
    const radius = (diameter / 2 - RIM_HALO_WIDTH_CM / 2) / (1 + WOBBLE_3 + WOBBLE_5)

    const rift: Rift = {
      anchor,
      fx,
      started: getTime(),
      drawSeconds: Math.max(0.05, finite(this.drawSeconds, DEFAULTS.drawSeconds)),
      openSeconds: Math.max(0.1, finite(this.openSeconds, DEFAULTS.openSeconds)),
      radius,
      phase3: Math.random() * Math.PI * 2,
      phase5: Math.random() * Math.PI * 2,
      gravity: pose.rotation.invert().multiplyVec3(new vec3(0, -SPARK_GRAVITY_CM, 0)),
      done: typeof done === "function" ? done : null,
      closingAt: -1,
      closeFrom: 0,
      openNow: 0,
      burst: false,
      sparksAlive: 0,
      vortex: null,
      baseMaterial: null,
      layers: [],
      core: null,
      coreMaterial: null,
      rim: null,
      rimDraws: [],
      rimMaterials: [],
      nib: null,
      sparks: [],
    }
    try {
      this.build(rift, asset)
    } catch (error) {
      // The timeline still runs, so done(anchor) still fires and the flow carries on.
      print(TAG + " couldn't build the rift visuals, opening without them: " + String(error))
    }
    this.rift = rift
    print(TAG + " opening " + Math.round(diameter) + " cm rift " + Math.round(hit && hit.distanceCm ? hit.distanceCm : 0)
      + " cm away" + (asset && asset.skin ? "" : " (no hybrid: glow layers)"))
  }

  /**
   * Shrinks the vortex and fades the rim over 0.4 s, then destroys PortalLite's own visuals. Never destroys the
   * anchor or anything it didn't create. Safe any time, twice.
   */
  close(): void {
    const rift = this.rift
    if (!rift || rift.closingAt >= 0) return
    rift.closingAt = getTime()
    rift.closeFrom = rift.openNow
    rift.done = null
    for (const spark of rift.sparks) {
      if (!isNull(spark.object)) spark.object.enabled = false
    }
    rift.sparksAlive = 0
    if (rift.nib && !isNull(rift.nib)) rift.nib.enabled = false
    print(TAG + " closing")
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Build

  private build(rift: Rift, asset: Asset): void {
    const base = this.material()
    if (!base) {
      print(TAG + " no unlit material: the rift opens without visuals")
      return
    }
    const layer = this.getSceneObject().layer
    const hybrid = asset && asset.skin && !isNull(asset.skin) ? asset.skin : null
    const glow = radialTexture()
    const R = rift.radius

    // Vortex: a dim base disc of the hybrid and four hybrid layers flowing inward, round a white-hot core.
    const vortex = group(rift.fx, "Vortex", layer)
    vortex.getTransform().setLocalScale(vec3.one().uniformScale(TINY))
    rift.vortex = vortex.getTransform()

    const baseColour = hybrid ? BR_COLOUR.white : BR_COLOUR.magenta
    rift.baseMaterial = additive(base, hybrid ?? glow, tint(baseColour, BASE_BRIGHTNESS))
    const disc = meshObject(vortex, "Base", discMesh(), rift.baseMaterial, ORDER.vortex, layer)
    disc.getTransform().setLocalScale(vec3.one().uniformScale(R))

    for (let i = 0; i < LAYERS; i++) {
      const colour = hybrid ? BR_COLOUR.white : (i % 2 === 0 ? BR_COLOUR.magenta : BR_COLOUR.ice)
      const material = additive(base, hybrid ?? glow, tint(colour, 0))
      const object = meshObject(vortex, "Layer " + i, discMesh(), material, ORDER.vortex, layer)
      const transform = object.getTransform()
      transform.setLocalPosition(new vec3(0, 0, 0.1 * (i + 1)))
      transform.setLocalScale(vec3.one().uniformScale(TINY))
      rift.layers.push({transform, material, colour})
    }

    rift.coreMaterial = additive(base, glow, tint(BR_COLOUR.white, 1))
    const core = meshObject(vortex, "Core", quadMesh(), rift.coreMaterial, ORDER.core, layer)
    core.getTransform().setLocalPosition(new vec3(0, 0, 0.6))
    core.getTransform().setLocalScale(vec3.one().uniformScale(CORE_CM))
    rift.core = core.getTransform()

    // Rim: an ink loop of two ribbons (a hot core line inside a soft halo), drawn segment by segment.
    const rim = group(rift.fx, "Rim", layer)
    rim.getTransform().setLocalPosition(new vec3(0, 0, 0.4))
    rim.getTransform().setLocalScale(vec3.one().uniformScale(RIM_DRAW_SCALE))
    rift.rim = rim.getTransform()
    const ribbon = ribbonTexture()
    const rims: {name: string; width: number; brightness: number}[] = [
      {name: "Rim halo", width: RIM_HALO_WIDTH_CM, brightness: RIM_HALO_BRIGHTNESS},
      {name: "Rim core", width: RIM_CORE_WIDTH_CM, brightness: RIM_CORE_BRIGHTNESS},
    ]
    for (const spec of rims) {
      const draw = inkLoop(R, spec.width, rift.phase3, rift.phase5)
      const colour = tint(BR_COLOUR.magenta, spec.brightness)
      const material = additive(base, ribbon, colour)
      meshObject(rim, spec.name, draw.builder.getMesh(), material, ORDER.rim, layer)
      rift.rimDraws.push(draw)
      rift.rimMaterials.push({material, colour})
    }

    // Sparks share three materials (White, Ice Core, Magenta); the pen nib borrows the white one.
    const sparkMaterials = [
      additive(base, glow, tint(BR_COLOUR.white, 1)),
      additive(base, glow, tint(BR_COLOUR.iceCore, 1)),
      additive(base, glow, tint(BR_COLOUR.magenta, 1.2)),
    ]
    const nib = meshObject(rim, "Nib", quadMesh(), sparkMaterials[0], ORDER.sparks, layer)
    nib.getTransform().setLocalScale(vec3.one().uniformScale(NIB_CM / RIM_DRAW_SCALE))
    rift.nib = nib

    const sparks = group(rift.fx, "Sparks", layer)
    const count = Math.max(0, Math.min(60, Math.round(finite(this.sparkCount, DEFAULTS.sparkCount))))
    for (let i = 0; i < count; i++) {
      const object = meshObject(sparks, "Spark " + i, quadMesh(), sparkMaterials[i % 3], ORDER.sparks, layer)
      object.enabled = false
      rift.sparks.push({object, transform: object.getTransform(), px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1})
    }
  }

  private material(): Material | null {
    if (this.unlitMaterial && !isNull(this.unlitMaterial)) return this.unlitMaterial
    if (!this.materialTried) {
      this.materialTried = true
      try {
        this.baseMaterial = requireAsset("../../Materials/SkinGrab/ImageMaterial.mat") as Material
      } catch (error) {
        print(TAG + " Materials/SkinGrab/ImageMaterial.mat missing: " + String(error))
        this.baseMaterial = null
      }
    }
    return this.baseMaterial
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Timeline

  private onUpdate(): void {
    const rift = this.rift
    if (!rift) return
    if (isNull(rift.fx) || isNull(rift.anchor)) {
      // Someone destroyed the anchor (and our visuals with it): nothing left to drive.
      print(TAG + " the rift's anchor was destroyed elsewhere")
      this.rift = null
      return
    }
    const now = getTime()
    const t = now - rift.started
    const closing = rift.closingAt >= 0
    const closeK = closing ? clamp01((now - rift.closingAt) / CLOSE_SECONDS) : 0
    if (closing && closeK >= 1) {
      this.destroyRift(rift)
      this.rift = null
      print(TAG + " closed")
      return
    }
    const fade = closing ? 1 - smooth(closeK) : 1
    const draw = rift.drawSeconds

    // 1. The rim draws itself, small, then pops open with the spark burst.
    if (t < draw) {
      const u = smooth(t / draw)
      const k = Math.max(1, Math.min(RIM_SEGMENTS, Math.ceil(RIM_SEGMENTS * u)))
      for (const ribbon of rift.rimDraws) drawTo(ribbon, k)
      if (rift.nib && !isNull(rift.nib)) {
        const theta = Math.PI / 2 - Math.PI * 2 * (k / RIM_SEGMENTS)
        const r = inkRadius(rift.radius, theta, rift.phase3, rift.phase5)
        rift.nib.getTransform().setLocalPosition(new vec3(Math.cos(theta) * r, Math.sin(theta) * r, 0.2))
      }
    } else if (!rift.burst) {
      rift.burst = true
      for (const ribbon of rift.rimDraws) drawTo(ribbon, RIM_SEGMENTS)
      if (rift.nib && !isNull(rift.nib)) rift.nib.enabled = false
      if (!closing) this.burst(rift)
    }
    if (rift.rim) {
      const pop = t < draw ? 0 : easeOutBack(clamp01((t - draw) / RIM_POP_SECONDS))
      const scale = (RIM_DRAW_SCALE + (1 - RIM_DRAW_SCALE) * pop) * (closing ? 0.85 + 0.15 * fade : 1)
      rift.rim.setLocalScale(vec3.one().uniformScale(Math.max(TINY, scale)))
    }
    if (closing) {
      for (const rim of rift.rimMaterials) rim.material.mainPass.baseColor = tint(rim.colour, fade)
    }

    // 2. The vortex opens, flows inward and keeps flowing until close().
    const openLinear = clamp01((t - draw) / rift.openSeconds)
    let open = easeOutCubic(openLinear)
    if (closing) open = rift.closeFrom * fade
    else rift.openNow = open
    if (rift.vortex) rift.vortex.setLocalScale(vec3.one().uniformScale(Math.max(TINY, open)))
    if (t >= draw) {
      const tau = t - draw
      for (let i = 0; i < rift.layers.length; i++) {
        const layer = rift.layers[i]
        const s = 1 - frac(tau * FLOW_RATE + i / LAYERS)
        const brightness = (0.25 + 0.75 * (1 - s)) * smooth(clamp01((1 - s) / 0.1))
        const direction = i % 2 === 0 ? 1 : -1
        const angle = direction * (60 + 25 * i) * tau * (Math.PI / 180)
        layer.transform.setLocalScale(vec3.one().uniformScale(Math.max(TINY, rift.radius * s)))
        layer.transform.setLocalRotation(quat.angleAxis(angle, vec3.forward()))
        layer.material.mainPass.baseColor = tint(layer.colour, brightness * fade)
      }
      if (rift.core) {
        const pulse = 1 + 0.1 * Math.sin(Math.PI * 2 * CORE_PULSE_HZ * tau)
        rift.core.setLocalScale(vec3.one().uniformScale(CORE_CM * pulse))
      }
      if (closing && rift.coreMaterial) rift.coreMaterial.mainPass.baseColor = tint(BR_COLOUR.white, fade)
      if (closing && rift.baseMaterial) {
        rift.baseMaterial.mainPass.baseColor = tint(rift.layers.length > 0 ? rift.layers[0].colour : BR_COLOUR.white,
          BASE_BRIGHTNESS * fade)
      }
    }

    // 3. Sparks: outward in the wall plane and off the wall, with drag and a little gravity, shrinking to nothing.
    if (rift.sparksAlive > 0) this.updateSparks(rift)

    // 4. done(anchor), once, at 80 % open. Last, because the listener may open or close a rift.
    if (!closing && rift.done && openLinear >= OPEN_DONE_AT) {
      const done = rift.done
      rift.done = null
      print(TAG + " open (" + (t).toFixed(2) + " s)")
      try {
        done(rift.anchor)
      } catch (error) {
        print(TAG + " done(anchor) listener threw: " + String(error))
      }
    }
  }

  private burst(rift: Rift): void {
    const r0 = rift.radius * RIM_DRAW_SCALE
    for (const spark of rift.sparks) {
      if (isNull(spark.object)) continue
      const theta = Math.random() * Math.PI * 2
      const speed = 60 + Math.random() * 80
      const cos = Math.cos(theta)
      const sin = Math.sin(theta)
      spark.px = cos * r0
      spark.py = sin * r0
      spark.pz = 0.5
      spark.vx = cos * speed
      spark.vy = sin * speed
      spark.vz = 20 + Math.random() * 40
      spark.age = 0
      spark.life = 0.5 + Math.random() * 0.3
      spark.transform.setLocalPosition(new vec3(spark.px, spark.py, spark.pz))
      spark.transform.setLocalScale(vec3.one().uniformScale(SPARK_CM))
      spark.object.enabled = true
    }
    rift.sparksAlive = rift.sparks.length
    this.playClip()
  }

  private updateSparks(rift: Rift): void {
    const dt = Math.min(0.05, getDeltaTime())
    const drag = Math.exp(-SPARK_DRAG * dt)
    const g = rift.gravity
    let alive = 0
    for (const spark of rift.sparks) {
      if (isNull(spark.object) || !spark.object.enabled) continue
      spark.age += dt
      if (spark.age >= spark.life) {
        spark.object.enabled = false
        continue
      }
      spark.vx = spark.vx * drag + g.x * dt
      spark.vy = spark.vy * drag + g.y * dt
      spark.vz = spark.vz * drag + g.z * dt
      spark.px += spark.vx * dt
      spark.py += spark.vy * dt
      spark.pz += spark.vz * dt
      spark.transform.setLocalPosition(new vec3(spark.px, spark.py, spark.pz))
      spark.transform.setLocalScale(vec3.one().uniformScale(Math.max(TINY, SPARK_CM * (1 - spark.age / spark.life))))
      alive++
    }
    rift.sparksAlive = alive
  }

  private playClip(): void {
    if (!this.openClip || isNull(this.openClip)) return
    try {
      if (!this.audio) this.audio = this.getSceneObject().createComponent("Component.AudioComponent")
      this.audio.audioTrack = this.openClip
      this.audio.play(1)
    } catch (error) {
      print(TAG + " couldn't play openClip: " + String(error))
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Clean-up

  /** Destroys the current rift's visuals at once (no fade); done never fires. */
  private killRift(): void {
    const rift = this.rift
    this.rift = null
    if (rift) this.destroyRift(rift)
  }

  private destroyRift(rift: Rift): void {
    rift.done = null
    if (rift.fx && !isNull(rift.fx)) rift.fx.destroy()
    rift.layers = []
    rift.sparks = []
    rift.rimDraws = []
    rift.rimMaterials = []
    rift.vortex = null
    rift.core = null
    rift.rim = null
    rift.nib = null
  }

  /** The previous anchor goes with the next open(), unless something else (a model) still hangs under it. */
  private dropOldAnchor(): void {
    const old = this.lastAnchor
    this.lastAnchor = null
    if (!old || isNull(old)) return
    const children = foreignChildren(old)
    if (children === 0) {
      old.destroy()
    } else {
      print(TAG + " leaving the old anchor in place: it still holds " + children + " object(s) PortalLite didn't make")
    }
  }

  private teardown(): void {
    this.killRift()
    const anchor = this.lastAnchor
    this.lastAnchor = null
    if (anchor && !isNull(anchor) && foreignChildren(anchor) === 0) anchor.destroy()
  }
}

/** Children of an anchor that PortalLite didn't make (its own BR_RiftFX doesn't count, even mid-destroy). */
function foreignChildren(anchor: SceneObject): number {
  let count = 0
  const total = anchor.getChildrenCount()
  for (let i = 0; i < total; i++) {
    const child = anchor.getChild(i)
    if (child && !isNull(child) && child.name !== "BR_RiftFX") count++
  }
  return count
}

// -------------------------------------------------------------------------------------------------------------------
// Helpers (module-local; PortalLite imports no other new file)

function finite(value: number, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? value : fallback
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function frac(x: number): number {
  return x - Math.floor(x)
}

function smooth(t: number): number {
  const x = clamp01(t)
  return x * x * (3 - 2 * x)
}

function easeOutCubic(t: number): number {
  const x = 1 - clamp01(t)
  return 1 - x * x * x
}

function easeOutBack(t: number, s: number = 1.70158): number {
  const x = clamp01(t) - 1
  return 1 + (s + 1) * x * x * x + s * x * x
}

/** A theme colour scaled for brightness (additive: brighter = more light, 0 = invisible). Alpha stays 1. */
function tint(colour: vec4, k: number): vec4 {
  return new vec4(colour.x * k, colour.y * k, colour.z * k, 1)
}

/** The rift's pose: on the wall 1 cm out, +Z along the wall normal, +Y up. Falls back to 1.5 m ahead of the head. */
function riftPose(hit: WallHit): {position: vec3; rotation: quat} {
  let position: vec3 | null = hit && hit.position ? hit.position : null
  let normal: vec3 | null = hit && hit.normal && hit.normal.length > 0.001 ? hit.normal.normalize() : null
  if (!position || !normal) {
    print(TAG + " no usable wall hit, opening 1.5 m ahead instead")
    const head = brHeadPose()
    position = head.position.add(head.forward.uniformScale(150))
    normal = head.forward.uniformScale(-1)
  }
  const up = Math.abs(normal.y) > 0.95 ? vec3.forward() : vec3.up()
  return {position: position.add(normal.uniformScale(1)), rotation: quat.lookAt(normal, up)}
}

function group(parent: SceneObject, name: string, layer: LayerSet): SceneObject {
  const object = global.scene.createSceneObject(name)
  object.layer = layer
  object.setParent(parent)
  return object
}

function meshObject(parent: SceneObject, name: string, mesh: RenderMesh, material: Material, order: number,
  layer: LayerSet): SceneObject {
  const object = group(parent, name, layer)
  const visual = object.createComponent("Component.RenderMeshVisual")
  visual.mesh = mesh
  visual.mainMaterial = material
  visual.setRenderOrder(order)
  return object
}

/** Additive unlit clone of the image material (baseTex × baseColor). Black = invisible. */
function additive(base: Material, texture: Texture, colour: vec4): Material {
  const material = base.clone()
  const pass = material.mainPass
  pass.blendMode = BlendMode.Add
  pass.depthWrite = false
  pass.twoSided = true
  pass.baseTex = texture
  pass.baseColor = colour
  return material
}

function inkRadius(radius: number, theta: number, phase3: number, phase5: number): number {
  return radius * (1 + WOBBLE_3 * Math.sin(3 * theta + phase3) + WOBBLE_5 * Math.sin(5 * theta + phase5))
}

/**
 * A wobbly ribbon loop (inner edge u = 0, outer u = 1) starting at the top and running clockwise as the wearer sees
 * it (+X is their right). All vertices go in now; indices are appended as it draws (drawTo).
 */
function inkLoop(radius: number, width: number, phase3: number, phase5: number): RibbonDraw {
  const builder = new MeshBuilder([{name: "position", components: 3}, {name: "normal", components: 3},
    {name: "texture0", components: 2}])
  builder.topology = MeshTopology.Triangles
  builder.indexType = MeshIndexType.UInt16
  const vertices: number[] = []
  for (let i = 0; i <= RIM_SEGMENTS; i++) {
    const theta = Math.PI / 2 - Math.PI * 2 * (i / RIM_SEGMENTS)
    const r = inkRadius(radius, theta, phase3, phase5)
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    const inner = r - width / 2
    const outer = r + width / 2
    const v = i / RIM_SEGMENTS
    vertices.push(cos * inner, sin * inner, 0, 0, 0, 1, 0, v)
    vertices.push(cos * outer, sin * outer, 0, 0, 0, 1, 1, v)
  }
  builder.appendVerticesInterleaved(vertices)
  const draw: RibbonDraw = {builder, drawn: 0}
  drawTo(draw, 1)
  return draw
}

/** Extends a ribbon loop to its first `segments` segments (only ever grows). */
function drawTo(draw: RibbonDraw, segments: number): void {
  const target = Math.min(RIM_SEGMENTS, segments)
  if (draw.drawn >= target) return
  const indices: number[] = []
  for (let j = draw.drawn; j < target; j++) {
    const a = 2 * j
    indices.push(a, a + 1, a + 3, a, a + 3, a + 2)
  }
  draw.builder.appendIndices(indices)
  draw.builder.updateMesh()
  draw.drawn = target
}

let QUAD: RenderMesh | null = null
let DISC: RenderMesh | null = null
let RADIAL: Texture | null = null
let RIBBON: Texture | null = null

/** Unit quad in XY facing +Z, UV 0..1. */
function quadMesh(): RenderMesh {
  if (QUAD) return QUAD
  const builder = new MeshBuilder([{name: "position", components: 3}, {name: "normal", components: 3},
    {name: "texture0", components: 2}])
  builder.topology = MeshTopology.Triangles
  builder.indexType = MeshIndexType.UInt16
  builder.appendVerticesInterleaved([-0.5, -0.5, 0, 0, 0, 1, 0, 0, 0.5, -0.5, 0, 0, 0, 1, 1, 0,
    0.5, 0.5, 0, 0, 0, 1, 1, 1, -0.5, 0.5, 0, 0, 0, 1, 0, 1])
  builder.appendIndices([0, 1, 2, 0, 2, 3])
  builder.updateMesh()
  QUAD = builder.getMesh()
  return QUAD
}

/** Unit-radius disc in XY facing +Z (triangle fan), planar UVs 0.5 + 0.5·(x, y). */
function discMesh(): RenderMesh {
  if (DISC) return DISC
  const segments = 48
  const builder = new MeshBuilder([{name: "position", components: 3}, {name: "normal", components: 3},
    {name: "texture0", components: 2}])
  builder.topology = MeshTopology.Triangles
  builder.indexType = MeshIndexType.UInt16
  const vertices: number[] = [0, 0, 0, 0, 0, 1, 0.5, 0.5]
  for (let i = 0; i <= segments; i++) {
    const angle = (i / segments) * Math.PI * 2
    const x = Math.cos(angle)
    const y = Math.sin(angle)
    vertices.push(x, y, 0, 0, 0, 1, 0.5 + 0.5 * x, 0.5 + 0.5 * y)
  }
  const indices: number[] = []
  for (let i = 0; i < segments; i++) indices.push(0, i + 1, i + 2)
  builder.appendVerticesInterleaved(vertices)
  builder.appendIndices(indices)
  builder.updateMesh()
  DISC = builder.getMesh()
  return DISC
}

/** 64² white centre fading to black at the edge: (1 − r)^1.6. */
function radialTexture(): Texture {
  if (RADIAL) return RADIAL
  const size = 64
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
  RADIAL = texture
  return texture
}

/** 32×4: bright across the middle of u, black at both edges (a glowing line across a ribbon's width). */
function ribbonTexture(): Texture {
  if (RIBBON) return RIBBON
  const width = 32
  const height = 4
  const texture = ProceduralTextureProvider.createWithFormat(width, height, TextureFormat.RGBA8Unorm)
  const pixels = new Uint8Array(width * height * 4)
  for (let x = 0; x < width; x++) {
    const v = Math.round(255 * Math.pow(Math.sin(Math.PI * ((x + 0.5) / width)), 1.5))
    for (let y = 0; y < height; y++) {
      const o = (y * width + x) * 4
      pixels[o] = v
      pixels[o + 1] = v
      pixels[o + 2] = v
      pixels[o + 3] = 255
    }
  }
  ;(texture.control as ProceduralTextureProvider).setPixels(0, 0, width, height, pixels)
  RIBBON = texture
  return texture
}
