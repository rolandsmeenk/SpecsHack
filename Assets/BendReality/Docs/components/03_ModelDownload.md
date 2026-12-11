# 03 Model download + display

Folder: `Assets/BendReality/Scripts/Download/` · Owner: **Harry** · Spec: F5

**Partly superseded on 10 Dec.** Still applies: download, normalise, the triplanar skin (`SkinPreview.ts`). Cut:
`ModelResult`, the AI-skin swap, Sofya placing the model, `DemoProvider` / `DemoHybrid`. AppController builds an
`Asset` instead and hands it to the rift ([SPEC F5](../SPEC.md#f5-model-display-and-the-asset)).

## Goal
Turn a Snap Cloud GLB URL into a centred, 35 cm SceneObject under `BR_ModelRoot`, and hand it over as a `ModelResult`
(see [INTEGRATION §3](../INTEGRATION.md#3-the-plug-points)). That happens twice: first the untextured **shape** (with the
photo skin as an instant preview), then the **AI skin** model.

URLs come from our `models` bucket (`models/<generationId>/shape.glb`, then `skin.glb`). They're public and stable,
unlike Meshy's signed URLs, which expire.

## Download status (G0)
A 24 MB Meshy GLB loads on Specs with `RemoteMediaModule`, but only after a few retries. Keep the retry logic from
`MeshyUploadTest.downloadWithRetry` (check the file, retry with a fresh URL), and log the size and time of every
download. Smaller files ([02 §File size](02_Generation.md#file-size-the-25-mb-problem)) should make retries rare.

## Key APIs (checked against `Support/StudioLib.d.ts`)
```ts
private internetModule: InternetModule = require("LensStudio:InternetModule")   // or an @input asset
private remoteMedia: RemoteMediaModule = require("LensStudio:RemoteMediaModule")

const resource = this.internetModule.makeResourceFromUrl(glbUrl)
this.remoteMedia.loadResourceAsGltfAsset(resource, (gltf: GltfAsset) => {
  const settings = GltfSettings.create()
  settings.convertMetersToCentimeters = true
  gltf.tryInstantiateAsync(parent, pbrMaterial,
    (obj) => {...}, (err) => {...}, (p) => {...}, settings)
}, (err) => {...})
```

## Files
| File | Responsibility |
|---|---|
| `ModelLoader.ts` | `load(url): Promise<SceneObject>`. Disables the object until it is normalised. Keeps the last model so it can be swapped |
| `ModelNormalizer.ts` | Computes the combined AABB of all `RenderMeshVisual`s (`mesh.aabbMin/aabbMax` × world transform), re-centres the pivot (base-centre for the table, back-centre for the wall) and scales the longest side to `TUNING.model.targetSizeCm` |
| `SkinPreview.ts` | ✅ `applyPreviewSkin(obj, skinTex, material, {tiling?, blendSharpness?})`: gives every RenderMeshVisual a clone of the triplanar material showing `skinTex`. Returns how many meshes it skinned |

## Instant photo skin (triplanar)
- Material `Assets/BendReality/Materials/TriplanarSkinPreview.mat`, from the Shader Graph
  `TriplanarSkinPreview.graphShader`: one code node (triplanar) into the PBR node. The projection is in object space, so it
  doesn't swim when the model moves, and it's scaled to the mesh's own bounds, so `tiling` means "repeats across the
  longest side" whatever units the GLB uses. +Y is up (glTF), so the photo stays upright on the sides and brick rows
  stay level. The photo repeats mirrored, so a photo that isn't seamless has no hard seams.
- Pass parameters: `baseTex`, `tiling` (default 2), `blendSharpness` (default 4: 1 soft, 16 hard),
  `roughness` (default 0.85).
- This is the **default skin**: applied in the same frame the **shape** GLB is instantiated, so the bare shape
  is never drawn. Meshy's AI reskin is an optional upgrade: its GLB replaces the whole object later (the
  toggle that keeps both loaded is still to do, W5).
- Test panel (`MeshyUploadTest`): `skinPreviewMaterial`, `skinTiling`; `reuseGenerationId` downloads a stored
  generation's shape for free. **Skin only** puts the photo skin on a stored shape, free: the shape on screen in place,
  otherwise it downloads the shape first. `aiSkinUpgrade` (off by default) also sends the photo to Meshy after
  Shape + skin, and turns the button into **AI skin only** (Meshy retexture, 10 credits).

## Rules
- Download **straight away** when a URL arrives (signed URLs expire; Tripo's within minutes).
- Wrap the instantiated GLB in our own parent, `BR_Model_<n>`, so normalising never edits GLB nodes.
- Fill in `ModelResult.sizeCm` (the normalised bounds), so Sofya can size colliders and offset from the wall. Grabbing
  (IK `Interactable` + `InteractableManipulation`) is Sofya's part, in display.
- Cap: if the GLB has over 100k triangles or takes over 20 s, log a warning (perf).

## Editor mock
`DemoProvider` gives a known GLB URL; or, with `@input demoPrefab: ObjectPrefab`
(`Prefabs/DemoHybrid.prefab` wrapping `Models/DemoHybrid.glb`), skip the download.

## Done when
- [ ] A Meshy test-mode GLB loads in Preview, centred, about 35 cm, with no console errors.
- [x] The photo skin shows on the untextured shape within 1 s of the download (same frame, in Preview).
- [ ] Swapping to the AI skin keeps the same pose and scale.
