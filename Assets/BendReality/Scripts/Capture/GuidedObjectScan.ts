import {FlexLayout} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout"
import {FlexDirection} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {IMAGE_MATERIAL_ASSET} from "UIKit.lspkg/Scripts/Utility/Assets"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"
import {CapturedView, VIEW_ORDER, ViewName} from "../Core/BendRealityTypes"
import {MeshyUploadTest} from "../Generation/MeshyUploadTest"
import {TripoUploadTest} from "../Generation/TripoUploadTest"
import {PlaceholderSound} from "../Sound/PlaceholderSound"
import {BR_COLOUR, BR_RENDER_ORDER, BRControl, brButton, brLayout, brSlot, brText} from "../UI/BRTheme"
import {CubeSizeHandle, MAX_CUBE_SIZE, MIN_CUBE_SIZE} from "./CubeSizeHandle"
import {makePipe} from "./GuidedScanPipe"
import {GuidedScanViewfinder} from "./GuidedScanViewfinder"
import {cubeCorners, measureDepth, RightCameraAim, sphereOutline, toRect} from "./RightCameraAim"

type Mode = "walk" | "turn"
type State = "choose" | "anchor" | "positioning" | "waiting" | "armed" | "capturing" | "review" | "confirmed" | "sending" | "done"
type Pose = {position: vec3; forward: vec3; up: vec3; right: vec3}
type Control = BRControl
/** The walk cube: it stands on `base` (the surface under the object's middle) and grows up from it. */
type WalkAnchor = {base: vec3; center: vec3; front: vec3; rotation: quat; size: number}
type WalkPosition = "left" | "right" | "centre" | "close" | "ready"
/**
 * Where Generate sends the four photos: MeshyUploadTest (Snap Cloud) or TripoUploadTest. `sample` says they're
 * Preview's bundled photos, not a real scan. Interim until P7 hands off through AppController.
 */
type PhotoReceiver = {
  hasUploadCredentials(): boolean
  submitCapturedViews(views: CapturedView[], sample?: boolean): Promise<boolean>
}
/** SkinGrab, typed by shape (MeshyUploadTest holds it as a plain ScriptComponent). */
type TextureHunt = {isActive?: boolean}
const STEP_SECONDS = 0.68
const MODEL_TRANSITION_SECONDS = 0.26
const MODEL_ENTER_LEAD_SECONDS = 0.12
const ANGLE_HOLD_SECONDS = 0.32
const FULL_TURN = 2 * Math.PI
const QUARTER_TURN = Math.PI / 2
/** Review photos: one row of four squares (the shots are square crops), in turn order, across the panel. */
const PHOTO_SIZE = 8.4
const PHOTO_GAP = 0.8
const PANEL_WIDTH = 36
const INSTRUCTIONS_HEIGHT = 3.5
const CONTROL_HEIGHT = 4
const SCAN_HEIGHT = 2 + INSTRUCTIONS_HEIGHT + CONTROL_HEIGHT + 1.2
/** Retake under each photo: smaller than the panel's main pair (Use photos / Start over). */
const RETAKE_HEIGHT = 2.8
const RETAKE_TEXT_SIZE = 32
const PHOTO_ROW_HEIGHT = PHOTO_SIZE + RETAKE_HEIGHT + 0.6
const GALLERY_HEIGHT = PHOTO_ROW_HEIGHT + 0.6
const REVIEW_HEIGHT = SCAN_HEIGHT + GALLERY_HEIGHT + 0.6
const PANEL_DISTANCE = 80
// While capturing, the panel's top edge sits this far under the gaze (at PANEL_DISTANCE): just below the
// turn cube (65 cm away, 13.65 cm, its bottom 9.4 cm down at this distance), with the panel's bottom still
// inside the Specs display (about 16° below the gaze).
const PANEL_TOP_BELOW_GAZE = 12
/** After Capture: this long holding still (your hand drops out of the shot), then the shutter. */
const COUNTDOWN_SECONDS = 2
const VIEWFINDER_DISTANCE = 65
/** The turn cube eases after the gaze at this rate (1/s), so head tremor doesn't shake it. The shot aims along the gaze. */
const VIEWFINDER_FOLLOW_RATE = 6
const FACE_WINDOW = Math.cos(18 * Math.PI / 180)
const FRAME_WINDOW = Math.cos(12 * Math.PI / 180)
/** A cube's corner distance from its centre, per unit of side. */
const HALF_DIAGONAL = Math.sqrt(3) / 2

@component
export class GuidedObjectScan extends BaseScriptComponent {
  @input
  pipeMaterial!: Material

  @input
  @hint("Where Generate sends the photos: the Photos → 3D test panel (MeshyUploadTest, Snap Cloud). The model shows on that panel wearing its Skin Photo. Empty = the first enabled one in the scene")
  @allowUndefined
  generator?: MeshyUploadTest

  @input
  @hint("Old Tripo uploader: used only when there's no MeshyUploadTest")
  @allowUndefined
  tripo?: TripoUploadTest

  @input
  previewDemo: boolean = false

  @input
  @hint("Room around the guide cube in each photo: 1 = the cube's outline. Photos are aimed at the cube through the right camera's calibration, not cut from its centre")
  framing: number = 1.2

  @input
  @allowUndefined
  guideModel?: ObjectPrefab

  private camera = WorldCameraFinder.getInstance
  private session?: CameraModule.CaptureSession
  private aim?: RightCameraAim
  private ray?: HitTestSession
  private depth?: HitTestSession
  private state: State = "choose"
  private mode: Mode = "turn"
  private photos: CapturedView[] = []
  private current = 0
  private walkAnchor?: WalkAnchor
  private sample?: Pose
  /** The eased head pose the turn cube follows (undefined while it's hidden: it snaps into place when shown). */
  private viewPose?: Pose
  private steadySince = 0
  private turnStart = 0
  private yaw = 0
  private targetYaw = 0
  private fromYaw = 0
  private modelVisibility = 0
  private guideRevealUntil = 0
  private nextAttempt = 0
  private editor = false
  private disposed = false
  /** Bumped on disable: a capture that settles afterwards is dropped. */
  private abortToken = 0
  private demo = false
  private panelPlaced = false
  private status!: Text
  private progress!: Text
  private countdown!: Text
  private model!: SceneObject
  private viewfinder!: GuidedScanViewfinder
  private sizeHandle!: CubeSizeHandle
  private panelLayout!: FlexLayout
  private panel!: SceneObject
  /** The Snap Cloud panel the photos went to: its SkinGrab runs the texture hunt while the shape brews. */
  private brewHost?: MeshyUploadTest
  private gallery!: SceneObject
  private galleryImages: Image[] = []
  private primary!: Control
  private secondary!: Control
  private feedback?: PlaceholderSound
  private resizeStart?: number

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.start())
    this.createEvent("UpdateEvent").bind(() => {
      if (this.model) this.tick()
    })
    this.createEvent("OnDestroyEvent").bind(() => {
      this.disposed = true
      this.stopCamera()
      this.stopRay()
      this.stopDepth()
      this.sizeHandle?.destroy()
    })
    // Turned off outside ScanShape: release the camera and depth sessions (one camera session per Lens; SkinGrab
    // needs it) and drop any capture still in flight. Skipped before build (model unset).
    this.createEvent("OnDisableEvent").bind(() => {
      this.abortToken++
      this.feedback?.stop()
      if (this.model) this.choose()
    })
  }

  private start(): void {
    if (!this.pipeMaterial) {
      print("[GuidedScan] Pipe material is missing.")
      return
    }
    this.editor = global.deviceInfoSystem.isEditor()
    this.build()
    this.feedback = new PlaceholderSound(this.sceneObject, ["press", "countdown", "shutter", "error"])
    this.choose()
    print("[GuidedScan] Ready")
    if (this.editor && this.previewDemo) {
      this.after(1.3, () => {
        if (this.state !== "choose") return
        this.demo = true
        this.begin("turn")
      })
    }
  }

  private build(): void {
    const root = this.sceneObject
    this.followPanel(this.pose())

    const panel = child("Scan layout", root)
    this.panel = panel
    new CanvasController(panel).ensure(new vec2(PANEL_WIDTH, REVIEW_HEIGHT))
    const layout = this.layout(panel, PANEL_WIDTH, SCAN_HEIGHT, FlexDirection.Column)
    this.panelLayout = layout
    this.viewfinder = new GuidedScanViewfinder(root, this.pipeMaterial, BR_COLOUR.lime)
    this.sizeHandle = new CubeSizeHandle(root.layer, this.pipeMaterial, BR_COLOUR.lime)
    this.model = child("Guide model", this.viewfinder.object)
    this.model.enabled = false
    const guidePrefab = this.guideModel ?? requireAsset("../../Models/Pipe.glb") as ObjectPrefab
    const rimMaterial = this.guideModel ? undefined : requireAsset("../../Materials/Pipe Fresnel.mat") as Material
    if (!guidePrefab || !this.fitGuideModel(guidePrefab, rimMaterial)) {
      makePipe(this.model, this.pipeMaterial).getTransform().setLocalScale(vec3.one().uniformScale(0.056))
    }
    this.countdown = this.text(child("Capture countdown", root), 160, BR_COLOUR.ink)
    this.countdown.layoutRect = Rect.create(-5, 5, -5, 5)
    this.countdown.outlineSettings.enabled = true
    this.countdown.outlineSettings.size = 0.15
    this.countdown.enabled = false
    this.progress = this.text(this.slot(panel, "View progress", PANEL_WIDTH, 2), 46, BR_COLOUR.ink)
    this.status = this.text(this.slot(panel, "Scan instructions", PANEL_WIDTH, INSTRUCTIONS_HEIGHT), 42, BR_COLOUR.ink)
    this.buildGallery(panel)

    const actions = this.slot(panel, "Scan actions", PANEL_WIDTH, CONTROL_HEIGHT)
    const row = this.layout(actions, PANEL_WIDTH, CONTROL_HEIGHT, FlexDirection.Row)
    this.primary = this.button(actions, "Primary action", () => this.pressPrimary())
    this.secondary = this.button(actions, "Secondary action", () => this.pressSecondary(), "Secondary")
    row.refreshChildren()
    layout.refreshChildren()
  }

  private fitGuideModel(prefab: ObjectPrefab, rimMaterial?: Material): boolean {
    const holder = child("Guide model fit", this.model)
    const model = prefab.instantiate(holder)
    const holderTransform = holder.getTransform()
    const toLocal = holderTransform.getInvertedWorldTransform()
    let minimum: vec3 | undefined
    let maximum: vec3 | undefined
    const surfaces: RenderMeshVisual[] = []
    const objects = [model]
    while (objects.length > 0) {
      const object = objects.pop()!
      object.layer = holder.layer
      const world = object.getTransform().getWorldTransform()
      for (const visual of object.getComponents("Component.RenderMeshVisual")) {
        if (!visual.mesh) continue
        surfaces.push(visual)
        const min = visual.mesh.aabbMin
        const max = visual.mesh.aabbMax
        for (const x of [min.x, max.x]) {
          for (const y of [min.y, max.y]) {
            for (const z of [min.z, max.z]) {
              const point = toLocal.multiplyPoint(world.multiplyPoint(new vec3(x, y, z)))
              minimum = minimum ? vec3.min(minimum, point) : point
              maximum = maximum ? vec3.max(maximum, point) : point
            }
          }
        }
      }
      for (let index = 0; index < object.getChildrenCount(); index++) objects.push(object.getChild(index))
    }
    const diameter = minimum && maximum ? maximum.sub(minimum).length : 0
    if (minimum && maximum && diameter > 0 && Number.isFinite(diameter)) {
      // Preserve the authored orientation and fit every angle inside the wireframe.
      const scale = 0.84 / diameter
      holderTransform.setLocalScale(vec3.one().uniformScale(scale))
      holderTransform.setLocalPosition(minimum.add(maximum).uniformScale(-scale / 2))
      if (rimMaterial) {
        for (const surface of surfaces) {
          const rim = child("Pipe Fresnel overlay", surface.getSceneObject())
            .createComponent("Component.RenderMeshVisual")
          rim.mesh = surface.mesh
          rim.mainMaterial = rimMaterial
          rim.setRenderOrder(surface.getRenderOrder() + 1)
        }
      }
      return true
    }
    holder.destroy()
    print("[GuidedScan] Guide model has no usable mesh bounds. Using the placeholder.")
    return false
  }

  private buildGallery(parent: SceneObject): void {
    this.gallery = this.slot(parent, "Photo review", PANEL_WIDTH, GALLERY_HEIGHT)
    // One row, so the review stays short enough to sit under the step tag and above the display's bottom edge.
    const row = this.layout(this.gallery, PANEL_WIDTH, GALLERY_HEIGHT, FlexDirection.Row)
    row.columnGap = PHOTO_GAP
    VIEW_ORDER.forEach((view, index) => {
      const tile = this.slot(this.gallery, view + " photo tile", PHOTO_SIZE, PHOTO_ROW_HEIGHT)
      const content = this.layout(tile, PHOTO_SIZE, PHOTO_ROW_HEIGHT, FlexDirection.Column)
      const surface = this.slot(tile, view + " photo", PHOTO_SIZE, PHOTO_SIZE)
      surface.getTransform().setLocalScale(new vec3(PHOTO_SIZE, PHOTO_SIZE, 1))
      const image = surface.createComponent("Component.Image")
      image.mainMaterial = IMAGE_MATERIAL_ASSET.clone()
      image.stretchMode = StretchMode.Fit
      image.renderOrder = BR_RENDER_ORDER.image
      this.galleryImages.push(image)
      brButton(tile, "Retake", () => this.retake(index), "Secondary", PHOTO_SIZE - 0.4,
        {height: RETAKE_HEIGHT, textSize: RETAKE_TEXT_SIZE})
      content.refreshChildren()
    })
    row.refreshChildren()
  }

  private showGallery(visible: boolean): void {
    this.galleryImages.forEach((image, index) => {
      image.mainPass.baseTex = visible ? this.photos[index].texture : IMAGE_MATERIAL_ASSET.mainPass.baseTex
    })
    this.gallery.enabled = visible
    this.panelLayout.height = visible ? REVIEW_HEIGHT : SCAN_HEIGHT
    this.panelLayout.refreshChildren()
  }

  private followPanel(pose: Pose): void {
    // Level axes, like the cube: the panel faces the wearer but doesn't roll with their head.
    const right = pose.forward.cross(vec3.up())
    if (right.length < 0.01) return
    const up = right.normalize().cross(pose.forward)
    const drop = this.finishedCapturing() ? 0 : PANEL_TOP_BELOW_GAZE + SCAN_HEIGHT / 2
    const target = pose.position.add(pose.forward.uniformScale(PANEL_DISTANCE)).sub(up.uniformScale(drop))
    const facing = quat.lookAt(pose.position.sub(target).normalize(), up)
    const transform = this.sceneObject.getTransform()
    const blend = this.panelPlaced ? 1 - Math.exp(-5 * getDeltaTime()) : 1
    const position = transform.getWorldPosition()
    transform.setWorldPosition(position.add(target.sub(position).uniformScale(blend)))
    transform.setWorldRotation(quat.slerp(transform.getWorldRotation(), facing, blend))
    this.panelPlaced = true
  }

  // The panel's look lives in BRTheme; these keep the scan's own sizes.
  private layout(root: SceneObject, width: number, height: number, direction: FlexDirection): FlexLayout {
    return brLayout(root, width, height, direction)
  }

  private slot(parent: SceneObject, name: string, width: number, height: number): SceneObject {
    return brSlot(parent, name, width, height)
  }

  private text(object: SceneObject, size: number, color: vec4): Text {
    return brText(object, size, color, PANEL_WIDTH, INSTRUCTIONS_HEIGHT)
  }

  private button(parent: SceneObject, name: string, onPress: () => void, style: "Primary" | "Secondary" = "Primary"): Control {
    return brButton(parent, name, onPress, style, 14)
  }

  private controls(primary: string, secondary: string): void {
    this.primary.button.inactive = false
    this.primary.object.enabled = !!primary
    this.primary.label.text = primary
    this.secondary.object.enabled = !!secondary
    this.secondary.label.text = secondary
  }

  private choose(): void {
    this.stopCamera()
    this.stopRay()
    this.stopDepth()
    this.state = "choose"
    this.demo = false
    this.photos = []
    this.current = 0
    this.walkAnchor = undefined
    this.resizeStart = undefined
    this.guideRevealUntil = 0
    this.nextAttempt = 0
    this.yaw = this.targetYaw = 0
    this.countdown.enabled = false
    this.showGallery(false)
    this.progress.text = "Scan an object"
    this.status.text = ""
    this.controls("Walk around", "Turn object")
  }

  private pressPrimary(): void {
    const before = this.state
    switch (this.state) {
      case "choose": this.begin("walk"); break
      case "positioning": this.armWalk(); break
      case "waiting": this.armTurn(); break
      case "review": this.confirm(); break
      case "confirmed": void this.generate(); return
      case "done": this.choose(); break
    }
    if (this.state !== before) this.feedback?.play("press")
  }

  private pressSecondary(): void {
    const before = this.state
    switch (this.state) {
      case "choose": this.begin("turn"); break
      case "review": this.choose(); break
      case "confirmed": this.review(); break
      case "armed":
        if (this.mode === "walk") {
          this.waitForWalk()
          break
        }
        // Turn-object capture uses the same cancel behavior as setup.
      case "anchor":
      case "positioning":
      case "waiting":
        if (this.photos.length === VIEW_ORDER.length) this.review()
        else this.choose()
        break
    }
    if (this.state !== before) this.feedback?.play("press")
  }

  private begin(mode: Mode): void {
    this.mode = mode
    this.showView()
    print("[GuidedScan] Mode " + mode)
    if (mode === "turn") {
      this.waitForTurn("Fill the box with the object, then tap Capture.")
      return
    }
    if (this.editor) {
      const aim = this.pose()
      this.placeWalkAnchor(aim, aim.position.add(aim.forward.uniformScale(VIEWFINDER_DISTANCE)))
      return
    }
    this.state = "anchor"
    this.status.text = "Aim the box at the middle of the object while Specs locates it."
    this.controls("", "Cancel")
    try {
      const worldQuery = require("LensStudio:WorldQueryModule") as WorldQueryModule
      const ray = worldQuery.createHitTestSession()
      this.ray = ray
      ray.start()
      const search = (attempt: number) => {
        if (this.disposed || this.state !== "anchor" || this.ray !== ray) return
        const aim = this.pose()
        ray.hitTest(aim.position, aim.position.add(aim.forward.uniformScale(300)), (hit) => {
          if (this.disposed || this.ray !== ray) return
          if (!hit && attempt < 6) {
            this.after(0.3, () => search(attempt + 1))
            return
          }
          if (!hit) {
            this.stopRay()
            this.choose()
            this.feedback?.play("error")
            this.status.text = "Could not locate the object. Aim at its centre and try again."
            return
          }
          // Straight down just in front of the object: the floor or tabletop it stands on.
          const toward = this.horizontal(aim.position.sub(hit.position))
          const above = toward.length > 1 ? hit.position.add(toward.normalize().uniformScale(15)) : hit.position
          ray.hitTest(above, above.sub(vec3.up().uniformScale(250)), (floor) => {
            if (this.disposed || this.ray !== ray) return
            this.stopRay()
            const support = floor && floor.position.y < hit.position.y - 1 ? floor.position.y : undefined
            this.placeWalkAnchor(aim, hit.position, support)
          })
        })
      }
      this.after(0.35, () => search(0))
    } catch (error) {
      this.choose()
      this.feedback?.play("error")
      this.status.text = "Surface tracking is unavailable. Try Turn object."
      print("[GuidedScan] World query failed: " + String(error))
    }
  }

  /**
   * `hit` is where the wearer aimed (the middle of the object's front); `support` the height of the surface
   * under it, when depth found one. The cube stands on that surface and the handle resizes it from there.
   */
  private placeWalkAnchor(aim: Pose, hit: vec3, support?: number): void {
    const offset = aim.position.sub(hit)
    const horizontal = this.horizontal(offset)
    if (offset.length < 15 || horizontal.length < 8) {
      this.choose()
      this.feedback?.play("error")
      this.status.text = "Step back and aim at the object."
      return
    }
    const front = horizontal.normalize()
    const height = support === undefined ? 0 : hit.y - support
    // The wearer aims at the middle, so the object is about twice the aim's height above its surface.
    const size = height > 1
      ? Math.max(MIN_CUBE_SIZE, Math.min(MAX_CUBE_SIZE, 2 * height))
      : GuidedScanViewfinder.sizeAtDistance(offset.length)
    // A live depth ray hits the front surface; the object's middle is behind it.
    const middle = this.editor ? hit : hit.sub(front.uniformScale(Math.min(size / 2, 25)))
    const base = new vec3(middle.x, height > 1 ? support! : middle.y - size / 2, middle.z)
    // Level, not tilted with the head: the cube stands on the surface and grows up from it.
    this.walkAnchor = {base, center: base, front, rotation: quat.lookAt(front, vec3.up()), size}
    this.resizeWalk(size)
    print("[GuidedScan] Walk cube " + Math.round(size) + " cm"
      + (height > 1 ? ", standing on a surface " + Math.round(height) + " cm below the aim" : ", no surface found under the object"))
    this.waitForWalk(true)
  }

  private resizeWalk(size: number): void {
    const anchor = this.walkAnchor
    if (!anchor) return
    anchor.size = size
    anchor.center = anchor.base.add(vec3.up().uniformScale(size / 2))
  }

  private waitForWalk(reveal = false): void {
    this.state = "positioning"
    this.guideRevealUntil = reveal ? getTime() + STEP_SECONDS + ANGLE_HOLD_SECONDS : 0
    this.controls("Capture", "Cancel")
    this.updateWalkPrompt(this.walkPosition(this.pose()))
  }

  private armWalk(): void {
    if (getTime() < this.nextAttempt) return
    const position = this.walkPosition(this.pose())
    if (position !== "ready" && position !== "centre") return
    this.guideRevealUntil = 0
    this.arm("Fill the box with the object and hold still.")
  }

  private updateWalkPrompt(position: WalkPosition): void {
    const correctSide = position === "ready" || position === "centre"
    if (this.state === "positioning") this.primary.button.inactive = !correctSide || getTime() < this.nextAttempt
    if (this.state === "positioning" && getTime() < this.nextAttempt) return

    const angle = this.current > 0 && this.photos.length < VIEW_ORDER.length
      ? "the next 90° angle" : "the highlighted angle"
    const instruction = position === "ready"
      ? this.state === "armed" ? "Hold still." : "Drag the box's corner to fit the object, then tap Capture."
      : position === "centre" ? "Centre the box in your view."
        : position === "close" ? "Step back to frame the object."
          : "Walk " + position + " to " + angle + "."
    if (this.status.text !== instruction) this.status.text = instruction
  }

  private waitForTurn(message: string): void {
    this.state = "waiting"
    this.status.text = message
    // Every photo waits for Capture, in Preview's demo too: nothing advances on its own.
    this.controls("Capture", "Cancel")
  }

  private armTurn(): void {
    this.guideRevealUntil = 0
    // Depth warms up during the countdown; the shot reads it to aim the crop.
    this.startDepth()
    this.arm("Fill the box with the object and hold still.")
  }

  private arm(message: string): void {
    this.state = "armed"
    this.sample = undefined
    this.nextAttempt = getTime()
    this.status.text = message
    this.controls("", this.mode === "walk" ? "Cancel shot" : "Cancel")
  }

  private tick(): void {
    const now = getTime()
    const pose = this.pose()
    this.followPanel(pose)
    this.stepAsideForHunt()
    if (this.yaw !== this.targetYaw) {
      const t = Math.max(0, Math.min(1, (now - this.turnStart) / STEP_SECONDS))
      const eased = t * t * t * (t * (6 * t - 15) + 10)
      this.yaw = t === 1 ? this.targetYaw : this.fromYaw + (this.targetYaw - this.fromYaw) * eased
    }
    this.followSizeHandle(pose)
    const walkPosition = this.mode === "walk" && (this.state === "positioning" || this.state === "armed")
      ? this.walkPosition(pose) : undefined
    if (walkPosition) this.updateWalkPrompt(walkPosition)
    this.animateModel(now)
    const countdown = this.secondsBeforeCapture(pose, now, walkPosition)
    if (countdown > 0 && (!this.countdown.enabled || this.countdown.text !== String(countdown))) {
      this.countdown.text = String(countdown)
      this.feedback?.play("countdown")
    }
    this.countdown.enabled = countdown > 0
    this.updateViewfinder(pose)
    this.collapseEmptyStatus()
  }

  /** No subheadings: an empty instruction line takes no room, so the title sits right above the buttons. */
  private collapseEmptyStatus(): void {
    const line = this.status.getSceneObject()
    const show = this.status.text !== ""
    if (line.enabled === show) return
    line.enabled = show
    this.panelLayout.refreshChildren()
  }

  /**
   * Once the photos are sent, MeshyUploadTest begins the texture hunt (SkinGrab) to fill the brew. While it runs, this
   * panel (centred on the gaze by then) hides, so the hunt's strip and splice view are the only UI in view and its
   * buttons can't be hit through them. It comes back when the hunt ends, or when generation fails and needs the wearer.
   */
  private stepAsideForHunt(): void {
    const hunt = this.brewHost?.skinGrab as unknown as TextureHunt | undefined
    const hide = !!hunt && hunt.isActive === true && (this.state === "sending" || this.state === "done")
    if (this.panel.enabled === hide) this.panel.enabled = !hide
  }

  /** The walk cube's resize knob: shown while positioning, before the countdown. */
  private followSizeHandle(pose: Pose): void {
    const anchor = this.mode === "walk" && this.state === "positioning" ? this.walkAnchor : undefined
    if (!anchor) {
      this.resizeStart = undefined
      this.sizeHandle.hide()
      return
    }
    const size = this.sizeHandle.follow(anchor.base, anchor.rotation, anchor.size, pose.position)
    if (size !== undefined) {
      this.resizeStart ??= anchor.size
      this.resizeWalk(size)
    } else if (this.resizeStart !== undefined) {
      if (Math.abs(anchor.size - this.resizeStart) > 0.1) this.feedback?.play("press")
      this.resizeStart = undefined
    }
  }

  private secondsBeforeCapture(pose: Pose, now: number, walkPosition?: WalkPosition): number {
    if (this.state !== "armed" || now < this.nextAttempt || now < this.guideRevealUntil
      || this.modelVisibility > 0 || this.yaw !== this.targetYaw) return 0
    if (walkPosition && walkPosition !== "ready") {
      this.sample = undefined
      return 0
    }
    const prior = this.sample
    if (!prior || prior.position.distance(pose.position) > 2.5 || prior.forward.dot(pose.forward) < 0.999) {
      this.sample = pose
      this.steadySince = now
    }
    const remaining = COUNTDOWN_SECONDS - Math.floor(now - this.steadySince)
    if (remaining > 0) return remaining
    void this.capture()
    return 0
  }

  private animateModel(now: number): void {
    const show = this.state === "choose" || this.state === "waiting"
      || (this.state === "positioning" && now < this.guideRevealUntil)
    const step = getDeltaTime() / MODEL_TRANSITION_SECONDS
    const visible = Math.max(0, Math.min(1, this.modelVisibility + (show ? step : -step)))
    if (visible === this.modelVisibility) return

    this.modelVisibility = visible
    const eased = visible * visible * (3 - 2 * visible)
    const transform = this.model.getTransform()
    transform.setLocalScale(vec3.one().uniformScale(Math.max(0.01, eased)))
    this.model.enabled = visible > 0
  }

  private updateViewfinder(pose: Pose): void {
    if (this.finishedCapturing()) {
      this.viewfinder.hide()
      this.viewPose = undefined
      return
    }
    const anchored = this.mode === "walk" ? this.walkAnchor : undefined
    // The walk cube stands still in the world; the turn cube floats on the gaze, eased so it doesn't jitter.
    const view = anchored ? pose : this.easedPose(pose)
    const target = anchored?.center
      ?? view.position.add(view.forward.uniformScale(VIEWFINDER_DISTANCE))
    const towardViewer = view.position.sub(target)
    if (towardViewer.dot(view.forward) >= 0 || towardViewer.length < 15) {
      this.viewfinder.hide()
      this.viewPose = undefined
      this.countdown.enabled = false
      return
    }
    this.viewfinder.show(target, view, this.yaw, anchored && {
      rotation: anchored.rotation, size: anchored.size, side: this.current,
    })
    if (this.countdown.enabled) {
      const transform = this.countdown.getSceneObject().getTransform()
      transform.setWorldPosition(target)
      transform.setWorldRotation(quat.lookAt(view.forward.uniformScale(-1), view.up))
      transform.setWorldScale(vec3.one().uniformScale(towardViewer.length / VIEWFINDER_DISTANCE))
    }
  }

  /**
   * The head pose, eased (frame-rate independent): the turn cube trails the gaze by about 1/VIEWFINDER_FOLLOW_RATE s,
   * so small head tremor no longer shakes it. Held still for the shot, it settles back onto the gaze line, which is
   * what the crop aims along.
   */
  private easedPose(pose: Pose): Pose {
    const last = this.viewPose
    if (!last) {
      this.viewPose = pose
      return pose
    }
    const blend = 1 - Math.exp(-VIEWFINDER_FOLLOW_RATE * Math.min(0.1, getDeltaTime()))
    const ease = (from: vec3, to: vec3): vec3 => vec3.lerp(from, to, blend)
    const eased: Pose = {
      position: ease(last.position, pose.position),
      forward: ease(last.forward, pose.forward).normalize(),
      up: ease(last.up, pose.up).normalize(),
      right: ease(last.right, pose.right).normalize(),
    }
    this.viewPose = eased
    return eased
  }

  private walkPosition(pose: Pose): WalkPosition {
    const anchor = this.walkAnchor
    if (!anchor) return "close"
    const offset = pose.position.sub(anchor.center)
    const horizontal = this.horizontal(offset)
    if (offset.length < 15 || horizontal.length < 8) return "close"
    const viewer = horizontal.normalize()
    const desired = quat.angleAxis(-this.current * QUARTER_TURN, vec3.up()).multiplyVec3(anchor.front)
    if (viewer.dot(desired) < FACE_WINDOW) {
      return viewer.cross(desired).y <= 0.001 ? "left" : "right"
    }
    return anchor.center.sub(pose.position).normalize().dot(pose.forward) >= FRAME_WINDOW ? "ready" : "centre"
  }

  private async capture(): Promise<void> {
    const token = this.abortToken
    this.state = "capturing"
    this.status.text = "Taking photo…"
    this.controls("", "")
    const view = VIEW_ORDER[this.current]
    try {
      const photo = this.editor ? await this.previewShot(view) : await this.still(view)
      if (this.disposed || token !== this.abortToken) return
      this.feedback?.play("shutter")
      this.photos[this.current] = photo
      print("[GuidedScan] Captured " + view)
      if (this.photos.length === VIEW_ORDER.length) {
        this.review()
        return
      }
      this.current++
      this.showView()
      if (this.mode === "walk") {
        this.waitForWalk(true)
      } else {
        this.rotate(this.current * QUARTER_TURN, true)
        this.waitForTurn("Turn the object 90° to match the guide, then tap Capture.")
      }
    } catch (error) {
      if (this.disposed || token !== this.abortToken) return
      this.feedback?.play("error")
      this.stopCamera()
      if (this.mode === "walk") {
        this.waitForWalk()
        this.status.text = "Photo missed. Try Capture again."
      } else {
        this.arm("Photo missed. Centre the object and hold still to retry.")
      }
      this.nextAttempt = getTime() + 1.25
      print("[GuidedScan] Capture failed: " + String(error))
    }
  }

  private review(): void {
    this.state = "review"
    this.demo = false
    this.stopCamera()
    this.stopDepth()
    this.progress.text = "Review four photos"
    this.status.text = ""
    this.showGallery(true)
    this.controls("Use photos", "Start over")
    print("[GuidedScan] Review ready with four views")
  }

  private retake(index: number): void {
    if (this.state !== "review") return
    this.feedback?.play("press")
    this.current = index
    const view = VIEW_ORDER[index]
    this.showGallery(false)
    this.showView()
    if (this.mode === "walk") {
      this.waitForWalk(true)
    } else {
      this.rotate(index * QUARTER_TURN, true)
      this.waitForTurn("Match the guide for " + this.photoLabel(index).toLowerCase() + ", then tap Capture.")
    }
    print("[GuidedScan] Retaking " + view)
  }

  private confirm(): void {
    this.state = "confirmed"
    this.showGallery(false)
    this.progress.text = "Four photos confirmed"
    this.status.text = ""
    this.controls("Brew it", "Review again")
    print("[GuidedScan] Four photos confirmed")
  }

  private async generate(): Promise<void> {
    const receiver = this.receiver()
    if (!receiver) {
      this.feedback?.play("error")
      this.status.text = "No generator in the scene: add the Photos → 3D test panel"
      return
    }
    // Preview's photos are the bundled samples. MeshyUploadTest never spends credits on them; Tripo would.
    if (this.editor && receiver.name === "Tripo") {
      this.feedback?.play("error")
      this.status.text = "Preview uses sample photos. Generate on Specs."
      return
    }
    if (!receiver.target.hasUploadCredentials()) {
      this.feedback?.play("error")
      this.status.text = "A collaborator needs to configure " + receiver.name + " credentials"
      return
    }
    this.state = "sending"
    this.brewHost = receiver.host
    this.status.text = "Brewing the shape…"
    this.controls("", "")
    print("[GuidedScan] Sending four photos to " + receiver.name + (this.editor ? " (Preview sample photos)" : ""))
    let completed = false
    const token = this.abortToken
    try {
      completed = await receiver.target.submitCapturedViews(this.photos.slice(), this.editor)
    } catch (error) {
      print("[GuidedScan] " + receiver.name + " hand-off failed: " + String(error))
    }
    if (this.disposed || token !== this.abortToken) return
    if (completed) this.photos = []
    else this.feedback?.play("error")
    this.state = completed ? "done" : "confirmed"
    this.status.text = completed ? "" : "Didn't send. Try again."
    this.controls(completed ? "New scan" : "Brew it", completed ? "" : "Review again")
  }

  /** The Photos → 3D panel (MeshyUploadTest) if there is one, else the old Tripo uploader. */
  private receiver(): {target: PhotoReceiver; name: string; host?: MeshyUploadTest} | undefined {
    const meshy = this.generator ?? this.findEnabled(MeshyUploadTest.getTypeName()) as MeshyUploadTest | undefined
    if (meshy) return {target: meshy, name: "Snap Cloud", host: meshy}
    const tripo = this.tripo ?? this.findEnabled(TripoUploadTest.getTypeName()) as TripoUploadTest | undefined
    return tripo ? {target: tripo, name: "Tripo"} : undefined
  }

  private findEnabled(typeName: ReturnType<typeof TripoUploadTest.getTypeName>): BaseScriptComponent | undefined {
    const pending: SceneObject[] = []
    for (let i = 0; i < global.scene.getRootObjectsCount(); i++) {
      pending.push(global.scene.getRootObject(i))
    }
    while (pending.length > 0) {
      const object = pending.pop()!
      const component = object.getComponent(typeName) as BaseScriptComponent | null
      if (component?.enabled && object.isEnabledInHierarchy) return component
      for (let i = 0; i < object.getChildrenCount(); i++) pending.push(object.getChild(i))
    }
    return undefined
  }

  private async still(view: ViewName): Promise<CapturedView> {
    if (!this.session) this.openCamera()
    const overrides = await this.aimShot(view)
    if (!this.session) throw new Error("Camera disconnected while aiming")
    const frame = await this.session.capture(overrides)
    const bytes = frame.imageData
    if (!bytes || bytes[0] !== 0xff || bytes[1] !== 0xd8 || !frame.texture) {
      throw new Error("Camera did not return a JPEG")
    }
    const source = frame.texture
    return new Promise<CapturedView>((resolve, reject) => this.after(0, () => {
      try {
        resolve({view, texture: source.copyFrame(), base64Jpeg: Base64.encode(bytes)})
      } catch (error) {
        reject(error)
      }
    }))
  }

  private openCamera(): void {
    const module = require("LensStudio:CameraModule") as CameraModule
    const stream = module.getCameras().flatMap((camera) => camera.getStreams()).find((candidate) =>
      candidate.operation === CameraModule.Operation.Capture && candidate.imageFormat === CameraModule.ImageFormat.Jpeg)
    if (!stream) throw new Error("No JPEG still stream found")
    const config = new CameraModule.StreamConfig()
    config.stream = stream
    const side = Math.floor(Math.min(stream.width, stream.height, 768) / 2) * 2
    config.outputWidth = side
    config.outputHeight = side
    this.aim = RightCameraAim.forStream(stream)
    print("[GuidedScan] Camera " + this.aim.describe())
    // Each shot overrides this with a crop aimed at the cube; this one is the fallback.
    config.crop = toRect(this.aim.measuredCrop())
    const session = module.createCaptureSession()
    const started = session.start(config)
    if (started !== CameraModule.Result.Success) throw new Error("Camera start returned " + started)
    this.session = session
    session.onStatusChanged.add((status) => {
      if (status === CameraModule.StreamStatus.Disconnected && this.session === session) this.session = undefined
    })
  }

  private stopCamera(): void {
    const session = this.session
    this.session = undefined
    session?.stop()
  }

  private stopRay(): void {
    const ray = this.ray
    this.ray = undefined
    ray?.stop()
  }

  private startDepth(): HitTestSession | undefined {
    if (this.depth || this.editor) return this.depth
    try {
      const worldQuery = require("LensStudio:WorldQueryModule") as WorldQueryModule
      const depth = worldQuery.createHitTestSession()
      depth.start()
      this.depth = depth
    } catch (error) {
      print("[GuidedScan] Depth unavailable, crops assume the cube's distance: " + String(error))
    }
    return this.depth
  }

  private stopDepth(): void {
    const depth = this.depth
    this.depth = undefined
    depth?.stop()
  }

  /**
   * A per-shot crop centred on what the wearer framed, seen from the right camera. Undefined keeps the
   * session's fallback crop. Reads the head pose last, right before the shutter.
   */
  private async aimShot(view: ViewName): Promise<CameraModule.StreamConfigOverrides | undefined> {
    const target = await this.aimTarget()
    if (this.disposed) return undefined
    const aimed = this.aim?.aim(target.points, this.camera().getTransform(), Math.max(1, this.framing))
    print("[GuidedScan] Crop " + view + ": " + target.source + ", "
      + (aimed ? aimed.summary : "can't aim, using the measured offset"))
    if (!aimed || this.editor) return undefined
    const overrides = new CameraModule.StreamConfigOverrides()
    overrides.crop = toRect(aimed.crop)
    return overrides
  }

  /** What the photo must contain: the walk cube's corners, or the turn cube's outline at the measured depth. */
  private async aimTarget(): Promise<{points: vec3[]; source: string}> {
    const anchor = this.mode === "walk" ? this.walkAnchor : undefined
    if (anchor) {
      return {
        points: cubeCorners(anchor.center, anchor.rotation, anchor.size),
        source: Math.round(anchor.size) + " cm walk cube",
      }
    }
    const pose = this.pose()
    const cube = GuidedScanViewfinder.sizeAtDistance(VIEWFINDER_DISTANCE)
    // The box sits on the gaze line; the crop, not the box, makes up for the camera being on the right.
    const session = this.startDepth()
    const depth = session && await measureDepth(session, pose.position, pose.forward,
      cube / 4 / VIEWFINDER_DISTANCE, (seconds, callback) => this.after(seconds, callback))
    const distance = depth?.distance ?? VIEWFINDER_DISTANCE
    return {
      // The box covers the same angle at any depth: the wearer fits the object to it by eye.
      points: sphereOutline(pose.position.add(pose.forward.uniformScale(distance)),
        cube * distance / VIEWFINDER_DISTANCE * HALF_DIAGONAL, this.camera().getTransform().getWorldRotation()),
      source: depth
        ? "depth " + Math.round(distance) + " cm (" + depth.hits + "/" + depth.rays + " rays)"
        : "no depth, assuming the box's " + VIEWFINDER_DISTANCE + " cm",
    }
  }

  /** Preview has no still camera: logs the aim it would use (if Preview has a calibration), then the sample photo. */
  private async previewShot(view: ViewName): Promise<CapturedView> {
    if (!this.aim) {
      this.aim = RightCameraAim.forPreview()
      if (this.aim) print("[GuidedScan] Camera " + this.aim.describe())
    }
    await this.aimShot(view)
    return this.fixture(view)
  }

  private fixture(view: ViewName): CapturedView {
    const textures: Record<ViewName, Texture> = {
      front: requireAsset("../../Textures/TestPhotos/dog_front.jpg") as Texture,
      left: requireAsset("../../Textures/TestPhotos/dog_left.jpg") as Texture,
      back: requireAsset("../../Textures/TestPhotos/dog_back.jpg") as Texture,
      right: requireAsset("../../Textures/TestPhotos/dog_right.jpg") as Texture,
    }
    if (!textures[view]) throw new Error("Missing Preview fixture " + view)
    return {view, texture: textures[view]}
  }

  private pose(): Pose {
    const camera = this.camera()
    const position = camera.getWorldPosition()
    return {position, forward: camera.getForwardPosition(1).sub(position).normalize(), up: camera.up(), right: camera.right()}
  }

  private horizontal(vector: vec3): vec3 {
    return new vec3(vector.x, 0, vector.z)
  }

  private showView(): void {
    this.progress.text = this.photoLabel(this.current) + " of " + VIEW_ORDER.length
  }

  private photoLabel(index: number): string {
    return "Photo " + (index + 1)
  }

  private finishedCapturing(): boolean {
    return this.state === "review" || this.state === "confirmed" || this.state === "sending" || this.state === "done"
  }

  private rotate(yaw: number, reveal = false): void {
    this.fromYaw = this.yaw
    const delta = yaw - this.yaw
    const shortestTurn = delta - Math.round(delta / FULL_TURN) * FULL_TURN
    this.targetYaw = this.yaw + shortestTurn
    this.turnStart = getTime() + (reveal ? MODEL_ENTER_LEAD_SECONDS : 0)
    if (reveal) {
      this.guideRevealUntil = this.turnStart + STEP_SECONDS + ANGLE_HOLD_SECONDS
    }
    print("[GuidedScan] Rotating guide to " + Math.round(yaw * 180 / Math.PI) + "°")
  }

  private after(seconds: number, callback: () => void): void {
    const timer = this.createEvent("DelayedCallbackEvent")
    timer.bind(() => {
      this.removeEvent(timer)
      if (!this.disposed) callback()
    })
    timer.reset(seconds)
  }
}
