import {Asset as BRAsset, PayoffModule, WallHit} from "../Core/BendRealityTypes"
import {
  cloneBudget,
  cloneModel,
  destroyObject,
  easeOutBack,
  findFloor,
  makeBody,
  makeRoot,
  PayoffBody,
  PayoffClock,
  quickFloor,
  SeededRandom,
  stepBody,
  wallBasis,
  wallPoint,
} from "./PayoffKit"

/**
 * PayoffTemplate: a starter payoff effect. Copy this file to Scripts/Payoff/<Name>Payoff.ts, rename the class and
 * TAG, and replace the "show" part. Not wired into anything: put your copy on a child of BR_Payoffs (e.g. BR_Spill)
 * and it joins PayoffDeck (Docs/INTEGRATION.md §11).
 *
 * What it does: a few copies of the object tip out of the rift, fall, bounce and come to rest on the floor, and stay
 * there through the Caught card. Real-scale and physical: the weirdness is that there are more of them.
 *
 * The rules (PayoffModule in BendRealityTypes.ts):
 * 1. play() starts the show. Call done() exactly once, by about 5 s (the deck calls it at 5.5 s if you forget;
 *    AppController's watchdog stops everything at 6 s). Never call done() inside play() itself.
 * 2. Visuals may stay after done(): stop() comes later (Again, Scan, Reset, Replay payoff, Next effect, watchdog).
 * 3. stop() is safe at any moment and any number of times: cancel every timer (clock.cancelAll()), destroy everything
 *    you made (destroy your root). Never touch asset.model itself (the trophy): only copies from cloneModel().
 * 4. A second play() stops the first: call this.stop() at the top of play().
 * 5. Copies: never more than cloneBudget(asset, wanted). They share asset.material: never clone a material per copy.
 * 6. Look: keep reality recognisable. Real scale, physical behaviour (fall, land, rest), seamless skins (pickSkin(),
 *    i.e. asset.skinA / skinB), feathered edges. No card grids, kaleidoscopes or abstract tiles.
 * 7. Bright and unlit for anything you draw yourself: Specs' display is additive, black is see-through.
 * 8. Log with your [Tag]; British spelling.
 */

/** Log prefix: rename it with the class (e.g. "[Spill]"). */
const TAG = "[Template]"

/**
 * Input defaults, also used when an input arrives undefined or out of range. Write @input defaults as number literals
 * (`count: number = 3`): Lens Studio reads them from the source text, and a constant there (`= DEFAULTS.count`) is
 * stored as 0 for components added in the editor or created at runtime.
 */
const DEFAULTS = {count: 3, doneAfterSeconds: 3.5, seed: 1105}

/** Copies leave the rift this far out from the wall (cm) and pop in over this long (s). */
const SPAWN_OUT_CM = 12
const POP_SECONDS = 0.25
/** Seconds between one copy and the next. */
const STAGGER_SECONDS = 0.25

interface Faller {
  object: SceneObject
  transform: Transform
  body: PayoffBody
  spin: quat
  born: number
}

@component
export class PayoffTemplate extends BaseScriptComponent implements PayoffModule {
  @input
  @hint("Copies that tip out of the rift (3). Capped by cloneBudget")
  count: number = 3

  @input
  @hint("Seconds after play() that done() is called (3.5). Keep it under 5")
  doneAfterSeconds: number = 3.5

  @input
  @hint("Random seed: the same seed gives the same take (1105)")
  seed: number = 1105

  private clock: PayoffClock
  private root: SceneObject | null = null
  private fallers: Faller[] = []
  private onDone: (() => void) | null = null
  private playing = false

  onAwake(): void {
    // One clock per effect: every timer and frame callback runs on it, and stop() cancels them all at once.
    this.clock = new PayoffClock(this, TAG)
    this.createEvent("OnDestroyEvent").bind(() => this.stop())
  }

  play(asset: BRAsset, hit: WallHit, anchor: SceneObject, done: () => void): void {
    this.stop()
    this.playing = true
    this.onDone = done
    this.clock.start()

    // Where: the rift's wall (anchor first, then the hit, then a pretend wall ahead).
    const basis = wallBasis(anchor, hit)
    // Everything we make goes under one root at the scene root, so stop() is one destroy.
    this.root = makeRoot(this, "BR_TemplateRoot")

    // The floor: a guess now, the real one from World Query within 0.6 s on Specs (Preview keeps the guess).
    let floorY = quickFloor(basis)
    findFloor(this.clock, basis, (y) => {
      floorY = y
    })

    // How many: what was asked for, within Specs' budget.
    const random = new SeededRandom(numberOr(this.seed, DEFAULTS.seed))
    const count = cloneBudget(asset, Math.round(positiveOr(this.count, DEFAULTS.count, 24)))
    print(TAG + " play: " + count + " copies from the " + basis.source)

    // The show: one copy every STAGGER_SECONDS, tipped out of the rift with a little sideways push.
    for (let i = 0; i < count; i++) {
      this.clock.after(i * STAGGER_SECONDS, () => {
        const copy = cloneModel(asset, this.root, "BR_TemplateCopy_" + i)
        if (!copy) return
        const start = wallPoint(basis, random.range(-15, 15), random.range(-10, 5), SPAWN_OUT_CM)
        const push = basis.normal.uniformScale(random.range(60, 110)).add(basis.right.uniformScale(random.range(-40, 40)))
        const spin = quat.angleAxis(random.range(-3, 3), random.direction())
        const transform = copy.getTransform()
        transform.setWorldPosition(start)
        transform.setWorldRotation(basis.rotation)
        transform.setWorldScale(vec3.one().uniformScale(0.01))
        this.fallers.push({object: copy, transform, body: makeBody(start, push.add(new vec3(0, 80, 0))), spin, born: this.clock.elapsed})
      })
    }

    // Every frame: gravity, bounces and rest. Returning nothing keeps it running until stop().
    this.clock.onFrame((dt) => {
      const now = this.clock.elapsed
      for (const faller of this.fallers) {
        if (isNull(faller.object)) continue
        const pop = Math.min(1, (now - faller.born) / POP_SECONDS)
        faller.transform.setWorldScale(vec3.one().uniformScale(Math.max(0.01, easeOutBack(pop))))
        if (faller.body.resting) {
          // Landed: settle upright on its base, keeping its heading, like a thing that has come to rest.
          const rotation = faller.transform.getWorldRotation()
          faller.transform.setWorldRotation(quat.slerp(rotation, upright(rotation), Math.min(1, dt * 8)))
          continue
        }
        stepBody(faller.body, dt, floorY)
        faller.transform.setWorldPosition(faller.body.position)
        if (!faller.body.resting) {
          // Tumble while falling (spin scaled by dt so it's frame-rate independent).
          const step = quat.slerp(quat.quatIdentity(), faller.spin, Math.min(1, dt))
          faller.transform.setWorldRotation(step.multiply(faller.transform.getWorldRotation()))
        }
      }
    })

    // done() once, on time. The copies stay on the floor until stop().
    this.clock.after(positiveOr(this.doneAfterSeconds, DEFAULTS.doneAfterSeconds, 5), () => this.finish())
  }

  /** Cancels every timer, destroys every copy. Safe any time, any number of times. Never touches asset.model. */
  stop(): void {
    const was = this.playing || this.root !== null
    if (this.clock) this.clock.cancelAll()
    destroyObject(this.root, TAG)
    this.root = null
    this.fallers = []
    this.onDone = null
    this.playing = false
    if (was) print(TAG + " stopped")
  }

  private finish(): void {
    const done = this.onDone
    this.onDone = null
    this.playing = false
    print(TAG + " done after " + this.clock.elapsed.toFixed(2) + " s")
    if (done) done()
  }
}

/** `rotation` turned upright: the same heading, base down. */
function upright(rotation: quat): quat {
  const forward = rotation.multiplyVec3(new vec3(0, 0, 1))
  const flat = new vec3(forward.x, 0, forward.z)
  return quat.lookAt(flat.length > 0.01 ? flat.normalize() : new vec3(0, 0, 1), vec3.up())
}

/** A numeric input, or its default when undefined or NaN. */
function numberOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? value : fallback
}

/** A numeric input capped at `max`, or its default when undefined, NaN, 0 or less (e.g. a stale 0 from the editor). */
function positiveOr(value: number | undefined, fallback: number, max: number): number {
  const v = numberOr(value, fallback)
  return v > 0 ? Math.min(v, max) : fallback
}
