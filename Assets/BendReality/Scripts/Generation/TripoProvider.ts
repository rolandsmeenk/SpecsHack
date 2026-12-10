/**
 * TripoProvider — Tripo 3D API v3 client (multiview → 3D model).
 * Docs: Assets/BendReality/Docs/components/02_Generation.md
 *
 * Flow: POST /files (multipart "file") → file_token per view
 *       POST /generation/multiview-to-model {inputs:[{front:token},{left:token},...]} → task_id
 *       GET  /tasks/{task_id} → status, progress, output.model_url (signed URL, expires fast: download at once)
 *
 * Response field names are read defensively (top level or under "data") because the
 * v3 docs could only be checked through search excerpts. Raw bodies are logged on errors.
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
  ViewName,
} from "../Core/BendRealityTypes"
import {encodeTextureToJpegBase64} from "../Capture/ImageEncoder"

export interface TripoConfig {
  apiKey: string
  /** e.g. https://openapi.tripo3d.ai/v3 (no trailing slash) */
  baseUrl: string
  /** Model version, e.g. "v3.1-20260211". Empty = let Tripo pick its default. */
  model: string
  /** true = textured model, false = geometry only. */
  texture: boolean
  /** 0 = Tripo default. */
  faceLimit: number
}

type Logger = (msg: string) => void

const MAX_LOG_BODY = 500

export class TripoProvider implements IGenerationProvider {
  readonly name = "Tripo"

  constructor(
    private readonly internet: InternetModule,
    private readonly cfg: TripoConfig,
    private readonly log: Logger = (m) => print(m)
  ) {}

  // -------------------------------------------------------------------------
  // IGenerationProvider
  // -------------------------------------------------------------------------

  async startShape(views: CapturedView[]): Promise<string> {
    const tokens: Partial<Record<ViewName, string>> = {}
    for (const view of VIEW_ORDER) {
      const captured = views.find((v) => v.view === view)
      if (!captured) continue
      const b64 = captured.base64Jpeg ?? (await encodeTextureToJpegBase64(captured.texture))
      captured.base64Jpeg = b64
      this.log(`[Tripo] Uploading ${view} (${Math.round((b64.length * 3) / 4 / 1024)} KB)…`)
      tokens[view] = await this.uploadJpeg(Base64.decode(b64), `${view}.jpg`)
      this.log(`[Tripo] Uploaded ${view}`)
    }
    return this.createMultiviewTask(tokens)
  }

  /** UNVERIFIED against a live call: Tripo texture endpoint with a style image. */
  async startSkin(shapeTaskId: string, skin: SkinCapture): Promise<string> {
    const b64 = skin.base64Jpeg ?? (await encodeTextureToJpegBase64(skin.texture))
    const token = await this.uploadJpeg(Base64.decode(b64), "skin.jpg")
    const body = {
      original_model_task_id: shapeTaskId,
      texture_prompt: {text: "surface material taken from the reference image", style_image: token},
    }
    const json = await this.requestJson("POST", "/models/texture", JSON.stringify(body), "application/json")
    return this.requireString(json, ["task_id", "data.task_id", "id", "data.id"], "texture task id")
  }

  async poll(taskId: string, phase: GenerationPhase): Promise<GenerationJob> {
    const json = await this.requestJson("GET", `/tasks/${encodeURIComponent(taskId)}`)
    const task = json && json.data ? json.data : json
    const rawStatus = String(task?.status ?? "unknown").toLowerCase()
    const output = task?.output ?? task?.result ?? {}
    return {
      provider: this.name,
      phase,
      taskId,
      status: mapStatus(rawStatus),
      progress: Number(task?.progress ?? 0),
      glbUrl: firstString(output, ["model_url", "pbr_model", "model", "base_model"]),
      thumbnailUrl: firstString(output, ["rendered_image_url", "rendered_image"]),
      error: mapStatus(rawStatus) === GenerationStatus.Failed ? `Tripo status: ${rawStatus}` : undefined,
    }
  }

  // -------------------------------------------------------------------------
  // Tripo endpoints
  // -------------------------------------------------------------------------

  /** POST /files (multipart/form-data, field "file") → file_token. */
  async uploadJpeg(jpegBytes: Uint8Array, fileName: string): Promise<string> {
    const boundary = "----BendRealityBoundary" + Math.floor(Math.random() * 1e12).toString(16)
    const head = asciiBytes(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
        `Content-Type: image/jpeg\r\n\r\n`
    )
    const tail = asciiBytes(`\r\n--${boundary}--\r\n`)
    const body = new Uint8Array(head.length + jpegBytes.length + tail.length)
    body.set(head, 0)
    body.set(jpegBytes, head.length)
    body.set(tail, head.length + jpegBytes.length)

    const json = await this.requestJson("POST", "/files", body, `multipart/form-data; boundary=${boundary}`)
    return this.requireString(
      json,
      ["file_token", "data.file_token", "data.image_token", "data.token", "token"],
      "file_token"
    )
  }

  /** POST /generation/multiview-to-model → task_id. Front is required. */
  async createMultiviewTask(tokens: Partial<Record<ViewName, string>>): Promise<string> {
    if (!tokens.front) throw new Error("Tripo multiview needs a front view")
    const inputs: Record<string, string>[] = []
    for (const view of VIEW_ORDER) {
      const token = tokens[view]
      if (token) inputs.push({[view]: token})
    }
    const body: Record<string, unknown> = {inputs, texture: this.cfg.texture}
    if (this.cfg.model && this.cfg.model.trim().length > 0) body.model = this.cfg.model.trim()
    if (this.cfg.faceLimit && this.cfg.faceLimit > 0) body.face_limit = Math.round(this.cfg.faceLimit)

    this.log(`[Tripo] Creating multiview task: views=${inputs.map((i) => Object.keys(i)[0]).join(",")}` +
      ` model=${body.model ?? "(default)"} texture=${this.cfg.texture}`)
    const json = await this.requestJson("POST", "/generation/multiview-to-model", JSON.stringify(body), "application/json")
    return this.requireString(json, ["task_id", "data.task_id", "id", "data.id"], "task_id")
  }

  // -------------------------------------------------------------------------
  // HTTP helpers
  // -------------------------------------------------------------------------

  private async requestJson(
    method: "GET" | "POST",
    path: string,
    body?: string | Uint8Array,
    contentType?: string
  ): Promise<any> {
    if (!this.cfg.apiKey || this.cfg.apiKey.trim().length === 0) {
      throw new Error("Tripo API key is empty: paste it into the TripoUploadTest inspector field")
    }
    const headers: Record<string, string> = {Authorization: `Bearer ${this.cfg.apiKey.trim()}`}
    if (contentType) headers["Content-Type"] = contentType
    const init: any = {method, headers}
    if (body !== undefined) init.body = body

    const url = this.cfg.baseUrl.replace(/\/+$/, "") + path
    const response = await this.internet.fetch(new Request(url, init))
    const text = await response.text()
    let json: any = null
    try {
      json = text.length > 0 ? JSON.parse(text) : null
    } catch (e) {
      json = null
    }

    const apiCode = json && typeof json.code === "number" ? json.code : 0
    if (response.status < 200 || response.status >= 300 || apiCode !== 0) {
      throw new Error(`${method} ${path} → HTTP ${response.status}: ${text.substring(0, MAX_LOG_BODY)}`)
    }
    if (json === null) {
      throw new Error(`${method} ${path} → non-JSON response: ${text.substring(0, MAX_LOG_BODY)}`)
    }
    return json
  }

  private requireString(json: any, paths: string[], what: string): string {
    const value = firstString(json, paths)
    if (!value) {
      throw new Error(`Tripo response has no ${what}: ${JSON.stringify(json).substring(0, MAX_LOG_BODY)}`)
    }
    return value
  }
}

function mapStatus(raw: string): GenerationStatus {
  switch (raw) {
    case "queued":
      return GenerationStatus.Pending
    case "running":
      return GenerationStatus.Running
    case "success":
      return GenerationStatus.Succeeded
    case "cancelled":
    case "canceled":
      return GenerationStatus.Cancelled
    default:
      return GenerationStatus.Failed
  }
}

/** First non-empty string found at any of the dotted paths. */
function firstString(obj: any, paths: string[]): string | undefined {
  for (const path of paths) {
    let cur = obj
    for (const key of path.split(".")) {
      cur = cur !== null && cur !== undefined ? cur[key] : undefined
    }
    if (typeof cur === "string" && cur.length > 0) return cur
    if (cur && typeof cur === "object" && typeof cur.url === "string") return cur.url
  }
  return undefined
}

function asciiBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}
