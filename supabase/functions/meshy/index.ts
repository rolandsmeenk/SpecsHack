/**
 * `meshy` edge function: the only thing that talks to Meshy. The Lens calls it; it holds the API key.
 * Docs: Assets/BendReality/Docs/components/02_Generation.md
 *
 * POST JSON, one of:
 *   {action:"shape",  images:[front,left,back,right]}  → starts the shape (no texture). Returns {generationId}
 *   {action:"skin",   generationId, image}             → stores the skin; the retexture starts when the shape is ready
 *   {action:"status", generationId}                    → checks Meshy once, copies finished GLBs into the `models`
 *                                                         bucket, starts a waiting retexture. Returns the view below
 *   {action:"reskin", image, fromGenerationId?}        → skin only: a new generation that reuses a stored shape
 *                                                         (that generation's, or the latest) and retextures it.
 *                                                         Returns the view plus reskinOf. 10 credits, no shape
 * Images are data URIs (data:image/jpeg;base64,…) or bare base64 JPEG.
 *
 * The function never waits for Meshy (2 s CPU / 150 s wall-clock limits): the Lens polls `status` every ~3 s.
 * Every step that costs credits or copies a file is claimed with a conditional UPDATE on `status`, and its
 * result is written only if the row is still in that claimed state, so overlapping polls can't do it twice.
 *
 * Abuse guard: the anon key is public, so anyone can call this. A generation is reserved (hourly + daily cap,
 * counted under a lock in reserve_generation) before Meshy is called, and each one spends at most
 * 30 credits: one shape, at most one retexture, never retried automatically.
 */
import {createClient} from "jsr:@supabase/supabase-js@2"
import {decodeBase64, encodeBase64} from "jsr:@std/encoding@1/base64"
import {createShapeTask, createSkinTask, getTask, MeshyError, MeshyTask, MeshyTaskKind} from "./meshy.ts"

const MESHY_API_KEY = Deno.env.get("MESHY_API_KEY") ?? ""
const MAX_GENERATIONS_PER_HOUR = Number(Deno.env.get("MAX_GENERATIONS_PER_HOUR") ?? "30")
const MAX_GENERATIONS_PER_DAY = Number(Deno.env.get("MAX_GENERATIONS_PER_DAY") ?? "60")
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
/**
 * A claim older than this is abandoned: it is past the function's 150 s wall-clock limit, so whatever held it
 * has been killed. Meshy calls and downloads time out (30 s; 90 s to create the shape), so a live step
 * normally ends well before.
 */
const STALE_CLAIM_MS = 160_000
const GLB_DOWNLOAD_TIMEOUT_MS = 30_000
const VIEWS = ["front", "left", "back", "right"]

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: {persistSession: false, autoRefreshToken: false},
})

type Status =
  | "shape_starting" | "shape_running" | "shape_copying" | "shape_ready"
  | "skin_starting" | "skin_running" | "skin_copying" | "done" | "failed"

interface Generation {
  id: string
  created_at: string
  updated_at: string
  status: Status
  progress: number
  shape_task_id: string | null
  skin_task_id: string | null
  skin_image_path: string | null
  shape_glb_path: string | null
  skin_glb_path: string | null
  shape_glb_bytes: number | null
  skin_glb_bytes: number | null
  error: string | null
  timings: Record<string, number>
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers: CORS})
  if (req.method !== "POST") return reply({error: "POST only"}, 405)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return reply({error: "Body must be JSON"}, 400)
  }

  try {
    if (!MESHY_API_KEY) throw new HttpError(500, "MESHY_API_KEY secret is not set")
    switch (body.action) {
      case "shape":
        return reply(await startShape(body))
      case "skin":
        return reply(await submitSkin(body))
      case "status":
        return reply(await status(body))
      case "reskin":
        return reply(await reskin(body))
      default:
        throw new HttpError(400, `Unknown action ${JSON.stringify(body.action)}: use shape, skin, status or reskin`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const code = error instanceof HttpError
      ? error.status
      : error instanceof MeshyError
      ? (error.status === 429 ? 429 : 502)
      : 500
    console.error(`[meshy] ${String(body.action)} failed (${code}): ${message}`)
    return reply({error: message}, code)
  }
})

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function startShape(body: Record<string, unknown>) {
  const images = body.images
  if (!Array.isArray(images) || images.length < 1 || images.length > 4) {
    throw new HttpError(400, "images must be an array of 1–4 photos (front, left, back, right)")
  }
  const photos = images.map((image, i) => parseImage(image, `images[${i}]`))

  const row = await reserveGeneration()
  const id = row.id

  let shapeTaskId: string
  try {
    shapeTaskId = await createShapeTask(MESHY_API_KEY, photos.map((p) => p.dataUri))
  } catch (error) {
    // The reservation stays (as failed) and keeps counting towards the caps.
    const message = error instanceof Error ? error.message : String(error)
    await finish(row, "shape_starting", {status: "failed", error: `Shape: ${message}`})
    throw error
  }
  const started = await finish(row, "shape_starting", {status: "shape_running", shape_task_id: shapeTaskId})
  if (!started) throw new Error(`Generation ${id} changed while starting Meshy task ${shapeTaskId}`)

  // History only: a failed photo upload doesn't stop the generation.
  await Promise.all(photos.map(async (photo, i) => {
    const path = `${id}/${VIEWS[i] ?? `view${i}`}.${photo.ext}`
    const {error: uploadError} = await db.storage.from("captures")
      .upload(path, photo.bytes, {contentType: photo.mime, upsert: true})
    if (uploadError) console.warn(`[meshy] ${id}: could not save ${path}: ${uploadError.message}`)
  }))

  console.log(`[meshy] ${id}: shape task ${shapeTaskId} started with ${photos.length} photos`)
  return {generationId: id}
}

async function submitSkin(body: Record<string, unknown>) {
  let row = await load(body.generationId)
  if (row.status === "failed" && !row.shape_glb_path) throw new HttpError(409, `Generation failed: ${row.error}`)
  if (row.skin_task_id) return view(row)

  row = await storeSkin(row, parseImage(body.image, "image"))
  return view(row)
}

/** Skin only: a new generation with a stored shape (no shape credits), then the usual skin step. */
async function reskin(body: Record<string, unknown>) {
  const photo = parseImage(body.image, "image")
  const source = body.fromGenerationId ? await load(body.fromGenerationId) : await latestShape()
  if (!source.shape_glb_path || !source.shape_task_id) {
    throw new HttpError(409, `Generation ${source.id} has no stored shape to reskin`)
  }

  const row = await reserveGeneration()
  const ready = await finish(row, "shape_starting", {
    status: "shape_ready",
    progress: 100,
    // The Meshy shape task (input_task_id, kept 3 days) and our copy of its GLB (the model_url fallback).
    shape_task_id: source.shape_task_id,
    shape_glb_path: source.shape_glb_path,
    shape_glb_bytes: source.shape_glb_bytes,
    timings: {...row.timings, shape_ready: Date.now()},
  })
  if (!ready) throw new Error(`Generation ${row.id} changed while being set up as a reskin`)
  console.log(`[meshy] ${row.id}: reskin of ${source.id}'s shape`)
  return {...view(await storeSkin(ready, photo)), reskinOf: source.id}
}

async function status(body: Record<string, unknown>) {
  let row = await load(body.generationId)
  row = await releaseStaleClaim(row)

  if (row.status === "shape_running" || row.status === "skin_running") {
    const kind: MeshyTaskKind = row.status === "shape_running" ? "shape" : "skin"
    const taskId = kind === "shape" ? row.shape_task_id! : row.skin_task_id!
    const task = await getTask(MESHY_API_KEY, kind, taskId)
    if (task.status === "SUCCEEDED") {
      row = await copyModel(row, kind, task)
    } else if (task.status === "FAILED" || task.status === "CANCELED") {
      row = (await finish(row, row.status, {status: "failed", error: `Meshy ${kind}: ${task.error ?? task.status}`})) ??
        await load(row.id)
    } else if (task.progress !== row.progress) {
      row = await patch(row, {progress: task.progress})
    }
  }
  if (row.status === "shape_ready") row = await startSkinIfReady(row)
  return view(row)
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/** A new row in shape_starting. Lock + count + insert in one transaction, so parallel calls can't beat the caps. */
async function reserveGeneration(): Promise<Generation> {
  const {data: reserved, error} = await db.rpc("reserve_generation", {
    max_per_hour: MAX_GENERATIONS_PER_HOUR,
    max_per_day: MAX_GENERATIONS_PER_DAY,
  })
  if (error) throw new Error(`Could not reserve a generation: ${error.message}`)
  if (!reserved) {
    throw new HttpError(429,
      `Limit reached (${MAX_GENERATIONS_PER_HOUR} generations an hour, ${MAX_GENERATIONS_PER_DAY} a day). Try again later`)
  }
  return await load(reserved)
}

/** Save the skin photo, then start the retexture straight away if the shape is ready (otherwise status will). */
async function storeSkin(row: Generation, photo: Photo): Promise<Generation> {
  const path = `${row.id}/skin.${photo.ext}`
  const {error: uploadError} = await db.storage.from("captures")
    .upload(path, photo.bytes, {contentType: photo.mime, upsert: true})
  if (uploadError) throw new Error(`Could not save the skin photo: ${uploadError.message}`)

  row = await patch(row, {skin_image_path: path, timings: {...row.timings, skin_received: Date.now()}})
  console.log(`[meshy] ${row.id}: skin received (${row.status})`)
  return row.status === "shape_ready" ? await startSkinIfReady(row) : row
}

/** shape_ready + skin photo → claim → start the retexture (10 credits). */
async function startSkinIfReady(row: Generation): Promise<Generation> {
  if (row.status !== "shape_ready" || !row.skin_image_path) return row
  const claimed = await claim(row, "shape_ready", "skin_starting")
  if (!claimed) return await load(row.id)
  row = claimed
  try {
    const {data: blob, error} = await db.storage.from("captures").download(row.skin_image_path!)
    if (error || !blob) throw new Error(`Could not read the skin photo: ${error?.message ?? "empty"}`)
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const mime = row.skin_image_path!.endsWith(".png") ? "image/png" : "image/jpeg"
    const {taskId, via} = await createSkinTask(MESHY_API_KEY, {
      shapeTaskId: row.shape_task_id!,
      shapeModelUrl: publicUrl(row.shape_glb_path!),
      styleImageUrl: `data:${mime};base64,${encodeBase64(bytes)}`,
    })
    console.log(`[meshy] ${row.id}: skin task ${taskId} started (via ${via})`)
    const started = await finish(row, "skin_starting", {
      status: "skin_running",
      skin_task_id: taskId,
      progress: 0,
      timings: {...row.timings, skin_started: Date.now()},
    })
    if (!started) console.error(`[meshy] ${row.id}: skin task ${taskId} started after the claim was given up`)
    return started ?? await load(row.id)
  } catch (error) {
    // Don't retry automatically: a retexture costs credits. The shape stays available.
    const message = error instanceof Error ? error.message : String(error)
    return (await finish(row, "skin_starting", {status: "failed", error: `Skin: ${message}`})) ?? await load(row.id)
  }
}

/** *_running + SUCCEEDED → claim → copy the GLB from Meshy into models/<id>/<kind>.glb. */
async function copyModel(row: Generation, kind: MeshyTaskKind, task: MeshyTask): Promise<Generation> {
  const from: Status = kind === "shape" ? "shape_running" : "skin_running"
  const copying: Status = kind === "shape" ? "shape_copying" : "skin_copying"
  const claimed = await claim(row, from, copying)
  if (!claimed) return await load(row.id)
  row = claimed
  try {
    const bytes = await downloadGlb(task, kind)
    const path = `${row.id}/${kind}.glb`
    const {error} = await db.storage.from("models")
      .upload(path, bytes, {contentType: "model/gltf-binary", upsert: true})
    if (error) throw new Error(`Upload to models/${path} failed: ${error.message}`)
    console.log(`[meshy] ${row.id}: ${kind} GLB stored, ${(bytes.length / 1048576).toFixed(2)} MB`)
    const done: Partial<Generation> = kind === "shape"
      ? {status: "shape_ready", shape_glb_path: path, shape_glb_bytes: bytes.length}
      : {status: "done", skin_glb_path: path, skin_glb_bytes: bytes.length}
    // Only if we still hold the claim: a copy that outlived it must not rewind a row that has moved on.
    const stored = await finish(row, copying, {
      ...done,
      progress: 100,
      error: null,
      timings: {...row.timings, [`${kind}_ready`]: Date.now()},
    })
    return stored ?? await load(row.id)
  } catch (error) {
    // Hand it back so the next poll tries the copy again (Meshy keeps the file for days).
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[meshy] ${row.id}: ${kind} copy failed, will retry: ${message}`)
    return (await finish(row, copying, {status: from, error: `Copy ${kind}: ${message}`})) ?? await load(row.id)
  }
}

/** Meshy downloads sometimes drop mid-stream: retry, refreshing the signed URL between attempts. */
async function downloadGlb(task: MeshyTask, kind: MeshyTaskKind): Promise<Uint8Array> {
  let url = task.glbUrl
  let lastError = "no GLB URL"
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (url) {
      try {
        const response = await fetch(url, {signal: AbortSignal.timeout(GLB_DOWNLOAD_TIMEOUT_MS)})
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const bytes = new Uint8Array(await response.arrayBuffer())
        const magic = String.fromCharCode(...bytes.subarray(0, 4))
        if (magic !== "glTF") throw new Error(`not a GLB (starts with ${JSON.stringify(magic)}, ${bytes.length} bytes)`)
        return bytes
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    if (attempt < 3) url = (await getTask(MESHY_API_KEY, kind, task.id)).glbUrl
  }
  throw new Error(`GLB download failed after 3 attempts: ${lastError}`)
}

/**
 * A claim whose function died (e.g. hit the wall-clock limit) is released after STALE_CLAIM_MS.
 * Copies are handed back to be tried again (free). Steps that may already have created a paid Meshy task
 * become failed instead: retrying them could pay twice.
 */
async function releaseStaleClaim(row: Generation): Promise<Generation> {
  const release: Partial<Record<Status, Partial<Generation>>> = {
    shape_copying: {status: "shape_running"},
    skin_copying: {status: "skin_running"},
    shape_starting: {status: "failed", error: "Shape: timed out starting the Meshy task"},
    skin_starting: {status: "failed", error: "Skin: timed out starting the Meshy task"},
  }
  const changes = release[row.status]
  if (!changes || Date.now() - Date.parse(row.updated_at) < STALE_CLAIM_MS) return row
  console.warn(`[meshy] ${row.id}: releasing stale ${row.status} → ${changes.status}`)
  return (await finish(row, row.status, changes)) ?? await load(row.id)
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

async function load(generationId: unknown): Promise<Generation> {
  if (typeof generationId !== "string" || !/^[0-9a-f-]{36}$/i.test(generationId)) {
    throw new HttpError(400, "generationId must be the id returned by the shape action")
  }
  const {data, error} = await db.from("generations").select("*").eq("id", generationId).maybeSingle()
  if (error) throw new Error(`Could not read generation: ${error.message}`)
  if (!data) throw new HttpError(404, `No generation ${generationId}`)
  return data as Generation
}

/** The most recent generation with a shape GLB in our bucket. */
async function latestShape(): Promise<Generation> {
  const {data, error} = await db.from("generations").select("*").not("shape_glb_path", "is", null)
    .order("created_at", {ascending: false}).limit(1).maybeSingle()
  if (error) throw new Error(`Could not find the latest shape: ${error.message}`)
  if (!data) throw new HttpError(404, "No stored shape to reskin yet: run a full generation first")
  return data as Generation
}

async function patch(row: Generation, changes: Partial<Generation>): Promise<Generation> {
  const {data, error} = await db.from("generations").update(changes).eq("id", row.id).select("*").single()
  if (error) throw new Error(`Could not update generation: ${error.message}`)
  return data as Generation
}

/** Move status from → to only if it is still `from`. Returns the updated row, or null if someone else won. */
function claim(row: Generation, from: Status, to: Status): Promise<Generation | null> {
  return finish(row, from, {status: to})
}

/** Apply changes only if status is still `expected`. Returns the updated row, or null if the row moved on. */
async function finish(row: Generation, expected: Status, changes: Partial<Generation>): Promise<Generation | null> {
  const {data, error} = await db.from("generations").update(changes)
    .eq("id", row.id).eq("status", expected).select("*")
  if (error) throw new Error(`Could not update ${expected} → ${changes.status ?? expected}: ${error.message}`)
  return data && data.length === 1 ? (data[0] as Generation) : null
}

function publicUrl(path: string): string {
  return db.storage.from("models").getPublicUrl(path).data.publicUrl
}

/** What the Lens sees. A phase counts as ready only once its GLB is in our bucket. */
function view(row: Generation) {
  const shapeReady = !!row.shape_glb_path
  const skinReady = !!row.skin_glb_path
  const failed = row.status === "failed"
  const skinState = skinReady
    ? "ready"
    : row.skin_task_id
    ? (failed ? "failed" : "running")
    : row.skin_image_path
    ? (failed ? "failed" : "queued")
    : "none"
  return {
    generationId: row.id,
    status: row.status,
    shape: {
      state: shapeReady ? "ready" : failed ? "failed" : "running",
      progress: shapeReady ? 100 : row.status === "shape_copying" ? 99 : row.progress,
      url: shapeReady ? publicUrl(row.shape_glb_path!) : undefined,
      bytes: row.shape_glb_bytes ?? undefined,
    },
    skin: {
      state: skinState,
      progress: skinReady ? 100 : row.status === "skin_copying" ? 99 : row.status === "skin_running" ? row.progress : 0,
      url: skinReady ? publicUrl(row.skin_glb_path!) : undefined,
      bytes: row.skin_glb_bytes ?? undefined,
    },
    error: row.error ?? undefined,
    timings: row.timings,
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface Photo {
  dataUri: string
  bytes: Uint8Array
  mime: string
  ext: string
}

function parseImage(value: unknown, field: string): Photo {
  if (typeof value !== "string" || value.length < 100) throw new HttpError(400, `${field} must be a base64 image`)
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,/i.exec(value)
  const mime = match ? match[1].toLowerCase().replace("jpg", "jpeg") : "image/jpeg"
  const base64 = match ? value.substring(match[0].length) : value
  let bytes: Uint8Array
  try {
    bytes = decodeBase64(base64)
  } catch {
    throw new HttpError(400, `${field} is not valid base64`)
  }
  if (bytes.length > MAX_IMAGE_BYTES) throw new HttpError(413, `${field} is over ${MAX_IMAGE_BYTES / 1048576} MB`)
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg"
  return {dataUri: `data:${mime};base64,${base64}`, bytes, mime, ext}
}

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {status, headers: {...CORS, "Content-Type": "application/json"}})
}
