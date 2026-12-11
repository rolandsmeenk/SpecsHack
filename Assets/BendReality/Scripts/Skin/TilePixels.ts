/**
 * TilePixels: the CPU pixel work behind a seamless, repeatable tile.
 *
 * Ported from Liam O'Neill's reprojection prototype, 10 Dec 2026.
 * Source: Assets/BendReality/Docs/Object Reprojection and Seamless Tile Handoff.md (appendix, TilePixels.ts).
 *
 * Local path (what runs tonight, through SeamlessTile.makeSeamlessTile):
 *   readSquare → cropForRepeat → makeReference → blendWrapEdges → makeTexture   (+ measureSeams for the log score)
 * Kept for the later AI refinement (Remote Service Gateway image edit; not wired up, see SeamlessTile.ts):
 *   prepareTile, finishTile, undoHalfShift (flat-swatch mode), matchesMaterial, measureSeams (acceptance checks).
 * Kept for a later cache or a stationary 3 × 3 preview: resizeTile, makeRepeatPreview.
 *
 * Changes from Liam's listing:
 *  - TILE_SIZE is 512, not 1024: our inputs are 256² catches, and Specs is slower than Preview. Liam tuned every
 *    pixel distance at 1024, so those now go through `scaled()` (× TILE_SIZE / 1024) and keep the same share of the
 *    tile: wrap collar 40 → 20 px, seam offsets ±16 → ±8, baseline ±80 → ±40, seam spans 2/8/24/64 → 2/4/12/32
 *    (2 is the floor: span 1 would compare the two pixels blendWrapEdges has just made identical), seam windows
 *    32 px sampled every 4 → 16 px every 2 (still 8 samples and 32 windows per edge, so "worst 10 %" means the same),
 *    materialStats stride 8 / reach 4 → 4 / 2 (same sample count). HALF, CROSS_RADIUS (54) and FEATHER (20) were
 *    already fractions of TILE_SIZE.
 *  - blendWrapEdges: Liam's collar was `40 * size / TILE_SIZE`, i.e. 40 px at whatever TILE_SIZE is. With TILE_SIZE
 *    at 512 that would double the band's share of the tile, so it is now 40 px per 1024 (20 at 512, 10 at 256).
 *  - makeReference (the bulk of the local cost) works out copySample's per-column and per-row terms once instead
 *    of per pixel, and copies straight through when the crop is already TILE_SIZE (a 512² SkinMixer hybrid). Same
 *    maths in the same order: checked byte-identical against Liam's per-pixel loop for crops of 16 to 2048 px, and
 *    about 2× faster in Node with the JIT off. copySample itself is unchanged (prepareTile and finishTile use it).
 *  - readSquare reads a ProceduralTexture directly and only copies other textures with createFromTexture (Liam's
 *    inputs were imported GPU images; ours are CPU-readable). Performance fix: no throwaway copy per tile, and
 *    procedural sources no longer hit createFromTexture's "throws right after capture() resolves" limit.
 *  - resizeTile throws on sizes it cannot box-filter (bigger than the tile or not a whole factor) instead of
 *    reading fractional offsets; makeRepeatPreview floors its source offsets for tile sizes that are not a
 *    multiple of 256. Both behave exactly as before for the sizes Liam used.
 */

const CHANNELS = 4;
/** Side of the finished tile in pixels. */
export const TILE_SIZE = 512;
/** The tile size Liam tuned his pixel distances at. */
const TUNED_SIZE = 1024;

/** A pixel distance Liam chose at 1024, at this TILE_SIZE (rounded, never below `minimum`). */
function scaled(pixels: number, minimum: number = 1): number {
    return Math.max(minimum, Math.round(pixels * TILE_SIZE / TUNED_SIZE));
}

export interface SquarePixels {
    size: number;
    bytes: Uint8Array;
}

export function cropForRepeat(source: SquarePixels): SquarePixels {
    let best = { x: 0, y: 0, size: source.size };
    let bestCost = Infinity;
    // Pick a square whose opposite edges already look alike before blending.
    for (const fraction of [1, 0.8, 0.6, 0.4]) {
        const size = Math.min(source.size, Math.max(16, Math.round(source.size * fraction)));
        const room = source.size - size;
        const origins = room > 0 ? [0, Math.round(room / 2), room] : [0];
        for (const y of origins) {
            for (const x of origins) {
                const penalty = (1 - fraction) * 8;
                const cost = cropEdgeCost(source, x, y, size) + penalty;
                if (cost < bestCost) {
                    best = { x, y, size };
                    bestCost = cost;
                }
            }
        }
    }
    if (best.size === source.size) return source;
    const bytes = new Uint8Array(best.size * best.size * CHANNELS);
    for (let row = 0; row < best.size; row++) {
        const start = offset(best.x, best.y + row, source.size);
        bytes.set(source.bytes.subarray(start, start + best.size * CHANNELS), row * best.size * CHANNELS);
    }
    return { size: best.size, bytes };
}

function cropEdgeCost(source: SquarePixels, x: number, y: number, size: number): number {
    const samplingStep = Math.max(1, Math.floor(size / 48));
    const margin = Math.min(size - 1, Math.floor(size * 0.02));
    let total = 0;
    let worst = 0;
    let samples = 0;
    for (let i = 0; i < size; i += samplingStep) {
        const horizontal = rgbDistance(source.bytes, offset(x + margin, y + i, source.size),
            offset(x + size - 1 - margin, y + i, source.size));
        const vertical = rgbDistance(source.bytes, offset(x + i, y + margin, source.size),
            offset(x + i, y + size - 1 - margin, source.size));
        total += horizontal + vertical;
        worst = Math.max(worst, horizontal, vertical);
        samples += 2;
    }
    return total / samples + 0.15 * worst;
}

function rgbDistance(bytes: Uint8Array, a: number, b: number): number {
    return (Math.abs(bytes[a] - bytes[b]) + Math.abs(bytes[a + 1] - bytes[b + 1])
        + Math.abs(bytes[a + 2] - bytes[b + 2])) / 3;
}

/**
 * The centred square of any texture as RGBA bytes. A ProceduralTexture (SkinGrab's slots, SkinMixer's hybrid, a
 * makeTexture tile) is read directly, with no copy. Any other texture is copied to the CPU first with
 * ProceduralTextureProvider.createFromTexture, which throws inside a camera onNewFrame callback and right after
 * capture() resolves: for a GPU texture, defer this to the next UpdateEvent or a DelayedCallbackEvent.
 */
export function readSquare(texture: Texture): SquarePixels {
    const width = texture.getWidth();
    const height = texture.getHeight();
    const size = Math.min(width, height);
    if (size < 1) {
        throw new Error("The source image is empty.");
    }
    const bytes = new Uint8Array(size * size * CHANNELS);
    const x = Math.floor((width - size) / 2);
    const y = Math.floor((height - size) / 2);
    const control = texture.control;
    if (control && control.isOfType(ProceduralTextureProvider.getTypeName())) {
        try {
            (control as ProceduralTextureProvider).getPixels(x, y, size, size, bytes);
            return { size, bytes };
        } catch (error) {
            // Not readable as RGBA8 bytes (another format): fall through to an RGBA8 copy.
        }
    }
    const copy = ProceduralTextureProvider.createFromTexture(texture);
    (copy.control as ProceduralTextureProvider).getPixels(x, y, size, size, bytes);
    return { size, bytes };
}

export function makeTexture(bytes: Uint8Array, size: number = TILE_SIZE): Texture {
    const texture = ProceduralTextureProvider.createWithFormat(size, size, TextureFormat.RGBA8Unorm);
    const writer = texture.control as ProceduralTextureProvider;
    writer.setPixels(0, 0, size, size, bytes);
    return texture;
}

function offset(x: number, y: number, size: number): number {
    return (y * size + x) * CHANNELS;
}

function copySample(source: SquarePixels, x: number, y: number, target: Uint8Array, index: number): void {
    const max = source.size - 1;
    const sx = Math.max(0, Math.min(max, (x + 0.5) * source.size / TILE_SIZE - 0.5));
    const sy = Math.max(0, Math.min(max, (y + 0.5) * source.size / TILE_SIZE - 0.5));
    const x0 = Math.floor(sx);
    const y0 = Math.floor(sy);
    const x1 = Math.min(x0 + 1, max);
    const y1 = Math.min(y0 + 1, max);
    const weightX = sx - x0;
    const weightY = sy - y0;
    const lowerLeft = offset(x0, y0, source.size);
    const lowerRight = offset(x1, y0, source.size);
    const upperLeft = offset(x0, y1, source.size);
    const upperRight = offset(x1, y1, source.size);
    for (let channel = 0; channel < CHANNELS; channel++) {
        const lower = source.bytes[lowerLeft + channel] * (1 - weightX) + source.bytes[lowerRight + channel] * weightX;
        const upper = source.bytes[upperLeft + channel] * (1 - weightX) + source.bytes[upperRight + channel] * weightX;
        target[index + channel] = Math.round(lower * (1 - weightY) + upper * weightY);
    }
}

const HALF = TILE_SIZE / 2;
/** Half-width of the flat-swatch edit cross: 108 px at 1024 (216 wide), 54 at 512. */
const CROSS_RADIUS = Math.round(TILE_SIZE * 0.105);
/** Feather where the edited cross meets the shifted source: 41 px at 1024, 20 at 512. */
const FEATHER = Math.round(TILE_SIZE * 0.04);

/** The source resampled (bilinear) to TILE_SIZE × TILE_SIZE, alpha forced opaque. */
export function makeReference(source: SquarePixels): Uint8Array {
    const result = new Uint8Array(TILE_SIZE * TILE_SIZE * CHANNELS);
    if (source.size === TILE_SIZE) {
        // Same size: copySample's weights are all exactly 0 here, so a straight copy is byte-identical.
        result.set(source.bytes.subarray(0, result.length));
        for (let index = 3; index < result.length; index += CHANNELS) result[index] = 255;
        return result;
    }
    // copySample's bilinear maths, with the per-column and per-row terms worked out once instead of per pixel.
    // Same expressions in the same order, so the bytes are identical; about 2× faster without a JIT.
    const axis = sampleAxis(source.size);
    const bytes = source.bytes;
    const rowBytes = source.size * CHANNELS;
    let index = 0;
    for (let y = 0; y < TILE_SIZE; y++) {
        const lowerRow = axis.low[y] * rowBytes;
        const upperRow = axis.high[y] * rowBytes;
        const weightY = axis.weight[y];
        for (let x = 0; x < TILE_SIZE; x++) {
            const left = axis.low[x] * CHANNELS;
            const right = axis.high[x] * CHANNELS;
            const weightX = axis.weight[x];
            for (let channel = 0; channel < 3; channel++) {
                const lower = bytes[lowerRow + left + channel] * (1 - weightX) + bytes[lowerRow + right + channel] * weightX;
                const upper = bytes[upperRow + left + channel] * (1 - weightX) + bytes[upperRow + right + channel] * weightX;
                result[index + channel] = Math.round(lower * (1 - weightY) + upper * weightY);
            }
            result[index + 3] = 255;
            index += CHANNELS;
        }
    }
    return result;
}

/** For each output column (or row) of the tile: copySample's two source pixels and the weight of the second. */
function sampleAxis(sourceSize: number): { low: Int32Array; high: Int32Array; weight: Float64Array } {
    const max = sourceSize - 1;
    const low = new Int32Array(TILE_SIZE);
    const high = new Int32Array(TILE_SIZE);
    const weight = new Float64Array(TILE_SIZE);
    for (let i = 0; i < TILE_SIZE; i++) {
        const s = Math.max(0, Math.min(max, (i + 0.5) * sourceSize / TILE_SIZE - 0.5));
        const first = Math.floor(s);
        low[i] = first;
        high[i] = Math.min(first + 1, max);
        weight[i] = s - first;
    }
    return { low, high, weight };
}

function seamDistance(x: number, y: number): number {
    return Math.min(Math.abs(x + 0.5 - HALF), Math.abs(y + 0.5 - HALF));
}

/**
 * AI flat-swatch mode: the source shifted by half a tile on both axes (the joins move to the centre) and an edit
 * mask that is transparent (editable) on a cross over those joins and opaque everywhere else.
 */
export function prepareTile(source: SquarePixels): { base: Uint8Array; mask: Uint8Array } {
    const base = new Uint8Array(TILE_SIZE * TILE_SIZE * CHANNELS);
    const mask = new Uint8Array(base.length);
    mask.fill(255);
    for (let y = 0; y < TILE_SIZE; y++) {
        for (let x = 0; x < TILE_SIZE; x++) {
            const index = offset(x, y, TILE_SIZE);
            copySample(source, (x + HALF) % TILE_SIZE, (y + HALF) % TILE_SIZE, base, index);
            base[index + 3] = 255;
            mask[index + 3] = seamDistance(x, y) < CROSS_RADIUS ? 0 : 255;
        }
    }
    return { base, mask };
}

/** AI flat-swatch mode: feathers the edited cross into the shifted base, then reconciles the wrap edges. */
export function finishTile(base: Uint8Array, edited: SquarePixels): Uint8Array {
    const result = base.slice();
    const sample = new Uint8Array(CHANNELS);
    for (let y = 0; y < TILE_SIZE; y++) {
        for (let x = 0; x < TILE_SIZE; x++) {
            const distance = seamDistance(x, y);
            if (distance >= CROSS_RADIUS) continue;
            const fade = Math.min(1, (CROSS_RADIUS - distance) / FEATHER);
            const weight = fade * fade * (3 - 2 * fade);
            const index = offset(x, y, TILE_SIZE);
            copySample(edited, x, y, sample, 0);
            for (let channel = 0; channel < 3; channel++) {
                result[index + channel] = Math.round(base[index + channel] * (1 - weight) + sample[channel] * weight);
            }
        }
    }
    blendWrapEdges(result);
    return result;
}

/** AI flat-swatch mode: undoes prepareTile's half-tile shift. */
export function undoHalfShift(bytes: Uint8Array): Uint8Array {
    const result = new Uint8Array(bytes.length);
    const halfRow = HALF * CHANNELS;
    const row = TILE_SIZE * CHANNELS;
    for (let y = 0; y < TILE_SIZE; y++) {
        const source = ((y + HALF) % TILE_SIZE) * row;
        const target = y * row;
        result.set(bytes.subarray(source + halfRow, source + row), target);
        result.set(bytes.subarray(source, source + halfRow), target + halfRow);
    }
    return result;
}

/** Liam's wrap collar: 40 px per 1024 px of tile, on each side of both wrap axes. */
const WRAP_COLLAR_PER_1024 = 40;

/**
 * Makes opposite edges meet: a cosine falloff over a collar on each side of both wrap axes. Pairwise blending makes
 * the outermost opposing pixels identical and handles the corners across both axes. In place.
 */
export function blendWrapEdges(bytes: Uint8Array, size: number = TILE_SIZE): void {
    const collar = Math.max(1, Math.round(WRAP_COLLAR_PER_1024 * size / TUNED_SIZE));
    for (let line = 0; line < size; line++) {
        for (let inset = 0; inset < collar; inset++) {
            const far = size - 1 - inset;
            const weight = 0.25 * (1 + Math.cos(Math.PI * inset / collar));
            blendPair(bytes, offset(inset, line, size), offset(far, line, size), weight);
        }
    }
    for (let line = 0; line < size; line++) {
        for (let inset = 0; inset < collar; inset++) {
            const far = size - 1 - inset;
            const weight = 0.25 * (1 + Math.cos(Math.PI * inset / collar));
            blendPair(bytes, offset(line, inset, size), offset(line, far, size), weight);
        }
    }
}

/** Offsets either side of the wrap line that are also scored (±16 px at 1024). */
const SEAM_CUT_OFFSET = scaled(16);
/** How far from each cut the "normal" baseline windows sit (80 px at 1024). */
const SEAM_BASELINE_OFFSET = scaled(80);
/** Spans compared across each cut (2, 8, 24, 64 px at 1024). Never below 2: span 1 at the wrap line would compare
 *  the two outermost pixels, which blendWrapEdges has made identical. */
const SEAM_SPANS = [2, 8, 24, 64].map(span => scaled(span, 2));
/** Window along the edge (32 px at 1024) and the step between samples in it (4 px at 1024). */
const SEAM_WINDOW = scaled(32);
const SEAM_WINDOW_STEP = scaled(4);
const SEAM_WINDOW_SAMPLES = Math.ceil(SEAM_WINDOW / SEAM_WINDOW_STEP);

/**
 * Seam score of a tile: 0 = no join stands out from its surroundings; higher is worse. Scores X and Y joins in
 * windows at several spans, relative to nearby baseline windows, and averages the worst 10 % so a short broken
 * feature counts even if the rest of the edge is clean. `includeMaskedCross` also scores the two edges of the
 * flat-swatch edit cross (AI swatch mode only).
 */
export function measureSeams(bytes: Uint8Array, includeMaskedCross: boolean): number {
    const cuts = includeMaskedCross
        ? [-CROSS_RADIUS, -SEAM_CUT_OFFSET, 0, SEAM_CUT_OFFSET, CROSS_RADIUS]
        : [-SEAM_CUT_OFFSET, 0, SEAM_CUT_OFFSET];
    const costs: number[] = [];
    for (const axis of ["x", "y"] as const) {
        for (const span of SEAM_SPANS) {
            for (let start = 0; start < TILE_SIZE; start += SEAM_WINDOW) {
                for (const cut of cuts) {
                    const baseline = (windowCost(bytes, axis, cut - SEAM_BASELINE_OFFSET, span, start)
                        + windowCost(bytes, axis, cut + SEAM_BASELINE_OFFSET, span, start)) / 2;
                    const excess = windowCost(bytes, axis, cut, span, start) - baseline;
                    costs.push(Math.max(0, excess - 1) / (6 + baseline));
                }
            }
        }
    }
    // Score the strongest local discontinuities rather than averaging them away.
    const count = Math.ceil(costs.length / 10);
    return costs.sort((a, b) => b - a).slice(0, count).reduce((sum, cost) => sum + cost, 0) / count;
}

/**
 * AI acceptance: does `candidate` still look like the same material as `reference`? Mean colour within 36 levels
 * per channel on average, and at least 30 % of the reference's local surface detail.
 */
export function matchesMaterial(reference: Uint8Array, candidate: Uint8Array): boolean {
    const expected = materialStats(reference);
    const actual = materialStats(candidate);
    const colorDistance = expected.mean.reduce((sum, value, index) => sum + Math.abs(value - actual.mean[index]), 0) / 3;
    return colorDistance <= 36 && actual.detail >= expected.detail * 0.3;
}

/** Sample stride (8 px at 1024) and the reach of the local-detail difference (4 px at 1024). */
const MATERIAL_STEP = scaled(8);
const MATERIAL_REACH = scaled(4);

function materialStats(bytes: Uint8Array): { mean: number[]; detail: number } {
    const mean = [0, 0, 0];
    let detail = 0;
    let count = 0;
    for (let y = MATERIAL_REACH; y < TILE_SIZE - MATERIAL_REACH; y += MATERIAL_STEP) {
        for (let x = MATERIAL_REACH; x < TILE_SIZE - MATERIAL_REACH; x += MATERIAL_STEP) {
            const center = offset(x, y, TILE_SIZE);
            for (let channel = 0; channel < 3; channel++) mean[channel] += bytes[center + channel];
            detail += rgbDistance(bytes, center, offset(x + MATERIAL_REACH, y, TILE_SIZE));
            detail += rgbDistance(bytes, center, offset(x, y + MATERIAL_REACH, TILE_SIZE));
            count++;
        }
    }
    return { mean: mean.map(channel => channel / count), detail: detail / (2 * count) };
}

function wrap(pixel: number): number {
    return (pixel + TILE_SIZE) % TILE_SIZE;
}

function windowCost(bytes: Uint8Array, axis: "x" | "y", cut: number, span: number, start: number): number {
    const left = wrap(cut - Math.ceil(span / 2));
    const right = wrap(left + span);
    const stride = axis === "x" ? TILE_SIZE * CHANNELS : CHANNELS;
    let sum = 0;
    for (let along = start; along < start + SEAM_WINDOW; along += SEAM_WINDOW_STEP) {
        const a = axis === "x" ? offset(left, along, TILE_SIZE) : offset(along, left, TILE_SIZE);
        const b = axis === "x" ? offset(right, along, TILE_SIZE) : offset(along, right, TILE_SIZE);
        sum += rgbDistance(bytes, a, b);
        for (let channel = 0; channel < 3; channel++) {
            const gradientA = bytes[a + stride + channel] - bytes[a + channel];
            const gradientB = bytes[b + stride + channel] - bytes[b + channel];
            sum += Math.abs(gradientA - gradientB) / 6;
        }
    }
    return sum / SEAM_WINDOW_SAMPLES;
}

/**
 * Box-filters a TILE_SIZE tile down to `size` (for a cache that cannot hold the full tile). `size` must divide
 * TILE_SIZE: with TILE_SIZE at 512, Liam's cache ladder 1024/512/256/128 becomes 512/256/128.
 */
export function resizeTile(bytes: Uint8Array, size: number): Uint8Array {
    if (size < 1 || size > TILE_SIZE || TILE_SIZE % size !== 0) {
        throw new Error("resizeTile can only shrink a " + TILE_SIZE + "px tile by a whole factor, not to " + size + "px.");
    }
    const reduced = new Uint8Array(size * size * CHANNELS);
    const step = TILE_SIZE / size;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const target = offset(x, y, size);
            for (let channel = 0; channel < 3; channel++) {
                let sum = 0;
                for (let dy = 0; dy < step; dy++) {
                    for (let dx = 0; dx < step; dx++) {
                        sum += bytes[offset(x * step + dx, y * step + dy, TILE_SIZE) + channel];
                    }
                }
                reduced[target + channel] = Math.round(sum / (step * step));
            }
            reduced[target + 3] = 255;
        }
    }
    return reduced;
}

/** A stationary 3 × 3 repeat of a tile (at most 256 px per repeat, so 768² at most), for checking joins by eye. */
export function makeRepeatPreview(bytes: Uint8Array, tileSize: number = TILE_SIZE): Texture {
    const repeatSize = Math.min(256, tileSize);
    const size = repeatSize * 3;
    const result = new Uint8Array(size * size * CHANNELS);
    const step = tileSize / repeatSize;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const start = offset(Math.floor((x % repeatSize) * step), Math.floor((y % repeatSize) * step), tileSize);
            result.set(bytes.subarray(start, start + CHANNELS), offset(x, y, size));
        }
    }
    const texture = ProceduralTextureProvider.createWithFormat(size, size, TextureFormat.RGBA8Unorm);
    const writer = texture.control as ProceduralTextureProvider;
    writer.setPixels(0, 0, size, size, result);
    return texture;
}

function blendPair(bytes: Uint8Array, first: number, second: number, weight: number): void {
    for (let channel = 0; channel < 3; channel++) {
        const a = bytes[first + channel];
        const b = bytes[second + channel];
        bytes[first + channel] = Math.round(a * (1 - weight) + b * weight);
        bytes[second + channel] = Math.round(b * (1 - weight) + a * weight);
    }
}
