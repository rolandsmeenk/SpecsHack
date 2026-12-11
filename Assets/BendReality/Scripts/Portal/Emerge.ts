import {Interactable} from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable"
import {InteractableManipulation} from "InteractionKit.lspkg/Components/Interaction/InteractableManipulation/InteractableManipulation"
import {TargetingMode} from "InteractionKit.lspkg/Core/Interactor/Interactor"
import {PlaceholderSound} from "../Sound/PlaceholderSound"
import {BR_COLOUR, BR_COPY, BR_MOTION, BR_SIZE, brHeadPose, brText} from "../UI/BRTheme"

/**
 * Emerge: the object comes out of the rift (Docs: loop brief §6.C). Tween only, no physics.
 *
 *   play()       the model goes under the anchor, behind the wall at 0.4 scale, turned a full turn
 *   riseSeconds  back-out: forward to (depth/2 + 30 cm) off the wall, scale 1, yaw 0; white flash at the wall plane
 *   idle         bob ±1.5 cm at 0.5 Hz, spin 15°/s, a Lime ring under it; grab (Should) with BR_COPY.emerge below
 *   done         done(true) on the first grab, else done(false) holdSeconds after play(). Exactly once
 *
 * The model's world pose is set every frame from anchor-relative values, so it keeps working when AppController
 * re-parents the model out of the anchor at Caught. After a grab the hand owns it; on release it idles where it was
 * left. Emerge's own visuals (flash, ring, label) live under BR_EmergeFX at the scene root, never under the anchor.
 */

/** World FX render order. TODO(BRTheme): move to BR_RENDER_ORDER (flash 26: emerge flash and grab ring). */
const ORDER = {flash: 26, ring: 26}

const TAG = "[Emerge]"
const START_SCALE = 0.4
const START_BEHIND_CM = 15
const END_FRONT_CM = 30
const START_YAW_DEG = 360
const FLASH_CM = 40
const RING_GAP_CM = 2
const RING_MARGIN_CM = 4
const RING_WIDTH_CM = 2
const RING_SEGMENTS = 64
const BOB_CM = 1.5
const BOB_HZ = 0.5
const SPIN_DEG_PER_S = 15
/** The grab collider is the model's bounds times this. */
const GRAB_PADDING = 1.1
/** Label: BR_SIZE.body text keeps about 2° at any distance when its object is scaled distance / panelDistance. */
const LABEL_DROP = 5
const FALLBACK_SIZE_CM = 35
const DEFAULTS = {riseSeconds: 1.4, holdSeconds: 3}
const TINY = 0.001

type Phase = "off" | "rise" | "idle" | "held" | "free"

@component
export class Emerge extends BaseScriptComponent {
  @input
  @hint("Unlit image material, cloned additive for the flash and the ring. Empty = Materials/SkinGrab/ImageMaterial")
  @allowUndefined
  unlitMaterial: Material

  @input
  @hint("Seconds the object takes to come out of the rift")
  riseSeconds: number = 1.4

  @input
  @hint("Seconds from play() to done(false) if nobody grabs it")
  holdSeconds: number = 3

  @input
  @hint("Let the wearer grab, move and scale the object once it is out")
  enableGrab: boolean = true

  @input
  @hint("Show the grab line under the ring (only while grab is on)")
  showGrabLine: boolean = true

  private token = 0
  private started = false
  private phase: Phase = "off"
  private model: SceneObject | null = null
  private anchor: SceneObject | null = null
  private anchorMatrix: mat4 = mat4.identity()
  private anchorRotation: quat = quat.quatIdentity()
  private width = FALLBACK_SIZE_CM
  private height = FALLBACK_SIZE_CM
  private depth = FALLBACK_SIZE_CM
  private z0 = 0
  private z1 = 0
  private rise = DEFAULTS.riseSeconds
  private hold = DEFAULTS.holdSeconds
  private startedAt = 0
  private idleAt = 0
  private done: ((grabbed: boolean) => void) | null = null
  private doneFired = false
  private flashed = false
  private flashAt = -1

  private fx: SceneObject | null = null
  private flash: SceneObject | null = null
  private flashMaterial: Material | null = null
  private ring: SceneObject | null = null
  private ringShownAt = -1
  private label: SceneObject | null = null
  private grab: SceneObject | null = null
  private grabTried = false

  private freeBase: vec3 = vec3.zero()
  private freeRotation: quat = quat.quatIdentity()
  private freeAt = 0

  private baseMaterial: Material | null = null
  private materialTried = false
  private feedback?: PlaceholderSound

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => {
      this.started = true
      this.feedback = new PlaceholderSound(this.sceneObject, ["emerge", "grab"])
    })
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
    this.createEvent("OnDestroyEvent").bind(() => this.stop())
  }

  get isPlaying(): boolean {
    return this.phase !== "off"
  }

  /**
   * Tweens `model` (disabled, base-centred wrapper, ~35 cm) out of `anchor` and idles it. Calls done(true) on the
   * first grab, else done(false) holdSeconds (3) after play() started. Exactly once.
   */
  play(model: SceneObject, anchor: SceneObject, sizeCm: vec3, done: (grabbed: boolean) => void): void {
    if (this.phase !== "off") {
      print(TAG + " a new play() replaces the one running (its done won't fire)")
      this.stop()
    }
    const token = ++this.token
    this.done = typeof done === "function" ? done : null
    this.doneFired = false
    this.flashed = false
    this.flashAt = -1
    this.ringShownAt = -1
    this.grabTried = false
    this.rise =Math.max(0.2, finite(this.riseSeconds, DEFAULTS.riseSeconds))
    this.hold = Math.max(0, finite(this.holdSeconds, DEFAULTS.holdSeconds))

    const size = sizeCm && isFinite(sizeCm.x) ? sizeCm : new vec3(FALLBACK_SIZE_CM, FALLBACK_SIZE_CM, FALLBACK_SIZE_CM)
    this.width = Math.max(1, size.x)
    this.height = Math.max(1, size.y)
    this.depth = Math.max(1, size.z)
    this.z0 = -(this.depth / 2 + START_BEHIND_CM)
    this.z1 = this.depth / 2 + END_FRONT_CM

    this.anchor = anchor && !isNull(anchor) ? anchor : null
    if (this.anchor) {
      this.refreshAnchor()
    } else {
      // No anchor: rise from a point 1.5 m ahead, facing the wearer, so the flow still plays out.
      print(TAG + " no anchor, rising 1.5 m ahead instead")
      const head = brHeadPose()
      const flat = new vec3(head.forward.x, 0, head.forward.z)
      const facing = flat.length > 0.01 ? flat.normalize().uniformScale(-1) : vec3.forward()
      const position = head.position.add(head.forward.uniformScale(150))
      this.anchorRotation = quat.lookAt(facing, vec3.up())
      this.anchorMatrix = mat4.compose(position, this.anchorRotation, vec3.one())
    }

    this.model = model && !isNull(model) ? model : null
    if (this.model) {
      if (this.anchor) this.model.setParentPreserveWorldTransform(this.anchor)
      this.pose(this.model, -(this.height / 2) * START_SCALE, this.z0, START_SCALE, START_YAW_DEG)
      this.model.enabled = true
    } else {
      print(TAG + " no model to raise; done(false) will still fire after " + this.hold + " s")
    }

    try {
      this.buildFx()
    } catch (error) {
      print(TAG + " couldn't build the flash and ring: " + String(error))
    }

    this.startedAt = getTime()
    this.phase = "rise"
    print(TAG + " rising " + Math.round(this.width) + "×" + Math.round(this.height) + "×" + Math.round(this.depth)
      + " cm over " + this.rise + " s (token " + token + ")")
  }

  /** Stops all motion, removes the grab ring, grab collider and label; leaves the model where it is. Safe twice. */
  stop(): void {
    this.feedback?.stop()
    this.token++
    const wasPlaying = this.phase !== "off"
    this.phase = "off"
    this.done = null
    if (this.grab && !isNull(this.grab)) this.grab.destroy()
    this.grab = null
    if (this.fx && !isNull(this.fx)) this.fx.destroy()
    this.fx = null
    this.flash = null
    this.flashMaterial = null
    this.ring = null
    this.label = null
    this.model = null
    this.anchor = null
    if (wasPlaying) print(TAG + " stopped")
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Motion

  private onUpdate(): void {
    if (this.phase === "off") return
    const now = getTime()
    const t = now - this.startedAt
    this.refreshAnchor()
    const model = this.model && !isNull(this.model) ? this.model : null
    if (this.model && !model) {
      print(TAG + " the model was destroyed elsewhere; only the timer runs on")
      this.model = null
      this.hideGrabUi()
    }

    if (this.phase === "rise") {
      const u = clamp01(t / this.rise)
      const p = easeOutBack(u)
      const z = this.z0 + (this.z1 - this.z0) * p
      const scale = START_SCALE + (1 - START_SCALE) * p
      if (model) this.pose(model, -(this.height / 2) * scale, z, scale, START_YAW_DEG * (1 - p))
      if (!this.flashed && z >= 0) {
        this.flashed = true
        if (model) this.feedback?.play("emerge")
        this.startFlash(now)
      }
      if (u >= 1) {
        this.phase = "idle"
        this.idleAt = now
        if (model && this.enableGrab !== false) this.showRing(now)
      }
    } else if (this.phase === "idle") {
      const tau = now - this.idleAt
      const bob = BOB_CM * Math.sin(Math.PI * 2 * BOB_HZ * tau)
      if (model) {
        this.pose(model, -this.height / 2 + bob, this.z1, 1, SPIN_DEG_PER_S * tau)
        if (!this.grabTried && this.started && this.enableGrab !== false) {
          this.grabTried = true
          this.buildGrab(model)
        }
      }
      this.placeRing(now)
      this.placeLabel()
    } else if (this.phase === "free" && model) {
      const tau = now - this.freeAt
      const transform = model.getTransform()
      transform.setWorldPosition(this.freeBase.add(new vec3(0, BOB_CM * Math.sin(Math.PI * 2 * BOB_HZ * tau), 0)))
      transform.setWorldRotation(quat.angleAxis(SPIN_DEG_PER_S * tau * (Math.PI / 180), vec3.up()).multiply(this.freeRotation))
    }

    this.updateFlash(now)

    // done(false), once, holdSeconds after play(). Last, because the listener may stop() or play() again.
    if (!this.doneFired && t >= this.hold) this.finish(false)
  }

  /** Sets the model's world pose from anchor-local values: (0, y, z), uniform scale, yaw about the anchor's +Y. */
  private pose(model: SceneObject, y: number, z: number, scale: number, yawDeg: number): void {
    const transform = model.getTransform()
    transform.setWorldPosition(this.anchorMatrix.multiplyPoint(new vec3(0, y, z)))
    transform.setWorldRotation(this.anchorRotation.multiply(quat.angleAxis(yawDeg * (Math.PI / 180), vec3.up())))
    transform.setWorldScale(vec3.one().uniformScale(Math.max(TINY, scale)))
  }

  /** Caches the anchor's world pose; if the anchor is destroyed, the last pose holds. */
  private refreshAnchor(): void {
    if (!this.anchor) return
    if (isNull(this.anchor)) {
      print(TAG + " the anchor was destroyed; holding its last pose")
      this.anchor = null
      return
    }
    const transform = this.anchor.getTransform()
    this.anchorMatrix = transform.getWorldTransform()
    this.anchorRotation = transform.getWorldRotation()
  }

  private finish(grabbed: boolean): void {
    if (this.doneFired) return
    this.doneFired = true
    // Nobody grabbed it: the grab line goes (no copy during the payoff or beside the Caught card). The ring and the
    // grab stay, so the trophy can still be picked up.
    if (!grabbed && this.label && !isNull(this.label)) this.label.enabled = false
    const done = this.done
    this.done = null
    print(TAG + (grabbed ? " grabbed" : " not grabbed in " + this.hold + " s") + ", handing on")
    if (!done) return
    try {
      done(grabbed)
    } catch (error) {
      print(TAG + " done(" + grabbed + ") listener threw: " + String(error))
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Grab (Should): CubeSizeHandle's order (collider, Interactable, InteractableManipulation)

  private buildGrab(model: SceneObject): void {
    const token = this.token
    try {
      const grab = global.scene.createSceneObject("BR_Grab")
      grab.layer = model.layer
      grab.setParent(model)
      const transform = grab.getTransform()
      transform.setLocalPosition(new vec3(0, this.height / 2, 0))
      transform.setLocalRotation(quat.quatIdentity())
      transform.setLocalScale(vec3.one())
      this.grab = grab

      const collider = grab.createComponent("Physics.ColliderComponent")
      const shape = Shape.createBoxShape()
      shape.size = new vec3(this.width, this.height, this.depth).uniformScale(GRAB_PADDING)
      collider.shape = shape
      collider.fitVisual = false
      collider.intangible = false

      const interactable = grab.createComponent(Interactable.getTypeName()) as Interactable
      // Poke is incompatible with manipulation (IK strips it with an error), so pinch only: near and far.
      interactable.targetingMode = TargetingMode.Direct | TargetingMode.Indirect
      interactable.enableInstantDrag = true
      interactable.colliders = [collider]

      const manipulation = grab.createComponent(InteractableManipulation.getTypeName()) as InteractableManipulation
      manipulation.setManipulateRoot(model.getTransform())
      manipulation.setCanScale(true)
      manipulation.minimumScaleFactor = 0.5
      manipulation.maximumScaleFactor = 3
      manipulation.enableStretchZ = false
      manipulation.onManipulationStart.add(() => this.onGrabbed(token))
      manipulation.onManipulationEnd.add(() => this.onReleased(token))

      if (this.showGrabLine !== false && !this.doneFired) this.showLabel()
      print(TAG + " grab ready")
    } catch (error) {
      // The grab is a Should: without it the object still idles and done(false) still fires.
      print(TAG + " couldn't build the grab: " + String(error))
    }
  }

  private onGrabbed(token: number): void {
    if (token !== this.token || this.phase === "off") return
    if (this.phase !== "held") this.feedback?.play("grab")
    this.phase = "held"
    this.hideGrabUi()
    this.finish(true)
  }

  private onReleased(token: number): void {
    if (token !== this.token || this.phase === "off") return
    const model = this.model && !isNull(this.model) ? this.model : null
    if (!model) return
    const transform = model.getTransform()
    this.freeBase = transform.getWorldPosition()
    this.freeRotation = transform.getWorldRotation()
    this.freeAt = getTime()
    this.phase = "free"
  }

  // ---------------------------------------------------------------------------------------------------------------
  // FX: flash, ring and label, all under BR_EmergeFX at the scene root

  private buildFx(): void {
    const layer = this.getSceneObject().layer
    const root = global.scene.createSceneObject("BR_EmergeFX")
    root.layer = layer
    this.fx = root

    const base = this.material()
    if (base) {
      this.flashMaterial = additive(base, radialTexture(), tint(BR_COLOUR.white, 1))
      this.flash = meshObject(root, "Emerge flash", quadMesh(), this.flashMaterial, ORDER.flash, layer)
      this.flash.enabled = false

      const radius = Math.max(this.width, this.depth) / 2 + RING_MARGIN_CM
      const ringMaterial = additive(base, ribbonTexture(), tint(BR_COLOUR.lime, 1))
      this.ring = meshObject(root, "Grab ring", ringMesh(radius, RING_WIDTH_CM), ringMaterial, ORDER.ring, layer)
      this.ring.enabled = false
    } else {
      print(TAG + " no unlit material: no flash or ring")
    }

    const label = global.scene.createSceneObject("Grab line")
    label.layer = layer
    label.setParent(root)
    const text = brText(label, BR_SIZE.body, BR_COLOUR.ink, BR_SIZE.panelWidth, 3.5)
    text.text = BR_COPY.emerge
    // A Glass outline, as every FlowHUD and SkinGrab line: keeps it legible over the rift's glow in the capture video.
    text.outlineSettings.enabled = true
    text.outlineSettings.size = 0.12
    text.outlineSettings.fill.color = BR_COLOUR.glass
    label.enabled = false
    this.label = label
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

  private startFlash(now: number): void {
    if (!this.flash || isNull(this.flash)) return
    const transform = this.flash.getTransform()
    transform.setWorldPosition(this.anchorMatrix.multiplyPoint(new vec3(0, 0, 0.5)))
    transform.setWorldRotation(this.anchorRotation)
    transform.setWorldScale(vec3.one().uniformScale(FLASH_CM))
    this.flash.enabled = true
    this.flashAt = now
  }

  private updateFlash(now: number): void {
    if (this.flashAt < 0 || !this.flash || isNull(this.flash) || !this.flashMaterial) return
    const k = (now - this.flashAt) / BR_MOTION.flash
    if (k >= 1) {
      this.flash.enabled = false
      this.flashAt = -1
      return
    }
    this.flashMaterial.mainPass.baseColor = tint(BR_COLOUR.white, 1 - k * k)
    this.flash.getTransform().setWorldScale(vec3.one().uniformScale(FLASH_CM * (1 + 0.2 * k)))
  }

  private showRing(now: number): void {
    if (!this.ring || isNull(this.ring)) return
    this.ringShownAt = now
    this.placeRing(now)
    this.ring.enabled = true
  }

  /** The ring lies flat 2 cm under the model's base (its rest height, not the bob), easing in over BR_MOTION.open. */
  private placeRing(now: number): void {
    if (!this.ring || isNull(this.ring) || this.ringShownAt < 0) return
    const transform = this.ring.getTransform()
    transform.setWorldPosition(this.ringPosition())
    transform.setWorldRotation(quat.angleAxis(-Math.PI / 2, vec3.right()))
    const grow = smooth((now - this.ringShownAt) / BR_MOTION.open)
    transform.setWorldScale(vec3.one().uniformScale(Math.max(TINY, grow)))
  }

  private ringPosition(): vec3 {
    return this.anchorMatrix.multiplyPoint(new vec3(0, -this.height / 2 - RING_GAP_CM, this.z1))
  }

  private showLabel(): void {
    if (!this.label || isNull(this.label)) return
    this.label.enabled = true
    this.placeLabel()
  }

  /** The grab line sits under the ring, turned to the wearer, scaled so its text stays about 2° tall. */
  private placeLabel(): void {
    if (!this.label || isNull(this.label) || !this.label.enabled) return
    const head = brHeadPose()
    const ring = this.ringPosition()
    const distance = Math.max(BR_SIZE.panelDistance, ring.distance(head.position))
    const k = Math.min(4, distance / BR_SIZE.panelDistance)
    const position = ring.sub(vec3.up().uniformScale(LABEL_DROP * k))
    const toHead = head.position.sub(position)
    const flat = new vec3(toHead.x, 0, toHead.z)
    const transform = this.label.getTransform()
    transform.setWorldPosition(position)
    if (flat.length > 0.01) transform.setWorldRotation(quat.lookAt(flat.normalize(), vec3.up()))
    transform.setWorldScale(vec3.one().uniformScale(k))
  }

  private hideGrabUi(): void {
    if (this.ring && !isNull(this.ring)) this.ring.enabled = false
    this.ringShownAt = -1
    if (this.label && !isNull(this.label)) this.label.enabled = false
  }
}

// -------------------------------------------------------------------------------------------------------------------
// Helpers (module-local; Emerge imports no other new file)

function finite(value: number, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? value : fallback
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function smooth(t: number): number {
  const x = clamp01(t)
  return x * x * (3 - 2 * x)
}

function easeOutBack(t: number, s: number = 1.70158): number {
  const x = clamp01(t) - 1
  return 1 + (s + 1) * x * x * x + s * x * x
}

/** A theme colour scaled for brightness (additive: brighter = more light, 0 = invisible). Alpha stays 1. */
function tint(colour: vec4, k: number): vec4 {
  return new vec4(colour.x * k, colour.y * k, colour.z * k, 1)
}

function meshObject(parent: SceneObject, name: string, mesh: RenderMesh, material: Material, order: number,
  layer: LayerSet): SceneObject {
  const object = global.scene.createSceneObject(name)
  object.layer = layer
  object.setParent(parent)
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

/** A closed ribbon ring in XY facing +Z (inner edge u = 0, outer u = 1). */
function ringMesh(radius: number, width: number): RenderMesh {
  const builder = new MeshBuilder([{name: "position", components: 3}, {name: "normal", components: 3},
    {name: "texture0", components: 2}])
  builder.topology = MeshTopology.Triangles
  builder.indexType = MeshIndexType.UInt16
  const vertices: number[] = []
  const indices: number[] = []
  const inner = Math.max(0.1, radius - width / 2)
  const outer = radius + width / 2
  for (let i = 0; i <= RING_SEGMENTS; i++) {
    const angle = (i / RING_SEGMENTS) * Math.PI * 2
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const v = i / RING_SEGMENTS
    vertices.push(cos * inner, sin * inner, 0, 0, 0, 1, 0, v)
    vertices.push(cos * outer, sin * outer, 0, 0, 0, 1, 1, v)
    if (i < RING_SEGMENTS) {
      const a = 2 * i
      indices.push(a, a + 1, a + 3, a, a + 3, a + 2)
    }
  }
  builder.appendVerticesInterleaved(vertices)
  builder.appendIndices(indices)
  builder.updateMesh()
  return builder.getMesh()
}

let QUAD: RenderMesh | null = null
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
