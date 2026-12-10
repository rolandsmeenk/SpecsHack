#!/usr/bin/env node
/**
 * End-to-end test of the Snap Cloud `meshy` edge function, the same calls the Lens makes.
 *   1. shape  : sends the 4 test photos → generationId
 *   2. skin   : sends the skin photo straight away (while the shape is still generating, to test the queue)
 *   3. status : polls every 3 s until done or failed, printing each change
 *   4. downloads both GLBs from the public `models` bucket and checks them (GLB magic, size)
 * Costs about 30 Meshy credits (shape 20 + skin 10).
 * --reskin --from <generationId>: skin only instead (the Lens's Skin only button). Retextures that generation's
 * stored shape with the skin image. About 10 credits.
 *
 * Usage (from the repo root):
 *   SNAPCLOUD_ANON_KEY=… node tools/meshy-bench/e2e-snapcloud.mjs [--reskin --from <id>] [skinImage] [outDir]
 * The anon key is public (it ships in the Lens): `supabase --profile snap projects api-keys --project-ref <ref>`.
 */
import {readFileSync, writeFileSync, mkdirSync} from "node:fs"
import {join, extname} from "node:path"

const FUNCTION_URL = process.env.SNAPCLOUD_FUNCTION_URL ?? "https://iqtwxwfkyocynohxbewr.snapcloud.dev/functions/v1/meshy"
const KEY = process.env.SNAPCLOUD_ANON_KEY
if (!KEY) throw new Error("Set SNAPCLOUD_ANON_KEY")

const PHOTOS = "Assets/BendReality/Textures/TestPhotos"
const args = process.argv.slice(2)
const RESKIN = args[0] === "--reskin" ? args.shift() !== undefined : false
const FROM = RESKIN && args[0] === "--from" ? (args.shift(), args.shift()) : undefined
if (RESKIN && !FROM) throw new Error("--reskin needs --from <generationId>")
const skinPath = args[0] ?? join(PHOTOS, "brick.png")
const outDir = args[1] ?? "/tmp/meshy-e2e"
mkdirSync(outDir, {recursive: true})

const dataUri = (path) => {
  const mime = extname(path).toLowerCase() === ".png" ? "image/png" : "image/jpeg"
  return `data:${mime};base64,${readFileSync(path).toString("base64")}`
}

async function call(body) {
  const started = Date.now()
  const response = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: {"Content-Type": "application/json", Authorization: `Bearer ${KEY}`, apikey: KEY},
    body: JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${body.action} → HTTP ${response.status}: ${text.slice(0, 300)}`)
  return {json: JSON.parse(text), ms: Date.now() - started}
}

const t0 = Date.now()
const secs = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + " s"

let id
if (RESKIN) {
  const reskin = await call({action: "reskin", image: dataUri(skinPath), fromGenerationId: FROM})
  id = reskin.json.generationId
  console.log(`${secs()}  reskin: generation ${id}, shape of ${reskin.json.reskinOf}, sent ${skinPath} → skin ${reskin.json.skin.state} (${reskin.ms} ms)`)
} else {
  const images = ["front", "left", "back", "right"].map((v) => dataUri(join(PHOTOS, `dog_${v}.jpg`)))
  const body = JSON.stringify({action: "shape", images})
  console.log(`${secs()}  shape: sending ${images.length} photos (${(body.length / 1048576).toFixed(2)} MB request)`)
  const shape = await call({action: "shape", images})
  id = shape.json.generationId
  console.log(`${secs()}  shape: generation ${id} (${shape.ms} ms)`)

  const skin = await call({action: "skin", generationId: id, image: dataUri(skinPath)})
  console.log(`${secs()}  skin : sent ${skinPath} → skin ${skin.json.skin.state} (${skin.ms} ms)`)
}

let last = ""
let view
for (;;) {
  await new Promise((r) => setTimeout(r, 3000))
  view = (await call({action: "status", generationId: id})).json
  const line = `${view.status}  shape ${view.shape.state} ${view.shape.progress}%  skin ${view.skin.state} ${view.skin.progress}%`
  if (line !== last) console.log(`${secs()}  ${line}${view.error ? `  (${view.error})` : ""}`)
  last = line
  if (view.status === "done" || view.status === "failed") break
  if (Date.now() - t0 > 6 * 60_000) throw new Error("Timed out after 6 min")
}

for (const phase of ["shape", "skin"]) {
  const url = view[phase].url
  if (!url) {
    console.log(`${phase}: no model`)
    continue
  }
  const started = Date.now()
  const response = await fetch(url)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const magic = String.fromCharCode(...bytes.subarray(0, 4))
  writeFileSync(join(outDir, `${phase}.glb`), bytes)
  console.log(
    `${phase}: HTTP ${response.status}, ${(bytes.length / 1048576).toFixed(2)} MB, ${magic}, ` +
      `${response.headers.get("content-type")}, downloaded in ${Date.now() - started} ms → ${outDir}/${phase}.glb`
  )
  console.log(`       ${url}`)
}
const t = view.timings
if (t.created) {
  const rel = (k) => (t[k] ? `${((t[k] - t.created) / 1000).toFixed(0)} s` : "–")
  console.log(`timings from shape start: shape ready ${rel("shape_ready")}, skin started ${rel("skin_started")}, done ${rel("skin_ready")}`)
}
process.exit(view.status === "done" ? 0 : 1)
