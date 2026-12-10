/**
 * SnapCloudProvider: IGenerationProvider through our Snap Cloud `meshy` edge function.
 * The Lens never holds the Meshy key; the function does. Docs: Assets/BendReality/Docs/components/02_Generation.md
 *
 * Ids: startShape returns a generation id (not a Meshy task id). startSkin and poll take that same id.
 *   startShape(views)        → POST {action:"shape", images:[4 data URIs]}         → generationId
 *   startSkin(id, skin)      → POST {action:"skin", generationId, image}           (queued until the shape is ready)
 *   poll(id, Shape | Skin)   → POST {action:"status", generationId}                → that phase's state + GLB URL
 *   startReskin(skin, from?) → POST {action:"reskin", image, fromGenerationId?}    → new generationId (skin only)
 * The GLB URLs point to our public `models` bucket: stable, and they don't expire (unlike Meshy's).
 */
import {
  CapturedView,
  GenerationJob,
  GenerationPhase,
  GenerationStatus,
  IGenerationProvider,
  SkinCapture,
  VIEW_ORDER,
} from "../Core/BendRealityTypes"
import {encodeTextureToJpegBase64, encodeTextureToPngBase64} from "../Capture/ImageEncoder"
import {requestJson, snippet} from "./HttpJson"
import {SNAP_CLOUD} from "./SnapCloudConfig"

type Logger = (msg: string) => void

interface PhaseView {
  /** shape: running | ready | failed. skin: none | queued | running | ready | failed */
  state: string
  progress: number
  url?: string
  bytes?: number
}

interface StatusView {
  generationId: string
  status: string
  shape: PhaseView
  skin: PhaseView
  error?: string
}

export class SnapCloudProvider implements IGenerationProvider {
  readonly name = "SnapCloud"

  constructor(
    private readonly internet: InternetModule,
    private readonly log: Logger = (m) => print(m)
  ) {}

  /** Sends 1–4 views (front, left, back, right order) and starts the shape. Returns the generation id. */
  async startShape(views: CapturedView[]): Promise<string> {
    const images: string[] = []
    for (const view of VIEW_ORDER) {
      const captured = views.find((v) => v.view === view)
      if (!captured) continue
      const b64 = captured.base64Jpeg ?? (await encodeTextureToJpegBase64(captured.texture))
      captured.base64Jpeg = b64
      this.log(`[SnapCloud] Encoded ${view}: ${Math.round((b64.length * 3) / 4 / 1024)} KB`)
      images.push("data:image/jpeg;base64," + b64)
    }
    if (images.length === 0) throw new Error("Need at least one photo")

    this.log(`[SnapCloud] Sending ${images.length} photos to the meshy function…`)
    const json = await this.call({action: "shape", images})
    const id = json && typeof json.generationId === "string" ? json.generationId : ""
    if (!id) throw new Error(`Snap Cloud returned no generationId: ${snippet(json)}`)
    this.log(`[SnapCloud] Generation ${id} started`)
    return id
  }

  /** Sends the skin photo. Snap Cloud starts the retexture as soon as the shape is ready. Returns the same id. */
  async startSkin(generationId: string, skin: SkinCapture): Promise<string> {
    const {image, kb} = await this.encodeSkin(skin)
    const view = (await this.call({action: "skin", generationId, image})) as StatusView
    this.log(`[SnapCloud] Skin sent (${kb} KB): ${view?.skin?.state ?? "?"}`)
    return generationId
  }

  /**
   * Skin only, for testing: retextures a shape already in Snap Cloud (fromGenerationId's, or the latest stored one)
   * without generating a new shape. 10 credits. Returns a new generation id: poll it with GenerationPhase.Skin.
   */
  async startReskin(skin: SkinCapture, fromGenerationId?: string): Promise<string> {
    const {image, kb} = await this.encodeSkin(skin)
    const body: Record<string, unknown> = {action: "reskin", image}
    if (fromGenerationId) body.fromGenerationId = fromGenerationId
    const view = (await this.call(body)) as StatusView & {reskinOf?: string}
    const id = view && typeof view.generationId === "string" ? view.generationId : ""
    if (!id) throw new Error(`Snap Cloud returned no generationId: ${snippet(view)}`)
    this.log(`[SnapCloud] Reskin ${id} of ${view.reskinOf ?? "?"}'s shape, skin sent (${kb} KB): ${view.skin?.state ?? "?"}`)
    return id
  }

  /** PNG, not JPEG: Meshy's retexture rejects the Lens's JPEGs as "invalid input" (see ImageEncoder). */
  private async encodeSkin(skin: SkinCapture): Promise<{image: string; kb: number}> {
    let b64: string
    let image: string
    if (skin.texture) {
      b64 = await encodeTextureToPngBase64(skin.texture)
      image = "data:image/png;base64," + b64
    } else if (skin.base64Jpeg) {
      b64 = skin.base64Jpeg
      image = "data:image/jpeg;base64," + b64
      this.log("[SnapCloud] Skin has no texture, sending its JPEG: Meshy may reject it")
    } else {
      throw new Error("Skin photo is missing")
    }
    return {image, kb: Math.round((b64.length * 3) / 4 / 1024)}
  }

  async poll(generationId: string, phase: GenerationPhase): Promise<GenerationJob> {
    const view = (await this.call({action: "status", generationId})) as StatusView
    const part = phase === GenerationPhase.Skin ? view.skin : view.shape
    let status: GenerationStatus
    if (part.state === "ready" && part.url) status = GenerationStatus.Succeeded
    else if (part.state === "failed") status = GenerationStatus.Failed
    else if (part.state === "none" || part.state === "queued") status = GenerationStatus.Pending
    else status = GenerationStatus.Running
    return {
      provider: this.name,
      phase,
      taskId: generationId,
      status,
      progress: Number(part.progress ?? 0),
      glbUrl: part.url,
      error: status === GenerationStatus.Failed ? view.error ?? `${phase} failed` : undefined,
    }
  }

  private call(body: Record<string, unknown>): Promise<any> {
    return requestJson(
      this.internet,
      "POST",
      SNAP_CLOUD.meshyFunctionUrl,
      {
        "Content-Type": "application/json",
        Authorization: `Bearer ${SNAP_CLOUD.anonKey}`,
        apikey: SNAP_CLOUD.anonKey,
      },
      JSON.stringify(body)
    )
  }
}
