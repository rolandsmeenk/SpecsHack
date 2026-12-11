import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
import {brHeadPose} from "../UI/BRTheme"
import {TUNING, WallHit} from "../Core/BendRealityTypes"
import {faceToward, flatDirection, isUprightWall, makeWallHit, rayFakeWall, yawRotate} from "./HuntMath"

/** The gaze ray's hit counts as on the agreed wall if it is within this distance of the median hit's plane (cm). */
const SAME_PLANE_CM = 20

/**
 * WallSeeker: looks for the wall the wearer is facing during the hunt.
 *
 * Every 150 ms it casts three World Query rays (the gaze and ±12° either side of it), 450 cm long. A ray counts
 * only if it hits a vertical (|n.y| < 0.25), user-facing (n·g < −0.5) surface; a null result or any other
 * surface is "no hit". The median of the three distances decides whether there is a wall, so it needs two of the
 * three rays on it: one stray ray (a doorway, a chair back) can't move it. The point reported is the gaze ray's
 * hit when that lies on the agreed wall, else the median ray's.
 *
 * The hit-test session runs only between start() and stop(), so depth isn't computed outside the hunt.
 * Lens Studio Preview has no depth: there, a pretend wall (setFakeWall, or debugFakeWallCm) stands in for it.
 */
@component
export class WallSeeker extends BaseScriptComponent {
  @input
  @hint("Time between ray fans (seconds)")
  intervalSeconds: number = 0.15

  @input
  @hint("How far each ray reaches (cm). World Query sees about 4–4.5 m")
  rayLengthCm: number = 450

  @input
  @hint("Angle of the two side rays either side of the gaze (degrees)")
  sideRayDeg: number = 12

  @input
  @hint("How long a hit stays valid after the last fan that saw it (seconds)")
  hitLifetimeSeconds: number = 0.45

  @input
  @hint("Preview only: an upright wall this far ahead of the gaze when start() runs, unless a script sets one with setFakeWall. −1 = none")
  debugFakeWallCm: number = -1

  @input
  @hint("Log every fan's result")
  debugLog: boolean = false

  private session?: HitTestSession
  private running = false
  private busy = false
  private elapsed = 0
  private round = 0
  private editor = false
  private fakeWall?: {point: vec3; normal: vec3}
  private hit?: WallHit
  private hitTime = -1
  private sampleEvent = new Event<WallHit | undefined>()

  /** Fires after every fan: the fan's WallHit, or undefined when fewer than two rays found the wall. */
  readonly onSample: PublicApi<WallHit | undefined> = this.sampleEvent.publicApi()

  onAwake(): void {
    this.editor = global.deviceInfoSystem.isEditor()
    this.createEvent("UpdateEvent").bind(() => this.tick())
    this.createEvent("OnDestroyEvent").bind(() => this.stop())
  }

  get isRunning(): boolean {
    return this.running
  }

  /** Starts the hit-test session and the ray fans. Safe to call twice. */
  start(): void {
    if (this.running) return
    this.running = true
    this.busy = false
    this.elapsed = this.intervalSeconds
    this.hit = undefined
    this.hitTime = -1
    if (this.editor) {
      if (!this.fakeWall && this.debugFakeWallCm > 0) {
        const pose = brHeadPose()
        const ahead = flatDirection(pose.forward) ?? new vec3(0, 0, -1)
        this.setFakeWall(pose.position.add(ahead.uniformScale(this.debugFakeWallCm)), ahead.uniformScale(-1))
      }
      print("[WallSeeker] Preview: " + (this.fakeWall ? "using a pretend wall" : "no depth and no pretend wall, so no hits"))
      return
    }
    try {
      const worldQuery = require("LensStudio:WorldQueryModule") as WorldQueryModule
      const session = worldQuery.createHitTestSession()
      session.start()
      this.session = session
      print("[WallSeeker] Started")
    } catch (error) {
      print("[WallSeeker] World Query unavailable: " + String(error))
    }
  }

  /** Stops the fans and the hit-test session (depth stops once no session runs). */
  stop(): void {
    if (!this.running && !this.session) return
    this.running = false
    this.round++
    const session = this.session
    this.session = undefined
    try {
      session?.stop()
    } catch (error) {
      print("[WallSeeker] stop failed: " + String(error))
    }
  }

  /**
   * The latest wall the fan agreed on, if a fan saw it within `maxAgeSeconds` (default hitLifetimeSeconds).
   * Undefined while nothing upright and user-facing is in front of the wearer.
   */
  latest(maxAgeSeconds: number = this.hitLifetimeSeconds): WallHit | undefined {
    if (!this.hit || this.hitTime < 0) return undefined
    return getTime() - this.hitTime <= maxAgeSeconds ? this.hit : undefined
  }

  /** Preview: a pretend wall through `point`, facing along `normal` (toward the wearer). */
  setFakeWall(point: vec3, normal: vec3): void {
    this.fakeWall = {point, normal: faceToward(normal, point, brHeadPose().position)}
  }

  clearFakeWall(): void {
    this.fakeWall = undefined
  }

  private tick(): void {
    if (!this.running || this.busy) return
    this.elapsed += getDeltaTime()
    if (this.elapsed < this.intervalSeconds) return
    this.elapsed = 0
    this.fan()
  }

  /** Casts the three rays, waits for all of them (or a timeout), then takes the median. */
  private fan(): void {
    const pose = brHeadPose()
    const flatGaze = flatDirection(pose.forward)
    if (!flatGaze) return
    const head = pose.position
    const directions = [0, this.sideRayDeg, -this.sideRayDeg].map((deg) => deg === 0 ? pose.forward : yawRotate(pose.forward, deg))
    const results: (WallHit | null)[] = [null, null, null]
    let pending = directions.length
    let settled = false
    const round = ++this.round
    const finish = () => {
      if (settled || round !== this.round) return
      settled = true
      this.busy = false
      this.conclude(results)
    }
    const take = (index: number, position: vec3 | undefined, normal: vec3 | undefined) => {
      if (position && normal) {
        const hit = makeWallHit(position, normal, head)
        if (hit.distanceCm <= this.rayLengthCm && isUprightWall(hit.normal, TUNING.wall.verticalNormalMaxY, flatGaze)) {
          results[index] = hit
        }
      }
      if (--pending === 0) finish()
    }

    this.busy = true
    if (this.editor || !this.session) {
      const wall = this.fakeWall
      directions.forEach((direction, index) => {
        const position = wall ? rayFakeWall(head, direction, this.rayLengthCm, wall.point, wall.normal) : undefined
        take(index, position, wall?.normal)
      })
      return
    }

    // A ray whose callback never comes back counts as a miss.
    const timeout = this.createEvent("DelayedCallbackEvent")
    timeout.bind(() => {
      this.removeEvent(timeout)
      finish()
    })
    timeout.reset(Math.max(0.3, this.intervalSeconds * 2))
    const session = this.session
    directions.forEach((direction, index) => {
      try {
        session.hitTest(head, head.add(direction.uniformScale(this.rayLengthCm)), (result) => {
          if (settled || round !== this.round) return
          take(index, result ? result.position : undefined, result ? result.normal : undefined)
        })
      } catch (error) {
        take(index, undefined, undefined)
      }
    })
  }

  /**
   * Median of three distances, a miss counting as infinitely far: needs two hits to agree on a wall.
   * The median only decides whether there is a wall. The point reported is the centre (gaze) ray's hit whenever
   * it lies on the same wall plane: faced square-on, the centre ray is the shortest, so the median would be a
   * side ray about 0.21·D off to one side of where the wearer is looking.
   */
  private conclude(results: (WallHit | null)[]): void {
    const sorted = results.slice().sort((a, b) => (a ? a.distanceCm : Infinity) - (b ? b.distanceCm : Infinity))
    const median = sorted[1]
    const centre = results[0]
    let pick: WallHit | null = median
    if (median && centre && centre !== median
      && Math.abs(centre.position.sub(median.position).dot(median.normal)) <= SAME_PLANE_CM) {
      pick = centre
    }
    if (pick) {
      this.hit = pick
      this.hitTime = getTime()
    }
    if (this.debugLog) {
      print("[WallSeeker] " + results.map((r) => r ? Math.round(r.distanceCm) + " cm" : "—").join(" / ")
        + (pick ? " → wall at " + Math.round(pick.distanceCm) + " cm (" + (pick === centre ? "gaze" : "side") + " ray)"
          : " → no wall"))
    }
    this.sampleEvent.invoke(pick ?? undefined)
  }
}
