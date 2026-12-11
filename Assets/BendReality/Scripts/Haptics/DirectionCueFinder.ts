import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider";
import type { HeartbeatAudioClock, HeartbeatClock } from "../../../SpecsBleTest/Scripts/WifiHeartbeat";
import { createDirectionPreviewSphere, PreviewSphereAssets, PreviewTargetSphere } from "./DirectionPreviewSphere";

const degreesPerRadian = 180 / Math.PI;
const enterCueDegrees = 40;
const exitCueDegrees = 45;
const fastestHeartbeatSeconds = 0.62;
const slowestHeartbeatSeconds = 1.65;
const audioBeatWindow = 0.12;

export type PreviewTargetFound = { position: vec3; rotation: quat };
type PreviewGaze = { holdSeconds: number; onFound: (target: PreviewTargetFound) => void };

export class DirectionCueFinder {
    private targetObject?: SceneObject;
    private targetYaw?: number;
    private pendingPreviewBearing = false;
    private previewAssets?: PreviewSphereAssets;
    private previewSphere?: PreviewTargetSphere;
    private previewGaze?: PreviewGaze;
    private gazeStartedAt?: number;
    private readonly preview = global.deviceInfoSystem.isEditor();
    private inCueRange = false;
    private lastHeartbeatAt = -Infinity;
    private lastAudioAt = -Infinity;
    private pendingAudio?: { at: number; volume: number };
    private audio?: AudioComponent;
    private triedLoadingAudio = false;

    constructor(
        private readonly host: SceneObject,
        private readonly rumble: (intensity: number, intervalMs: number, beatDue: boolean) => boolean,
        private readonly audioDelaySeconds: number,
        private readonly scaleRumbleIntensity: (intensity: number) => number,
        private readonly heartbeatClock: (now: number) => HeartbeatAudioClock,
        private readonly eventOwnsMotor: (now: number) => boolean,
    ) {}

    startPreviewDemo(mesh: RenderMesh | undefined, material: Material | undefined, gaze: PreviewGaze): void {
        if (this.targetObject) {
            return;
        }
        if (!mesh || !material) {
            print("[Direction Cues] Assign the Preview sphere mesh and material to try the hunt.");
            return;
        }
        this.previewGaze = gaze;
        this.previewAssets = { mesh, material };
        this.pendingPreviewBearing = true;
    }

    /** A hidden model still counts as ready. The bearing comes from the current hunt target. */
    beginObjectSearch(model: SceneObject | null | undefined, worldDirection: vec3): boolean {
        if (!model || isNull(model)) {
            return false;
        }
        const yaw = this.getYaw(worldDirection);
        if (yaw === undefined) {
            return false;
        }
        if (this.targetObject !== model || this.previewSphere) {
            this.clearTarget();
            this.targetObject = model;
        }
        this.targetYaw = yaw;
        return true;
    }

    /** Update the world-space bearing of an active game search. */
    setTargetDirection(worldDirection: vec3): boolean {
        const yaw = this.getYaw(worldDirection);
        if (!this.hasLiveTarget() || this.previewSphere || yaw === undefined) {
            return false;
        }
        this.targetYaw = yaw;
        return true;
    }

    confirmObjectFound(model: SceneObject | null | undefined): boolean {
        if (!this.hasLiveTarget() || this.targetObject !== model) {
            return false;
        }
        this.clearTarget();
        return true;
    }

    clearTarget(): void {
        this.pendingPreviewBearing = false;
        this.removePreviewSphere();
        this.targetObject = undefined;
        this.targetYaw = undefined;
        this.inCueRange = false;
        this.lastHeartbeatAt = -Infinity;
        this.pause();
    }

    pause(): void {
        this.resetGaze();
        this.stopHeartbeat();
        this.audio?.stop(false);
    }

    private stopHeartbeat(): void {
        this.pendingAudio = undefined;
        this.rumble(0, 0, false);
    }

    private removePreviewSphere(): void {
        const object = this.previewSphere?.object;
        if (object && !isNull(object)) {
            object.destroy();
        }
        this.previewSphere = undefined;
        this.gazeStartedAt = undefined;
    }

    private hasLiveTarget(): boolean {
        if (!this.targetObject) {
            return false;
        }
        if (isNull(this.targetObject)) {
            this.clearTarget();
            return false;
        }
        return true;
    }

    update(now: number): void {
        if (!this.hasLiveTarget() && !this.pendingPreviewBearing) {
            return;
        }

        const camera = WorldCameraFinder.getInstance().getComponent();
        // The camera looks along its local -Z axis, which Transform calls back.
        if (!camera) {
            this.resetGaze();
            this.stopHeartbeat();
            return;
        }
        const head = camera.getTransform();
        const headYaw = this.getYaw(head.back, 0.1);
        if (this.pendingPreviewBearing && headYaw !== undefined) {
            this.pendingPreviewBearing = false;
            if (this.previewAssets) {
                try {
                    this.previewSphere = createDirectionPreviewSphere(this.host, camera, headYaw, this.previewAssets);
                    this.targetObject = this.previewSphere.object;
                    print("[Direction Cues] Drag the gold sphere to change the bearing. Look at it to reveal the portal.");
                } catch (error) {
                    print(`[Direction Cues] Could not create the draggable target: ${String(error)}`);
                }
            }
        }
        if (this.previewSphere) {
            const position = this.previewSphere.object.getTransform().getWorldPosition();
            const offset = position.sub(head.getWorldPosition());
            if (this.updatePreviewGaze(position, offset, head.back, now)) {
                return;
            }
            this.targetYaw = this.getYaw(offset);
        }
        if (this.targetYaw === undefined || headYaw === undefined) {
            this.stopHeartbeat();
            return;
        }

        const error = Math.abs(((this.targetYaw - headYaw + 540) % 360) - 180);
        const cueLimit = this.inCueRange ? exitCueDegrees : enterCueDegrees;
        if (error > cueLimit) {
            if (this.preview && this.inCueRange) {
                print("[Direction Cues] Outside the cue range. Audio and rumble paused.");
            }
            this.inCueRange = false;
            this.stopHeartbeat();
            return;
        }
        const alignment = 1 - Math.min(1, error / enterCueDegrees);
        const interval = slowestHeartbeatSeconds - alignment * (slowestHeartbeatSeconds - fastestHeartbeatSeconds);
        // Respond promptly on re-entry while preserving the minimum interval.
        const wait = this.inCueRange ? interval : fastestHeartbeatSeconds;
        this.inCueRange = true;
        const beatDue = now - this.lastHeartbeatAt >= wait;
        const intensity = this.scaleRumbleIntensity(30 + 50 * alignment);
        const requestedRumble = this.rumble(intensity, Math.round(interval * 1000), beatDue);
        const clock = this.heartbeatClock(now);
        const volume = 0.25 + 0.40 * alignment;
        const delay = Math.min(0.4, Math.max(0, this.audioDelaySeconds));
        const foregroundEvent = intensity > 0 && this.eventOwnsMotor(now);
        if (beatDue) {
            this.lastHeartbeatAt = now;
            if ((!clock || clock === "waiting") && !foregroundEvent) {
                const leadTime = requestedRumble && clock !== "waiting" ? delay : 0;
                this.pendingAudio = { at: now + leadTime, volume };
            }
            if (this.preview && !foregroundEvent) {
                const intervalMs = Math.round(interval * 1000);
                const feedback = requestedRumble
                    ? `Atom heartbeat requested at ${intensity}% every ${intervalMs} ms.`
                    : `Audio-only heartbeat every ${intervalMs} ms.`;
                print(`[Direction Cues] ${Math.round(error)}° off bearing. ${feedback}`);
            }
        }
        if (foregroundEvent) {
            this.pendingAudio = undefined;
        } else if (clock && clock !== "waiting") {
            this.pendingAudio = undefined;
            this.playSyncedHeartbeat(clock, now, delay, volume);
        } else if (clock !== "waiting" && this.pendingAudio && now >= this.pendingAudio.at) {
            this.playScheduledHeartbeat(now, this.pendingAudio.volume);
            this.pendingAudio = undefined;
        }
    }

    private resetGaze(): void {
        if (this.gazeStartedAt !== undefined) {
            this.gazeStartedAt = undefined;
            this.previewSphere?.showGazeProgress(0);
        }
    }

    private updatePreviewGaze(position: vec3, offset: vec3, viewDirection: vec3, now: number): boolean {
        const sphere = this.previewSphere;
        const gaze = this.previewGaze;
        if (!sphere || !gaze) {
            return false;
        }
        const distanceAlongView = offset.dot(viewDirection.normalize());
        const distanceFromViewSquared = offset.dot(offset) - distanceAlongView * distanceAlongView;
        if (sphere.isBeingDragged() || distanceAlongView <= 0 || distanceFromViewSquared > sphere.radius ** 2) {
            this.resetGaze();
            return false;
        }

        this.gazeStartedAt ??= now;
        const progress = (now - this.gazeStartedAt) / gaze.holdSeconds;
        if (progress < 1) {
            sphere.showGazeProgress(progress);
            return false;
        }

        const normal = offset.normalize().uniformScale(-1);
        const up = Math.abs(normal.y) > 0.99 ? new vec3(0, 0, 1) : vec3.up();
        const rotation = quat.lookAt(normal, up);
        if (!this.confirmObjectFound(sphere.object)) {
            return false;
        }
        print("[Direction Cues] Preview target found. Heartbeat stopped.");
        gaze.onFound({ position, rotation });
        return true;
    }

    private playSyncedHeartbeat(clock: HeartbeatClock, now: number, delay: number, volume: number): void {
        const elapsed = now - (clock.beatAt + delay);
        if (elapsed < 0 || elapsed % clock.interval > audioBeatWindow) {
            return;
        }
        this.playScheduledHeartbeat(now, volume);
    }

    private playScheduledHeartbeat(now: number, volume: number): void {
        // A fresh timing response can shift a beat by a few frames. Play each beat only once.
        if (now - this.lastAudioAt >= fastestHeartbeatSeconds * 0.6) {
            this.lastAudioAt = now;
            this.playHeartbeat(volume);
        }
    }

    private getYaw(direction: vec3, minimumHorizontalLength = 0.0001): number | undefined {
        const {x, z} = direction;
        if (!Number.isFinite(x) || !Number.isFinite(z) || Math.hypot(x, z) < minimumHorizontalLength) {
            return undefined;
        }
        return Math.atan2(x, -z) * degreesPerRadian;
    }

    private playHeartbeat(volume: number): void {
        if (!this.triedLoadingAudio) {
            this.triedLoadingAudio = true;
            try {
                const sound = requireAsset("../../../GeneratedSFX/Direction Cue.wav") as AudioTrackAsset;
                if (!sound) {
                    throw new Error("Direction Cue.wav is missing.");
                }
                const audio = this.host.createComponent("Component.AudioComponent");
                audio.audioTrack = sound;
                if (!this.preview) {
                    audio.playbackMode = Audio.PlaybackMode.LowLatency;
                }
                this.audio = audio;
            } catch (error) {
                print(`[Direction Cues] Could not load the audio cue: ${String(error)}`);
            }
        }
        if (this.audio) {
            this.audio.volume = volume;
            this.audio.play(1);
        }
    }
}
