# 03 Model download + display

Folder: `Assets/BendReality/Scripts/Download/` · Owner: ____ · Spec: F4

## Goal
Turn a GLB URL into a centred, 35 cm SceneObject under `BR_ModelRoot`, first with the **photo skin**
(instant) and later with the **AI skin**.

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
| `SkinPreview.ts` | `applyPreviewSkin(obj, skinTex)`: sets the triplanar material's `baseTex` on every RenderMeshVisual |

## Instant photo skin (triplanar)
- Material `Assets/BendReality/Materials/TriplanarSkinPreview.mat`, a Shader Graph with a triplanar
  projection (object space, so it doesn't swim when the model moves). Inputs: `baseTex`, `tiling` (default 2),
  `blendSharpness`.
- Applied as soon as the **shape** GLB arrives. The AI-skin GLB replaces the whole object later, and the
  toggle keeps both loaded.

## Rules
- Download **straight away** when a URL arrives (signed URLs expire; Tripo's within minutes).
- Wrap the instantiated GLB in our own parent, `BR_Model_<n>`, so normalising never edits GLB nodes.
- Add IK `Interactable` + `InteractableManipulation` + a box collider sized to the normalised AABB, so the
  model can be grabbed after placement.
- Cap: if the GLB has over 100k triangles or takes over 20 s, log a warning (perf).

## Editor mock
`DemoProvider` gives a known GLB URL; or, with `@input demoPrefab: ObjectPrefab`
(`Prefabs/DemoHybrid.prefab` wrapping `Models/DemoHybrid.glb`), skip the download.

## Done when
- [ ] A Meshy test-mode GLB loads in Preview, centred, about 35 cm, with no console errors.
- [ ] The photo skin shows on the untextured shape within 1 s of the download.
- [ ] Swapping to the AI skin keeps the same pose and scale.
