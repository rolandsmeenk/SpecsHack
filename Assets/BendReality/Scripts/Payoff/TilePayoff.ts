import {Asset as BRAsset, PayoffModule, WallHit} from "../Core/BendRealityTypes"
import {BR_COLOUR, brHeadPose} from "../UI/BRTheme"

/**
 * TilePayoff: the "reality bends" fallback payoff. The spliced hybrid spreads across the wall from the rift as a grid
 * of unlit additive tiles that flip in ring by ring (a Magenta front), ripple, then pull back into the rift and go.
 *
 * Look (loop brief §6.D):
 * - Root `BR_WallTiles` at the scene root with the anchor's world pose at play(), never under the anchor.
 * - `columns × rows` quads of `tileCm` (0.6 cm gap) in the anchor's XY plane at z −0.5 cm (just behind the rift).
 *   Every quad shows the whole `asset.skin` (seamless, so the wall tiles cleanly).
 * - Ring k = floor(d / 10 cm), at most 20 rings, one additive material clone per ring (never one per tile).
 *   Tiles whose radial edge fade (1 − smoothstep(110, 175, d)) × the rift clearing (smoothstep(28, 42, d)) is under
 *   0.05 are skipped: the spread starts at the rift's rim, never behind its open vortex.
 * - Ring k starts at k · msPer10Cm ms: flips about its local X 90° → 0° and scales 0.7 → 1 (back-out, 0.3 s). Its
 *   colour starts Magenta × 1.2 (the moving front) and eases to White × fade by 0.6 s. One click per ring.
 * - Holds `holdSeconds` with a gentle brightness ripple travelling outward, then fades over `fadeSeconds`, outer
 *   rings first, pulled back toward the rift. Destroys everything, then calls done() once (≈ 5.5 s, always < 6 s).
 *
 * Additive display: black is see-through, so brightness and fades are done by scaling the colour.
 * Ring objects are built when their ring starts, so the ~100 objects are spread over the first half second.
 */

// TODO(BRTheme): move to BR_RENDER_ORDER.wallTiles
const RENDER_ORDER_WALL_TILES = 20

/** Input defaults, also used when an input arrives undefined or out of range (e.g. created at runtime). */
const DEFAULTS = {columns: 12, rows: 9, tileCm: 25, msPer10Cm: 25, holdSeconds: 3.5, fadeSeconds: 1.0}

const GAP_CM = 0.6
const DEPTH_CM = -0.5
const RING_CM = 10
const MAX_RINGS = 20
const FADE_INNER_CM = 110
const FADE_OUTER_CM = 175
/** The rift stays open through the payoff: no tiles behind it (PortalLite's 70 cm cap / 2 ≈ 35 cm). */
const RIFT_CLEAR_INNER_CM = 28
const RIFT_CLEAR_OUTER_CM = 42
const MIN_FADE = 0.05
const FLIP_SECONDS = 0.3
const FLIP_START_SCALE = 0.7
const SETTLE_SECONDS = 0.6
const FRONT_GAIN = 1.2
const RIPPLE_AMPLITUDE = 0.15
const RIPPLE_HZ = 1
const RIPPLE_WAVELENGTH_CM = 100
const RIPPLE_RAMP_SECONDS = 0.4
const PULL_FRACTION = 0.35
const SHRINK_ON_FADE = 0.4
/** The contract says done() ≤ 6 s after play(); AppController's watchdog stops us at 6 s. Finish before it. */
const MAX_SECONDS = 5.8
const CLICK_VOICES = 2
const CLICK_VOLUME = 0.6
const FALLBACK_DISTANCE_CM = 150

interface PlannedTile {
  x: number
  y: number
}

interface WallTile {
  object: SceneObject
  transform: Transform
  x: number
  y: number
}

interface TileRing {
  k: number
  planned: PlannedTile[]
  tiles: WallTile[]
  /** Mean distance of its tiles from the rift centre (cm). */
  distanceCm: number
  /** Mean radial edge fade of its tiles (0..1). */
  fade: number
  /** Seconds after play(). */
  start: number
  fadeStart: number
  fadeEnd: number
  material: Material | null
  built: boolean
  flipped: boolean
  gone: boolean
}

interface Placement {
  position: vec3
  rotation: quat
  source: string
}

@component
export class TilePayoff extends BaseScriptComponent implements PayoffModule {
  @input
  @hint("Unlit material cloned once per ring (image_unlit: baseTex, baseColor). Empty = Materials/SkinGrab/ImageMaterial")
  @allowUndefined
  unlitMaterial?: Material

  @input
  @hint("Grid columns (12)")
  columns: number = 12

  @input
  @hint("Grid rows (9)")
  rows: number = 9

  @input
  @hint("Tile size in cm (25). Raise to 33 if the spread drops frames on device")
  tileCm: number = 25

  @input
  @hint("Spread speed: ms per 10 cm from the rift (25)")
  msPer10Cm: number = 25

  @input
  @hint("Seconds the tiled wall holds and ripples (3.5)")
  holdSeconds: number = 3.5

  @input
  @hint("Seconds to fade out, outer rings first (1.0)")
  fadeSeconds: number = 1.0

  @input
  @hint("One click per ring as the spread passes. Empty = Audio/Geiger/click_02")
  @allowUndefined
  ringClip?: AudioTrackAsset

  private updateEvent: UpdateEvent | null = null
  private started = false
  private playing = false
  private startedAt = 0
  private endAt = 0
  private onDone: (() => void) | null = null
  private root: SceneObject | null = null
  private rings: TileRing[] = []
  private skin: Texture | null = null
  private material: Material | null = null
  private tileSize = DEFAULTS.tileCm

  private defaultMaterial: Material | null = null
  private defaultMaterialTried = false
  private defaultClip: AudioTrackAsset | null = null
  private defaultClipTried = false
  private voices: AudioComponent[] = []
  private nextVoice = 0
  private clickWarned = false
  private quad: RenderMesh | null = null
  private quadBuilder: MeshBuilder | null = null
  private fallbackSkin: Texture | null = null

  // Scratch values reused every frame (the setters copy them), so the hot loop allocates nothing per tile.
  private readonly scratchColour = new vec4(0, 0, 0, 1)
  private readonly scratchScale = new vec3(1, 1, 1)
  private readonly scratchPosition = new vec3(0, 0, 0)
  private readonly scratchRotation = new quat(1, 0, 0, 0)

  onAwake(): void {
    this.updateEvent = this.createEvent("UpdateEvent")
    this.updateEvent.bind(() => this.onUpdate())
    this.updateEvent.enabled = this.playing
    this.createEvent("OnStartEvent").bind(() => this.onStart())
    this.createEvent("OnDestroyEvent").bind(() => this.teardown())
  }

  /** True from play() until done() fires or stop() is called. */
  get isPlaying(): boolean {
    return this.playing
  }

  /**
   * Wall tile spread from the rift. done() fires once, ≤ 6 s after play(), never synchronously inside play().
   * A second play() stops the first (its done never fires). Safe straight after createComponent.
   */
  play(asset: BRAsset, hit: WallHit, anchor: SceneObject, done: () => void): void {
    if (this.playing) {
      print("[TilePayoff] play() while playing: stopping the first")
    }
    this.teardown()
    this.onDone = typeof done === "function" ? done : null
    this.startedAt = getTime()
    this.endAt = 0
    this.playing = true
    this.setUpdating(true)

    const material = this.resolveMaterial()
    if (!material) {
      // Nothing to draw with: finish on the next frame so the flow carries on.
      print("[TilePayoff] no unlit material: skipping the spread")
      return
    }
    this.material = material

    try {
      this.skin = this.resolveSkin(asset)
      const pose = this.placement(hit, anchor)
      const root = global.scene.createSceneObject("BR_WallTiles")
      root.layer = this.getSceneObject().layer
      const transform = root.getTransform()
      transform.setWorldPosition(pose.position)
      transform.setWorldRotation(pose.rotation)
      transform.setWorldScale(vec3.one())
      this.root = root
      this.ensureQuad()
      this.plan(pose.source)
    } catch (error) {
      print("[TilePayoff] couldn't set up the spread, finishing early: " + String(error))
      this.destroyRoot()
      this.rings = []
      this.endAt = 0
    }
  }

  /** Destroys the tiles at once; done never fires after stop(). Safe any time, any number of times. */
  stop(): void {
    const was = this.playing
    this.teardown()
    if (was) print("[TilePayoff] stopped")
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------------------------------------------

  private onStart(): void {
    this.started = true
    this.ensureVoices()
  }

  private onUpdate(): void {
    if (!this.playing) {
      this.setUpdating(false)
      return
    }
    const t = getTime() - this.startedAt
    if (t >= this.endAt || t >= MAX_SECONDS) {
      this.finish(t)
      return
    }
    try {
      this.animate(t)
    } catch (error) {
      print("[TilePayoff] frame failed, finishing early: " + String(error))
      this.finish(t)
    }
  }

  private setUpdating(on: boolean): void {
    if (this.updateEvent) this.updateEvent.enabled = on
  }

  /** Destroys the tiles, then fires done() once. */
  private finish(elapsed: number): void {
    const done = this.onDone
    this.teardown()
    print("[TilePayoff] done after " + elapsed.toFixed(2) + " s")
    if (done) {
      try {
        done()
      } catch (error) {
        print("[TilePayoff] done callback threw: " + String(error))
      }
    }
  }

  /** Drops all play state and runtime objects. Never fires done. */
  private teardown(): void {
    this.playing = false
    this.onDone = null
    this.setUpdating(false)
    this.destroyRoot()
    this.rings = []
    this.skin = null
    this.material = null
    this.endAt = 0
  }

  private destroyRoot(): void {
    const root = this.root
    this.root = null
    if (!root || isNull(root)) return
    try {
      root.destroy()
    } catch (error) {
      print("[TilePayoff] couldn't destroy the tiles: " + String(error))
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Planning
  // ---------------------------------------------------------------------------------------------------------------

  /** Lays out the grid as rings (pure maths; objects are built when each ring starts) and fixes the timeline. */
  private plan(source: string): void {
    const columns = Math.round(clampInput(this.columns, DEFAULTS.columns, 1, 24))
    const rows = Math.round(clampInput(this.rows, DEFAULTS.rows, 1, 18))
    const tileCm = clampInput(this.tileCm, DEFAULTS.tileCm, 5, 60)
    const msPer10Cm = clampInput(this.msPer10Cm, DEFAULTS.msPer10Cm, 0, 100)
    const hold = clampInput(this.holdSeconds, DEFAULTS.holdSeconds, 0, 5)
    const fadeSeconds = clampInput(this.fadeSeconds, DEFAULTS.fadeSeconds, 0.2, 2)
    this.tileSize = tileCm

    const pitch = tileCm + GAP_CM
    const byRing: (TileRing | undefined)[] = []
    const sumDistance: number[] = []
    const sumFade: number[] = []
    let tileCount = 0
    for (let j = 0; j < rows; j++) {
      const y = (j - (rows - 1) / 2) * pitch
      for (let i = 0; i < columns; i++) {
        const x = (i - (columns - 1) / 2) * pitch
        const d = Math.sqrt(x * x + y * y)
        const fade = (1 - smoothstep(FADE_INNER_CM, FADE_OUTER_CM, d)) * smoothstep(RIFT_CLEAR_INNER_CM, RIFT_CLEAR_OUTER_CM, d)
        if (fade < MIN_FADE) continue
        const k = Math.min(MAX_RINGS - 1, Math.floor(d / RING_CM))
        let ring = byRing[k]
        if (!ring) {
          ring = {
            k, planned: [], tiles: [], distanceCm: 0, fade: 0, start: 0, fadeStart: 0, fadeEnd: 0,
            material: null, built: false, flipped: false, gone: false,
          }
          byRing[k] = ring
          sumDistance[k] = 0
          sumFade[k] = 0
        }
        ring.planned.push({x, y})
        sumDistance[k] += d
        sumFade[k] += fade
        tileCount++
      }
    }

    const rings: TileRing[] = []
    for (let k = 0; k < byRing.length; k++) {
      const ring = byRing[k]
      if (!ring) continue
      const n = ring.planned.length
      ring.distanceCm = sumDistance[k] / n
      ring.fade = sumFade[k] / n
      ring.start = (k * msPer10Cm) / 1000
      rings.push(ring)
    }

    if (rings.length === 0) {
      print("[TilePayoff] no tiles to show (" + columns + "×" + rows + " at " + tileCm + " cm)")
      this.rings = []
      this.endAt = 0
      return
    }

    const kMin = rings[0].k
    const kMax = rings[rings.length - 1].k
    const lastStart = rings[rings.length - 1].start
    const spreadEnd = lastStart + SETTLE_SECONDS
    const fadeStart = Math.max(lastStart, Math.min(spreadEnd + hold, MAX_SECONDS - fadeSeconds))
    const window = fadeSeconds / 2
    for (const ring of rings) {
      // Outer rings fade first; the innermost finishes last, at fadeStart + fadeSeconds.
      const order = kMax > kMin ? (kMax - ring.k) / (kMax - kMin) : 0
      ring.fadeStart = fadeStart + order * window
      ring.fadeEnd = ring.fadeStart + window
    }
    this.rings = rings
    this.endAt = Math.min(MAX_SECONDS, fadeStart + fadeSeconds)

    print("[TilePayoff] play at the " + source + ": " + tileCount + " tiles in " + rings.length + " rings, " +
      tileCm + " cm, spread " + lastStart.toFixed(2) + " s, fade at " + fadeStart.toFixed(2) + " s, done at " +
      this.endAt.toFixed(2) + " s")
  }

  /** The anchor's world pose, else the wall hit (+1 cm, +Z out of the wall), else 1.5 m ahead of the wearer. */
  private placement(hit: WallHit | null | undefined, anchor: SceneObject | null | undefined): Placement {
    if (anchor && !isNull(anchor)) {
      const transform = anchor.getTransform()
      return {position: transform.getWorldPosition(), rotation: transform.getWorldRotation(), source: "anchor"}
    }
    if (hit && hit.position && hit.normal && hit.normal.length > 0.01) {
      const normal = hit.normal.normalize()
      return {position: hit.position.add(normal), rotation: facing(normal), source: "wall hit"}
    }
    try {
      const head = brHeadPose()
      let ahead = new vec3(head.forward.x, 0, head.forward.z)
      if (ahead.length < 0.01) ahead = head.forward
      ahead = ahead.normalize()
      return {
        position: head.position.add(ahead.uniformScale(FALLBACK_DISTANCE_CM)),
        rotation: facing(ahead.uniformScale(-1)),
        source: "gaze (no anchor or hit)",
      }
    } catch (error) {
      print("[TilePayoff] no anchor, hit or camera: placing at the origin: " + String(error))
      return {position: new vec3(0, 0, -FALLBACK_DISTANCE_CM), rotation: quat.quatIdentity(), source: "origin"}
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Animation
  // ---------------------------------------------------------------------------------------------------------------

  private animate(t: number): void {
    for (const ring of this.rings) {
      if (ring.gone) continue
      const local = t - ring.start
      if (local < 0) continue
      if (!ring.built) {
        this.buildRing(ring)
        this.click()
      }

      const flipping = !ring.flipped
      let flip = 1
      if (flipping) {
        const p = clamp01(local / FLIP_SECONDS)
        if (p >= 1) ring.flipped = true
        else flip = easeOutBack(p)
      }
      const fading = t >= ring.fadeStart
      const out = fading ? smooth(clamp01((t - ring.fadeStart) / Math.max(0.01, ring.fadeEnd - ring.fadeStart))) : 0

      if (flipping || fading) this.poseRing(ring, flip, out)
      this.paintRing(ring, t, local, out)
      if (fading && out >= 1) this.hideRing(ring)
    }
  }

  /** Flip (90° → 0° about local X, 0.7 → 1) and, while fading, the pull back toward the rift. */
  private poseRing(ring: TileRing, flip: number, out: number): void {
    const angle = (1 - flip) * Math.PI * 0.5
    const size = (FLIP_START_SCALE + (1 - FLIP_START_SCALE) * flip) * (1 - SHRINK_ON_FADE * out) * this.tileSize
    const pull = 1 - PULL_FRACTION * out
    const rotation = this.scratchRotation
    rotation.w = Math.cos(angle * 0.5)
    rotation.x = Math.sin(angle * 0.5)
    rotation.y = 0
    rotation.z = 0
    const scale = this.scratchScale
    scale.x = size
    scale.y = size
    scale.z = size
    const position = this.scratchPosition
    position.z = DEPTH_CM
    for (const tile of ring.tiles) {
      position.x = tile.x * pull
      position.y = tile.y * pull
      tile.transform.setLocalPosition(position)
      tile.transform.setLocalRotation(rotation)
      tile.transform.setLocalScale(scale)
    }
  }

  /** Magenta front easing to White × fade, then the outward ripple; `out` fades it to nothing. */
  private paintRing(ring: TileRing, t: number, local: number, out: number): void {
    const material = ring.material
    if (!material) return
    const white = BR_COLOUR.white
    let r: number
    let g: number
    let b: number
    if (local < SETTLE_SECONDS) {
      const m = smooth(clamp01(local / SETTLE_SECONDS))
      const front = BR_COLOUR.magenta
      r = lerp(front.x * FRONT_GAIN, white.x * ring.fade, m)
      g = lerp(front.y * FRONT_GAIN, white.y * ring.fade, m)
      b = lerp(front.z * FRONT_GAIN, white.z * ring.fade, m)
    } else {
      const ramp = clamp01((local - SETTLE_SECONDS) / RIPPLE_RAMP_SECONDS)
      const phase = 2 * Math.PI * (t * RIPPLE_HZ - ring.distanceCm / RIPPLE_WAVELENGTH_CM)
      const v = ring.fade * (1 + RIPPLE_AMPLITUDE * ramp * Math.sin(phase))
      r = white.x * v
      g = white.y * v
      b = white.z * v
    }
    const keep = 1 - out
    const colour = this.scratchColour
    colour.x = r * keep
    colour.y = g * keep
    colour.z = b * keep
    colour.w = 1
    material.mainPass.baseColor = colour
  }

  private hideRing(ring: TileRing): void {
    ring.gone = true
    for (const tile of ring.tiles) {
      if (!isNull(tile.object)) tile.object.enabled = false
    }
  }

  /** One additive material clone for the ring, then its tile quads under the root. */
  private buildRing(ring: TileRing): void {
    ring.built = true
    const root = this.root
    const base = this.material
    const mesh = this.quad
    if (!root || isNull(root) || !base || !mesh) return

    const material = base.clone()
    const pass = material.mainPass
    pass.blendMode = BlendMode.Add
    pass.depthWrite = false
    pass.twoSided = true
    if (this.skin) pass.baseTex = this.skin
    const front = BR_COLOUR.magenta
    pass.baseColor = new vec4(front.x * FRONT_GAIN, front.y * FRONT_GAIN, front.z * FRONT_GAIN, 1)
    ring.material = material

    for (let n = 0; n < ring.planned.length; n++) {
      const planned = ring.planned[n]
      const object = global.scene.createSceneObject("BR_WallTile_" + ring.k + "_" + n)
      object.layer = root.layer
      object.setParent(root)
      const visual = object.createComponent("Component.RenderMeshVisual")
      visual.mesh = mesh
      visual.mainMaterial = material
      visual.setRenderOrder(RENDER_ORDER_WALL_TILES)
      ring.tiles.push({object, transform: object.getTransform(), x: planned.x, y: planned.y})
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Assets
  // ---------------------------------------------------------------------------------------------------------------

  private resolveMaterial(): Material | null {
    if (this.unlitMaterial && !isNull(this.unlitMaterial)) return this.unlitMaterial
    if (!this.defaultMaterialTried) {
      this.defaultMaterialTried = true
      try {
        this.defaultMaterial = requireAsset("../../Materials/SkinGrab/ImageMaterial.mat") as Material
      } catch (error) {
        print("[TilePayoff] ImageMaterial missing: " + String(error))
        this.defaultMaterial = null
      }
    }
    return this.defaultMaterial
  }

  private resolveClip(): AudioTrackAsset | null {
    if (this.ringClip && !isNull(this.ringClip)) return this.ringClip
    if (!this.defaultClipTried) {
      this.defaultClipTried = true
      try {
        this.defaultClip = requireAsset("../../Audio/Geiger/click_02.wav") as AudioTrackAsset
      } catch (error) {
        print("[TilePayoff] click_02 missing, the spread is silent: " + String(error))
        this.defaultClip = null
      }
    }
    return this.defaultClip
  }

  /** The hybrid; a soft grey tile if the asset has none (still reads as a spread). */
  private resolveSkin(asset: BRAsset | null | undefined): Texture {
    if (asset && asset.skin && !isNull(asset.skin)) return asset.skin
    print("[TilePayoff] asset has no skin: using a plain tile")
    if (!this.fallbackSkin) {
      const side = 4
      const texture = ProceduralTextureProvider.createWithFormat(side, side, TextureFormat.RGBA8Unorm)
      const pixels = new Uint8Array(side * side * 4)
      pixels.fill(150)
      for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
      ;(texture.control as ProceduralTextureProvider).setPixels(0, 0, side, side, pixels)
      this.fallbackSkin = texture
    }
    return this.fallbackSkin
  }

  /** Unit quad in XY facing +Z, UV 0..1; built once and shared by every tile. */
  private ensureQuad(): void {
    if (this.quad) return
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
    this.quadBuilder = builder
    this.quad = builder.getMesh()
  }

  /** Two low-latency voices for the ring clicks, built in OnStart (playbackMode belongs there on Specs). */
  private ensureVoices(): void {
    if (this.voices.length > 0) return
    const clip = this.resolveClip()
    if (!clip) return
    try {
      const holder = global.scene.createSceneObject("BR_TilePayoffAudio")
      holder.setParent(this.getSceneObject())
      for (let i = 0; i < CLICK_VOICES; i++) {
        const audio = holder.createComponent("Component.AudioComponent")
        audio.audioTrack = clip
        audio.volume = CLICK_VOLUME
        try {
          audio.playbackMode = Audio.PlaybackMode.LowLatency
        } catch (error) {
          if (i === 0) print("[TilePayoff] LowLatency unavailable: " + String(error))
        }
        this.voices.push(audio)
      }
    } catch (error) {
      print("[TilePayoff] couldn't make click voices, the spread is silent: " + String(error))
      this.voices = []
    }
  }

  private click(): void {
    if (!this.started || this.voices.length === 0) return
    const voice = this.voices[this.nextVoice % this.voices.length]
    this.nextVoice = (this.nextVoice + 1) % this.voices.length
    try {
      if (voice.isPlaying()) voice.stop(false)
      voice.play(1)
    } catch (error) {
      if (!this.clickWarned) print("[TilePayoff] click failed: " + String(error))
      this.clickWarned = true
    }
  }
}

// -----------------------------------------------------------------------------------------------------------------
// Maths
// -----------------------------------------------------------------------------------------------------------------

/** A numeric input, or its default when undefined/NaN, clamped to [min, max]. */
function clampInput(value: number | undefined, fallback: number, min: number, max: number): number {
  const v = typeof value === "number" && isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, v))
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t)
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  return smooth(clamp01((x - edge0) / (edge1 - edge0)))
}

function easeOutBack(t: number, s: number = 1.70158): number {
  return 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2)
}

/** +Z along `normal` (out of the wall), +Y up; falls back to world forward as "up" for a near-vertical normal. */
function facing(normal: vec3): quat {
  const up = Math.abs(normal.y) > 0.95 ? vec3.forward() : vec3.up()
  return quat.lookAt(normal, up)
}
