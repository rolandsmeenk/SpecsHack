import {Button} from "UIKit.lspkg/Scripts/Components/Button/Button"
import {addContentToElement} from "UIKit.lspkg/Scripts/Components/Content/ElementContentFactory"
import {FlexItem} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem"
import {FlexLayout} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout"
import {FlexAlign, FlexDirection, FlexJustify} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"
import {CapturedView, VIEW_ORDER, ViewName} from "../Core/BendRealityTypes"
import {TripoUploadTest} from "../Generation/TripoUploadTest"
import {makePipe} from "./GuidedScanPipe"
import {GuidedScanViewfinder} from "./GuidedScanViewfinder"

type Mode = "walk" | "turn"
type State = "choose" | "anchor" | "waiting" | "armed" | "capturing" | "review" | "sending" | "done"
type Pose = {position: vec3; forward: vec3}
type Control = {object: SceneObject; label: ReturnType<typeof addContentToElement>}

const STEP_SECONDS = 0.34
const STEADY_SECONDS = 0.55
const FACE_WINDOW = Math.cos(18 * Math.PI / 180)
const FRAME_WINDOW = Math.cos(12 * Math.PI / 180)
const ink = new vec4(0.95, 0.95, 0.94, 1)
const accent = new vec4(0.835, 0.992, 0.318, 1)

@component
export class GuidedObjectScan extends BaseScriptComponent {
  @input
  pipeMaterial!: Material

  @input
  @allowUndefined
  tripo?: TripoUploadTest

  @input
  previewDemo: boolean = false

  private camera = WorldCameraFinder.getInstance
  private session?: CameraModule.CaptureSession
  private ray?: HitTestSession
  private state: State = "choose"
  private mode: Mode = "turn"
  private photos: CapturedView[] = []
  private current = 0
  private anchor?: vec3
  private front?: vec3
  private target?: vec3
  private sample?: Pose
  private steadySince = 0
  private turnStart = 0
  private yaw = 0
  private targetYaw = 0
  private fromYaw = 0
  private nextAttempt = 0
  private editor = false
  private disposed = false
  private demo = false
  private panelPlaced = false
  private status!: Text
  private progress!: Text
  private pipe!: SceneObject
  private viewfinder!: GuidedScanViewfinder
  private primary!: Control
  private secondary!: Control

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.start())
    this.createEvent("UpdateEvent").bind(() => {
      if (this.pipe) this.tick()
    })
    this.createEvent("OnDestroyEvent").bind(() => {
      this.disposed = true
      this.stopCamera()
      this.stopRay()
    })
  }

  private start(): void {
    if (!this.pipeMaterial) {
      print("[GuidedScan] Pipe material is missing.")
      return
    }
    this.editor = global.deviceInfoSystem.isEditor()
    this.build()
    this.choose()
    print("[GuidedScan] Ready")
    if (this.editor && this.previewDemo) {
      this.demo = true
      this.after(1.0, () => this.begin("turn"))
    }
  }

  private build(): void {
    const root = this.sceneObject
    this.followPanel(this.pose())

    const layout = this.layout(child("Scan layout", root), 36, 12, FlexDirection.Column)
    this.viewfinder = new GuidedScanViewfinder(root, this.pipeMaterial, accent)
    this.pipe = makePipe(this.viewfinder.object, this.pipeMaterial)
    this.pipe.getTransform().setLocalScale(vec3.one().uniformScale(0.056))
    this.setYaw(0)
    this.progress = this.text(this.slot(layout.sceneObject, "View progress", 36, 2), 46, accent)
    this.status = this.text(this.slot(layout.sceneObject, "Scan instructions", 36, 3.5), 42, ink)

    const row = this.layout(this.slot(layout.sceneObject, "Scan actions", 36, 4), 36, 4, FlexDirection.Row)
    this.primary = this.button(row.sceneObject, "Primary action", () => this.pressPrimary())
    this.secondary = this.button(row.sceneObject, "Secondary action", () => this.pressSecondary())
    row.refreshChildren()
    layout.refreshChildren()
  }

  private followPanel(pose: Pose): void {
    const right = pose.forward.cross(vec3.up())
    if (right.length < 0.01) return
    const up = right.normalize().cross(pose.forward)
    const review = this.state === "review" || this.state === "sending" || this.state === "done"
    const target = pose.position.add(pose.forward.uniformScale(80))
      .sub(up.uniformScale(review ? 8 : 21))
    const facing = quat.lookAt(pose.position.sub(target).normalize(), up)
    const transform = this.sceneObject.getTransform()
    const blend = this.panelPlaced ? 1 - Math.exp(-5 * getDeltaTime()) : 1
    const position = transform.getWorldPosition()
    transform.setWorldPosition(position.add(target.sub(position).uniformScale(blend)))
    transform.setWorldRotation(quat.slerp(transform.getWorldRotation(), facing, blend))
    this.panelPlaced = true
  }

  private layout(root: SceneObject, width: number, height: number, direction: FlexDirection): FlexLayout {
    const layout = root.createComponent(FlexLayout.getTypeName()) as FlexLayout
    layout.width = width
    layout.height = height
    layout.direction = direction
    layout.alignItems = FlexAlign.Center
    layout.justifyContent = FlexJustify.Center
    layout.rowGap = 0.6
    layout.columnGap = 4
    return layout
  }

  private slot(parent: SceneObject, name: string, width: number, height: number): SceneObject {
    const item = child(name, parent)
    const flex = item.createComponent(FlexItem.getTypeName()) as FlexItem
    flex.overrideWidth = width
    flex.overrideHeight = height
    flex.flexShrink = 0
    return item
  }

  private text(object: SceneObject, size: number, color: vec4): Text {
    const text = object.createComponent("Component.Text")
    text.size = size
    text.textFill.color = color
    text.horizontalAlignment = HorizontalAlignment.Center
    text.verticalAlignment = VerticalAlignment.Center
    text.horizontalOverflow = HorizontalOverflow.Wrap
    text.verticalOverflow = VerticalOverflow.Shrink
    text.layoutRect = Rect.create(-18, 18, -1.75, 1.75)
    text.renderOrder = 32
    return text
  }

  private button(parent: SceneObject, name: string, onPress: () => void): Control {
    const slot = this.slot(parent, name, 14, 4)
    const object = child(name + " button", slot)
    const button = object.createComponent(Button.getTypeName()) as Button
    button.setVariant({theme: "System3", shape: "Rectangle", style: "Primary"})
    button.size = new vec3(14, 4, 1)
    button.renderOrder = 34
    button.initialize()
    const label = addContentToElement(object, {text: name})
    button.onTriggerUp.add(onPress)
    return {object, label}
  }

  private controls(primary: string, secondary: string): void {
    this.primary.object.enabled = !!primary
    this.primary.label.text = primary
    this.secondary.object.enabled = !!secondary
    this.secondary.label.text = secondary
  }

  private choose(): void {
    this.stopCamera()
    this.stopRay()
    this.state = "choose"
    this.photos = []
    this.current = 0
    this.anchor = undefined
    this.front = undefined
    this.target = undefined
    this.yaw = this.targetYaw = 0
    this.setYaw(0)
    this.progress.text = "Scan an object"
    this.status.text = "Choose how to capture four sides"
    this.controls("Walk around", "Turn object")
  }

  private pressPrimary(): void {
    switch (this.state) {
      case "choose": this.begin("walk"); break
      case "waiting": this.armTurn(); break
      case "review": void this.generate(); break
      case "done": this.choose(); break
    }
  }

  private pressSecondary(): void {
    switch (this.state) {
      case "choose": this.begin("turn"); break
      case "review": this.retakeLast(); break
      case "waiting":
      case "armed": this.choose(); break
    }
  }

  private begin(mode: Mode): void {
    this.mode = mode
    this.showView()
    print("[GuidedScan] Mode " + mode)
    if (mode === "turn" || this.editor) {
      this.armTurn()
      return
    }
    this.state = "anchor"
    this.status.text = "Keep the front centred while Specs locates the object"
    this.controls("", "")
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
          this.stopRay()
          if (!hit) {
            this.choose()
            this.status.text = "Could not locate the object. Aim at its centre and try again."
            return
          }
          this.anchor = hit.position
          this.front = this.horizontal(aim.position.sub(this.anchor)).normalize()
          this.arm("Keep the front centred and hold still")
        })
      }
      this.after(0.35, () => search(0))
    } catch (error) {
      this.choose()
      this.status.text = "Surface tracking is unavailable. Try Turn object."
      print("[GuidedScan] World query failed: " + String(error))
    }
  }

  private armTurn(): void {
    const pose = this.pose()
    this.target = this.mode === "turn" ? pose.position.add(pose.forward.uniformScale(65)) : undefined
    this.arm("Frame the " + VIEW_ORDER[this.current] + " in the cube and hold still")
  }

  private arm(message: string): void {
    this.state = "armed"
    this.sample = undefined
    this.nextAttempt = getTime()
    this.status.text = message
    this.controls("", "Cancel")
  }

  private tick(): void {
    const now = getTime()
    const pose = this.pose()
    this.followPanel(pose)
    if (this.yaw !== this.targetYaw) {
      const t = Math.min(1, (now - this.turnStart) / STEP_SECONDS)
      this.yaw = t === 1 ? this.targetYaw : this.fromYaw + (this.targetYaw - this.fromYaw) * t * t * (3 - 2 * t)
      this.setYaw(this.yaw)
    }
    this.updateViewfinder(pose)
    if (this.state !== "armed" || now < this.nextAttempt || this.yaw !== this.targetYaw) return
    if (!this.editor && !this.aligned(pose)) {
      this.sample = undefined
      return
    }
    const prior = this.sample
    if (!prior || prior.position.distance(pose.position) > 2.5 || prior.forward.dot(pose.forward) < 0.999) {
      this.sample = pose
      this.steadySince = now
    } else if (now - this.steadySince >= STEADY_SECONDS) {
      void this.capture()
    }
  }

  private updateViewfinder(pose: Pose): void {
    if (this.state === "review" || this.state === "sending" || this.state === "done") {
      this.viewfinder.hide()
      return
    }
    const target = (this.mode === "walk" ? this.anchor : this.target)
      ?? pose.position.add(pose.forward.uniformScale(65))
    if (target.sub(pose.position).dot(pose.forward) <= 0) {
      this.viewfinder.hide()
      return
    }
    const turning = this.yaw !== this.targetYaw
    const arc = turning
      ? Math.sin(Math.PI * (this.yaw - this.fromYaw) / (this.targetYaw - this.fromYaw))
        * Math.sign(this.targetYaw - this.fromYaw)
      : 0
    this.pipe.enabled = this.state === "choose" || this.state === "waiting" || turning
    this.viewfinder.show(target, pose.position, arc)
  }

  private aligned(pose: Pose): boolean {
    const target = this.mode === "walk" ? this.anchor : this.target
    if (!target) return false
    const offset = target.sub(pose.position)
    if (offset.length < 15 || offset.normalize().dot(pose.forward) < FRAME_WINDOW) return false
    if (this.mode !== "walk" || !this.front) return true
    const desired = quat.angleAxis(-this.current * Math.PI / 2, vec3.up()).multiplyVec3(this.front)
    return this.horizontal(offset.uniformScale(-1)).normalize().dot(desired) >= FACE_WINDOW
  }

  private async capture(): Promise<void> {
    this.state = "capturing"
    this.status.text = "Taking photo…"
    this.controls("", "")
    const view = VIEW_ORDER[this.current]
    try {
      const photo = this.editor ? this.fixture(view) : await this.still(view)
      if (this.disposed) return
      this.photos[this.current] = photo
      print("[GuidedScan] Captured " + view)
      if (this.current === VIEW_ORDER.length - 1) {
        this.state = "review"
        this.stopCamera()
        this.progress.text = "4 of 4 photos ready"
        this.status.text = "Front · Left · Back · Right"
        this.controls("Generate", "Retake last")
        print("[GuidedScan] Review ready with four views")
        return
      }
      this.current++
      this.rotate(this.current * Math.PI / 2)
      this.showView()
      if (this.mode === "walk") {
        this.arm("Walk to the " + VIEW_ORDER[this.current] + ". Frame it and hold still.")
      } else {
        this.state = "waiting"
        this.status.text = "Turn the object to show its " + VIEW_ORDER[this.current] + "."
        this.controls("I'm ready", "Cancel")
        if (this.demo) this.after(0.65, () => this.armTurn())
      }
    } catch (error) {
      if (this.disposed) return
      this.stopCamera()
      this.arm("Photo missed. Centre the object and hold still to retry.")
      this.nextAttempt = getTime() + 1.25
      print("[GuidedScan] Capture failed: " + String(error))
    }
  }

  private retakeLast(): void {
    this.photos.pop()
    this.showView()
    this.rotate(this.current * Math.PI / 2)
    if (this.mode === "walk") {
      this.arm("Centre the right side and hold still")
    } else {
      this.state = "waiting"
      this.status.text = "Show the right side again"
      this.controls("I'm ready", "Cancel")
    }
  }

  private async generate(): Promise<void> {
    if (this.editor) {
      this.status.text = "Preview uses sample photos. Generate on Specs."
      return
    }
    const tripo = this.tripo ?? this.findTripoReceiver()
    if (!tripo) {
      this.status.text = "The shared Tripo uploader is missing"
      return
    }
    if (!tripo.hasUploadCredentials()) {
      this.status.text = "A collaborator needs to configure Tripo credentials"
      return
    }
    this.state = "sending"
    this.status.text = "Sending four photos to Tripo…"
    this.controls("", "")
    let completed = false
    try {
      completed = await tripo.submitCapturedViews(this.photos.slice())
    } catch (error) {
      print("[GuidedScan] Tripo handoff failed: " + String(error))
    }
    if (this.disposed) return
    this.state = completed ? "done" : "review"
    this.status.text = completed ? "Model ready" : "Tripo did not finish. Try again."
    this.controls(completed ? "New scan" : "Generate", completed ? "" : "Retake last")
  }

  private findTripoReceiver(): TripoUploadTest | undefined {
    const pending: SceneObject[] = []
    for (let i = 0; i < global.scene.getRootObjectsCount(); i++) {
      pending.push(global.scene.getRootObject(i))
    }
    while (pending.length > 0) {
      const object = pending.pop()!
      const receiver = object.getComponent(TripoUploadTest.getTypeName()) as TripoUploadTest | null
      if (receiver?.enabled && object.enabled) return receiver
      for (let i = 0; i < object.getChildrenCount(); i++) pending.push(object.getChild(i))
    }
    return undefined
  }

  private async still(view: ViewName): Promise<CapturedView> {
    if (!this.session) this.openCamera()
    const frame = await this.session!.capture()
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
    const crop = 0.84 * Math.min(stream.width, stream.height)
    config.crop = Rect.create(-crop / stream.width, crop / stream.width, -crop / stream.height, crop / stream.height)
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
    return {position, forward: camera.getForwardPosition(1).sub(position).normalize()}
  }

  private horizontal(vector: vec3): vec3 {
    return new vec3(vector.x, 0, vector.z)
  }

  private showView(): void {
    const view = VIEW_ORDER[this.current]
    this.progress.text = (this.current + 1) + " of 4  ·  " + view[0].toUpperCase() + view.slice(1)
  }

  private rotate(yaw: number): void {
    this.fromYaw = this.yaw
    this.targetYaw = yaw
    this.turnStart = getTime()
    print("[GuidedScan] Rotating guide to " + Math.round(yaw * 180 / Math.PI) + "°")
  }

  private setYaw(yaw: number): void {
    this.pipe.getTransform().setLocalRotation(
      quat.angleAxis(yaw, vec3.up()).multiply(quat.angleAxis(-0.27, new vec3(1, 0, 0))))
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
