/**
 * AlphaPatterns: Liam's splice patterns (Textures/AlphaPatterns, 512² greyscale). White is where the second catch (B)
 * shows, black the first (A). SkinMixer splices the hybrid through one, and SkinAssembly packs the same one into tile
 * B's alpha so the model's SkinLayers shader splices A and B with it too.
 *
 * Each pattern is read to the CPU once per size and cached (createFromTexture: call it from an UpdateEvent, a delayed
 * callback or a button, never from a camera frame callback). The mask is luminance × alpha, so a pattern drawn in the
 * colour channels or in the alpha channel both work. A pattern that fails to load is skipped and logged; with none,
 * callers fall back to their procedural masks.
 */

import {readSquare} from "../Skin/TilePixels"

const TAG = "[AlphaPatterns]"

/** Lens Studio only finds assets named by a string literal, so each one is its own requireAsset call. */
const LOADERS: {name: string; load: () => Texture}[] = [
  {name: "Bloop", load: () => requireAsset("../../Textures/AlphaPatterns/Bloop1.png") as Texture},
  {name: "Camo", load: () => requireAsset("../../Textures/AlphaPatterns/Camo.png") as Texture},
  {name: "Digi", load: () => requireAsset("../../Textures/AlphaPatterns/Digi.png") as Texture},
  {name: "DigiCamo", load: () => requireAsset("../../Textures/AlphaPatterns/DigiCamo.png") as Texture},
  {name: "Houndstooth", load: () => requireAsset("../../Textures/AlphaPatterns/Houndstooth.png") as Texture},
  {name: "Marble 11", load: () => requireAsset("../../Textures/AlphaPatterns/Marble11.png") as Texture},
  {name: "Marble 4", load: () => requireAsset("../../Textures/AlphaPatterns/Marble4.png") as Texture},
  {name: "Polka Dot", load: () => requireAsset("../../Textures/AlphaPatterns/PolkaDot.png") as Texture},
  {name: "Techno 14", load: () => requireAsset("../../Textures/AlphaPatterns/Techno14.png") as Texture},
  {name: "Techno 5", load: () => requireAsset("../../Textures/AlphaPatterns/Techno5.png") as Texture},
  {name: "Vein", load: () => requireAsset("../../Textures/AlphaPatterns/Vein2.png") as Texture},
]

/** How many patterns there are (some may still fail to load). */
export const ALPHA_PATTERN_COUNT = LOADERS.length

const textures: (Texture | null | undefined)[] = new Array(LOADERS.length).fill(undefined)
const masks = new Map<string, Float32Array>()

/** The pattern's name, for logs and the Director. */
export function alphaPatternName(index: number): string {
  const loader = LOADERS[wrapIndex(index)]
  return loader ? loader.name : "?"
}

/**
 * The pattern as a size² mask in 0..1 (1 = B), box-filtered down from the source. Null if it can't be read.
 * Cached per pattern and size.
 */
export function alphaPatternMask(index: number, size: number): Float32Array | null {
  const i = wrapIndex(index)
  const side = Math.max(1, Math.floor(size))
  const key = i + ":" + side
  const cached = masks.get(key)
  if (cached) return cached
  const texture = loadTexture(i)
  if (!texture) return null
  try {
    const started = Date.now()
    const source = readSquare(texture)
    const mask = resample(source.bytes, source.size, side)
    masks.set(key, mask)
    print(`${TAG} ${LOADERS[i].name} read at ${side}² in ${Date.now() - started} ms`)
    return mask
  } catch (error) {
    print(`${TAG} ${LOADERS[i].name} unreadable: ${String(error)}`)
    textures[i] = null
    return null
  }
}

/**
 * A copy of `tile` (RGBA bytes, size²) with the pattern in its alpha. Alpha is scaled to 0..250 so the SkinLayers
 * shader can tell a patterned B (alpha never above 0.98) from a plain opaque one (alpha 1, procedural mask).
 */
export function withPatternAlpha(tile: Uint8Array, size: number, index: number): Uint8Array | null {
  const mask = alphaPatternMask(index, size)
  if (!mask) return null
  const out = new Uint8Array(tile.length)
  out.set(tile)
  for (let i = 0, o = 3; i < size * size; i++, o += 4) out[o] = Math.round(mask[i] * 250)
  return out
}

function loadTexture(index: number): Texture | null {
  const known = textures[index]
  if (known !== undefined) return known
  try {
    const texture = LOADERS[index].load()
    textures[index] = texture && !isNull(texture) ? texture : null
  } catch (error) {
    print(`${TAG} ${LOADERS[index].name} missing: ${String(error)}`)
    textures[index] = null
  }
  return textures[index] ?? null
}

function wrapIndex(index: number): number {
  const n = LOADERS.length
  const i = Math.floor(isFinite(index) ? index : 0) % n
  return i < 0 ? i + n : i
}

/** RGBA bytes (from²) → luminance × alpha mask (to²), each output pixel the mean of its block of source pixels. */
function resample(bytes: Uint8Array, from: number, to: number): Float32Array {
  const mask = new Float32Array(to * to)
  const step = from / to
  for (let y = 0; y < to; y++) {
    const y0 = Math.floor(y * step)
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * step))
    for (let x = 0; x < to; x++) {
      const x0 = Math.floor(x * step)
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * step))
      let sum = 0
      let count = 0
      for (let sy = y0; sy < y1 && sy < from; sy++) {
        for (let sx = x0; sx < x1 && sx < from; sx++) {
          const o = (sy * from + sx) * 4
          const lum = (0.299 * bytes[o] + 0.587 * bytes[o + 1] + 0.114 * bytes[o + 2]) / 255
          sum += lum * (bytes[o + 3] / 255)
          count++
        }
      }
      mask[y * to + x] = count > 0 ? sum / count : 0
    }
  }
  return mask
}
