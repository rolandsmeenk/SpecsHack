/**
 * SkinAssembly: pure helpers for the asset-ready join (no components, no events, no timers).
 *
 *   makeTile / makeTiles   one or two catches → seamless 512² tiles (Skin/SeamlessTile), never throws
 *   assembleSkin           tiles + hybrid → the skin on the model: SkinLayers (A and B scrolling different ways),
 *                          else the static triplanar preview of the hybrid (Download/SkinPreview), never throws
 *   nameTexture            a short colour name for a catch, e.g. "RUST" (shown on the splice and caught cards)
 *   wrapModel              puts a loaded model in a base-centred wrapper and measures it
 *
 * The tiles are CPU work (about 0.1–0.3 s each): AppController makes them during the splice show's still hold, one
 * per frame, so the hitch hides under the animation. Docs: loop brief §2.E and §3.4.
 */

import {applySkinLayers, SkinLayerSettings} from "../Skin/SkinLayers"
import {makeSeamlessTile} from "../Skin/SeamlessTile"
import {applyPreviewSkin} from "../Download/SkinPreview"
import {makeTexture, readSquare} from "../Skin/TilePixels"
import {alphaPatternName, withPatternAlpha} from "../SkinCapture/AlphaPatterns"

const TAG = "[SkinAssembly]"

export type SkinMode = "layers" | "layers-raw" | "preview" | "none"

export interface SkinTile {
  /** The seamless tile, or the raw catch if tiling failed. */
  texture: Texture
  tiled: boolean
  ms: number
  /** Why tiling failed (tiled false only). */
  error?: string
}

export interface SkinTiles {
  /** Both tiles, or both raw catches if either failed (one mirror flag covers both layers). */
  a: Texture
  b: Texture
  tiled: boolean
  ms: number
}

export interface SkinMaterials {
  /** Materials/SkinLayers.mat. Empty = skip straight to the preview skin. */
  layers?: Material | null
  /** Materials/TriplanarSkinPreview.mat: the fallback, showing the hybrid. */
  preview?: Material | null
}

export interface AssembledSkin {
  /** The material actually on the model (the first visual's clone), else the preview material, else null. */
  material: Material | null
  skinA: Texture
  skinB: Texture
  mode: SkinMode
  /** How many RenderMeshVisuals got the skin (0 = none). */
  visuals: number
}

export interface WrappedModel {
  wrapper: SceneObject
  sizeCm: vec3
}

/** Fallback size when a model has nothing to measure (TUNING.model.targetSizeCm). */
const FALLBACK_SIZE_CM = 35
/** Grid of samples per side for nameTexture. */
const NAME_GRID = 16
/** Hue names, 30° bins centred on 0° (red), going round the wheel. */
const HUE_NAMES = ["EMBER", "RUST", "MUSTARD", "MOSS", "FERN", "MINT", "TEAL", "SKY", "COBALT", "VIOLET", "ORCHID", "ROSE"]

// ---------------------------------------------------------------------------
// Tiles
// ---------------------------------------------------------------------------

/** One catch → one seamless tile. Never throws: on failure the raw catch comes back with tiled false. */
export function makeTile(raw: Texture): SkinTile {
  const started = Date.now()
  try {
    const result = makeSeamlessTile(raw)
    return {texture: result.texture, tiled: true, ms: Date.now() - started}
  } catch (error) {
    const text = shortError(error)
    print(`${TAG} tile failed, keeping the raw catch: ${text}`)
    return {texture: raw, tiled: false, ms: Date.now() - started, error: text}
  }
}

/**
 * Combines two makeTile results into SkinTiles: tiled only if both tiled, otherwise both raw catches (so the layered
 * material's single mirror flag fits both layers). Logs one line. Use it when the tiles are made on separate frames.
 */
export function pairTiles(rawA: Texture, rawB: Texture, tileA: SkinTile, tileB: SkinTile): SkinTiles {
  const tiled = !!tileA && !!tileB && tileA.tiled && tileB.tiled
  const ms = (tileA ? tileA.ms : 0) + (tileB ? tileB.ms : 0)
  const tiles: SkinTiles = {
    a: tiled ? tileA.texture : rawA,
    b: tiled ? tileB.texture : rawB,
    tiled,
    ms,
  }
  const error = (tileA && tileA.error) || (tileB && tileB.error) || "no tile"
  print(`${TAG} tiles ${ms} ms (${tiled ? "tiled" : "raw: " + error})`)
  return tiles
}

/** Both catches → tiles, now. Never throws (see pairTiles for the both-or-neither rule). */
export function makeTiles(rawA: Texture, rawB: Texture): SkinTiles {
  return pairTiles(rawA, rawB, makeTile(rawA), makeTile(rawB))
}

// ---------------------------------------------------------------------------
// Skin on the model
// ---------------------------------------------------------------------------

/**
 * Skins every RenderMeshVisual under `model`. SkinLayers with the two tiles (mirror on if they're raw catches) when a
 * layers material is given and it skins at least one visual; else the hybrid on the triplanar preview material;
 * else nothing. Never throws: each failure is logged and falls to the next mode. The SkinLayers scroll defaults
 * (A (0.08, 0.03), B (−0.05, 0.06)) are left to the material.
 */
export function assembleSkin(
  model: SceneObject,
  tiles: SkinTiles,
  hybrid: Texture,
  materials: SkinMaterials,
  settings?: SkinLayerSettings,
  patternIndex?: number
): AssembledSkin {
  const skinA = tiles ? tiles.a : hybrid
  const skinB = tiles ? tiles.b : hybrid
  if (!usable(model)) {
    print(`${TAG} none: no model to skin`)
    return {material: usable(materials?.preview) ? materials.preview! : null, skinA, skinB, mode: "none", visuals: 0}
  }

  let mode: SkinMode = "none"
  let visuals = 0
  const layers = materials ? materials.layers : null
  if (usable(layers) && usable(skinA) && usable(skinB)) {
    try {
      const layerSettings: SkinLayerSettings = {tiling: 2, mirror: !(tiles && tiles.tiled)}
      if (settings) {
        for (const key of Object.keys(settings) as (keyof SkinLayerSettings)[]) {
          if (settings[key] !== undefined) (layerSettings as Record<string, unknown>)[key] = settings[key]
        }
      }
      const layerB = tiles && tiles.tiled ? patternedB(skinB, patternIndex) : skinB
      visuals = applySkinLayers(model, skinA, layerB, layers!, layerSettings)
      if (visuals > 0) mode = tiles && tiles.tiled ? "layers" : "layers-raw"
      else print(`${TAG} SkinLayers found no mesh; trying the preview skin`)
    } catch (error) {
      visuals = 0
      print(`${TAG} SkinLayers failed, trying the preview skin: ${shortError(error)}`)
    }
  }

  const preview = materials ? materials.preview : null
  if (mode === "none" && usable(preview)) {
    const texture = usable(hybrid) ? hybrid : skinA
    if (usable(texture)) {
      try {
        visuals = applyPreviewSkin(model, texture, preview!, {tiling: 2})
        if (visuals > 0) mode = "preview"
      } catch (error) {
        visuals = 0
        print(`${TAG} Preview skin failed: ${shortError(error)}`)
      }
    }
  }

  const onModel = firstMaterial(model)
  const material = onModel ?? (usable(preview) ? preview! : null)
  print(`${TAG} ${mode} skin on ${visuals} mesh${visuals === 1 ? "" : "es"}`)
  return {material, skinA, skinB, mode, visuals}
}

/**
 * Tile B with the splice's alpha pattern in its alpha channel, so SkinLayers splices A and B with the same pattern as
 * the hybrid (the shader reads an alpha under 0.99 as the mask). Only for a square seamless tile; anything else, or
 * any failure, keeps B as it is and the shader's procedural mask.
 */
function patternedB(skinB: Texture, patternIndex?: number): Texture {
  if (patternIndex === undefined || patternIndex < 0 || !usable(skinB)) return skinB
  try {
    const started = Date.now()
    const square = readSquare(skinB)
    const bytes = withPatternAlpha(square.bytes, square.size, patternIndex)
    if (!bytes) return skinB
    const texture = makeTexture(bytes, square.size)
    print(`${TAG} ${alphaPatternName(patternIndex)} pattern in tile B's alpha (${Date.now() - started} ms)`)
    return texture
  } catch (error) {
    print(`${TAG} pattern alpha failed, procedural mask: ${shortError(error)}`)
    return skinB
  }
}

/** getMaterial(0) of the first RenderMeshVisual under `root` (root first, then depth first), or null. */
function firstMaterial(root: SceneObject): Material | null {
  try {
    const visuals: RenderMeshVisual[] = []
    collectVisuals(root, visuals, 1)
    const visual = visuals[0]
    if (!visual || visual.getMaterialsCount() < 1) return null
    const material = visual.getMaterial(0)
    return usable(material) ? material : null
  } catch (error) {
    print(`${TAG} Could not read the model's material: ${shortError(error)}`)
    return null
  }
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/**
 * A one-word colour name for a texture: the mean RGB of a 16 × 16 grid over its centred square, to HSV. Greys are
 * CHALK, STONE or SOOT; colours get one of twelve 30° hue names. Any failure → "No. 01" style from fallbackIndex.
 */
export function nameTexture(tex: Texture, fallbackIndex: number): string {
  const fallback = "No. " + pad2(fallbackIndex)
  try {
    if (!usable(tex)) return fallback
    const mean = meanColour(tex)
    if (!mean) return fallback
    const r = mean.x
    const g = mean.y
    const b = mean.z
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const value = max
    const saturation = max > 0 ? (max - min) / max : 0
    if (saturation < 0.18) {
      if (value > 0.7) return "CHALK"
      if (value < 0.25) return "SOOT"
      return "STONE"
    }
    const delta = max - min
    let hue: number
    if (max === r) hue = 60 * (((g - b) / delta) % 6)
    else if (max === g) hue = 60 * ((b - r) / delta + 2)
    else hue = 60 * ((r - g) / delta + 4)
    if (hue < 0) hue += 360
    const bin = Math.floor(((hue + 15) % 360) / 30)
    return HUE_NAMES[Math.max(0, Math.min(HUE_NAMES.length - 1, bin))]
  } catch (error) {
    print(`${TAG} nameTexture failed: ${shortError(error)}`)
    return fallback
  }
}

/** Mean colour (0..1 per channel) of a NAME_GRID² sample grid over the centred square, or null. */
function meanColour(tex: Texture): vec3 | null {
  let source = tex
  let sampled = sampleGrid(source)
  if (!sampled) {
    // Not a ProceduralTexture (a GPU texture): copy it to the CPU first, as SkinMixer does.
    source = ProceduralTextureProvider.createFromTexture(tex)
    sampled = sampleGrid(source)
  }
  return sampled
}

/** Reads one row per grid line straight from a ProceduralTexture; null if it can't be read that way. */
function sampleGrid(tex: Texture): vec3 | null {
  try {
    const width = tex.getWidth()
    const height = tex.getHeight()
    if (!(width >= 1 && height >= 1)) return null
    const control = tex.control as ProceduralTextureProvider
    if (!control || typeof control.getPixels !== "function") return null
    const crop = Math.min(width, height)
    const x0 = Math.floor((width - crop) / 2)
    const y0 = Math.floor((height - crop) / 2)
    const row = new Uint8Array(width * 4)
    let r = 0
    let g = 0
    let b = 0
    for (let j = 0; j < NAME_GRID; j++) {
      const y = y0 + Math.min(crop - 1, Math.floor(((j + 0.5) * crop) / NAME_GRID))
      control.getPixels(0, y, width, 1, row)
      for (let i = 0; i < NAME_GRID; i++) {
        const x = x0 + Math.min(crop - 1, Math.floor(((i + 0.5) * crop) / NAME_GRID))
        const o = x * 4
        r += row[o]
        g += row[o + 1]
        b += row[o + 2]
      }
    }
    const n = NAME_GRID * NAME_GRID * 255
    return new vec3(r / n, g / n, b / n)
  } catch (error) {
    return null
  }
}

// ---------------------------------------------------------------------------
// Wrapper
// ---------------------------------------------------------------------------

/**
 * Measures the union world AABB of every RenderMeshVisual under `model` (call it while the model is enabled, e.g.
 * from MeshyUploadTest.onShapeLoaded), then creates `name` under `parent` at world (centre x, bottom y, centre z),
 * identity rotation, scale 1, and moves the model into it keeping its world pose. sizeCm = max − min. With nothing to
 * measure, the wrapper sits at the model's position and sizeCm is 35³ (logged).
 */
export function wrapModel(model: SceneObject, parent: SceneObject, name: string): WrappedModel {
  const wrapper = global.scene.createSceneObject(name && name.length > 0 ? name : "BR_Model")
  if (usable(parent)) wrapper.setParent(parent)
  const transform = wrapper.getTransform()

  const bounds = usable(model) ? measure(model) : null
  let sizeCm: vec3
  if (bounds) {
    const min = bounds.min
    const max = bounds.max
    transform.setWorldPosition(new vec3((min.x + max.x) / 2, min.y, (min.z + max.z) / 2))
    sizeCm = max.sub(min)
  } else {
    if (usable(model)) transform.setWorldPosition(model.getTransform().getWorldPosition())
    sizeCm = new vec3(FALLBACK_SIZE_CM, FALLBACK_SIZE_CM, FALLBACK_SIZE_CM)
    print(`${TAG} ${wrapper.name}: nothing to measure, using ${FALLBACK_SIZE_CM} cm`)
  }
  transform.setWorldRotation(quat.quatIdentity())
  transform.setWorldScale(vec3.one())

  if (usable(model)) model.setParentPreserveWorldTransform(wrapper)
  print(`${TAG} ${wrapper.name}: ${sizeCm.x.toFixed(1)} × ${sizeCm.y.toFixed(1)} × ${sizeCm.z.toFixed(1)} cm`)
  return {wrapper, sizeCm}
}

/** Union world AABB of the model's visuals (enabled ones if any are), or null if there's nothing sensible. */
function measure(model: SceneObject): {min: vec3; max: vec3} | null {
  const all: RenderMeshVisual[] = []
  collectVisuals(model, all, 0)
  if (all.length === 0) return null
  const enabled = all.filter((visual) => visual.isEnabledInHierarchy)
  const visuals = enabled.length > 0 ? enabled : all
  let min = new vec3(Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE)
  let max = new vec3(-Number.MAX_VALUE, -Number.MAX_VALUE, -Number.MAX_VALUE)
  for (const visual of visuals) {
    min = vec3.min(min, visual.worldAabbMin())
    max = vec3.max(max, visual.worldAabbMax())
  }
  const size = max.sub(min)
  const sane = (v: number) => isFinite(v) && v >= 0 && v < 1e6
  if (!sane(size.x) || !sane(size.y) || !sane(size.z) || size.x + size.y + size.z <= 0) return null
  return {min, max}
}

/** Every RenderMeshVisual under `root` (root included), depth first. `limit` > 0 stops after that many. */
function collectVisuals(root: SceneObject, out: RenderMeshVisual[], limit: number): void {
  const pending: SceneObject[] = [root]
  while (pending.length > 0) {
    const obj = pending.shift()!
    for (const visual of obj.getComponents("Component.RenderMeshVisual")) {
      out.push(visual)
      if (limit > 0 && out.length >= limit) return
    }
    for (let i = 0; i < obj.getChildrenCount(); i++) pending.push(obj.getChild(i))
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function usable<T>(value: T | null | undefined): boolean {
  return value !== undefined && value !== null && !isNull(value as unknown as object)
}

function pad2(n: number): string {
  const v = Math.max(0, Math.floor(isFinite(n) ? n : 0))
  return v < 10 ? "0" + v : String(v)
}

function shortError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.length > 140 ? text.substring(0, 140) + "…" : text
}
