# Architecture

## 1. Module map

```
              ┌───────────────────── AppController (Core · integrator: Harry) ─────────────────────┐
              │  owns AppStage, wires the modules together, the only place stages change            │
              └───┬────────────┬──────────────┬────────────────┬──────────────┬──────────────┬──────┘
                  │            │              │                │              │              │
           ShapeCapture   SkinCapture   GenerationService   ModelLoader     WallFinder    HapticsLink
           (Liam)         (Julia)       (Harry)             (Harry)         (Sofya)       (Roland)
           GuidedObject-  crop frame,    ├ SnapCloudProvider ─► Snap Cloud      │              │ BLE
           Scan           Use/Retake     ├ MeshyProvider       fn `meshy` ─►  WallPlacer    AtomS3R
                  │            │         │  (direct, tests)    Meshy API      (Sofya)       (AtomS3Hack/)
                  └─ still capture +     └ DemoProvider        Storage `models/`
                     ImageEncoder (shared)
                                UI: each owner's stage UI + shared FlowPanel, ProgressUI, DebugPanel (Harry)
```

Owners, branches and merge rules: [INTEGRATION.md](INTEGRATION.md).

Rules:
- **AppController is the only writer of `AppStage`.** Modules expose methods and fire events, and never
  change stage themselves.
- Modules don't reference each other directly, only through AppController. The exception is the Capture
  helpers, which are shared utilities.
- UI reads state through AppController's `onStageChanged` and module events, and calls AppController methods.

## 2. Data flow

```
Still capture (crop) -> Texture -> ImageEncoder.toBase64Jpeg -> CapturedView                  (Liam)
ShapeCapture.onComplete(views[4])  -> AppController -> GenerationService.startShape(views)    (straight away)
  SnapCloudProvider.startShape     -> fn meshy {shape}  -> Meshy multi-image-to-3d, no texture
SkinCapture.onComplete(skin)       -> AppController -> GenerationService.submitSkin(skin)     (Julia, any time)
  SnapCloudProvider.startSkin      -> fn meshy {skin}   -> held until the shape is done
GenerationService polls fn meshy {status} every 3 s:
  shape SUCCEEDED -> GLB copied to models/<id>/shape.glb -> ModelLoader.load -> onModelReady(Shape)
                  -> held skin starts: Meshy retexture
  skin SUCCEEDED  -> GLB copied to models/<id>/skin.glb  -> ModelLoader.load -> onModelReady(Skin)
ModelResult        -> AppController -> WallPlacer.beginGhost(result.object, result.sizeCm)    (Sofya)
WallFinder.onWallSample            -> WallSample { distanceCm, position, normal, isVertical } (Sofya)
HapticsLink.send(cmd)              -> BLE write to the AtomS3R                                (Roland)
WallPlacer.place()                 -> model on the wall
```

## 3. State machine (`AppStage`)

```
Idle ─start─> CaptureShape ─4 views─> CaptureSkin ─skin ok─> Uploading ─skin sent─> Generating
  ▲                 │                                                                  │
  │                 └─ startShape() fires here, so generation runs in the background   │ final GLB
  │                    during CaptureSkin (the shape may even finish first)            ▼ downloaded
Placed <─pinch─ Placing <─≤200cm─ FindWall <─user "find wall"/auto──────────────────── Ready
  │                 └──>230cm──> FindWall
  └─"Make another"─> Idle            any ──error──> Error ─retry/demo─> previous stage / Idle
```

Generation has its own status (`GenerationJob`) next to `AppStage`, because it runs across several stages. The
untextured shape shows as a preview as soon as it arrives. If the retexture fails, Ready uses the shape with the
photo-skin preview.

Haptic cues by stage: `Generating` → `Generating` (optional slow breath). `Ready` → `ModelReady`.
`FindWall` → `Proximity(interval)`. `Placing` → `WallLocked`. Everything else → `Stop`.

## 4. Public API per module (the contract between owners)

| Module | Owner | File | Public surface |
|---|---|---|---|
| AppController | Harry (integrator) | `Scripts/Core/AppController.ts` | `stage`, `onStageChanged: Event<AppStage>`, `start()`, `submitViews(views)`, `submitSkin(skin)`, `findWall()`, `placeModel()`, `reset()`, `demoMode: boolean` |
| Still capture | Liam | inside `Scripts/Capture/GuidedObjectScan.ts` today | `warmUp()`, `capture(crop?: CameraCrop): Promise<Texture>` (mock: returns the next bundled test photo) |
| ImageEncoder | shared | `Scripts/Capture/ImageEncoder.ts` | `encodeTextureToJpegBase64(tex): Promise<string>` |
| ShapeCapture | Liam | `Scripts/Capture/GuidedObjectScan.ts` | `begin()`, `onViewCaptured: Event<CapturedView>`, `onComplete: Event<CapturedView[]>` (fires on the 4th view), `retake(view)` |
| SkinCapture | Julia | `Scripts/SkinCapture/SkinCapture.ts` | `begin()`, `onComplete: Event<SkinCapture>` |
| GenerationService | Harry | `Scripts/Generation/GenerationService.ts` | `startShape(views)`, `submitSkin(skin)`, `cancel()`, `onJobUpdate: Event<GenerationJob>`, `onModelReady: Event<ModelResult>` (Shape, then Skin), `onError: Event<string>` |
| IGenerationProvider | Harry | `Scripts/Generation/*Provider.ts` | see `BendRealityTypes.ts`. `SnapCloudProvider` (default), `MeshyProvider` (direct), `DemoProvider` |
| ModelLoader | Harry | `Scripts/Download/ModelLoader.ts` | `load(url, generationId, phase): Promise<ModelResult>`; `applyPreviewSkin(obj, skinTex, material)` is in `Scripts/Download/SkinPreview.ts` |
| WallFinder | Sofya | `Scripts/Wall/WallFinder.ts` | `startScan()`, `stopScan()`, `onWallSample: Event<WallSample>`, `onLockChanged: Event<boolean>` |
| WallPlacer | Sofya | `Scripts/Wall/WallPlacer.ts` | `beginGhost(model: SceneObject, sizeCm: vec3)`, `swapModel(model)` (keeps the pose), `place(): boolean` |
| HapticsLink | Roland | `Scripts/Haptics/HapticsLink.ts` | `connect()`, `isConnected`, `onConnectionChanged: Event<boolean>`, `send(cmd: HapticMessage)` |
| UI | each owner | own prefab; shared panels in `Scripts/UI/` | listens to AppController and modules; no logic beyond presentation |

Events: use Interaction Kit's helper, `import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"`
(UIKit uses the same one). Keep the `Event` private, expose `event.publicApi()`, and call `event.invoke(arg)`.

## 5. Scene layout (to be built, one root)

```
BendReality                       (root, near top of hierarchy, below Camera/IK)
├── BR_AppController              AppController + config inputs (provider, demo mode)          Harry
├── BR_Capture                    prefab instance: Guided Object Scan (shape views)             Liam
├── BR_SkinCapture                prefab instance: SkinCapture + SkinCropFrame                  Julia
├── BR_Generation                 GenerationService + provider + Snap Cloud credentials holder Harry
├── BR_ModelRoot                  parent of the downloaded models (ModelLoader)                 Harry
├── BR_Wall                       prefab instance: WallFinder + WallPlacer + WallGhost          Sofya
├── BR_Haptics                    prefab instance: HapticsLink (BluetoothCentralModule input)   Roland
└── BR_UI                         shared UIKit panels: FlowPanel, ProgressUI, DebugPanel        Harry
```

Each feature's prefab lives in `Assets/BendReality/Prefabs/<Feature>/`, so it merges without touching `Scene.scene`
(see INTEGRATION §5). Prefabs to make: `CaptureRing`, `ViewMarker`, `SkinCropFrame`,
`ProgressRing`, `WallGhost`, `FlowPanel`.

Assets: `Materials/TriplanarSkinPreview` (instant skin), `Materials/RevealDissolve` (stretch),
`Textures/TestPhotos/*` (editor mock photos), `Models/DemoHybrid.glb` (Demo provider),
`Audio/*` (ready, lock and capture cues, used when the buzzer is absent).

Project assets needed (one each, shared): `InternetModule`, `RemoteMediaModule` (via require),
`CameraModule` (via require), `WorldQueryModule` (via require), `BluetoothCentralModule` asset, and the Snap Cloud
`SupabaseProject` credentials asset (in `Assets/BendReality/SnapCloud/`). One already
exists at `Assets/SpecsBleTest/Scripts/Specs BLE Test Module.bluetoothCentralModule`; reuse it rather than
making a second one.

## 6. Editor and device matrix

| Module | Lens Studio Preview | Specs device |
|---|---|---|
| Camera stills | ✗, so mock with `Textures/TestPhotos` | ✓ |
| Internet / providers | ✓ (Device Type Override = Specs) | ✓ (with Extended Permissions) |
| Snap Cloud (function, storage) | ✓ | ✓ |
| GLB load | ✓ | ✓ |
| World Query walls | partial (simulated room) | ✓ |
| BLE | ✗, so mock logs commands | ✓ |

Each module checks `global.deviceInfoSystem.isEditor()` (or a `useMock` input) and switches to its mock.
