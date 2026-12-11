const clips = {
  press: () => requireAsset("../../../GeneratedSFX/cc_placeholder_ui_press.wav"),
  error: () => requireAsset("../../../GeneratedSFX/cc_placeholder_ui_error.wav"),
  stamp: () => requireAsset("../../../GeneratedSFX/cc_placeholder_specimen_stamp.wav"),
  countdown: () => requireAsset("../../../GeneratedSFX/cc_placeholder_scan_countdown.wav"),
  shutter: () => requireAsset("../../../GeneratedSFX/cc_placeholder_scan_shutter.wav"),
  brew: () => requireAsset("../../../GeneratedSFX/cc_placeholder_brew_start.wav"),
  splice: () => requireAsset("../../../GeneratedSFX/cc_placeholder_splice_flash.wav"),
  emerge: () => requireAsset("../../../GeneratedSFX/cc_placeholder_emerge.wav"),
  grab: () => requireAsset("../../../GeneratedSFX/cc_placeholder_emerge_grab.wav"),
  spread: () => requireAsset("../../../GeneratedSFX/cc_placeholder_payoff_surface_spread.wav"),
  faceAttach: () => requireAsset("../../../GeneratedSFX/cc_placeholder_payoff_face_attach.wav"),
}

const gains: Record<keyof typeof clips, number> = {
  press: 0.25, // −12 dB
  error: 0.38,
  stamp: 0.36,
  countdown: 0.34,
  shutter: 0.58,
  brew: 0.52,
  splice: 0.53,
  emerge: 0.40,
  grab: 0.45,
  spread: 0.44,
  faceAttach: 0.35,
}

type Cue = keyof typeof clips

/** One non-spatial voice per feature, created with its other audio players. */
export class PlaceholderSound {
  private readonly tracks: Partial<Record<Cue, AudioTrackAsset>> = {}
  private voice?: AudioComponent
  private current?: Cue

  constructor(owner: SceneObject, cues: Cue[]) {
    for (const cue of cues) {
      try {
        const track = clips[cue]() as AudioTrackAsset
        if (track && !isNull(track)) this.tracks[cue] = track
      } catch (error) {
        print(`[Sound] Couldn't load ${cue}: ${error}`)
      }
    }
    const firstTrack = Object.values(this.tracks)[0]
    if (!firstTrack) return
    try {
      this.voice = owner.createComponent("Component.AudioComponent")
      this.voice.audioTrack = firstTrack
      this.voice.fadeOutTime = 0.045
      this.voice.playbackMode = Audio.PlaybackMode.LowLatency
    } catch (error) {
      // Playback can still use the default mode where LowLatency is unavailable.
      print(`[Sound] Couldn't configure the voice: ${error}`)
    }
  }

  play(cue: Cue, volume = 1): void {
    const voice = this.voice
    const track = this.tracks[cue]
    if (!voice || isNull(voice) || !track || volume <= 0) return
    try {
      if (voice.isPlaying()) voice.stop(false)
      voice.audioTrack = track
      voice.volume = gains[cue] * Math.min(1, volume)
      voice.play(1)
      this.current = cue
    } catch (error) {
      print(`[Sound] Couldn't play ${cue}: ${error}`)
    }
  }

  stop(cue?: Cue): void {
    const voice = this.voice
    if (!voice || isNull(voice) || !this.current || (cue && cue !== this.current)) return
    this.current = undefined
    try {
      voice.stop(true)
    } catch (error) {
      print(`[Sound] Couldn't stop the voice: ${error}`)
    }
  }
}
