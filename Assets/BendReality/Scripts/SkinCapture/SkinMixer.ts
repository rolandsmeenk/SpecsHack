/**
 * SkinMixer: turns the two textures SkinGrab collected into one skin. CPU, one-off (a 512² mix is roughly 262k
 * pixels, tens of milliseconds).
 *
 * A and B are mixed through a mask (checker, diagonal stripes or soft blobs) inside one tile, and the tile is laid out
 * mirrored 2×2 (as is, flipped across, flipped down, flipped both). Opposite edges then always match, so the result
 * repeats with no seams: ready for SkinPreview's triplanar tiling, the Meshy PNG upload and wall tiling. Give the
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

export type MixPattern = "checker" | "stripes" | "blobs"
export const MIX_PATTERNS: MixPattern[] = ["checker", "stripes", "blobs"]

/** What the last combineSkins call used. `ms` is -1 while a mix is running or if it threw. */
export interface MixInfo {
  pattern: MixPattern
  seed: number
  ms: number
}

type Pixels = {width: number; height: number; data: Uint8Array}

/** Largest seed drawn when none is given (2³¹ − 1). Any integer seed works. */
const SEED_RANGE = 2147483647
/** Mixed into the seed for the pattern pick, so the mask is the same whether the pattern was picked or given. */
const PATTERN_SALT = 0x9e3779b9

let lastMix: MixInfo = {pattern: MIX_PATTERNS[0], seed: 0, ms: -1}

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
  const chosen = pattern ?? MIX_PATTERNS[Math.min(MIX_PATTERNS.length - 1, Math.floor(pick() * MIX_PATTERNS.length))]
  lastMix = {pattern: chosen, seed: usedSeed, ms: -1}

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
  const result = ProceduralTextureProvider.createWithFormat(side, side, TextureFormat.RGBA8Unorm)
  ;(result.control as ProceduralTextureProvider).setPixels(0, 0, side, side, out)
  const ms = Date.now() - started
  lastMix = {pattern: chosen, seed: usedSeed, ms}
  print(`[SkinMixer] ${chosen} mix, ${side}² seed ${usedSeed} in ${ms} ms`)
  return result
}

/** The pattern, seed and time of the last combineSkins call (a copy). */
export function getLastMix(): MixInfo {
  return {pattern: lastMix.pattern, seed: lastMix.seed, ms: lastMix.ms}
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
