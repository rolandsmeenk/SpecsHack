/**
 * MeshyUploadTest — end-to-end photos → 3D test (logic only; the UI is TripoTestPanelUI on the same object).
 * Press Shape + skin on the panel: sends the 4 test photos, waits for the model, downloads the GLB and shows it above
 * the panel. Skin only (Snap Cloud) retextures the last shape with `skinPhoto` instead: 10 credits, no new shape.
 *
 * Default: **Snap Cloud** (`useSnapCloud`). Photos go to our `meshy` edge function, which holds the Meshy key, and
 * the GLB comes back from our `models` bucket. If `skinPhoto` is set, it's sent straight after the shape starts:
 * the untextured shape shows first, then the skinned model replaces it.
 * Off: calls Meshy directly. Only use that with "Use Meshy test key" (free sample model). A real key pasted into
 * `meshyApiKey` is saved in Scene.scene, and this repo is public, so never commit it.
 *
 * Nothing runs on Lens start, so preview refreshes never spend Meshy credits.
 * Same public surface as TripoUploadTest (hasUploadCredentials, submitCapturedViews), so the guided
 * scan can hand its photos to this component instead.
 */
import {
  CapturedView,
  GenerationJob,
  GenerationPhase,
  GenerationStatus,
  IGenerationProvider,
  TUNING,
} from "../Core/BendRealityTypes"
import {TripoTestPanelUI} from "../UI/TripoTestPanelUI"
import {MESHY_TEST_MODE_KEY, MeshyProvider} from "./MeshyProvider"
import {SnapCloudProvider} from "./SnapCloudProvider"

const TAG = "[MeshyTest]"
/** Persistent storage key: the last Snap Cloud generation whose shape this Lens showed (what Skin only reskins). */
const LAST_SHAPE_KEY = "br.meshyTest.lastShapeGenerationId"

/** Signed URLs grant access to the file, so only the path goes in the log. */
function stripQuery(url: string): string {
  const i = url.indexOf("?")
  return i >= 0 ? url.substring(0, i) : url
}

@component
export class MeshyUploadTest extends BaseScriptComponent {
  @input
  @hint("Generate through our Snap Cloud function (holds the Meshy key; settings are server-side). Off = call Meshy directly with the fields below (tests only)")
  useSnapCloud: boolean = true

  @input
  @hint("Direct mode only. Meshy API key (msy_…). Saved in Scene.scene and the repo is PUBLIC: never commit a real key")
  meshyApiKey: string = ""

  @input
  @hint("Direct mode only. Meshy's free public test key: returns a sample model, not your photos")
  useMeshyTestKey: boolean = false

  @input
  @hint("Direct mode only. Meshy API version: v1 or v2")
  apiVersion: string = "v1"

  @input
  @hint("Direct mode only. Meshy model, e.g. meshy-6 or latest. Leave empty for Meshy's default")
  aiModel: string = ""

  @input
  @hint("Direct mode only. Ask Meshy for a textured model (off = geometry only)")
  texture: boolean = true

  @input
  @hint("Direct mode only. Target polycount (remeshes the model). 0 = Meshy default (much larger file)")
  targetPolycount: number = 30000

  @input
  @hint("Direct mode only. Finished Meshy task id to download instead of generating (no credits)")
  reuseTaskId: string = ""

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
  @hint("Snap Cloud only. Skin photo (e.g. Textures/TestPhotos/brick.png): retextures the shape once it's ready. Leave empty for shape only")
  @allowUndefined
  skinPhoto: Texture

  @input
  @hint("Skin only button: generation id whose shape to reskin. Empty = the last shape this Lens made (remembered between sessions)")
  reskinGenerationId: string = ""

  @input
  @hint("Base PBR material used when instantiating the downloaded GLB")
  gltfMaterial: Material

  @input
  @hint("Longest side of the downloaded model (cm)")
  modelSizeCm: number = 30

  @input
  @hint("Slowly turn the downloaded model")
  spin: boolean = true

  private internetModule: InternetModule = require("LensStudio:InternetModule")
  private remoteMedia: RemoteMediaModule = require("LensStudio:RemoteMediaModule")

  private panel: TripoTestPanelUI | null = null
  private loadedModel: SceneObject | null = null
  private running = false
  /** A finished task whose download failed: the next Run press retries the download only. */
  private pendingDownloadTaskId = ""
  /** Snap Cloud generation whose shape was shown last: what Skin only reskins by default. Kept between sessions. */
  private lastShapeGenerationId = ""

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.start())
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
  }

  private start(): void {
    this.panel = this.sceneObject.getComponent(TripoTestPanelUI.getTypeName()) as TripoTestPanelUI | null
    if (!this.panel) {
      print(`${TAG} No TripoTestPanelUI on this object; add the TripoTestPanel prefab`)
      return
    }
    this.panel.setTitle(this.useSnapCloud ? "Photos → 3D via Snap Cloud" : "Meshy multi-image → 3D test (direct)")
    this.panel.setRunLabel("Shape + skin")
    this.panel.onRunPressed.add(() => {
      void this.run()
    })
    this.panel.setSkinLabel("Skin only")
    this.panel.onSkinPressed.add(() => {
      void this.runSkinOnly()
    })
    this.panel.setPhotos(this.photosLine())
    this.setStatus(this.readyMessage())
    print(`${TAG} Ready. ${this.readyMessage()}`)
  }

  // ---------------------------------------------------------------------------
  // Status
  // ---------------------------------------------------------------------------

  private photosLine(): string {
    const mark = (t: Texture | undefined) => (t ? "✓" : "–")
    return `Photos  front ${mark(this.frontPhoto)}   left ${mark(this.leftPhoto)}   back ${mark(this.backPhoto)}   right ${mark(this.rightPhoto)}`
  }

  private readyMessage(): string {
    if (!this.hasUploadCredentials()) {
      return "Add the Meshy API key in the Inspector (or turn on Use Meshy test key)"
    }
    if (this.reuseTaskTarget()) {
      return "Press Shape + skin to download the finished Meshy task (no credits)"
    }
    if (!this.frontPhoto) {
      return "Assign the front photo in the Inspector"
    }
    const photos = this.collectViews().length
    let mode: string
    if (this.useSnapCloud) mode = this.skinPhoto ? " + skin, via Snap Cloud" : " via Snap Cloud (shape only)"
    else mode = this.useMeshyTestKey ? " (direct, test mode: sample model)" : " (direct to Meshy)"
    const skinOnly = this.useSnapCloud && this.skinPhoto ? " Skin only reskins the last shape" : ""
    return `${photos} photo${photos === 1 ? "" : "s"} ready${mode}. Press Shape + skin.${skinOnly}`
  }

  private setStatus(message: string): void {
    if (this.panel) this.panel.setStatus(message)
  }

  /**
   * Task to download instead of generating: the Inspector id (direct mode only, as it's a Meshy task id), else a
   * task or generation whose download failed.
   */
  private reuseTaskTarget(): string {
    const fromInspector = !this.useSnapCloud && this.reuseTaskId ? this.reuseTaskId.trim() : ""
    return fromInspector.length > 0 ? fromInspector : this.pendingDownloadTaskId
  }

  private activeKey(): string {
    if (this.useMeshyTestKey) return MESHY_TEST_MODE_KEY
    return this.meshyApiKey ? this.meshyApiKey.trim() : ""
  }

  // ---------------------------------------------------------------------------
  // Test run
  // ---------------------------------------------------------------------------

  /** True in Snap Cloud mode (the key lives there), or when a Meshy key (or the test-mode key) is set. */
  public hasUploadCredentials(): boolean {
    if (this.useSnapCloud) return true
    const key = this.activeKey()
    return key.length > 0 && !key.startsWith("[")
  }

  /** Send 4 captured views (e.g. from GuidedObjectScan) instead of the Inspector photos. */
  public async submitCapturedViews(views: CapturedView[]): Promise<boolean> {
    if (views.length !== 4 || new Set(views.map(({view}) => view)).size !== 4) {
      throw new Error("Four distinct views are required")
    }
    return this.run(views)
  }

  private async run(capturedViews?: CapturedView[]): Promise<boolean> {
    if (this.running) {
      print(`${TAG} Already running`)
      return false
    }
    const message = this.readyMessage()
    // Photos handed over by the guided scan always generate; the Run button may re-download instead.
    const reuse = capturedViews ? "" : this.reuseTaskTarget()
    if (!this.hasUploadCredentials() || (!reuse && !capturedViews && !this.frontPhoto)) {
      this.setStatus(message)
      print(`${TAG} Not started: ${message}`)
      return false
    }

    this.running = true
    this.panel?.setBusy(true)
    const startedAt = getTime()
    let finishedTaskId = ""
    try {
      const provider: IGenerationProvider = this.useSnapCloud
        ? new SnapCloudProvider(this.internetModule, (m) => print(m))
        : new MeshyProvider(
            this.internetModule,
            {
              apiKey: this.activeKey(),
              apiVersion: this.apiVersion,
              aiModel: this.aiModel,
              texture: this.texture,
              targetPolycount: this.targetPolycount,
            },
            (m) => print(m)
          )

      let taskId: string
      let skinSent = false
      if (reuse) {
        taskId = reuse
        this.setStatus("Fetching the finished model…")
        print(`${TAG} Re-using ${taskId} (download only, no credits)`)
      } else {
        const views = capturedViews ?? this.collectViews()
        this.setStatus(`Sending ${views.length} photos to ${this.useSnapCloud ? "Snap Cloud" : "Meshy"}…`)
        taskId = await provider.startShape(views)
        print(`${TAG} ${this.useSnapCloud ? "Generation" : "Task"} created: ${taskId}`)
        if (this.useSnapCloud && this.skinPhoto) {
          // Sent now, while the shape generates: Snap Cloud starts the retexture the moment the shape is ready.
          this.setStatus("Sending the skin photo…")
          await provider.startSkin(taskId, {texture: this.skinPhoto})
          skinSent = true
        }
      }

      const job = await this.pollUntilDone(provider, taskId, startedAt, GenerationPhase.Shape)
      if (job.status !== GenerationStatus.Succeeded || !job.glbUrl) {
        throw new Error(job.error ?? `Task ended with ${job.status} and no model URL`)
      }
      finishedTaskId = taskId

      const genSeconds = Math.round(getTime() - startedAt)
      print(`${TAG} Model ready after ${genSeconds}s: ${stripQuery(job.glbUrl)}`)
      if (job.thumbnailUrl) print(`${TAG} Preview image: ${stripQuery(job.thumbnailUrl)}`)

      await this.downloadWithRetry(provider, taskId, job.glbUrl, GenerationPhase.Shape)
      this.pendingDownloadTaskId = ""
      const shapeSeconds = Math.round(getTime() - startedAt)
      print(`${TAG} Shape shown after ${shapeSeconds}s`)
      if (this.useSnapCloud) this.rememberShape(taskId)

      if (skinSent) {
        // The shape is on screen; a failed skin leaves it there rather than failing the whole run.
        try {
          this.setStatus(`Shape shown (${shapeSeconds}s). Applying the skin…`)
          const skinJob = await this.pollUntilDone(provider, taskId, startedAt, GenerationPhase.Skin)
          if (skinJob.status !== GenerationStatus.Succeeded || !skinJob.glbUrl) {
            throw new Error(skinJob.error ?? `Skin ended with ${skinJob.status} and no model URL`)
          }
          print(`${TAG} Skin ready after ${Math.round(getTime() - startedAt)}s: ${stripQuery(skinJob.glbUrl)}`)
          await this.downloadWithRetry(provider, taskId, skinJob.glbUrl, GenerationPhase.Skin)
        } catch (skinError) {
          const text = skinError instanceof Error ? skinError.message : String(skinError)
          this.setStatus(`Shape shown; skin failed: ${text.substring(0, 70)}`)
          print(`${TAG} Skin failed (shape still shown): ${text}`)
          return true
        }
      }

      const total = Math.round(getTime() - startedAt)
      this.setStatus(skinSent ? `Done in ${total}s (shape at ${shapeSeconds}s)` : `Done in ${total}s`)
      print(`${TAG} Done in ${total}s`)
      return true
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      if (finishedTaskId) {
        // The model exists at Meshy: let the next Run press retry only the download.
        this.pendingDownloadTaskId = finishedTaskId
        this.setStatus("Download failed: " + text.substring(0, 70) + ". Press Run to retry the download (no credits)")
        print(`${TAG} Download failed for task ${finishedTaskId}: ${text}`)
      } else {
        this.setStatus("Failed: " + text.substring(0, 90))
        print(`${TAG} Failed: ${text}`)
      }
      return false
    } finally {
      this.running = false
      this.panel?.setBusy(false)
    }
  }

  /**
   * Skin only (Snap Cloud): retexture a shape that's already stored with skinPhoto, skipping the shape generation.
   * 10 credits and ~15–20 s instead of 30 credits. Shape: reskinGenerationId, else the last one this Lens showed
   * (kept in persistent storage, so it survives a restart).
   */
  private async runSkinOnly(): Promise<boolean> {
    if (this.running) {
      print(`${TAG} Already running`)
      return false
    }
    if (!this.useSnapCloud || !this.skinPhoto) {
      const message = !this.useSnapCloud ? "Skin only needs Use Snap Cloud" : "Assign Skin Photo in the Inspector first"
      this.setStatus(message)
      print(`${TAG} Skin only not started: ${message}`)
      return false
    }
    const fromInspector = this.reskinGenerationId ? this.reskinGenerationId.trim() : ""
    const from = fromInspector.length > 0 ? fromInspector : this.rememberedShape()
    if (from.length === 0) {
      const message = "No shape to reskin yet: press Shape + skin once, or set Reskin Generation Id"
      this.setStatus(message)
      print(`${TAG} Skin only not started: ${message}`)
      return false
    }

    this.running = true
    this.panel?.setBusy(true)
    const startedAt = getTime()
    try {
      const provider = new SnapCloudProvider(this.internetModule, (m) => print(m))
      this.setStatus("Sending the skin photo…")
      const generationId = await provider.startReskin({texture: this.skinPhoto}, from)
      print(`${TAG} Skin only: generation ${generationId}, shape from ${from}`)

      const job = await this.pollUntilDone(provider, generationId, startedAt, GenerationPhase.Skin)
      if (job.status !== GenerationStatus.Succeeded || !job.glbUrl) {
        throw new Error(job.error ?? `Skin ended with ${job.status} and no model URL`)
      }
      print(`${TAG} Skin ready after ${Math.round(getTime() - startedAt)}s: ${stripQuery(job.glbUrl)}`)
      await this.downloadWithRetry(provider, generationId, job.glbUrl, GenerationPhase.Skin)

      const total = Math.round(getTime() - startedAt)
      this.setStatus(`Skin only done in ${total}s`)
      print(`${TAG} Skin only done in ${total}s`)
      return true
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      this.setStatus("Skin only failed: " + text.substring(0, 80))
      print(`${TAG} Skin only failed: ${text}`)
      return false
    } finally {
      this.running = false
      this.panel?.setBusy(false)
    }
  }

  private rememberShape(generationId: string): void {
    this.lastShapeGenerationId = generationId
    try {
      global.persistentStorageSystem.store.putString(LAST_SHAPE_KEY, generationId)
    } catch (error) {
      print(`${TAG} Could not save the last shape id: ${String(error)}`)
    }
  }

  private rememberedShape(): string {
    if (this.lastShapeGenerationId.length > 0) return this.lastShapeGenerationId
    try {
      const store = global.persistentStorageSystem.store
      this.lastShapeGenerationId = store.has(LAST_SHAPE_KEY) ? store.getString(LAST_SHAPE_KEY) : ""
    } catch (error) {
      print(`${TAG} Could not read the last shape id: ${String(error)}`)
    }
    return this.lastShapeGenerationId
  }

  private async pollUntilDone(
    provider: IGenerationProvider,
    taskId: string,
    startedAt: number,
    phase: GenerationPhase
  ): Promise<GenerationJob> {
    const timeoutSeconds = 10 * 60
    let delayMs: number = TUNING.generation.pollMs
    let lastLogged = ""
    while (getTime() - startedAt < timeoutSeconds) {
      await this.wait(delayMs)
      let job: GenerationJob
      try {
        job = await provider.poll(taskId, phase)
      } catch (error) {
        // A failed poll is retried; only the timeout ends the run.
        print(`${TAG} Poll error (retrying): ${String(error)}`)
        delayMs = TUNING.generation.pollMaxMs
        continue
      }
      const line = `${phase} ${job.status} ${job.progress}%`
      if (line !== lastLogged) {
        print(`${TAG} ${line}`)
        lastLogged = line
      }
      if (phase === GenerationPhase.Skin) {
        this.setStatus(job.status === GenerationStatus.Pending ? "Skin waiting for the shape…" : `Applying the skin… ${job.progress}%`)
      } else {
        this.setStatus(job.status === GenerationStatus.Pending ? "Queued at Meshy…" : `Generating the shape… ${job.progress}%`)
      }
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

  /**
   * Check the file, load it, and on failure retry with a fresh URL from the provider. Downloads on Specs sometimes
   * need a few attempts. Loading replaces the previous model, so the skinned GLB swaps in for the shape.
   */
  private async downloadWithRetry(
    provider: IGenerationProvider,
    taskId: string,
    firstUrl: string,
    phase: GenerationPhase
  ): Promise<void> {
    let url = firstUrl
    const attempts = 3
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const info = await this.probeFile(url)
      print(`${TAG} Model file (attempt ${attempt}): ${info}`)
      this.setStatus(`Downloading model… ${info}`)
      try {
        await this.loadModel(url)
        return
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        print(`${TAG} Download attempt ${attempt} failed: ${text} [${info}]`)
        if (attempt === attempts) throw new Error(`${text} [${info}]`)
        await this.wait(1000)
        try {
          const fresh = await provider.poll(taskId, phase)
          if (fresh.glbUrl) url = fresh.glbUrl
        } catch (pollError) {
          print(`${TAG} Could not refresh the model URL: ${String(pollError)}`)
        }
      }
    }
  }

  /**
   * Fetch the first bytes of the model file to report HTTP status, total size, type and GLB magic.
   * Never throws: the result is only for the log and the status line.
   */
  private async probeFile(url: string): Promise<string> {
    try {
      const response = await this.internetModule.fetch(
        new Request(url, {method: "GET", headers: {Range: "bytes=0-15"}})
      )
      const type = response.headers.get("Content-Type") ?? "?"
      const range = response.headers.get("Content-Range") ?? ""
      const length = response.headers.get("Content-Length") ?? ""
      const totalText = range.indexOf("/") >= 0 ? range.substring(range.indexOf("/") + 1) : length
      const total = Number(totalText)
      const size = total > 0 ? `${(total / (1024 * 1024)).toFixed(1)} MB` : "size ?"
      let magic = ""
      if (response.status === 206) {
        const bytes = await response.bytes()
        magic = bytes.length >= 4 ? String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) : ""
      }
      return `HTTP ${response.status}, ${size}, ${type}${magic ? ", " + magic : ""}`
    } catch (error) {
      return `probe failed: ${String(error)}`
    }
  }

  private loadModel(url: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const parent = this.panel ? this.panel.modelParent : null
      if (!parent) {
        reject(new Error("Panel has no model spot"))
        return
      }
      // Meshy asset URLs are signed and expire, so load straight away.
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
            parent,
            this.gltfMaterial,
            (obj: SceneObject) => {
              this.loadedModel = obj
              this.fitModel(obj, parent)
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

  /** Scale the model so its longest side is modelSizeCm, and centre it on the model spot. */
  private fitModel(obj: SceneObject, spot: SceneObject): void {
    const visuals: RenderMeshVisual[] = []
    this.collectVisuals(obj, visuals)
    if (visuals.length === 0) {
      print(`${TAG} Model has no RenderMeshVisual to measure`)
      return
    }
    const size = this.measure(visuals)
    const longest = Math.max(size.max.x - size.min.x, size.max.y - size.min.y, size.max.z - size.min.z)
    if (!(longest > 0)) return

    const transform = obj.getTransform()
    transform.setLocalScale(transform.getLocalScale().uniformScale(this.modelSizeCm / longest))

    // Re-measure after scaling and move the centre onto the spot.
    const scaled = this.measure(visuals)
    const centre = scaled.min.add(scaled.max).uniformScale(0.5)
    const offset = spot.getTransform().getWorldPosition().sub(centre)
    transform.setWorldPosition(transform.getWorldPosition().add(offset))
    print(`${TAG} Model fitted: longest side ${longest.toFixed(1)} cm → ${this.modelSizeCm} cm`)
  }

  private measure(visuals: RenderMeshVisual[]): {min: vec3; max: vec3} {
    let min = new vec3(Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE)
    let max = new vec3(-Number.MAX_VALUE, -Number.MAX_VALUE, -Number.MAX_VALUE)
    for (const visual of visuals) {
      min = vec3.min(min, visual.worldAabbMin())
      max = vec3.max(max, visual.worldAabbMax())
    }
    return {min, max}
  }

  private collectVisuals(obj: SceneObject, out: RenderMeshVisual[]): void {
    const visual = obj.getComponent("Component.RenderMeshVisual")
    if (visual) out.push(visual)
    for (let i = 0; i < obj.getChildrenCount(); i++) {
      this.collectVisuals(obj.getChild(i), out)
    }
  }

  private onUpdate(): void {
    if (this.spin && this.loadedModel && this.panel) {
      const t = this.panel.modelParent.getTransform()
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
}
