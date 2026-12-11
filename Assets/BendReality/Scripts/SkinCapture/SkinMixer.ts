/**
 * SkinMixer: turns the two textures SkinGrab collected into one skin. CPU, one-off (a 512² mix is roughly 262k
 * pixels, tens of milliseconds).
 *
 * Liam's alpha patterns (the default: one picked from the seed, see AlphaPatterns): A where the pattern is black, B
 * where it is white, mixed at the catches' size and the wrap edges cross-faded. If none loads, the pick falls back to
 * the procedural mixes below.
 * Organic mixes (the fallback pick, or asked for by name): camouflage (three-tone blotches), marble (swirled veins of both) and
 * patches (B creeping over A in ragged patches). Their masks come from noise that wraps at the edges, built at the
 * full size with no mirroring, and the edges are then cross-faded (TilePixels.blendWrapEdges), so the skin repeats
 * with no seams and no kaleidoscope.
 * Geometric mixes (checker, diagonal stripes, soft blobs; stripes is also in the random pick): the mask is made inside
 * one tile and laid out mirrored 2×2 (as is, flipped across, flipped down, flipped both), so opposite edges match.
 * Either way the result is ready for SkinPreview's triplanar tiling, the Meshy PNG upload and wall tiling. Give the
 * material that shows it a Repeat sampler.
 *
 * Inputs can be any Texture: SkinGrab's slots are CPU-readable ProceduralTextures already; anything else (a GPU-only
 * copyFrame fallback, an asset) is copied with ProceduralTextureProvider.createFromTexture first. Call it from an
 * UpdateEvent or a button callback, not from a camera frame callback (createFromTexture throws there).
 *
 * Seed: every random choice (the pattern when none is given, the mask's scale, phase, wobble and blobs) comes from one
 * seeded PRNG (mulberry32), so the same two textures with the same seed always make the same skin. Leave the seed
 * out for a fresh random one; getLastMix() says which seed was used, so the Director can pin it.
 */

import {blendWrapEdges} from "../Skin/TilePixels"
import {ALPHA_PATTERN_COUNT, alphaPatternMask, alphaPatternName} from "./AlphaPatterns"

export type MixPattern = "alpha" | "camo" | "marble" | "patches" | "checker" | "stripes" | "blobs"
/** The fallback pick when no alpha pattern loads: mostly the organic mixes, plus the original stripes. */
export const MIX_PATTERNS: MixPattern[] = ["camo", "marble", "patches", "stripes"]
/** Built at full size from wrapping noise (no mirroring). */
const ORGANIC: MixPattern[] = ["camo", "marble", "patches"]

/** What the last combineSkins call used. `ms` is -1 while a mix is running or if it threw. */
export interface MixInfo {
  pattern: MixPattern
  seed: number
  ms: number
  /** Which alpha pattern (AlphaPatterns index) when pattern is "alpha", else -1. */
  alphaIndex: number
}

type Pixels = {width: number; height: number; data: Uint8Array}

/** Largest seed drawn when none is given (2³¹ − 1). Any integer seed works. */
const SEED_RANGE = 2147483647
/** Mixed into the seed for the pattern pick, so the mask is the same whether the pattern was picked or given. */
const PATTERN_SALT = 0x9e3779b9

let lastMix: MixInfo = {pattern: MIX_PATTERNS[0], seed: 0, ms: -1, alphaIndex: -1}

/**
 * One seamless skin from two textures. `pattern` defaults to one picked from the seed, and each pattern takes its
 * scale and phase from the seed too. `size` is the output side in pixels (even, at least 8). `seed` pins every random
 * choice (same inputs + same seed = the same texture); leave it out for a random one.
 */
export function combineSkins(a: Texture, b: Texture, pattern?: MixPattern, size = 512, seed?: number): Texture {
  const started = Date.now()
  const usedSeed = seed !== undefined && seed !== null && isFinite(seed)
    ? Math.floor(seed)
    : Math.floor(Math.random() * SEED_RANGE)
  const side = Math.max(8, Math.floor(size / 2) * 2)
  const tile = side / 2
  const pick = mulberry32(usedSeed ^ PATTERN_SALT)
  const alphaPick = pick()
  if (pattern === undefined || pattern === "alpha") {
    const index = Math.min(ALPHA_PATTERN_COUNT - 1, Math.floor(alphaPick * ALPHA_PATTERN_COUNT))
    lastMix = {pattern: "alpha", seed: usedSeed, ms: -1, alphaIndex: index}
    const mask = alphaPatternMask(index, tile)
    if (mask) {
      const mixed = mixThrough(mask, squareAt(readPixels(a), tile), squareAt(readPixels(b), tile), tile)
      return finish(doubled(mixed, tile), side, "alpha", usedSeed, started, index)
    }
    print(`[SkinMixer] alpha pattern ${alphaPatternName(index)} unavailable: a procedural mix instead`)
  }
  const chosen = pattern !== undefined && pattern !== "alpha"
    ? pattern
    : MIX_PATTERNS[Math.min(MIX_PATTERNS.length - 1, Math.floor(pick() * MIX_PATTERNS.length))]
  lastMix = {pattern: chosen, seed: usedSeed, ms: -1, alphaIndex: -1}

  if (ORGANIC.indexOf(chosen) >= 0) {
    // Mixed at the catches' own size (tile, 256² for a 512² skin), then doubled: the same detail, a quarter the work.
    const organic = mixOrganic(chosen, squareAt(readPixels(a), tile), squareAt(readPixels(b), tile), tile,
      mulberry32(usedSeed))
    return finish(doubled(organic, tile), side, chosen, usedSeed, started)
  }

  const first = squareAt(readPixels(a), tile)
  const second = squareAt(readPixels(b), tile)
  const mask = makeMask(chosen, tile, mulberry32(usedSeed))

  // The tile: A where the mask is 0, B where it is 1, a soft edge between.
  const mixed = new Uint8Array(tile * tile * 4)
  for (let i = 0; i < tile * tile; i++) {
    const m = mask[i]
    const o = i * 4
    mixed[o] = first[o] + (second[o] - first[o]) * m
    mixed[o + 1] = first[o + 1] + (second[o + 1] - first[o + 1]) * m
    mixed[o + 2] = first[o + 2] + (second[o + 2] - first[o + 2]) * m
    mixed[o + 3] = 255
  }

  // Mirrored 2×2: each output pixel reads the tile flipped into its quadrant.
  const out = new Uint8Array(side * side * 4)
  for (let y = 0; y < side; y++) {
    const ty = y < tile ? y : side - 1 - y
    for (let x = 0; x < side; x++) {
      const tx = x < tile ? x : side - 1 - x
      const from = (ty * tile + tx) * 4
      const to = (y * side + x) * 4
      out[to] = mixed[from]
      out[to + 1] = mixed[from + 1]
      out[to + 2] = mixed[from + 2]
      out[to + 3] = 255
    }
  }
  return finish(out, side, chosen, usedSeed, started)
}

function finish(pixels: Uint8Array, side: number, pattern: MixPattern, seed: number, started: number,
  alphaIndex = -1): Texture {
  const result = ProceduralTextureProvider.createWithFormat(side, side, TextureFormat.RGBA8Unorm)
  ;(result.control as ProceduralTextureProvider).setPixels(0, 0, side, side, pixels)
  const ms = Date.now() - started
  lastMix = {pattern, seed, ms, alphaIndex}
  const name = alphaIndex >= 0 ? `${pattern} (${alphaPatternName(alphaIndex)})` : pattern
  print(`[SkinMixer] ${name} mix, ${side}² seed ${seed} in ${ms} ms`)
  return result
}

/** A and B (size² each) through a 0..1 mask (1 = B), then the wrap edges cross-faded so the skin repeats cleanly. */
function mixThrough(mask: Float32Array, first: Uint8Array, second: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size * size * 4)
  for (let i = 0, o = 0; i < size * size; i++, o += 4) {
    const m = mask[i]
    out[o] = first[o] + (second[o] - first[o]) * m
    out[o + 1] = first[o + 1] + (second[o + 1] - first[o + 1]) * m
    out[o + 2] = first[o + 2] + (second[o + 2] - first[o + 2]) * m
    out[o + 3] = 255
  }
  blendWrapEdges(out, size)
  return out
}

/** The noise field is built at this size (wrapping) and read with bilinear filtering: smooth, and 4× cheaper at 512². */
const FIELD_SIZE = 128

/**
 * Camouflage, marble or patches: A and B (side² each) through a mask from wrapping noise, then the wrap edges
 * cross-faded so the skin repeats with no seams. Every random draw comes from `rand`.
 */
function mixOrganic(pattern: MixPattern, first: Uint8Array, second: Uint8Array, size: number,
  rand: () => number): Uint8Array {
  const random = (low: number, high: number) => low + rand() * (high - low)
  const base = Math.floor(random(3, 5))
  const shape = fbmField(FIELD_SIZE, base, rand)
  const warp = fbmField(FIELD_SIZE, base, rand)
  // B's share of each pixel, and (camo only) how far into the dark blotches it is.
  let maskAt: (u: number, v: number) => number
  let shadeAt: (u: number, v: number) => number = () => 0

  if (pattern === "camo") {
    // Three tones with crisp, blotchy edges: A as the ground, B blotches, and dark blotches in shadow.
    const dark = fbmField(FIELD_SIZE, base + 1, rand)
    const ground = percentile(shape, random(0.42, 0.52))
    const shadow = percentile(dark, random(0.74, 0.82))
    const soft = 0.012
    maskAt = (u, v) => {
      const w = 0.08 * (sampleGrid(warp, FIELD_SIZE, u, v) - 0.5)
      return smoothstep(ground - soft, ground + soft, sampleGrid(shape, FIELD_SIZE, u + w, v - w))
    }
    shadeAt = (u, v) => smoothstep(shadow - soft, shadow + soft, sampleGrid(dark, FIELD_SIZE, u, v))
  } else if (pattern === "marble") {
    // Swirled veins: a wave across the tile (whole cycles, so it wraps) bent by the noise, softly blended.
    const cyclesX = Math.floor(random(1, 3))
    const cyclesY = Math.floor(random(1, 3)) * (rand() < 0.5 ? -1 : 1)
    const bend = random(1.2, 2.0)
    maskAt = (u, v) => {
      const n = sampleGrid(shape, FIELD_SIZE, u, v) + 0.5 * sampleGrid(warp, FIELD_SIZE, u, v)
      return smoothstep(-0.35, 0.35, Math.sin(Math.PI * 2 * (cyclesX * u + cyclesY * v + bend * n)))
    }
  } else {
    // Patches: B grows over A in ragged patches (about a third), with a fine broken edge.
    const grain = fbmField(FIELD_SIZE, base * 4, rand)
    const level = percentile(shape, random(0.6, 0.7))
    maskAt = (u, v) => {
      const w = 0.06 * (sampleGrid(warp, FIELD_SIZE, u, v) - 0.5)
      const f = sampleGrid(shape, FIELD_SIZE, u + w, v + w) + 0.08 * (sampleGrid(grain, FIELD_SIZE, u, v) - 0.5)
      return smoothstep(level - 0.02, level + 0.02, f)
    }
  }

  const out = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size
      const m = maskAt(u, v)
      const dim = 1 - 0.3 * shadeAt(u, v)
      const o = (y * size + x) * 4
      out[o] = (first[o] + (second[o] - first[o]) * m) * dim
      out[o + 1] = (first[o + 1] + (second[o + 1] - first[o + 1]) * m) * dim
      out[o + 2] = (first[o + 2] + (second[o + 2] - first[o + 2]) * m) * dim
      out[o + 3] = 255
    }
  }
  blendWrapEdges(out, size)
  return out
}

/** size² RGBA → (2·size)² RGBA, each pixel doubled (the GPU's filtering smooths it when shown). */
function doubled(pixels: Uint8Array, size: number): Uint8Array {
  const side = size * 2
  const out = new Uint8Array(side * side * 4)
  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, size * size)
  const outWords = new Uint32Array(out.buffer)
  for (let y = 0; y < side; y++) {
    const row = (y >> 1) * size
    const outRow = y * side
    for (let x = 0; x < side; x++) outWords[outRow + x] = words[row + (x >> 1)]
  }
  return out
}

/**
 * Wrapping fractal value noise, size² in 0..1: three octaves on lattices of `period`, 2× and 4× cells per side.
 * Every lattice wraps at the edge, so the field (and anything thresholded from it) tiles seamlessly.
 */
function fbmField(size: number, period: number, rand: () => number): Float32Array {
  const field = new Float32Array(size * size)
  const octaves = [{cells: period, weight: 0.55}, {cells: period * 2, weight: 0.3}, {cells: period * 4, weight: 0.15}]
  for (const octave of octaves) {
    const cells = Math.max(1, Math.floor(octave.cells))
    const lattice = new Float32Array(cells * cells)
    for (let i = 0; i < lattice.length; i++) lattice[i] = rand()
    for (let y = 0; y < size; y++) {
      const gy = (y / size) * cells
      const y0 = Math.floor(gy)
      const ty = fade(gy - y0)
      const r0 = (y0 % cells) * cells
      const r1 = ((y0 + 1) % cells) * cells
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * cells
        const x0 = Math.floor(gx)
        const tx = fade(gx - x0)
        const c0 = x0 % cells
        const c1 = (x0 + 1) % cells
        const top = lattice[r0 + c0] + (lattice[r0 + c1] - lattice[r0 + c0]) * tx
        const bottom = lattice[r1 + c0] + (lattice[r1 + c1] - lattice[r1 + c0]) * tx
        field[y * size + x] += (top + (bottom - top) * ty) * octave.weight
      }
    }
  }
  return field
}

/** Bilinear, wrapping read of a size² grid at (u, v) in tile units (any value: it wraps). */
function sampleGrid(grid: Float32Array, size: number, u: number, v: number): number {
  const gx = (u - Math.floor(u)) * size - 0.5
  const gy = (v - Math.floor(v)) * size - 0.5
  const x0 = Math.floor(gx)
  const y0 = Math.floor(gy)
  const tx = gx - x0
  const ty = gy - y0
  const xa = (x0 + size) % size
  const xb = (x0 + 1 + size) % size
  const ya = ((y0 + size) % size) * size
  const yb = ((y0 + 1 + size) % size) * size
  const top = grid[ya + xa] + (grid[ya + xb] - grid[ya + xa]) * tx
  const bottom = grid[yb + xa] + (grid[yb + xb] - grid[yb + xa]) * tx
  return top + (bottom - top) * ty
}

/** The value below which `share` of the field lies (from every 7th sample). */
function percentile(field: Float32Array, share: number): number {
  const sample: number[] = []
  for (let i = 0; i < field.length; i += 7) sample.push(field[i])
  sample.sort((p, q) => p - q)
  return sample[Math.max(0, Math.min(sample.length - 1, Math.floor(sample.length * share)))]
}

/** Quintic fade: smooth lattice interpolation with no creases. */
function fade(t: number): number {
  return t * t * t * (t * (6 * t - 15) + 10)
}

/** The pattern, seed, time and alpha pattern of the last combineSkins call (a copy). */
export function getLastMix(): MixInfo {
  return {pattern: lastMix.pattern, seed: lastMix.seed, ms: lastMix.ms, alphaIndex: lastMix.alphaIndex}
}

/** mulberry32: a tiny, fast 32-bit PRNG. Returns floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** RGBA bytes of any texture: straight from a ProceduralTexture, else from a CPU copy of it. */
function readPixels(texture: Texture): Pixels {
  const read = (source: Texture): Pixels => {
    const width = source.getWidth()
    const height = source.getHeight()
    const data = new Uint8Array(width * height * 4)
    ;(source.control as ProceduralTextureProvider).getPixels(0, 0, width, height, data)
    return {width, height, data}
  }
  try {
    return read(texture)
  } catch (error) {
    // Not a ProceduralTexture (a GPU texture): copy it to the CPU first.
    return read(ProceduralTextureProvider.createFromTexture(texture))
  }
}

/** The centred square of `source`, box-filtered (or stretched) to size×size. */
function squareAt(source: Pixels, size: number): Uint8Array {
  const crop = Math.min(source.width, source.height)
  const x0 = Math.floor((source.width - crop) / 2)
  const y0 = Math.floor((source.height - crop) / 2)
  const step = crop / size
  const taps = Math.max(1, Math.min(4, Math.floor(step)))
  const out = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0
      for (let ty = 0; ty < taps; ty++) {
        for (let tx = 0; tx < taps; tx++) {
          const px = x0 + Math.min(crop - 1, Math.floor((x + (tx + 0.5) / taps) * step))
          const py = y0 + Math.min(crop - 1, Math.floor((y + (ty + 0.5) / taps) * step))
          const i = (py * source.width + px) * 4
          r += source.data[i]
          g += source.data[i + 1]
          b += source.data[i + 2]
        }
      }
      const n = taps * taps
      const o = (y * size + x) * 4
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
      out[o + 3] = 255
    }
  }
  return out
}

/**
 * 0..1 per tile pixel: how much of B shows. Soft edges, a slight hand-drawn wobble, scale and phase from `rand`
 * (the seeded PRNG: every random draw goes through it, so a seed gives the same mask).
 */
function makeMask(pattern: MixPattern, size: number, rand: () => number): Float32Array {
  const mask = new Float32Array(size * size)
  const random = (low: number, high: number) => low + rand() * (high - low)
  const wobblePhase = random(0, Math.PI * 2)
  const wobble = (t: number) => 0.018 * Math.sin(t * Math.PI * 2 * 3 + wobblePhase)

  if (pattern === "blobs") {
    // Metaballs; the threshold is the field's median, so A and B each get about half.
    const blobs: {x: number; y: number; r: number}[] = []
    const count = Math.floor(random(6, 10))
    for (let i = 0; i < count; i++) blobs.push({x: random(0, 1), y: random(0, 1), r: random(0.12, 0.24)})
    const field = new Float32Array(size * size)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size
        const v = (y + 0.5) / size
        let f = 0
        for (const blob of blobs) {
          const dx = u - blob.x
          const dy = v - blob.y
          f += Math.exp(-(dx * dx + dy * dy) / (blob.r * blob.r))
        }
        field[y * size + x] = f
      }
    }
    const sample: number[] = []
    for (let i = 0; i < field.length; i += 17) sample.push(field[i])
    sample.sort((p, q) => p - q)
    const threshold = sample[Math.floor(sample.length / 2)]
    const soft = Math.max(0.02, threshold * 0.12)
    for (let i = 0; i < field.length; i++) mask[i] = smoothstep(threshold - soft, threshold + soft, field[i])
    return mask
  }

  // Checker and stripes: the sign of a wave, softened over about a pixel and a half.
  const cells = Math.floor(random(2, 5)) // per tile; the mirrored layout doubles them across the skin
  const phase = random(0, Math.PI * 2)
  const edge = (Math.PI * cells * 1.5) / size
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size + wobble((y + 0.5) / size)
      const v = (y + 0.5) / size + wobble((x + 0.5) / size)
      const wave = pattern === "checker"
        ? Math.sin(Math.PI * cells * u) * Math.sin(Math.PI * cells * v)
        : Math.sin(Math.PI * cells * (u + v) + phase)
      mask[y * size + x] = smoothstep(-edge, edge, wave)
    }
  }
  return mask
}

function smoothstep(low: number, high: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)))
  return t * t * (3 - 2 * t)
}
