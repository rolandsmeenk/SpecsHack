import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
import {brHeadPose} from "../UI/BRTheme"
import {TUNING, WallHit} from "../Core/BendRealityTypes"
import {flat, flatDirection, horizontalDistance, isUprightWall, makeWallHit, signedYawDeg, yawRotate} from "./HuntMath"

/**
 * Where the Geiger counter points. One rule: the target is a world-space point in the DeviceTracking frame,
 * never north or a compass.
 *   registered: the operator looked at the hero wall and called registerFromGaze() (Director "Register wall").
 *   fallback:   nothing registered, so a bearing 150° to one side of the wearer's gaze, 450 cm out.
 *   snapped:    a fallback target that moved onto a real wall the hunt found (≤ 300 cm, within ±20°).
 *   given:      a point another script passed to GeigerCounter.startSignal().
 */
export type GeigerAimSource = "registered" | "fallback" | "snapped" | "given"

export type GeigerAim = {
  position: vec3
  /** Out of the wall toward the wearer, when the target is on a known wall. */
  normal?: vec3
  source: GeigerAimSource
}

/**
 * GeigerTarget: registers the hero wall and resolves where the signal comes from.
 * The world origin resets on every Lens launch, so register again after each launch (from about 2.5 m).
 */
@component
export class GeigerTarget extends BaseScriptComponent {
  @input
  @hint("How far registerFromGaze() looks (cm). World Query sees about 4–4.5 m; register from about 2.5 m")
  registerRangeCm: number = 450

  @input
  @hint("Fallback: the target's bearing from the gaze when the signal starts (degrees, random side)")
  fallbackYawDeg: number = 150

  @input
  @hint("Fallback: provisional target distance along that bearing (cm)")
  fallbackDistanceCm: number = 450

  @input
  @hint("Fallback: snap onto a live wall hit this close or closer (cm)")
  snapRangeCm: number = 300

  @input
  @hint("Fallback: and within this angle of the target's bearing (degrees)")
  snapConeDeg: number = 20

  @input
  @hint("Preview has no depth: registerFromGaze() stores an upright wall this far ahead instead. −1 = fail like a miss")
  previewRegisterCm: number = 250

  private wall?: WallHit
  private editor = false
  private disposed = false
  private registeredEvent = new Event<WallHit>()

  /** Fires when a wall is registered. */
  readonly onRegistered: PublicApi<WallHit> = this.registeredEvent.publicApi()

  onAwake(): void {
    this.editor = global.deviceInfoSystem.isEditor()
    this.createEvent("OnDestroyEvent").bind(() => {
      this.disposed = true
    })
  }

  /** The registered wall, if any. */
  get registered(): WallHit | undefined {
    return this.wall
  }

  clear(): void {
    this.wall = undefined
  }

  /** Stores a wall directly (for example a Director tool that already has a hit). */
  register(hit: WallHit): void {
    this.wall = hit
    print("[GeigerTarget] Wall registered " + Math.round(hit.distanceCm) + " cm away")
    this.registeredEvent.invoke(hit)
  }

  /**
   * Casts a World Query ray along the gaze and stores the first vertical hit (|normal.y| < 0.25) as the target.
   * Tries a few times over about 1.5 s (depth updates at about 5 Hz). Resolves the wall, or undefined on a miss.
   */
  registerFromGaze(attempts: number = 6): Promise<WallHit | undefined> {
    if (this.editor) {
      if (this.previewRegisterCm <= 0) return Promise.resolve(undefined)
      const pose = brHeadPose()
      const ahead = flatDirection(pose.forward) ?? new vec3(0, 0, -1)
      const hit = makeWallHit(pose.position.add(ahead.uniformScale(this.previewRegisterCm)), ahead.uniformScale(-1), pose.position)
      this.register(hit)
      return Promise.resolve(hit)
    }
    return new Promise((resolve) => {
      let session: HitTestSession
      try {
        const worldQuery = require("LensStudio:WorldQueryModule") as WorldQueryModule
        session = worldQuery.createHitTestSession()
        session.start()
      } catch (error) {
        print("[GeigerTarget] World Query unavailable: " + String(error))
        resolve(undefined)
        return
      }
      let settled = false
      const done = (hit?: WallHit) => {
        if (settled) return
        settled = true
        try {
          session.stop()
        } catch (error) {
          print("[GeigerTarget] stop failed: " + String(error))
        }
        if (hit && !this.disposed) this.register(hit)
        else print("[GeigerTarget] No wall in front: aim at a textured wall from about 2.5 m and try again")
        resolve(hit)
      }
      // A ray whose callback never returns still ends the attempt.
      const deadline = this.createEvent("DelayedCallbackEvent")
      deadline.bind(() => {
        this.removeEvent(deadline)
        done()
      })
      deadline.reset(0.3 + attempts * 0.5 + 1)
      const attempt = (index: number) => {
        if (settled) return
        if (this.disposed) {
          done()
          return
        }
        const pose = brHeadPose()
        session.hitTest(pose.position, pose.position.add(pose.forward.uniformScale(this.registerRangeCm)), (result) => {
          if (settled) return
          if (this.disposed) {
            done()
            return
          }
          if (result) {
            const hit = makeWallHit(result.position, result.normal, pose.position)
            if (isUprightWall(hit.normal, TUNING.wall.verticalNormalMaxY)) {
              done(hit)
              return
            }
          }
          if (index + 1 >= attempts) done()
          else this.after(0.25, () => attempt(index + 1))
        })
      }
      // Give the fresh session a moment to compute depth before the first ray.
      this.after(0.3, () => attempt(0))
    })
  }

  /**
   * Where the signal comes from now: the registered wall, else a fallback bearing (the current flattened gaze
   * turned fallbackYawDeg to a random side) with a provisional point fallbackDistanceCm along it, at head height.
   */
  resolveTarget(): GeigerAim {
    if (this.wall) return {position: this.wall.position, normal: this.wall.normal, source: "registered"}
    const pose = brHeadPose()
    const ahead = flatDirection(pose.forward) ?? new vec3(0, 0, -1)
    const side = Math.random() < 0.5 ? 1 : -1
    const bearing = yawRotate(ahead, side * this.fallbackYawDeg)
    const position = pose.position.add(bearing.uniformScale(this.fallbackDistanceCm))
    print("[GeigerTarget] No wall registered: signal " + this.fallbackYawDeg + "° to the " + (side > 0 ? "left" : "right"))
    return {position, source: "fallback"}
  }

  /**
   * While hunting a fallback target: if the live hit is a wall ≤ snapRangeCm away and within ±snapConeDeg of the
   * bearing from the head to the target, the target moves onto it. Returns the (possibly) updated aim.
   */
  trySnap(aim: GeigerAim, hit: WallHit | undefined, head: vec3): GeigerAim {
    if (aim.source !== "fallback" || !hit) return aim
    if (hit.distanceCm > this.snapRangeCm) return aim
    const toTarget = flatDirection(aim.position.sub(head))
    const toHit = flatDirection(hit.position.sub(head))
    if (!toTarget || !toHit) return aim
    if (Math.abs(signedYawDeg(toTarget, toHit)) > this.snapConeDeg) return aim
    print("[GeigerTarget] Snapped the signal onto a wall " + Math.round(horizontalDistance(head, hit.position)) + " cm away")
    return {position: hit.position, normal: hit.normal, source: "snapped"}
  }

  /** The flattened bearing from `head` to the aim, or undefined if the head is on top of it. */
  static bearing(aim: GeigerAim, head: vec3): vec3 | undefined {
    return flatDirection(flat(aim.position.sub(head)))
  }

  private after(seconds: number, callback: () => void): void {
    const timer = this.createEvent("DelayedCallbackEvent")
    timer.bind(() => {
      this.removeEvent(timer)
      if (!this.disposed) callback()
    })
    timer.reset(seconds)
  }
}
