# Architecture

## 1. Module map

```
                 ┌──────────────────────── AppController (Core) ────────────────────────┐
                 │  owns AppStage, wires modules together, the only place stages change  │
                 └───┬──────────┬───────────┬────────────┬────────────┬─────────────┬────┘
                     │          │           │            │            │             │
             ShapeCaptureGuide  SkinCapture  GenerationService  ModelLoader   WallFinder   HapticsLink
              (Capture)        (Capture)    (Generation)       (Download)     (Wall)       (Haptics)
                     │          │           │  ├ MeshyProvider    │             │             │ BLE
                     └─ CameraStillCapture ─┘  ├ TripoProvider    │             │         AtomS3R
                        (CaptureSession+crop)  └ DemoProvider     │         WallPlacer   (Firmware)
                        ImageEncoder                              │
                                                         UI (FlowPanelUI, CaptureHUD, ProgressUI, DebugPanel)
```

Rules:
- **AppController is the only writer of `AppStage`.** Modules expose methods and fire events, and never
  change stage themselves.
- Modules don't reference each other directly, only through AppController. The exception is the Capture
  helpers, which are shared utilities.
- UI reads state through AppController's `onStageChanged` and module events, and calls AppController methods.

## 2. Data flow

```
CameraStillCapture.capture(crop)    -> Texture (square, cropped by CameraModule.CaptureSession)
ImageEncoder.toBase64Jpeg(tex)      -> string                     (Base64.encodeTextureAsync)
  CapturedView[] (front/left/back/right) + SkinCapture
GenerationService.start(views, skin) -> GenerationJob updates (progress, status)
  provider.startShape(views)         -> shapeTaskId
  provider.startSkin(shapeTaskId, skin) -> skinTaskId
  provider.poll(taskId)              -> GenerationJob { glbUrl }
ModelLoader.load(glbUrl)            -> SceneObject (normalised, 35 cm)
WallFinder.onWallSample             -> WallSample { distanceCm, position, normal, isVertical }
HapticsLink.send(cmd)               -> BLE write to the AtomS3R
WallPlacer.place(model, sample)     -> model on the wall
```

## 3. State machine (`AppStage`)

```
Idle ─start─> CaptureShape ─views ok─> CaptureSkin ─skin ok─> Uploading ─job started─> Generating
  ▲                                                                                      │
  │                                                     shape ready (instant skin preview)┤
  │                                                                                      ▼
Placed <─pinch─ Placing <─≤200cm─ FindWall <─user "find wall"/auto─ Ready <─glb downloaded─┘
  │                 └──>230cm──> FindWall
  └─"Make another"─> Idle            any ──error──> Error ─retry/demo─> previous stage / Idle
```

Haptic cues by stage: `Generating` → `Generating` (optional slow breath). `Ready` → `ModelReady`.
`FindWall` → `Proximity(interval)`. `Placing` → `WallLocked`. Everything else → `Stop`.

## 4. Public API per module (the contract between owners)

| Module | File | Public surface |
|---|---|---|
| AppController | `Scripts/Core/AppController.ts` | `stage`, `onStageChanged: Event<AppStage>`, `start()`, `submitViews(views)`, `submitSkin(skin)`, `findWall()`, `placeModel()`, `reset()`, `demoMode: boolean` |
| CameraStillCapture | `Scripts/Capture/CameraStillCapture.ts` | `warmUp()`, `capture(crop?: CameraCrop): Promise<Texture>` (mock: returns the next bundled test photo) |
| ImageEncoder | `Scripts/Capture/ImageEncoder.ts` | `toBase64Jpeg(tex, quality): Promise<string>` |
| ShapeCaptureGuide | `Scripts/Capture/ShapeCaptureGuide.ts` | `begin(anchorWorldPos)`, `onViewCaptured: Event<CapturedView>`, `onComplete: Event<CapturedView[]>`, `retake(view)` |
| SkinCapture | `Scripts/Capture/SkinCapture.ts` | `begin()`, `onComplete: Event<SkinCapture>` |
| GenerationService | `Scripts/Generation/GenerationService.ts` | `start(views, skin)`, `onJobUpdate: Event<GenerationJob>`, `cancel()` |
| IGenerationProvider | `Scripts/Generation/*Provider.ts` | see `BendRealityTypes.ts` |
| ModelLoader | `Scripts/Download/ModelLoader.ts` | `load(url): Promise<SceneObject>`, `applyPreviewSkin(obj, skinTex)` |
| WallFinder | `Scripts/Wall/WallFinder.ts` | `startScan()`, `stopScan()`, `onWallSample: Event<WallSample>`, `onLockChanged: Event<boolean>` |
| WallPlacer | `Scripts/Wall/WallPlacer.ts` | `beginGhost(model)`, `place(): boolean` |
| HapticsLink | `Scripts/Haptics/HapticsLink.ts` | `connect()`, `isConnected`, `onConnectionChanged: Event<boolean>`, `send(cmd: HapticMessage)` |
| UI | `Scripts/UI/*.ts` | listens to AppController and modules; no logic beyond presentation |

Events: use Interaction Kit's helper, `import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"`
(UIKit uses the same one). Keep the `Event` private, expose `event.publicApi()`, and call `event.invoke(arg)`.

## 5. Scene layout (to be built, one root)

```
BendReality                       (root, near top of hierarchy, below Camera/IK)
├── BR_AppController              AppController + config inputs (provider, demo mode, API config)
├── BR_Capture                    CameraStillCapture, ShapeCaptureGuide, SkinCapture
│   └── BR_CaptureRing            prefab instance: ring + 4 view markers
├── BR_Generation                 GenerationService + active provider component
├── BR_ModelRoot                  parent of the downloaded models (ModelLoader)
├── BR_Wall                       WallFinder + WallPlacer
│   └── BR_WallGhost              prefab instance: placement ghost / reticle
├── BR_Haptics                    HapticsLink (BluetoothCentralModule input)
└── BR_UI                         UIKit panels: FlowPanel, CaptureHUD, ProgressUI, DebugPanel
```

Prefabs to make (under `Assets/BendReality/Prefabs/`): `CaptureRing`, `ViewMarker`, `SkinCropFrame`,
`ProgressRing`, `WallGhost`, `FlowPanel`.

Assets: `Materials/TriplanarSkinPreview` (instant skin), `Materials/RevealDissolve` (stretch),
`Textures/TestPhotos/*` (editor mock photos), `Models/DemoHybrid.glb` (Demo provider),
`Audio/*` (ready, lock and capture cues, used when the buzzer is absent).

Project assets needed (one each, shared): `InternetModule`, `RemoteMediaModule` (via require),
`CameraModule` (via require), `WorldQueryModule` (via require), `BluetoothCentralModule` asset. One already
exists at `Assets/SpecsBleTest/Scripts/Specs BLE Test Module.bluetoothCentralModule`; reuse it rather than
making a second one.

## 6. Editor and device matrix

| Module | Lens Studio Preview | Specs device |
|---|---|---|
| Camera stills | ✗, so mock with `Textures/TestPhotos` | ✓ |
| Internet / providers | ✓ (Device Type Override = Specs) | ✓ (with Extended Permissions) |
| GLB load | ✓ | ✓ |
| World Query walls | partial (simulated room) | ✓ |
| BLE | ✗, so mock logs commands | ✓ |

Each module checks `global.deviceInfoSystem.isEditor()` (or a `useMock` input) and switches to its mock.
