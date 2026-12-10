#!/usr/bin/env node
/**
 * Meshy settings bench for Bend Reality's two-stage flow (shape first, skin later).
 * Node 18+, no dependencies.
 *
 *   MESHY_API_KEY=msy_… node tools/meshy-bench/bench.mjs --out /tmp/meshy-bench shapeA shapeB skinC
 *   node tools/meshy-bench/bench.mjs --env /path/to/meshy.env --out /tmp/meshy-bench skinC
 *   node tools/meshy-bench/bench.mjs analyze model.glb [more.glb …]
 *
 * Task IDs are saved in <out>/state.json, so a re-run resumes polling instead of paying for a new
 * generation. Delete a run's entry there to generate it again. Downloads (GLB, thumbnail) go to <out>.
 * The key is read from the environment and never printed. Signed URLs are logged without their query.
 */
import {readFileSync, writeFileSync, existsSync, mkdirSync} from "node:fs"
import {join, resolve, dirname} from "node:path"
import {fileURLToPath} from "node:url"

const BASE = "https://api.meshy.ai"
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const PHOTOS = ["front", "left", "back", "right"].map((v) =>
  join(REPO, `Assets/BendReality/Textures/TestPhotos/dog_${v}.jpg`)
)
const SKIN = join(REPO, "Assets/CompassTracking/Textures/CompassDialMarkerTexture.jpg")
const POLL_MS = 5000
const TIMEOUT_MS = 15 * 60 * 1000

/** Runs: a shape run makes a model from the 4 photos; a skin run retextures a shape run's model. */
const RUNS = {
  // Geometry only, default (latest) model, remeshed to 20k triangles. The pre-remeshed GLB shows the raw size.
  shapeA: {
    kind: "shape",
    body: {
      should_texture: false,
      should_remesh: true,
      topology: "triangle",
      target_polycount: 20000,
      target_formats: ["glb"],
      save_pre_remeshed_model: true,
    },
  },
  // Same, on the cheaper, faster meshy-6-lite (5 credits).
  shapeB: {
    kind: "shape",
    body: {
      ai_model: "meshy-6-lite",
      should_texture: false,
      should_remesh: true,
      topology: "triangle",
      target_polycount: 20000,
      target_formats: ["glb"],
    },
  },
  // Retexture shape A with the skin photo as a style image: base colour only, 2K. (Run with the full photo.)
  skinC: {
    kind: "skin",
    from: "shapeA",
    body: {enable_pbr: false, texture_resolution: "2k", target_formats: ["glb"]},
  },
  // Retexture shape A with meshy-n1, the skin photo as a reference image ("base colour from reference
  // images only"): does it carry the photo's pattern across? (Run with --skin <cropped skin>.)
  skinD: {
    kind: "skin",
    from: "shapeA",
    styleField: "multiview_image_urls",
    body: {ai_model: "meshy-n1", target_formats: ["glb"]},
  },
  // Same as skinC, but with a tight crop of the pattern, which is what the skin capture step sends.
  // (Run with --skin <cropped skin>.)
  skinE: {
    kind: "skin",
    from: "shapeA",
    body: {enable_pbr: false, texture_resolution: "2k", target_formats: ["glb"]},
  },
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const args = process.argv.slice(2)
let out = process.env.MESHY_BENCH_OUT || ""
let skinFile = SKIN
const names = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") out = args[++i]
  else if (args[i] === "--env") loadEnvFile(args[++i])
  else if (args[i] === "--skin") skinFile = resolve(args[++i])
  else names.push(args[i])
}

if (names[0] === "analyze") {
  for (const file of names.slice(1)) console.log(file, JSON.stringify(analyzeGlb(readFileSync(file)), null, 2))
  process.exit(0)
}
if (!out) fail("Pass --out <dir> (keep it outside the repo)")
if (names.length === 0) fail(`Name the runs to do: ${Object.keys(RUNS).join(", ")}`)
for (const n of names) if (!RUNS[n]) fail(`Unknown run ${n}`)
const KEY = (process.env.MESHY_API_KEY || "").trim()
if (!KEY) fail("MESHY_API_KEY is not set (use --env <file> or the environment)")
mkdirSync(out, {recursive: true})
const statePath = join(out, "state.json")
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {runs: {}}
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2))

// Shape runs first (in parallel), then skin runs (in parallel), each waiting for its shape.
const shapes = names.filter((n) => RUNS[n].kind === "shape")
const skins = names.filter((n) => RUNS[n].kind === "skin")
await Promise.all(shapes.map((n) => runOne(n).catch((e) => log(n, `FAILED: ${e.message}`))))
await Promise.all(skins.map((n) => runOne(n).catch((e) => log(n, `FAILED: ${e.message}`))))
console.log("\nSummary:")
for (const n of names) console.log(n, JSON.stringify(state.runs[n]?.result ?? state.runs[n]?.error ?? "no result"))

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------
async function runOne(name) {
  const def = RUNS[name]
  const entry = (state.runs[name] ??= {})
  if (!entry.taskId) {
    entry.requestedAt = Date.now()
    if (def.kind === "shape") {
      const imageUrls = PHOTOS.map((p) => dataUri(p, "image/jpeg"))
      entry.taskId = await createTask("/openapi/v1/multi-image-to-3d", {image_urls: imageUrls, ...def.body})
      entry.mode = "multi-image"
    } else {
      const shape = state.runs[def.from]
      if (!shape?.taskId) throw new Error(`Run ${def.from} first`)
      await waitFor(def.from, "shape", shape.taskId) // make sure the shape is done
      const image = dataUri(skinFile, "image/jpeg")
      const styleField = def.styleField ?? "image_style_url"
      const style = {[styleField]: styleField === "multiview_image_urls" ? [image] : image}
      entry.skin = skinFile.split("/").pop()
      entry.styleField = styleField
      try {
        entry.taskId = await createTask("/openapi/v1/retexture", {input_task_id: shape.taskId, ...style, ...def.body})
        entry.mode = "input_task_id"
      } catch (e) {
        entry.inputTaskIdError = e.message
        log(name, `input_task_id refused (${e.message}); retrying with model_url`)
        const fresh = await getJson(`/openapi/v1/multi-image-to-3d/${shape.taskId}`)
        const url = fresh?.model_urls?.glb
        if (!url) throw new Error("Shape task has no GLB URL for model_url")
        entry.taskId = await createTask("/openapi/v1/retexture", {model_url: url, ...style, ...def.body})
        entry.mode = "model_url"
      }
    }
    save()
    log(name, `created ${entry.taskId} (${entry.mode})`)
  } else {
    log(name, `resuming ${entry.taskId}`)
  }
  const task = await waitFor(name, def.kind, entry.taskId)
  entry.result = await collect(name, task, entry)
  save()
}

async function waitFor(name, kind, id) {
  const path = kind === "shape" ? `/openapi/v1/multi-image-to-3d/${id}` : `/openapi/v1/retexture/${id}`
  const start = Date.now()
  let last = ""
  while (Date.now() - start < TIMEOUT_MS) {
    let task
    try {
      task = await getJson(path)
    } catch (e) {
      log(name, `poll error (retrying): ${e.message}`)
      await sleep(POLL_MS)
      continue
    }
    const line = `${task.status} ${task.progress ?? 0}%`
    if (line !== last) log(name, line)
    last = line
    if (task.status === "SUCCEEDED") return task
    if (task.status === "FAILED" || task.status === "CANCELED") {
      throw new Error(`${task.status}: ${task.task_error?.message ?? "no message"}`)
    }
    await sleep(POLL_MS)
  }
  throw new Error(`timed out after ${TIMEOUT_MS / 1000}s`)
}

async function collect(name, task, entry) {
  const seconds = (a, b) => (a && b ? Math.round((b - a) / 1000) : null)
  const result = {
    mode: entry.mode,
    credits: task.consumed_credits ?? null,
    queueS: seconds(task.created_at, task.started_at),
    runS: seconds(task.started_at, task.finished_at),
    totalS: seconds(task.created_at, task.finished_at),
    modelKeys: Object.keys(task.model_urls ?? {}),
    textureMaps: (task.texture_urls ?? []).map((t) => Object.keys(t)).flat(),
  }
  for (const [key, url] of Object.entries(task.model_urls ?? {})) {
    if (!/glb/.test(key) || !url) continue
    const file = join(out, `${name}.${key}.glb`)
    const bytes = await download(url, file)
    result[key] = {bytes, mb: +(bytes / 1048576).toFixed(2), ...analyzeGlb(readFileSync(file))}
    log(name, `${key}: ${result[key].mb} MB, ${result[key].triangles} tris, images ${JSON.stringify(result[key].images)}`)
  }
  if (task.thumbnail_url) {
    await download(task.thumbnail_url, join(out, `${name}.thumb.png`))
    result.thumbnail = `${name}.thumb.png`
  }
  return result
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
async function createTask(path, body) {
  const json = await request("POST", path, body)
  const id = json?.result ?? json?.id
  if (typeof id !== "string") throw new Error(`no task id in ${JSON.stringify(json).slice(0, 300)}`)
  return id
}

function getJson(path) {
  return request("GET", path)
}

async function request(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {Authorization: `Bearer ${KEY}`, "Content-Type": "application/json"},
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path.split("/").slice(0, 4).join("/")} → HTTP ${res.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text)
}

/** Download with up to 3 attempts: large Meshy files sometimes drop mid-stream ("terminated"). */
async function download(url, file) {
  for (let attempt = 1; ; attempt++) {
    try {
      const started = Date.now()
      const res = await fetch(url)
      if (!res.ok) throw new Error(`download ${stripQuery(url)} → HTTP ${res.status}`)
      const buf = Buffer.from(await res.arrayBuffer())
      writeFileSync(file, buf)
      console.log(`  downloaded ${file.split("/").pop()}: ${(buf.length / 1048576).toFixed(2)} MB in ${((Date.now() - started) / 1000).toFixed(1)}s`)
      return buf.length
    } catch (e) {
      if (attempt >= 3) throw e
      console.log(`  download attempt ${attempt} failed (${e.message}); retrying`)
      await sleep(2000)
    }
  }
}

// ---------------------------------------------------------------------------
// GLB analysis: triangles, vertices, attributes, embedded images (format, size, bytes)
// ---------------------------------------------------------------------------
export function analyzeGlb(buf) {
  if (buf.toString("ascii", 0, 4) !== "glTF") return {error: "not a GLB"}
  const jsonLen = buf.readUInt32LE(12)
  const json = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen))
  const binStart = 20 + jsonLen + 8
  const acc = json.accessors ?? []
  let triangles = 0
  let vertices = 0
  const attributes = new Set()
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      Object.keys(prim.attributes ?? {}).forEach((a) => attributes.add(a))
      const pos = acc[prim.attributes?.POSITION]?.count ?? 0
      vertices += pos
      if ((prim.mode ?? 4) === 4) triangles += (prim.indices !== undefined ? acc[prim.indices].count : pos) / 3
    }
  }
  let imageBytes = 0
  const images = (json.images ?? []).map((img) => {
    const view = json.bufferViews?.[img.bufferView]
    if (!view) return {uri: img.uri ? "external" : "?"}
    const start = binStart + (view.byteOffset ?? 0)
    const bytes = buf.subarray(start, start + view.byteLength)
    imageBytes += view.byteLength
    return {mime: img.mimeType, kb: Math.round(view.byteLength / 1024), ...imageSize(bytes)}
  })
  return {
    triangles: Math.round(triangles),
    vertices,
    attributes: [...attributes],
    materials: (json.materials ?? []).length,
    images,
    imageMb: +(imageBytes / 1048576).toFixed(2),
    extensionsUsed: json.extensionsUsed ?? [],
  }
}

function imageSize(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return {w: b.readUInt32BE(16), h: b.readUInt32BE(20)}
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i < b.length - 9) {
      if (b[i] !== 0xff) return {}
      const marker = b[i + 1]
      const len = b.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xc3) return {w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5)}
      i += 2 + len
    }
  }
  if (b.toString("ascii", 8, 12) === "WEBP") return {format: "webp"}
  return {}
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function dataUri(file, mime) {
  return `data:${mime};base64,${readFileSync(file).toString("base64")}`
}

function stripQuery(url) {
  return url.split("?")[0]
}

function loadEnvFile(file) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "")
  }
}

function log(name, msg) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${name}: ${msg}`)
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function fail(msg) {
  console.error(msg)
  process.exit(1)
}
