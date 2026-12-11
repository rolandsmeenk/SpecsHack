import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"
import {RightCameraAim} from "../Capture/RightCameraAim"
import {Asset, PortalModule, WallHit} from "../Core/BendRealityTypes"
import {brHeadPose} from "../UI/BRTheme"

/**
 * SofyaPortal: Sofya's wall portal on our PortalModule contract, for AppController's portalSlot.
 * Credit: Sofya Rakitina — portal look and shader (origin/sofya/portal a710860). Her reference implementation,
 * with her own wall finding, is Scripts/Wall/WallPortalController.ts (kept untouched, not in the scene); the hunt
 * finds the wall here, so this adapter keeps only her look.
 *
 * Her look, unchanged: the organic disc R(a) = 52 + 6 sin(3a + 0.35) + 3.4 sin(5a − 1.1) + 1.5 sin(9a + 0.6) cm
 * (a 96-segment MeshBuilder fan at 1.025×), on a clone of "Portal Screen Inversion" (PortalInversion.graphShader):
 * a frozen frame sampled in screen UV, colours inverted toward the centre, a mint edge glow, alpha blend. It opens
 * with her 0.9 s liquid reveal (scale from 0.015 with a decaying ripple).
 *
 *   open()   anchor at hit + normal·1 cm, +Z out of the wall (PortalLite's pose); one frame for baseTex; the reveal;
 *            done(anchor) when it ends (≤ 2.4 s, inside AppController's 4 s watchdog). Emerge brings the shape out.
 *   close()  any camera request is released; the disc shrinks over 0.35 s and its visuals are destroyed. The bare
 *            anchor stays until the next open() (as PortalLite's does), since Emerge still idles the trophy off it.
 *
 * Frame for baseTex, first that works (the choice is logged):
 *   a. frameTexture, copied once with copyFrame(). Preview only unless frameTextureOnDevice is on.
 *   b. Specs: one still from CameraModule, requested at open() and released straight after. Cropped to what the
 *      display sees at the wall's distance (RightCameraAim's calibration), so it lines up in screen UV. Only one
 *      CaptureSession may run per Lens: by the Portal stage the scan and SkinGrab have released theirs (every stage
 *      change ends SkinGrab; the scan closes its session when ScanShape ends) and the hunt uses only WorldQuery.
 *   c. asset.skin, the spliced hybrid.
 *
 * Render order 22 (PortalLite's vortex): after the opaque shape, so a shape still behind the wall shows through the
 * disc, and once in front it hides the disc. Hierarchy: BR_SofyaAnchor (scene root) → BR_SofyaFX → Portal Inverted Opening.
 */

const TAG = "[SofyaPortal]"
/** Sofya's disc: segment count and the fill's scale over her radius function. */
const SEGMENTS = 96
const FILL_SCALE = 1.025
/** Her reveal's starting scale (zero would give a degenerate matrix). */
const REVEAL_MIN = 0.015
const RENDER_ORDER = 22
const CLOSE_SECONDS = 0.35
/** The still's longer side in pixels (screen-UV sampled, so about display resolution is plenty). */
const STILL_LONG_SIDE = 1024
const DEFAULT_WALL_CM = 150
const DEFAULTS = {stillTimeoutSeconds: 1.5, revealSeconds: 0.9, sizeScale: 1}

type Phase = "waiting" | "reveal" | "open" | "closing"

interface Portal {
  anchor: SceneObject
  fx: SceneObject
  visual: SceneObject
  material: Material | null
  asset: Asset | null
  phase: Phase
  phaseAt: number
  openedAt: number
  done: ((anchor: SceneObject) => void) | null
  closeFrom: vec3
}

interface Still {
  session: CameraModule.CaptureSession
  startedAt: number
  summary: string
  /** The still's texture once it lands: copied on the next update, outside the camera's callback. */
  landed: Texture | null
  size: string
  failed: string | null
  /** Set once copied: the session is stopped on the update after. */
  copiedAt: number
}

@component
export class SofyaPortal extends BaseScriptComponent implements PortalModule {
  @input
  @hint("Sofya's Portal Screen Inversion material (PortalInversion shader), cloned for every portal")
  portalMaterial: Material

  @input
  @hint("Optional frame, e.g. Render/Device Camera Texture: copied once with copyFrame() at open()")
  @allowUndefined
  frameTexture: Texture

  @input
  @hint("Use frameTexture on Specs too. Off: frameTexture is Preview only and Specs takes a still from the camera")
  frameTextureOnDevice: boolean = false

  @input
  @hint("Specs: take one still from the camera at open() (released straight after) when frameTexture isn't used")
  stillFromCamera: boolean = true

  @input
  @hint("Seconds to wait for the still before using the hybrid skin instead (0.3–2.5)")
  stillTimeoutSeconds: number = 1.5

  @input
  @hint("Seconds of Sofya's liquid reveal; done(anchor) fires when it ends (0.2–1.4)")
  revealSeconds: number = 0.9

  @input
  @hint("Portal size: 1 = Sofya's, about 1.2 m across (PortalLite stays inside 70 cm)")
  sizeScale: number = 1

  /** SofyaPortal opens the portal only; Emerge plays the object's emergence. */
  readonly emerges: boolean = false

  private portal: Portal | null = null
  private still: Still | null = null
  private lastAnchor: SceneObject | null = null

  onAwake(): void {
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
    this.createEvent("OnDisableEvent").bind(() => this.releaseStill("SofyaPortal turned off"))
    this.createEvent("OnDestroyEvent").bind(() => this.teardown())
  }

  get anchor(): SceneObject | null {
    return this.lastAnchor && !isNull(this.lastAnchor) ? this.lastAnchor : null
  }

  /** Opens on `hit`; done(anchor) once, when the reveal ends. A second open() replaces the first at once. */
  open(hit: WallHit, asset: Asset, done: (anchor: SceneObject) => void): void {
    if (this.portal) print(TAG + " a new portal replaces the open one")
    this.killPortal()
    this.dropOldAnchor()

    const pose = portalPose(hit)
    const layer = this.getSceneObject().layer
    const anchor = global.scene.createSceneObject("BR_SofyaAnchor")
    anchor.layer = layer
    anchor.getTransform().setWorldPosition(pose.position)
    anchor.getTransform().setWorldRotation(pose.rotation)
    this.lastAnchor = anchor

    const fx = group(anchor, "BR_SofyaFX", layer)
    fx.getTransform().setLocalScale(vec3.one().uniformScale(clamp(finite(this.sizeScale, DEFAULTS.sizeScale), 0.2, 2)))
    const visual = group(fx, "Portal Inverted Opening", layer)
    visual.getTransform().setLocalScale(vec3.one().uniformScale(REVEAL_MIN))
    // Hidden until its frame is in, so the wrong image never shows.
    visual.enabled = false

    let material: Material | null = null
    if (this.portalMaterial && !isNull(this.portalMaterial)) {
      try {
        material = this.portalMaterial.clone()
        const meshVisual = visual.createComponent("Component.RenderMeshVisual")
        meshVisual.mesh = portalMesh()
        meshVisual.mainMaterial = material
        meshVisual.setRenderOrder(RENDER_ORDER)
      } catch (error) {
        print(TAG + " couldn't build the disc, opening without it: " + String(error))
        material = null
      }
    } else {
      print(TAG + " no portalMaterial: the portal opens without visuals")
    }

    const now = getTime()
    const portal: Portal = {
      anchor,
      fx,
      visual,
      material,
      asset: asset ?? null,
      phase: "waiting",
      phaseAt: now,
      openedAt: now,
      done: typeof done === "function" ? done : null,
      closeFrom: vec3.one(),
    }
    this.portal = portal
    print(TAG + " opening " + Math.round(hit && hit.distanceCm ? hit.distanceCm : 0) + " cm away")
    this.chooseFrame(portal, hit)
  }

  /** Releases any camera request, shrinks the disc over 0.35 s, then destroys what it made. Safe any time, twice. */
  close(): void {
    this.releaseStill("portal closed")
    const portal = this.portal
    if (!portal || portal.phase === "closing") return
    portal.done = null
    if (portal.phase === "waiting" || isNull(portal.visual) || !portal.visual.enabled) {
      this.destroyPortal(portal)
      print(TAG + " closed")
      return
    }
    portal.closeFrom = portal.visual.getTransform().getLocalScale()
    this.setPhase(portal, "closing")
    print(TAG + " closing")
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The frame

  private chooseFrame(portal: Portal, hit: WallHit): void {
    const editor = global.deviceInfoSystem.isEditor()
    const frame = this.frameTexture
    if (frame && !isNull(frame)) {
      const size = textureSize(frame)
      if (!size) {
        // e.g. the Device Camera Texture in a Specs stereo Preview: copying it is an engine error and shows nothing.
        print(TAG + " frameTexture '" + frame.name + "' has no image here: skipping it")
      } else if (editor || this.frameTextureOnDevice) {
        let copy: Texture = frame
        let how = "copyFrame"
        try {
          copy = frame.copyFrame()
        } catch (error) {
          how = "live, copyFrame failed: " + String(error)
        }
        this.useFrame(portal, copy, "frameTexture '" + frame.name + "' " + size + " (" + how + ")")
        return
      } else {
        print(TAG + " frameTexture is Preview only (frameTextureOnDevice is off): taking a still instead")
      }
    }
    if (this.stillFromCamera) {
      if (editor) {
        print(TAG + " no still camera in Preview")
      } else if (this.startStill(portal, hit)) {
        return
      }
    }
    this.useFallback(portal, this.stillFromCamera ? "no still" : "stillFromCamera is off")
  }

  private useFallback(portal: Portal, why: string): void {
    const skin = portal.asset && portal.asset.skin && !isNull(portal.asset.skin) ? portal.asset.skin : null
    this.useFrame(portal, skin, skin ? "asset.skin, the hybrid (" + why + ")" : "the material's own baseTex (no skin; " + why + ")")
  }

  private useFrame(portal: Portal, texture: Texture | null, source: string): void {
    if (texture && portal.material) {
      try {
        portal.material.mainPass.baseTex = texture
      } catch (error) {
        print(TAG + " couldn't set baseTex: " + String(error))
      }
    }
    print(TAG + " frame source: " + source)
    if (!isNull(portal.visual)) portal.visual.enabled = true
    this.setPhase(portal, "reveal")
  }

  /** Starts a still session and asks for one capture. False if the camera can't be had (logged). */
  private startStill(portal: Portal, hit: WallHit): boolean {
    let session: CameraModule.CaptureSession | null = null
    try {
      const module = require("LensStudio:CameraModule") as CameraModule
      const stream = findStillStream(module)
      if (!stream) {
        print(TAG + " no still-capture stream on this device")
        return false
      }
      const config = new CameraModule.StreamConfig()
      config.stream = stream
      const view = displayCrop(stream, hit && hit.distanceCm > 0 ? hit.distanceCm : DEFAULT_WALL_CM)
      let summary: string
      if (view) {
        config.crop = view.rect
        config.outputWidth = view.width
        config.outputHeight = view.height
        summary = view.summary
      } else {
        const k = Math.min(1, STILL_LONG_SIDE / Math.max(stream.width, stream.height))
        config.outputWidth = even(stream.width * k)
        config.outputHeight = even(stream.height * k)
        summary = "full " + stream.width + "x" + stream.height + " frame at " + config.outputWidth + "x" + config.outputHeight
          + " (no calibration, so it won't line up with the display exactly)"
      }
      session = module.createCaptureSession()
      const result = session.start(config)
      if (result !== CameraModule.Result.Success) {
        print(TAG + " camera refused: CaptureSession.start returned " + result
          + (result === CameraModule.Result.ErrorGeneric ? " (another capture session probably still holds the camera)" : ""))
        return false
      }
      const still: Still = {session, startedAt: getTime(), summary, landed: null, size: "", failed: null, copiedAt: -1}
      this.still = still
      session.onStatusChanged.add((status) => {
        if (this.still !== still) return
        if (status === CameraModule.StreamStatus.Disconnected || status === CameraModule.StreamStatus.Interrupted) {
          still.failed = "the camera was " + (status === CameraModule.StreamStatus.Disconnected ? "disconnected" : "interrupted")
        }
      })
      session.capture().then((frame) => {
        if (this.still !== still) return
        if (!frame || !frame.texture) {
          still.failed = "the still had no image"
          return
        }
        still.landed = frame.texture
        still.size = frame.width + "x" + frame.height
      }, (error) => {
        if (this.still === still) still.failed = "the capture was rejected: " + String(error)
      })
      print(TAG + " still requested: " + summary)
      return true
    } catch (error) {
      print(TAG + " couldn't start the still camera: " + String(error))
      if (session) {
        try {
          session.stop()
        } catch (stopError) {
          // Never started: nothing to release.
        }
      }
      return false
    }
  }

  private pollStill(portal: Portal): void {
    const still = this.still
    if (!still) {
      this.useFallback(portal, "the still request ended early")
      return
    }
    if (still.landed) {
      let copy: Texture | null = null
      try {
        copy = still.landed.copyFrame()
      } catch (error) {
        print(TAG + " couldn't copy the still: " + String(error))
      }
      const ms = Math.round((getTime() - still.startedAt) * 1000)
      still.landed = null
      still.copiedAt = getTime()
      if (copy) {
        this.useFrame(portal, copy, "still camera " + still.size + " in " + ms + " ms, " + still.summary)
      } else {
        this.releaseStill("the still couldn't be copied")
        this.useFallback(portal, "the still couldn't be copied")
      }
      return
    }
    const timeout = clamp(finite(this.stillTimeoutSeconds, DEFAULTS.stillTimeoutSeconds), 0.3, 2.5)
    if (still.failed || getTime() - still.startedAt > timeout) {
      const why = still.failed ?? "no still within " + timeout.toFixed(1) + " s"
      this.releaseStill(why)
      this.useFallback(portal, why)
    }
  }

  /** Stops the still session (a pending capture rejects). Safe twice. */
  private releaseStill(why: string): void {
    const still = this.still
    this.still = null
    if (!still) return
    try {
      still.session.stop()
      print(TAG + " camera released (" + why + ")")
    } catch (error) {
      print(TAG + " camera stop failed: " + String(error))
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Timeline

  private onUpdate(): void {
    // The still's copy is taken; the session goes one update later, so the copy is never read from a stopped camera.
    const still = this.still
    if (still && still.copiedAt >= 0 && getTime() > still.copiedAt) this.releaseStill("still copied")

    const portal = this.portal
    if (!portal) return
    if (isNull(portal.fx) || isNull(portal.anchor) || isNull(portal.visual)) {
      print(TAG + " the portal's anchor was destroyed elsewhere")
      this.releaseStill("anchor destroyed")
      this.portal = null
      return
    }
    if (portal.phase === "waiting") this.pollStill(portal)
    else if (portal.phase === "reveal") this.updateReveal(portal)
    else if (portal.phase === "closing") this.updateClose(portal)
  }

  /** Sofya's reveal: smoothstep growth from 0.015 with a ripple that decays, X and Y slightly out of phase. */
  private updateReveal(portal: Portal): void {
    const duration = clamp(finite(this.revealSeconds, DEFAULTS.revealSeconds), 0.2, 1.4)
    const t = Math.min((getTime() - portal.phaseAt) / duration, 1)
    const ease = t * t * (3 - 2 * t)
    const ripple = Math.sin(t * Math.PI * 4) * (1 - t) * 0.075
    const scaleX = Math.max(REVEAL_MIN, ease + ripple)
    const scaleY = Math.max(REVEAL_MIN, ease + Math.sin(t * Math.PI * 4 - 0.55) * (1 - t) * 0.095)
    portal.visual.getTransform().setLocalScale(new vec3(scaleX, scaleY, 1))
    if (t < 1) return
    this.setPhase(portal, "open")
    const done = portal.done
    portal.done = null
    print(TAG + " open (" + (getTime() - portal.openedAt).toFixed(2) + " s)")
    if (!done) return
    try {
      done(portal.anchor)
    } catch (error) {
      print(TAG + " done(anchor) listener threw: " + String(error))
    }
  }

  private updateClose(portal: Portal): void {
    const k = clamp((getTime() - portal.phaseAt) / CLOSE_SECONDS, 0, 1)
    if (k >= 1) {
      this.destroyPortal(portal)
      print(TAG + " closed")
      return
    }
    const s = 1 - k * k * (3 - 2 * k)
    const from = portal.closeFrom
    portal.visual.getTransform().setLocalScale(new vec3(Math.max(REVEAL_MIN, from.x * s), Math.max(REVEAL_MIN, from.y * s), 1))
  }

  private setPhase(portal: Portal, phase: Phase): void {
    portal.phase = phase
    portal.phaseAt = getTime()
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Clean-up

  /** Destroys the current portal at once (no shrink); done never fires. */
  private killPortal(): void {
    this.releaseStill("replaced")
    const portal = this.portal
    if (portal) this.destroyPortal(portal)
  }

  /**
   * Destroys the portal's visuals (BR_SofyaFX). The bare anchor stays until the next open() or teardown, as
   * PortalLite's does: at Caught, Emerge still idles the trophy relative to it (destroying it froze the trophy).
   */
  private destroyPortal(portal: Portal): void {
    if (this.portal === portal) this.portal = null
    portal.done = null
    if (portal.fx && !isNull(portal.fx)) portal.fx.destroy()
  }

  /** The anchor left by close() goes with the next open(), unless something else still hangs under it. */
  private dropOldAnchor(): void {
    const old = this.lastAnchor
    this.lastAnchor = null
    if (!old || isNull(old)) return
    const others = foreignChildren(old)
    if (others === 0) old.destroy()
    else print(TAG + " leaving the old anchor in place: it still holds " + others + " object(s) SofyaPortal didn't make")
  }

  private teardown(): void {
    this.killPortal()
    const anchor = this.lastAnchor
    this.lastAnchor = null
    if (anchor && !isNull(anchor) && foreignChildren(anchor) === 0) anchor.destroy()
  }
}

// -------------------------------------------------------------------------------------------------------------------
// Helpers

/** Children of an anchor that SofyaPortal didn't make (its own BR_SofyaFX doesn't count, even mid-destroy). */
function foreignChildren(anchor: SceneObject): number {
  let count = 0
  const total = anchor.getChildrenCount()
  for (let i = 0; i < total; i++) {
    const child = anchor.getChild(i)
    if (child && !isNull(child) && child.name !== "BR_SofyaFX") count++
  }
  return count
}

/** PortalLite's pose: on the wall 1 cm out, +Z along the wall normal (toward the wearer), +Y up. */
function portalPose(hit: WallHit): {position: vec3; rotation: quat} {
  let position: vec3 | null = hit && hit.position ? hit.position : null
  let normal: vec3 | null = hit && hit.normal && hit.normal.length > 0.001 ? hit.normal.normalize() : null
  if (!position || !normal) {
    print(TAG + " no usable wall hit, opening 1.5 m ahead instead")
    const head = brHeadPose()
    position = head.position.add(head.forward.uniformScale(DEFAULT_WALL_CM))
    normal = head.forward.uniformScale(-1)
  }
  const up = Math.abs(normal.y) > 0.95 ? vec3.forward() : vec3.up()
  return {position: position.add(normal.uniformScale(1)), rotation: quat.lookAt(normal, up)}
}

function group(parent: SceneObject, name: string, layer: LayerSet): SceneObject {
  const object = global.scene.createSceneObject(name)
  object.layer = layer
  object.setParent(parent)
  object.getTransform().setLocalPosition(vec3.zero())
  object.getTransform().setLocalRotation(quat.quatIdentity())
  object.getTransform().setLocalScale(vec3.one())
  return object
}

/** Sofya's radius function, in cm. The shader uses the same one for its edge. */
function portalRadius(angle: number): number {
  return 52 + 6 * Math.sin(angle * 3 + 0.35) + 3.4 * Math.sin(angle * 5 - 1.1) + 1.5 * Math.sin(angle * 9 + 0.6)
}

let PORTAL_MESH: RenderMesh | null = null

/** Sofya's makePortalFill(96, 1.025): a fan in XY facing +Z, positions and normals only (the shader needs no UVs). */
function portalMesh(): RenderMesh {
  if (PORTAL_MESH) return PORTAL_MESH
  const mesh = new MeshBuilder([{name: "position", components: 3}, {name: "normal", components: 3}])
  mesh.topology = MeshTopology.Triangles
  mesh.indexType = MeshIndexType.UInt16
  const vertices: number[] = [0, 0, 0, 0, 0, 1]
  const indices: number[] = []
  for (let i = 0; i < SEGMENTS; i++) {
    const angle = i * Math.PI * 2 / SEGMENTS
    const radius = portalRadius(angle) * FILL_SCALE
    vertices.push(Math.cos(angle) * radius, Math.sin(angle) * radius, 0, 0, 0, 1)
    indices.push(0, i + 1, ((i + 1) % SEGMENTS) + 1)
  }
  mesh.appendVerticesInterleaved(vertices)
  mesh.appendIndices(indices)
  mesh.updateMesh()
  PORTAL_MESH = mesh.getMesh()
  return PORTAL_MESH
}

/** The still stream: an RGB camera that isn't facing the wearer, JPEG stills first, largest (as SkinGrab picks). */
function findStillStream(module: CameraModule): CameraModule.StreamInfo | null {
  const streams = module.getCameras()
    .filter((c) => c.type === CameraModule.CameraType.Rgb && c.facing !== CameraModule.CameraFacing.User)
    .flatMap((c) => c.getStreams())
    .filter((s) => s.operation === CameraModule.Operation.Capture)
  const jpeg = (s: CameraModule.StreamInfo) => (s.imageFormat === CameraModule.ImageFormat.Jpeg ? 1 : 0)
  streams.sort((a, b) => jpeg(b) - jpeg(a) || b.width * b.height - a.width * a.height)
  return streams[0] ?? null
}

/**
 * The part of the still the display sees at the wall's distance: the screen's four corners at `distanceCm`, through
 * the still camera's calibration, boxed. Sampled in screen UV, that frame lines up with the real wall while the head
 * holds still. Null without a calibration.
 */
function displayCrop(stream: CameraModule.StreamInfo, distanceCm: number):
  {rect: Rect; width: number; height: number; summary: string} | null {
  const camera = WorldCameraFinder.getInstance().getComponent() as Camera
  if (!camera) return null
  const depth = clamp(distanceCm, 30, 600)
  const corners = [new vec2(0, 0), new vec2(1, 0), new vec2(0, 1), new vec2(1, 1)]
    .map((point) => camera.screenSpaceToWorldSpace(point, depth))
  const uvs = RightCameraAim.forStream(stream).toStillUv(corners, camera.getTransform().getWorldTransform())
  if (!uvs || uvs.some((uv) => !uv)) return null
  const us = uvs.map((uv) => uv!.x)
  const vs = uvs.map((uv) => uv!.y)
  const u0 = clamp(Math.min(...us), 0, 1)
  const u1 = clamp(Math.max(...us), 0, 1)
  const v0 = clamp(Math.min(...vs), 0, 1)
  const v1 = clamp(Math.max(...vs), 0, 1)
  if (u1 - u0 < 0.1 || v1 - v0 < 0.1) return null
  const pixelsWide = (u1 - u0) * stream.width
  const pixelsHigh = (v1 - v0) * stream.height
  const k = Math.min(1, STILL_LONG_SIDE / Math.max(pixelsWide, pixelsHigh))
  const width = Math.min(even(pixelsWide * k), even(stream.width))
  const height = Math.min(even(pixelsHigh * k), even(stream.height))
  return {
    rect: Rect.create(u0 * 2 - 1, u1 * 2 - 1, 1 - v1 * 2, 1 - v0 * 2),
    width,
    height,
    summary: "the display's view at " + Math.round(depth) + " cm, " + percent(u0) + "–" + percent(u1) + " across and "
      + percent(v0) + "–" + percent(v1) + " down a " + stream.width + "x" + stream.height + " still, at " + width + "x" + height,
  }
}

/** "W×H" if the texture has an image to copy, else null (not loaded, or no size). */
function textureSize(texture: Texture): string | null {
  try {
    const width = texture.getWidth()
    const height = texture.getHeight()
    return width > 1 && height > 1 ? width + "x" + height : null
  } catch (error) {
    return null
  }
}

function even(value: number): number {
  return Math.max(8, Math.floor(value / 2) * 2)
}

function finite(value: number, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? value : fallback
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

function percent(value: number): string {
  return Math.round(value * 100) + "%"
}
