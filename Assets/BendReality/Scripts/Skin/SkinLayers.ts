/**
 * SkinLayers: the two caught textures layered on the scanned model, both animated. Each layer scrolls its own way
 * across the surface, and a slowly crawling noise mask decides where A or B shows, so both stay visible and drift
 * over each other.
 *
 * Ported from Liam O'Neill's reprojection prototype, 10 Dec 2026: the scroll (only the time offset wraps, the full
 * coordinates go to the sampler) and the runtime Repeat binding of each sampler.
 * Source: Assets/BendReality/Docs/Object Reprojection and Seamless Tile Handoff.md (sections 3 and 4).
 *
 * Material: Assets/BendReality/Materials/SkinLayers.mat (Shader Graph SkinLayers.graphShader). The projection is
 * TriplanarSkinPreview's: object-space triplanar scaled to each mesh's own bounds, so the skin moves with the model
 * and `tiling` means "repeats across the longest side" whatever units the GLB uses. Pass parameters (script name,
 * default):
 *   baseTex        layer A texture (same name as TriplanarSkinPreview, so applyPreviewSkin-style code still works)
 *   layerTex       layer B texture
 *   tiling 2, blendSharpness 4
 *   scrollAX 0.08, scrollAY 0.03, scrollBX -0.05, scrollBY 0.06   tiles per second along each projection's U and V
 *   mirror 0       0 = plain repeat (seamless tiles), 1 = mirrored repeat (raw photos); the shader folds the
 *                  coordinates itself and keeps them half a texel inside, so the Repeat sampler draws no fold lines
 *   layerMix 0.5   roughly the share of B: 0 = only A, 0.25 ≈ a quarter B, 1 = only B
 *   maskScale 3    roughly how many mix blobs across the longest side
 *   maskSpeed 0.15 how fast the mix pattern crawls (0 = still)
 *   brightness 1.15 for Specs' additive display, roughness 0.85
 * Fallback: Download/SkinPreview.applyPreviewSkin with Materials/TriplanarSkinPreview (one texture, still).
 *
 * Later options, not done tonight:
 *  - TODO(AI tile refinement): Liam's one Remote Service Gateway image edit per tile (AiTileTest.ts in the handoff).
 *    Not installed: its gateway token would be saved into Scene.scene, and this repo is public. When it lands, it
 *    only needs to call setSkinLayers() with the refined texture; the material and shader stay as they are.
 *  - Caching the last tiles across Preview resets (Liam's session and persistent stores).
 *  - Phase-continuous speed changes: the shader multiplies elapsed time by the speed, so changing a scroll speed
 *    live can jump the pattern. If that matters, integrate the offset in a script and pass it in instead.
 */

export interface SkinLayerSettings {
  /** Repeats of each texture across the model's longest side. Default: the material's (2). */
  tiling?: number
  /** How sharply the three projections meet: 1 = soft, 16 = hard edges. Default: the material's (4). */
  blendSharpness?: number
  /** Roughly the share of layer B: 0 = only A, 0.5 = about half each, 1 = only B. Default: the material's (0.5). */
  layerMix?: number
  /** Layer A scroll in tiles per second (x = U, y = V; negative reverses). Default: the material's (0.08, 0.03). */
  scrollA?: vec2
  /** Layer B scroll in tiles per second. Default: the material's (-0.05, 0.06). */
  scrollB?: vec2
  /** true = mirrored repeat, for raw photos with no seamless edges; false = plain repeat. Default: the material's (false). */
  mirror?: boolean
  /** Multiplies the layered colour; dark reads as see-through on Specs. Default: the material's (1.15). */
  brightness?: number
  /** Size of the mix pattern: roughly how many blobs across the longest side. Default: the material's (3). */
  maskScale?: number
  /** How fast the mix pattern crawls over the model (0 = still). Default: the material's (0.15). */
  maskSpeed?: number
}

/**
 * Gives every RenderMeshVisual under `root` (root included) the layered skin: a clone of `material` (SkinLayers.mat)
 * showing `a` and `b` in all of its material slots. Returns how many visuals were skinned (0 = no mesh found).
 */
export function applySkinLayers(
  root: SceneObject,
  a: Texture,
  b: Texture,
  material: Material,
  settings: SkinLayerSettings = {}
): number {
  let count = 0
  const visit = (obj: SceneObject): void => {
    for (const visual of obj.getComponents("Component.RenderMeshVisual")) {
      // A clone per visual, so batching never shares one material between meshes with different bounds.
      const skin = material.clone()
      setSkinLayers(skin, a, b, settings)
      const slots = Math.max(1, visual.getMaterialsCount())
      visual.clearMaterials()
      for (let i = 0; i < slots; i++) visual.addMaterial(skin)
      count++
    }
    for (let i = 0; i < obj.getChildrenCount(); i++) visit(obj.getChild(i))
  }
  visit(root)
  return count
}

/**
 * Binds both textures and applies `settings` to one SkinLayers material, for example to swap in a better tile on a
 * model that is already skinned. Settings left out keep the material's current values.
 */
export function setSkinLayers(skin: Material, a: Texture, b: Texture, settings: SkinLayerSettings = {}): void {
  const pass = skin.mainPass
  bindRepeating(pass, "baseTex", a)
  bindRepeating(pass, "layerTex", b)
  if (settings.tiling !== undefined) pass.tiling = settings.tiling
  if (settings.blendSharpness !== undefined) pass.blendSharpness = settings.blendSharpness
  if (settings.layerMix !== undefined) pass.layerMix = settings.layerMix
  if (settings.scrollA !== undefined) {
    pass.scrollAX = settings.scrollA.x
    pass.scrollAY = settings.scrollA.y
  }
  if (settings.scrollB !== undefined) {
    pass.scrollBX = settings.scrollB.x
    pass.scrollBY = settings.scrollB.y
  }
  if (settings.mirror !== undefined) pass.mirror = settings.mirror ? 1 : 0
  if (settings.brightness !== undefined) pass.brightness = settings.brightness
  if (settings.maskScale !== undefined) pass.maskScale = settings.maskScale
  if (settings.maskSpeed !== undefined) pass.maskSpeed = settings.maskSpeed
}

/**
 * Puts `texture` in the pass's `slot` and sets both wrap axes to Repeat. Liam sets them explicitly on every bind, so
 * the scroll never depends on how the material asset was saved: without Repeat the scrolled, unwrapped coordinates
 * would stretch the edge pixels across the model.
 */
function bindRepeating(pass: Pass, slot: string, texture: Texture): void {
  pass[slot] = texture
  const sampler = pass.samplers[slot] as SamplerWrapper | undefined
  if (!sampler) {
    print("[SkinLayers] The material has no " + slot + " sampler. Is it SkinLayers.mat?")
    return
  }
  sampler.wrapU = WrapMode.Repeat
  sampler.wrapV = WrapMode.Repeat
}
