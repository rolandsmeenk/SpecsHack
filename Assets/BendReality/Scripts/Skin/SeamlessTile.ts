/**
 * SeamlessTile: one caught texture → one seamless TILE_SIZE² (512²) tile, made locally on the CPU. No network, no AI.
 *
 * Ported from Liam O'Neill's reprojection prototype, 10 Dec 2026: the local branch of his AiTileTest.generateTile
 * (Assets/BendReality/Docs/Object Reprojection and Seamless Tile Handoff.md, sections 5 and appendix).
 *
 *   readSquare → cropForRepeat → makeReference → blendWrapEdges → makeTexture        (all in ./TilePixels)
 *
 * 1. readSquare reads the centred square of the source. A ProceduralTexture (SkinGrab's 256² slots, SkinMixer's 512²
 *    hybrid) is read directly; any other texture (GPU-only) is copied first with createFromTexture.
 * 2. cropForRepeat picks the square (100 / 80 / 60 / 40 % of the side, up to nine positions each) whose opposite
 *    edges already look most alike.
 * 3. makeReference resamples that crop (bilinear) to 512², alpha opaque.
 * 4. blendWrapEdges cosine-blends a 20 px collar on each side of both wrap axes, so opposite edges meet.
 * 5. makeTexture uploads it as a CPU-readable RGBA8 ProceduralTexture.
 *
 * SkinGrab slots and the hybrid can be tiled from anywhere. A GPU texture goes through createFromTexture, which
 * throws inside a camera onNewFrame callback and right after capture() resolves (so also straight after an
 * `await session.capture()` in a tap handler): defer those to the next UpdateEvent or a DelayedCallbackEvent.
 * It runs synchronously on the main thread.
 *
 * Cost: measured in Node with the JIT off (a stand-in for an interpreter) at about 0.1 s per tile, against about
 * 0.7 s for Liam's 1024 path, which took about 1.4 s in Preview. Expect roughly 0.2 s in Preview and a few
 * tenths of a second on Specs, plus the GPU readback in step 1. Not yet measured in Lens Studio or on device: the
 * "[Tile] … ms" log line gives the real number. Run it once per catch, not per frame.
 *
 * Showing it: the tile is meant to repeat, so the sampler that shows it wants Repeat on U and V
 * (Liam: `sampler.wrapU = WrapMode.Repeat; sampler.wrapV = WrapMode.Repeat;`). His shader scrolls it with
 * `fract(time * speed)` and leaves the wrapping to the sampler.
 */

import { blendWrapEdges, cropForRepeat, makeReference, makeTexture, measureSeams, readSquare, TILE_SIZE } from "./TilePixels";
import type { SquarePixels } from "./TilePixels";

export interface SeamlessTileResult {
    /** CPU-readable TILE_SIZE² RGBA8 ProceduralTexture. Show it through a Repeat sampler. */
    texture: Texture;
    /** The tile's RGBA bytes, row by row (size × size × 4). The texture has its own copy, so editing these does
     *  not change it. Keep them for the AI acceptance checks, a cache or a 3 × 3 makeRepeatPreview. */
    bytes: Uint8Array;
    /** Side in pixels (TILE_SIZE, 512). */
    size: number;
    /** measureSeams score of the tile (photo mode): 0 = no join stands out, higher is worse. */
    seamScore: number;
    /** Milliseconds the whole call took, readback included. */
    ms: number;
}

/**
 * Makes a seamless, repeatable 512² tile from `source` (any size, any texture; rectangles use their centred square).
 * Throws a clear Error when there is nothing to work with: no texture, a 0 × 0 texture (not loaded yet), pixels
 * that read back fully transparent black (a failed GPU readback), or a readback that throws.
 */
export function makeSeamlessTile(source: Texture): SeamlessTileResult {
    if (isNull(source)) {
        throw new Error("[Tile] makeSeamlessTile needs a source texture; it got " + source + ".");
    }
    const width = source.getWidth();
    const height = source.getHeight();
    if (!(Math.min(width, height) >= 1)) {
        throw new Error("[Tile] The source texture is empty (" + width + " × " + height + "). Has it finished loading?");
    }

    const started = Date.now();
    let square: SquarePixels;
    try {
        square = readSquare(source);
    } catch (error) {
        throw new Error("[Tile] Could not read the source pixels: " + String(error)
            + ". If the source is a GPU texture, it is copied with createFromTexture, which throws inside a camera "
            + "onNewFrame callback and right after capture() resolves; defer this call to the next UpdateEvent or a "
            + "DelayedCallbackEvent.");
    }
    if (isBlank(square.bytes)) {
        throw new Error("[Tile] The source read back as fully transparent black (" + square.size + "² of zeros). "
            + "The GPU readback probably failed, or the catch is empty.");
    }

    const patch = cropForRepeat(square);
    const bytes = makeReference(patch);
    blendWrapEdges(bytes);
    const seamScore = measureSeams(bytes, false);
    const texture = makeTexture(bytes);
    const ms = Date.now() - started;
    print("[Tile] " + TILE_SIZE + "px in " + ms + " ms, seam " + seamScore.toFixed(3));

    // TODO(AI refinement): this local tile is final for now. See the block below for where Liam's one-shot
    // gateway edit would take over, after the caller has already applied this tile.
    return { texture, bytes, size: TILE_SIZE, seamScore, ms };
}

/** True if every byte is 0: nothing was read (an opaque black catch still has alpha 255, so it passes). */
function isBlank(bytes: Uint8Array): boolean {
    for (let index = 0; index < bytes.length; index++) {
        if (bytes[index] !== 0) return false;
    }
    return true;
}

/*
 * ─── AI refinement: switched off on purpose (TODO for later) ───────────────────────────────────────────────────
 *
 * Why it is off: Liam's refinement is one OpenAI image edit through Snap's Remote Service Gateway. That needs the
 * Remote Service Gateway package and a RemoteServiceGatewayCredentials component holding an OpenAI gateway token,
 * and Lens Studio saves that token into Scene.scene. This repo is public, so the token would leak. The package is
 * not installed and nothing here imports it. Turn it on only with a credential workflow that keeps the token out of
 * git.
 *
 * Where it plugs in (Liam's AiTileTest.generateTile, after the local tile; all helpers already exist in TilePixels):
 *   0. const local = makeSeamlessTile(src) and APPLY local.texture first. Never make the player wait on the network,
 *      and keep the local tile if anything below fails (missing token, timeout, empty reply, decode error).
 *   1. Photo / "rebuild from reference" mode (right for camera catches):
 *        reference = makeReference(readSquare(src));
 *        edited    = await edit(reference, new Uint8Array(reference.length), REFERENCE_PROMPT);  // see-through mask:
 *        refined   = makeReference(readSquare(edited));                                          // edit everything
 *      Flat-swatch mode (only repair the joins):
 *        { base, mask } = prepareTile(cropForRepeat(readSquare(src)));
 *        edited  = await edit(base, mask, SEAM_PROMPT);
 *        refined = undoHalfShift(finishTile(base, readSquare(edited)));
 *      In swatch mode compare against measureSeams(local.bytes, true), not local.seamScore (that is photo mode).
 *   2. blendWrapEdges(refined).
 *   3. Acceptance (Liam's checks): matchesMaterial(local.bytes, refined) must pass (mean colour within 36 levels,
 *      at least 30 % of the detail), and measureSeams(refined, swatchMode) must beat the local score by more than
 *      0.03. Otherwise keep the local tile and log which check failed.
 *   4. edit(): encode image and mask to PNG one after the other (Specs texture encodes must be sequential), then
 *      OpenAI.imagesEdit({ model: "gpt-image-2", prompt, image, mask, n: 1, size: "1024x1024" }) and decode
 *      data[0].b64_json with Base64.decodeTextureAsync. The reply is 1024²; readSquare + makeReference bring it
 *      to TILE_SIZE so the checks compare like with like. Prompts are in the handoff's AiTileTest.ts listing.
 *   5. One request in flight per tile, and drop late replies after OnDestroy or when a newer catch replaced it.
 *
 * Also skipped tonight, a later option: Liam's tile cache for Preview resets (sessionStore.saveAsset of the
 * texture, plus a PNG or JPEG string in persistentStorageSystem.store, which is 100 KiB on Specs). With TILE_SIZE
 * at 512 his JPEG ladder 1024 / 512 / 256 / 128 becomes 512 / 256 / 128 (resizeTile throws on 1024), and a
 * restored JPEG needs blendWrapEdges(bytes, size) again.
 */
