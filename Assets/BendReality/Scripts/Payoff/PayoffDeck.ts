import {Asset as BRAsset, PayoffModule, WallHit} from "../Core/BendRealityTypes"
import {PayoffClock} from "./PayoffKit"

/**
 * PayoffDeck: the payoff slot's dealer. AppController's payoffSlot points at it; it plays one effect per round from
 * an ordered list, so every round bends reality a different way (Docs/INTEGRATION.md §11).
 *
 * - `effects`: any scripts with play()/stop() (PayoffModule), duck-typed and never imported, so a broken effect can't
 *   break the build. Empty = the first such script on each child of this object, in hierarchy order (BR_Payoffs →
 *   BR_Spill, BR_Faces, ...). An effect whose object or script is disabled is skipped: disable it to drop it.
 * - `pinIndex` −1 cycles; 0 or more always plays that one (for filming). `startIndex` is the first round's effect.
 * - play() plays the current effect and passes `done` through exactly once. If an effect throws in play() or has no
 *   play(), the next one plays instead; if none can, done() fires on the next frame. A done() called inside play() is
 *   held to the next frame. If the effect hasn't called done() by `doneBySeconds`, the deck calls it (its visuals stay
 *   until stop()), so AppController's 6 s watchdog never has to cut it.
 * - Replays (Director "Replay payoff") play the same effect again: the deck moves on only through advance()
 *   (AppController, when a new round starts) or next() (Director "Next effect").
 * - stop() stops every effect played since the last stop(), so visuals left in the room through Caught go too.
 *
 * Logs `[Deck] playing <Name> (i/n)`; the name is the effect's SceneObject without its "BR_" (BR_Spill → Spill).
 */

const TAG = "[Deck]"
/** doneBySeconds when the input is missing, 0 or less, or past the watchdog. */
const DEFAULT_DONE_BY_S = 5.5

/** What the deck needs from an effect: PayoffModule, read duck-typed. */
type EffectLike = ScriptComponent & Partial<PayoffModule>

@component
export class PayoffDeck extends BaseScriptComponent implements PayoffModule {
  @input
  @allowUndefined
  @hint("Effects in play order: any script with play()/stop(). Empty = the first such script on each child, in order")
  effects: ScriptComponent[]

  @input
  @hint("-1 = a new effect each round, in order. 0 or more = always that one (filming)")
  pinIndex: number = -1

  @input
  @hint("The first round's effect (0 = the first)")
  startIndex: number = 0

  @input
  @hint("If the effect hasn't called done() this many seconds after play(), the deck calls it (5.5; under AppController's 6 s watchdog)")
  doneBySeconds: number = 5.5

  private clockInstance: PayoffClock | null = null
  private index = 0
  private indexSet = false
  /** Bumped by every play() and stop(): a done() from an older attempt is dropped. */
  private attempt = 0
  private active: EffectLike | null = null
  private activeName = ""
  private doneFired = true
  private inPlay = false
  private played: EffectLike[] = []
  private pinWarned = -2

  onAwake(): void {
    this.applyStartIndex()
    this.createEvent("OnDestroyEvent").bind(() => this.stop())
  }

  // ---------------------------------------------------------------- PayoffModule

  play(asset: BRAsset, hit: WallHit, anchor: SceneObject, done: () => void): void {
    if (this.active) print(TAG + " play() while " + this.activeName + " is up: stopping it first")
    this.stopPlayed()
    this.clock.cancelAll()
    this.applyStartIndex()

    const list = this.list()
    const n = list.length
    const first = this.playIndex(list)
    this.doneFired = false
    for (let k = 0; k < n; k++) {
      const i = (first + k) % n
      const effect = list[i]
      const name = effectName(effect, i)
      const why = unplayable(effect)
      if (why) {
        print(TAG + " skipping " + name + " (" + (i + 1) + "/" + n + "): " + why)
        continue
      }
      const attempt = ++this.attempt
      this.active = effect
      this.activeName = name
      this.remember(effect)
      print(TAG + " playing " + name + " (" + (i + 1) + "/" + n + ")" + (k > 0 ? ", standing in" : ""))
      this.inPlay = true
      try {
        effect.play!(asset, hit, anchor, () => this.effectDone(attempt, done))
        this.inPlay = false
        // A stand-in becomes the current effect (unless pinned), so a replay plays it and advance() moves past it.
        if (k > 0 && !this.pinned()) this.index = i
        this.armSafety(attempt, name, done)
        return
      } catch (error) {
        this.inPlay = false
        print(TAG + " " + name + " threw in play(), trying the next: " + String(error))
        this.attempt++
        this.active = null
        stopEffect(effect, name)
      }
    }
    print(TAG + " no effect could play" + (n === 0 ? " (the list is empty and no child has one)" : "") + ": done")
    const attempt = ++this.attempt
    this.clock.after(0, () => this.forward(attempt, done))
  }

  /** Stops whatever played since the last stop(); a late done() is dropped. Safe any time, any number of times. */
  stop(): void {
    this.attempt++
    this.doneFired = true
    this.inPlay = false
    if (this.clockInstance) this.clockInstance.cancelAll()
    if (this.active) print(TAG + " stopped " + this.activeName)
    this.stopPlayed()
  }

  // ---------------------------------------------------------------- deck

  /** The effect the next play() starts with (the one playing now, until advance() or next()). "none" if empty. */
  current(): string {
    const list = this.list()
    const i = this.firstPlayable(list, this.playIndex(list))
    return i < 0 ? "none" : effectName(list[i], i)
  }

  /** Moves to the next playable effect (moves the pin too, if pinned) and returns its name. For the Director. */
  next(): string {
    this.applyStartIndex()
    const list = this.list()
    const from = this.playIndex(list)
    const i = this.firstPlayable(list, from + 1)
    if (i < 0) {
      print(TAG + " next: nothing playable")
      return "none"
    }
    if (this.pinned()) this.pinIndex = i
    else this.index = i
    const name = effectName(list[i], i)
    print(TAG + " next: " + name + " (" + (i + 1) + "/" + list.length + ")" + (this.pinned() ? ", pinned" : ""))
    return name
  }

  /** A new round: moves to the next playable effect, unless pinned. AppController calls it. */
  advance(): void {
    this.applyStartIndex()
    const list = this.list()
    if (this.pinned()) {
      print(TAG + " pinned to " + this.current() + ": not advancing")
      return
    }
    const i = this.firstPlayable(list, this.playIndex(list) + 1)
    if (i < 0) return
    this.index = i
    print(TAG + " advance: " + effectName(list[i], i) + " (" + (i + 1) + "/" + list.length + ")")
  }

  // ---------------------------------------------------------------- internals

  /** Made on first use, so play() works even if this object's OnAwake hasn't run. */
  private get clock(): PayoffClock {
    if (!this.clockInstance) this.clockInstance = new PayoffClock(this, TAG)
    return this.clockInstance
  }

  private effectDone(attempt: number, done: () => void): void {
    if (attempt !== this.attempt || this.doneFired) return
    if (this.inPlay) {
      // done() inside play(): AppController is still inside its stage change, so hold it a frame.
      this.clock.after(0, () => this.forward(attempt, done))
      return
    }
    this.forward(attempt, done)
  }

  private armSafety(attempt: number, name: string, done: () => void): void {
    // 0 or less (e.g. a stale editor value) and anything past the watchdog fall back to 5.5 s.
    const given = this.doneBySeconds
    const limit = typeof given === "number" && given > 0 && given < 6 ? given : DEFAULT_DONE_BY_S
    this.clock.after(limit, () => {
      if (attempt !== this.attempt || this.doneFired) return
      print(TAG + " " + name + " hadn't called done() after " + limit + " s: calling it (its visuals stay until stop())")
      this.forward(attempt, done)
    })
  }

  private forward(attempt: number, done: () => void): void {
    if (attempt !== this.attempt || this.doneFired) return
    this.doneFired = true
    if (typeof done !== "function") return
    try {
      done()
    } catch (error) {
      print(TAG + " done callback threw: " + String(error))
    }
  }

  private stopPlayed(): void {
    const played = this.played
    this.played = []
    this.active = null
    for (const effect of played) stopEffect(effect, effectName(effect, -1))
  }

  private remember(effect: EffectLike): void {
    for (const known of this.played) if (known === effect) return
    this.played.push(effect)
  }

  /** The effects: the input list without empty entries, else the first play()/stop() script on each child. */
  private list(): EffectLike[] {
    const given = (this.effects ?? []).filter((effect) => effect && !isNull(effect)) as EffectLike[]
    if (given.length > 0) return given
    const found: EffectLike[] = []
    const self = this.getSceneObject()
    for (let c = 0; c < self.getChildrenCount(); c++) {
      const scripts = self.getChild(c).getComponents("Component.ScriptComponent")
      for (const script of scripts) {
        const candidate = script as EffectLike
        if (typeof candidate.play === "function" && typeof candidate.stop === "function") {
          found.push(candidate)
          break
        }
      }
    }
    return found
  }

  private pinned(): boolean {
    return typeof this.pinIndex === "number" && isFinite(this.pinIndex) && this.pinIndex >= 0
  }

  /** The pinned index, else the deck's own, wrapped into the list. */
  private playIndex(list: EffectLike[]): number {
    const n = list.length
    if (n === 0) return 0
    if (this.pinned()) {
      const pin = Math.floor(this.pinIndex)
      if (pin >= n && this.pinWarned !== pin) {
        this.pinWarned = pin
        print(TAG + " pinIndex " + pin + " is past the " + n + " effects: wrapping")
      }
      return pin % n
    }
    return ((Math.floor(this.index) % n) + n) % n
  }

  /** The first playable effect at or after `from` (wrapping), or −1. */
  private firstPlayable(list: EffectLike[], from: number): number {
    const n = list.length
    for (let k = 0; k < n; k++) {
      const i = (((from + k) % n) + n) % n
      if (!unplayable(list[i])) return i
    }
    return -1
  }

  private applyStartIndex(): void {
    if (this.indexSet) return
    this.indexSet = true
    const start = typeof this.startIndex === "number" && isFinite(this.startIndex) ? Math.floor(this.startIndex) : 0
    this.index = Math.max(0, start)
  }
}

/** Why an effect can't play, or "" if it can. */
function unplayable(effect: EffectLike | null | undefined): string {
  if (!effect || isNull(effect)) return "missing"
  if (typeof effect.play !== "function") return "no play()"
  if (typeof effect.stop !== "function") return "no stop()"
  try {
    if (!effect.enabled) return "script disabled"
    if (!effect.getSceneObject().isEnabledInHierarchy) return "object disabled"
  } catch (error) {
    return "unreadable: " + String(error)
  }
  return ""
}

/** BR_Spill → Spill; falls back to "effect i". */
function effectName(effect: EffectLike | null | undefined, index: number): string {
  let name = ""
  try {
    if (effect && !isNull(effect)) name = effect.getSceneObject().name
  } catch (error) {
    name = ""
  }
  name = name.replace(/^BR_/, "").replace(/^Payoff_?/, "").trim()
  return name.length > 0 ? name : "effect " + (index + 1)
}

function stopEffect(effect: EffectLike, name: string): void {
  if (!effect || isNull(effect) || typeof effect.stop !== "function") return
  try {
    effect.stop()
  } catch (error) {
    print(TAG + " " + name + " threw in stop(): " + String(error))
  }
}
