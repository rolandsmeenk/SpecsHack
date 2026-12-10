/**
 * MeshyProvider — Meshy API client (multi-image → 3D, retexture from a skin photo).
 * Docs: Assets/BendReality/Docs/components/02_Generation.md
 *
 * Images go straight in the request as base64 data URIs, so there is no upload step.
 *   v1: POST /openapi/v1/multi-image-to-3d → {result: id};  GET /openapi/v1/multi-image-to-3d/{id}
 *       POST /openapi/v1/retexture         → {result: id};  GET /openapi/v1/retexture/{id}
 *   v2: POST /openapi/v2/multi-image-to-3d (202) → id;     GET /openapi/v2/tasks/{id} (results under "output")
 * Task fields read: status (PENDING | IN_PROGRESS | SUCCEEDED | FAILED | CANCELED), progress 0–100,
 * model_urls.glb, thumbnail_url, task_error.message — at the top level (v1) or under "output" (v2).
 * Public test key (free, returns Meshy's sample results): msy_dummy_api_key_for_test_mode_12345678
 * The API key is never logged.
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
import {encodeTextureToJpegBase64} from "../Capture/ImageEncoder"
import {firstString, requestJson, snippet} from "./HttpJson"

export const MESHY_TEST_MODE_KEY = "msy_dummy_api_key_for_test_mode_12345678"

export interface MeshyConfig {
  apiKey: string
  /** "v1" or "v2". */
  apiVersion: string
  /** e.g. "meshy-6" or "latest". Empty = Meshy default. */
  aiModel: string
  /** true = textured model, false = geometry only. */
  texture: boolean
  /** 0 = Meshy default (30k). */
  targetPolycount: number
}

type Logger = (msg: string) => void

const BASE_URL = "https://api.meshy.ai"

export class MeshyProvider implements IGenerationProvider {
  readonly name = "Meshy"

  constructor(
    private readonly internet: InternetModule,
    private readonly cfg: MeshyConfig,
    private readonly log: Logger = (m) => print(m)
  ) {}

  private get version(): "v1" | "v2" {
    return this.cfg.apiVersion && this.cfg.apiVersion.trim().toLowerCase() === "v2" ? "v2" : "v1"
  }

  // -------------------------------------------------------------------------
  // IGenerationProvider
  // -------------------------------------------------------------------------

  /** Multi-image to 3D. Sends 1–4 views (front, left, back, right order) as data URIs. */
  async startShape(views: CapturedView[]): Promise<string> {
    const imageUrls: string[] = []
    for (const view of VIEW_ORDER) {
      const captured = views.find((v) => v.view === view)
      if (!captured) continue
      const b64 = captured.base64Jpeg ?? (await encodeTextureToJpegBase64(captured.texture))
      captured.base64Jpeg = b64
      this.log(`[Meshy] Encoded ${view}: ${Math.round((b64.length * 3) / 4 / 1024)} KB`)
      imageUrls.push("data:image/jpeg;base64," + b64)
    }
    if (imageUrls.length === 0) throw new Error("Meshy multi-image needs at least one photo")

    const body: Record<string, unknown> = {image_urls: imageUrls, should_texture: this.cfg.texture}
    if (this.cfg.aiModel && this.cfg.aiModel.trim().length > 0) body.ai_model = this.cfg.aiModel.trim()
    if (this.cfg.targetPolycount && this.cfg.targetPolycount > 0) {
      body.should_remesh = true
      body.topology = "triangle"
      body.target_polycount = Math.round(this.cfg.targetPolycount)
    }

    this.log(
      `[Meshy] Creating multi-image task (${this.version}): ${imageUrls.length} images, ` +
        `model=${body.ai_model ?? "(default)"} texture=${this.cfg.texture}`
    )
    const json = await this.post(`/openapi/${this.version}/multi-image-to-3d`, body)
    return this.requireId(json, "multi-image task id")
  }

  /** Retexture the shape task using the skin photo as the style image. UNVERIFIED against a live call. */
  async startSkin(shapeTaskId: string, skin: SkinCapture): Promise<string> {
    const b64 = skin.base64Jpeg ?? (await encodeTextureToJpegBase64(skin.texture))
    const dataUri = "data:image/jpeg;base64," + b64
    const body: Record<string, unknown> = {input_task_id: shapeTaskId}
    if (this.version === "v2") body.texture_image_url = dataUri
    else body.image_style_url = dataUri
    const json = await this.post(`/openapi/${this.version}/retexture`, body)
    return this.requireId(json, "retexture task id")
  }

  async poll(taskId: string, phase: GenerationPhase): Promise<GenerationJob> {
    const id = encodeURIComponent(taskId)
    let path: string
    if (this.version === "v2") path = `/openapi/v2/tasks/${id}`
    else path = phase === GenerationPhase.Skin ? `/openapi/v1/retexture/${id}` : `/openapi/v1/multi-image-to-3d/${id}`

    const task = await requestJson(this.internet, "GET", BASE_URL + path, this.headers())
    const out = task && task.output ? task.output : task
    const rawStatus = String(task?.status ?? out?.status ?? "UNKNOWN").toUpperCase()
    const status = mapStatus(rawStatus)
    return {
      provider: this.name,
      phase,
      taskId,
      status,
      progress: Number(task?.progress ?? out?.progress ?? 0),
      glbUrl: firstString(out, ["model_urls.glb"]) ?? firstString(task, ["model_urls.glb", "output.model_urls.glb"]),
      thumbnailUrl: firstString(out, ["thumbnail_url"]) ?? firstString(task, ["thumbnail_url"]),
      error:
        status === GenerationStatus.Failed
          ? `Meshy ${rawStatus}: ${firstString(task, ["task_error.message", "output.task_error.message"]) ?? "no message"}`
          : undefined,
    }
  }

  // -------------------------------------------------------------------------
  // HTTP
  // -------------------------------------------------------------------------

  private headers(): Record<string, string> {
    const key = this.cfg.apiKey ? this.cfg.apiKey.trim() : ""
    if (key.length === 0) throw new Error("Meshy API key is empty: paste it into the panel's Inspector field")
    return {Authorization: `Bearer ${key}`, "Content-Type": "application/json"}
  }

  private post(path: string, body: Record<string, unknown>): Promise<any> {
    return requestJson(this.internet, "POST", BASE_URL + path, this.headers(), JSON.stringify(body))
  }

  private requireId(json: any, what: string): string {
    const id = firstString(json, ["result", "id", "task_id", "data.id", "result.id"])
    if (!id) throw new Error(`Meshy response has no ${what}: ${snippet(json)}`)
    return id
  }
}

function mapStatus(raw: string): GenerationStatus {
  switch (raw) {
    case "PENDING":
      return GenerationStatus.Pending
    case "IN_PROGRESS":
      return GenerationStatus.Running
    case "SUCCEEDED":
      return GenerationStatus.Succeeded
    case "CANCELED":
    case "CANCELLED":
      return GenerationStatus.Cancelled
    default:
      return GenerationStatus.Failed
  }
}
