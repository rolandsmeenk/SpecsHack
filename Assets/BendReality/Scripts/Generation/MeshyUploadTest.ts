/**
 * MeshyUploadTest — end-to-end Meshy multi-image → 3D test (logic only; the UI is TripoTestPanelUI on the same object).
 * Press "Run Meshy test" on the panel: sends the test photos to Meshy as data URIs, polls the task,
 * then downloads the GLB and shows it above the panel.
 *
 * Nothing runs on Lens start, so preview refreshes never spend Meshy credits.
 * Paste the Meshy API key (msy_…) into `meshyApiKey` in the Inspector. It is saved in the scene,
 * so never push this project to a public repo with the key in it.
 * "Use Meshy test key" runs against Meshy's free public test mode, which returns a sample model
 * (not your photos): use it to check the pipeline without spending credits.
 *
 * Same public surface as TripoUploadTest (hasUploadCredentials, submitCapturedViews), so the guided
 * scan can hand its photos to this component instead.
 */
import {CapturedView, GenerationJob, GenerationPhase, GenerationStatus, TUNING} from "../Core/BendRealityTypes"
import {TripoTestPanelUI} from "../UI/TripoTestPanelUI"
import {MESHY_TEST_MODE_KEY, MeshyProvider} from "./MeshyProvider"

const TAG = "[MeshyTest]"

/** Signed URLs grant access to the file, so only the path goes in the log. */
function stripQuery(url: string): string {
  const i = url.indexOf("?")
  return i >= 0 ? url.substring(0, i) : url
}

@component
export class MeshyUploadTest extends BaseScriptComponent {
  @input
  @hint("Meshy API key (starts with msy_). Saved in the scene, so keep the repo private")
  meshyApiKey: string = ""

  @input
  @hint("Use Meshy's free public test key instead: returns a sample model, not your photos")
  useMeshyTestKey: boolean = false

  @input
  @hint("Meshy API version: v1 or v2")
  apiVersion: string = "v1"

  @input
  @hint("Meshy model, e.g. meshy-6 or latest. Leave empty for Meshy's default")
  aiModel: string = ""

  @input
  @hint("Ask Meshy for a textured model (off = geometry only)")
  texture: boolean = true

  @input
  @hint("Target polycount (remeshes the model, keeps the GLB small enough for Specs). 0 = Meshy default (much larger file)")
  targetPolycount: number = 30000

  @input
  @hint("Finished Meshy task id to download instead of generating (no credits). Leave empty to generate a new model")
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
    this.panel.setTitle("Meshy multi-image → 3D test")
    this.panel.setRunLabel("Run Meshy test")
    this.panel.onRunPressed.add(() => {
      void this.run()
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
      return "Press Run Meshy test to download the finished Meshy task (no credits)"
    }
    if (!this.frontPhoto) {
      return "Assign the front photo in the Inspector"
    }
    const photos = this.collectViews().length
    const mode = this.useMeshyTestKey ? " (test mode: sample model)" : ""
    return `${photos} photo${photos === 1 ? "" : "s"} ready${mode}. Press Run Meshy test`
  }

  private setStatus(message: string): void {
    if (this.panel) this.panel.setStatus(message)
  }

  /** Task to download instead of generating: the Inspector id, else a task whose download failed. */
  private reuseTaskTarget(): string {
    const fromInspector = this.reuseTaskId ? this.reuseTaskId.trim() : ""
    return fromInspector.length > 0 ? fromInspector : this.pendingDownloadTaskId
  }

  private activeKey(): string {
    if (this.useMeshyTestKey) return MESHY_TEST_MODE_KEY
    return this.meshyApiKey ? this.meshyApiKey.trim() : ""
  }

  // ---------------------------------------------------------------------------
  // Test run
  // ---------------------------------------------------------------------------

  /** True when a Meshy key (or the test-mode key) is set. */
  public hasUploadCredentials(): boolean {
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
      const provider = new MeshyProvider(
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
      if (reuse) {
        taskId = reuse
        this.setStatus("Fetching the finished Meshy task…")
        print(`${TAG} Re-using task ${taskId} (download only, no credits)`)
      } else {
        const views = capturedViews ?? this.collectViews()
        this.setStatus(`Sending ${views.length} photos to Meshy…`)
        taskId = await provider.startShape(views)
        print(`${TAG} Task created: ${taskId}`)
      }

      const job = await this.pollUntilDone(provider, taskId, startedAt)
      if (job.status !== GenerationStatus.Succeeded || !job.glbUrl) {
        throw new Error(job.error ?? `Task ended with ${job.status} and no model URL`)
      }
      finishedTaskId = taskId

      const genSeconds = Math.round(getTime() - startedAt)
      print(`${TAG} Model ready after ${genSeconds}s: ${stripQuery(job.glbUrl)}`)
      if (job.thumbnailUrl) print(`${TAG} Preview image: ${stripQuery(job.thumbnailUrl)}`)

      await this.downloadWithRetry(provider, taskId, job.glbUrl)
      this.pendingDownloadTaskId = ""
      const total = Math.round(getTime() - startedAt)
      this.setStatus(`Done in ${total}s`)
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

  private async pollUntilDone(provider: MeshyProvider, taskId: string, startedAt: number): Promise<GenerationJob> {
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
        print(`${TAG} Poll error (retrying): ${String(error)}`)
        delayMs = TUNING.generation.pollMaxMs
        continue
      }
      const line = `${job.status} ${job.progress}%`
      if (line !== lastLogged) {
        print(`${TAG} ${line}`)
        lastLogged = line
      }
      this.setStatus(job.status === GenerationStatus.Pending ? "Queued at Meshy…" : `Generating… ${job.progress}%`)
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

  /** Check the file, load it, and on failure retry once with a freshly signed URL from Meshy. */
  private async downloadWithRetry(provider: MeshyProvider, taskId: string, firstUrl: string): Promise<void> {
    let url = firstUrl
    const attempts = 2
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
          const fresh = await provider.poll(taskId, GenerationPhase.Shape)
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
