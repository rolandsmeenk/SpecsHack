import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider";
import { createDirectionPreviewSphere, PreviewSphereAssets } from "./DirectionPreviewSphere";

const degreesPerRadian = 180 / Math.PI;
const previewBearingOffset = 55;
const enterCueDegrees = 40;
const exitCueDegrees = 45;
const fastestHeartbeatSeconds = 0.62;
const slowestHeartbeatSeconds = 1.65;

export class DirectionCueFinder {
    private targetYaw?: number;
    private pendingPreviewBearing = false;
    private previewAssets?: PreviewSphereAssets;
    private previewSphere?: SceneObject;
    private readonly preview = global.deviceInfoSystem.isEditor();
    private inCueRange = false;
    private lastHeartbeatAt = -Infinity;
    private audio?: AudioComponent;
    private triedLoadingAudio = false;

    constructor(
        private readonly host: SceneObject,
        private readonly rumble: (intensity: number, intervalMs: number, beatDue: boolean) => boolean,
    ) {}

    startPreviewDemo(mesh?: RenderMesh, material?: Material): void {
        this.pendingPreviewBearing = this.targetYaw === undefined;
        if (mesh && material) {
            this.previewAssets = { mesh, material };
        }
    }

    /** The vector is a fixed world-space bearing. Its height and length do not affect the cue. */
    setTargetDirection(worldDirection: vec3): boolean {
        const yaw = this.getYaw(worldDirection);
        if (yaw === undefined) {
            return false;
        }
        this.pendingPreviewBearing = false;
        this.removePreviewSphere();
        this.targetYaw = yaw;
        return true;
    }

    clearTarget(): void {
        this.pendingPreviewBearing = false;
        this.removePreviewSphere();
        this.targetYaw = undefined;
        this.inCueRange = false;
        this.pause();
    }

    pause(): void {
        this.rumble(0, 0, false);
        this.audio?.stop(false);
    }

    private removePreviewSphere(): void {
        if (this.previewSphere && !isNull(this.previewSphere)) {
            this.previewSphere.destroy();
        }
        this.previewSphere = undefined;
    }

    update(now: number): void {
        if (this.targetYaw === undefined && !this.pendingPreviewBearing && !this.previewSphere) {
            return;
        }

        const camera = WorldCameraFinder.getInstance().getComponent();
        // The camera looks along its local -Z axis, which Transform calls back.
        if (!camera) {
            return;
        }
        const head = camera.getTransform();
        const headYaw = this.getYaw(head.back, 0.1);
        if (headYaw === undefined) {
            this.rumble(0, 0, false);
            return;
        }
        if (this.pendingPreviewBearing) {
            this.pendingPreviewBearing = false;
            if (this.previewAssets) {
                try {
                    this.previewSphere = createDirectionPreviewSphere(this.host, camera, headYaw, this.previewAssets);
                    print("[Direction Cues] Drag the gold sphere to change the heartbeat bearing.");
                } catch (error) {
                    print(`[Direction Cues] Could not create the draggable target: ${String(error)}`);
                }
            }
            if (!this.previewSphere) {
                this.targetYaw = headYaw + previewBearingOffset;
                print("[Direction Cues] Heartbeat demo ready. Turn right from the starting view to find the test bearing.");
            }
        }
        if (this.previewSphere) {
            const position = this.previewSphere.getTransform().getWorldPosition();
            this.targetYaw = this.getYaw(position.sub(head.getWorldPosition()));
        }
        if (this.targetYaw === undefined) {
            this.rumble(0, 0, false);
            return;
        }

        const error = Math.abs(((this.targetYaw - headYaw + 540) % 360) - 180);
        const cueLimit = this.inCueRange ? exitCueDegrees : enterCueDegrees;
        if (error > cueLimit) {
            if (this.preview && this.inCueRange) {
                print("[Direction Cues] Outside the cue range. Audio and rumble paused.");
            }
            this.inCueRange = false;
            this.rumble(0, 0, false);
            return;
        }
        const alignment = 1 - Math.min(1, error / enterCueDegrees);
        const interval = slowestHeartbeatSeconds - alignment * (slowestHeartbeatSeconds - fastestHeartbeatSeconds);
        // Respond promptly on re-entry while preserving the minimum interval.
        const wait = this.inCueRange ? interval : fastestHeartbeatSeconds;
        this.inCueRange = true;
        const beatDue = now - this.lastHeartbeatAt >= wait;
        const intensity = Math.round(30 + 50 * alignment);
        const requestedRumble = this.rumble(intensity, Math.round(interval * 1000), beatDue);
        if (!beatDue) {
            return;
        }

        this.lastHeartbeatAt = now;
        if (this.preview) {
            const rumble = requestedRumble ? "Atom heartbeat requested at" : "Simulated heartbeat rumble";
            print(`[Direction Cues] ${Math.round(error)}° off bearing. ${rumble} ${intensity}% every ${Math.round(interval * 1000)} ms.`);
        }
        this.playHeartbeat(0.25 + 0.40 * alignment);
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
