@component
export class PortalEffectCue extends BaseScriptComponent {
    @input
    @label("Start Time (s)")
    @hint("Seconds after the portal reveal starts. Add more cue objects to layer or stagger channels.")
    startSeconds: number = 0;

    @ui.separator
    @input
    @allowUndefined
    @hint("Optional visual prefab. Leave empty to use the expanding ring.")
    visualPrefab?: ObjectPrefab;

    @input
    @label("Visual Duration (s)")
    @hint("Set to zero for a sound-only or rumble-only cue.")
    visualDuration: number = 0.95;

    @input
    @label("Ring Radius (cm)")
    ringRadius: number = 42;

    @input
    @widget(new ColorWidget())
    ringColor: vec4 = new vec4(0.20, 0.65, 1, 1);

    @input
    @label("Normal Offset (cm)")
    @hint("Distance in front of the portal along its local +Z normal.")
    normalOffset: number = 1;

    @input
    @label("Visual Start Scale")
    startScale: number = 0.18;

    @input
    @label("Visual End Scale")
    endScale: number = 1;

    @ui.separator
    @input
    @allowUndefined
    @hint("Audio clip for this cue. Leave empty to disable audio.")
    audioTrack?: AudioTrackAsset;

    @input
    @widget(new SliderWidget(0, 1))
    audioVolume: number = 0.60;

    @ui.separator
    @input
    @widget(new ComboBoxWidget([
        new ComboBoxItem("Pulse", "pulse"),
        new ComboBoxItem("Double", "double"),
        new ComboBoxItem("Ramp", "ramp"),
        new ComboBoxItem("Heartbeat", "heartbeat"),
        new ComboBoxItem("Portal Rise and Fade", "portal"),
    ]))
    rumblePattern: string = "ramp";

    @input
    @label("Rumble Intensity (%)")
    @hint("Set to zero to disable rumble for this cue.")
    @widget(new SliderWidget(0, 100))
    rumbleIntensity: number = 65;
}
