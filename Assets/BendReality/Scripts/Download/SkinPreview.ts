/**
 * SkinPreview: the instant photo skin (task D3). Puts the skin photo on every mesh of a downloaded model with the
 * TriplanarSkinPreview material, so the shape shows the real skin the moment it loads: free, no Meshy wait.
 * This is the default skin. Meshy's AI reskin is an optional upgrade: its GLB replaces the whole model when it arrives.
 *
 * Material: Assets/BendReality/Materials/TriplanarSkinPreview.mat (Shader Graph TriplanarSkinPreview.graphShader).
 * Triplanar in object space, scaled to each mesh's own bounds: the skin moves with the model, and `tiling` means
 * "repeats across the longest side" whatever units the GLB uses. Pass parameters: baseTex, tiling (default 2),
 * blendSharpness (default 4), roughness (default 0.85).
 * Docs: Assets/BendReality/Docs/components/03_ModelDownload.md
 */

export interface PreviewSkinSettings {
  /** Repeats of the photo across the model's longest side. Default: the material's (2). */
  tiling?: number
  /** How sharply the three projections meet: 1 = soft, 16 = hard edges. Default: the material's (4). */
  blendSharpness?: number
}

/**
 * Gives every RenderMeshVisual under `root` (root included) the photo skin: a clone of `material` showing `skinTex`
 * in all of its material slots. Returns how many visuals were skinned (0 = no mesh found).
 */
export function applyPreviewSkin(
  root: SceneObject,
  skinTex: Texture,
  material: Material,
  settings: PreviewSkinSettings = {}
): number {
  let count = 0
  const visit = (obj: SceneObject): void => {
    for (const visual of obj.getComponents("Component.RenderMeshVisual")) {
      // A clone per visual, so batching never shares one material between meshes with different bounds.
      const skin = material.clone()
      skin.mainPass.baseTex = skinTex
      if (settings.tiling !== undefined) skin.mainPass.tiling = settings.tiling
      if (settings.blendSharpness !== undefined) skin.mainPass.blendSharpness = settings.blendSharpness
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
