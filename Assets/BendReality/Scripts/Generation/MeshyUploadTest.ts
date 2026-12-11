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
 *
 * **Controlled mode** (AppController calls setControlled(true, modelRoot)): the test panel hides (its UI component
 * and this object's children are disabled; this object and this component stay enabled, because GuidedObjectScan
 * finds its receiver with findEnabled and the polling waits run on this component's DelayedCallbackEvents). The
 * scan's photos are forwarded through onPhotosSubmitted and nothing else happens; AppController then asks for a
 * shape with generateShape / loadStoredShape / loadBundledShape / respawnShape / retryLast. Each request bumps an
 * epoch: a superseded request fires no event, and a model it loads anyway is destroyed. Shapes load under the model
 * parent, fitted to TUNING.model.targetSizeCm, with no skin and no spin, and onShapeLoaded fires synchronously inside
 * the instantiate callback while the model is still enabled (so the listener can measure it). setSkin is ignored and
 * the interim SkinGrab hunt never starts. A method that returns false started nothing and fires no event; onFailed is
 * only for a request that started.
 */
import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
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
/** Generation poll timeout (both paths). AppController keeps its own, shorter, brew timer. */
const POLL_TIMEOUT_SECONDS = 10 * 60
/** Download attempts per shape (each later attempt asks the provider for a fresh URL). */
const DOWNLOAD_ATTEMPTS = 3
/** Longest onFailed message (it only goes to logs). */
const FAIL_MESSAGE_MAX = 140

/** SkinGrab's start, typed by shape: SkinGrab imports this file, so importing it back would make a cycle. */
type SkinHunt = {begin?: () => void}

/** Where a controlled shape came from. */
export type ShapeSource = "generated" | "stored" | "bundled" | "respawn"

/** A controlled shape, fitted and still enabled. The listener may measure it, and should disable it before returning. */
export interface LoadedShape {
  model: SceneObject
  generationId: string
  source: ShapeSource
}

/** The guided scan's photos, forwarded in controlled mode. `sample` = Preview's bundled photos (never spend credits). */
export interface SubmittedPhotos {
  views: CapturedView[]
  sample: boolean
}

/** The last controlled request, for retryLast. */
type ControlledRequest =
  | {kind: "generate"; views: CapturedView[]}
  | {kind: "stored"; generationId: string}
  | {kind: "bundled"; prefab: ObjectPrefab; generationId: string}
  | {kind: "respawn"}

/** Signed URLs grant access to the file, so only the path goes in the log. */
function stripQuery(url: string): string {
  const i = url.indexOf("?")
  return i >= 0 ? url.substring(0, i) : url
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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

  @input
  @hint("Optional: the SkinGrab component. Its texture hunt begins once the guided scan's photos are handed over, so it fills the generation wait. Leave empty when AppController runs the game")
  @allowUndefined
  skinGrab: ScriptComponent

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

  // --- Controlled mode (AppController) ---
  private readonly photosSubmittedEvent = new Event<SubmittedPhotos>()
  private readonly shapeLoadedEvent = new Event<LoadedShape>()
  private readonly failedEvent = new Event<string>()
  private controlled = false
  private controlledParent: SceneObject | null = null
  private started = false
  private panelSetUp = false
  /** What hidePanel turned off, so setControlled(false) can turn it back on. */
  private hiddenComponents: Component[] = []
  private hiddenChildren: SceneObject[] = []
  /** Bumped by every controlled request and by cancel(): anything from an older epoch is dropped. */
  private epoch = 0
  /** The epoch of the request in flight (0 = none). */
  private activeEpoch = 0
  private lastRequest: ControlledRequest | null = null
  /** The last model handed out by onShapeLoaded (detachModel forgets it). Never destroyed by a later load. */
  private controlledModel: SceneObject | null = null
  /** For respawnShape: the last loaded GltfAsset or bundled prefab, and its generation id. */
  private cachedGltf: GltfAsset | null = null
  private cachedPrefab: ObjectPrefab | null = null
  private cachedShapeId = ""
  /** retryLast without credits: a finished generation whose download failed, one whose poll timed out, or the one
   *  in flight. retrySource is what its onShapeLoaded will say. */
  private retryDownloadId = ""
  private resumeTaskId = ""
  private inFlightTaskId = ""
  private retrySource: ShapeSource = "generated"
  private lastId = ""

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.start())
    this.createEvent("UpdateEvent").bind(() => this.onUpdate())
    this.createEvent("OnDestroyEvent").bind(() => {
      // Nothing in flight may fire after this component is gone.
      this.epoch++
      this.activeEpoch = 0
    })
  }

  private start(): void {
    this.started = true
    if (this.controlled) {
      this.hidePanel()
      // Once more next frame, in case the panel built its Frame (new children) during this frame's start-up.
      const again = this.createEvent("DelayedCallbackEvent")
      again.bind(() => {
        if (this.controlled) this.hidePanel()
      })
      again.reset(0)
      print(`${TAG} Ready (controlled by AppController; test panel hidden)`)
      return
    }
    this.setUpPanel()
  }

  /** The test panel's labels and buttons. Once; skipped while controlled. */
  private setUpPanel(): void {
    if (this.panelSetUp) return
    this.panel = this.sceneObject.getComponent(TripoTestPanelUI.getTypeName()) as TripoTestPanelUI | null
    if (!this.panel) {
      print(`${TAG} No TripoTestPanelUI on this object; add the TripoTestPanel prefab`)
      return
    }
    this.panelSetUp = true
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
  // Controlled mode: public surface
  // ---------------------------------------------------------------------------

  /** Controlled mode: the guided scan's four photos (fired instead of generating). */
  public get onPhotosSubmitted(): PublicApi<SubmittedPhotos> {
    return this.photosSubmittedEvent.publicApi()
  }

  /** Controlled mode: a shape is loaded, fitted and still enabled. Fires inside the instantiate callback. */
  public get onShapeLoaded(): PublicApi<LoadedShape> {
    return this.shapeLoadedEvent.publicApi()
  }

  /** Controlled mode: a started request failed. Short log message; never shown on screen. */
  public get onFailed(): PublicApi<string> {
    return this.failedEvent.publicApi()
  }

  public get isControlled(): boolean {
    return this.controlled
  }

  /** A controlled request is in flight. */
  public get isBusy(): boolean {
    return this.activeEpoch !== 0 && this.activeEpoch === this.epoch
  }

  /** The last generation id created or loaded in controlled mode ("" if none). */
  public get lastGenerationId(): string {
    return this.lastId
  }

  /**
   * On: hides the test panel and sends every later controlled shape to `modelParent` (keep it enabled). Safe before
   * or after this component's OnStart, any number of times. Off: the panel comes back and works as before.
   */
  public setControlled(on: boolean, modelParent?: SceneObject): void {
    if (modelParent !== undefined && modelParent !== null && !isNull(modelParent)) {
      this.controlledParent = modelParent
    }
    const was = this.controlled
    this.controlled = on
    if (on) {
      this.hidePanel()
      if (!was) {
        const parent = this.shapeParent()
        print(`${TAG} Controlled by AppController: test panel hidden, shapes go under ${parent ? parent.name : "the scene root"}`)
      }
      return
    }
    if (was) {
      this.showPanel()
      if (this.started) this.setUpPanel()
      print(`${TAG} No longer controlled: test panel back`)
    }
  }

  /**
   * Real Snap Cloud generation from `views` (spends credits). Returns false if it didn't start (no credentials or no
   * photos); then no event fires. Supersedes any request in flight.
   */
  public generateShape(views: CapturedView[]): boolean {
    if (!this.hasUploadCredentials()) {
      print(`${TAG} generateShape not started: no credentials`)
      return false
    }
    const photos = (views ?? []).filter((view) => !!view && !!view.texture)
    if (photos.length === 0) {
      print(`${TAG} generateShape not started: no photos`)
      return false
    }
    const epoch = this.beginRequest({kind: "generate", views: photos.slice()}, `generate from ${photos.length} photos`)
    void this.runGenerate(epoch, photos.slice())
    return true
  }

  /**
   * Downloads a stored generation's shape (no credits). `generationId` defaults to reuseGenerationId. Returns false
   * (no event) if there's no id or no credentials. Supersedes any request in flight.
   */
  public loadStoredShape(generationId?: string): boolean {
    const given = generationId ? generationId.trim() : ""
    const id = given.length > 0 ? given : (this.reuseGenerationId ? this.reuseGenerationId.trim() : "")
    if (id.length === 0) {
      print(`${TAG} loadStoredShape not started: no stored generation id`)
      return false
    }
    if (!this.hasUploadCredentials()) {
      print(`${TAG} loadStoredShape not started: no credentials`)
      return false
    }
    const epoch = this.beginRequest({kind: "stored", generationId: id}, `stored shape ${id} (download only, no credits)`)
    void this.runStored(epoch, id, "stored")
    return true
  }

  /**
   * Offline: instantiates a bundled shape (an imported GLB is an ObjectPrefab). onShapeLoaded fires before this
   * returns. False (no event, nothing superseded) if the prefab is missing or won't instantiate.
   */
  public loadBundledShape(prefab: ObjectPrefab, generationId?: string): boolean {
    if (!prefab || isNull(prefab)) {
      print(`${TAG} loadBundledShape not started: no prefab`)
      return false
    }
    const id = generationId && generationId.trim().length > 0 ? generationId.trim() : "bundled"
    const model = this.instantiatePrefab(prefab)
    if (!model) return false
    const epoch = this.beginRequest({kind: "bundled", prefab, generationId: id}, `bundled shape ${id}`)
    this.cachedPrefab = prefab
    this.cachedGltf = null
    this.cachedShapeId = id
    this.deliverShape(epoch, model, id, "bundled")
    return true
  }

  /**
   * Re-instantiates the last shape (the cached GltfAsset or bundled prefab): no network, no credits. A bundled
   * prefab fires onShapeLoaded before this returns; a GltfAsset a moment later. If re-instantiating the GltfAsset
   * fails, its generation is downloaded again (no credits). False (no event) if nothing is cached.
   */
  public respawnShape(): boolean {
    const id = this.cachedShapeId
    if (this.cachedPrefab && !isNull(this.cachedPrefab)) {
      const model = this.instantiatePrefab(this.cachedPrefab)
      if (model) {
        const epoch = this.beginRequest({kind: "respawn"}, `respawn ${id} (bundled)`)
        this.deliverShape(epoch, model, id, "respawn")
        return true
      }
    }
    if (this.cachedGltf) {
      const gltf = this.cachedGltf
      const epoch = this.beginRequest({kind: "respawn"}, `respawn ${id}`)
      void this.runRespawn(epoch, gltf, id)
      return true
    }
    print(`${TAG} respawnShape not started: no shape cached yet`)
    return false
  }

  /**
   * Retries without spending credits when it can: a finished generation whose download failed, a generation whose
   * poll timed out, or the generation in flight (re-polled from scratch) are fetched again. Otherwise the last request
   * repeats (a generate re-sends the cached photos and spends credits). While photos are still uploading it keeps
   * waiting. False (no event) if there's nothing to retry.
   */
  public retryLast(): boolean {
    const resumeId = this.retryDownloadId || this.resumeTaskId || this.inFlightTaskId
    if (resumeId.length > 0 && this.hasUploadCredentials()) {
      const source = this.retrySource
      const epoch = this.beginRequest(null, `retry ${resumeId} (fetch only, no credits)`)
      void this.runStored(epoch, resumeId, source)
      return true
    }
    if (this.isBusy) {
      print(`${TAG} retryLast: the request in flight hasn't got a generation yet; keep waiting`)
      return true
    }
    const last = this.lastRequest
    if (!last) {
      print(`${TAG} retryLast: nothing to retry`)
      return false
    }
    switch (last.kind) {
      case "generate":
        return this.generateShape(last.views)
      case "stored":
        return this.loadStoredShape(last.generationId)
      case "bundled":
        return this.loadBundledShape(last.prefab, last.generationId)
      case "respawn":
        return this.respawnShape()
    }
    return false
  }

  /** Drops the request in flight: no events from it, and a model it loads anyway is destroyed. Safe any time. */
  public cancel(): void {
    const wasBusy = this.isBusy
    this.epoch++
    if (wasBusy) print(`${TAG} Request cancelled: its results will be dropped`)
  }

  /** Forgets the loaded model (controlled, else the panel's) so nothing here touches or destroys it. */
  public detachModel(): SceneObject | null {
    let model: SceneObject | null = null
    if (this.controlledModel && !isNull(this.controlledModel)) {
      model = this.controlledModel
    } else if (this.loadedModel && !isNull(this.loadedModel)) {
      model = this.loadedModel
      this.loadedModel = null
      this.loadedTaskId = ""
      this.loadedPhase = null
      this.photoSkinShown = false
    }
    this.controlledModel = null
    return model
  }

  // ---------------------------------------------------------------------------
  // Controlled mode: requests
  // ---------------------------------------------------------------------------

  /** New epoch. `request` null = a retry of the last one (kept for the next retryLast). */
  private beginRequest(request: ControlledRequest | null, label: string): number {
    this.epoch++
    this.activeEpoch = this.epoch
    if (request) this.lastRequest = request
    this.retryDownloadId = ""
    this.resumeTaskId = ""
    this.inFlightTaskId = ""
    print(`${TAG} Request ${this.epoch}: ${label}`)
    return this.epoch
  }

  private isCurrent(epoch: number): boolean {
    return epoch === this.epoch
  }

  private assertCurrent(epoch: number): void {
    if (epoch !== this.epoch) throw new Error("superseded")
  }

  /** Remembers the generation a request is fetching, for a credit-free retryLast. */
  private trackTask(epoch: number, taskId: string, source: ShapeSource): void {
    if (!this.isCurrent(epoch)) return
    this.inFlightTaskId = taskId
    this.retrySource = source
  }

  private async runGenerate(epoch: number, views: CapturedView[]): Promise<void> {
    const startedAt = getTime()
    try {
      const provider = this.makeProvider()
      const taskId = await provider.startShape(views)
      this.assertCurrent(epoch)
      this.lastId = taskId
      this.trackTask(epoch, taskId, "generated")
      print(`${TAG} Generation created: ${taskId}`)
      await this.fetchShape(epoch, provider, taskId, "generated", startedAt, false)
    } catch (error) {
      this.failRequest(epoch, "Shape failed: " + errorText(error))
    }
  }

  private async runStored(epoch: number, id: string, source: ShapeSource): Promise<void> {
    const startedAt = getTime()
    try {
      const provider = this.makeProvider()
      this.trackTask(epoch, id, source)
      await this.fetchShape(epoch, provider, id, source, startedAt, true)
    } catch (error) {
      this.failRequest(epoch, `Shape ${id} failed: ` + errorText(error))
    }
  }

  private async runRespawn(epoch: number, gltf: GltfAsset, id: string): Promise<void> {
    try {
      await this.instantiateGltf(epoch, gltf, id, "respawn")
      return
    } catch (error) {
      if (!this.isCurrent(epoch)) {
        this.failRequest(epoch, errorText(error))
        return
      }
      const text = errorText(error)
      if (id.length === 0 || id === "bundled" || !this.hasUploadCredentials()) {
        this.failRequest(epoch, "Respawn failed: " + text)
        return
      }
      print(`${TAG} Respawn failed (${text}); downloading ${id} again (no credits)`)
    }
    try {
      const provider = this.makeProvider()
      this.trackTask(epoch, id, "respawn")
      await this.fetchShape(epoch, provider, id, "respawn", getTime(), true)
    } catch (error) {
      this.failRequest(epoch, "Respawn failed: " + errorText(error))
    }
  }

  /** Polls `taskId` until it ends, then downloads and delivers its shape. Throws on failure or when superseded. */
  private async fetchShape(
    epoch: number,
    provider: IGenerationProvider,
    taskId: string,
    source: ShapeSource,
    startedAt: number,
    pollNow: boolean
  ): Promise<void> {
    const job = await this.pollShape(epoch, provider, taskId, startedAt, pollNow)
    if (job.status !== GenerationStatus.Succeeded || !job.glbUrl) {
      throw new Error(job.error ?? `${job.status}, no model URL`)
    }
    this.assertCurrent(epoch)
    // Finished at the provider: from here a retry only needs the download.
    this.retryDownloadId = taskId
    this.retrySource = source
    this.resumeTaskId = ""
    print(`${TAG} Shape ready after ${Math.round(getTime() - startedAt)}s: ${stripQuery(job.glbUrl)}`)
    await this.downloadShape(epoch, provider, taskId, job.glbUrl, source)
  }

  /** Like pollUntilDone, but checks the epoch at every step and never touches the panel. */
  private async pollShape(
    epoch: number,
    provider: IGenerationProvider,
    taskId: string,
    startedAt: number,
    pollNow: boolean
  ): Promise<GenerationJob> {
    let delayMs: number = pollNow ? 0 : TUNING.generation.pollMs
    let lastLogged = ""
    while (getTime() - startedAt < POLL_TIMEOUT_SECONDS) {
      if (delayMs > 0) await this.wait(delayMs)
      this.assertCurrent(epoch)
      let job: GenerationJob
      try {
        job = await provider.poll(taskId, GenerationPhase.Shape)
      } catch (error) {
        // A failed poll is retried; only the timeout ends the request.
        this.assertCurrent(epoch)
        print(`${TAG} Poll error (retrying): ${errorText(error)}`)
        delayMs = TUNING.generation.pollMaxMs
        continue
      }
      this.assertCurrent(epoch)
      const line = `${GenerationPhase.Shape} ${job.status} ${job.progress}%`
      if (line !== lastLogged) {
        print(`${TAG} ${line}`)
        lastLogged = line
      }
      if (
        job.status === GenerationStatus.Succeeded ||
        job.status === GenerationStatus.Failed ||
        job.status === GenerationStatus.Cancelled
      ) {
        return job
      }
      delayMs = delayMs > 0 ? Math.min(TUNING.generation.pollMaxMs, delayMs + 500) : TUNING.generation.pollMs
    }
    if (this.isCurrent(epoch)) this.resumeTaskId = taskId
    throw new Error(`Timed out after ${POLL_TIMEOUT_SECONDS}s (generation ${taskId})`)
  }

  /** Loads the GLB, retrying with a fresh URL. Throws after DOWNLOAD_ATTEMPTS, or at once when superseded. */
  private async downloadShape(
    epoch: number,
    provider: IGenerationProvider,
    taskId: string,
    firstUrl: string,
    source: ShapeSource
  ): Promise<void> {
    let url = firstUrl
    for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
      this.assertCurrent(epoch)
      try {
        await this.loadShapeUrl(epoch, url, taskId, source)
        return
      } catch (error) {
        this.assertCurrent(epoch)
        const text = errorText(error)
        const info = await this.probeFile(url)
        print(`${TAG} Download attempt ${attempt} failed: ${text} [${info}]`)
        if (attempt === DOWNLOAD_ATTEMPTS) throw new Error(`Download failed after ${DOWNLOAD_ATTEMPTS} attempts: ${text}`)
        await this.wait(1000)
        this.assertCurrent(epoch)
        try {
          const fresh = await provider.poll(taskId, GenerationPhase.Shape)
          if (fresh.glbUrl) url = fresh.glbUrl
        } catch (pollError) {
          print(`${TAG} Could not refresh the model URL: ${errorText(pollError)}`)
        }
      }
    }
  }

  private loadShapeUrl(epoch: number, url: string, id: string, source: ShapeSource): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // Signed URLs expire, so load straight away.
      const resource = this.internetModule.makeResourceFromUrl(url)
      this.remoteMedia.loadResourceAsGltfAsset(
        resource,
        (gltf: GltfAsset) => {
          if (!this.isCurrent(epoch)) {
            reject(new Error("superseded"))
            return
          }
          this.instantiateGltf(epoch, gltf, id, source).then(resolve, reject)
        },
        (err: string) => reject(new Error("GLB download failed: " + err))
      )
    })
  }

  /** Instantiates under the model parent; a superseded result is destroyed at once and never delivered. */
  private instantiateGltf(epoch: number, gltf: GltfAsset, id: string, source: ShapeSource): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      try {
        const settings = GltfSettings.create()
        settings.convertMetersToCentimeters = true
        gltf.tryInstantiateAsync(
          this.shapeParent(),
          this.gltfMaterial,
          (obj: SceneObject) => {
            if (!this.isCurrent(epoch)) {
              this.destroyQuietly(obj)
              reject(new Error("superseded"))
              return
            }
            this.cachedGltf = gltf
            this.cachedPrefab = null
            this.cachedShapeId = id
            this.deliverShape(epoch, obj, id, source)
            resolve()
          },
          (err: string) => reject(new Error("GLB instantiate failed: " + err)),
          () => {},
          settings
        )
      } catch (error) {
        reject(error)
      }
    })
  }

  private instantiatePrefab(prefab: ObjectPrefab): SceneObject | null {
    try {
      const model = prefab.instantiate(this.shapeParent())
      if (!model || isNull(model)) {
        print(`${TAG} Prefab instantiated nothing`)
        return null
      }
      return model
    } catch (error) {
      print(`${TAG} Prefab instantiate failed: ${errorText(error)}`)
      return null
    }
  }

  /** Fit, then onShapeLoaded synchronously with the model still enabled (the listener measures, then disables it). */
  private deliverShape(epoch: number, model: SceneObject, id: string, source: ShapeSource): void {
    if (!model.enabled) model.enabled = true
    this.fitModel(model, this.shapeParent(), TUNING.model.targetSizeCm)
    this.controlledModel = model
    if (id.length > 0) this.lastId = id
    if (this.isCurrent(epoch)) {
      this.activeEpoch = 0
      this.retryDownloadId = ""
      this.resumeTaskId = ""
      this.inFlightTaskId = ""
    }
    if (this.useSnapCloud && (source === "generated" || source === "stored") && id.length > 0) this.rememberShape(id)
    print(`${TAG} Shape loaded (${source}) ${id}`)
    try {
      this.shapeLoadedEvent.invoke({model, generationId: id, source})
    } catch (error) {
      print(`${TAG} onShapeLoaded listener threw: ${errorText(error)}`)
    }
  }

  /** onFailed for the current request; a superseded one only logs. */
  private failRequest(epoch: number, message: string): void {
    if (!this.isCurrent(epoch)) {
      print(`${TAG} Request ${epoch} dropped (superseded)`)
      return
    }
    this.activeEpoch = 0
    this.inFlightTaskId = ""
    const text = message.length > FAIL_MESSAGE_MAX ? message.substring(0, FAIL_MESSAGE_MAX) + "…" : message
    print(`${TAG} Request ${epoch} failed: ${text}`)
    try {
      this.failedEvent.invoke(text)
    } catch (error) {
      print(`${TAG} onFailed listener threw: ${errorText(error)}`)
    }
  }

  private shapeParent(): SceneObject | null {
    return this.controlledParent && !isNull(this.controlledParent) ? this.controlledParent : null
  }

  private destroyQuietly(obj: SceneObject): void {
    try {
      if (obj && !isNull(obj)) obj.destroy()
    } catch (error) {
      print(`${TAG} Could not destroy a dropped model: ${errorText(error)}`)
    }
  }

  private makeProvider(): IGenerationProvider {
    return this.useSnapCloud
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
  }

  // ---------------------------------------------------------------------------
  // Controlled mode: hiding the test panel
  // ---------------------------------------------------------------------------

  /**
   * Hides the panel without disabling this object or this component: the panel UI script (so it never builds if it
   * hasn't), any other script and collider on this object (the Frame and its interaction pieces, if it built) and
   * every child (Body, ModelSpot, or the Frame's content and chrome). Idempotent.
   */
  private hidePanel(): void {
    const self = this as unknown
    for (const component of this.sceneObject.getComponents("Component.ScriptComponent")) {
      if ((component as unknown) === self) continue
      // Keep every photo receiver (this MeshyUploadTest, a TripoUploadTest): GuidedObjectScan looks for them.
      if (typeof (component as unknown as {submitCapturedViews?: unknown}).submitCapturedViews === "function") continue
      if (component.enabled) {
        component.enabled = false
        this.hiddenComponents.push(component)
      }
    }
    for (const collider of this.sceneObject.getComponents("ColliderComponent")) {
      if (collider.enabled) {
        collider.enabled = false
        this.hiddenComponents.push(collider)
      }
    }
    for (let i = 0; i < this.sceneObject.getChildrenCount(); i++) {
      const child = this.sceneObject.getChild(i)
      if (child.enabled) {
        child.enabled = false
        this.hiddenChildren.push(child)
      }
    }
    if (!this.enabled) {
      // Belt and braces: this component must keep running (polling waits, receiver lookup).
      this.enabled = true
      print(`${TAG} Re-enabled MeshyUploadTest after hiding the panel`)
    }
  }

  private showPanel(): void {
    for (const component of this.hiddenComponents) {
      if (component && !isNull(component)) component.enabled = true
    }
    for (const child of this.hiddenChildren) {
      if (child && !isNull(child)) child.enabled = true
    }
    this.hiddenComponents = []
    this.hiddenChildren = []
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
   * The guided scan's hand-off: its 4 views instead of the Inspector photos.
   * Controlled (AppController): fires onPhotosSubmitted and resolves true; nothing else (no generation, no skin hunt).
   * Otherwise it runs like Shape + skin, so the shape shows here with the photo skin (skinPhoto), and the AI skin
   * follows if aiSkinUpgrade is on.
   * `sample`: Preview's bundled photos, not a real scan. They never spend credits: Reuse Generation Id's stored shape
   * is shown instead, and nothing happens without one.
   */
  public async submitCapturedViews(views: CapturedView[], sample = false): Promise<boolean> {
    if (!views || views.length !== 4 || new Set(views.map(({view}) => view)).size !== 4) {
      throw new Error("Four distinct views are required")
    }
    if (this.controlled) {
      if (this.photosSubmittedEvent.hasListeners) {
        print(`${TAG} Guided scan: 4 photos handed to AppController${sample ? " (Preview sample photos)" : ""}`)
        try {
          this.photosSubmittedEvent.invoke({views: views.slice(), sample})
        } catch (error) {
          print(`${TAG} onPhotosSubmitted listener threw: ${errorText(error)}`)
        }
        return true
      }
      print(`${TAG} Controlled, but nothing listens for the photos: using the test panel path`)
    }
    return this.submitToPanel(views, sample)
  }

  /** The guided scan's photos through the test panel (today's behaviour). */
  private submitToPanel(views: CapturedView[], sample: boolean): Promise<boolean> {
    if (!this.panel) {
      this.panel = this.sceneObject.getComponent(TripoTestPanelUI.getTypeName()) as TripoTestPanelUI | null
    }
    if (!sample) {
      print(`${TAG} Guided scan: 4 photos handed over`)
      const run = this.run(views)
      // run() sets running before its first await: false here means it never started (no credentials).
      if (this.running && !this.controlled) this.startSkinHunt()
      return run
    }
    const stored = this.useSnapCloud && this.reuseGenerationId ? this.reuseGenerationId.trim() : ""
    if (stored.length === 0) {
      const message = "Scan from Preview (sample photos): set Reuse Generation Id to show a stored shape (no credits), or scan on Specs"
      this.setStatus(message)
      print(`${TAG} Guided scan not generated: ${message}`)
      return Promise.resolve(false)
    }
    print(`${TAG} Guided scan from Preview (sample photos): showing stored generation ${stored} instead (no credits)`)
    const run = this.run()
    if (this.running && !this.controlled) this.startSkinHunt()
    return run
  }

  /**
   * Interim skin hand-off (until AppController): SkinGrab's mixed texture becomes the skin photo. A model already on
   * screen is reskinned in place with the photo skin (same material and tiling as Skin only); a shape still on its way
   * gets it when it loads. Ignored in controlled mode: AppController owns the skin.
   */
  public setSkin(tex: Texture): void {
    if (this.controlled) {
      print(`${TAG} setSkin ignored: AppController owns the skin`)
      return
    }
    if (!tex) return
    this.skinPhoto = tex
    this.panel?.setSkinLabel(this.wantsAiSkin() ? "AI skin only" : "Skin only")
    if (!this.loadedModel) {
      print(`${TAG} Skin set (${tex.getWidth()}x${tex.getHeight()}): shown on the next shape`)
      return
    }
    this.photoSkinShown = this.applyPhotoSkin(this.loadedModel)
    const message = this.photoSkinShown ? "New skin on the model" : "Skin set, but no photo skin material or mesh"
    this.setStatus(message)
    print(`${TAG} setSkin: ${message}`)
  }

  /**
   * Interim (until AppController): the texture hunt fills the generation wait. The scan's camera has stopped by now
   * (it stops at review), and SkinGrab only holds the camera for a few seconds per loop. Never in controlled mode.
   */
  private startSkinHunt(): void {
    if (this.controlled) return
    const hunt = this.skinGrab as unknown as SkinHunt | undefined
    if (!hunt) return
    if (typeof hunt.begin !== "function") {
      print(`${TAG} Skin Grab input isn't a SkinGrab component`)
      return
    }
    try {
      hunt.begin()
    } catch (error) {
      print(`${TAG} Skin hunt didn't start: ${String(error)}`)
    }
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
      const provider = this.makeProvider()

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
    let delayMs: number = TUNING.generation.pollMs
    let lastLogged = ""
    while (getTime() - startedAt < POLL_TIMEOUT_SECONDS) {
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
    throw new Error(`Timed out after ${POLL_TIMEOUT_SECONDS}s (task ${taskId})`)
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
    for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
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
        if (attempt === DOWNLOAD_ATTEMPTS) throw new Error(`${text} [${info}]`)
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
              this.fitModel(obj, parent, this.modelSizeCm)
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

  /** Scale the model so its longest side is `sizeCm`, and centre it on `spot` (if there is one). */
  private fitModel(obj: SceneObject, spot: SceneObject | null, sizeCm: number): void {
    const visuals: RenderMeshVisual[] = []
    this.collectVisuals(obj, visuals)
    if (visuals.length === 0) {
      print(`${TAG} Model has no RenderMeshVisual to measure`)
      return
    }
    const size = this.measure(visuals)
    const longest = Math.max(size.max.x - size.min.x, size.max.y - size.min.y, size.max.z - size.min.z)
    if (!(longest > 0) || !isFinite(longest)) return

    const transform = obj.getTransform()
    transform.setLocalScale(transform.getLocalScale().uniformScale(sizeCm / longest))

    // Re-measure after scaling and move the centre onto the spot.
    if (spot && !isNull(spot)) {
      const scaled = this.measure(visuals)
      const centre = scaled.min.add(scaled.max).uniformScale(0.5)
      const offset = spot.getTransform().getWorldPosition().sub(centre)
      transform.setWorldPosition(transform.getWorldPosition().add(offset))
    }
    print(`${TAG} Model fitted: longest side ${longest.toFixed(1)} cm → ${sizeCm} cm`)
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
