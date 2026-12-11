/**
 * BendRealityTypes — shared contracts for every Bend Reality module.
 * Docs: Assets/BendReality/Docs/ARCHITECTURE.md. Change on purpose and tell the team.
 * Types and constants only: no components, no side effects.
 */

/** App flow stages. Only AppController changes the current stage. */
export enum AppStage {
  Idle = "Idle",
  CaptureShape = "CaptureShape",
  CaptureSkin = "CaptureSkin",
  Uploading = "Uploading",
  Generating = "Generating",
  Ready = "Ready",
  FindWall = "FindWall",
  Placing = "Placing",
  Placed = "Placed",
  Error = "Error",
  // Game loop (v0.3, 11 Dec): scan → catch 2 textures → splice → signal → hunt → rift → emerge → payoff.
  Title = "Title",
  Intro = "Intro",
  ScanShape = "ScanShape",
  Catch = "Catch",
  Splice = "Splice",
  Brewing = "Brewing",
  Signal = "Signal",
  Hunt = "Hunt",
  Portal = "Portal",
  Emerge = "Emerge",
  Payoff = "Payoff",
  Caught = "Caught",
}

// ---------------------------------------------------------------------------
// Game loop contract (v0.3). Sofya's portal and Liam's payoff plug in through
// PortalModule / PayoffModule on AppController's portalSlot / payoffSlot.
// Additive only: see INTEGRATION.md §10.
// ---------------------------------------------------------------------------

/** Where the hunt ended: a vertical, user-facing surface. World space, cm. */
export interface WallHit {
  position: vec3
  /** Unit normal pointing out of the wall, toward the wearer (|normal.y| < 0.25). */
  normal: vec3
  /** Head-to-hit distance when it was found. */
  distanceCm: number
}

/** The finished object, handed to the portal and the payoff. */
export interface Asset {
  generationId: string
  /** Disabled until the portal shows it. About 35 cm, centred on its base. You may re-parent and enable it. */
  model: SceneObject
  /** Size of the model's bounds in cm. */
  sizeCm: vec3
  /** The spliced hybrid: 512² seamless (mirrored 2×2) RGBA8, CPU-readable. */
  skin: Texture
  /** The two catches it was spliced from (256² each), kept for layered or animated skins. */
  skinA: Texture
  skinB: Texture
  /** The skin material on the model (a TriplanarSkinPreview clone). Reuse it for wall tiling. */
  material: Material
  /** Display name, e.g. "RUST × MOSS". */
  name: string
}

/** A rift on the wall. Implemented by PortalLite (ours) or Sofya's portal. */
export interface PortalModule {
  /** Open on `hit`; call `done(anchor)` once open. `anchor` sits on the wall, +Z out of it. */
  open(hit: WallHit, asset: Asset, done: (anchor: SceneObject) => void): void
  close(): void
  /** True if the module plays the object's emergence itself (otherwise Emerge.ts does). */
  emerges?: boolean
}

/**
 * The "reality bends" effect. Implemented by PayoffDeck (one effect per round from BR_Payoffs' children), each effect
 * under it, and TilePayoff (the fallback when payoffSlot is empty). Rules (Docs/INTEGRATION.md §11):
 * - play() starts it. Call done() exactly once, by about 5 s after play() (AppController's watchdog stops it at 6 s;
 *   PayoffDeck calls done() itself at 5.5 s). Never call done() synchronously inside play().
 * - After done() the visuals may stay in the room through the Caught card. stop() comes on Again, Done, Reset, the
 *   Director's Replay payoff and Next effect, and the watchdog.
 * - stop() is idempotent and safe at any moment, mid-play too: cancel every timer and event, destroy everything the
 *   effect made, and never touch asset.model itself (it is the trophy), only copies (PayoffKit.cloneModel).
 *   A second play() while one is running stops the first.
 * - Copies of the model: at most PayoffKit.cloneBudget(asset, wanted) (up to about 24, under 400k triangles with the
 *   trophy), sharing asset.material; never clone a material per copy.
 * - Keep reality recognisable: real scale, physical behaviour, seamless skins (skinA / skinB), no abstract tile grids.
 */
export interface PayoffModule {
  play(asset: Asset, hit: WallHit, anchor: SceneObject, done: () => void): void
  stop(): void
}

/** Shape views, in the order Tripo multiview expects them (front, left, back, right). */
export type ViewName = "front" | "left" | "back" | "right"
export const VIEW_ORDER: ViewName[] = ["front", "left", "back", "right"]

/** Bearing of each view around the object, in degrees, relative to the first (front) capture. */
export const VIEW_BEARING_DEG: Record<ViewName, number> = {
  front: 0,
  left: 90,
  back: 180,
  right: 270,
}

/**
 * Crop in CameraModule's still-capture space: [-1, 1] per axis, y up.
 * Build it with Rect.create(left, right, bottom, top). Centred 50% = (-0.5, 0.5, -0.5, 0.5).
 * Keep the crop's pixel aspect equal to the output size (square output means a square crop in pixels).
 */
export interface CameraCrop {
  left: number
  right: number
  bottom: number
  top: number
}

export interface CapturedView {
  view: ViewName
  texture: Texture
  /** Base64 JPEG without a data: prefix. Filled by ImageEncoder before upload. */
  base64Jpeg?: string
}

export interface SkinCapture {
  texture: Texture
  base64Jpeg?: string
}

export enum GenerationStatus {
  Pending = "Pending",
  Running = "Running",
  Succeeded = "Succeeded",
  Failed = "Failed",
  Cancelled = "Cancelled",
}

export enum GenerationPhase {
  Shape = "Shape",
  Skin = "Skin",
}

export interface GenerationJob {
  provider: string
  phase: GenerationPhase
  taskId: string
  status: GenerationStatus
  /** 0..100 */
  progress: number
  /** GLB URL once Succeeded. Signed URLs can expire, so download promptly. */
  glbUrl?: string
  /** Optional preview/thumbnail image URL from the provider. */
  thumbnailUrl?: string
  error?: string
}

/** Implemented by MeshyProvider, TripoProvider and DemoProvider. */
export interface IGenerationProvider {
  readonly name: string
  /** Multi-image to 3D (geometry). Returns a provider task id. */
  startShape(views: CapturedView[]): Promise<string>
  /** Retexture an existing shape task using the skin image. Returns a provider task id. */
  startSkin(shapeTaskId: string, skin: SkinCapture): Promise<string>
  /** Poll one task. */
  poll(taskId: string, phase: GenerationPhase): Promise<GenerationJob>
}

/** One World Query wall sample (WallFinder → AppController/UI/Haptics). */
export interface WallSample {
  hit: boolean
  isVertical: boolean
  /** Head-to-hit distance in cm (median filtered). */
  distanceCm: number
  position?: vec3
  normal?: vec3
}

// ---------------------------------------------------------------------------
// BLE: AtomS3R haptics. Same service as Assets/SpecsBleTest, so the test sketch
// and sender keep working. The firmware adds the command and status characteristics.
// ---------------------------------------------------------------------------
export const BLE = {
  deviceName: "BendReality Haptics",
  serviceUuid: "09f23cbd-8ebe-4784-bb6b-ef88bca10341",
  /** Existing test characteristic (write 0x01). */
  testCharUuid: "09f23cbd-8ebe-4784-bb6b-ef88bca10342",
  /** Haptic command characteristic (write / write-without-response). */
  commandCharUuid: "09f23cbd-8ebe-4784-bb6b-ef88bca10343",
  /** Optional status characteristic (notify): [batteryPct, mode]. */
  statusCharUuid: "09f23cbd-8ebe-4784-bb6b-ef88bca10344",
} as const

/** First byte of every haptic command. */
export enum HapticCommand {
  Stop = 0x00,
  Ping = 0x01,
  /** "Your model is ready": 3 long buzzes. */
  ModelReady = 0x10,
  /** Repeating pulse. Payload: [0x20, intervalMs / 10, strength 0..255]. */
  Proximity = 0x20,
  /** Within lock distance: strong double buzz, then stop. */
  WallLocked = 0x21,
  /** Slow breathing pulse while generating (optional). */
  Generating = 0x30,
}

export interface HapticMessage {
  command: HapticCommand
  /** Proximity only. 100..2550 ms. */
  intervalMs?: number
  /** Proximity only. 0..255. */
  strength?: number
}

/** Encode a HapticMessage into the bytes the firmware expects. */
export function encodeHaptic(msg: HapticMessage): Uint8Array {
  if (msg.command === HapticCommand.Proximity) {
    const interval10 = Math.max(10, Math.min(255, Math.round((msg.intervalMs ?? 1000) / 10)))
    const strength = Math.max(0, Math.min(255, Math.round(msg.strength ?? 200)))
    return new Uint8Array([msg.command, interval10, strength])
  }
  return new Uint8Array([msg.command])
}

// ---------------------------------------------------------------------------
// Tuning constants (centimetres / ms). Tweak here, not in the modules.
// ---------------------------------------------------------------------------
export const TUNING = {
  capture: {
    /** Square still size (outputWidth = outputHeight) for the CaptureSession. Must be even. */
    stillOutputPx: 1024,
    /** Shape views: square crop whose height is this fraction of the full image height. */
    shapeCropHeightFrac: 0.7,
    /** Skin: square crop whose height is this fraction of the full image height. */
    skinCropHeightFrac: 0.4,
    viewWindowDeg: 20,
    ringRadiusCm: 60,
  },
  generation: {
    pollMs: 3000,
    pollMaxMs: 6000,
    timeoutMs: 6 * 60 * 1000,
    targetPolycount: 30000,
  },
  model: {
    targetSizeCm: 35,
    wallGapCm: 2,
  },
  wall: {
    maxRayCm: 600,
    sideRayDeg: 15,
    verticalNormalMaxY: 0.25,
    lockDistanceCm: 200,
    unlockDistanceCm: 230,
    farDistanceCm: 600,
    farIntervalMs: 1000,
    nearIntervalMs: 120,
    medianWindow: 3,
    resendChangeRatio: 0.1,
  },
  haptics: {
    firmwareFailsafeMs: 3000,
    scanTimeoutSeconds: 15,
  },
} as const

/**
 * Centred square crop for a capture stream of streamWidth x streamHeight pixels.
 * heightFrac = fraction of the image height to keep (0..1).
 */
export function centredSquareCrop(streamWidth: number, streamHeight: number, heightFrac: number): CameraCrop {
  const h = Math.max(0.05, Math.min(1, heightFrac))
  const w = Math.min(1, (h * streamHeight) / streamWidth)
  return {left: -w, right: w, bottom: -h, top: h}
}

/** Map wall distance to pulse interval (linear, far → near). */
export function proximityIntervalMs(distanceCm: number): number {
  const w = TUNING.wall
  const t = (w.farDistanceCm - distanceCm) / (w.farDistanceCm - w.lockDistanceCm)
  const clamped = Math.max(0, Math.min(1, t))
  return Math.round(w.farIntervalMs + (w.nearIntervalMs - w.farIntervalMs) * clamped)
}
