import {AppStage} from "../Core/BendRealityTypes"

/**
 * MusicBed: Harry's three music loops (Assets/BendReality/Audio), one non-spatial voice each, driven by the stage.
 *
 *   background  from lens start, looping, for the whole session.
 *   noise       from the texture catch on (Catch, or wherever a Director shortcut lands after it), looping.
 *   drums       from the reveal (Portal: the shape has been found and the rift opens), looping.
 *
 * Noise and drums fade out when a new object is about to be scanned (Title, Intro, ScanShape) and fade back in when
 * their stages come round again. A loop that's already playing is never restarted. "Again" (Caught → Catch with the
 * same shape) keeps both going. Error leaves everything as it is.
 *
 * Fades are volume ramps on an UpdateEvent (not AudioComponent.fadeInTime/fadeOutTime, which could dip every loop).
 * A loop that fails to load (the drums file not added yet, say) is logged once and skipped; the others still play.
 */

type Loop = "background" | "noise" | "drums"

/**
 * Lens Studio only finds assets named by a string literal. A path to a file that isn't there is an editor error
 * ("Failed to resolve dependency") even inside try/catch, so comment a line out rather than leave it dangling.
 */
const TRACKS: Partial<Record<Loop, () => AudioTrackAsset>> = {
  background: () => requireAsset("../../Audio/ceramic_loop1_background.mp3") as AudioTrackAsset,
  noise: () => requireAsset("../../Audio/ceramic_loop1_noise.mp3") as AudioTrackAsset,
  drums: () => requireAsset("../../Audio/ceramic_loop1_drums.mp3") as AudioTrackAsset,
}

/** Full volume of each loop (0..1). Tune by ear on device. */
const LEVELS: Record<Loop, number> = {
  background: 0.6,
  noise: 0.55,
  drums: 0.7,
}

const FADE_IN_S = 1.5
const FADE_OUT_S = 2.0
/** Seconds after a loop starts to log whether it is really running (playing, position moving, volume up). */
const CHECK_AFTER_S = 2.5

/** Where noise and drums play, and where they fade out. Any other stage leaves them as they are. */
const NOISE_STAGES: AppStage[] = [
  AppStage.Catch, AppStage.Splice, AppStage.Brewing, AppStage.Signal, AppStage.Hunt,
  AppStage.Portal, AppStage.Emerge, AppStage.Payoff, AppStage.Caught,
]
const DRUM_STAGES: AppStage[] = [AppStage.Portal, AppStage.Emerge, AppStage.Payoff, AppStage.Caught]
const NEW_OBJECT_STAGES: AppStage[] = [AppStage.Title, AppStage.Intro, AppStage.ScanShape]

const TAG = "[Music]"

interface Voice {
  audio: AudioComponent
  level: number
  /** 0..1 of level, ramped towards target each frame. */
  gain: number
  target: number
  /** getTime() at which to log the health check for the current start, or -1. */
  checkAt: number
}

export class MusicBed {
  private readonly voices: Partial<Record<Loop, Voice>> = {}
  private disposed = false

  constructor(owner: BaseScriptComponent) {
    const object = owner.getSceneObject()
    for (const loop of Object.keys(TRACKS) as Loop[]) {
      let track: AudioTrackAsset | null = null
      try {
        track = TRACKS[loop]!()
      } catch (error) {
        print(`${TAG} no ${loop} loop: ${String(error)}`)
      }
      if (!track || isNull(track)) continue
      try {
        const audio = object.createComponent("Component.AudioComponent")
        audio.audioTrack = track
        audio.volume = 0
        this.voices[loop] = {audio, level: LEVELS[loop], gain: 0, target: 0, checkAt: -1}
      } catch (error) {
        print(`${TAG} couldn't make the ${loop} voice: ${String(error)}`)
      }
    }
    owner.createEvent("UpdateEvent").bind(() => this.update(getDeltaTime()))
    owner.createEvent("OnDestroyEvent").bind(() => this.dispose())
    print(`${TAG} ready: ${(Object.keys(this.voices) as Loop[]).join(", ") || "no loops"}`)
  }

  /** Lens start: the background loop comes in. */
  start(): void {
    this.fade("background", true)
  }

  /** Every stage change. */
  onStage(stage: AppStage): void {
    if (NEW_OBJECT_STAGES.indexOf(stage) >= 0) {
      this.fade("noise", false)
      this.fade("drums", false)
      return
    }
    if (NOISE_STAGES.indexOf(stage) >= 0) this.fade("noise", true)
    if (DRUM_STAGES.indexOf(stage) >= 0) this.fade("drums", true)
  }

  private fade(loop: Loop, on: boolean): void {
    const voice = this.voices[loop]
    if (!voice || this.disposed) return
    const target = on ? 1 : 0
    if (voice.target === target) return
    voice.target = target
    if (on && !this.playing(voice)) {
      try {
        voice.gain = 0
        voice.audio.volume = 0
        voice.audio.play(-1)
        voice.checkAt = getTime() + CHECK_AFTER_S
      } catch (error) {
        print(`${TAG} couldn't play ${loop}: ${String(error)}`)
        voice.target = 0
        return
      }
    }
    print(`${TAG} ${loop} ${on ? "in" : "out"}`)
  }

  private update(dt: number): void {
    if (this.disposed) return
    for (const loop of Object.keys(this.voices) as Loop[]) {
      const voice = this.voices[loop]!
      if (voice.checkAt >= 0 && getTime() >= voice.checkAt) this.check(loop, voice)
      if (voice.gain === voice.target) continue
      const step = dt / (voice.target > voice.gain ? FADE_IN_S : FADE_OUT_S)
      voice.gain = voice.target > voice.gain ? Math.min(voice.target, voice.gain + step) : Math.max(voice.target, voice.gain - step)
      try {
        voice.audio.volume = voice.level * voice.gain * voice.gain
        // Only a finished fade-out stops the voice. (The first frame's dt is 0, so a loop started at lens start still
        // has gain 0 then; stopping on gain alone killed the background before it was heard.)
        if (voice.target === 0 && voice.gain <= 0 && this.playing(voice)) voice.audio.stop(false)
      } catch (error) {
        // A destroyed component: nothing more to do for this voice.
      }
    }
  }

  /** One line per start: is the engine really playing it, and at what volume. A loop that should be on but isn't is restarted once. */
  private check(loop: Loop, voice: Voice): void {
    voice.checkAt = -1
    try {
      const a = voice.audio
      print(`${TAG} ${loop}: playing ${a.isPlaying()}, ${a.position.toFixed(1)} of ${a.duration.toFixed(1)} s, ` +
        `volume ${a.volume.toFixed(2)}, mode ${a.playbackMode}`)
      if (voice.target === 1 && !a.isPlaying()) {
        print(`${TAG} ${loop} wasn't playing: restarting it`)
        a.play(-1)
      }
    } catch (error) {
      print(`${TAG} ${loop}: check failed: ${String(error)}`)
    }
  }

  private playing(voice: Voice): boolean {
    try {
      return !isNull(voice.audio) && voice.audio.isPlaying()
    } catch (error) {
      return false
    }
  }

  private dispose(): void {
    this.disposed = true
    for (const loop of Object.keys(this.voices) as Loop[]) {
      try {
        const audio = this.voices[loop]!.audio
        if (!isNull(audio) && audio.isPlaying()) audio.stop(false)
      } catch (error) {
        // Already gone.
      }
    }
  }
}
