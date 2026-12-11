import {CameraCrop} from "../Core/BendRealityTypes"

export type AimedCrop = {crop: CameraCrop; summary: string}
export type Depth = {distance: number; hits: number; rays: number}

/**
 * Where an object the wearer centred in the cube landed in the old centred crop (84% of the image's shorter
 * side): 42% of the crop's half side left of centre and 5% below, the same in all four device photos
 * (temp/, 10 Dec 2026, about 65 cm away). y up. The fallback when the camera calibration is unavailable;
 * it is only right near that distance.
 */
const MEASURED_OFFSET = new vec2(-0.42, -0.047)
/** The old crop's side, as a fraction of the image's shorter side. */
const DEFAULT_SIDE = 0.84
/** The tightest crop, as a fraction of the shorter side: a margin for calibration error. */
const MIN_SIDE = 0.3
/** Depth rays: the centre, then a quarter of the cube to each side. */
const FAN = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
const MIN_DEPTH = 15
const MAX_DEPTH = 300
const RAY_TIMEOUT = 0.25

/**
 * Aims a still at what the wearer framed. The colour camera sits on the right of Specs and doesn't look
 * exactly where the eyes do, so a centred crop puts a centred object off to the left, by more the closer
 * it is (parallax). This projects the target through the camera's own calibration (DeviceCamera
 * extrinsics + intrinsics) and crops a square around it.
 */
export class RightCameraAim {
  private readonly camera?: DeviceCamera
  private readonly pixelUnits: boolean

  private constructor(
    readonly width: number,
    readonly height: number,
    calibrated: Calibration | undefined,
    private readonly name: string,
  ) {
    this.camera = calibrated?.camera
    this.pixelUnits = calibrated?.pixelUnits ?? false
  }

  /** For a still stream: the calibration of the camera the stream belongs to. */
  static forStream(stream: CameraModule.StreamInfo): RightCameraAim {
    const location = stream.camera.location
    const id = location === CameraModule.CameraLocation.Left ? CameraModule.CameraId.Left_Color
      : location === CameraModule.CameraLocation.Right ? CameraModule.CameraId.Right_Color
        : CameraModule.CameraId.Default_Color
    return new RightCameraAim(stream.width, stream.height, calibration(id), stream.description)
  }

  /** Preview has no still stream: a dry run in the calibrated image itself, when Preview has one. */
  static forPreview(): RightCameraAim | undefined {
    const calibrated = calibration(CameraModule.CameraId.Right_Color)
    const resolution = calibrated?.camera.resolution
    return resolution && new RightCameraAim(resolution.x, resolution.y, calibrated, "Preview")
  }

  /** One log line: what the crops are computed against, and a check against the test photos. */
  describe(): string {
    const size = this.name + " " + this.width + "×" + this.height
    const camera = this.camera
    if (!camera) return size + ", no calibration: crops use the offset measured from the test photos"
    const resolution = camera.resolution
    const at = camera.pose.multiplyPoint(vec3.zero())
    const ahead = this.pixel(new vec3(0, 0, -65))
    const measured = this.measuredCentre()
    return size + ", calibrated at " + resolution.x + "×" + resolution.y
      + " (focal " + camera.focalLength.x.toFixed(0) + " px, project() in " + (this.pixelUnits ? "pixels" : "0–1") + ")"
      + ", camera at " + [at.x, at.y, at.z].map((value) => value.toFixed(1)).join(", ") + " cm from the device centre"
      + "; 65 cm straight ahead lands " + (ahead ? this.where(ahead) : "outside the image")
      + " (the test photos say " + this.where(measured) + ")"
  }

  /** The crop from the test photos: the session default, kept when a shot can't be aimed. */
  measuredCrop(): CameraCrop {
    const centre = this.measuredCentre()
    return this.square(centre.x, centre.y, DEFAULT_SIDE * Math.min(this.width, this.height) / 2).crop
  }

  /**
   * A square crop around world `points` (cm) as the camera sees them, `framing` times their outline;
   * undefined when it can't be placed. `head` is the DeviceTracking camera's transform.
   */
  aim(points: vec3[], head: Transform, framing: number): AimedCrop | undefined {
    if (!this.camera || points.length === 0) return undefined
    const toDevice = head.getInvertedWorldTransform()
    const pixels = points.map((point) => this.pixel(toDevice.multiplyPoint(point)))
    if (pixels.some((pixel) => !pixel)) return undefined
    const xs = pixels.map((pixel) => pixel!.x)
    const ys = pixels.map((pixel) => pixel!.y)
    const middle = new vec2((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2)
    // Far outside the image means the projection can't be trusted, not that the object is there.
    if (Math.abs(middle.x / this.width - 0.5) > 0.75 || Math.abs(middle.y / this.height - 0.5) > 0.75) return undefined

    const shorter = Math.min(this.width, this.height)
    const extent = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2
    const half = clamp(extent * framing, MIN_SIDE * shorter / 2, shorter / 2)
    const placed = this.square(middle.x, middle.y, half)
    return {
      crop: placed.crop,
      summary: "object " + this.where(middle) + ", " + Math.round(2 * half) + " px square ("
        + percent(2 * half / shorter) + " of the shorter side)" + (placed.moved ? ", pushed inside the image" : ""),
    }
  }

  /**
   * World `points` (cm) as this still sees them from the head pose `head` (the DeviceTracking camera's world
   * transform, e.g. frozen at the shutter): 0–1 across and down the still, top-left origin, not clamped. An entry is
   * undefined for a point behind the camera; the whole result is undefined without a calibration.
   */
  toStillUv(points: vec3[], head: mat4): (vec2 | undefined)[] | undefined {
    if (!this.camera) return undefined
    const toDevice = head.inverse()
    return points.map((point) => {
      const pixel = this.pixel(toDevice.multiplyPoint(point))
      return pixel && new vec2(pixel.x / this.width, pixel.y / this.height)
    })
  }

  /** A point in device reference space (cm, looking down -Z) to pixels of the still stream, top-left origin. */
  private pixel(point: vec3): vec2 | undefined {
    const camera = this.camera
    if (!camera || point.z > -1) return undefined
    const resolution = camera.resolution
    let uv = camera.project(point)
    if (this.pixelUnits) uv = new vec2(uv.x / resolution.x, uv.y / resolution.y)
    // A stream with another aspect is taken as the largest centred region of the calibrated image.
    const calibrated = resolution.x / resolution.y
    const aspect = this.width / this.height
    let u = uv.x
    let v = uv.y
    if (aspect < calibrated * 0.99) {
      const span = aspect / calibrated
      u = (u - (1 - span) / 2) / span
    } else if (aspect > calibrated * 1.01) {
      const span = calibrated / aspect
      v = (v - (1 - span) / 2) / span
    }
    const pixel = new vec2(u * this.width, v * this.height)
    return Number.isFinite(pixel.x) && Number.isFinite(pixel.y) ? pixel : undefined
  }

  private measuredCentre(): vec2 {
    const half = DEFAULT_SIDE * Math.min(this.width, this.height) / 2
    return new vec2(this.width / 2 + MEASURED_OFFSET.x * half, this.height / 2 - MEASURED_OFFSET.y * half)
  }

  /** A square of half side `half` px centred on (x, y), moved to stay inside the image. */
  private square(x: number, y: number, half: number): {crop: CameraCrop; moved: boolean} {
    const centreX = clamp(x, half, this.width - half)
    const centreY = clamp(y, half, this.height - half)
    return {
      crop: {
        left: 2 * (centreX - half) / this.width - 1,
        right: 2 * (centreX + half) / this.width - 1,
        bottom: 1 - 2 * (centreY + half) / this.height,
        top: 1 - 2 * (centreY - half) / this.height,
      },
      moved: Math.abs(centreX - x) > 0.5 || Math.abs(centreY - y) > 0.5,
    }
  }

  private where(pixel: vec2): string {
    return "at " + percent(pixel.x / this.width) + " across, " + percent(pixel.y / this.height) + " down"
  }
}

/** A cube's eight corners in world space. */
export function cubeCorners(center: vec3, rotation: quat, size: number): vec3[] {
  const corners: vec3[] = []
  for (const x of [-0.5, 0.5]) {
    for (const y of [-0.5, 0.5]) {
      for (const z of [-0.5, 0.5]) corners.push(center.add(rotation.multiplyVec3(new vec3(x, y, z).uniformScale(size))))
    }
  }
  return corners
}

/** A sphere's outline as seen by a viewer with `rotation`: its centre and four points on its rim. */
export function sphereOutline(center: vec3, radius: number, rotation: quat): vec3[] {
  const right = rotation.multiplyVec3(vec3.right()).uniformScale(radius)
  const up = rotation.multiplyVec3(vec3.up()).uniformScale(radius)
  return [center, center.add(right), center.sub(right), center.add(up), center.sub(up)]
}

/** CameraModule's crop space: [-1, 1] per axis, y up. */
export function toRect(crop: CameraCrop): Rect {
  return Rect.create(crop.left, crop.right, crop.bottom, crop.top)
}

/**
 * How far away the thing in the middle of the cube is along `forward` (cm), from a small fan of depth rays
 * (WorldQuery hit tests run on Specs' depth). The median, so a ray past the object's edge doesn't count.
 * `spread` is the fan's half width over distance; `delay` calls back later (a script's DelayedCallbackEvent).
 */
export async function measureDepth(
  session: HitTestSession,
  eye: vec3,
  forward: vec3,
  spread: number,
  delay: (seconds: number, callback: () => void) => void,
): Promise<Depth | undefined> {
  const across = forward.cross(vec3.up())
  const right = across.length < 0.01 ? vec3.right() : across.normalize()
  const up = right.cross(forward).normalize()
  const distances: number[] = []
  for (const [x, y] of FAN) {
    const direction = forward.add(right.uniformScale(x * spread)).add(up.uniformScale(y * spread)).normalize()
    const hit = await new Promise<WorldQueryHitTestResult | null>((resolve) => {
      let settled = false
      const settle = (result: WorldQueryHitTestResult | null) => {
        if (settled) return
        settled = true
        resolve(result)
      }
      delay(RAY_TIMEOUT, () => settle(null))
      try {
        session.hitTest(eye, eye.add(direction.uniformScale(MAX_DEPTH)), (result) => settle(result ?? null))
      } catch (error) {
        settle(null)
      }
    })
    const distance = hit ? hit.position.sub(eye).dot(forward) : 0
    if (distance > MIN_DEPTH && distance < MAX_DEPTH) distances.push(distance)
  }
  if (distances.length === 0) return undefined
  distances.sort((a, b) => a - b)
  const middle = Math.floor(distances.length / 2)
  const distance = distances.length % 2 ? distances[middle] : (distances[middle - 1] + distances[middle]) / 2
  return {distance, hits: distances.length, rays: FAN.length}
}

type Calibration = {camera: DeviceCamera; pixelUnits: boolean}

function calibration(id: CameraModule.CameraId): Calibration | undefined {
  try {
    const camera = global.deviceInfoSystem.getTrackingCameraForId(id)
    if (!camera || !(camera.resolution.x > 0 && camera.resolution.y > 0)) return undefined
    // StudioLib says project() returns 0–1; some samples treat it as pixels. A point 1 m ahead tells which.
    const probe = camera.project(new vec3(0, 0, -100))
    if (!Number.isFinite(probe.x) || !Number.isFinite(probe.y)) return undefined
    return {camera, pixelUnits: Math.abs(probe.x) > 4 || Math.abs(probe.y) > 4}
  } catch (error) {
    return undefined
  }
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

function percent(value: number): string {
  return Math.round(value * 100) + "%"
}
