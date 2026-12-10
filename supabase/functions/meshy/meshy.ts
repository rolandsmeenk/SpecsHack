/**
 * Meshy API client for the `meshy` edge function (Deno; plain fetch, no dependencies).
 *
 * Two-stage flow: createShapeTask (4 photos → geometry, no texture) as soon as the photos arrive,
 * then createSkinTask (retexture with the skin photo) once the shape has SUCCEEDED.
 * Settings come from the bench in tools/meshy-bench/RESULTS.md (2026-12-10): about 21 s + 16 s,
 * 30 credits, and a final GLB of about 4.3 MB.
 *
 * Meshy keeps API results for at most 3 days, and its download URLs are signed and expire
 * (expiresAt). Copy every GLB into Snap Cloud storage as soon as its task succeeds, and never pass an
 * old Meshy URL back to Meshy as model_url.
 *
 * Errors carry the HTTP status and the start of Meshy's response body, never the API key.
 */

const BASE_URL = "https://api.meshy.ai"
const MAX_ERROR_BODY = 300
/** Meshy calls give up after this, so a stuck call can't hold a step until the function is killed. */
const REQUEST_TIMEOUT_MS = 30_000
/** Except creating the shape: Meshy reads the 4 photos before answering, measured 15–18 s. */
const SHAPE_CREATE_TIMEOUT_MS = 90_000

/**
 * Stage 1: multi-image → 3D, geometry only, default (latest) model. Bench (4 photos): about 21 s,
 * 20 credits, 0.73 MB, 20k triangles. Without the remesh, the same model is 19.75 MB / 863k triangles.
 * meshy-6-lite costs 5 credits but was slower (34 s) and softer. Use it only if credits run out.
 */
export const SHAPE_SETTINGS = {
  should_texture: false,
  should_remesh: true,
  topology: "triangle",
  target_polycount: 20000,
  target_formats: ["glb"],
} as const

/**
 * Stage 2: retexture with meshy-n1, the skin photo sent as a reference image. Bench: about 16 s,
 * 10 credits, 4.26 MB (2048² PNG base colour), keeps the 20k-triangle shape, and visibly carries the photo's
 * pattern onto the shape. The default model with image_style_url (also 10 credits) only took the
 * photo's colour palette, so it's not used. meshy-n1 doesn't allow enable_pbr; it makes base colour only.
 */
export const SKIN_SETTINGS = {
  ai_model: "meshy-n1",
  target_formats: ["glb"],
} as const

/** Retexture field the skin photo goes in. meshy-n1 needs multiview_image_urls (an array of 1–4 images). */
export const SKIN_IMAGE_FIELD = "multiview_image_urls"

/**
 * How the retexture refers to the shape. Bench: Meshy accepts a multi-image task as input_task_id, so
 * that's the default. model_url is the fallback if Meshy ever refuses the task id.
 */
export const SKIN_SHAPE_REFERENCE: "input_task_id" | "model_url" = "input_task_id"

export type MeshyTaskKind = "shape" | "skin"
export type MeshyStatus = "PENDING" | "IN_PROGRESS" | "SUCCEEDED" | "FAILED" | "CANCELED"

export interface MeshyTask {
  id: string
  kind: MeshyTaskKind
  status: MeshyStatus
  /** 0..100 */
  progress: number
  /** Signed, expiring GLB URL. Present once SUCCEEDED. */
  glbUrl?: string
  thumbnailUrl?: string
  error?: string
  /** Unix ms when Meshy's URLs for this task stop working. */
  expiresAt?: number
  consumedCredits?: number
}

export interface SkinTaskInput {
  /** The shape's Meshy task id. */
  shapeTaskId?: string
  /** A fresh, public URL of the shape GLB (e.g. our Snap Cloud copy). Used when the task id can't be. */
  shapeModelUrl?: string
  /** Skin photo: a public or signed URL, or a data:image/jpeg;base64,… URI (≤ 20 MB; data URIs tested). */
  styleImageUrl: string
}

export class MeshyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds to wait before retrying, when Meshy sent Retry-After (429). */
    readonly retryAfterSeconds?: number
  ) {
    super(message)
    this.name = "MeshyError"
  }
}

/** Start stage 1. imageUrls: 1–4 photos (front, left, back, right), as URLs or data URIs. Returns the task id. */
export async function createShapeTask(apiKey: string, imageUrls: string[]): Promise<string> {
  if (imageUrls.length < 1 || imageUrls.length > 4) {
    throw new MeshyError(`Meshy takes 1–4 images, got ${imageUrls.length}`, 400)
  }
  const json = await meshyRequest(apiKey, "POST", "/openapi/v1/multi-image-to-3d", {
    image_urls: imageUrls,
    ...SHAPE_SETTINGS,
  }, SHAPE_CREATE_TIMEOUT_MS)
  return requireTaskId(json)
}

/**
 * Start stage 2 (call only after the shape has SUCCEEDED). Uses the shape's task id, or its model URL,
 * as SKIN_SHAPE_REFERENCE says. Returns the task id and which reference worked.
 */
export async function createSkinTask(
  apiKey: string,
  input: SkinTaskInput
): Promise<{taskId: string; via: "input_task_id" | "model_url"}> {
  const base = {[SKIN_IMAGE_FIELD]: [input.styleImageUrl], ...SKIN_SETTINGS}

  if (SKIN_SHAPE_REFERENCE === "input_task_id" && input.shapeTaskId) {
    try {
      const json = await meshyRequest(apiKey, "POST", "/openapi/v1/retexture", {
        input_task_id: input.shapeTaskId,
        ...base,
      })
      return {taskId: requireTaskId(json), via: "input_task_id"}
    } catch (error) {
      // Only a refused reference (4xx other than auth/rate limit) is worth retrying with model_url.
      const refused = error instanceof MeshyError && error.status >= 400 && error.status < 500 &&
        error.status !== 401 && error.status !== 402 && error.status !== 429
      if (!refused || !input.shapeModelUrl) throw error
    }
  }

  if (!input.shapeModelUrl) {
    throw new MeshyError("createSkinTask needs shapeModelUrl (or a shapeTaskId Meshy accepts)", 400)
  }
  const json = await meshyRequest(apiKey, "POST", "/openapi/v1/retexture", {
    model_url: input.shapeModelUrl,
    ...base,
  })
  return {taskId: requireTaskId(json), via: "model_url"}
}

/** Read a task once. Poll this every few seconds until status is SUCCEEDED, FAILED or CANCELED. */
export async function getTask(apiKey: string, kind: MeshyTaskKind, id: string): Promise<MeshyTask> {
  const path = kind === "shape"
    ? `/openapi/v1/multi-image-to-3d/${encodeURIComponent(id)}`
    : `/openapi/v1/retexture/${encodeURIComponent(id)}`
  const task = await meshyRequest(apiKey, "GET", path)
  const raw = String(task?.status ?? "").toUpperCase()
  const known: MeshyStatus[] = ["PENDING", "IN_PROGRESS", "SUCCEEDED", "FAILED", "CANCELED"]
  const status: MeshyStatus = (known as string[]).includes(raw) ? (raw as MeshyStatus) : "FAILED"
  return {
    id,
    kind,
    status,
    progress: Number(task?.progress ?? 0),
    glbUrl: stringOrUndefined(task?.model_urls?.glb),
    thumbnailUrl: stringOrUndefined(task?.thumbnail_url),
    error: status === "FAILED" || status === "CANCELED"
      ? stringOrUndefined(task?.task_error?.message) ?? (raw ? `Meshy status ${raw}` : "Meshy returned no status")
      : undefined,
    expiresAt: typeof task?.expires_at === "number" ? task.expires_at : undefined,
    consumedCredits: typeof task?.consumed_credits === "number" ? task.consumed_credits : undefined,
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

// deno-lint-ignore no-explicit-any
async function meshyRequest(
  apiKey: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<any> {
  const key = apiKey.trim()
  if (!key) throw new MeshyError("MESHY_API_KEY is empty", 500)
  let response: Response
  let text: string
  try {
    response = await fetch(BASE_URL + path, {
      method,
      headers: {Authorization: `Bearer ${key}`, "Content-Type": "application/json"},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    text = await response.text()
  } catch (error) {
    // Timed out or the connection dropped. For a POST the task may still have been created.
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    throw new MeshyError(`Meshy ${method} ${path} → no response: ${reason}`, 504)
  }
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("Retry-After"))
    throw new MeshyError(
      `Meshy ${method} ${path} → HTTP ${response.status}: ${text.slice(0, MAX_ERROR_BODY)}`,
      response.status,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
    )
  }
  try {
    return text.length > 0 ? JSON.parse(text) : null
  } catch {
    throw new MeshyError(`Meshy ${method} ${path} → non-JSON response: ${text.slice(0, MAX_ERROR_BODY)}`, 502)
  }
}

// deno-lint-ignore no-explicit-any
function requireTaskId(json: any): string {
  const id = json?.result ?? json?.id
  if (typeof id !== "string" || id.length === 0) {
    throw new MeshyError(`Meshy response has no task id: ${JSON.stringify(json).slice(0, MAX_ERROR_BODY)}`, 502)
  }
  return id
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}
