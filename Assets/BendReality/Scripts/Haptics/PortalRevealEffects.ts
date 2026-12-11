import { createChildSceneObjectWithParentLayer as child } from "UIKit.lspkg/Scripts/Utility/SceneUtilities";
import { AtomRumbleController } from "../../../SpecsBleTest/Scripts/AtomRumbleController";
import { PortalEffectCue } from "./PortalEffectCue";

type ScheduledCue = { cue: PortalEffectCue; at: number };
type ScheduledRumble = { name: string; pattern: string; intensity: number; expiresAt: number };
type CueVisual = {
    object: SceneObject;
    startedAt: number;
    duration: number;
    from: number;
    to: number;
    ring?: { pass: Pass; color: vec4 };
};
type CueAudio = { player: AudioComponent; startedAt: number };

@component
export class PortalRevealEffects extends BaseScriptComponent {
    @input
    @allowUndefined
    @hint("Material for cues with no visual prefab.")
    ringMaterial?: Material;

    @input
    @allowUndefined
    @hint("Existing Atom sender. Without it, visual and audio cues still play.")
    rumbleSender?: AtomRumbleController;

    @input
    @label("Rumble Grace Period (s)")
    @hint("How long a tactile cue may wait for the Atom sender. Visuals and audio keep their authored timing.")
    @widget(new SliderWidget(0, 1.5))
    rumbleGraceSeconds: number = 0.65;

    @input
    @allowUndefined
    @hint("Optional cue to audition on its own when the Preview target is found. Leave empty to play the full sequence.")
    previewCue?: PortalEffectCue;

    private readonly isPreview = global.deviceInfoSystem.isEditor();
    private effectRoot?: SceneObject;
    private ringMesh?: RenderMesh;
    private beganAt = 0;
    private scheduled: ScheduledCue[] = [];
    private rumbles: ScheduledRumble[] = [];
    private visuals: CueVisual[] = [];
    private audio: CueAudio[] = [];
    private playVisuals = true;
    private unsubscribePreviewTarget?: () => void;

    onAwake(): void {
        this.createEvent("OnStartEvent").bind(() => this.listenForPreviewTarget());
        this.createEvent("OnEnableEvent").bind(() => this.listenForPreviewTarget());
        this.createEvent("UpdateEvent").bind(() => this.update());
        this.createEvent("OnDisableEvent").bind(() => this.detach());
        this.createEvent("OnDestroyEvent").bind(() => this.detach());
    }

    private listenForPreviewTarget(): void {
        if (this.isPreview && !this.unsubscribePreviewTarget && !isNull(this.rumbleSender)) {
            this.unsubscribePreviewTarget = this.rumbleSender?.onPreviewTargetFound.add(({ position, rotation }) => {
                this.start(position, rotation, this.previewCue);
            });
        }
    }

    private detach(): void {
        this.unsubscribePreviewTarget?.();
        this.unsubscribePreviewTarget = undefined;
        this.stop();
    }

    /** The wall placement caller supplies the center and rotation, with local +Z facing into the room. */
    playAt(worldPosition: vec3, worldRotation: quat): void {
        this.start(worldPosition, worldRotation);
    }

    /** Play the reveal sound and rumble alongside the game's portal effect. */
    playFeedbackAt(worldPosition: vec3, worldRotation: quat): void {
        this.start(worldPosition, worldRotation, undefined, false);
    }

    stop(): void {
        if (!isNull(this.rumbleSender)) {
            this.rumbleSender?.cancelPendingRumble(this);
        }
        this.clearPlayback();
    }

    private clearPlayback(): void {
        if (this.effectRoot && !isNull(this.effectRoot)) {
            this.effectRoot.destroy();
        }
        this.effectRoot = undefined;
        this.scheduled = [];
        this.rumbles = [];
        this.visuals = [];
        this.audio = [];
    }

    private start(position: vec3, rotation: quat, audition?: PortalEffectCue, playVisuals = true): void {
        this.stop();
        this.playVisuals = playVisuals;
        this.scheduled = audition ? [{ cue: audition, at: 0 }] : this.readCues();
        if (this.scheduled.length === 0) {
            print("[Portal Effects] Add an enabled PortalEffectCue to a child of the player.");
            return;
        }
        this.effectRoot = child("Portal Effect Playback", this.sceneObject);
        const transform = this.effectRoot.getTransform();
        transform.setWorldPosition(position);
        transform.setWorldRotation(rotation);
        this.beganAt = getTime();
        this.update();
    }

    private readCues(): ScheduledCue[] {
        const cues: ScheduledCue[] = [];
        for (let index = 0; index < this.sceneObject.getChildrenCount(); index++) {
            const object = this.sceneObject.getChild(index);
            const cue = object.getComponent(PortalEffectCue.getTypeName()) as PortalEffectCue | null;
            if (cue?.isEnabledInHierarchy && Number.isFinite(cue.startSeconds)) {
                cues.push({ cue, at: Math.max(0, cue.startSeconds) });
            }
        }
        return cues.sort((first, second) => first.at - second.at);
    }

    private update(): void {
        const root = this.effectRoot;
        if (!root) {
            return;
        }
        const elapsed = getTime() - this.beganAt;
        while (this.scheduled.length && this.scheduled[0].at <= elapsed) {
            const { cue } = this.scheduled.shift()!;
            this.playCue(root, cue, elapsed);
        }
        this.updateRumble(elapsed);
        this.updateVisuals(elapsed);
        this.audio = this.audio.filter(({ player, startedAt }) => {
            if (elapsed - startedAt < 0.15 || player.isPlaying()) {
                return true;
            }
            player.getSceneObject().destroy();
            return false;
        });
        if (!(this.scheduled.length || this.rumbles.length || this.visuals.length || this.audio.length)) {
            this.clearPlayback();
            if (this.isPreview) {
                print("[Portal Effects] Preview complete.");
            }
        }
    }

    private playCue(root: SceneObject, cue: PortalEffectCue, elapsed: number): void {
        const name = cue.sceneObject.name;
        if (this.playVisuals && cue.visualDuration > 0 && (cue.visualPrefab || this.ringMaterial)) {
            this.startVisual(root, cue, name, elapsed);
        }
        if (cue.audioTrack && cue.audioVolume > 0) {
            this.startAudio(root, cue.audioTrack, cue.audioVolume, name, elapsed);
        }
        if (cue.rumbleIntensity > 0) {
            this.rumbles.push({
                name,
                pattern: cue.rumblePattern,
                intensity: Math.min(100, Math.round(cue.rumbleIntensity)),
                expiresAt: elapsed + Math.max(0, this.rumbleGraceSeconds),
            });
        }
        if (this.isPreview) {
            print(`[Portal Effects] Playing ${name} at ${elapsed.toFixed(2)} s.`);
        }
    }

    private startAudio(root: SceneObject, track: AudioTrackAsset, volume: number, name: string, elapsed: number): void {
        const object = child(`${name} Audio`, root);
        try {
            const player = object.createComponent("Component.AudioComponent");
            player.audioTrack = track;
            player.volume = Math.min(1, volume);
            if (!this.isPreview) {
                player.playbackMode = Audio.PlaybackMode.LowLatency;
            }
            player.play(1);
            this.audio.push({ player, startedAt: elapsed });
        } catch (error) {
            object.destroy();
            print(`[Portal Effects] ${name}: audio failed (${String(error)}).`);
        }
    }

    private updateRumble(elapsed: number): void {
        const sender = isNull(this.rumbleSender) ? undefined : this.rumbleSender;
        while (this.rumbles.length) {
            const cue = this.rumbles[0];
            const intensity = sender?.getScaledRumbleIntensity(cue.intensity) ?? cue.intensity;
            if (intensity === 0) {
                if (this.isPreview) {
                    print(`[Portal Effects] ${cue.name}: rumble muted.`);
                }
            } else if (this.isPreview && sender?.previewAtomRumble !== true) {
                print(`[Portal Effects] ${cue.name}: simulated ${cue.pattern} at ${intensity}%.`);
            } else if (elapsed <= cue.expiresAt && sender?.requestRumble(cue.intensity, cue.pattern, {
                owner: this, waitSeconds: cue.expiresAt - elapsed,
            })) {
                print(`[Portal Effects] ${cue.name}: requested ${cue.pattern} at ${intensity}%.`);
            } else if (elapsed < cue.expiresAt && sender) {
                return;
            } else {
                print(`[Portal Effects] ${cue.name}: Atom unavailable at cue time.`);
            }
            this.rumbles.shift();
        }
    }

    private startVisual(root: SceneObject, cue: PortalEffectCue, name: string, elapsed: number): void {
        const object = child(`${name} Visual`, root);
        try {
            object.getTransform().setLocalPosition(new vec3(0, 0, cue.normalOffset));
            let ring: CueVisual["ring"];
            let radius = 1;
            if (cue.visualPrefab) {
                cue.visualPrefab.instantiate(object);
            } else if (this.ringMaterial) {
                const visual = object.createComponent("Component.RenderMeshVisual");
                this.ringMesh ??= buildRing();
                visual.mesh = this.ringMesh;
                visual.mainMaterial = this.ringMaterial.clone();
                const pass = visual.mainMaterial.mainPass;
                pass.depthWrite = false;
                pass.blendMode = BlendMode.Normal;
                pass.baseColor = cue.ringColor;
                ring = { pass, color: cue.ringColor };
                radius = Math.max(1, cue.ringRadius);
            }
            this.visuals.push({
                object, ring, startedAt: elapsed, duration: cue.visualDuration,
                from: radius * Math.max(0.01, cue.startScale), to: radius * Math.max(0.01, cue.endScale),
            });
        } catch (error) {
            object.destroy();
            print(`[Portal Effects] ${name}: visual failed (${String(error)}).`);
        }
    }

    private updateVisuals(elapsed: number): void {
        this.visuals = this.visuals.filter((visual) => {
            const progress = (elapsed - visual.startedAt) / visual.duration;
            if (progress >= 1) {
                visual.object.destroy();
                return false;
            }
            const eased = 1 - (1 - progress) ** 2;
            const scale = visual.from + (visual.to - visual.from) * eased;
            visual.object.getTransform().setLocalScale(vec3.one().uniformScale(scale));
            if (visual.ring) {
                const { pass, color } = visual.ring;
                const fade = Math.min(1, (1 - progress) * 2.5);
                pass.baseColor = new vec4(color.x, color.y, color.z, color.w * fade);
            }
            return true;
        });
    }

}

function buildRing(): RenderMesh {
    const mesh = new MeshBuilder([{ name: "position", components: 3 }, { name: "normal", components: 3 }]);
    mesh.topology = MeshTopology.Triangles;
    mesh.indexType = MeshIndexType.UInt16;
    const segments = 72;
    const vertices: number[] = [];
    const indices: number[] = [];
    for (let segment = 0; segment < segments; segment++) {
        const theta = segment * 2 * Math.PI / segments;
        const x = Math.cos(theta);
        const y = Math.sin(theta);
        vertices.push(x, y, 0, 0, 0, 1, x * 0.92, y * 0.92, 0, 0, 0, 1);
        const first = 2 * segment;
        const next = 2 * ((segment + 1) % segments);
        indices.push(first, next, first + 1, next, next + 1, first + 1);
    }
    mesh.appendVerticesInterleaved(vertices);
    mesh.appendIndices(indices);
    mesh.updateMesh();
    return mesh.getMesh();
}
