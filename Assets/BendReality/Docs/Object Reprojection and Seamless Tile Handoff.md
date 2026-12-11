# Object reprojection and seamless texture tiles

Implementation handoff for Harry · Specs · 10 December 2026

The module takes a square image or a frame from the main Lens, makes a tile locally, and applies it to a mesh straight away. It can make one image edit through Snap’s Remote Service Gateway to improve that tile. The shader repeats and scrolls the image in object space, so it moves with the object when the object turns. The Lens keeps displaying the local tile if the gateway fails or the edit fails the quality checks.

The prototype ran in Lens Studio 5.25.2 with Remote Service Gateway 4.0.0. The working scope was an imported image, a lion, a sphere, a cube, and a stationary 3 × 3 preview. Harry can use that setup as a smoke test before connecting the main Lens’s camera capture and UI.

## 1. Copy the module into the main Lens

| File | What it does |
| --- | --- |
| [AiTileTest.ts](Assets/Lion/AiTileTest.ts) | Lens component. Handles the test button, local-first generation, gateway calls, applying the tile, and Preview restoration. |
| [TilePixels.ts](Assets/Lion/TilePixels.ts) | Pixel processing. Reads input textures, finds a crop, blends wrap edges, builds the edit mask, compares candidates, and builds the 3 × 3 view. |
| [Lion Triplanar.graphShader](Assets/Lion/Lion%20Triplanar.graphShader) | Shader graph. The code node and wiring are reproduced below if you want to recreate it in the main Lens. |
| [Lion Tiled Projection.mat](Assets/Lion/Lion%20Tiled%20Projection.mat) | Material settings example. Create or rebind the material in the main Lens using its own textures. |
| [Projection Grid.png](Assets/Lion/Projection%20Grid.png) | Repeatable checker for checking scale, direction, and continuity. |
| [LionTurntable.ts](Assets/Lion/LionTurntable.ts) | Optional rotation test. The main Lens can use its own movement or animation. |

1. Put `AiTileTest.ts` and `TilePixels.ts` in the same folder under the main project's `Assets/`. If all you have is this Markdown file, copy the two complete listings in the appendix. Keep the relative import `./TilePixels`.
2. Bring in the Shader Graph through Lens Studio, or recreate it using section 3. Create a fresh material using that graph and assign a project-local original albedo and starter tile. Use any white texture for original albedo when the target has no UV texture and you want to preview the tile alone.
3. Install or reuse **Remote Service Gateway 4.0.0** from the Asset Library. Use the main Lens’s existing **InteractionKit and UIKit** for the test button. The prototype used 4.0.0 of both. If the main Lens already has a capture or generate button, use the adapter in section 6 and keep just one trigger.
4. Create a scene object named `Texture Reprojection` and attach `AiTileTest.ts`. Put the test object where it’s easy to interact with in Preview. If using the prototype button, its host’s transform also determines the button’s position.
5. Assign the scene references below. Start with an imported texture before wiring camera capture. Compile, run Preview, and press **generate tile**.

To hand the assets over as an editable `.lspkg`, select the reusable assets in the Asset Browser and use **Create Package**, then **Export** on the package root. Lens Studio gathers dependent assets during export. Check the package’s contents and use an empty, credential-free test host if you include a prefab. Leave project credentials and user captures in their originating project. [Lens Studio Asset Packages](https://docs.lensstudio.com/develop/foundation/lens-studio-workflow/package-management/asset-packages-introduction)

### Inspector inputs

| Input | Type | What to assign |
| --- | --- | --- |
| `sourceImage` | `Texture` | An imported image for the standalone test, or a frozen frame supplied by the host adapter. Rectangular images use a square center crop. |
| `rebuildFromReference` | `boolean` | **On** for perspective photos or scenes. **Off** for a flat material swatch when you want the edit to preserve most of the image. |
| `targetMesh` | `RenderMeshVisual` | The primary mesh component using the projection material. |
| `inspectionMeshes` | `RenderMeshVisual[]` | Optional sphere, cube, or other meshes that should share the primary mesh’s material and controls. Drop in the components from the Inspector. |
| `tilePreview` | `Image` | Optional stationary square image. The controller fills it with a 3 × 3 repeat and shows it after a tile is applied. Use a separate image material with a `baseTex` slot. |

Use one controller for one group of meshes sharing a tile. The controller takes ownership of the first material on the target mesh and makes the inspection meshes share that material. If the main model has several material slots or individually textured parts, assign the graph to the intended submesh and adapt the binding to that slot. Keep each mesh’s original albedo on its own material instance if the parts need different source UV textures.

## 2. How the parts fit together

```mermaid
flowchart LR
    Source["Imported image or frozen camera crop"] --> Local["Select crop and blend wrap edges"]
    Local --> Display["Apply local tile to shared material"]
    Local --> Cache["Cache tile locally"]
    Source --> Edit["One optional Gateway image edit"]
    Edit --> Check["Compare material and localized seams"]
    Check -->|Improves the tile| Display
    Check -->|Fails or gives no improvement| Keep["Keep local tile"]
    Display --> Meshes["Lion, sphere, cube, or main Lens mesh"]
    Display --> Flat["Stationary 3 × 3 repeat"]
```

The controller changes the texture only when it has pixels to display. The shader handles tiling and animation on every rendered frame. The only work the controller does each frame is keep the latest tile bound if the material is refreshed.

## 3. Object-space reprojection

This is **object-space triplanar projection**. It projects the same tile along three axes and blends the samples using the local surface normal. The tile follows the mesh’s rotation and position. The mesh UVs are used for the original albedo, so the overlay works on a sphere, cube, or imported mesh with irregular UV islands.

### Shader Graph wiring

Create a **Pixel Custom Code** node. Wire two root **Texture 2D Object Parameter** nodes and four root **Float Parameter** nodes into it. Set the texture object parameters up with the script names below. The code node port names can differ from the material script names, as shown in the table.

| Inspector label | Material script name | Code node input | Starting value |
| --- | --- | --- | --- |
| Original Albedo | `baseTex` | `baseTexture` | Main model’s albedo, or white |
| Tile Texture | `tileTex` | `tileTexture` | Any repeatable starter tile |
| Scale | `projectionScale` | `projectionScale` | `1.0`, range `0.05–5.0` |
| X Speed | `scrollSpeedX` | `scrollSpeedX` | `1.0` tile/s for the motion test |
| Y Speed | `scrollSpeedY` | `scrollSpeedY` | `0.5` tiles/s for the motion test |
| Tile Blend | `tileBlend` | `tileBlend` | `1.0` for inspection, range `0–1` |

Group Scale and the two speed controls under **Projection**. The saved reprojection Lens was tuned to a larger tile and slower scroll than the suggested motion test. The values above make motion and direction easier to check while wiring a new material. [Lens Studio material parameters](https://docs.lensstudio.com/develop/foundation/graphics-materials-and-particles/material-editor/parameters-guide)

1. Wire `result` to the **Albedo** input of **PBR (Lighting)** and wire the PBR output to **Shader → Final Color**. The prototype starts with metallic `0`, roughness `0.9`, and opacity `1`. Tune those for the main Lens’s surface.
2. On the material’s **Tile Texture** sampler, use **Repeat** on U and V. Enable mipmaps on source textures where supported and check that the procedural tiles hold up at distance too. Keep the coordinates continuous across tile periods. Leave wrapping to the sampler so mip selection can use continuous texture-coordinate gradients.
3. Set the same material on the lion, sphere, and cube while checking the module. Once the binding is working, assign it to the real target mesh.

```glsl
input_texture_2d baseTexture;
input_texture_2d tileTexture;
input_float projectionScale;
input_float tileBlend;
input_float scrollSpeedX;
input_float scrollSpeedY;
output_vec4 result;

void main()
{
    vec3 position = system.getSurfacePositionObjectSpace()
                  * (5.0 / max(projectionScale, 0.05));

    vec3 weights = pow(abs(normalize(system.getSurfaceNormalObjectSpace())), vec3(4.0));
    weights /= max(dot(weights, vec3(1.0)), 0.0001);

    vec2 scroll = fract(system.getTimeElapsed() * vec2(scrollSpeedX, scrollSpeedY));
    vec3 projected = tileTexture.sample(position.zy - scroll).rgb * weights.x
                   + tileTexture.sample(position.xz - scroll).rgb * weights.y
                   + tileTexture.sample(position.xy - scroll).rgb * weights.z;

    vec3 original = baseTexture.sample(system.getSurfaceUVCoord0()).rgb;
    result = vec4(mix(original, projected, clamp(tileBlend, 0.0, 1.0)), 1.0);
}
```

The `5.0` is the prototype’s tile density at Scale `1.0`, in tiles per **mesh-local unit**. Across a local extent `L`, the expected repeat count is approximately `5 × L / Scale`. Increase Scale for bigger tiles. If a mesh imports with much larger local coordinates, adjust Scale or give that model its own density. Scene scale changes the rendered size of the tile along with the object.

The normal exponent `4.0` controls the width of the transition between projections. A higher value narrows the blend where two axes compete. Strong features such as window frames can appear doubled around curved transitions even when the flat repeat is clean. Compare against the cube and 3 × 3 preview before changing the tiling pipeline. A directional material can still need deliberate projection orientation on side faces.

## 4. Animate the same tile in the shader

- **Scale** changes the coordinates used to sample the tile. It does not regenerate image data.
- **X Speed** and **Y Speed** are tile periods per second along each projection’s U and V axes. Set `0` for a stationary axis or a negative value to reverse it. These axes are local to each projection plane.
- The shader subtracts the scroll offset, which moves visible features in the positive UV direction for positive speeds. Only the time offset is wrapped with `fract`. Retain sampler Repeat for the full coordinates.
- The prototype multiplies the elapsed time by the current speed. Changing speed live can jump the phase. If the main Lens needs phase-continuous controls, integrate `offset += speed * deltaTime` in a controller, wrap the offset to one period, and pass it to the shader as a uniform.

The runtime bind is to the shared material’s sampler. Assign the new texture and set both sampler axes explicitly. Keep edits to scale and speed on this same material so the generated texture and material controls remain together.

```typescript
const material = targetMesh.mainMaterial;
const sampler = material.mainPass.samplers.tileTex as SamplerWrapper;
sampler.texture = generatedTexture;
sampler.wrapU = WrapMode.Repeat;
sampler.wrapV = WrapMode.Repeat;
```

## 5. Build the local tile and refine it once

### Local result

1. Read a frozen source into RGBA pixels. For the prototype, `readSquare` reads the center square with `ProceduralTextureProvider`. Use the crop already approved in the main Lens if its viewfinder owns the selection.
2. `cropForRepeat` compares candidate squares at **100%, 80%, 60%, and 40%** of the input width, with up to nine positions at each smaller size. It samples opposite edges and prefers similar edge colors, with a penalty for smaller crops. This is a quick crop search. If a façade needs precise window alignment, guide the user to frame a single bay straight on or rectify a planar crop before passing it in.
3. Resample the selected crop to **1024 × 1024 RGBA**. `blendWrapEdges` uses a cosine falloff in a **40-pixel band** on each side of both wrap axes. Pairwise blending makes opposing outer pixels identical and handles corners across both axes.
4. Apply the tile to the material and refresh the optional 3 × 3 view **before** waiting for AI. Cache this result so a Preview reset or an Inspector edit can restore it even if refinement is still in flight.

### One Gateway edit

| Mode | Image and mask | How to finish the result |
| --- | --- | --- |
| **Rebuild From Reference** | Send the full selected square source and an entirely transparent edit mask. Ask for one square, front-facing repeat unit that preserves the subject, palette, and surface detail. | Read the result as a square and blend opposing edges once. |
| **Flat swatch** | Circularly shift the selected patch by half a tile on both axes. The original joins move to the center. Send a transparent cross **216 pixels wide** on each axis, with an opaque mask everywhere else. | Composite the edited cross into the shifted source with a **41-pixel feather**, undo the half shift, then reconcile the final wrap edges. |

The prototype’s prompts are in `AiTileTest.ts`. Keep the default reference prompt subject-agnostic. A façade-specific phrase biased one sesame edit toward an architectural pattern during testing. If the main Lens knows it has selected a façade, pass a narrow prompt for one window bay as an explicit mode choice. Prompt wording is the first pass at fidelity. The local quality check decides whether the output is safe to show.

### Acceptance checks

- **Material fidelity.** The current check compares sampled mean RGB and local surface variation. It accepts a mean color difference of at most **36 levels per channel on average** and requires the candidate to keep at least **30%** of the local tile’s measured detail.
- **Seams.** Score X and Y joins in **32-pixel windows** at **2-, 8-, 24-, and 64-pixel spans**. Compare color and along-edge gradients to nearby regions. Include offsets around the wrap line and the two mask boundaries for swatch edits. Average the worst **10%** of local scores so a short broken feature can count even if the rest of the edge looks clean.
- **Swap.** A candidate must beat the local score by **more than 0.03** and pass the material check. The threshold is a prototype heuristic. Keep a flat repeat inspection for broad blur bands, locally misaligned features, and obvious repetition. Equal outermost pixels establish continuity at the boundary; detailed structures can still look wrong on either side.
- **Failure.** A missing token, timeout, empty response, decode failure, or rejected edit leaves the local tile bound. If the source itself fails to decode, retain the existing material or cached tile. Keep an approved static tile in the main project for demos that start before any image is captured.

### Remote Service Gateway setup

1. Install **Remote Service Gateway** from the Asset Library. The prototype uses the package import prefix `RemoteServiceGateway.lspkg/`.
2. Reuse one enabled **RemoteServiceGatewayCredentials** component in the scene. Generate the OpenAI gateway token through Snap’s **Remote Service Gateway Token** window after signing into Lens Studio. Assign it to the credentials component. Use the host project’s credential workflow and redact tokens from exported assets, repository changes, and logs.
3. Start the image edit only after scene startup. Triggering it from the generate button or the capture handler gives the credentials component time to initialize. If importing the Gateway demo prefab, leave its credentials enabled and disable the demo guides and auto-running examples.
4. Use `OpenAI.imagesEdit` with `gpt-image-2`, `n: 1`, and `size: "1024x1024"`. The installed 4.0.0 package takes **one PNG byte array for the image** and **one for the mask**. Transparent mask pixels are editable. Encode them sequentially on Specs, and decode the first returned `b64_json` as a Lens texture. Check the installed package examples when updating package or model versions. [Snap Remote Service Gateway docs](https://docs.lensstudio.com/develop/capabilities/cloud-networking-and-storage/networking/remoteservice-gateway)

```typescript
import { OpenAI } from "RemoteServiceGateway.lspkg/HostedExternal/OpenAI";

// imagePng and maskPng are Uint8Array values encoded one after the other.
const reply = await OpenAI.imagesEdit({
    model: "gpt-image-2",
    prompt,
    image: imagePng,
    mask: maskPng,
    size: "1024x1024",
    n: 1,
});

const encoded = reply.data?.[0]?.b64_json;
if (!encoded) {
    throw new Error("Image Edit returned no texture.");
}
// Decode with Base64.decodeTextureAsync, then run the local acceptance checks.
```

One generation in flight per controller keeps button presses and encodes from overlapping. If several systems in the main Lens encode textures, route encodes through the same queue. A missing token should leave the local branch usable. If a shot is captured while a request is active, the prototype ignores the new press. If the main Lens queues captures, keep only the newest pending crop and check the request ID before accepting returned pixels.

## 6. Connect the main Lens’s camera and UI

The prototype was tested with imported images. For the main Lens, use its existing capture controller and pass a **frozen square Texture** to the same processing code when the user confirms a capture.

1. Get a frame from the existing **CameraModule** flow. If you have a live texture, use `copyFrame()` to take a snapshot when the user confirms. If you use a still capture session, pass the returned frame texture after validating it. Crop to the confirmed region and check rotation with an asymmetric fixture before sending anything to the processor. [CameraModule](https://docs.lensstudio.com/api/lens-scripting/CameraModule) · [Texture.copyFrame](https://developers.snap.com/lens-studio/api/lens-scripting/classes/Built-In.Texture)
2. Wire the button or hand action that already confirms the crop to the public method below. Make `sourceImage` optional if the Lens has no initial imported image. Keep the component’s **OnStart** restore call and remove the prototype button and its UIKit imports if the main Lens handles this UI.
3. Send only the confirmed crop to the gateway. Specs supports camera access with Remote Service Gateway through **Transparent Permission**. Handle denied camera access using the same imported-image or static starter path. Check first launch and permission behavior on physical Specs. [Snap Transparent Permission](https://developers.snap.com/spectacles/permission-privacy/transparent-permission)

```typescript
// Change the controller input if the main Lens supplies images after startup.
@input
@allowUndefined
sourceImage?: Texture;

// Add this public method inside AiTileTest. Keep the existing generation lock.
public async generateFromTexture(
    capturedCrop: Texture,
    showStatus: (text: string) => void = () => {},
): Promise<void> {
    if (this.busy || this.destroyed) return;
    this.sourceImage = capturedCrop;
    await this.generateTile(showStatus);
}
```

For host UI, change the component’s `OnStartEvent` binding from `setupButton()` to `restoreTile()`. The existing `UpdateEvent` keeps the tile bound, and `OnDestroyEvent` marks the component disposed so late callbacks cannot mutate the scene. The status callback can write to the host UI’s existing status field. The current test button shows **refining tile…** while the local tile is already visible.

In the host controller, wire a typed component input in the Inspector. Call it from the existing capture-confirm handler once the crop is ready.

```typescript
import { AiTileTest } from "./TextureReprojection/AiTileTest";

// Inside the host’s @component class. Adjust the import to your asset folder.
@input
tileProcessor!: AiTileTest;

// Return the promise if the host needs to track the optional Gateway work.
onCaptureConfirmed(frozenSquareCrop: Texture): Promise<void> {
    return this.tileProcessor.generateFromTexture(frozenSquareCrop);
}
```

## 7. Keep the tile across Preview resets

The originally authored texture is still the material’s starter asset. Lens Studio can restart the runtime when material values change, so the controller restores the most recently applied tile on startup and uses the current values of Scale, X Speed, Y Speed, and Tile Blend.

- Try the full-resolution procedural texture in the session store first. Also keep a persistent local preview copy for resets that clear the session texture.
- Check the persistent store’s capacity at runtime. Try a lossless PNG, then cache a JPEG at **1024**, **512**, **256**, or **128 px**, whichever fits. Keep the active tile at **1024 px** during generation. If a reset restores a JPEG, reconcile the wrap pixels again after decoding it.
- Namespace `SESSION_TILE` and `PERSISTENT_TILE` if the main Lens has multiple independent controllers. If the Lens should forget a capture, remove those entries and rebind the starter tile. Use the main Lens’s data policy for capture retention.
- The cache is a runtime preview asset. For an authored texture that another scene or project should reuse, arrange a separate explicit export and import path.

Specs currently documents a **100 KiB** persistent-store capacity on device. The prototype restored a **512 px** copy during a Preview reset and kept the current scale and speed controls. Verify the storage budget on the actual target. [Lens Studio Persistent Storage](https://docs.lensstudio.com/develop/capabilities/cloud-networking-and-storage/persistent-storage)

## 8. Acceptance checklist for the main Lens

| Check | Expected result |
| --- | --- |
| Checker on cube and sphere | The cube shows three planar projections. The sphere blends them across curves. The tile follows a rotating mesh. |
| Scale, X, and Y | Higher Scale makes tiles larger. A zero axis stops its scroll. Negative reverses it. Inspect a fixed cube to distinguish scrolling from object motion. |
| Local latency | The tile and 3 × 3 preview appear before the cloud result. Log elapsed time to first tile and measure it on the glasses. |
| Wrong AI material or visible seam | The local tile stays. The log says whether material fidelity or seam score caused the rejection. |
| Missing token or simulated timeout | A local tile stays usable. The interaction returns to ready and repeated presses during one request do not start extra edits. |
| Preview reset or Inspector edit | The most recent tile returns from cache and uses the new material values. No AI request is needed to restore it. |
| Capture in the main Lens | The selected square has the expected orientation and subject. Only the confirmed crop is sent. |
| On-device render | Check strong directional patterns on both a flat repeat and the real mesh. Set speeds to zero to inspect joins, then test scrolling on both axes. |

The reprojection prototype compiled in Lens Studio and ran live Image Edit calls through Snap’s Gateway. With the sesame source, the local result appeared in about **1.4 seconds** in Preview. The Lens rejected an edit that failed material fidelity and left the local tile visible. A simulated timeout and missing-token test also kept a usable local result. These are Preview and code-path checks. The main Lens’s capture integration, device timing, and physical Specs appearance still need a pass.

If a seam is visible in the flat 3 × 3 view, investigate the source crop, palette, or quality score first. If the flat view is clean and the issue appears only on the lion or sphere, inspect the normal blend and texture direction. If the image stretches across an entire face, check Repeat on both runtime sampler axes. If scale edits bring back the starter tile, check the startup restore call and the cache logs.

## Appendix · Copyable prototype source

The following are the exact runtime source files from the saved reprojection test. Use the host adapter above when connecting the main Lens’s capture and existing UI.

<details>
<summary>AiTileTest.ts</summary>

```typescript
import { OpenAI } from "RemoteServiceGateway.lspkg/HostedExternal/OpenAI";
import { AvaliableApiTypes, RemoteServiceGatewayCredentials } from "RemoteServiceGateway.lspkg/RemoteServiceGatewayCredentials";
import { Button } from "UIKit.lspkg/Scripts/Components/Button/Button";
import { addContentToElement } from "UIKit.lspkg/Scripts/Components/Content/ElementContentFactory";
import {
    blendWrapEdges, cropForRepeat, finishTile, makeReference, makeRepeatPreview, makeTexture,
    matchesMaterial, measureSeams, prepareTile, readSquare, resizeTile, TILE_SIZE, undoHalfShift,
} from "./TilePixels";

const LABEL = "generate tile";
const SESSION_TILE = "aiTileTest.latestTile.v1";
const PERSISTENT_TILE = "aiTileTest.previewTile.v1";
const REFERENCE_PROMPT = "Create a square seamless tile of the exact surface in the supplied image. Preserve its material, colors, texture, and distinctive surface details. Do not change the subject or introduce any detail absent from the reference. If the source has a regular repeat, use one complete repeat unit. Otherwise distribute the existing details naturally with no dominant feature. Fill the square with a front-facing view, even lighting, and features that continue across opposite edges. No framing, text, or vignette.";
const SEAM_PROMPT = "Repair the masked cross. Its vertical and horizontal bands hide two joins of a repeating tile. Continue lines, contours, windows, grain, color and lighting across both joins. Follow the structure visible outside the mask. Avoid blurred strips, duplicated edges, and new focal points.";

@component
export class AiTileTest extends BaseScriptComponent {
    @input
    @hint("Drop an imported image here. Its square center crop is sent to Image Edit when you press generate tile.")
    sourceImage!: Texture;

    @input
    @hint("Ask AI to rebuild one front-on repeat unit. Turn off to ask AI to repair only the joins of a flat swatch.")
    rebuildFromReference: boolean = true;

    @input
    @hint("The mesh whose material has the tileTex input.")
    targetMesh!: RenderMeshVisual;

    @input
    @hint("Extra meshes sharing the projection material, for inspecting the same tile.")
    inspectionMeshes: RenderMeshVisual[] = [];

    @input
    @allowUndefined
    @hint("Optional surface showing a stationary 3 × 3 repeat of the accepted tile.")
    tilePreview?: Image;

    outputTexture: Texture | null = null;
    private busy = false;
    private destroyed = false;

    onAwake(): void {
        this.createEvent("OnStartEvent").bind(() => this.setupButton());
        this.createEvent("UpdateEvent").bind(() => this.keepTileBound());
        this.createEvent("OnDestroyEvent").bind(() => { this.destroyed = true; });
    }

    private setupButton(): void {
        if (this.tilePreview) this.tilePreview.enabled = false;
        const host = this.getSceneObject();
        const button = host.createComponent(Button.getTypeName()) as Button;
        button.setVariant({ theme: "System3", shape: "Rectangle", style: "Primary" });
        button.size = new vec3(24, 7, 1);
        button.initialize();
        const content = addContentToElement(host, { text: LABEL });
        button.onTriggerUp.add(() => {
            void this.generateTile(text => { content.text = text; });
        });
        this.restoreTile();
    }

    private restoreTile(): void {
        const store = global.persistentStorageSystem.sessionStore;
        if (!store?.hasAsset(SESSION_TILE)) {
            void this.restoreCachedTile();
            return;
        }
        store.getAsset(SESSION_TILE, asset => {
            if (this.destroyed || this.busy || this.outputTexture || !this.targetMesh?.mainMaterial) return;
            try {
                const texture = asset as Texture;
                const pixels = readSquare(texture);
                this.applyTile(texture, pixels.bytes, pixels.size);
                print("[AI tile] Restored session tile with current material controls.");
            } catch (error) {
                print("[AI tile] Could not restore session tile: " + String(error));
                void this.restoreCachedTile();
            }
        }, () => { void this.restoreCachedTile(); });
    }

    private async restoreCachedTile(): Promise<void> {
        const store = global.persistentStorageSystem.store;
        if (!store?.has(PERSISTENT_TILE)) return;
        try {
            const entry = store.getString(PERSISTENT_TILE);
            const texture = await decodeTexture(entry.slice(4));
            if (this.destroyed || this.busy || this.outputTexture || !this.targetMesh?.mainMaterial) return;
            const { bytes, size } = readSquare(texture);
            if (entry.startsWith("jpg:")) blendWrapEdges(bytes, size);
            this.applyTile(makeTexture(bytes, size), bytes, size);
            print("[AI tile] Restored " + size + "px cached tile with current material controls.");
        } catch (error) {
            print("[AI tile] Could not restore cached tile: " + String(error));
        }
    }

    private async cacheTile(finished: Texture, pixels: Uint8Array): Promise<void> {
        const storage = global.persistentStorageSystem;
        const store = storage.store;
        if (store) {
            const capacity = store.getMaxSizeInBytes();
            const limit = capacity - 1024;
            if (limit > 0) {
                const png = "png:" + await encodeTexture(finished, EncodingType.Png);
                if (this.destroyed) return;
                if (png.length <= limit && commitCache(store, png)) {
                    print("[AI tile] Cached the full-resolution PNG.");
                } else {
                    let cached = false;
                    for (const size of [1024, 512, 256, 128]) {
                        const texture = size === TILE_SIZE ? finished : makeTexture(resizeTile(pixels, size), size);
                        const jpg = "jpg:" + await encodeTexture(texture, EncodingType.Jpg);
                        if (this.destroyed) return;
                        if (jpg.length > limit || !commitCache(store, jpg)) continue;
                        print("[AI tile] Cached " + size + "px tile for Preview resets.");
                        cached = true;
                        break;
                    }
                    if (!cached) print("[AI tile] Tile did not fit in local storage.");
                }
            }
        }
        try {
            storage.sessionStore?.saveAsset(finished, SESSION_TILE);
        } catch (error) {
            print("[AI tile] Session cache unavailable: " + String(error));
        }
    }

    private applyTile(tile: Texture, pixels: Uint8Array, size: number = TILE_SIZE): void {
        this.outputTexture = tile;
        this.keepTileBound();
        if (this.tilePreview) {
            this.tilePreview.mainPass.baseTex = makeRepeatPreview(pixels, size);
            this.tilePreview.enabled = true;
        }
    }

    private keepTileBound(): void {
        const tile = this.outputTexture;
        const material = this.targetMesh?.mainMaterial;
        if (!tile || !material) return;
        const sampler = material.mainPass.samplers.tileTex as SamplerWrapper;
        if (!sampler.texture?.isSame(tile)) {
            sampler.texture = tile;
            sampler.wrapU = WrapMode.Repeat;
            sampler.wrapV = WrapMode.Repeat;
        }
        for (const mesh of this.inspectionMeshes) {
            if (mesh && !mesh.mainMaterial?.isSame(material)) mesh.mainMaterial = material;
        }
    }

    private async generateTile(show: (text: string) => void): Promise<void> {
        if (this.busy) return;
        if (!this.sourceImage) {
            show("add source image");
            return;
        }
        if (!this.targetMesh?.mainMaterial) {
            show("set target mesh");
            return;
        }
        this.busy = true;
        const started = Date.now();
        let localApplied = false;
        try {
            const source = readSquare(this.sourceImage);
            const patch = cropForRepeat(source);
            const local = makeReference(patch);
            blendWrapEdges(local);
            const checkMaskEdges = !this.rebuildFromReference;
            const localScore = measureSeams(local, checkMaskEdges);
            const localTexture = makeTexture(local);
            this.applyTile(localTexture, local);
            localApplied = true;
            print("[AI tile] Local tile applied in " + (Date.now() - started) + " ms; seam score " + localScore.toFixed(3) + ".");

            const token = RemoteServiceGatewayCredentials.getApiToken(AvaliableApiTypes.OpenAI);
            const online = !!token && !token.includes("INSERT");
            show(online ? "refining tile…" : LABEL);
            await this.cacheSafely(localTexture, local);
            if (this.destroyed) return;
            if (!online) {
                print("[AI tile] Kept local tile. OpenAI gateway token required for refinement.");
                return;
            }

            let refined: Uint8Array;
            print("[AI tile] Sending one Image Edit request.");
            if (this.rebuildFromReference) {
                const reference = makeReference(source);
                const edited = await this.edit(reference, new Uint8Array(reference.length), REFERENCE_PROMPT);
                if (!edited) return;
                refined = makeReference(readSquare(edited));
            } else {
                const { base, mask } = prepareTile(patch);
                const edited = await this.edit(base, mask, SEAM_PROMPT);
                if (!edited) return;
                refined = undoHalfShift(finishTile(base, readSquare(edited)));
            }
            blendWrapEdges(refined);
            if (!matchesMaterial(local, refined)) {
                print("[AI tile] Kept local tile. The edit changed the palette or lost too much surface detail.");
                return;
            }
            const aiScore = measureSeams(refined, checkMaskEdges);
            if (aiScore >= localScore - 0.03) {
                print("[AI tile] Kept local tile. AI seam score " + aiScore.toFixed(3) + " did not improve " + localScore.toFixed(3) + ".");
                return;
            }
            const finished = makeTexture(refined);
            this.applyTile(finished, refined);
            print("[AI tile] Applied refined tile. Seam score " + localScore.toFixed(3) + " → " + aiScore.toFixed(3) + ".");
            await this.cacheSafely(finished, refined);
        } catch (error) {
            if (this.destroyed) return;
            print("[AI tile] " + (localApplied ? "Kept local tile. Refinement failed: " : "Could not build a local tile: ") + String(error));
        } finally {
            this.busy = false;
            if (!this.destroyed) show(LABEL);
        }
    }

    private async cacheSafely(texture: Texture, bytes: Uint8Array): Promise<void> {
        try {
            await this.cacheTile(texture, bytes);
        } catch (error) {
            print("[AI tile] Could not cache the tile: " + String(error));
        }
    }

    private async edit(base: Uint8Array, mask: Uint8Array, prompt: string): Promise<Texture | null> {
        // Specs texture encodes must be sequential.
        const image = await encodePng(makeTexture(base));
        const maskPng = await encodePng(makeTexture(mask));
        if (this.destroyed) return null;
        const response = await OpenAI.imagesEdit({
            model: "gpt-image-2",
            prompt,
            image,
            mask: maskPng,
            n: 1,
            size: "1024x1024",
        });
        if (this.destroyed) return null;
        const encoded = response.data?.[0]?.b64_json;
        if (!encoded) throw new Error("Image Edit returned no texture.");
        const edited = await decodeTexture(encoded);
        return this.destroyed ? null : edited;
    }
}

function commitCache(store: GeneralDataStore, entry: string): boolean {
    const previous = store.getString(PERSISTENT_TILE);
    const previousFullCallback = store.onStoreFull;
    let full = false;
    try {
        store.onStoreFull = () => { full = true; };
        store.putString(PERSISTENT_TILE, entry);
        if (!full && store.getString(PERSISTENT_TILE) === entry) return true;
        if (previous) store.putString(PERSISTENT_TILE, previous);
        else store.remove(PERSISTENT_TILE);
        return false;
    } finally {
        // Lens Studio exposes an empty callback before assignment but rejects null writes.
        store.onStoreFull = typeof previousFullCallback === "function" ? previousFullCallback : () => {};
    }
}

async function encodePng(texture: Texture): Promise<Uint8Array> {
    return Base64.decode(await encodeTexture(texture, EncodingType.Png));
}

function encodeTexture(texture: Texture, type: EncodingType): Promise<string> {
    return new Promise((resolve, reject) => {
        Base64.encodeTextureAsync(
            texture,
            resolve,
            () => reject(new Error("Could not encode the texture.")),
            CompressionQuality.LowQuality,
            type
        );
    });
}

function decodeTexture(encoded: string): Promise<Texture> {
    return new Promise((resolve, reject) => {
        Base64.decodeTextureAsync(encoded, resolve, () => reject(new Error("Could not decode the edited tile.")));
    });
}
```

</details>

<details>
<summary>TilePixels.ts</summary>

```typescript
const CHANNELS = 4;
export const TILE_SIZE = 1024;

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

export function readSquare(texture: Texture): SquarePixels {
    const width = texture.getWidth();
    const height = texture.getHeight();
    const size = Math.min(width, height);
    if (size < 1) {
        throw new Error("The source image is empty.");
    }
    const copy = ProceduralTextureProvider.createFromTexture(texture);
    const reader = copy.control as ProceduralTextureProvider;
    const bytes = new Uint8Array(size * size * CHANNELS);
    reader.getPixels(Math.floor((width - size) / 2), Math.floor((height - size) / 2), size, size, bytes);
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
const CROSS_RADIUS = Math.round(TILE_SIZE * 0.105);
const FEATHER = Math.round(TILE_SIZE * 0.04);

export function makeReference(source: SquarePixels): Uint8Array {
    const result = new Uint8Array(TILE_SIZE * TILE_SIZE * CHANNELS);
    for (let y = 0; y < TILE_SIZE; y++) {
        for (let x = 0; x < TILE_SIZE; x++) {
            const index = offset(x, y, TILE_SIZE);
            copySample(source, x, y, result, index);
            result[index + 3] = 255;
        }
    }
    return result;
}

function seamDistance(x: number, y: number): number {
    return Math.min(Math.abs(x + 0.5 - HALF), Math.abs(y + 0.5 - HALF));
}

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

export function blendWrapEdges(bytes: Uint8Array, size: number = TILE_SIZE): void {
    const collar = Math.max(1, Math.round(40 * size / TILE_SIZE));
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

export function measureSeams(bytes: Uint8Array, includeMaskedCross: boolean): number {
    const cuts = includeMaskedCross
        ? [-CROSS_RADIUS, -16, 0, 16, CROSS_RADIUS]
        : [-16, 0, 16];
    const costs: number[] = [];
    for (const axis of ["x", "y"] as const) {
        for (const span of [2, 8, 24, 64]) {
            for (let start = 0; start < TILE_SIZE; start += 32) {
                for (const cut of cuts) {
                    const baseline = (windowCost(bytes, axis, cut - 80, span, start)
                        + windowCost(bytes, axis, cut + 80, span, start)) / 2;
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

export function matchesMaterial(reference: Uint8Array, candidate: Uint8Array): boolean {
    const expected = materialStats(reference);
    const actual = materialStats(candidate);
    const colorDistance = expected.mean.reduce((sum, value, index) => sum + Math.abs(value - actual.mean[index]), 0) / 3;
    return colorDistance <= 36 && actual.detail >= expected.detail * 0.3;
}

function materialStats(bytes: Uint8Array): { mean: number[]; detail: number } {
    const mean = [0, 0, 0];
    let detail = 0;
    let count = 0;
    for (let y = 4; y < TILE_SIZE - 4; y += 8) {
        for (let x = 4; x < TILE_SIZE - 4; x += 8) {
            const center = offset(x, y, TILE_SIZE);
            for (let channel = 0; channel < 3; channel++) mean[channel] += bytes[center + channel];
            detail += rgbDistance(bytes, center, offset(x + 4, y, TILE_SIZE));
            detail += rgbDistance(bytes, center, offset(x, y + 4, TILE_SIZE));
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
    for (let along = start; along < start + 32; along += 4) {
        const a = axis === "x" ? offset(left, along, TILE_SIZE) : offset(along, left, TILE_SIZE);
        const b = axis === "x" ? offset(right, along, TILE_SIZE) : offset(along, right, TILE_SIZE);
        sum += rgbDistance(bytes, a, b);
        for (let channel = 0; channel < 3; channel++) {
            const gradientA = bytes[a + stride + channel] - bytes[a + channel];
            const gradientB = bytes[b + stride + channel] - bytes[b + channel];
            sum += Math.abs(gradientA - gradientB) / 6;
        }
    }
    return sum / 8;
}

export function resizeTile(bytes: Uint8Array, size: number): Uint8Array {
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

export function makeRepeatPreview(bytes: Uint8Array, tileSize: number = TILE_SIZE): Texture {
    const repeatSize = Math.min(256, tileSize);
    const size = repeatSize * 3;
    const result = new Uint8Array(size * size * CHANNELS);
    const step = tileSize / repeatSize;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const start = offset((x % repeatSize) * step, (y % repeatSize) * step, tileSize);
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
```

</details>
