/**
 * MeshyUploadTest — end-to-end photos → 3D test (logic only; the UI is TripoTestPanelUI on the same object).
 * Press Shape + skin on the panel: sends the 4 test photos, waits for the model, downloads the GLB and shows it above
 * the panel. Skin only puts the photo skin (`skinPhoto`, triplanar) on a stored shape instead: free, no new shape.
 * With `aiSkinUpgrade` it becomes AI skin only: Meshy retextures the stored shape (10 credits).
 *
 * Default: **Snap Cloud** (`useSnapCloud`). Photos go to our `meshy` edge function, which holds the Meshy key, and
 * the GLB comes back from our `models` bucket. If `skinPhoto` is set, the shape shows with the photo skin the moment it
 * loads (SkinPreview + Materials/TriplanarSkinPreview: free, instant). Meshy's AI reskin is an optional upgrade
 * (`aiSkinUpgrade`): the photo is then also sent straight after the shape starts, and the AI-skinned model replaces
 * the shape when it's ready. `reuseGenerationId` downloads a stored generation's shape instead (no credits).
 * Off: calls Meshy directly. Only use that with "Use Meshy test key" (free sample model). A real key pasted into
 * `meshyApiKey` is saved in Scene.scene, and this repo is public, so never commit it.
 *
 * Nothing runs on Lens start, so preview refreshes never spend Meshy credits.
 * The guided scan (GuidedObjectScan → Generate) hands its four photos here through submitCapturedViews: the same run
 * as Shape + skin, so the model shows on this panel wearing skinPhoto. Same surface as TripoUploadTest.
 */
import {
  CapturedView,
  GenerationJob,
  GenerationPhase,
  GenerationStatus,
  IGenerationProvider,
  TUNING,
} from "../Core/BendRealityTypes"
import {applyPreviewSkin} from "../Download/SkinPreview"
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
  @hint("Skin photo (e.g. Textures/TestPhotos/brick.png): shown on the shape the moment it loads (photo skin). Leave empty for shape only")
  @allowUndefined
  skinPhoto: Texture

  @input
  @hint("Photo skin material: Materials/TriplanarSkinPreview. Empty = no photo skin (untextured shape)")
  @allowUndefined
  skinPreviewMaterial: Material

  @input
  @hint("Photo skin: how many times the photo repeats across the model's longest side")
  skinTiling: number = 2

  @input
  @hint("Snap Cloud only. Optional upgrade: also send Skin Photo to Meshy's retexture (10 credits, 15–97 s); the AI-skinned model replaces the photo skin when it's ready. Also turns Skin only into AI skin only (Meshy, 10 credits)")
  aiSkinUpgrade: boolean = false

  @input
  @hint("Snap Cloud only. Stored generation id to download instead of generating (no credits): shows its shape with the photo skin")
  reuseGenerationId: string = ""

  @input
  @hint("Skin only button: generation id whose shape to skin. Empty = Reuse Generation Id, else the shape on screen, else the last shape this Lens made (remembered between sessions)")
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
  /** Which task or generation the model on screen came from, and which phase (shape or AI skin). */
  private loadedTaskId = ""
  private loadedPhase: GenerationPhase | null = null
  /** The model on screen is the shape wearing the photo skin (not the bare shape or the AI skin). */
  private photoSkinShown = false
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
    this.panel.setSkinLabel(this.wantsAiSkin() ? "AI skin only" : "Skin only")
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
    let skinOnly = ""
    if (this.skinPhoto) skinOnly = this.wantsAiSkin() ? " AI skin only: Meshy reskin (10 credits)" : " Skin only: photo skin (free)"
    if (this.reuseTaskTarget()) {
      return `Press Shape + skin to download the finished model${this.skinSummary()} (no credits).${skinOnly}`
    }
    if (!this.frontPhoto) {
      return "Assign the front photo in the Inspector"
    }
    const photos = this.collectViews().length
    let mode: string
    if (this.useSnapCloud) mode = " via Snap Cloud"
    else mode = this.useMeshyTestKey ? " (direct, test mode: sample model)" : " (direct to Meshy)"
    return `${photos} photo${photos === 1 ? "" : "s"} ready${mode}${this.skinSummary()}. Press Shape + skin.${skinOnly}`
  }

  /** What the skin will be: the photo skin (instant), plus Meshy's AI skin if the upgrade is on. */
  private skinSummary(): string {
    if (!this.skinPhoto) return " (shape only)"
    const photo = this.skinPreviewMaterial ? " + photo skin" : ""
    const ai = this.wantsAiSkin() ? " + AI skin" : ""
    return photo || ai ? photo + ai : " (no skin: set Skin Preview Material)"
  }

  private wantsAiSkin(): boolean {
    return this.useSnapCloud && this.aiSkinUpgrade && !!this.skinPhoto
  }

  private setStatus(message: string): void {
    if (this.panel) this.panel.setStatus(message)
  }

  /**
   * Task to download instead of generating: the Inspector id for the current mode (a Snap Cloud generation id, or a
   * Meshy task id in direct mode), else a task or generation whose download failed.
   */
  private reuseTaskTarget(): string {
    const id = this.useSnapCloud ? this.reuseGenerationId : this.reuseTaskId
    const fromInspector = id ? id.trim() : ""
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

  /**
   * The guided scan's hand-off: its 4 views instead of the Inspector photos. Runs like Shape + skin, so the shape
   * shows here with the photo skin (skinPhoto), and the AI skin follows if aiSkinUpgrade is on.
   * `sample`: Preview's bundled photos, not a real scan. They never spend credits: Reuse Generation Id's stored shape
   * is shown instead, and nothing happens without one.
   */
  public async submitCapturedViews(views: CapturedView[], sample = false): Promise<boolean> {
    if (views.length !== 4 || new Set(views.map(({view}) => view)).size !== 4) {
      throw new Error("Four distinct views are required")
    }
    if (!sample) {
      print(`${TAG} Guided scan: 4 photos handed over`)
      return this.run(views)
    }
    const stored = this.useSnapCloud && this.reuseGenerationId ? this.reuseGenerationId.trim() : ""
    if (stored.length === 0) {
      const message = "Scan from Preview (sample photos): set Reuse Generation Id to show a stored shape (no credits), or scan on Specs"
      this.setStatus(message)
      print(`${TAG} Guided scan not generated: ${message}`)
      return false
    }
    print(`${TAG} Guided scan from Preview (sample photos): showing stored generation ${stored} instead (no credits)`)
    return this.run()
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
        if (this.wantsAiSkin()) {
          // Sent now, while the shape generates: Snap Cloud starts the retexture the moment the shape is ready.
          this.setStatus("Sending the skin photo for the AI skin…")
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
      const shown = this.photoSkinShown ? "Shape + photo skin" : "Shape"
      print(`${TAG} ${shown} shown after ${shapeSeconds}s`)
      if (this.useSnapCloud) this.rememberShape(taskId)

      if (skinSent) {
        // The shape is on screen; a failed AI skin leaves it there rather than failing the whole run.
        try {
          this.setStatus(`${shown} shown (${shapeSeconds}s). Applying the AI skin…`)
          const skinJob = await this.pollUntilDone(provider, taskId, startedAt, GenerationPhase.Skin)
          if (skinJob.status !== GenerationStatus.Succeeded || !skinJob.glbUrl) {
            throw new Error(skinJob.error ?? `Skin ended with ${skinJob.status} and no model URL`)
          }
          print(`${TAG} Skin ready after ${Math.round(getTime() - startedAt)}s: ${stripQuery(skinJob.glbUrl)}`)
          await this.downloadWithRetry(provider, taskId, skinJob.glbUrl, GenerationPhase.Skin)
        } catch (skinError) {
          const text = skinError instanceof Error ? skinError.message : String(skinError)
          this.setStatus(`${shown} shown; AI skin failed: ${text.substring(0, 60)}`)
          print(`${TAG} AI skin failed (${shown.toLowerCase()} still shown): ${text}`)
          return true
        }
      }

      const total = Math.round(getTime() - startedAt)
      if (skinSent) this.setStatus(`Done in ${total}s (${shown.toLowerCase()} at ${shapeSeconds}s, then AI skin)`)
      else this.setStatus(`Done in ${total}s: ${shown.toLowerCase()}`)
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
   * Skin only: put skinPhoto on a shape without generating a new one.
   * Default: the photo skin (triplanar, free): see runPhotoSkinOnly. With aiSkinUpgrade: Meshy's retexture instead
   * (10 credits): see runAiSkinOnly.
   */
  private async runSkinOnly(): Promise<boolean> {
    if (this.running) {
      print(`${TAG} Already running`)
      return false
    }
    if (!this.skinPhoto) {
      return this.notStarted("Assign Skin Photo in the Inspector first")
    }
    return this.wantsAiSkin() ? this.runAiSkinOnly() : this.runPhotoSkinOnly()
  }

  /**
   * Photo skin on a shape, free. If that shape is already on screen it's reskinned in place, instantly; otherwise its
   * stored GLB is downloaded from Snap Cloud (no credits) and gets the photo skin as it loads.
   * Shape: reskinGenerationId, else reuseGenerationId, else the shape on screen, else the last one this Lens showed.
   */
  private async runPhotoSkinOnly(): Promise<boolean> {
    if (!this.skinPreviewMaterial) {
      return this.notStarted("Assign Skin Preview Material (Materials/TriplanarSkinPreview) first")
    }
    const onScreen = this.loadedModel && this.loadedPhase === GenerationPhase.Shape ? this.loadedTaskId : ""
    const target = this.namedShapeId() || onScreen || (this.useSnapCloud ? this.rememberedShape() : "")
    if (target.length === 0) {
      return this.notStarted("No shape to skin yet: set Reuse Generation Id, or press Shape + skin once")
    }

    if (target === onScreen && this.loadedModel) {
      this.photoSkinShown = this.applyPhotoSkin(this.loadedModel)
      const message = this.photoSkinShown ? "Photo skin on the shape (free, instant)" : "No mesh to skin on the shape"
      this.setStatus(message)
      print(`${TAG} Skin only: ${message}`)
      return this.photoSkinShown
    }
    if (!this.useSnapCloud) {
      return this.notStarted("Skin only downloads Snap Cloud shapes: turn on Use Snap Cloud")
    }

    this.running = true
    this.panel?.setBusy(true)
    const startedAt = getTime()
    try {
      const provider = new SnapCloudProvider(this.internetModule, (m) => print(m))
      this.setStatus("Fetching the stored shape…")
      print(`${TAG} Skin only (photo skin): downloading ${target}'s shape (no credits)`)
      const job = await provider.poll(target, GenerationPhase.Shape)
      if (job.status !== GenerationStatus.Succeeded || !job.glbUrl) {
        throw new Error(job.error ?? `${target}'s shape is ${job.status}, not ready`)
      }
      await this.downloadWithRetry(provider, target, job.glbUrl, GenerationPhase.Shape)
      this.rememberShape(target)
      const total = Math.round(getTime() - startedAt)
      const message = this.photoSkinShown ? `Shape + photo skin in ${total}s (free)` : `Shape shown in ${total}s, but no mesh to skin`
      this.setStatus(message)
      print(`${TAG} Skin only: ${message}`)
      return this.photoSkinShown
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

  /**
   * AI skin only (Snap Cloud, aiSkinUpgrade on): Meshy retextures a stored shape with skinPhoto, skipping the shape
   * generation. 10 credits and ~15–40 s. Shape: reskinGenerationId, else reuseGenerationId, else the last one this
   * Lens showed (kept in persistent storage, so it survives a restart).
   */
  private async runAiSkinOnly(): Promise<boolean> {
    const from = this.namedShapeId() || this.rememberedShape()
    if (from.length === 0) {
      return this.notStarted("No shape to reskin yet: set Reuse Generation Id, or press Shape + skin once")
    }

    this.running = true
    this.panel?.setBusy(true)
    const startedAt = getTime()
    try {
      const provider = new SnapCloudProvider(this.internetModule, (m) => print(m))
      this.setStatus("Sending the skin photo to Meshy…")
      const generationId = await provider.startReskin({texture: this.skinPhoto}, from)
      print(`${TAG} AI skin only: generation ${generationId}, shape from ${from}`)

      const job = await this.pollUntilDone(provider, generationId, startedAt, GenerationPhase.Skin)
      if (job.status !== GenerationStatus.Succeeded || !job.glbUrl) {
        throw new Error(job.error ?? `Skin ended with ${job.status} and no model URL`)
      }
      print(`${TAG} Skin ready after ${Math.round(getTime() - startedAt)}s: ${stripQuery(job.glbUrl)}`)
      await this.downloadWithRetry(provider, generationId, job.glbUrl, GenerationPhase.Skin)

      const total = Math.round(getTime() - startedAt)
      this.setStatus(`AI skin only done in ${total}s`)
      print(`${TAG} AI skin only done in ${total}s`)
      return true
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      this.setStatus("AI skin only failed: " + text.substring(0, 80))
      print(`${TAG} AI skin only failed: ${text}`)
      return false
    } finally {
      this.running = false
      this.panel?.setBusy(false)
    }
  }

  /** A shape named in the Inspector (Snap Cloud generation id): Reskin Generation Id, else Reuse Generation Id. */
  private namedShapeId(): string {
    if (!this.useSnapCloud) return ""
    const reskin = this.reskinGenerationId ? this.reskinGenerationId.trim() : ""
    const reuse = this.reuseGenerationId ? this.reuseGenerationId.trim() : ""
    return reskin.length > 0 ? reskin : reuse
  }

  private notStarted(message: string): boolean {
    this.setStatus(message)
    print(`${TAG} Skin only not started: ${message}`)
    return false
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
        await this.loadModel(url, phase)
        this.loadedTaskId = taskId
        this.loadedPhase = phase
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

  /** Loads the GLB in place of the current model. A shape gets the photo skin before it's ever drawn untextured. */
  private loadModel(url: string, phase: GenerationPhase): Promise<void> {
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
              this.photoSkinShown = phase === GenerationPhase.Shape && this.applyPhotoSkin(obj)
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

  /** The instant photo skin: skinPhoto on every mesh through the triplanar material. False if it isn't set up. */
  private applyPhotoSkin(model: SceneObject): boolean {
    if (!this.skinPhoto || !this.skinPreviewMaterial) return false
    const count = applyPreviewSkin(model, this.skinPhoto, this.skinPreviewMaterial, {tiling: this.skinTiling})
    print(`${TAG} Photo skin on ${count} mesh${count === 1 ? "" : "es"} (tiling ${this.skinTiling})`)
    return count > 0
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
