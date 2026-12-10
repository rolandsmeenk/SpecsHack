type HeartbeatSettings = { intensity: number; intervalMs: number };
export type HeartbeatClock = { beatAt: number; interval: number; validUntil: number };
export type HeartbeatAudioClock = HeartbeatClock | "waiting" | undefined;

const updateInterval = 0.25;
const keepaliveInterval = 0.7;
const leaseMs = 2500;
const timingWaitSeconds = 0.4;

export class WifiHeartbeat {
    private desired?: HeartbeatSettings;
    private sent?: HeartbeatSettings;
    private inFlight = false;
    private armed = false;
    private legacyFirmware = false;
    private motorDisabled = false;
    private heartbeatClock?: HeartbeatClock;
    private waitForClockUntil = 0;
    private hadError = false;
    private nextChangeAt = 0;
    private nextKeepaliveAt = 0;
    private retryAt = 0;

    constructor(private readonly internet: InternetModule, private readonly endpoint: string) {}

    /** False means the Atom has only the legacy one-shot endpoint. */
    update(intensity: number, intervalMs: number): boolean {
        if (intensity === 0) {
            this.heartbeatClock = undefined;
        }
        if (this.legacyFirmware) {
            return false;
        }
        this.desired = { intensity, intervalMs };
        this.sendIfDue(getTime());
        return true;
    }

    getAudioClock(now: number): HeartbeatAudioClock {
        if (this.hadError || this.motorDisabled) {
            return undefined;
        }
        const clock = this.getClock(now);
        if (clock) {
            return clock;
        }
        if (this.desired?.intensity && this.inFlight && now < this.waitForClockUntil) {
            return "waiting";
        }
        return undefined;
    }

    private getClock(now: number): HeartbeatClock | undefined {
        return this.heartbeatClock && now < this.heartbeatClock.validUntil ? this.heartbeatClock : undefined;
    }

    private sendIfDue(now: number): void {
        const settings = this.desired;
        if (!settings || this.inFlight || this.legacyFirmware || now < this.retryAt) {
            return;
        }
        if (settings.intensity === 0) {
            if (!this.armed) {
                return;
            }
        } else {
            const changed = !this.sent || Math.abs(settings.intensity - this.sent.intensity) >= 3 ||
                Math.abs(settings.intervalMs - this.sent.intervalMs) >= 50;
            if (now < this.nextChangeAt || (!changed && now < this.nextKeepaliveAt)) {
                return;
            }
            this.armed = true;
            this.waitForClockUntil = now + timingWaitSeconds;
            this.nextChangeAt = now + updateInterval;
            this.nextKeepaliveAt = now + keepaliveInterval;
        }
        this.inFlight = true;
        void this.send(settings);
    }

    private async send(settings: HeartbeatSettings): Promise<void> {
        const { intensity, intervalMs } = settings;
        const query = intensity === 0 ? "intensity=0" : `intensity=${intensity}&intervalMs=${intervalMs}&leaseMs=${leaseMs}&sync=1`;
        const startedAt = getTime();
        try {
            const response = await this.internet.fetch(new Request(`${this.endpoint}?${query}`, { method: "GET" }));
            const receivedAt = getTime();
            if (response.status === 404 || response.status === 405) {
                this.legacyFirmware = true;
                this.armed = false;
                this.heartbeatClock = undefined;
                print("[Atom Heartbeat] Continuous Wi-Fi mode unavailable. Using one-shot heartbeats while searching.");
                return;
            }
            if (response.status === 423) {
                if (!this.motorDisabled) {
                    print("[Atom Heartbeat] The Atom's rumble switch is off.");
                }
                this.motorDisabled = true;
                this.armed = false;
                this.sent = undefined;
                this.heartbeatClock = undefined;
                this.retryAt = getTime() + 1;
                return;
            }
            if (response.status !== 200 || (await response.text()).trim() !== "Heartbeat updated") {
                throw new Error(`Unexpected Atom response (HTTP ${response.status}).`);
            }
            if (intensity === 0) {
                this.armed = false;
                print("[Atom Heartbeat] Atom acknowledged stop.");
            } else {
                if (this.desired?.intensity) {
                    const reportedPhase = this.recordClock(response.headers, intervalMs, startedAt, receivedAt);
                    if (!this.sent?.intensity || this.hadError || this.motorDisabled) {
                        const timing = reportedPhase ? "using the Atom's reported phase" : "estimating phase from the Wi-Fi reply";
                        print(`[Atom Heartbeat] Atom acknowledged the continuous heartbeat, ${timing}.`);
                    }
                }
                this.motorDisabled = false;
                this.hadError = false;
            }
            this.sent = settings;
        } catch (error) {
            if (!this.hadError) {
                print(`[Atom Heartbeat] Using audio only. Could not reach the continuous heartbeat endpoint: ${String(error)}`);
            }
            this.hadError = true;
            this.heartbeatClock = undefined;
            this.retryAt = getTime() + 1;
        } finally {
            this.inFlight = false;
            if (this.desired?.intensity === 0) {
                this.sendIfDue(getTime());
            }
        }
    }

    private recordClock(headers: Headers, requestedMs: number, startedAt: number, receivedAt: number): boolean {
        // The Atom samples its phase while handling the request. The RTT midpoint estimates that instant locally.
        const sampledAt = (startedAt + receivedAt) / 2;
        const reportedInterval = Number(headers.get("X-Atom-Beat-Interval-Ms"));
        const phaseHeader = headers.get("X-Atom-Beat-Phase-Ms");
        const phase = phaseHeader == null ? NaN : Number(phaseHeader);
        const reported = reportedInterval >= 300 && reportedInterval <= 4000 && phase >= 0 && phase < reportedInterval;
        const interval = (reported ? reportedInterval : requestedMs) / 1000;
        const previous = this.getClock(sampledAt);
        let beatAt = sampledAt;
        if (reported) {
            beatAt -= phase / 1000;
            if (previous?.interval === interval) {
                const predictedBeat = previous.beatAt + Math.round((beatAt - previous.beatAt) / interval) * interval;
                // Smooth small changes in the midpoint caused by uneven Wi-Fi latency.
                beatAt = predictedBeat + (beatAt - predictedBeat) * 0.35;
            }
        } else if (previous) {
            // Older continuous firmware preserves its phase across keepalives and tempo changes.
            beatAt = previous.beatAt + Math.floor((sampledAt - previous.beatAt) / previous.interval) * previous.interval;
        }
        this.heartbeatClock = { beatAt, interval, validUntil: sampledAt + leaseMs / 1000 };
        return reported;
    }
}
