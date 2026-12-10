/**
 * TripoUploadTest — first end-to-end Tripo test.
 * Press the "Run Tripo test" button: uploads the 4 test photos to Tripo (multiview → 3D),
 * polls the task, then downloads the GLB and shows it in front of you.
 *
 * Nothing runs on Lens start, so preview refreshes never spend Tripo credits.
 * Paste the Tripo API key into the `apiKey` field in the Inspector. It is saved in the
 * scene, so never push this project to a public repo with the key in it.
 */
import {RectangleButton} from "UIKit.lspkg/Scripts/Components/Button/RectangleButton"
import WorldCameraFinderProvider from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"
import {CapturedView, GenerationJob, GenerationPhase, GenerationStatus, TUNING} from "../Core/BendRealityTypes"
import {TripoProvider} from "./TripoProvider"

const BUTTON_WIDTH = 22
const BUTTON_HEIGHT = 5
const LABEL_Z = 0.65
const RENDER_ORDER = 20

@component
export class TripoUploadTest extends BaseScriptComponent {
  @input
  @hint("Tripo API key (starts with tsk_). Paste it here; it is saved in the scene, so keep the repo private")
  apiKey: string = ""

  @input
  @hint("Tripo API v3 base URL")
  baseUrl: string = "https://openapi.tripo3d.ai/v3"

  @input
  @hint("Tripo model version. Leave empty to use Tripo's default")
  modelVersion: string = "v3.1-20260211"

  @input
  @hint("Ask Tripo for a textured model (off = geometry only)")
  texture: boolean = true

  @input
  @hint("Face limit for the model. 0 = Tripo default")
  faceLimit: number = 0

  @input
  @hint("Front view (required)")
  @allowUndefined
  frontPhoto: Texture

  @input
  @allowUndefined
  leftPhoto: Texture

  @input
  @allowUndefined
  backPhoto: Texture

  @input
  @allowUndefined
  rightPhoto: Texture

  @input
  @hint("Base PBR material used when instantiating the downloaded GLB")
  gltfMaterial: Material

  @input
  @hint("Distance of the test panel in front of the user (cm)")
  distanceCm: number = 80

  @input
  @hint("Sideways offset of the test panel (cm, + = right) so it clears the IK Examples guide panel")
  sideOffsetCm: number = 40

  @input
  @hint("Longest side of the downloaded model (cm)")
  modelSizeCm: number = 30

  @input
  @hint("Slowly turn the downloaded model")
  spin: boolean = true

  private internetModule: InternetModule = require("LensStudio:InternetModule")
  private remoteMedia: RemoteMediaModule = require("LensStudio:RemoteMediaModule")

  private statusText: Text
  private modelRoot: SceneObject
  private loadedModel: SceneObject | null = null
  private running = false

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.build())
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------

  private build(): void {
    this.placeInFrontOfUser()

    const buttonObject = this.createChild(this.sceneObject, "RunTripoTestButton", new vec3(0, -6, 0))
    const button = buttonObject.createComponent(RectangleButton.getTypeName()) as RectangleButton
    button.size = new vec3(BUTTON_WIDTH, BUTTON_HEIGHT, 1)
    button.renderOrder = RENDER_ORDER
    button.initialize()
    this.createText(buttonObject, "Label", "Run Tripo test", new vec3(0, 0, LABEL_Z), 56, BUTTON_WIDTH - 2, BUTTON_HEIGHT)
    button.onTriggerUp.add(() => {
      void this.run()
    })

    this.statusText = this.createText(this.sceneObject, "Status", "", new vec3(0, 1, 0), 60, 36, 8)
    this.modelRoot = this.createChild(this.sceneObject, "TripoModelRoot", new vec3(0, 22, -10))

    this.setStatus(this.readyMessage())
    print("[TripoTest] Ready. " + this.readyMessage())
  }

  private readyMessage(): string {
    const photos = this.collectViews().length
    if (!this.apiKey || this.apiKey.trim().length === 0) {
      return "Add the Tripo API key in the Inspector"
    }
    if (!this.frontPhoto) {
      return "Assign the front photo in the Inspector"
    }
    return `${photos} photo${photos === 1 ? "" : "s"} ready. Press Run Tripo test`
  }

  private setStatus(message: string): void {
    if (this.statusText) {
      this.statusText.text = message
    }
  }

  // ---------------------------------------------------------------------------
  // Test run
  // ---------------------------------------------------------------------------

  public hasUploadCredentials(): boolean {
    const key = this.apiKey?.trim()
    return !!key && !key.startsWith("[")
  }

  public async submitCapturedViews(views: CapturedView[]): Promise<boolean> {
    if (views.length !== 4 || new Set(views.map(({view}) => view)).size !== 4) {
      throw new Error("Four distinct views are required")
    }
    return this.run(views)
  }

  private async run(capturedViews?: CapturedView[]): Promise<boolean> {
    if (this.running) {
      print("[TripoTest] Already running")
      return false
    }
    const message = this.readyMessage()
    if (!this.hasUploadCredentials() || (!capturedViews && !this.frontPhoto)) {
      this.setStatus(message)
      print("[TripoTest] Not started: " + message)
      return false
    }

    this.running = true
    const startedAt = getTime()
    try {
      const provider = new TripoProvider(
        this.internetModule,
        {
          apiKey: this.apiKey,
          baseUrl: this.baseUrl,
          model: this.modelVersion,
          texture: this.texture,
          faceLimit: this.faceLimit,
        },
        (m) => print(m)
      )

      const views = capturedViews ?? this.collectViews()
      this.setStatus(`Uploading ${views.length} photos…`)
      const taskId = await provider.startShape(views)
      print(`[TripoTest] Task created: ${taskId}`)

      const job = await this.pollUntilDone(provider, taskId, startedAt)
      if (job.status !== GenerationStatus.Succeeded || !job.glbUrl) {
        throw new Error(job.error ?? `Task ended with ${job.status} and no model URL`)
      }

      const genSeconds = Math.round(getTime() - startedAt)
      print(`[TripoTest] Model ready after ${genSeconds}s: ${job.glbUrl}`)
      if (job.thumbnailUrl) print(`[TripoTest] Preview image: ${job.thumbnailUrl}`)

      this.setStatus("Downloading model…")
      await this.loadModel(job.glbUrl)
      const total = Math.round(getTime() - startedAt)
      this.setStatus(`Done in ${total}s`)
      print(`[TripoTest] Done in ${total}s`)
      return true
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      this.setStatus("Failed: " + text.substring(0, 80))
      print("[TripoTest] Failed: " + text)
      return false
    } finally {
      this.running = false
    }
  }

  private async pollUntilDone(provider: TripoProvider, taskId: string, startedAt: number): Promise<GenerationJob> {
    const timeoutSeconds = 10 * 60
    let delayMs: number = TUNING.generation.pollMs
    let lastLogged = ""
    while (getTime() - startedAt < timeoutSeconds) {
      await this.wait(delayMs)
      let job: GenerationJob
      try {
        job = await provider.poll(taskId, GenerationPhase.Shape)
      } catch (error) {
        // A failed poll is retried; only the timeout ends the run.
        print("[TripoTest] Poll error (retrying): " + String(error))
        delayMs = TUNING.generation.pollMaxMs
        continue
      }
      const line = `${job.status} ${job.progress}%`
      if (line !== lastLogged) {
        print(`[TripoTest] ${line}`)
        lastLogged = line
      }
      this.setStatus(`Generating… ${job.progress}%`)
      if (
        job.status === GenerationStatus.Succeeded ||
        job.status === GenerationStatus.Failed ||
        job.status === GenerationStatus.Cancelled
      ) {
        return job
      }
      delayMs = Math.min(TUNING.generation.pollMaxMs, delayMs + 500)
    }
    throw new Error(`Timed out after ${timeoutSeconds}s (task ${taskId})`)
  }

  private loadModel(url: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // Tripo download URLs expire within minutes, so load straight away.
      const resource = this.internetModule.makeResourceFromUrl(url)
      this.remoteMedia.loadResourceAsGltfAsset(
        resource,
        (gltf: GltfAsset) => {
          if (this.loadedModel) {
            this.loadedModel.destroy()
            this.loadedModel = null
          }
          const settings = GltfSettings.create()
          settings.convertMetersToCentimeters = true
          gltf.tryInstantiateAsync(
            this.modelRoot,
            this.gltfMaterial,
            (obj: SceneObject) => {
              this.loadedModel = obj
              this.fitModel(obj)
              resolve()
            },
            (err: string) => reject(new Error("GLB instantiate failed: " + err)),
            () => {},
            settings
          )
        },
        (err: string) => reject(new Error("GLB download failed: " + err))
      )
    })
  }

  /** Scale the model so its longest side is modelSizeCm, and centre it on modelRoot. */
  private fitModel(obj: SceneObject): void {
    const visuals: RenderMeshVisual[] = []
    this.collectVisuals(obj, visuals)
    if (visuals.length === 0) {
      print("[TripoTest] Model has no RenderMeshVisual to measure")
      return
    }
    let min = new vec3(Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE)
    let max = new vec3(-Number.MAX_VALUE, -Number.MAX_VALUE, -Number.MAX_VALUE)
    for (const visual of visuals) {
      min = vec3.min(min, visual.worldAabbMin())
      max = vec3.max(max, visual.worldAabbMax())
    }
    const size = max.sub(min)
    const longest = Math.max(size.x, size.y, size.z)
    if (!(longest > 0)) return

    const transform = obj.getTransform()
    const factor = this.modelSizeCm / longest
    transform.setLocalScale(transform.getLocalScale().uniformScale(factor))

    // Re-measure after scaling and move the centre onto modelRoot.
    min = new vec3(Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE)
    max = new vec3(-Number.MAX_VALUE, -Number.MAX_VALUE, -Number.MAX_VALUE)
    for (const visual of visuals) {
      min = vec3.min(min, visual.worldAabbMin())
      max = vec3.max(max, visual.worldAabbMax())
    }
    const centre = min.add(max).uniformScale(0.5)
    const offset = this.modelRoot.getTransform().getWorldPosition().sub(centre)
    transform.setWorldPosition(transform.getWorldPosition().add(offset))
    print(`[TripoTest] Model fitted: ${size.x.toFixed(1)} x ${size.y.toFixed(1)} x ${size.z.toFixed(1)} → ${this.modelSizeCm} cm`)
  }

  private collectVisuals(obj: SceneObject, out: RenderMeshVisual[]): void {
    const visual = obj.getComponent("Component.RenderMeshVisual")
    if (visual) out.push(visual)
    for (let i = 0; i < obj.getChildrenCount(); i++) {
      this.collectVisuals(obj.getChild(i), out)
    }
  }

  private onUpdate(): void {
    if (this.spin && this.modelRoot) {
      const t = this.modelRoot.getTransform()
      t.setLocalRotation(t.getLocalRotation().multiply(quat.angleAxis(getDeltaTime() * 0.4, vec3.up())))
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private collectViews(): CapturedView[] {
    const views: CapturedView[] = []
    if (this.frontPhoto) views.push({view: "front", texture: this.frontPhoto})
    if (this.leftPhoto) views.push({view: "left", texture: this.leftPhoto})
    if (this.backPhoto) views.push({view: "back", texture: this.backPhoto})
    if (this.rightPhoto) views.push({view: "right", texture: this.rightPhoto})
    return views
  }

  private wait(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const event = this.createEvent("DelayedCallbackEvent")
      event.bind(() => resolve())
      event.reset(ms / 1000)
    })
  }

  private placeInFrontOfUser(): void {
    const camera = WorldCameraFinderProvider.getInstance()
    const position = camera.getWorldPosition()
    let forward = camera.getForwardPositionParallelToGround(1).sub(position)
    forward = forward.length > 0.0001 ? forward.normalize() : new vec3(0, 0, -1)
    const right = forward.cross(vec3.up()).normalize()
    const panelPosition = position
      .add(forward.uniformScale(this.distanceCm))
      .add(right.uniformScale(this.sideOffsetCm))
      .add(new vec3(0, -10, 0))
    let toUser = position.sub(panelPosition)
    toUser = new vec3(toUser.x, 0, toUser.z)
    toUser = toUser.length > 0.0001 ? toUser.normalize() : forward.uniformScale(-1)
    const transform = this.getTransform()
    transform.setWorldPosition(panelPosition)
    transform.setWorldRotation(quat.lookAt(toUser, vec3.up()))
  }

  private createChild(parent: SceneObject, name: string, localPosition: vec3): SceneObject {
    const child = global.scene.createSceneObject(name)
    child.setParent(parent)
    child.getTransform().setLocalPosition(localPosition)
    return child
  }

  private createText(
    parent: SceneObject,
    name: string,
    value: string,
    localPosition: vec3,
    size: number,
    width: number,
    height: number
  ): Text {
    const object = this.createChild(parent, name, localPosition)
    const text = object.createComponent("Component.Text")
    text.text = value
    text.size = size
    text.textFill.color = new vec4(1, 1, 1, 1)
    text.horizontalAlignment = HorizontalAlignment.Center
    text.verticalAlignment = VerticalAlignment.Center
    text.horizontalOverflow = HorizontalOverflow.Wrap
    text.verticalOverflow = VerticalOverflow.Shrink
    text.layoutRect = Rect.create(-width / 2, width / 2, -height / 2, height / 2)
    text.depthTest = true
    text.renderOrder = RENDER_ORDER + 1
    return text
  }
}
